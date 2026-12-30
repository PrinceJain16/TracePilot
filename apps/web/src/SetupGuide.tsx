import {useEffect,useState} from 'react';
import {ArrowRight,CheckCircle2,Circle} from 'lucide-react';
import {api} from './client.js';

export function SetupGuide({project,onCreate}:{project:string;onCreate:()=>void}) {
  const [runtime,setRuntime]=useState<'node'|'python'|'generic'>('node');
  const [locationType,setLocationType]=useState<'host'|'container'|'remote'>('host');
  const [copied,setCopied]=useState(false),[copyError,setCopyError]=useState('');
  const [checks,setChecks]=useState({repo:false,key:false,telemetry:false,docs:false}),[error,setError]=useState('');
  useEffect(()=>{let active=true;if(!project)return;
    const base='/projects/'+project;
    Promise.all([api<{repository:unknown}>(base+'/repository'),api<{rows:unknown[]}>(base+'/telemetry?range=30d'),
      api<{status:string}[]>(base+'/documents'),api<unknown[]>(base+'/keys').catch(()=>[])])
      .then(([r,t,d,k])=>{if(active)setChecks({repo:!!r.repository,key:!!k.length,telemetry:!!t.rows.length,docs:d.some(x=>x.status==='Completed')});})
      .catch(e=>{if(active)setError(e.message);});
    return ()=>{active=false;};
  },[project]);
  const steps=[
    {title:'Create a project',done:!!project,description:'Choose a project to own your telemetry and documentation.',action:'Create project',run:onCreate},
    {title:'Connect GitHub',done:checks.repo,description:'Use a read-only token for an authorized repository. This supplies source context and does not monitor a running application.',action:'Open integrations',run:()=>{location.hash='integrations';}},
    {title:'Generate an ingestion key',done:checks.key,description:'Create a project-scoped key in Integrations. Copy it when it is shown once.',action:'Manage keys',run:()=>{location.hash='integrations';}},
    {title:'Configure OpenTelemetry',done:checks.telemetry,description:'Point your SDK at the Collector or the authenticated OTLP HTTP endpoint. Set the project header and bearer key.',action:'View connection details',run:()=>{location.hash='integrations';}},
    {title:'Verify incoming telemetry',done:checks.telemetry,description:'Inspect the first application logs, metrics and traces in the record stream.',action:'Explore telemetry',run:()=>{location.hash='telemetry';}},
    {title:'Upload documentation',done:checks.docs,description:'Index runbooks and architecture notes for grounded investigation answers.',action:'Open knowledge',run:()=>{location.hash='knowledge';}}
  ];
  const endpoint=locationType==='host'?'http://127.0.0.1:4318':locationType==='container'?'http://host.docker.internal:4318':'https://YOUR_PRIVATE_COLLECTOR';
  const env='OTEL_SERVICE_NAME=your-service\nOTEL_EXPORTER_OTLP_ENDPOINT='+endpoint+'\nOTEL_EXPORTER_OTLP_PROTOCOL=http/protobuf';
  const snippets={
    node:'npm install @opentelemetry/sdk-node @opentelemetry/auto-instrumentations-node @opentelemetry/exporter-trace-otlp-http\n\n// instrumentation.cjs\nconst { NodeSDK } = require("@opentelemetry/sdk-node");\nconst { getNodeAutoInstrumentations } = require("@opentelemetry/auto-instrumentations-node");\nconst { OTLPTraceExporter } = require("@opentelemetry/exporter-trace-otlp-http");\nnew NodeSDK({ traceExporter: new OTLPTraceExporter(), instrumentations: [getNodeAutoInstrumentations()] }).start();\n\nnode --require ./instrumentation.cjs app.js',
    python:'python -m pip install opentelemetry-distro opentelemetry-exporter-otlp-proto-http\nopentelemetry-bootstrap -a install\nopentelemetry-instrument python app.py',
    generic:'Send OTLP HTTP or gRPC to the collector. For HTTP use the endpoint above and append /v1/traces, /v1/logs or /v1/metrics when configuring signal-specific URLs.'
  };
  const instructions=env+'\n\n'+snippets[runtime];
  return <><div className="page-heading"><div><div className="kicker"><span className="signal-dot"/> PROJECT SETUP</div><h1>Connect your application</h1><p>Configure source context and telemetry in separate steps.</p></div></div>
    {error&&<p className="error" role="alert">{error}</p>}
    <section className="surface setup-list">{steps.map((s,i)=><div className="setup-step" key={s.title}>
      {s.done?<CheckCircle2 className="success" size={21}/>:<Circle size={21}/>}<div><span className="caption">STEP {i+1} {s.done?'· COMPLETE':''}</span><h2>{s.title}</h2><p>{s.description}</p></div>
      <button disabled={i>0&&!project} onClick={s.run}>{s.action} <ArrowRight size={14}/></button></div>)}</section>
    {project&&<section className="surface"><h2>OTLP HTTP configuration</h2><p>Send JSON OTLP to your TracePilot API through the web proxy.</p>
      <pre>{'OTEL_EXPORTER_OTLP_ENDPOINT='+location.origin+'/api/otlp\nX-TracePilot-Project: '+project+'\nAuthorization: Bearer <INGESTION_KEY>'}</pre>
      <p className="caption">Configure headers in your SDK or Collector. Keep the ingestion key in a secret store.</p></section>}
    {project&&<section className="surface"><h2>Instrument your application</h2>
      <div className="filter-bar"><select aria-label="Application runtime" value={runtime} onChange={e=>setRuntime(e.target.value as typeof runtime)}>
        <option value="node">Node.js</option><option value="python">Python</option><option value="generic">Generic OTLP</option></select>
        <select aria-label="Application location" value={locationType} onChange={e=>setLocationType(e.target.value as typeof locationType)}>
          <option value="host">Local host</option><option value="container">Docker container</option><option value="remote">Remote application</option></select></div>
      <p>Set the environment variables in your application's process. For Node.js, save the initialization code as instrumentation.cjs and load it before your app.</p>
      <pre>{instructions}</pre><button onClick={()=>{void navigator.clipboard.writeText(instructions).then(()=>{setCopied(true);setTimeout(()=>setCopied(false),2000);}).catch(()=>setCopyError('Copy failed. Select the text above to copy it.'));}}>{copied?'Copied':'Copy instructions'}</button>
      {copyError&&<p className="error">{copyError}</p>}
      <h3>Configure the collector securely</h3><p>In the server's untracked .env, set TRACEPILOT_PROJECT_ID to this project and TRACEPILOT_API_KEY to its ingestion key. Start the bundled collector with <code>docker compose --profile telemetry up -d collector</code>. The collector attaches the project header and bearer key to its TracePilot exporter.</p>
      <p>Docker containers can use host.docker.internal on Docker Desktop. On Linux configure a host gateway or use the collector's private network address. Remote apps need a private TLS collector endpoint with authentication. Never expose the bundled receiver publicly.</p>
      <h3>Verify connectivity</h3><p>Send a request through your app, then open Telemetry with Application traffic selected. If records do not appear, check collector logs, endpoint reachability, project key validity and SDK startup order.</p>
    </section>}
  </>;
}
