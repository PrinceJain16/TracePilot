import {useEffect,useState} from 'react';
import { Activity,ArrowLeft,Check,ChevronRight,Play,Search,GitBranch,KeyRound,Users } from 'lucide-react';
import {api,post} from './client.js';
import {TrafficSourceSelect,type TrafficSource} from './TrafficSource.js';

type Incident={id:string;title:string;service:string;environment:string;status:string;severity:string;created_at:string;is_sample?:number;assignment?:{id:string;email:string}|null;events:{id:string;message:string;type:string;created_at:string}[];investigations:{id:string;status:string;created_at:string}[]};
type Report={summary:string;provider:string;hypotheses:{title:string;confidence:number;explanation:string;evidence_ids:string[]}[];recommendations:string[];missing_information:string[];source_references?:string[];evidence:Record<string,any>};
type Proposal={id:string;status:string;patch:string;provider?:string;validation:string|null};
type Investigation={id:string;status:string;error?:string;report:Report|null;steps:{id:string;tool:string}[];messages:{id:string;question:string;answer:string}[];proposals:Proposal[]};
const stamp=(s:string)=>new Date(s).toLocaleString();
function useTask() {
  const [error,setError]=useState(''),[busy,setBusy]=useState(false);
  async function task(fn:()=>Promise<void>) {
    setBusy(true);setError('');
    try {await fn();} catch(e) {setError((e as Error).message);} finally {setBusy(false);}
  }
  return {error,busy,task,setError};
}
export function Incidents({project,workspace,source,onSource}:{project:string;workspace:string;source:TrafficSource;onSource:(s:TrafficSource)=>void}) {
  const [rows,setRows]=useState<Incident[]>([]),[selected,setSelected]=useState(''),[detail,setDetail]=useState<Incident|null>(null);
  const [investigation,setInvestigation]=useState(''),[report,setReport]=useState<Investigation|null>(null);
  const [filter,setFilter]=useState(''),[status,setStatus]=useState(''),[note,setNote]=useState(''),[question,setQuestion]=useState('');
  const [reply,setReply]=useState(''),[revision,setRevision]=useState(0);
  const [members,setMembers]=useState<{id:string;email:string}[]>([]);
  const [validationEnabled,setValidationEnabled]=useState(false);
  const {error,busy,task,setError}=useTask();
  const base='/projects/'+project;
  const reload=()=>setRevision(n=>n+1);
  useEffect(()=>{api<{patchValidationEnabled:boolean}>('/health').then(h=>setValidationEnabled(h.patchValidationEnabled)).catch(()=>{});},[]);
  useEffect(()=>{setSelected('');setDetail(null);setInvestigation('');setReport(null);},[project]);
  useEffect(()=>{if(workspace)api<typeof members>('/workspaces/'+workspace+'/members').then(setMembers).catch(e=>setError(e.message));},[workspace]);
  useEffect(()=>{
    if (!project) return;
    let active=true;
    Promise.all([api<Incident[]>(base+'/incidents?'+new URLSearchParams({status,source})),
      selected?api<Incident>(base+'/incidents/'+selected):Promise.resolve(null),
      investigation?api<Investigation>(base+'/investigations/'+investigation):Promise.resolve(null)])
      .then(([r,d,i])=>{if(active){setRows(r);setDetail(d);setReport(i);}})
      .catch(e=>{if(active)setError(e.message);});
    return ()=>{active=false;};
  },[project,selected,investigation,revision,status,source]);
  useEffect(()=>{
    if (!report || ['Pending','Running'].includes(report.status)) {
      if (!selected) return;
      const timer=setInterval(reload,2500);return ()=>clearInterval(timer);
    }
  },[selected,report?.status]);
  useEffect(()=>{
    if (!report?.proposals.some(p=>p.status==='Generating' || (p.validation && JSON.parse(p.validation).status==='Pending'))) return;
    const timer=setInterval(reload,2500);return ()=>clearInterval(timer);
  },[report]);
  function choose(i:Incident) {setSelected(i.id);setInvestigation('');setReport(null);setReply('');}
  return <>
    <div className="heading"><div><div className="eyebrow">OPERATIONS</div><h1>Incidents</h1><p>Investigate grouped application failures and their evidence.</p></div><button onClick={reload}>Refresh</button></div>
    {!selected?<section className="panel"><div className="panel-head"><h2>Incident directory</h2><div className="actions">
      <input placeholder="Search incidents" value={filter} onChange={e=>setFilter(e.target.value)}/>
      <TrafficSourceSelect value={source} onChange={onSource}/>
      <select value={status} onChange={e=>setStatus(e.target.value)}><option value="">All statuses</option>{['Open','Investigating','Identified','Resolved','Closed'].map(s=><option key={s}>{s}</option>)}</select>
    </div></div>
      {rows.filter(r=>(r.title+' '+r.service).toLowerCase().includes(filter.toLowerCase())).map(r=><button className="list-item" key={r.id} onClick={()=>choose(r)}>
        <span className="service-icon"><Activity size={17}/></span><span><strong>{r.title}</strong><small>{r.service} · {r.environment} · {stamp(r.created_at)} {r.is_sample?'· Sample':''}</small></span><span className="badge error">{r.severity}</span><span className="badge">{r.status}</span><ChevronRight size={16}/>
      </button>)}
      {!rows.length&&<p className="empty">No incidents in this view. Send application error telemetry to create an incident.</p>}
    </section>:detail&&<>
      <button className="back" onClick={()=>{setSelected('');setInvestigation('');setReport(null);}}><ArrowLeft size={16}/> All incidents</button>
      <section className="panel"><div className="panel-head"><div><h2>{detail.title}</h2><p>{detail.service} · {detail.environment} · {detail.severity}</p></div>
        <select aria-label="Incident status" value={detail.status} disabled={busy} onChange={e=>void task(async()=>{await api(base+'/incidents/'+selected,{method:'PATCH',body:JSON.stringify({status:e.target.value})});reload();})}>
          {['Open','Investigating','Identified','Resolved','Closed'].map(s=><option key={s}>{s}</option>)}</select></div>
        <label className="assignment">Assignee <select value={detail.assignment?.id || ''} onChange={e=>void task(async()=>{
          await api(base+'/incidents/'+selected+'/assign',post({user:e.target.value || null}));reload();
        })}><option value="">Unassigned</option>{members.map(m=><option key={m.id} value={m.id}>{m.email}</option>)}</select></label>
        <button className="primary" disabled={busy} onClick={()=>void task(async()=>{
          const r=await api<{investigation:string}>(base+'/incidents/'+selected+'/investigate',post({}));
          setInvestigation(r.investigation);reload();
        })}><Play size={16}/> Run investigation</button>
      </section>
      <section className="panel"><h2>Investigation history</h2>
        {detail.investigations.map(i=><button className="list-item" key={i.id} onClick={()=>setInvestigation(i.id)}><Search size={16}/>{stamp(i.created_at)} <span className="badge">{i.status}</span></button>)}
        {!detail.investigations.length&&<p className="empty">No investigations yet.</p>}
      </section>
      {report&&<section className="panel"><div className="panel-head"><h2>Investigation workspace</h2><span className="badge">{report.status}</span></div>
        {report.status==='Failed'&&<p className="error" role="alert">{report.error || 'Investigation failed. Check the provider configuration and run it again.'}</p>}
        {report.report&&<>
          <p>{report.report.summary}</p><p className="muted">Analysis provider · {report.report.provider}</p>
          <h3>Potential root causes</h3>
          {report.report.hypotheses.map((h,i)=><div className="result" key={i}><strong>{h.title}</strong><p>Estimated confidence {Math.round(h.confidence*100)}% · {h.explanation}</p><small>Evidence: {h.evidence_ids.join(', ')}</small></div>)}
          <h3>Verified records</h3>
          {Object.entries(report.report.evidence).map(([key,e])=><details key={key}><summary>{e.path || e.message || e.name || e.title || key}{e.line?' · line '+e.line:''}</summary>
            {typeof e.url==='string'&&e.url.startsWith('https://github.com/')&&<a className="text-link" href={e.url+(e.line?'#L'+e.line:'')} target="_blank" rel="noreferrer">Open source on GitHub</a>}
            <pre>{JSON.stringify(e,null,2)}</pre></details>)}
          {!!report.report.source_references?.length&&<><h3>Relevant source files</h3>{report.report.source_references.map(id=><p key={id}>{report.report?.evidence[id]?.path || id} · line {report.report?.evidence[id]?.line || 1}</p>)}</>}
          <h3>Recommended steps</h3><ul>{report.report.recommendations.map((s,i)=><li key={i}>{s}</li>)}</ul>
          <h3>Missing information</h3><ul>{report.report.missing_information.map((s,i)=><li key={i}>{s}</li>)}</ul>
          <form className="search-form" onSubmit={e=>{e.preventDefault();void task(async()=>{
            const a=await api<{answer:string}>(base+'/investigations/'+investigation+'/ask',post({question}));setReply(a.answer);setQuestion('');reload();
          });}}><input placeholder="Ask about this investigation" value={question} onChange={e=>setQuestion(e.target.value)} required/><button disabled={busy}>Ask</button></form>
          {reply&&<p className="result">{reply}</p>}
          {report.messages.map(m=><div className="result" key={m.id}><strong>{m.question}</strong><p className="muted">Answer provider · {JSON.parse(m.answer).provider}</p><p>{JSON.parse(m.answer).answer}</p>
            {JSON.parse(m.answer).citations?.map((c:{name:string;number?:number},i:number)=><small key={i}>[{c.number ?? i+1}] {c.name} </small>)}</div>)}
          <button className="primary" disabled={busy} onClick={()=>void task(async()=>{await api(base+'/investigations/'+investigation+'/proposals',post({}));reload();})}>Generate suggested change</button>
          {report.proposals.map(p=><div className="result" key={p.id}><div className="panel-head"><strong>Patch proposal</strong><span className="badge">{p.status}</span></div>
            {p.provider&&<p className="muted">Generation provider · {p.provider}</p>}
            {p.patch&&<pre>{p.patch}</pre>}{p.status==='Failed'&&<p>Proposal generation failed. Check the job configuration or retry.</p>}{p.status==='Proposed'&&<div className="actions">
              {(['Accepted','Rejected'] as const).map(s=><button key={s} onClick={()=>void task(async()=>{await api(base+'/proposals/'+p.id,{method:'PATCH',body:JSON.stringify({status:s})});reload();})}>{s==='Accepted'?'Accept':'Reject'}</button>)}
              <button disabled={!validationEnabled} title={validationEnabled?'Run isolated tests':'Docker validation is disabled in this installation'} onClick={()=>void task(async()=>{await api(base+'/proposals/'+p.id+'/validate',post({}));reload();})}>Validate in Docker</button>
            </div>}{p.validation&&<pre>{JSON.stringify(JSON.parse(p.validation),null,2)}</pre>}
          </div>)}
        </>}
        <h3>Evidence gathering</h3><p className="muted">{report.steps.map(s=>s.tool).join(' · ') || 'Waiting for tools'}</p>
      </section>}
      <section className="panel"><h2>Timeline</h2><form className="search-form" onSubmit={e=>{e.preventDefault();void task(async()=>{await api(base+'/incidents/'+selected+'/notes',post({message:note}));setNote('');reload();});}}>
        <input placeholder="Add a timeline note" value={note} onChange={e=>setNote(e.target.value)} required/><button disabled={busy}>Add note</button></form>
        {detail.events.map(e=><div className="result" key={e.id}><strong>{e.type}</strong><p>{e.message}</p><small>{stamp(e.created_at)}</small></div>)}
      </section>
    </>}
    {error&&<p className="error" role="alert">{error}</p>}
  </>;
}
type RepoFile={path:string;ref:string;url:string};
function FileTree({files,prefix=''}:{files:RepoFile[];prefix?:string}) {
  const dirs=new Map<string,RepoFile[]>(), leaves:RepoFile[]=[];
  for(const f of files) {
    const remaining=f.path.slice(prefix.length), slash=remaining.indexOf('/');
    if(slash<0) leaves.push(f);
    else {const dir=remaining.slice(0,slash);dirs.set(dir,[...(dirs.get(dir)||[]),f]);}
  }
  return <div className="file-tree">
    {[...dirs].sort(([a],[b])=>a.localeCompare(b)).map(([dir,children])=><details key={dir}><summary>{dir}/</summary><FileTree files={children} prefix={prefix+dir+'/'}/></details>)}
    {leaves.map(f=><div key={f.path}><a className="text-link" href={f.url} target="_blank" rel="noreferrer">{f.path.slice(prefix.length)}</a></div>)}
  </div>;
}
function RepositoryBrowser({project}:{project:string}) {
  const [search,setSearch]=useState(''),[page,setPage]=useState(0),[files,setFiles]=useState<RepoFile[]>([]),[next,setNext]=useState(false),[error,setError]=useState(''),[loading,setLoading]=useState(false);
  useEffect(()=>{
    let active=true;setLoading(true);setError('');
    const timer=setTimeout(()=>{api<{files:RepoFile[];hasNext:boolean}>('/projects/'+project+'/repository/files?'+new URLSearchParams({search,page:String(page)}))
      .then(r=>{if(active){setFiles(r.files);setNext(r.hasNext);}}).catch(e=>{if(active)setError(e.message);}).finally(()=>{if(active)setLoading(false);});},200);
    return ()=>{active=false;clearTimeout(timer);};
  },[project,search,page]);
  return <div><h3>Indexed source browser</h3>
    <input aria-label="Search indexed files" placeholder="Search file paths" value={search} onChange={e=>{setSearch(e.target.value);setPage(0);}}/>
    {error&&<p className="error">{error}</p>}{loading?<p className="loading">Loading files…</p>:files.length?<FileTree files={files}/>:<p className="empty">No matching indexed files.</p>}
    <div className="actions"><button disabled={!page||loading} onClick={()=>setPage(p=>p-1)}>Previous</button><span>Page {page+1}</span><button disabled={!next||loading} onClick={()=>setPage(p=>p+1)}>Next</button></div>
  </div>;
}
export function Integrations({project,workspace,canAdmin}:{project:string;workspace:string;canAdmin:boolean}) {
  const [url,setUrl]=useState(''),[token,setToken]=useState(''),[key,setKey]=useState(''),[name,setName]=useState('Local SDK');
  const [data,setData]=useState<{repository:any;files:any[];fileCount:number;chunkCount:number;index?:{status:string;processed:number;total:number;last_success:string|null;error:string|null}|null;commits:any[];changes?:any[];sync?:{id:string;status:string;error:string|null}|null}>({repository:null,files:[],fileCount:0,chunkCount:0,commits:[]});
  const [keys,setKeys]=useState<{id:string;name:string}[]>([]),[revision,setRevision]=useState(0);
  const [members,setMembers]=useState<{id:string;email:string;role:string}[]>([]);
  const [projectMembers,setProjectMembers]=useState<{user_id:string;email:string;role:string}[]>([]);
  const [member,setMember]=useState(''),[role,setRole]=useState('Developer');
  const {error,busy,task,setError}=useTask(),base='/projects/'+project;
  useEffect(()=>{if(project)Promise.all([api<typeof data>(base+'/repository'),canAdmin?api<typeof keys>(base+'/keys'):Promise.resolve([])])
    .then(([d,k])=>{setData(d);setKeys(k);}).catch(e=>setError(e.message));},[project,revision,canAdmin]);
  useEffect(()=>{if(project&&workspace&&canAdmin)Promise.all([api<typeof members>('/workspaces/'+workspace+'/members'),api<typeof projectMembers>(base+'/members')])
    .then(([m,p])=>{setMembers(m);setProjectMembers(p);}).catch(e=>setError(e.message));},[project,workspace,revision,canAdmin]);
  useEffect(()=>{
    if (!data.sync || !['Pending','Running'].includes(data.sync.status)) return;
    const timer=setInterval(()=>setRevision(n=>n+1),2500);return ()=>clearInterval(timer);
  },[data.sync?.status]);
  const reload=()=>setRevision(n=>n+1);
  return <><div className="heading"><div><div className="eyebrow">PROJECT CONFIGURATION</div><h1>Integrations</h1><p>Connect repository context and configure telemetry ingestion.</p></div></div>
    {!project&&<p className="empty">Select a project first.</p>}
    {project&&<section className="panel"><h2>Project identifier</h2><p className="muted">Use this identifier with an ingestion key.</p><pre>{project}</pre></section>}
    <section className="panel"><h2><GitBranch size={18}/> GitHub repository</h2><p className="muted">Use a read-only token for an authorized repository.</p>
      {data.sync&&<p className={data.sync.status==='Failed'?'error':'muted'}>Repository sync · {data.sync.status} {data.sync.error || ''}</p>}
      {data.index&&<div><p>Knowledge indexing · {data.index.status} · {data.chunkCount} searchable chunks</p>
        {data.index.status==='Running'&&<progress value={data.index.processed} max={Math.max(1,data.index.total)}/>}
        <small>{data.index.processed} / {data.index.total} files processed · Last successful index {data.index.last_success?stamp(data.index.last_success):'Never'}</small>
        {data.index.error&&<p className="error">{data.index.error}</p>}</div>}
      <form className="auth-form" onSubmit={e=>{e.preventDefault();void task(async()=>{await api(base+'/repository',post({url,token}));setToken('');reload();});}}>
        <input placeholder="https://github.com/owner/repository" type="url" value={url} onChange={e=>setUrl(e.target.value)} required/>
        <input placeholder="GitHub token" type="password" value={token} onChange={e=>setToken(e.target.value)} required/>
        <button className="primary" disabled={!project||busy||!canAdmin}>Connect and index</button>
      </form>
      {data.repository&&<><h3>{data.repository.repository}</h3><p className="muted">Connected · {data.fileCount} indexed files · Last synchronized {stamp(data.repository.updated_at)}</p>
        <button disabled={busy||!canAdmin||['Pending','Running'].includes(data.sync?.status || '')} onClick={()=>void task(async()=>{await api(base+'/repository/refresh',post({}));reload();})}>Refresh repository</button>
        <h3>Recent commits</h3>{data.commits.map(c=><div className="result" key={c.sha}><a className="text-link" href={c.url} target="_blank" rel="noreferrer">{c.sha.slice(0,8)} · {c.message}</a><small>{stamp(c.created_at)}</small></div>)}
        {!!data.changes?.length&&<details><summary>Recent file changes</summary>{data.changes.map((c,i)=><details key={i}><summary>{c.path} · {c.sha.slice(0,8)}</summary><pre>{c.patch}</pre></details>)}</details>}
        <RepositoryBrowser key={data.repository.updated_at} project={project}/></>}
    </section>
    {canAdmin&&<section className="panel"><h2><KeyRound size={18}/> Ingestion keys</h2><p className="muted">New keys are shown once. Use them to send telemetry to this project.</p>
      <form className="search-form" onSubmit={e=>{e.preventDefault();void task(async()=>{const k=await api<{token:string}>(base+'/keys',post({name}));setKey(k.token);reload();});}}>
        <input value={name} onChange={e=>setName(e.target.value)} required/><button className="primary" disabled={!project||busy}>Create key</button></form>
      {key&&<pre>{key}</pre>}{keys.map(k=><div className="directory-row" key={k.id}><strong>{k.name}</strong><button onClick={()=>void task(async()=>{await api(base+'/keys/'+k.id,{method:'DELETE'});setKey('');reload();})}>Revoke</button></div>)}
    </section>}
    {canAdmin&&<section className="panel"><h2>Project access</h2><p className="muted">Adding a member restricts the project to assigned members and workspace administrators.</p>
      <form className="search-form" onSubmit={e=>{e.preventDefault();void task(async()=>{await api(base+'/members',post({user:member,role}));setMember('');reload();});}}>
        <select value={member} onChange={e=>setMember(e.target.value)} required><option value="">Select member</option>{members.filter(m=>['Developer','Viewer'].includes(m.role)).map(m=><option key={m.id} value={m.id}>{m.email}</option>)}</select>
        <select value={role} onChange={e=>setRole(e.target.value)}><option>Developer</option><option>Viewer</option></select><button disabled={!project||busy}>Assign</button>
      </form>
      {projectMembers.map(m=><div className="directory-row" key={m.user_id}><strong>{m.email} · {m.role}</strong><button onClick={()=>void task(async()=>{await api(base+'/members/'+m.user_id,{method:'DELETE'});reload();})}>Remove</button></div>)}
      <button disabled={!project} onClick={()=>void task(async()=>{await api(base+'/access',{method:'PATCH',body:JSON.stringify({restricted:false})});reload();})}>Allow all workspace members</button>
    </section>}
    {error&&<p className="error">{error}</p>}
  </>;
}
export type Workspace={id:string;name:string;role:string};
export function ProjectConfig({project,name,description,onChanged}:{project:string;name:string;description:string;onChanged:()=>void}) {
  const [title,setTitle]=useState(name),[desc,setDesc]=useState(description),[env,setEnv]=useState('');
  const [environments,setEnvironments]=useState<{name:string}[]>([]),[revision,setRevision]=useState(0);
  const {error,busy,task,setError}=useTask(),base='/projects/'+project;
  useEffect(()=>{api<typeof environments>(base+'/environments').then(setEnvironments).catch(e=>setError(e.message));},[project,revision]);
  return <section className="panel"><h2>Project configuration</h2>
    <form className="auth-form" onSubmit={e=>{e.preventDefault();void task(async()=>{await api(base,{method:'PATCH',body:JSON.stringify({name:title,description:desc})});onChanged();});}}>
      <label>Project name<input value={title} onChange={e=>setTitle(e.target.value)} required/></label>
      <label>Description<input value={desc} onChange={e=>setDesc(e.target.value)}/></label>
      <button className="primary" disabled={busy}>Save project</button>
    </form>
    <h3>Environments</h3>{environments.map(e=><span key={e.name} className="badge">{e.name} </span>)}
    <form className="search-form" onSubmit={e=>{e.preventDefault();void task(async()=>{await api(base+'/environments',post({name:env}));setEnv('');setRevision(r=>r+1);});}}>
      <input placeholder="Environment name" value={env} onChange={e=>setEnv(e.target.value)} pattern="[a-z][a-z0-9-]{0,39}" required/><button disabled={busy}>Add environment</button></form>
    {error&&<p className="error">{error}</p>}
  </section>;
}
export function WorkspaceSettings({workspace,onCreated,userEmail,canAdmin}:{workspace:string;onCreated:(id:string)=>void;userEmail:string;canAdmin:boolean}) {
  const [members,setMembers]=useState<{id:string;email:string;role:string}[]>([]),[email,setEmail]=useState(''),[role,setRole]=useState('Developer'),[name,setName]=useState('');
  const {error,busy,task,setError}=useTask(),[revision,setRevision]=useState(0);
  const [audit,setAudit]=useState<any[]|null>(null);
  useEffect(()=>{if(workspace)api<typeof members>('/workspaces/'+workspace+'/members').then(setMembers).catch(e=>setError(e.message));},[workspace,revision]);
  return <><div className="heading"><div><div className="eyebrow">WORKSPACE</div><h1>Settings</h1><p>Manage workspaces and team access.</p></div></div>
    <section className="panel"><h2>User profile</h2><p>{userEmail}</p><p className="muted">Workspace ID · {workspace}</p></section>
    <section className="panel"><h2>Create workspace</h2><form className="search-form" onSubmit={e=>{e.preventDefault();void task(async()=>{const w=await api<{id:string}>('/workspaces',post({name}));setName('');onCreated(w.id);});}}>
      <input value={name} onChange={e=>setName(e.target.value)} placeholder="Workspace name" required/><button className="primary" disabled={busy}>Create</button></form></section>
    <section className="panel"><h2><Users size={18}/> Team members</h2>
      {members.map(m=><div className="directory-row" key={m.id}><strong>{m.email} · {m.role}</strong>{canAdmin&&m.role!=='Owner'&&<button onClick={()=>void task(async()=>{await api('/workspaces/'+workspace+'/members/'+m.id,{method:'DELETE'});setRevision(n=>n+1);})}>Remove</button>}</div>)}
      {canAdmin&&<form className="search-form" onSubmit={e=>{e.preventDefault();void task(async()=>{await api('/workspaces/'+workspace+'/members',post({email,role}));setEmail('');setRevision(n=>n+1);});}}>
        <input type="email" placeholder="Registered user email" value={email} onChange={e=>setEmail(e.target.value)} required/>
        <select value={role} onChange={e=>setRole(e.target.value)}>{['Admin','Developer','Viewer'].map(r=><option key={r}>{r}</option>)}</select>
        <button disabled={busy||!workspace}><Check size={16}/> Save member</button></form>}
    </section>
    {canAdmin&&<section className="panel"><h2>Audit log</h2><button onClick={()=>void task(async()=>setAudit(await api('/workspaces/'+workspace+'/audit')))}>Load audit events</button>
      {audit?.map(a=><div className="result" key={a.id}>{a.action} · {stamp(a.created_at)}</div>)}
    </section>}{error&&<p className="error">{error}</p>}
  </>;
}
