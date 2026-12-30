import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { randomBytes, randomUUID } from 'node:crypto';

const base=process.env.TRACEPILOT_URL || 'http://127.0.0.1:5173/api';
const account=JSON.parse(await readFile('data/verification-account.json','utf8'));
async function call(path,body,token='',method) {
  return fetch(base+path,{method:method || (body===undefined?'GET':'POST'),
    headers:{'Content-Type':'application/json',...(token?{Authorization:'Bearer '+token}:{})},
    body:body===undefined?undefined:JSON.stringify(body)});
}
const owner=await (await call('/auth/login',account)).json();
const email='viewer-'+randomUUID()+'@example.test';
const viewer=await (await call('/auth/register',{email,password:randomBytes(24).toString('base64url'),workspace:'Isolation test'})).json();
const [workspace]=await (await call('/workspaces',undefined,owner.access)).json();
const project=process.env.TRACEPILOT_PROJECT_ID;
const path='/projects/'+project;
assert.equal((await call(path+'/proposals/unused/validate',{},owner.access)).status,503);
assert.equal((await call(path,undefined,viewer.access)).status,404);
assert.equal((await call('/workspaces/'+workspace.id+'/members',{email,role:'Viewer'},owner.access)).status,200);
try {
  assert.equal((await call(path,undefined,viewer.access)).status,200);
  assert.equal((await call(path+'/keys',{name:'Forbidden'},viewer.access)).status,403);
  assert.equal((await call(path+'/samples',{service:'orders'},viewer.access)).status,403);
} finally {
  assert.equal((await call('/workspaces/'+workspace.id+'/members/'+viewer.user.id,undefined,owner.access,'DELETE')).status,200);
}
assert.equal((await call(path,undefined,viewer.access)).status,404);
console.log('Docker-backed workspace isolation and viewer authorization passed.');
