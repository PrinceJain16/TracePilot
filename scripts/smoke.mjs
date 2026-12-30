import assert from 'node:assert/strict';
import {randomUUID} from 'node:crypto';
const base=process.env.TRACEPILOT_URL || 'http://127.0.0.1:5173/api';
let access='';
async function api(path,body) {
  const r=await fetch(base+path,{method:body===undefined?'GET':'POST',
    headers:{'Content-Type':'application/json',Authorization:'Bearer '+access},
    body:body===undefined?undefined:JSON.stringify(body),signal:AbortSignal.timeout(180000)});
  if(!r.ok) throw new Error(path+' '+r.status);
  return r.json();
}
const user=await api('/auth/register',{email:'smoke-'+randomUUID()+'@example.test',password:randomUUID(),workspace:'Smoke workspace'});
access=user.access;
const [workspace]=await api('/workspaces');
const project=await api('/projects',{name:'Smoke verification',workspace:workspace.id});
const p='/projects/'+project.id;
async function wait(fn) {
  for(let i=0;i<180;i++){const r=await fn();if(r.status==='Completed')return r;if(r.status==='Failed')throw new Error('Verification job failed');await new Promise(r=>setTimeout(r,1000));}
  throw new Error('Verification timed out');
}
const sample=await api(p+'/samples',{service:'smoke-orders',environment:'verification',kind:'log',
  message:'Database connection timeout',duration_ms:0,status:'error',source:'sample'});
assert(sample.incident);
assert.equal((await api(p+'/incidents')).length,0);
const started=await api(p+'/incidents/'+sample.incident+'/investigate',{});
const investigation=await wait(()=>api(p+'/investigations/'+started.investigation));
assert(investigation.report.hypotheses.length);
const document=await api(p+'/documents',{name:'Orders guide',content:'Orders persist checkout data in the database.'});
await wait(()=>api(p+'/jobs/'+document.job));
const answer=await api(p+'/ask',{question:'Where does checkout persist data?'});
assert(answer.citations.length);
console.log(JSON.stringify({project:project.id,investigation:started.investigation,citations:answer.citations.length},null,2));
