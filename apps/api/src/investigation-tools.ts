import type { Database, Row } from './database.js';
import { telemetryRows } from './telemetry.js';
import { knowledge, retrieve } from './knowledge.js';
import { incidentDetail } from './engine.js';

export const toolNames=['search_logs','get_trace_details','get_service_metrics','get_deployment_history',
  'get_commit_details','search_repository_code','search_historical_incidents','search_documentation'] as const;
export type ToolName=typeof toolNames[number];

export async function registry(db:Database,project:string,incident:string) {
  const record=await incidentDetail(db,project,incident);
  const since=new Date(Date.parse(record.created_at)-3600000).toISOString();
  const query=record.title+' '+record.service;
  const logs=async()=>(await telemetryRows(db,project,{service:record.service,since,includeSample:!!record.is_sample,limit:200}))
    .filter(r=>r.environment===record.environment && !!r.demo===!!record.is_sample).slice(0,100);
  const tools:Record<ToolName,()=>Promise<unknown>>={
    search_logs:logs,
    async get_trace_details() {
      const rows=await logs();
      const traceIds=new Set(rows.map(r=>JSON.parse(r.details || '{}').trace_id).filter(Boolean));
      if (!traceIds.size) return rows.filter(r=>r.kind==='trace');
      return (await telemetryRows(db,project,{since,includeSample:!!record.is_sample,limit:2000})).filter(r=>!!r.demo===!!record.is_sample && r.kind==='trace' && traceIds.has(JSON.parse(r.details || '{}').trace_id));
    },
    async get_service_metrics() {
      const rows=await logs(), traces=rows.filter(r=>r.kind==='trace' && !JSON.parse(r.details || '{}').parent_span_id);
      const durations=traces.map(r=>r.duration_ms as number).sort((a,b)=>a-b);
      return {requests:traces.length,errors:rows.filter(r=>r.status==='error').length,
        average_ms:traces.reduce((a,r)=>a+r.duration_ms,0)/Math.max(1,traces.length),
        p95_ms:durations[Math.max(0,Math.ceil(durations.length*.95)-1)] || 0,
        slow_threshold_ms:Number(process.env.SLOW_REQUEST_MS || 1000)};
    },
    async get_deployment_history() {
      return (await telemetryRows(db,project,{kind:'deployment',since,includeSample:!!record.is_sample,limit:100}))
        .filter(r=>!!r.demo===!!record.is_sample && r.environment===record.environment && r.timestamp<=record.created_at)
        .sort((a,b)=>Number(b.service===record.service)-Number(a.service===record.service) || b.timestamp.localeCompare(a.timestamp))
        .slice(0,20).map(r=>({...r,seconds_before_incident:Math.round((Date.parse(record.created_at)-Date.parse(r.timestamp))/1000)}));
    },
    async get_commit_details() {
      const commits=await db.query('SELECT id,sha,message,url,created_at FROM repository_commits WHERE project_id=? ORDER BY created_at DESC LIMIT 20',[project]);
      const changes=await db.query('SELECT sha,path,patch,url FROM repository_changes WHERE project_id=? LIMIT 150',[project]);
      return commits.map(c=>({...c,changes:changes.filter(d=>d.sha===c.sha).slice(0,10)}));
    },
    async search_repository_code() {
      const rows=await db.query('SELECT id,path,ref,content,url FROM repository_files WHERE project_id=? LIMIT 100',[project]);
      const errors=(await logs()).filter(r=>r.status==='error').map(r=>r.message).join(' ');
      const terms=new Set((query+' '+errors).toLowerCase().match(/[a-z]{3,}/g) || []);
      const score=(s:string)=>[...terms].filter(t=>s.toLowerCase().includes(t)).length;
      return rows.map(r=>{
        const lines=String(r.content).split('\n');
        const line=Math.max(0,lines.findIndex(l=>score(l)>0))+1;
        return {...r,line,score:score(r.path+' '+r.content)};
      }).filter(r=>r.score>0).sort((a,b)=>b.score-a.score).slice(0,5);
    },
    async search_historical_incidents() {
      return db.query('SELECT id,title,status,created_at FROM incidents WHERE project_id=? AND service=? AND id<>? AND is_sample=? ORDER BY created_at DESC LIMIT 10',[project,record.service,incident,record.is_sample?1:0]);
    },
    async search_documentation() {
      const candidates=await retrieve(db,project,query);
      if (!candidates.length) return [];
      const rows=await knowledge('/retrieve',{question:query,documents:candidates}) as Row[];
      return rows.map(d=>({id:d.id,name:d.name,content:d.content,document_id:d.document_id,chunk_index:d.chunk_index,source_location:d.source_location}));
    }
  };
  return {record,tools};
}
