// Uses a dedicated local verification account and synthetic telemetry only.
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { randomBytes } from 'node:crypto';
import { setTimeout as sleep } from 'node:timers/promises';

const account=JSON.parse(await readFile('data/verification-account.json','utf8'));
const project=process.env.TRACEPILOT_PROJECT_ID;
assert(project,'Configure TRACEPILOT_PROJECT_ID');
const base=process.env.TRACEPILOT_URL || 'http://127.0.0.1:5173/api';
let access='';
async function api(path,body,method) {
  const response=await fetch(base+path,{method:method || (body===undefined?'GET':'POST'),
    headers:{'Content-Type':'application/json',...(access?{Authorization:'Bearer '+access}:{})},
    body:body===undefined?undefined:JSON.stringify(body),signal:AbortSignal.timeout(180000)});
  if (!response.ok) throw new Error('API request failed '+path+' ('+response.status+')');
  return response.json();
}
async function waitFor(fn,description) {
  for (let i=0;i<120;i++) {
    const result=await fn();
    if (result) return result;
    await sleep(1500);
  }
  throw new Error(description+' timed out');
}
const session=await api('/auth/login',account);
access=session.access;
const p='/projects/'+project;
const traceId=randomBytes(16).toString('hex'), root=randomBytes(8).toString('hex'), child=randomBytes(8).toString('hex');
const end=BigInt(Date.now())*1000000n;
const attributes=[{key:'service.name',value:{stringValue:'verification-orders'}},
  {key:'deployment.environment.name',value:{stringValue:'verification'}}];
const resource={attributes};
const spans=[{traceId,spanId:root,name:'POST /orders',kind:2,startTimeUnixNano:String(end-1500000000n),
  endTimeUnixNano:String(end),status:{code:2,message:'Database connection timeout'}},
  {traceId,spanId:child,parentSpanId:root,name:'database query',kind:3,startTimeUnixNano:String(end-1000000000n),
  endTimeUnixNano:String(end),status:{code:2,message:'Database connection timeout'}}];
const payloads={
  traces:{resourceSpans:[{resource,scopeSpans:[{spans}]}]},
  logs:{resourceLogs:[{resource,scopeLogs:[{logRecords:[{traceId,spanId:child,timeUnixNano:String(end),
    severityNumber:17,body:{stringValue:'Database connection timeout'}}]}]}]},
  metrics:{resourceMetrics:[{resource,scopeMetrics:[{metrics:[{name:'database.pool.used',unit:'{connection}',
    gauge:{dataPoints:[{timeUnixNano:String(end),asDouble:4}]}}]}]}]}
};
for (const [signal,payload] of Object.entries(payloads)) {
  const response=await fetch('http://127.0.0.1:4318/v1/'+signal,{method:'POST',
    headers:{'Content-Type':'application/json'},body:JSON.stringify(payload)});
  if (!response.ok) throw new Error('Collector '+signal+' failed ('+response.status+')');
}
const correlated=await waitFor(async()=>{
  const rows=await api(p+'/traces/'+traceId);
  return rows.length>=3?rows:null;
},'Correlated telemetry');
assert(correlated.some(r=>JSON.parse(r.details).parent_span_id===root));
assert(correlated.some(r=>r.kind==='log' && r.status==='error'));
const metrics=await waitFor(async()=>{
  const rows=await api(p+'/samples?kind=metric');
  return rows.some(r=>r.message==='database.pool.used')?rows:null;
},'Metric ingestion');
const doc=await api(p+'/documents',{name:'Verification runbook',content:'The orders service uses a database connection pool. Check database limits before increasing pool capacity.'});
await waitFor(async()=>{
  const job=await api(p+'/jobs/'+doc.job);
  if (job.status==='Failed') throw new Error('Indexing failed');
  return job.status==='Completed';
},'Document indexing');
const search=await api(p+'/search?q='+encodeURIComponent('database connection pool capacity'));
assert(search.length);
const answer=await api(p+'/ask',{question:'What should be checked before increasing pool capacity?'});
assert.equal(answer.provider,'gemini');
assert(answer.citations.length && answer.citations.every(c=>search.some(s=>s.id===c.id)));
const incidents=await api(p+'/incidents');
const incident=incidents.find(i=>i.service==='verification-orders');
assert(incident);
const started=await api(p+'/incidents/'+incident.id+'/investigate',{});
const investigation=await waitFor(async()=>{
  const result=await api(p+'/investigations/'+started.investigation);
  if (result.status==='Failed') throw new Error('Investigation failed');
  return result.status==='Completed'?result:null;
},'Investigation');
assert.equal(investigation.report.provider,'gemini');
assert(investigation.report.citations.length);
assert(investigation.report.citations.every(id=>investigation.report.evidence[id]));
console.log(JSON.stringify({correlatedRecords:correlated.length,metricsVerified:!!metrics.length,
  searchResults:search.length,answerProvider:answer.provider,citations:answer.citations.length,
  investigationProvider:investigation.report.provider,evidenceRecords:Object.keys(investigation.report.evidence).length,
  toolsExecuted:investigation.steps.length},null,2));
