import type { Database, Row } from './database.js';
const url=process.env.CLICKHOUSE_URL;
async function click(query:string, data='',params:Record<string,string>={}) {
  if (!url) throw new Error('ClickHouse is not configured');
  const endpoint=new URL(url);
  endpoint.searchParams.set('query',query);
  for (const [key,value] of Object.entries(params)) endpoint.searchParams.set('param_'+key,value);
  const response=await fetch(endpoint,{method:'POST',body:data,headers:{
    'X-ClickHouse-User':process.env.CLICKHOUSE_USER || 'default',
    'X-ClickHouse-Key':process.env.CLICKHOUSE_PASSWORD || ''},signal:AbortSignal.timeout(15000)});
  if (!response.ok) throw new Error('ClickHouse request failed ('+response.status+')');
  return response.text();
}
export async function initTelemetry() {
  if (url) await click('CREATE TABLE IF NOT EXISTS tracepilot_samples (id String,project_id String,service String,environment String,kind String,message String,duration_ms Float64,status String,timestamp String,demo UInt8,details String) ENGINE=MergeTree ORDER BY (project_id,timestamp,id)');
}
export async function writeTelemetry(db:Database, samples:Row[]) {
  if (url) {
    await click('INSERT INTO tracepilot_samples FORMAT JSONEachRow',samples.map(s=>JSON.stringify(s)).join('\n')+'\n');
  } else await db.transaction(async c=>{
    for (const s of samples) await c.query('INSERT INTO samples (id,project_id,service,environment,kind,message,duration_ms,status,timestamp,demo,details) VALUES (?,?,?,?,?,?,?,?,?,?,?)',
      [s.id,s.project_id,s.service,s.environment,s.kind,s.message,s.duration_ms,s.status,s.timestamp,s.demo,s.details]);
  });
}
export type TrafficSource='application'|'sample'|'all';
export async function telemetryRows(db:Database,project:string,options:{since?:string;kind?:string;service?:string;environment?:string;status?:string;severity?:string;trace?:string;search?:string;includeSample?:boolean;source?:TrafficSource;limit?:number;offset?:number}={}) {
  const limit=Math.min(20000,Math.max(1,options.limit || 20000)), since=options.since || '';
  const offset=Math.max(0,Math.floor(options.offset || 0));
  const source=options.source || (options.includeSample?'all':'application');
  if (url) {
    const text=await click("SELECT * FROM tracepilot_samples WHERE project_id={project:String} AND timestamp>={since:String} AND ({source:String}='all' OR demo=if({source:String}='sample',1,0)) AND ({kind:String}='' OR kind={kind:String}) AND ({service:String}='' OR service={service:String}) AND ({environment:String}='' OR environment={environment:String}) AND ({status:String}='' OR status={status:String}) AND ({trace:String}='' OR JSONExtractString(details,'trace_id')={trace:String}) AND ({severity:String}='' OR JSONExtractString(details,'severity')={severity:String} OR ({severity:String}='error' AND status='error')) AND ({search:String}='' OR positionCaseInsensitiveUTF8(concat(service,' ',message,' ',details),{search:String})>0) ORDER BY timestamp DESC,id DESC LIMIT "+limit+' OFFSET '+offset+' FORMAT JSONEachRow','',
      {project,since,kind:options.kind || '',service:options.service || '',environment:options.environment || '',status:options.status || '',severity:options.severity || '',trace:options.trace || '',search:options.search || '',source});
    return text.trim()?text.trim().split('\n').map(s=>JSON.parse(s) as Row):[];
  }
  const {kind='',service='',environment='',status='',search='',severity='',trace=''}=options;
  return db.query("SELECT * FROM samples WHERE project_id=? AND timestamp>=? AND (?='all' OR demo=?) AND (?='' OR kind=?) AND (?='' OR service=?) AND (?='' OR environment=?) AND (?='' OR status=?) AND (?='' OR json_extract(details,'$.trace_id')=?) AND (?='' OR json_extract(details,'$.severity')=? OR (?='error' AND status='error')) AND (?='' OR instr(lower(service || ' ' || message || ' ' || details),lower(?))>0) ORDER BY timestamp DESC,id DESC LIMIT ? OFFSET ?",
    [project,since,source,source==='sample'?1:0,kind,kind,service,service,environment,environment,status,status,trace,trace,severity,severity,severity,search,search,limit,offset]);
}

// Classify historical explicitly generated samples without deleting telemetry.
export async function classifyLegacySamples(db:Database) {
  if ((await db.query('SELECT version FROM schema_migrations WHERE version=4')).length) return;
  const signals=await db.query("SELECT e.incident_id,e.sample_id,n.project_id FROM incident_events e JOIN incidents n ON n.id=e.incident_id WHERE e.sample_id IS NOT NULL");
  const byProject=new Map<string,Set<string>>();
  for (const row of signals) {
    if (!byProject.has(row.project_id)) byProject.set(row.project_id,new Set());
    byProject.get(row.project_id)!.add(row.sample_id);
  }
  const sampleIds=new Set<string>();
  for (const [project,ids] of byProject) {
    const keys=[...ids];
    for (let start=0;start<keys.length;start+=100) {
      const batch=keys.slice(start,start+100);
      if (url) {
        const params:Record<string,string>={project};
        batch.forEach((value,index)=>{params['id'+index]=value;});
        const placeholders=batch.map((_,index)=>'{id'+index+':String}').join(',');
        const rows=await click("SELECT id FROM tracepilot_samples WHERE project_id={project:String} AND demo=1 AND id IN ("+placeholders+") FORMAT JSONEachRow",'',params);
        for (const line of rows.trim().split('\n').filter(Boolean)) sampleIds.add(JSON.parse(line).id);
      } else {
        for (const r of await db.query('SELECT id FROM samples WHERE project_id=? AND demo=1 AND id IN ('+batch.map(()=>'?').join(',')+')',[project,...batch])) sampleIds.add(r.id);
      }
    }
  }
  const groups=new Map<string,string[]>();
  for (const s of signals) groups.set(s.incident_id,[...(groups.get(s.incident_id) || []),s.sample_id]);
  await db.transaction(async c=>{
    for (const [incident,ids] of groups) if (ids.every(id=>sampleIds.has(id))) await c.query('UPDATE incidents SET is_sample=1 WHERE id=?',[incident]);
    await c.query('INSERT INTO schema_migrations VALUES (?,?)',[4,new Date().toISOString()]);
  });
}
