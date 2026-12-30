import test from 'node:test';
import assert from 'node:assert/strict';
import { connectDatabase } from './database.js';
import { migrate } from './migrations.js';
import { Platform } from './platform.js';
import { createApp } from './server.js';
import { startJobs } from './jobs.js';
import { signal } from './engine.js';
import { validatePatch, repositoryName, syncRepository } from './repository.js';
import { decodeOtlp } from './otlp.js';
import {retrieve} from './knowledge.js';

test('signals and patch validation',()=>{
  assert.equal(signal({kind:'trace',status:'ok',duration_ms:1200}),'slow request');
  assert.equal(signal({kind:'log',status:'ok',duration_ms:0}),null);
  const patch='--- a/file.js\n+++ b/file.js\n@@ -1,1 +1,1 @@\n-old\n+new\n';
  assert.equal(validatePatch(patch,[{path:'file.js',content:'old\n'}])[0].content,'new\n');
  assert.throws(()=>validatePatch(patch,[{path:'other.js',content:'old\n'}]));
  assert.throws(()=>validatePatch(patch.replaceAll('file.js','../file.js'),[{path:'../file.js',content:'old\n'}]));
  assert.throws(()=>validatePatch(patch.replaceAll('file.js','C:/file.js'),[{path:'C:/file.js',content:'old\n'}]));
  assert.throws(()=>validatePatch(patch+patch,[{path:'file.js',content:'old\n'}]));
  assert.throws(()=>repositoryName('https://github.com.evil.test/owner/repo'));
});

test('OTLP signals preserve correlation and reject oversized batches',()=>{
  const resource={resource:{attributes:[{key:'service.name',value:{stringValue:'orders'}}]}};
  const traces=decodeOtlp('p','traces',{resourceSpans:[{...resource,scopeSpans:[{spans:[{
    name:'checkout',traceId:'abc',spanId:'def',startTimeUnixNano:'1000000000',endTimeUnixNano:'2000000000',
    status:{code:'STATUS_CODE_ERROR'}}]}]}]});
  assert.equal(traces[0].status,'error');
  assert.equal(traces[0].duration_ms,1000);
  assert.equal(JSON.parse(traces[0].details).trace_id,'abc');
  const logs=decodeOtlp('p','logs',{resourceLogs:[{...resource,scopeLogs:[{logRecords:[{
    body:{stringValue:'failure'},severityNumber:17,timeUnixNano:'1000000000'}]}]}]});
  assert.equal(logs[0].status,'error');
  const metrics=decodeOtlp('p','metrics',{resourceMetrics:[{...resource,scopeMetrics:[{metrics:[{
    name:'queue',gauge:{dataPoints:[{asInt:'4',timeUnixNano:'1000000000'}]}}]}]}]});
  assert.equal(JSON.parse(metrics[0].details).value,'4');
  assert.throws(()=>decodeOtlp('p','logs',{resourceLogs:[{scopeLogs:[{logRecords:Array(1001).fill({})}]}]}));
});

