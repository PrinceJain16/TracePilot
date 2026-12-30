import { Queue, Worker } from 'bullmq';
import { Redis } from 'ioredis';
import type { Database } from './database.js';
import { enqueue, runInvestigation, generateProposal } from './engine.js';
import { now, HttpError, type Platform } from './platform.js';
import { validateProposal } from './validation.js';
import { knowledge } from './knowledge.js';
import { syncRepository } from './repository.js';

function queueOptions(type:string,jobId:string) {
  return {jobId,attempts:type==='repository'?10:3,
    backoff:type==='repository'?{type:'fixed',delay:60000}:{type:'exponential',delay:1000},
    removeOnComplete:true,removeOnFail:true};
}

export function startJobs(db:Database,platform:Platform) {
  const connection=process.env.REDIS_URL ? new Redis(process.env.REDIS_URL,{maxRetriesPerRequest:null}) : undefined;
  const queue=connection ? new Queue('tracepilot',{connection}) : undefined;
  async function execute(jobId:string) {
    const claimed=(await db.query("UPDATE jobs SET status='Running',attempts=attempts+1,updated_at=? WHERE id=? AND status='Pending' RETURNING *",[now(),jobId]))[0];
    if (!claimed) return;
    const heartbeat=setInterval(()=>{void db.query('UPDATE jobs SET updated_at=? WHERE id=? AND status=\'Running\'',[now(),jobId]).catch(console.error);},30000);
    heartbeat.unref();
    try {
      const payload=JSON.parse(claimed.payload);
      if (claimed.type==='investigation') await runInvestigation(db,claimed.project_id,payload.investigation);
      else if (claimed.type==='index') {
        const doc=(await db.query('SELECT * FROM documents WHERE id=? AND project_id=?',[payload.document,claimed.project_id]))[0];
        if (doc) {
          const {identity}=await knowledge('/embedding-info',{}) as {identity:string};
          const url=process.env.KNOWLEDGE_URL || 'http://127.0.0.1:8001';
          const response=await fetch(url+'/split',{
            method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({content:doc.content}),signal:AbortSignal.timeout(120000)});
          if (!response.ok) throw new Error('Document indexing failed');
          const chunks=await response.json() as {content:string;embedding:number[];page?:number|null}[];
          for (let start=0;start<chunks.length;start+=32) {
            const batch=chunks.slice(start,start+32);
            const result=await fetch(url+'/embeddings',{method:'POST',headers:{'Content-Type':'application/json'},
              body:JSON.stringify({texts:batch.map(c=>c.content)}),signal:AbortSignal.timeout(120000)});
            if (!result.ok) throw new Error('Embedding generation failed');
            const vectors=await result.json() as number[][];
            batch.forEach((chunk,i)=>{chunk.embedding=vectors[i];});
          }
          const {id}=await import('./platform.js');
          await db.transaction(async c=>{
            await c.query('DELETE FROM chunks WHERE document_id=?',[doc.id]);
            for (const [index,chunk] of chunks.entries()) {
              const values=[id(),claimed.project_id,doc.id,index,chunk.content,JSON.stringify(chunk.embedding),chunk.page?'Page '+chunk.page:''];
              if (db.kind==='postgres') await c.query('INSERT INTO chunks (id,project_id,document_id,chunk_index,content,embedding,source_location,embedding_vector) VALUES (?,?,?,?,?,?,?,?::vector)',[...values,JSON.stringify(chunk.embedding)]);
              else await c.query('INSERT INTO chunks (id,project_id,document_id,chunk_index,content,embedding,source_location) VALUES (?,?,?,?,?,?,?)',values);
              await c.query('UPDATE chunks SET embedding_identity=? WHERE document_id=? AND chunk_index=?',[identity,doc.id,index]);
            }
          });
        }
      } else if (claimed.type==='proposal') await generateProposal(db,claimed.project_id,payload.investigation,payload.proposal);
      else if (claimed.type==='repository') await syncRepository(db,platform,claimed.project_id,payload.repository,platform.decrypt(payload.token));
      else if (claimed.type==='validation') await validateProposal(db,claimed.project_id,payload.proposal);
      else throw new Error('Unknown job type');
      await db.query("UPDATE jobs SET status='Completed',error=NULL,updated_at=? WHERE id=?",[now(),jobId]);
      if (claimed.type==='repository') await db.query("UPDATE jobs SET payload='{}' WHERE id=?",[jobId]);
    } catch(e) {
      const retry=claimed.attempts<(claimed.type==='repository' && e instanceof HttpError && e.status===429?10:3)
        && !(e instanceof HttpError && e.status===502);
      if (claimed.type==='repository' && !retry) await db.query("UPDATE jobs SET payload='{}' WHERE id=?",[jobId]);
      await db.query('UPDATE jobs SET status=?,error=?,updated_at=? WHERE id=?',[retry?'Pending':'Failed',String(e).slice(0,500),now(),jobId]);
      if (claimed.type==='investigation' && !retry) {
        const payload=JSON.parse(claimed.payload);
        await db.query("UPDATE investigations SET status='Failed',error=?,updated_at=? WHERE id=?",[e instanceof HttpError?e.message:'Investigation failed. Check service availability and retry.',now(),payload.investigation]);
      }
      if (claimed.type==='proposal' && !retry) {
        const payload=JSON.parse(claimed.payload);
        await db.query("UPDATE proposals SET status='Failed' WHERE id=?",[payload.proposal]);
      }
      if (claimed.type==='validation' && !retry) {
        const payload=JSON.parse(claimed.payload);
        await db.query('UPDATE proposals SET validation=? WHERE id=?',[JSON.stringify({status:'Failed',error:String(e)}),payload.proposal]);
      }
      throw e;
    } finally {clearInterval(heartbeat);}
  }
  const worker=connection ? new Worker('tracepilot',async job=>execute(job.id!),{connection,concurrency:2}) : undefined;
  worker?.on('error',e=>console.error('Queue worker:',e.message));
  let busy=false;
  const timer=setInterval(async()=>{
    if (busy) return;
    busy=true;
    try {
      await db.query("UPDATE jobs SET status='Pending' WHERE status='Running' AND updated_at<?",[new Date(Date.now()-300000).toISOString()]);
      if (!queue) {
        const pending=await db.query("SELECT id,attempts,updated_at FROM jobs WHERE status='Pending' ORDER BY created_at LIMIT 20");
        const ready=pending.filter(j=>!j.attempts || Date.now()-Date.parse(j.updated_at)>=1000*2**(j.attempts-1)).slice(0,2);
        await Promise.all(ready.map(j=>execute(j.id).catch(e=>console.error('Job:',String(e)))));
      } else {
        // Recover jobs committed before a Redis enqueue or interrupted during a restart.
        const pending=await db.query("SELECT id,type,attempts FROM jobs WHERE status='Pending' ORDER BY created_at LIMIT 100");
        for (const j of pending) {
          const existing=await queue.getJob(j.id);
          if (!existing) await queue.add('process',{id:j.id},queueOptions(j.type,j.id));
        }
      }
    } catch(e) {console.error('Job polling:',String(e));}
    finally {busy=false;}
  },1000);
  timer.unref();
  return {
    async schedule(project:string,type:string,payload:Record<string,unknown>) {
      const job=await enqueue(db,project,type,payload);
      if (queue) await queue.add('process',{id:job},queueOptions(type,job)).catch(e=>console.error('Queue enqueue:',String(e)));
      return job;
    },
    async close() {clearInterval(timer); await worker?.close(); await queue?.close(); await connection?.quit();}
  };
}
export type Jobs=ReturnType<typeof startJobs>;
