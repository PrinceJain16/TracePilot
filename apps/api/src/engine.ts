import { createHash } from 'node:crypto';
import { id, now, HttpError } from './platform.js';
import type { Database, Queryable, Row } from './database.js';
import { writeTelemetry } from './telemetry.js';
import { knowledge } from './knowledge.js';
import { registry, toolNames, type ToolName } from './investigation-tools.js';
import { validatePatch } from './repository.js';

const fingerprint = (s:string) => createHash('sha256').update(s).digest('hex').slice(0,24);
export function signal(sample:Row):string|null {
  const configured=Number(process.env.SLOW_REQUEST_MS || 1000);
  const slowThreshold=Number.isFinite(configured) && configured>0?configured:1000;
  if (sample.kind === 'trace' && sample.duration_ms >= slowThreshold && sample.status !== 'error') return 'slow request';
  if (sample.status !== 'error' || !['trace','log'].includes(sample.kind)) return null;
  let details:Row = {};
  try {details=JSON.parse(sample.details || '{}');} catch {}
  const description=String(details.exception_type || sample.message).toLowerCase()
    .replace(/[0-9a-f]{8}-[0-9a-f-]{27,}/g,'<id>').replace(/\b\d+\b/g,'<n>').trim();
  return description === 'http request' ? 'http error' : description;
}
export async function detect(c:Queryable, sample:Row) {
  const pattern=signal(sample);
  if (!pattern) return null;
  const fp=fingerprint([sample.service,sample.environment,pattern,...(sample.demo?['sample']:[])].join('|'));
  const bucket=String(Math.floor(Date.parse(sample.timestamp)/900000));
  const incident=id(), at=now();
  await c.query('INSERT INTO incidents (id,project_id,title,service,environment,fingerprint,bucket,status,severity,created_at,updated_at,is_sample) VALUES (?,?,?,?,?,?,?,?,?,?,?,?) ON CONFLICT (project_id,fingerprint,bucket) DO NOTHING',
    [incident,sample.project_id,sample.service + ': ' + (sample.status==='error'?String(sample.message).slice(0,120):pattern),
      sample.service,sample.environment,fp,bucket,'Open',sample.status==='error'?'High':'Medium',at,at,sample.demo?1:0]);
  const existing=(await c.query('SELECT id FROM incidents WHERE project_id=? AND fingerprint=? AND bucket=?',[sample.project_id,fp,bucket]))[0];
  await c.query('UPDATE incidents SET updated_at=? WHERE id=?',[at,existing.id]);
  await c.query('INSERT INTO incident_events VALUES (?,?,?,?,?,?)',[id(),existing.id,sample.id,'signal',sample.message,at]);
  return existing.id as string;
}
export async function ingest(db:Database,sample:Row) {
  await writeTelemetry(db,[sample]);
  return db.transaction(c=>detect(c,sample));
}
export async function incidentDetail(db:Queryable,project:string,incident:string):Promise<Row> {
  const row=(await db.query('SELECT * FROM incidents WHERE id=? AND project_id=?',[incident,project]))[0];
  if (!row) throw new HttpError(404,'Incident not found');
  const events=await db.query('SELECT * FROM incident_events WHERE incident_id=? ORDER BY created_at DESC',[incident]);
  const investigations=await db.query('SELECT * FROM investigations WHERE incident_id=? ORDER BY created_at DESC',[incident]);
  const assignment=(await db.query('SELECT u.id,u.email FROM incident_assignments a JOIN users u ON u.id=a.user_id WHERE a.incident_id=?',[incident]))[0] || null;
  return {...row,events,assignment,investigations:investigations.map(i=>({...i,report:i.report?JSON.parse(i.report):null}))};
}
export async function enqueue(db:Database,project:string,type:string,payload:Row) {
  const job=id(), at=now();
  await db.query('INSERT INTO jobs (id,project_id,type,payload,status,attempts,created_at,updated_at) VALUES (?,?,?,?,?,?,?,?)',
    [job,project,type,JSON.stringify(payload),'Pending',0,at,at]);
  return job;
}
export async function gather(db:Database, project:string, incident:string) {
  const {record,tools}=await registry(db,project,incident);
  const results=await Promise.all(toolNames.map(name=>tools[name]()));
  return contextFrom(record,Object.fromEntries(toolNames.map((name,i)=>[name,results[i]])));
}
function contextFrom(record:Row, results:Record<string,unknown>) {
  return {incident:record,telemetry:results.search_logs || [],traces:results.get_trace_details || [],
    metrics:results.get_service_metrics || {},deployments:results.get_deployment_history || [],
    commits:results.get_commit_details || [],source:(results.search_repository_code as {path:string;content:string}[]) || [],
    history:results.search_historical_incidents || [],documents:results.search_documentation || []};
}
export async function runInvestigation(db:Database,project:string,investigation:string) {
  const row=(await db.query('SELECT i.*, n.project_id FROM investigations i JOIN incidents n ON n.id=i.incident_id WHERE i.id=? AND n.project_id=?',[investigation,project]))[0];
  if (!row) throw new Error('Investigation not found');
  await db.query('UPDATE investigations SET status=?,error=NULL,updated_at=? WHERE id=?',['Running',now(),investigation]);
  await db.query('DELETE FROM investigation_steps WHERE investigation_id=?',[investigation]);
  const {record,tools}=await registry(db,project,row.incident_id);
  const plan=await knowledge('/plan',{incident:{title:record.title,service:record.service},tools:toolNames}) as {tools:string[]};
  const selected=[...new Set(['search_logs',...plan.tools])].filter((n):n is ToolName=>toolNames.includes(n as ToolName)).slice(0,8);
  const results:Record<string,unknown>={};
  for (const tool of selected) {
    const result=await tools[tool]();
    results[tool]=result;
    await db.query('INSERT INTO investigation_steps VALUES (?,?,?,?,?)',[id(),investigation,tool,JSON.stringify(result),now()]);
  }
  const context=contextFrom(record,results);
  const report=await knowledge('/investigate',context);
  await db.query('UPDATE investigations SET status=?,report=?,updated_at=? WHERE id=?',['Completed',JSON.stringify(report),now(),investigation]);
}
export async function generateProposal(db:Database,project:string,investigation:string,proposal:string) {
  const row=(await db.query('SELECT v.* FROM investigations v JOIN incidents n ON n.id=v.incident_id WHERE v.id=? AND n.project_id=?',[investigation,project]))[0];
  if (!row?.report) throw new Error('Completed investigation not found');
  const refs=await db.query('SELECT DISTINCT ref FROM repository_files WHERE project_id=?',[project]);
  const ref=refs[0]?.ref;
  if (!ref || refs.length!==1) throw new Error('A single indexed repository revision is required');
  const context=await gather(db,project,row.incident_id);
  const result=await knowledge('/proposal',{...context,report:JSON.parse(row.report)}) as {patch:string;provider:string};
  validatePatch(result.patch,context.source);
  await db.query("UPDATE proposals SET patch=?,provider=?,source_ref=?,status='Proposed' WHERE id=? AND investigation_id=?",[result.patch,result.provider,ref,proposal,investigation]);
}
