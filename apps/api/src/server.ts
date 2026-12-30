import express, { type Request, type Response, type NextFunction } from 'express';
import helmet from 'helmet';
import { rateLimit } from 'express-rate-limit';
import { createServer } from 'node:http';
import { randomBytes } from 'node:crypto';
import { pathToFileURL } from 'node:url';
import { z } from 'zod';
import { connectDatabase, type Database } from './database.js';
import { migrate } from './migrations.js';
import { Platform, HttpError, id, now, digest, roles } from './platform.js';
import { detect, ingest, incidentDetail } from './engine.js';
import { startJobs, type Jobs } from './jobs.js';
import { knowledge, retrieve } from './knowledge.js';
import { repositoryName, CODE_INDEX_VERSION } from './repository.js';
import { initTelemetry, telemetryRows, writeTelemetry, classifyLegacySamples } from './telemetry.js';
import { decodeOtlp } from './otlp.js';
import { analytics, rangeSchema } from './observability.js';

const credentials=z.object({email:z.email().max(254).transform(v=>v.toLowerCase()),
  password:z.string().min(10).refine(v=>Buffer.byteLength(v,'utf8')<=72,'Password exceeds 72 bytes')});
const sampleSchema=z.object({
  service:z.string().trim().min(1).max(100),environment:z.string().trim().min(1).max(40),
  kind:z.enum(['trace','log','metric','deployment']),message:z.string().trim().min(1).max(1000),
  duration_ms:z.number().finite().nonnegative(),status:z.enum(['ok','error']),
  source:z.enum(['application','sample']).default('application'),timestamp:z.iso.datetime().optional(),details:z.record(z.string(),z.unknown()).optional()
});
const text=z.string().trim().min(1).max(100);
const roleSchema=z.enum(roles);
const param=(req:Request,key:string)=>String(req.params[key] || '');
const bearer=(req:Request)=>req.headers.authorization?.startsWith('Bearer ')?req.headers.authorization.slice(7):'';
const cookie=(req:Request)=> (req.headers.cookie || '').split(';').map(s=>s.trim()).find(s=>s.startsWith('tp_refresh='))?.slice(11) || '';
function sessionCookie(res:Response,token:string) {
  res.cookie('tp_refresh',token,{httpOnly:true,sameSite:'strict',secure:process.env.NODE_ENV==='production',path:'/api/auth',maxAge:7*86400000});
}
const wrap=(fn:(req:Request,res:Response,next:NextFunction)=>Promise<unknown>)=>
  (req:Request,res:Response,next:NextFunction)=>{void fn(req,res,next).catch(next);};

