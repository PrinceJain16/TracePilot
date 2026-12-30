import {connectDatabase} from './database.js';
import {enqueue} from './engine.js';
const db=await connectDatabase(process.env.DATABASE_URL,process.env.TRACEPILOT_DB);
try {
  const repo=(await db.query("SELECT r.project_id,r.repository,r.token_cipher FROM repositories r JOIN projects p ON p.id=r.project_id WHERE p.name=? AND LOWER(r.repository) LIKE ?",['CodeForge','%/codeforge']))[0];
  if(!repo)throw new Error('Authorized CodeForge connection not found');
  const snapshot=()=>db.query('SELECT id,file_id,content_hash FROM repository_chunks WHERE project_id=? ORDER BY id',[repo.project_id]);
  const before=await snapshot();
  const pending=await db.query("SELECT id FROM jobs WHERE project_id=? AND type='repository' AND status IN ('Pending','Running')",[repo.project_id]);
  if(pending.length)throw new Error('Sync already running');
  const job=await enqueue(db,repo.project_id,'repository',{repository:'https://github.com/'+repo.repository,token:repo.token_cipher});
  let result;
  for(let i=0;i<180;i++) {
    result=(await db.query('SELECT status,error FROM jobs WHERE id=?',[job]))[0];
    if(['Completed','Failed'].includes(result.status))break;
    await new Promise(r=>setTimeout(r,1000));
  }
  if(result?.status!=='Completed')throw new Error('Repository synchronization did not complete');
  const after=await snapshot();
  const ids=new Set(before.map(c=>c.id));
  console.log(JSON.stringify({status:result.status,before:before.length,after:after.length,reusedChunks:after.filter(c=>ids.has(c.id)).length}));
} finally {await db.close();}
