import { parsePatch, applyPatch } from 'diff';
import { HttpError, id, now, type Platform } from './platform.js';
import type { Database } from './database.js';
import { createHash } from 'node:crypto';
import { knowledge } from './knowledge.js';

export function repositoryName(input:string) {
  const match=input.trim().replace(/\.git$/,'').match(/^https:\/\/github\.com\/([\w.-]+)\/([\w.-]+)\/?$/);
  if (!match || !/^[a-z0-9](?:[a-z0-9-]*[a-z0-9])?$/i.test(match[1]) || ['.','..'].includes(match[2]))
    throw new HttpError(400,'Expected a GitHub repository URL');
  return match[1]+'/'+match[2];
}
async function github(path:string,token:string) {
  const response=await fetch('https://api.github.com'+path,{headers:{
    Authorization:'Bearer '+token,Accept:'application/vnd.github+json','User-Agent':'TracePilot'},redirect:'error',signal:AbortSignal.timeout(15000)});
  if (!response.ok) throw new HttpError(502,'GitHub request failed ('+response.status+')');
  return response.json() as Promise<any>;
}
const hash=(content:string)=>createHash('sha256').update(content).digest('hex');
export const CODE_INDEX_VERSION='code-v2';
export function supportedPath(path:string) {
  return /\.(ts|tsx|js|jsx|mjs|cjs|py|md|txt|go|java|sql|rs|cpp|cc|hpp|h|c|json|ya?ml)$/i.test(path) &&
    !/(^|\/)(\.[^/]+|node_modules|vendor|dist|build|coverage|target|__pycache__|\.venv|secrets?|credentials?|generated)(\/|$)/i.test(path) &&
    !/(^|\/)([^/]*(?:secret|credential|private[-_]?key)[^/]*|[^/]*\.(?:min|generated|gen|d)\.[^/]*|[^/]*\.lock|package-lock\.json)$/i.test(path) &&
    !path.split('/').some(p=>!p || p==='..' || p==='.');
}
type CodeChunk={content:string;start_line:number;end_line:number;language:string;content_hash:string};
export async function syncRepository(db:Database,platform:Platform,project:string,repository:string,token:string) {
  const repo=repositoryName(repository);
  const workspace=(await db.query('SELECT workspace_id FROM project_workspaces WHERE project_id=?',[project]))[0]?.workspace_id;
  if (!workspace) throw new HttpError(404,'Project workspace not found');
  const progress=async(status:string,processed:number,total:number,commit='',error:string|null=null)=>{
    await db.query(`INSERT INTO repository_index_status (project_id,repository,status,processed,total,chunk_count,error,last_success,commit_sha)
      VALUES (?,?,?,?,?,0,?,NULL,?) ON CONFLICT (project_id) DO UPDATE SET repository=excluded.repository,
      status=excluded.status,processed=excluded.processed,total=excluded.total,error=excluded.error,commit_sha=excluded.commit_sha`,
      [project,repo,status,processed,total,error,commit]);
  };
  await progress('Running',0,0);
  try {
  const metadata=await github('/repos/'+repo,token);
  const branch=String(metadata.default_branch);
  const commits=await github('/repos/'+repo+'/commits?per_page=20',token) as any[];
  if (!commits.length) throw new HttpError(400,'Repository has no commits');
  const ref=String(commits[0].sha);
  const tree=await github('/repos/'+repo+'/git/trees/'+ref+'?recursive=1',token);
  if (tree.truncated) throw new HttpError(400,'Repository tree is too large to index');
  const entries=(tree.tree as any[]).filter(f=>f.type==='blob' && f.size<=100000 && supportedPath(f.path));
  if (entries.length>2000) throw new HttpError(400,'Repository exceeds the 2,000 supported-file limit');
  const {identity}=await knowledge('/embedding-info',{}) as {identity:string};
  const existing=await db.query('SELECT * FROM repository_files WHERE project_id=?',[project]);
  const byPath=new Map(existing.map(f=>[f.path,f]));
  const keep=new Set<string>();
  await progress('Running',0,entries.length,ref);
  for (const [index,entry] of entries.entries()) {
    const old=byPath.get(entry.path);
    const url='https://github.com/'+repo+'/blob/'+ref+'/'+entry.path.split('/').map(encodeURIComponent).join('/');
    const indexed=old ? await db.query('SELECT DISTINCT embedding_identity FROM repository_chunks WHERE file_id=?',[old.id]):[];
    if (old && old.index_version===CODE_INDEX_VERSION && old.blob_sha===entry.sha && indexed.length===1 && indexed[0].embedding_identity===identity) {
      keep.add(entry.path);
      await db.transaction(async c=>{
        await c.query('UPDATE repository_files SET ref=?,url=? WHERE id=?',[ref,url,old.id]);
        await c.query('UPDATE repository_chunks SET repository=?,commit_sha=?,url=? WHERE file_id=?',[repo,ref,url,old.id]);
      });
    } else {
      const blob=await github('/repos/'+repo+'/git/blobs/'+entry.sha,token);
      const content=Buffer.from(blob.content,'base64').toString('utf8');
      const chunks=await knowledge('/code-chunks',{path:entry.path,content}) as CodeChunk[];
      if (chunks.length) {
        const fileId=old?.id || id();
        const vectors=new Map<string,number[]>();
        for (const chunk of chunks) {
          if (vectors.has(chunk.content_hash)) continue;
          const cached=(await db.query('SELECT embedding FROM repository_chunks WHERE project_id=? AND content_hash=? AND embedding_identity=? LIMIT 1',[project,chunk.content_hash,identity]))[0];
          if (cached) vectors.set(chunk.content_hash,JSON.parse(cached.embedding));
        }
        const missing=[...new Map(chunks.filter(c=>!vectors.has(c.content_hash)).map(c=>[c.content_hash,c])).values()];
        for (let i=0;i<missing.length;i+=32) {
          const batch=missing.slice(i,i+32);
          const embedded=await knowledge('/embeddings',{texts:batch.map(c=>c.content)}) as number[][];
          batch.forEach((c,n)=>vectors.set(c.content_hash,embedded[n]));
        }
        await db.transaction(async c=>{
          if (old) {
            await c.query('DELETE FROM repository_chunks WHERE file_id=?',[fileId]);
            await c.query('UPDATE repository_files SET ref=?,content=?,url=?,blob_sha=?,content_hash=?,index_version=? WHERE id=?',[ref,content,url,entry.sha,hash(content),CODE_INDEX_VERSION,fileId]);
          } else await c.query('INSERT INTO repository_files (id,project_id,path,ref,content,url,blob_sha,content_hash,index_version) VALUES (?,?,?,?,?,?,?,?,?)',
            [fileId,project,entry.path,ref,content,url,entry.sha,hash(content),CODE_INDEX_VERSION]);
          for (const [n,ch] of chunks.entries()) {
            const vector=JSON.stringify(vectors.get(ch.content_hash));
            const values=[id(),project,workspace,fileId,repo,entry.path,ch.language,ref,ch.start_line,ch.end_line,ch.content_hash,n,ch.content,vector,identity,url];
            await c.query('INSERT INTO repository_chunks (id,project_id,workspace_id,file_id,repository,path,language,commit_sha,start_line,end_line,content_hash,chunk_index,content,embedding,embedding_identity,url'+(db.kind==='postgres'?',embedding_vector':'')+') VALUES ('+values.map(()=>'?').join(',')+(db.kind==='postgres'?',?::vector':'')+')',
              db.kind==='postgres'?[...values,vector]:values);
          }
        });
        keep.add(entry.path);
      }
    }
    await progress('Running',index+1,entries.length,ref);
  }
  for (const old of existing.filter(f=>!keep.has(f.path))) await db.transaction(async c=>{
    await c.query('DELETE FROM repository_chunks WHERE file_id=?',[old.id]);
    await c.query('DELETE FROM repository_files WHERE id=?',[old.id]);
  });
  const changes:{sha:string;path:string;patch:string;url:string}[]=[];
  for (const commit of commits.slice(0,5)) {
    const detail=await github('/repos/'+repo+'/commits/'+commit.sha,token);
    for (const file of (detail.files || []).slice(0,30)) {
      if (file.patch && supportedPath(String(file.filename)) &&
        !/(-----BEGIN [^-]*PRIVATE KEY-----|\b(?:gh[pousr]_[A-Za-z0-9_]{20,}|sk-[A-Za-z0-9_-]{20,}|AIza[A-Za-z0-9_-]{30,}|(?:AKIA|ASIA)[A-Z0-9]{16})|(?:password|secret|api[_-]?key|access[_-]?token)['"]?\s*[:=]\s*['"])/i.test(String(file.patch)))
        changes.push({sha:commit.sha,path:file.filename,patch:String(file.patch).slice(0,20000),url:file.blob_url || commit.html_url});
    }
  }
  await db.transaction(async c=>{
    await c.query('INSERT INTO repositories (project_id,repository,token_cipher,updated_at) VALUES (?,?,?,?) ON CONFLICT (project_id) DO UPDATE SET repository=excluded.repository,token_cipher=excluded.token_cipher,updated_at=excluded.updated_at',
      [project,repo,platform.encrypt(token),now()]);
    await c.query('DELETE FROM repository_commits WHERE project_id=?',[project]);
    await c.query('DELETE FROM repository_changes WHERE project_id=?',[project]);
    for (const commit of commits) await c.query('INSERT INTO repository_commits VALUES (?,?,?,?,?,?)',
      [id(),project,commit.sha,commit.commit.message,commit.html_url,commit.commit.author?.date || now()]);
    for (const change of changes) await c.query('INSERT INTO repository_changes VALUES (?,?,?,?,?,?)',
      [id(),project,change.sha,change.path,change.patch,change.url]);
  });
  const count=Number((await db.query('SELECT COUNT(*) AS n FROM repository_chunks WHERE project_id=?',[project]))[0].n);
  await db.query("UPDATE repository_index_status SET status='Completed',chunk_count=?,last_success=?,error=NULL WHERE project_id=?",[count,now(),project]);
  return {repository:repo,branch,files:keep.size,chunks:count,commits:commits.length};
  } catch(e) {
    const message=e instanceof HttpError?e.message:'Repository indexing failed. Check provider connectivity and retry.';
    await db.query("UPDATE repository_index_status SET status=?,error=? WHERE project_id=?",
      [e instanceof HttpError && e.status===429?'Waiting':'Failed',message,project]);
    throw e;
  }
}
export function validatePatch(patch:string, files:{path:string;content:string}[]) {
  if (patch.length>200000) throw new HttpError(400,'Patch is too large');
  const parsed=parsePatch(patch);
  if (!parsed.length || parsed.some(p=>!p.hunks.length)) throw new HttpError(400,'Expected a unified diff');
  const changed:{path:string;content:string}[]=[];
  for (const part of parsed) {
    const clean=(p:string|undefined)=> (p || '').replace(/^[ab]\//,'');
    const old=clean(part.oldFileName), next=clean(part.newFileName);
    if (old!==next || !old || old.split('/').some(s=>!s || s==='..' || s==='.') || old.includes('\\') || old.startsWith('/'))
      throw new HttpError(400,'Patch must modify existing repository files');
    if (old.includes(':') || changed.some(c=>c.path===old)) throw new HttpError(400,'Invalid or duplicate patch path');
    const file=files.find(f=>f.path===old);
    if (!file) throw new HttpError(400,'Patch references a file outside the indexed snapshot');
    const content=applyPatch(file.content,part);
    if (content===false) throw new HttpError(400,'Patch does not apply to the indexed snapshot');
    changed.push({path:old,content});
  }
  return changed;
}