export function createApp(db:Database, platform:Platform, jobs:Pick<Jobs,'schedule'>) {
  const app=express();
  app.disable('x-powered-by');
  app.use(helmet({contentSecurityPolicy:false}));
  app.use('/api',rateLimit({windowMs:60000,limit:600,standardHeaders:'draft-8',legacyHeaders:false}));
  app.use(express.json({limit:'7mb'}));
  app.use((req,_res,next)=>{if (req.body===undefined) req.body={}; next();});
  app.get('/api/health',(_req,res)=>res.json({status:'ok',database:db.kind,
    patchValidationEnabled:process.env.ENABLE_DOCKER_VALIDATION==='true'}));
  const auth=express.Router();
  auth.use(rateLimit({windowMs:60000,limit:30,standardHeaders:'draft-8',legacyHeaders:false}));
  auth.post('/register',wrap(async(req,res)=>{
    const b=credentials.extend({workspace:text}).parse(req.body);
    const user=await platform.register(b.email,b.password,b.workspace);
    const session=await platform.session(user.id); sessionCookie(res,session.refresh);
    res.status(201).json({user,access:session.access});
  }));
  auth.post('/login',wrap(async(req,res)=>{
    const b=credentials.parse(req.body), user=await platform.login(b.email,b.password);
    const session=await platform.session(user.id); sessionCookie(res,session.refresh);
    res.json({user,access:session.access});
  }));
  auth.post('/refresh',wrap(async(req,res)=>{
    const session=await platform.rotate(cookie(req)); sessionCookie(res,session.refresh);
    res.json({access:session.access});
  }));
  auth.post('/logout',wrap(async(req,res)=>{
    await platform.logout(cookie(req));
    res.clearCookie('tp_refresh',{path:'/api/auth',httpOnly:true,sameSite:'strict',secure:process.env.NODE_ENV==='production'});
    res.json({ok:true});
  }));
  app.use('/api/auth',auth);

  app.post('/api/otlp/v1/:signal',wrap(async(req,res)=>{
    const signal=param(req,'signal'), project=String(req.headers['x-tracepilot-project'] || ''), token=bearer(req);
    if (!['traces','logs','metrics'].includes(signal)) throw new HttpError(404,'Unknown signal');
    const key=(await db.query('SELECT id FROM api_keys WHERE project_id=? AND token_hash=?',[project,digest(token)]))[0];
    if (!key) throw new HttpError(401,'Invalid ingestion key');
    let samples;
    try {samples=decodeOtlp(project,signal,req.body);} catch {throw new HttpError(400,'Invalid OTLP payload');}
    if (samples.length) {
      await writeTelemetry(db,samples);
      await db.transaction(async c=>{for (const sample of samples) await detect(c,sample);});
    }
    res.json({});
  }));

  // Project API keys are restricted to telemetry ingestion.
  app.post('/api/projects/:project/samples',wrap(async(req,res,next)=>{
    const token=bearer(req);
    if (!token.startsWith('tp_')) return next();
    const project=param(req,'project');
    const key=(await db.query('SELECT id FROM api_keys WHERE token_hash=? AND project_id=?',[digest(token),project]))[0];
    if (!key) throw new HttpError(401,'Invalid ingestion key');
    const b=sampleSchema.parse(req.body);
    const s={service:b.service,environment:b.environment,kind:b.kind,message:b.message,duration_ms:b.duration_ms,status:b.status,id:id(),project_id:project,timestamp:b.timestamp || now(),demo:b.source==='sample'?1:0,details:JSON.stringify(b.details || {})};
    const incident=await ingest(db,s);
    res.status(201).json({...s,incident});
  }));
  app.use('/api',wrap(async(req,res,next)=>{
    const user=platform.verify(bearer(req));
    const row=(await db.query('SELECT id,email FROM users WHERE id=?',[user]))[0];
    if (!row) throw new HttpError(401,'Session expired');
    res.locals.user=row; next();
  }));
  app.get('/api/me',(_req,res)=>res.json(res.locals.user));
  app.get('/api/workspaces',wrap(async(_req,res)=>{
    res.json(await db.query('SELECT w.*,m.role FROM workspaces w JOIN members m ON w.id=m.workspace_id WHERE m.user_id=? ORDER BY w.created_at',[res.locals.user.id]));
  }));
  app.post('/api/workspaces',wrap(async(req,res)=>{
    const name=text.parse(req.body.name), workspace=id(), at=now(), user=res.locals.user.id;
    await db.transaction(async c=>{
      await c.query('INSERT INTO workspaces VALUES (?,?,?)',[workspace,name,at]);
      await c.query('INSERT INTO members VALUES (?,?,?)',[workspace,user,'Owner']);
      await platform.audit(c,workspace,user,'workspace.created',workspace);
    });
    res.status(201).json({id:workspace,name,role:'Owner',created_at:at});
  }));
  app.get('/api/workspaces/:workspace/members',wrap(async(req,res)=>{
    const w=param(req,'workspace'); await platform.workspaceRole(res.locals.user.id,w);
    res.json(await db.query('SELECT u.id,u.email,m.role FROM members m JOIN users u ON u.id=m.user_id WHERE m.workspace_id=?',[w]));
  }));
  app.post('/api/workspaces/:workspace/members',wrap(async(req,res)=>{
    const w=param(req,'workspace'), user=res.locals.user.id;
    platform.require(await platform.workspaceRole(user,w),'admin');
    const b=z.object({email:z.email().transform(v=>v.toLowerCase()),role:roleSchema.exclude(['Owner'])}).parse(req.body);
    const target=(await db.query('SELECT id FROM users WHERE email=?',[b.email]))[0];
    if (!target) throw new HttpError(404,'User must register first');
    const existing=(await db.query('SELECT role FROM members WHERE workspace_id=? AND user_id=?',[w,target.id]))[0];
    if (existing?.role==='Owner') throw new HttpError(403,'Cannot change owner role');
    await db.transaction(async c=>{
      await c.query('INSERT INTO members VALUES (?,?,?) ON CONFLICT (workspace_id,user_id) DO UPDATE SET role=excluded.role',[w,target.id,b.role]);
      await platform.audit(c,w,user,'member.updated',target.id);
    }); res.json({ok:true});
  }));
  app.delete('/api/workspaces/:workspace/members/:user',wrap(async(req,res)=>{
    const w=param(req,'workspace'), target=param(req,'user');
    platform.require(await platform.workspaceRole(res.locals.user.id,w),'admin');
    const role=await platform.workspaceRole(target,w);
    if (role==='Owner') throw new HttpError(403,'Cannot remove the owner');
    await db.transaction(async c=>{
      await c.query('DELETE FROM project_members WHERE user_id=? AND project_id IN (SELECT project_id FROM project_workspaces WHERE workspace_id=?)',[target,w]);
      await c.query('DELETE FROM members WHERE workspace_id=? AND user_id=?',[w,target]);
      await platform.audit(c,w,res.locals.user.id,'member.removed',target);
    }); res.json({ok:true});
  }));
  app.get('/api/workspaces/:workspace/audit',wrap(async(req,res)=>{
    const w=param(req,'workspace'); platform.require(await platform.workspaceRole(res.locals.user.id,w),'admin');
    res.json(await db.query('SELECT * FROM audit_logs WHERE workspace_id=? ORDER BY created_at DESC LIMIT 200',[w]));
  }));
  app.get('/api/projects',wrap(async(_req,res)=>{
    const rows=await db.query('SELECT p.*,w.workspace_id FROM projects p JOIN project_workspaces w ON w.project_id=p.id JOIN members m ON m.workspace_id=w.workspace_id WHERE m.user_id=? ORDER BY p.created_at DESC',[res.locals.user.id]);
    const allowed=[];
    for (const p of rows) {try {await platform.projectAccess(res.locals.user.id,p.id); allowed.push(p);} catch(e) {if (!(e instanceof HttpError)) throw e;}}
    res.json(allowed);
  }));
  app.post('/api/projects',wrap(async(req,res)=>{
    const b=z.object({name:text,description:z.string().max(1000).default(''),workspace:text}).parse(req.body);
    const user=res.locals.user.id; platform.require(await platform.workspaceRole(user,b.workspace),'write');
    const p={id:id(),name:b.name,description:b.description,created_at:now(),workspace_id:b.workspace};
    await db.transaction(async c=>{
      await c.query('INSERT INTO projects VALUES (?,?,?,?)',[p.id,p.name,p.description,p.created_at]);
      await c.query('INSERT INTO project_workspaces VALUES (?,?)',[p.id,b.workspace]);
      await c.query('INSERT INTO environments VALUES (?,?),(?,?)',[p.id,'development',p.id,'production']);
      await platform.audit(c,b.workspace,user,'project.created',p.id);
    }); res.status(201).json(p);
  }));
  const projectRouter=express.Router({mergeParams:true});
  projectRouter.use(wrap(async(req,res,next)=>{
    const project=param(req,'project');
    res.locals.access=await platform.projectAccess(res.locals.user.id,project);
    next();
  }));
  const write=(res:Response)=>platform.require(res.locals.access.role,'write');
  const admin=(res:Response)=>platform.require(res.locals.access.role,'admin');
  const audit=async(res:Response,action:string,resource:string)=>platform.audit(db,res.locals.access.workspace,res.locals.user.id,action,resource);
  projectRouter.get('/',wrap(async(req,res)=>res.json((await db.query('SELECT * FROM projects WHERE id=?',[param(req,'project')]))[0])));
  projectRouter.patch('/',wrap(async(req,res)=>{
    write(res);const p=param(req,'project'), b=z.object({name:text,description:z.string().max(1000)}).parse(req.body);
    await db.query('UPDATE projects SET name=?,description=? WHERE id=?',[b.name,b.description,p]);
    await audit(res,'project.updated',p);res.json({ok:true});
  }));
  projectRouter.get('/environments',wrap(async(req,res)=>{
    res.json(await db.query('SELECT name FROM environments WHERE project_id=? ORDER BY name',[param(req,'project')]));
  }));
  projectRouter.post('/environments',wrap(async(req,res)=>{
    write(res);const p=param(req,'project'), name=z.string().regex(/^[a-z][a-z0-9-]{0,39}$/).parse(req.body.name);
    await db.query('INSERT INTO environments VALUES (?,?) ON CONFLICT DO NOTHING',[p,name]);
    await audit(res,'environment.created',name);res.status(201).json({name});
  }));
  projectRouter.get('/keys',wrap(async(req,res)=>{
    admin(res); res.json(await db.query('SELECT id,name,created_at FROM api_keys WHERE project_id=?',[param(req,'project')]));
  }));
  projectRouter.post('/keys',wrap(async(req,res)=>{
    admin(res); const p=param(req,'project'), name=text.parse(req.body.name), token='tp_'+randomBytes(32).toString('base64url'), key=id();
    await db.query('INSERT INTO api_keys VALUES (?,?,?,?,?)',[key,p,name,digest(token),now()]);
    await audit(res,'key.created',key); res.status(201).json({id:key,token,name});
  }));
  projectRouter.delete('/keys/:key',wrap(async(req,res)=>{
    admin(res); await db.query('DELETE FROM api_keys WHERE id=? AND project_id=?',[param(req,'key'),param(req,'project')]);
    await audit(res,'key.revoked',param(req,'key')); res.json({ok:true});
  }));
  projectRouter.post('/members',wrap(async(req,res)=>{
    admin(res); const p=param(req,'project'), b=z.object({user:text,role:z.enum(['Developer','Viewer'])}).parse(req.body);
    const member=await platform.workspaceRole(b.user,res.locals.access.workspace);
    if (member==='Owner' || member==='Admin') throw new HttpError(400,'Workspace administrators already have access');
    await db.transaction(async c=>{
      await c.query('INSERT INTO project_members VALUES (?,?,?) ON CONFLICT (project_id,user_id) DO UPDATE SET role=excluded.role',[p,b.user,b.role]);
      await c.query('INSERT INTO project_policies VALUES (?,?) ON CONFLICT (project_id) DO UPDATE SET restricted=excluded.restricted',[p,1]);
    });
    await audit(res,'project.member.updated',b.user); res.json({ok:true});
  }));
  projectRouter.get('/members',wrap(async(req,res)=>{
    admin(res);res.json(await db.query('SELECT m.user_id,u.email,m.role FROM project_members m JOIN users u ON u.id=m.user_id WHERE m.project_id=?',[param(req,'project')]));
  }));
  projectRouter.delete('/members/:user',wrap(async(req,res)=>{
    admin(res);await db.query('DELETE FROM project_members WHERE project_id=? AND user_id=?',[param(req,'project'),param(req,'user')]);
    await audit(res,'project.member.removed',param(req,'user'));res.json({ok:true});
  }));
  projectRouter.patch('/access',wrap(async(req,res)=>{
    admin(res);const p=param(req,'project'), restricted=z.boolean().parse(req.body.restricted);
    await db.query('INSERT INTO project_policies VALUES (?,?) ON CONFLICT (project_id) DO UPDATE SET restricted=excluded.restricted',[p,restricted?1:0]);
    await audit(res,'project.access.updated',p);res.json({ok:true});
  }));
  projectRouter.post('/samples',wrap(async(req,res)=>{
    write(res); const p=param(req,'project'), b=sampleSchema.parse(req.body);
    const s={service:b.service,environment:b.environment,kind:b.kind,message:b.message,duration_ms:b.duration_ms,status:b.status,id:id(),project_id:p,timestamp:b.timestamp || now(),demo:b.source==='sample'?1:0,details:JSON.stringify(b.details || {})};
    const incident=await ingest(db,s); res.status(201).json({...s,incident});
  }));
  projectRouter.get('/samples',wrap(async(req,res)=>{
    const p=param(req,'project'), kind=String(req.query.kind || ''), service=String(req.query.service || '');
    const rows=await telemetryRows(db,p,{kind,service,includeSample:req.query.includeSample==='true',limit:200});
    res.json(rows);
  }));
  projectRouter.get('/traces/:trace',wrap(async(req,res)=>{
    const trace=param(req,'trace');
    if (!/^[a-f0-9]{32}$/i.test(trace)) throw new HttpError(400,'Invalid trace ID');
    const source=z.enum(['application','sample','all']).optional().parse(req.query.source);
    const rows=await telemetryRows(db,param(req,'project'),{trace,source,includeSample:req.query.includeSample==='true',limit:20000});
    res.json(rows);
  }));
  projectRouter.get('/analytics',wrap(async(req,res)=>{
    const range=rangeSchema.parse(req.query.range);
    const filter=z.string().max(100);
    const source=z.enum(['application','sample','all']).default('application').parse(req.query.source);
    res.json(await analytics(db,param(req,'project'),range,filter.parse(req.query.service || ''),filter.parse(req.query.environment || ''),source));
  }));
  projectRouter.get('/telemetry',wrap(async(req,res)=>{
    const q=z.object({kind:z.enum(['','trace','log','metric','deployment']).default(''),
      service:z.string().max(100).default(''),environment:z.string().max(100).default(''),
      search:z.string().max(200).default(''),severity:z.enum(['','debug','info','warn','error']).default(''),
      includeSample:z.enum(['true','false']).default('false'),page:z.coerce.number().int().min(0).max(10000).default(0),
      source:z.enum(['application','sample','all']).optional(),
      range:rangeSchema}).parse(req.query);
    const {rangeStart}=await import('./observability.js');
    const rows=await telemetryRows(db,param(req,'project'),{...q,includeSample:q.includeSample==='true',since:rangeStart(q.range),limit:51,offset:q.page*50});
    res.json({rows:rows.slice(0,50),hasMore:rows.length>50,page:q.page});
  }));
  projectRouter.get('/incidents',wrap(async(req,res)=>{
    const p=param(req,'project');
    const source=z.enum(['application','sample','all']).optional().parse(req.query.source) || (req.query.includeSample==='true'?'all':'application');
    res.json(await db.query("SELECT * FROM incidents WHERE project_id=? AND (?='' OR status=?) AND (?='all' OR is_sample=?) ORDER BY updated_at DESC LIMIT 200",[p,String(req.query.status || ''),String(req.query.status || ''),source,source==='sample'?1:0]));
  }));
  projectRouter.get('/incidents/:incident',wrap(async(req,res)=>res.json(await incidentDetail(db,param(req,'project'),param(req,'incident')))));
  projectRouter.patch('/incidents/:incident',wrap(async(req,res)=>{
    write(res); const p=param(req,'project'), incident=param(req,'incident');
    await incidentDetail(db,p,incident);
    const b=z.object({status:z.enum(['Open','Investigating','Identified','Resolved','Closed'])}).parse(req.body);
    await db.transaction(async c=>{
      await c.query('UPDATE incidents SET status=?,updated_at=? WHERE id=?',[b.status,now(),incident]);
      await c.query('INSERT INTO incident_events VALUES (?,?,?,?,?,?)',[id(),incident,null,'status','Status changed to '+b.status,now()]);
    }); await audit(res,'incident.status',incident); res.json({ok:true});
  }));
  projectRouter.post('/incidents/:incident/notes',wrap(async(req,res)=>{
    write(res); const incident=param(req,'incident'); await incidentDetail(db,param(req,'project'),incident);
    const message=z.string().trim().min(1).max(2000).parse(req.body.message);
    await db.query('INSERT INTO incident_events VALUES (?,?,?,?,?,?)',[id(),incident,null,'note',message,now()]);
    res.status(201).json({ok:true});
  }));
  projectRouter.post('/incidents/:incident/assign',wrap(async(req,res)=>{
    write(res);const incident=param(req,'incident');await incidentDetail(db,param(req,'project'),incident);
    const target=z.string().nullable().parse(req.body.user);
    if(target) await platform.projectAccess(target,param(req,'project'));
    await db.transaction(async c=>{
      if(target) await c.query('INSERT INTO incident_assignments VALUES (?,?) ON CONFLICT (incident_id) DO UPDATE SET user_id=excluded.user_id',[incident,target]);
      else await c.query('DELETE FROM incident_assignments WHERE incident_id=?',[incident]);
      await c.query('INSERT INTO incident_events VALUES (?,?,?,?,?,?)',[id(),incident,null,'assignment',target?'Incident assigned':'Incident unassigned',now()]);
    });res.json({ok:true});
  }));
  projectRouter.post('/incidents/:incident/investigate',wrap(async(req,res)=>{
    write(res); const p=param(req,'project'), incident=param(req,'incident'); await incidentDetail(db,p,incident);
    const investigation=id(), at=now();
    await db.query('INSERT INTO investigations (id,incident_id,status,report,created_at,updated_at) VALUES (?,?,?,?,?,?)',[investigation,incident,'Pending',null,at,at]);
    await db.query("UPDATE incidents SET status='Investigating',updated_at=? WHERE id=?",[at,incident]);
    const job=await jobs.schedule(p,'investigation',{investigation});
    res.status(202).json({investigation,job});
  }));
  async function investigationFor(p:string,i:string) {
    const row=(await db.query('SELECT v.* FROM investigations v JOIN incidents n ON n.id=v.incident_id WHERE v.id=? AND n.project_id=?',[i,p]))[0];
    if (!row) throw new HttpError(404,'Investigation not found');
    return row;
  }
  projectRouter.get('/investigations/:investigation',wrap(async(req,res)=>{
    const i=param(req,'investigation'), row=await investigationFor(param(req,'project'),i);
    res.json({...row,report:row.report?JSON.parse(row.report):null,
      steps:await db.query('SELECT * FROM investigation_steps WHERE investigation_id=? ORDER BY created_at',[i]),
      messages:await db.query('SELECT * FROM investigation_messages WHERE investigation_id=? ORDER BY created_at',[i]),
      proposals:await db.query('SELECT * FROM proposals WHERE investigation_id=? ORDER BY created_at DESC',[i])});
  }));
  projectRouter.post('/investigations/:investigation/ask',wrap(async(req,res)=>{
    write(res); const i=param(req,'investigation'), row=await investigationFor(param(req,'project'),i);
    if (!row.report) throw new HttpError(409,'Investigation is not complete');
    const question=z.string().trim().min(1).max(1000).parse(req.body.question), report=JSON.parse(row.report);
    const documents=Object.values(report.evidence || {}).map((e:any)=>({id:e.id,name:e.name || e.path || e.service || 'Evidence',
      content:e.content || e.message || JSON.stringify(e)}));
    const answer=await knowledge('/answer',{question,documents});
    await db.query('INSERT INTO investigation_messages (id,investigation_id,question,answer,created_at) VALUES (?,?,?,?,?)',[id(),i,question,JSON.stringify(answer),now()]);
    res.json(answer);
  }));
  projectRouter.post('/investigations/:investigation/proposals',wrap(async(req,res)=>{
    write(res); const p=param(req,'project'), i=param(req,'investigation'), row=await investigationFor(p,i);
    if (!row.report) throw new HttpError(409,'Investigation is not complete');
    const proposal=id(); await db.query('INSERT INTO proposals (id,investigation_id,status,patch,validation,created_at) VALUES (?,?,?,?,?,?)',[proposal,i,'Generating','',null,now()]);
    const job=await jobs.schedule(p,'proposal',{investigation:i,proposal});
    await audit(res,'proposal.created',proposal); res.status(202).json({id:proposal,job});
  }));
  projectRouter.patch('/proposals/:proposal',wrap(async(req,res)=>{
    write(res); const p=param(req,'project'), proposal=param(req,'proposal'), b=z.object({status:z.enum(['Accepted','Rejected'])}).parse(req.body);
    const row=(await db.query('SELECT f.id,f.status FROM proposals f JOIN investigations v ON v.id=f.investigation_id JOIN incidents n ON n.id=v.incident_id WHERE f.id=? AND n.project_id=?',[proposal,p]))[0];
    if (!row) throw new HttpError(404,'Proposal not found');
    if (row.status!=='Proposed') throw new HttpError(409,'Only proposed changes can be reviewed');
    await db.query('UPDATE proposals SET status=? WHERE id=?',[b.status,proposal]);
    await audit(res,'proposal.reviewed',proposal); res.json({ok:true});
  }));
  projectRouter.post('/proposals/:proposal/validate',wrap(async(req,res)=>{
    write(res);
    if (process.env.ENABLE_DOCKER_VALIDATION!=='true') throw new HttpError(503,'Docker validation is disabled in this installation');
    const p=param(req,'project'), proposal=param(req,'proposal');
    const row=(await db.query('SELECT f.id,f.status FROM proposals f JOIN investigations v ON v.id=f.investigation_id JOIN incidents n ON n.id=v.incident_id WHERE f.id=? AND n.project_id=?',[proposal,p]))[0];
    if (!row) throw new HttpError(404,'Proposal not found');
    if (!['Proposed','Accepted'].includes(row.status)) throw new HttpError(409,'Proposal is not available for validation');
    await db.query('UPDATE proposals SET validation=? WHERE id=?',[JSON.stringify({status:'Pending'}),proposal]);
    res.status(202).json({job:await jobs.schedule(p,'validation',{proposal})});
  }));
  projectRouter.get('/documents',wrap(async(req,res)=>{
    res.json(await db.query("SELECT d.id,d.name,d.created_at, (SELECT j.status FROM jobs j WHERE j.project_id=d.project_id AND j.type='index' AND j.payload LIKE '%' || d.id || '%' ORDER BY j.created_at DESC LIMIT 1) AS status, (SELECT j.error FROM jobs j WHERE j.project_id=d.project_id AND j.type='index' AND j.payload LIKE '%' || d.id || '%' ORDER BY j.created_at DESC LIMIT 1) AS error FROM documents d WHERE d.project_id=? ORDER BY d.created_at DESC",[param(req,'project')]));
  }));
  projectRouter.post('/documents',wrap(async(req,res)=>{
    write(res); const p=param(req,'project');
    const b=z.object({name:z.string().trim().min(1).max(160),content:z.string().max(2000000).optional(),pdf:z.string().max(6500000).optional()}).parse(req.body);
    const content=b.pdf?String(await knowledge('/extract',{data:b.pdf})):b.content;
    if (!content?.trim() || content.length>2000000) throw new HttpError(400,'Document text is empty or too large');
    const doc=id(); await db.query('INSERT INTO documents VALUES (?,?,?,?,?)',[doc,p,b.name,content,now()]);
    const job=await jobs.schedule(p,'index',{document:doc}); await audit(res,'document.created',doc);
    res.status(202).json({id:doc,job});
  }));
  projectRouter.post('/documents/:document/reindex',wrap(async(req,res)=>{
    write(res); const p=param(req,'project'), d=param(req,'document');
    if (!(await db.query('SELECT id FROM documents WHERE id=? AND project_id=?',[d,p])).length) throw new HttpError(404,'Document not found');
    res.status(202).json({job:await jobs.schedule(p,'index',{document:d})});
  }));
  projectRouter.delete('/documents/:document',wrap(async(req,res)=>{
    write(res); const p=param(req,'project'), d=param(req,'document');
    await db.transaction(async c=>{
      await c.query('DELETE FROM chunks WHERE project_id=? AND document_id=?',[p,d]);
      await c.query('DELETE FROM documents WHERE project_id=? AND id=?',[p,d]);
    }); await audit(res,'document.deleted',d); res.json({ok:true});
  }));
  projectRouter.post('/knowledge-config',wrap(async(_req,res)=>res.json(await knowledge('/configuration',{}))));
  projectRouter.get('/conversations',wrap(async(_req,res)=>{
    res.json(await db.query('SELECT * FROM conversations WHERE project_id=? AND user_id=? ORDER BY updated_at DESC LIMIT 100',[param(_req,'project'),res.locals.user.id]));
  }));
  projectRouter.post('/conversations',wrap(async(req,res)=>{
    const title=z.string().trim().min(1).max(100).parse(req.body.title), conversation=id();
    await db.query('INSERT INTO conversations VALUES (?,?,?,?,?)',[conversation,param(req,'project'),res.locals.user.id,title,now()]);
    res.status(201).json({id:conversation,title});
  }));
  async function conversationFor(project:string,user:string,conversation:string) {
    const row=(await db.query('SELECT * FROM conversations WHERE id=? AND project_id=? AND user_id=?',[conversation,project,user]))[0];
    if (!row) throw new HttpError(404,'Conversation not found');
    return row;
  }
  projectRouter.get('/conversations/:conversation',wrap(async(req,res)=>{
    const c=param(req,'conversation');
    await conversationFor(param(req,'project'),res.locals.user.id,c);
    res.json(await db.query('SELECT * FROM conversation_turns WHERE conversation_id=? ORDER BY created_at LIMIT 200',[c]));
  }));
  projectRouter.post('/conversations/:conversation/ask',wrap(async(req,res)=>{
    const p=param(req,'project'), c=param(req,'conversation');
    await conversationFor(p,res.locals.user.id,c);
    const question=z.string().trim().min(1).max(1000).parse(req.body.question);
    const source=z.enum(['all','documents','repository']).default('all').parse(req.body.source);
    const turns=await db.query('SELECT question,answer FROM conversation_turns WHERE conversation_id=? ORDER BY created_at DESC LIMIT 3',[c]);
    const history=turns.reverse().map(t=>({question:t.question,answer:JSON.parse(t.answer).answer.slice(0,1500)}));
    const search=history.length?history[history.length-1].question+' '+question:question;
    const query_embedding=await knowledge('/embed',{content:search}) as number[];
    const documents=await retrieve(db,p,search,query_embedding,source);
    const answer=await knowledge('/answer',{question,documents,query_embedding,history});
    await db.query('INSERT INTO conversation_turns VALUES (?,?,?,?,?)',[id(),c,question,JSON.stringify(answer),now()]);
    await db.query('UPDATE conversations SET updated_at=? WHERE id=?',[now(),c]);
    res.json(answer);
  }));
  projectRouter.get('/evaluations',wrap(async(req,res)=>{
    const rows=await db.query('SELECT id,result,created_at FROM retrieval_evaluations WHERE project_id=? ORDER BY created_at DESC LIMIT 30',[param(req,'project')]);
    res.json(rows.map(r=>({...r,result:JSON.parse(r.result)})));
  }));
  projectRouter.get('/knowledge-sources',wrap(async(req,res)=>{
    const p=param(req,'project');
    const docs=await db.query('SELECT id,name FROM documents WHERE project_id=? ORDER BY name',[p]);
    const files=await db.query('SELECT DISTINCT file_id,path FROM repository_chunks WHERE project_id=? ORDER BY path',[p]);
    res.json([...docs.map(d=>({id:'doc:'+d.id,name:d.name,type:'documents'})),
      ...files.map(f=>({id:'repo:'+f.file_id,name:f.path,type:'repository'}))]);
  }));
  projectRouter.post('/evaluations',wrap(async(req,res)=>{
    const p=param(req,'project'), b=z.object({question:z.string().trim().min(1).max(1000),relevant:z.array(z.string().max(100)).min(1).max(100)}).parse(req.body);
    const docs=await db.query('SELECT id FROM documents WHERE project_id=?',[p]);
    const files=await db.query('SELECT DISTINCT file_id FROM repository_chunks WHERE project_id=?',[p]);
    const allowed=new Set([...docs.flatMap(d=>[d.id,'doc:'+d.id]),...files.map(f=>'repo:'+f.file_id)]);
    if (b.relevant.some(d=>!allowed.has(d))) throw new HttpError(400,'Relevant sources must belong to this project');
    const relevant=b.relevant.map(d=>d.includes(':')?d:'doc:'+d);
    const started=performance.now();
    const query_embedding=await knowledge('/embed',{content:b.question}) as number[];
    const documents=await retrieve(db,p,b.question,query_embedding);
    const retrieval_ms=Math.round((performance.now()-started)*100)/100;
    const result=await knowledge('/compare',{...b,relevant,documents,query_embedding});
    const evaluation={question:b.question,relevant,retrieval_ms,...result as object};
    await db.query('INSERT INTO retrieval_evaluations VALUES (?,?,?,?)',[id(),p,JSON.stringify(evaluation),now()]);
    res.status(201).json(evaluation);
  }));
  projectRouter.post('/ask',wrap(async(req,res)=>{
    const question=z.string().trim().min(1).max(1000).parse(req.body.question);
    const query_embedding=await knowledge('/embed',{content:question}) as number[];
    const documents=await retrieve(db,param(req,'project'),question,query_embedding);
    res.json(await knowledge('/answer',{question,documents,query_embedding}));
  }));
  projectRouter.get('/search',wrap(async(req,res)=>{
    const question=z.string().trim().min(1).max(1000).parse(req.query.q);
    res.json(await knowledge('/retrieve',{question,documents:await retrieve(db,param(req,'project'),question)}));
  }));
  projectRouter.get('/repository',wrap(async(req,res)=>{
    const p=param(req,'project');
    res.json({repository:(await db.query('SELECT repository,updated_at FROM repositories WHERE project_id=?',[p]))[0] || null,
      index:(await db.query('SELECT * FROM repository_index_status WHERE project_id=?',[p]))[0] || null,
      chunkCount:Number((await db.query('SELECT COUNT(*) AS n FROM repository_chunks WHERE project_id=?',[p]))[0].n),
      files:await db.query('SELECT path,ref,url FROM repository_files WHERE project_id=? ORDER BY path LIMIT 100',[p]),
      fileCount:Number((await db.query('SELECT COUNT(*) AS count FROM repository_files WHERE project_id=?',[p]))[0]?.count || 0),
      commits:await db.query('SELECT sha,message,url,created_at FROM repository_commits WHERE project_id=? ORDER BY created_at DESC LIMIT 20',[p]),
      changes:await db.query('SELECT sha,path,patch,url FROM repository_changes WHERE project_id=? LIMIT 150',[p]),
      sync:(await db.query("SELECT id,status,error FROM jobs WHERE project_id=? AND type='repository' ORDER BY created_at DESC LIMIT 1",[p]))[0] || null});
  }));
  projectRouter.get('/repository/files',wrap(async(req,res)=>{
    const p=param(req,'project'), q=z.object({search:z.string().max(200).default(''),page:z.coerce.number().int().min(0).max(1000).default(0)}).parse(req.query);
    const rows=await db.query("SELECT path,ref,url FROM repository_files WHERE project_id=? AND LOWER(path) LIKE ? ORDER BY path LIMIT 101 OFFSET ?",[p,'%'+q.search.toLowerCase().replaceAll('%','').replaceAll('_','')+'%',q.page*100]);
    res.json({files:rows.slice(0,100),hasNext:rows.length>100});
  }));
  projectRouter.post('/repository',wrap(async(req,res)=>{
    admin(res); const b=z.object({url:z.string().max(300),token:z.string().min(10).max(500)}).parse(req.body);
    const p=param(req,'project'), repository='https://github.com/'+repositoryName(b.url);
    if ((await db.query("SELECT id FROM jobs WHERE project_id=? AND type='repository' AND status IN ('Pending','Running')",[p])).length)
      throw new HttpError(409,'Repository synchronization is already running');
    const job=await jobs.schedule(p,'repository',{repository,token:platform.encrypt(b.token)});
    await audit(res,'repository.sync.requested',p); res.status(202).json({job});
  }));
  projectRouter.post('/repository/refresh',wrap(async(req,res)=>{
    admin(res); const p=param(req,'project');
    if ((await db.query("SELECT id FROM jobs WHERE project_id=? AND type='repository' AND status IN ('Pending','Running')",[p])).length)
      throw new HttpError(409,'Repository synchronization is already running');
    const row=(await db.query('SELECT repository,token_cipher FROM repositories WHERE project_id=?',[p]))[0];
    if (!row) throw new HttpError(404,'Repository not connected');
    const job=await jobs.schedule(p,'repository',{repository:'https://github.com/'+row.repository,token:row.token_cipher});
    await audit(res,'repository.sync.requested',p); res.status(202).json({job});
  }));
  projectRouter.get('/jobs/:job',wrap(async(req,res)=>{
    const row=(await db.query('SELECT id,type,status,attempts,error,created_at,updated_at FROM jobs WHERE id=? AND project_id=?',[param(req,'job'),param(req,'project')]))[0];
    if (!row) throw new HttpError(404,'Job not found'); res.json(row);
  }));
  app.use('/api/projects/:project',projectRouter);
  app.use((_req,res)=>res.status(404).json({error:'Not found'}));
  app.use((err:unknown,_req:Request,res:Response,_next:NextFunction)=>{
    if (err instanceof HttpError) return res.status(err.status).json({error:err.message});
    if (err instanceof z.ZodError) return res.status(400).json({error:err.issues.map(i=>i.message).join('; ')});
    const bodyError=err as {type?:string};
    if (bodyError?.type==='entity.parse.failed') return res.status(400).json({error:'Invalid JSON'});
    if (bodyError?.type==='entity.too.large') return res.status(413).json({error:'Request body too large'});
    console.error('API error',err instanceof Error?err.name:'Unknown error');
    return res.status(500).json({error:'Unable to complete request'});
  });
  return createServer(app);
}
if (process.argv[1] && import.meta.url===pathToFileURL(process.argv[1]).href) {
  const db=await connectDatabase(process.env.DATABASE_URL,process.env.TRACEPILOT_DB || 'data/tracepilot.sqlite');
  await migrate(db);
  await initTelemetry();
  await classifyLegacySamples(db);
  const platform=new Platform(db), jobs=startJobs(db,platform);
  // Backfill connections created before repository RAG was introduced.
  const legacy=await db.query("SELECT r.* FROM repositories r LEFT JOIN repository_index_status s ON s.project_id=r.project_id WHERE s.project_id IS NULL OR EXISTS (SELECT 1 FROM repository_files f WHERE f.project_id=r.project_id AND f.index_version<>?)",[CODE_INDEX_VERSION]);
  for (const r of legacy) {
    const pending=await db.query("SELECT id FROM jobs WHERE project_id=? AND type='repository' AND status IN ('Pending','Running')",[r.project_id]);
    if (!pending.length) await jobs.schedule(r.project_id,'repository',{repository:'https://github.com/'+r.repository,token:r.token_cipher});
  }
  const server=createApp(db,platform,jobs).listen(Number(process.env.PORT || 3001),process.env.HOST || '127.0.0.1',()=>console.log('TracePilot API ready'));
  const stop=()=>{server.close(()=>{void jobs.close().then(()=>db.close()).finally(()=>process.exit(0));});};
  process.on('SIGTERM',stop); process.on('SIGINT',stop);
}
