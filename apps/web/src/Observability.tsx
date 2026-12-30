import {useEffect,useMemo,useState} from 'react';
import {Activity,ArrowRight,Clock3,GitBranch,Network,Radio,RefreshCw,Search,Waypoints} from 'lucide-react';
import {api} from './client.js';
import {TrafficSourceSelect,type TrafficSource} from './TrafficSource.js';
type SourceProps={source:TrafficSource;onSource:(s:TrafficSource)=>void};

type Row={id:string;service:string;environment:string;kind:string;message:string;duration_ms:number;status:string;timestamp:string;demo:number;details:string};
type Bucket={time:string;count:number;errors:number;latency:number};
type Stats={count:number;errors:number;latency:number|null;p50:number|null;p95:number|null;p99:number|null;
  services:{name:string;count:number;errors:number;latency:number;p95:number|null}[];buckets:Bucket[];
  incidents:{total:number;open:number;resolved:number};deployments:Row[];errorDistribution:{message:string;count:number}[];
  edges:{from:string;to:string;count:number}[];serviceOptions:string[];environments:string[];latest:string|null;records:number;truncated:boolean;seconds:number};
const fmt=(n:number|null|undefined,unit='')=>n==null?'—':n.toLocaleString(undefined,{maximumFractionDigits:n!==0&&Math.abs(n)<.01?6:2})+unit;
const stamp=(s:string)=>new Date(s).toLocaleString([], {month:'short',day:'numeric',hour:'2-digit',minute:'2-digit'});
const detail=(r:Row):Record<string,any>=>{try{return JSON.parse(r.details || '{}');}catch{return {};}};
function useResource<T>(url:string,revision:number) {
  const [data,setData]=useState<T|null>(null),[error,setError]=useState(''),[loading,setLoading]=useState(true);
  useEffect(()=>{let active=true;setLoading(true);setError('');
    api<T>(url).then(v=>{if(active)setData(v);}).catch(e=>{if(active){setData(null);setError(e.message);}})
      .finally(()=>{if(active)setLoading(false);});
    return ()=>{active=false;};
  },[url,revision]);
  return {data,error,loading};
}
function Notice({error,loading}:{error:string;loading:boolean}) {
  return error?<p className="error" role="alert">{error}</p>:loading?<p className="loading" role="status">Loading telemetry…</p>:null;
}
function Range({value,onChange}:{value:string;onChange:(v:string)=>void}) {
  return <select aria-label="Time range" value={value} onChange={e=>onChange(e.target.value)}>
    <option value="1h">Last hour</option><option value="24h">Last 24 hours</option><option value="7d">Last 7 days</option><option value="30d">Last 30 days</option>
  </select>;
}
function Plot({buckets,metric,seconds}:{buckets:Bucket[];metric:'throughput'|'errors'|'latency';seconds:number}) {
  const values=buckets.map(b=>metric==='throughput'?b.count/(seconds/24):!b.count?null:metric==='errors'?100*b.errors/b.count:b.latency);
  const max=(Math.max(0,...values.filter((v):v is number=>v!==null)) || 1)*1.15, width=720, height=145, x=(i:number)=>52+i*(width-62)/Math.max(1,values.length-1);
  const y=(v:number)=>height-v/max*(height-14);
  const segments:{i:number;v:number}[][]=[];
  values.forEach((v,i)=>{if(v===null)return;if(i===0||values[i-1]===null)segments.push([]);segments[segments.length-1].push({i,v});});
  const color=metric==='errors'?'#f2a477':'#55d6c2';
  return <svg className="plot" viewBox="0 0 720 177" role="img" aria-label={metric+' over time'}>
    {[0,1,2,3].map(i=><g key={i}><line x1="52" x2="710" y1={y(max*i/3)} y2={y(max*i/3)} stroke="#263542" strokeDasharray="3 5"/>
      <text x="43" y={y(max*i/3)+4} textAnchor="end">{fmt(max*i/3)}</text></g>)}
    {segments.map((seg,j)=>{const line=seg.map(({i,v},n)=>(n?'L':'M')+x(i).toFixed(1)+' '+y(v).toFixed(1)).join(' ');
      return <g key={j}><path d={line+' L'+x(seg[seg.length-1].i)+' 145 L'+x(seg[0].i)+' 145 Z'} fill={color} opacity=".1"/><path d={line} fill="none" stroke={color} strokeWidth="2.5" strokeLinejoin="round"/></g>;})}
    {values.map((v,i)=>v===null?null:<circle key={i} cx={x(i)} cy={y(v)} r={metric==='throughput'?4:3} fill={color}><title>{stamp(buckets[i].time)} · {fmt(v,metric==='errors'?'%':metric==='latency'?' ms':' req/s')}</title></circle>)}
    {[0,6,12,18,23].map(i=>buckets[i]&&<text key={i} x={x(i)} y="168" textAnchor={i===0?'start':i===23?'end':'middle'}>{stamp(buckets[i].time)}</text>)}
  </svg>;
}
function DependencyGraph({edges}:{edges:Stats['edges']}) {
  const names=[...new Set(edges.flatMap(e=>[e.from,e.to]))].slice(0,12);
  const points=new Map(names.map((n,i)=>[n,{x:360+Math.cos(i*2*Math.PI/names.length)*245,y:145+Math.sin(i*2*Math.PI/names.length)*95}]));
  if (!names.length) return <p className="empty">No cross-service parent spans in this window.</p>;
  return <svg className="dependency-graph" viewBox="0 0 720 290" role="img" aria-label="Observed service dependencies">
    {edges.map(e=>{const a=points.get(e.from),b=points.get(e.to);return a&&b?<line key={e.from+e.to} x1={a.x} y1={a.y} x2={b.x} y2={b.y} stroke="#477b83" strokeWidth={Math.min(5,1+Math.log2(e.count+1))}><title>{e.from} → {e.to} · {e.count} spans</title></line>:null;})}
    {names.map(n=>{const p=points.get(n)!;return <g key={n}><rect x={p.x-59} y={p.y-16} width="118" height="32" rx="6" fill="#172b35" stroke="#4a8b88"/><text x={p.x} y={p.y+4} textAnchor="middle">{n.length>16?n.slice(0,15)+'…':n}</text><title>{n}</title></g>;})}
  </svg>;
}
function MetricSeries({rows}:{rows:Row[]}) {
  const series=new Map<string,Row[]>();
  for(const r of rows) {
    const d=detail(r);
    if(r.kind!=='metric' || d.value==null || !Number.isFinite(Number(d.value)))continue;
    const key=r.service+' · '+r.message+' · '+String(d.unit || '');
    series.set(key,[...(series.get(key)||[]),r]);
  }
  return <section className="surface"><div className="surface-head"><div><h2><Activity size={16}/> Metric observations</h2><p>Values from the current record page</p></div></div>
    {[...series].slice(0,4).map(([name,records])=>{
      const sorted=[...records].sort((a,b)=>Date.parse(a.timestamp)-Date.parse(b.timestamp));
      const values=sorted.map(r=>Number(detail(r).value)), min=Math.min(...values),max=Math.max(...values);
      const points=values.map((v,i)=>[8+284*i/Math.max(1,values.length-1),55-46*(v-min)/Math.max(.000001,max-min)]);
      return <div key={name} className="bar-row"><span>{name}<small>Latest · {fmt(values[values.length-1])}</small></span>
        <svg viewBox="0 0 300 64" width="180" role="img" aria-label={'Observed values for '+name}>
          <polyline points={points.map(p=>p.join(',')).join(' ')} fill="none" stroke="#55d6c2" strokeWidth="2"/>
          {points.map(([x,y],i)=><circle key={i} cx={x} cy={y} r="2.5" fill="#55d6c2"><title>{stamp(sorted[i].timestamp)} · {values[i]}</title></circle>)}
        </svg></div>;
    })}
  </section>;
}
export function Overview({project,onSetup,source,onSource}:{project:string;onSetup:()=>void}&SourceProps) {
  const [range,setRange]=useState('24h'),[service,setService]=useState(''),[environment,setEnvironment]=useState('');
  const [revision,setRevision]=useState(0),[metric,setMetric]=useState<'throughput'|'errors'|'latency'>('throughput');
  const [options,setOptions]=useState<{services:string[];environments:string[]}>({services:[],environments:[]});
  const params=new URLSearchParams({range,service,environment,source});
  const {data:s,error,loading}=useResource<Stats>('/projects/'+project+'/analytics?'+params,revision);
  useEffect(()=>{if(s&&!service&&!environment)setOptions({services:s.serviceOptions,environments:s.environments});},[s,service,environment]);
  const rate=s&&s.seconds?s.count/s.seconds:0;
  return <>
    <div className="page-heading"><div><div className="kicker"><span className="signal-dot"/> OBSERVABILITY</div><h1>Service overview</h1><p>Request health and activity across your project.</p></div>
      <button onClick={()=>setRevision(n=>n+1)}><RefreshCw size={15}/> Refresh</button></div>
    <div className="filter-bar"><Range value={range} onChange={setRange}/>
      <select aria-label="Service" value={service} onChange={e=>setService(e.target.value)}><option value="">All services</option>{options.services.map(v=><option key={v}>{v}</option>)}</select>
      <select aria-label="Environment" value={environment} onChange={e=>setEnvironment(e.target.value)}><option value="">All environments</option>{options.environments.map(v=><option key={v}>{v}</option>)}</select>
      <TrafficSourceSelect value={source} onChange={onSource}/></div>
    {source!=='application'&&<p className="caption">{source==='sample'?'Showing sample application traffic.':'Aggregates include sample application traffic.'}</p>}
    <Notice error={error} loading={loading&&!s}/>
    {s&&!s.records&&!loading&&<div className="empty-state"><Radio size={24}/><div><h2>Waiting for telemetry</h2><p>No records match the selected traffic source and window.</p></div><button className="primary" onClick={onSetup}>Set up project <ArrowRight size={15}/></button></div>}
    {s&&<>
      <div className="signal-strip">
        {[['Requests / sec',fmt(rate),'Observed server or root spans'],['Error rate',s.count?fmt(100*s.errors/s.count,'%'):'—',s.errors+' failed requests'],
          ['Avg latency',fmt(s.latency,' ms'),'Request duration'],['p95 latency',fmt(s.p95,' ms'),'95th percentile'],['p99 latency',fmt(s.p99,' ms'),'p50 '+fmt(s.p50,' ms')]].map(([label,value,sub])=><div key={label}><span>{label}</span><strong>{value}</strong><small>{sub}</small></div>)}
      </div>
      <section className="surface"><div className="surface-head"><div><h2>Traffic signals</h2><p>Requests and duration in 24 time buckets</p></div>
        <div className="seg">{(['throughput','errors','latency'] as const).map(m=><button className={metric===m?'chosen':''} onClick={()=>setMetric(m)} key={m}>{m==='errors'?'Error rate':m[0].toUpperCase()+m.slice(1)}</button>)}</div></div>
        {s.count?<Plot buckets={s.buckets} metric={metric} seconds={s.seconds}/>:<p className="empty">No request spans in this window.</p>}
        <p className="caption">{metric==='throughput'?'Requests per second':metric==='errors'?'Percentage of failed requests':'Average duration in milliseconds'} · {s.truncated?'First 100,000 recent records used':'Observed telemetry'}</p></section>
      <div className="split-grid"><section className="surface"><div className="surface-head"><div><h2>Service health</h2><p>Request-level observations</p></div><a className="link" href="#telemetry">Explore <ArrowRight size={14}/></a></div>
        {s.services.length?<div className="table-wrap"><table><thead><tr><th>Service</th><th>Requests</th><th>Errors</th><th>p95</th></tr></thead><tbody>{s.services.map(v=><tr key={v.name}><td><button className="plain" onClick={()=>setService(v.name)}><span className={'status-dot '+(v.errors?'warn':'')}/>{v.name}</button></td><td>{fmt(v.count)}</td><td>{fmt(100*v.errors/v.count,'%')}</td><td>{fmt(v.p95,' ms')}</td></tr>)}</tbody></table></div>:<p className="empty">No service request spans.</p>}</section>
        <section className="surface"><h2>Error distribution</h2><p>Failed request messages</p>{s.errorDistribution.length?s.errorDistribution.map(v=><div className="bar-row" key={v.message}><span>{v.message}</span><b>{v.count}</b></div>):<p className="empty">No failed requests in this window.</p>}</section></div>
      <div className="split-grid"><section className="surface"><h2>Recent deployments</h2>{s.deployments.length?s.deployments.map(d=><div className="bar-row" key={d.id}><span>{d.service} · {d.message} {!!d.demo&&<b className="tag">Sample</b>}</span><small>{stamp(d.timestamp)}</small></div>):<p className="empty">No deployment events in this window.</p>}</section>
        <section className="surface"><h2>Ingestion status</h2><div className="bar-row"><span><span className={'status-dot '+(s.latest?'':'muted-dot')}/> {s.latest?'Records received':'No records received'}</span></div><p>{s.latest?'Latest record '+stamp(s.latest):'Configure an ingestion key and OpenTelemetry to begin.'}</p><button className="plain link" onClick={onSetup}>Project setup <ArrowRight size={14}/></button></section></div>
    </>}
  </>;
}
function Waterfall({rows}:{rows:Row[]}) {
  const [selected,setSelected]=useState('');
  const spans=rows.filter(r=>r.kind==='trace'), logs=rows.filter(r=>r.kind==='log');
  const byId=new Map(spans.map(s=>[detail(s).span_id,s]));
  const start=Math.min(...spans.map(s=>Date.parse(s.timestamp))), end=Math.max(...spans.map(s=>Date.parse(s.timestamp)+s.duration_ms));
  const duration=Math.max(1,end-start);
  function depth(s:Row) {let d=0,p=detail(s).parent_span_id;const seen=new Set();while(p&&byId.has(p)&&!seen.has(p)&&d<8){seen.add(p);d++;p=detail(byId.get(p)!).parent_span_id;}return d;}
  const active=rows.find(r=>r.id===selected);
  return <div className="waterfall"><div className="surface-head"><div><h2>Trace waterfall</h2><p>{spans.length} spans · {fmt(duration,' ms')} elapsed</p></div></div>
    <p className="caption">Trace ID · {detail(spans[0]).trace_id || 'Unavailable'}</p>
    <div className="trace-axis">{[0,.25,.5,.75,1].map(n=><span key={n}>{fmt(n*duration,' ms')}</span>)}</div>
    {spans.sort((a,b)=>Date.parse(a.timestamp)-Date.parse(b.timestamp)).map(s=><button key={s.id} className={'span-row '+(selected===s.id?'selected':'')} onClick={()=>setSelected(s.id)}>
      <span className="span-name" style={{paddingLeft:depth(s)*12}}>{depth(s)>0?'↳ ':''}{s.service} {s.status==='error'&&<b className="bad-tag">Error</b>} {!!s.demo&&<b className="tag">Sample</b>}<small>{s.message}</small></span>
      <span className="span-track"><i className={s.status==='error'?'bad':''} style={{left:100*(Date.parse(s.timestamp)-start)/duration+'%',width:Math.max(.6,100*s.duration_ms/duration)+'%'}}/></span><small>{fmt(s.duration_ms,' ms')}</small>
    </button>)}
    {active&&<div className="inspect-box"><h3>Record attributes</h3><p>Span ID · {detail(active).span_id || 'Unavailable'} · Parent · {detail(active).parent_span_id || 'Root'}</p>
      <pre>{JSON.stringify(detail(active),null,2)}</pre></div>}
    <h3>Correlated logs</h3>{logs.length?logs.map(l=><button className="bar-row plain" key={l.id} onClick={()=>setSelected(l.id)}>{stamp(l.timestamp)} · {l.service} · {l.message}</button>):<p className="empty">No logs linked to this trace.</p>}
  </div>;
}
export function TelemetryExplorer({project,onSetup,source,onSource}:{project:string;onSetup:()=>void}&SourceProps) {
  const [kind,setKind]=useState(''),[range,setRange]=useState('24h'),[search,setSearch]=useState(''),[term,setTerm]=useState('');
  const [severity,setSeverity]=useState(''),[service,setService]=useState(''),[environment,setEnvironment]=useState('');
  const [page,setPage]=useState(0),[revision,setRevision]=useState(0);
  const [selected,setSelected]=useState<Row|null>(null),[trace,setTrace]=useState<Row[]|null>(null),[traceError,setTraceError]=useState('');
  const [mode,setMode]=useState<'records'|'dependencies'>('records');
  const params=new URLSearchParams({kind,range,search:term,severity,service,environment,source,page:String(page)});
  const {data,error,loading}=useResource<{rows:Row[];hasMore:boolean}>('/projects/'+project+'/telemetry?'+params,revision);
  const {data:stats}=useResource<Stats>('/projects/'+project+'/analytics?'+new URLSearchParams({range,service,environment,source}),revision);
  function reset() {setPage(0);setSelected(null);setTrace(null);}
  async function inspect(r:Row) {setSelected(r);setTrace(null);setTraceError('');const id=detail(r).trace_id;
    if(id)try{setTrace(await api<Row[]>('/projects/'+project+'/traces/'+id+'?source='+(r.demo?'sample':'application')));}catch(e){setTraceError((e as Error).message);}
  }
  const metrics=useMemo(()=>data?.rows.filter(r=>r.kind==='metric'&&Number.isFinite(Number(detail(r).value))) || [],[data]);
  return <>
    <div className="page-heading"><div><div className="kicker"><span className="signal-dot"/> EXPLORER</div><h1>Telemetry</h1><p>Inspect logs, spans, metrics and observed service relationships.</p></div><button onClick={()=>setRevision(n=>n+1)}><RefreshCw size={15}/> Refresh</button></div>
    <div className="seg view-tabs">{(['records','dependencies'] as const).map(m=><button className={mode===m?'chosen':''} onClick={()=>setMode(m)} key={m}>{m==='records'?'Records':'Service map'}</button>)}</div>
    {mode==='dependencies'?<section className="surface"><div className="surface-head"><div><h2><Network size={17}/> Service dependencies</h2><p>Edges follow observed parent and child spans in the selected window.</p></div><Range value={range} onChange={setRange}/></div><DependencyGraph edges={stats?.edges || []}/></section>:<>
      <div className="filter-bar"><Range value={range} onChange={v=>{setRange(v);reset();}}/>
        <select aria-label="Record kind" value={kind} onChange={e=>{setKind(e.target.value);reset();}}><option value="">All signals</option><option value="log">Logs</option><option value="trace">Traces</option><option value="metric">Metrics</option><option value="deployment">Deployments</option></select>
        <select aria-label="Service" value={service} onChange={e=>{setService(e.target.value);reset();}}><option value="">All services</option>{stats?.serviceOptions.map(s=><option key={s}>{s}</option>)}</select>
        <select aria-label="Environment" value={environment} onChange={e=>{setEnvironment(e.target.value);reset();}}><option value="">All environments</option>{stats?.environments.map(v=><option key={v}>{v}</option>)}</select>
        <select aria-label="Severity" value={severity} onChange={e=>{setSeverity(e.target.value);reset();}}><option value="">Any severity</option>{['debug','info','warn','error'].map(s=><option key={s}>{s}</option>)}</select>
        <TrafficSourceSelect value={source} onChange={s=>{onSource(s);reset();}}/>
      </div>
      <form className="search-form explorer-search" onSubmit={e=>{e.preventDefault();setTerm(search);reset();}}><input placeholder="Search messages, services or attributes" value={search} onChange={e=>setSearch(e.target.value)}/><button><Search size={15}/> Search</button></form>
      <Notice error={error} loading={loading&&!data}/>
      {kind==='metric'&&metrics.length>0&&<MetricSeries rows={metrics}/>}
      <section className="surface table-panel"><div className="surface-head"><h2>Record stream</h2><span className="caption">Page {page+1}</span></div>
        <div className="table-wrap"><table><thead><tr><th>Time</th><th>Service</th><th>Signal</th><th>Message</th><th>Duration</th><th/></tr></thead>
          <tbody>{data?.rows.map(r=><tr key={r.id}><td>{stamp(r.timestamp)}</td><td>{r.service} {!!r.demo&&<span className="tag">Sample</span>}</td><td><span className="tag">{r.kind}</span></td><td>{r.message}</td><td>{r.kind==='trace'?fmt(r.duration_ms,' ms'):'—'}</td><td><button onClick={()=>void inspect(r)}>Inspect</button></td></tr>)}</tbody></table></div>
        {data&&!data.rows.length&&<p className="empty">No matching records. <button className="plain link" onClick={onSetup}>Configure ingestion</button></p>}
        <div className="pagination"><button disabled={!page} onClick={()=>{setPage(page-1);resetSelection();}}>Previous</button><button disabled={!data?.hasMore} onClick={()=>{setPage(page+1);resetSelection();}}>Next</button></div>
      </section>
      {selected&&<section className="surface"><div className="surface-head"><h2>Record details</h2><button onClick={()=>{setSelected(null);setTrace(null);}}>Close</button></div>
        <p>{selected.service} · {selected.message}</p>{traceError&&<p className="error">{traceError}</p>}
        {trace?.some(r=>r.kind==='trace')?<Waterfall rows={trace}/>:<pre>{JSON.stringify(detail(selected),null,2)}</pre>}</section>}
    </>}
  </>;
  function resetSelection(){setSelected(null);setTrace(null);}
}
