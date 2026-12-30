import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';
import {promisify} from 'node:util';
import {execFile} from 'node:child_process';
import {setTimeout as sleep} from 'node:timers/promises';
const run=promisify(execFile), account=JSON.parse(await readFile('data/verification-account.json','utf8'));
const project=process.env.TRACEPILOT_PROJECT_ID, base=process.env.TRACEPILOT_URL || 'http://127.0.0.1:5173/api';
assert(project,'Set TRACEPILOT_PROJECT_ID');
async function snapshot() {
  const login=await fetch(base+'/auth/login',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify(account)});
  if(!login.ok)throw new Error('Login unavailable');
  const {access}=await login.json();
  async function get(path){const r=await fetch(base+'/projects/'+project+path,{headers:{Authorization:'Bearer '+access}});if(!r.ok)throw new Error('Read unavailable');return r.json();}
  const telemetry=await get('/telemetry?range=30d'), docs=await get('/documents');
  return {records:telemetry.rows.map(r=>r.id).sort(),documents:docs.map(d=>d.id).sort()};
}
const before=await snapshot();
assert(before.records.length && before.documents.length,'Verification project needs telemetry and documents');
await run('docker',['compose','restart','postgres','redis','clickhouse'],{timeout:120000});
await run('docker',['compose','up','-d','--wait','postgres','redis','clickhouse'],{timeout:180000});
await run('docker',['compose','restart','knowledge','api'],{timeout:120000});
let after;
for(let i=0;i<60;i++){try{after=await snapshot();break;}catch{await sleep(2000);}}
assert(after,'Services failed to recover');
assert.deepEqual(after,before);
console.log(JSON.stringify({persistedRecords:before.records.length,persistedDocuments:before.documents.length,servicesRestarted:true}));
