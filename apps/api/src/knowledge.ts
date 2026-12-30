import type { Database } from './database.js';
import { HttpError } from './platform.js';
export async function knowledge(path:string, data:unknown) {
  try {
    const response=await fetch((process.env.KNOWLEDGE_URL || 'http://127.0.0.1:8001')+path,{
      method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify(data),signal:AbortSignal.timeout(120000)});
    if (response.status===502) {
      const body=await response.json().catch(()=>null) as {detail?:{code?:string;message?:string}}|null;
      if (body?.detail?.code==='model_validation') throw new HttpError(502,'Model response failed evidence or format validation. Retry the request.');
      throw new HttpError(502,'Model provider or knowledge service failed. Retry the request.');
    }
    if (response.status===429) throw new HttpError(429,'Model provider quota exceeded. Retry later.');
    if (response.status===504) throw new HttpError(504,'Model provider timed out or is unreachable.');
    if (response.status===503) throw new HttpError(503,'Model provider is unavailable or not configured. Retry later.');
    if (!response.ok) throw new HttpError(502,'Knowledge service returned '+response.status);
    return await response.json();
  } catch(e) {
    if (e instanceof HttpError) throw e;
    if (e instanceof Error && ['TimeoutError','AbortError'].includes(e.name)) throw new HttpError(504,'Knowledge request timed out.');
    throw new HttpError(503,'Knowledge service unavailable');
  }
}
export type SourceFilter='all'|'documents'|'repository';
export async function retrieve(db:Database,project:string,question:string,queryVector?:number[],source:SourceFilter='all') {
  const identities=[
    ...(source!=='repository'?await db.query('SELECT DISTINCT embedding_identity FROM chunks WHERE project_id=?',[project]):[]),
    ...(source!=='documents'?await db.query('SELECT DISTINCT embedding_identity FROM repository_chunks WHERE project_id=?',[project]):[])];
  if (!identities.length) return [];
  const {identity}=await knowledge('/embedding-info',{}) as {identity:string};
  if (identities.some(r=>r.embedding_identity!==identity)) throw new HttpError(409,'Embedding configuration changed. Reindex all documents before searching.');
  const normalize=(rows:Record<string,any>[],type:'documents'|'repository')=>rows.map(r=>type==='documents'
    ? {...r,source_type:type,source_id:'doc:'+r.document_id}
    : {...r,source_type:type,source_id:'repo:'+r.file_id,name:r.path,
      source_location:r.path+':'+r.start_line+'-'+r.end_line});
  const result:Record<string,any>[]=[];
  if (db.kind==='postgres') {
    const vector=queryVector || await knowledge('/embed',{content:question});
    if (source!=='repository') {
      const semantic=await db.query('SELECT c.*,d.name FROM chunks c JOIN documents d ON d.id=c.document_id WHERE c.project_id=? ORDER BY c.embedding_vector <=> ?::vector LIMIT 60',[project,JSON.stringify(vector)]);
      const lexical=await db.query("SELECT c.*,d.name FROM chunks c JOIN documents d ON d.id=c.document_id WHERE c.project_id=? AND to_tsvector('english',c.content) @@ plainto_tsquery('english',?) LIMIT 60",[project,question]);
      result.push(...normalize([...new Map([...semantic,...lexical].map(r=>[r.id,r])).values()],'documents'));
    }
    if (source!=='documents') {
      const semantic=await db.query('SELECT * FROM repository_chunks WHERE project_id=? ORDER BY embedding_vector <=> ?::vector LIMIT 60',[project,JSON.stringify(vector)]);
      const lexical=await db.query("SELECT * FROM repository_chunks WHERE project_id=? AND to_tsvector('english',content) @@ plainto_tsquery('english',?) LIMIT 60",[project,question]);
      const aliases:Record<string,string>={authentication:'auth',authorization:'auth',submissions:'submission',execution:'execute',process:'submission'};
      const words=[...new Set((question.toLowerCase().replace(/c\+\+/g,'cpp').match(/[a-z0-9_]{3,}/g) || [])
        .filter(w=>!['how','does','are','the','used','work','what','and','for','with'].includes(w))
        .flatMap(w=>[w,...(aliases[w]?[aliases[w]]:[])]))].slice(0,12);
      const paths=words.length?await db.query('SELECT * FROM repository_chunks WHERE project_id=? AND ('+
        words.map(()=> 'LOWER(path) LIKE ?').join(' OR ')+') LIMIT 100',[project,...words.map(w=>'%'+w+'%')]):[];
      result.push(...normalize([...new Map([...semantic,...lexical,...paths].map(r=>[r.id,r])).values()],'repository'));
    }
  } else {
    if (source!=='repository') result.push(...normalize(await db.query('SELECT c.*,d.name FROM chunks c JOIN documents d ON d.id=c.document_id WHERE c.project_id=? LIMIT 2000',[project]),'documents'));
    if (source!=='documents') result.push(...normalize(await db.query('SELECT * FROM repository_chunks WHERE project_id=? LIMIT 2000',[project]),'repository'));
  }
  return result;
}
