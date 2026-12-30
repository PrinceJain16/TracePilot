import { spawn } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import assert from 'node:assert/strict';
const base=process.env.TRACEPILOT_URL || 'http://127.0.0.1:3001/api';
let access='';
async function api(path,body) {
  const r=await fetch(base+path,{method:body===undefined?'GET':'POST',headers:{'Content-Type':'application/json',Authorization:'Bearer '+access},
    body:body===undefined?undefined:JSON.stringify(body)});
  if(!r.ok) throw new Error(path+' '+r.status+' '+await r.text());
  return r.json();
}
const user=await api('/auth/register',{email:'demo-test-'+randomUUID()+'@example.test',password:randomUUID(),workspace:'Demo test'});
access=user.access;
const [workspace]=await api('/workspaces');
const project=await api('/projects',{name:'Instrumented demo',workspace:workspace.id});
const p='/projects/'+project.id;
const key=await api(p+'/keys',{name:'Demo test'});
const child=spawn(process.execPath,['--import','tsx','demo/sample-service.ts'],{
  env:{...process.env,TRACEPILOT_PROJECT_ID:project.id,TRACEPILOT_API_KEY:key.token},stdio:'inherit'});
try {
  let ready=false;
  for(let i=0;i<30;i++) {
    try {await fetch('http://127.0.0.1:3002/not-found');ready=true;break;} catch {}
    await new Promise(r=>setTimeout(r,500));
  }
  assert(ready,'Sample service did not start');
  for(const [scenario,status] of [['normal',200],['deploy',200],['database',500],['slow',200],['error',500]]) {
    const response=await fetch('http://127.0.0.1:3002/products?scenario='+scenario);
    assert.equal(response.status,status,scenario);
  }
  await new Promise(r=>setTimeout(r,1500));
  const incidents=await api(p+'/incidents?includeSample=true');
  assert(incidents.some(i=>i.title.toLowerCase().includes('connection')));
  assert(incidents.some(i=>i.title.includes('slow request')));
  const logs=await api(p+'/samples?kind=log&includeSample=true'), metrics=await api(p+'/samples?kind=metric&includeSample=true'), deployments=await api(p+'/samples?kind=deployment&includeSample=true');
  assert.equal((await api(p+'/incidents')).length,0);
  assert(logs.length && metrics.length && deployments.length);
  console.log(JSON.stringify({project:project.id,incidents:incidents.length,logs:logs.length,metrics:metrics.length,deployments:deployments.length},null,2));
} finally {child.kill();}
