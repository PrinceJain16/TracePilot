import { z } from 'zod';
import type { Database, Row } from './database.js';
import { telemetryRows, type TrafficSource } from './telemetry.js';

export const rangeSchema=z.enum(['1h','24h','7d','30d']).default('24h');
const hours={'1h':1,'24h':24,'7d':168,'30d':720};
export function rangeStart(range:keyof typeof hours) {
  return new Date(Date.now()-hours[range]*3600000).toISOString();
}
export function details(row:Row):Row {
  try {return JSON.parse(row.details || '{}') || {};} catch {return {};}
}
const percentile=(values:number[],p:number)=>values.length?Math.round(values[Math.max(0,Math.ceil(values.length*p)-1)]):null;
export async function analytics(db:Database,project:string,range:keyof typeof hours,service='',environment='',source:TrafficSource='application') {
  const since=rangeStart(range), start=Date.parse(since), end=Date.now(), rows:Row[]=[];
  // Bound interactive queries and explicitly report the limit in the response.
  for (let offset=0;offset<100000;offset+=10000) {
    const page=await telemetryRows(db,project,{since,service,environment,source,limit:10000,offset});
    rows.push(...page.filter(r=>Date.parse(r.timestamp)<=end));
    if (page.length<10000) break;
  }
  const truncated=rows.length>=100000;
  const spans=rows.filter(r=>r.kind==='trace');
  const server=spans.filter(r=>[2,'SPAN_KIND_SERVER'].includes(details(r).span_kind));
  const requests=server.length?server:spans.filter(r=>!details(r).parent_span_id);
  const durations=requests.map(r=>Number(r.duration_ms)).sort((a,b)=>a-b);
  const errors=requests.filter(r=>r.status==='error').length;
  const serviceNames=[...new Set(requests.map(r=>String(r.service)))];
  const services=serviceNames.map(name=>{
    const list=requests.filter(r=>r.service===name), count=list.length, errors=list.filter(r=>r.status==='error').length;
    return {name,count,errors,latency:Math.round(list.reduce((n,r)=>n+Number(r.duration_ms),0)/count),
      p95:percentile(list.map(r=>Number(r.duration_ms)).sort((a,b)=>a-b),.95)};
  }).sort((a,b)=>b.count-a.count);
  const buckets=Array.from({length:24},(_,i)=>{
    const from=start+(end-start)*i/24, to=start+(end-start)*(i+1)/24;
    const list=requests.filter(r=>Date.parse(r.timestamp)>=from && Date.parse(r.timestamp)<to);
    return {time:new Date(from).toISOString(),count:list.length,errors:list.filter(r=>r.status==='error').length,
      latency:list.length?Math.round(list.reduce((n,r)=>n+Number(r.duration_ms),0)/list.length):0};
  });
  const distribution=new Map<string,number>();
  for (const r of requests.filter(r=>r.status==='error')) distribution.set(String(r.message).slice(0,120),(distribution.get(String(r.message).slice(0,120)) || 0)+1);
  const spanIndex=new Map(spans.map(r=>[r.demo+':'+details(r).trace_id+':'+details(r).span_id,r]));
  const edges=new Map<string,{from:string;to:string;count:number}>();
  for (const r of spans) {
    const d=details(r);
    if (!d.trace_id || !d.parent_span_id) continue;
    const parent=spanIndex.get(r.demo+':'+d.trace_id+':'+d.parent_span_id);
    if (!parent || parent.service===r.service) continue;
    const key=parent.service+'\0'+r.service, edge=edges.get(key) || {from:parent.service,to:r.service,count:0};
    edge.count++; edges.set(key,edge);
  }
  const incidentRows=await db.query("SELECT status,COUNT(*) AS count FROM incidents WHERE project_id=? AND (?='all' OR is_sample=?) GROUP BY status",[project,source,source==='sample'?1:0]);
  const total=incidentRows.reduce((n,r)=>n+Number(r.count),0);
  const resolved=incidentRows.filter(r=>['Resolved','Closed'].includes(r.status)).reduce((n,r)=>n+Number(r.count),0);
  return {count:requests.length,errors,latency:durations.length?Math.round(durations.reduce((a,b)=>a+b,0)/durations.length):null,
    p50:percentile(durations,.5),p95:percentile(durations,.95),p99:percentile(durations,.99),services,buckets,
    incidents:{total,open:total-resolved,resolved},deployments:rows.filter(r=>r.kind==='deployment').slice(0,8),
    errorDistribution:[...distribution].map(([message,count])=>({message,count})).sort((a,b)=>b.count-a.count).slice(0,8),
    edges:[...edges.values()],serviceOptions:[...new Set(rows.map(r=>String(r.service)))].sort(),environments:[...new Set(rows.map(r=>String(r.environment)))],latest:rows[0]?.timestamp || null,records:rows.length,truncated,
    seconds:(end-start)/1000,windowStart:since};
}