test('GitHub sync indexes pinned source and commit changes using simulated responses',async()=>{
  const db=await connectDatabase(undefined,':memory:');
  await migrate(db);
  const platform=new Platform(db,'test-secret-with-at-least-32-characters');
  await db.query('INSERT INTO projects VALUES (?,?,?,?)',['p','Test','','2026-01-01']);
  await db.query('INSERT INTO workspaces VALUES (?,?,?)',['w','Test','2026-01-01']);
  await db.query('INSERT INTO project_workspaces VALUES (?,?)',['p','w']);
  const original=globalThis.fetch;
  const calls:string[]=[];
  let revision='abc', entries=[{type:'blob',path:'src/orders.ts',size:4,sha:'blob'}];
  const contents:Record<string,string>={blob:'old\n',changed:'new\n',extra:'extra\n'};
  let embeddingCalls=0;
  globalThis.fetch=(async(input:RequestInfo|URL,init?:RequestInit)=>{
    const url=String(input);
    if (!url.startsWith('https://api.github.com')) {
      if (url.endsWith('/embedding-info')) return Response.json({identity:'local:test:256'});
      if (url.endsWith('/code-chunks')) {
        const content=JSON.parse(String(init?.body)).content;
        return Response.json([{content,start_line:1,end_line:1,language:'TypeScript',content_hash:content}]);
      }
      if (url.endsWith('/embeddings')) {embeddingCalls++;return Response.json([Array(256).fill(0)]);}
      throw new Error('Unexpected knowledge request');
    }
    calls.push(url);
    assert.equal((init?.headers as Record<string,string>).Authorization,'Bearer test-token');
    let body:unknown;
    if (url.endsWith('/repos/acme/orders')) body={default_branch:'main'};
    else if (url.includes('/commits?')) body=[{sha:revision,commit:{message:'Fix',author:{date:'2026-01-01'}},html_url:'https://github.com/acme/orders/commit/'+revision}];
    else if (url.includes('/git/trees/')) body={tree:entries};
    else if (url.includes('/git/blobs/')) body={content:Buffer.from(contents[url.split('/').pop()!]).toString('base64')};
    else if (url.endsWith('/commits/'+revision)) body={files:[{filename:'src/orders.ts',patch:'@@ change',blob_url:'https://github.com/acme/orders/blob/'+revision+'/src/orders.ts'}]};
    else throw new Error('Unexpected request');
    return Response.json(body);
  }) as typeof fetch;
  try {
    await syncRepository(db,platform,'p','https://github.com/acme/orders','test-token');
    assert.equal((await db.query('SELECT ref,content FROM repository_files WHERE project_id=?',['p']))[0].ref,'abc');
    assert.equal((await db.query('SELECT path FROM repository_changes WHERE project_id=?',['p']))[0].path,'src/orders.ts');
    const stored=(await db.query('SELECT token_cipher FROM repositories WHERE project_id=?',['p']))[0].token_cipher;
    assert.notEqual(stored,'test-token');
    assert.equal(platform.decrypt(stored),'test-token');
    assert.equal(calls.length,5);
    assert.equal((await db.query('SELECT count(*) AS n FROM repository_chunks'))[0].n,1);
    assert.equal(embeddingCalls,1);
    revision='def';entries=[{type:'blob',path:'src/orders.ts',size:4,sha:'changed'},{type:'blob',path:'src/extra.ts',size:6,sha:'extra'}];
    await syncRepository(db,platform,'p','https://github.com/acme/orders','test-token');
    assert.equal((await db.query('SELECT count(*) AS n FROM repository_chunks'))[0].n,2);
    revision='ghi';entries=[{type:'blob',path:'src/orders.ts',size:4,sha:'changed'}];
    const before=embeddingCalls;
    await syncRepository(db,platform,'p','https://github.com/acme/orders','test-token');
    assert.equal(embeddingCalls,before);
    assert.equal((await db.query('SELECT count(*) AS n FROM repository_chunks'))[0].n,1);
    assert.equal((await db.query('SELECT commit_sha FROM repository_chunks'))[0].commit_sha,'ghi');
    assert.deepEqual(await retrieve(db,'other-project','orders',undefined,'repository'),[]);
    assert.deepEqual(await retrieve(db,'p','orders',undefined,'documents'),[]);
    calls.length=0;
    await syncRepository(db,platform,'p','https://github.com/acme/orders','test-token');
    assert(!calls.some(url=>url.includes('/git/blobs/')));
    assert.equal((await db.query('SELECT count(*) AS n FROM repository_chunks'))[0].n,1);
  } finally {globalThis.fetch=original; await db.close();}
});
test('workspace authorization, ingestion and incident grouping',async()=>{
  const db=await connectDatabase(undefined,':memory:');
  await migrate(db);
  const platform=new Platform(db,'test-secret-with-at-least-32-characters');
  const jobs=startJobs(db,platform);
  const server=createApp(db,platform,jobs);
  await new Promise<void>(r=>server.listen(0,'127.0.0.1',r));
  const address=server.address();
  assert(address && typeof address!=='string');
  const base='http://127.0.0.1:'+address.port+'/api';
  async function request(path:string,body?:unknown,token='') {
    return fetch(base+path,{method:body===undefined?'GET':'POST',headers:{'Content-Type':'application/json',Authorization:'Bearer '+token},body:body===undefined?undefined:JSON.stringify(body)});
  }
  try {
    const register=async(email:string)=>{
      const r=await request('/auth/register',{email,password:'long-test-password',workspace:'Team'});
      assert.equal(r.status,201);return (await r.json()) as {access:string;user:{id:string}};
    };
    const a=await register('a@example.test'), b=await register('b@example.test');
    const invalid=await fetch(base+'/auth/login',{method:'POST',headers:{'Content-Type':'application/json'},body:'{'});
    assert.equal(invalid.status,400);
    assert.equal((await request('/auth/login',{email:'a@example.test',password:'wrong-password'})).status,401);
    const login=await request('/auth/login',{email:'a@example.test',password:'long-test-password'});
    const cookie=login.headers.get('set-cookie')!.split(';')[0];
    assert.match(login.headers.get('set-cookie')!,/HttpOnly/i);
    const refresh=()=>fetch(base+'/auth/refresh',{method:'POST',headers:{Cookie:cookie}});
    assert.equal((await refresh()).status,200);
    assert.equal((await refresh()).status,401);
    const workspaces=await (await request('/workspaces',undefined,a.access)).json() as {id:string}[];
    const project=await (await request('/projects',{name:'Orders',description:'',workspace:workspaces[0].id},a.access)).json() as {id:string};
    const prefix='/projects/'+project.id;
    assert.equal((await request(prefix,undefined,b.access)).status,404);
    assert.equal((await request(prefix+'/knowledge-sources',undefined,b.access)).status,404);
    assert.equal((await request(prefix+'/conversations',undefined,b.access)).status,404);
    assert.equal((await request(prefix)).status,401);
    const workspace='/workspaces/'+workspaces[0].id;
    assert.equal((await request(workspace+'/members',{email:'b@example.test',role:'Viewer'},a.access)).status,200);
    assert.equal((await request(prefix,undefined,b.access)).status,200);
    assert.equal((await request(prefix+'/samples',{service:'orders'},b.access)).status,403);
    assert.equal((await request(prefix+'/members',{user:b.user.id,role:'Viewer'},a.access)).status,200);
    const revoked=await fetch(base+workspace+'/members/'+b.user.id,{method:'DELETE',headers:{Authorization:'Bearer '+a.access}});
    assert.equal(revoked.status,200);
    assert.equal((await request(prefix,undefined,b.access)).status,404);
    const key=await (await request(prefix+'/keys',{name:'SDK'},a.access)).json() as {token:string};
    const sample={service:'orders',environment:'development',kind:'log',message:'Database connection pool exhausted',duration_ms:0,status:'error',details:{exception_type:'ConnectionTimeout'}};
    const first=await (await request(prefix+'/samples',sample,key.token)).json() as {incident:string};
    const second=await (await request(prefix+'/samples',sample,key.token)).json() as {incident:string};
    assert.equal(first.incident,second.incident);
    const marked=await (await request(prefix+'/samples',{...sample,source:'sample'},key.token)).json() as {incident:string};
    assert.notEqual(first.incident,marked.incident);
    const visible=await (await request(prefix+'/samples',undefined,a.access)).json() as {demo:number}[];
    assert.equal(visible.length,2);
    assert(visible.every(r=>r.demo===0));
    const including=await (await request(prefix+'/incidents?includeSample=true',undefined,a.access)).json() as unknown[];
    assert.equal(including.length,2);
    for (const source of ['application','sample','all']) {
      const rows=await (await request(prefix+'/telemetry?source='+source,undefined,a.access)).json() as {rows:{demo:number}[]};
      assert.equal(rows.rows.length,source==='application'?2:source==='sample'?1:3);
      const incidents=await (await request(prefix+'/incidents?source='+source,undefined,a.access)).json() as unknown[];
      assert.equal(incidents.length,source==='all'?2:1);
      const stats=await (await request(prefix+'/analytics?source='+source,undefined,a.access)).json() as {records:number};
      assert.equal(stats.records,source==='application'?2:source==='sample'?1:3);
    }
    const incidents=await (await request(prefix+'/incidents',undefined,a.access)).json() as unknown[];
    assert.equal(incidents.length,1);
    assert.equal((await request(prefix+'/samples',sample,b.access)).status,404);
    assert.equal((await request(prefix+'/incidents/'+first.incident+'/investigate',{},a.access)).status,202);
  } finally {
    await new Promise<void>(r=>server.close(()=>r()));
    await jobs.close(); await db.close();
  }
});
