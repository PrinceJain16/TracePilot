import {useEffect,useState,type FormEvent} from 'react';
import {createRoot} from 'react-dom/client';
import {Activity,BookOpen,Boxes,ChevronDown,ChevronRight,Compass,Layers3,LayoutDashboard,LogOut,Plug,Plus,Settings,Siren,Waypoints} from 'lucide-react';
import {api,post,refreshSession,setAccess} from './client.js';
import {Auth,type User} from './Auth.js';
import {Incidents,Integrations,WorkspaceSettings,ProjectConfig,type Workspace} from './Features.js';
import {Overview,TelemetryExplorer} from './Observability.js';
import type {TrafficSource} from './TrafficSource.js';
import {KnowledgeWorkspace} from './KnowledgeWorkspace.js';
import {SetupGuide} from './SetupGuide.js';
import './style.css';

type Project={id:string;name:string;description:string;workspace_id:string};
const pages=[
  {id:'overview',label:'Overview',icon:LayoutDashboard,group:'Observe'},
  {id:'telemetry',label:'Telemetry',icon:Activity,group:'Observe'},
  {id:'incidents',label:'Incidents',icon:Siren,group:'Observe'},
  {id:'knowledge',label:'Knowledge base',icon:BookOpen,group:'Investigate'},
  {id:'setup',label:'Project setup',icon:Compass,group:'Workspace'},
  {id:'projects',label:'Projects',icon:Boxes,group:'Workspace'},
  {id:'integrations',label:'Integrations',icon:Plug,group:'Workspace'},
  {id:'settings',label:'Settings',icon:Settings,group:'Workspace'},
] as const;
function currentPage(){const hash=location.hash.slice(1);return pages.some(p=>p.id===hash)?hash:'overview';}
function Dashboard({user,onLogout}:{user:User;onLogout:()=>void}) {
  const [source,setSource]=useState<TrafficSource>('application');
  const [page,setPage]=useState(currentPage),[projects,setProjects]=useState<Project[]>([]),[workspaces,setWorkspaces]=useState<Workspace[]>([]);
  const [workspace,setWorkspace]=useState(''),[selected,setSelected]=useState(''),[revision,setRevision]=useState(0);
  const [error,setError]=useState(''),[loading,setLoading]=useState(true),[busy,setBusy]=useState(false);
  const [creating,setCreating]=useState(false),[name,setName]=useState(''),[description,setDescription]=useState(''),[config,setConfig]=useState('');
  useEffect(()=>{const cb=()=>setPage(currentPage());addEventListener('hashchange',cb);return ()=>removeEventListener('hashchange',cb);},[]);
  useEffect(()=>{let active=true;api<Workspace[]>('/workspaces').then(w=>{if(active){setWorkspaces(w);setWorkspace(old=>w.some(x=>x.id===old)?old:w[0]?.id || '');}})
    .catch(e=>{if(active)setError(e.message);}).finally(()=>{if(active)setLoading(false);});return ()=>{active=false;};},[revision]);
  useEffect(()=>{let active=true;if(!workspace)return;
    api<Project[]>('/projects').then(all=>{if(active){const p=all.filter(x=>x.workspace_id===workspace);setProjects(p);setSelected(old=>p.some(x=>x.id===old)?old:p[0]?.id || '');}})
      .catch(e=>{if(active)setError(e.message);});return ()=>{active=false;};},[workspace,revision]);
  function create(){setName('');setDescription('');setCreating(true);}
  async function submit(e:FormEvent){e.preventDefault();setBusy(true);setError('');try{
    const p=await api<Project>('/projects',post({name,description,workspace}));setSelected(p.id);setCreating(false);setRevision(n=>n+1);location.hash='setup';
  }catch(e){setError((e as Error).message);}finally{setBusy(false);}}
  const project=projects.find(p=>p.id===selected);
  const canAdmin=['Owner','Admin'].includes(workspaces.find(w=>w.id===workspace)?.role || '');
  const missing=<div className="empty-state"><Compass size={24}/><div><h2>Select a project</h2><p>Create a project to configure its sources and receive telemetry.</p></div><button className="primary" onClick={create}><Plus size={15}/> Create project</button></div>;
  return <div className="shell">
    <aside className="sidebar">
      <a className="brand" href="#overview"><span className="brandmark"><Waypoints size={22}/></span><span>TracePilot<small>OBSERVABILITY</small></span></a>
      <nav aria-label="Main navigation">{['Observe','Investigate','Workspace'].map(group=><div className="nav-group" key={group}><div className="side-label">{group}</div>
        {pages.filter(p=>p.group===group).map(({id,label,icon:Icon})=><a key={id} className={'nav '+(page===id?'active':'')} href={'#'+id} aria-label={label} title={label}><Icon size={17}/><span>{label}</span>{page===id&&<ChevronRight className="nav-arrow" size={14}/>}</a>)}</div>)}</nav>
      <div className="side-bottom"><div className="local-icon"><Layers3 size={17}/></div><div><strong>{user.email}</strong><small>Signed in</small></div><button title="Sign out" onClick={onLogout}><LogOut size={15}/></button></div>
    </aside>
    <div className="main"><header className="topbar"><div className="crumb">Workspace <ChevronRight size={14}/> <span>{pages.find(p=>p.id===page)?.label}</span></div>
      <div className="actions"><button className="mobile-logout" aria-label="Sign out" onClick={onLogout}><LogOut size={16}/></button>
        <div className="project-select"><Layers3 size={15}/><select aria-label="Selected workspace" value={workspace} onChange={e=>{setSelected('');setProjects([]);setWorkspace(e.target.value);}}>{workspaces.map(w=><option key={w.id} value={w.id}>{w.name}</option>)}</select><ChevronDown size={13}/></div>
        <div className="project-select"><Boxes size={15}/><select aria-label="Selected project" value={selected} onChange={e=>setSelected(e.target.value)}>{!projects.length&&<option value="">No projects</option>}{projects.map(p=><option key={p.id} value={p.id}>{p.name}</option>)}</select><ChevronDown size={13}/></div>
      </div></header>
      <main>
        {error&&<div className="error" role="alert">{error}<button onClick={()=>setError('')}>Dismiss</button></div>}
        {loading?<p className="loading">Loading workspace…</p>:<>
          {page==='overview'&&(selected?<Overview key={selected} project={selected} source={source} onSource={setSource} onSetup={()=>location.hash='setup'}/>:missing)}
          {page==='telemetry'&&(selected?<TelemetryExplorer key={selected} project={selected} source={source} onSource={setSource} onSetup={()=>location.hash='setup'}/>:missing)}
          {page==='incidents'&&(selected?<Incidents key={selected} project={selected} workspace={workspace} source={source} onSource={setSource}/>:missing)}
          {page==='knowledge'&&(selected?<KnowledgeWorkspace key={selected} project={selected}/>:missing)}
          {page==='setup'&&<SetupGuide key={selected} project={selected} onCreate={create}/>}
          {page==='integrations'&&<Integrations key={selected} project={selected} workspace={workspace} canAdmin={canAdmin}/>}
          {page==='settings'&&<WorkspaceSettings workspace={workspace} userEmail={user.email} canAdmin={canAdmin} onCreated={w=>{setSelected('');setProjects([]);setWorkspace(w);setRevision(n=>n+1);}}/>}
          {page==='projects'&&<><div className="page-heading"><div><div className="kicker"><span className="signal-dot"/> WORKSPACE</div><h1>Projects</h1><p>Manage project boundaries and environments.</p></div><button className="primary" onClick={create}><Plus size={16}/> Create project</button></div>
            <section className="surface"><h2>Project directory</h2>{projects.length?projects.map(p=><div className="directory-row" key={p.id}><Boxes size={18}/><div><strong>{p.name}</strong><p>{p.description || 'No description'}</p></div>
              <button onClick={()=>setConfig(p.id)}>Configure</button><button onClick={()=>{setSelected(p.id);location.hash='overview';}}>Open</button></div>):<p className="empty">No projects in this workspace.</p>}</section>
            {projects.filter(p=>p.id===config).map(p=><ProjectConfig key={p.id} project={p.id} name={p.name} description={p.description} onChanged={()=>setRevision(n=>n+1)}/>)}</>}
        </>}
      </main>
    </div>
    {creating&&<div className="overlay" onMouseDown={()=>setCreating(false)}><form className="dialog" role="dialog" aria-modal="true" onMouseDown={e=>e.stopPropagation()} onSubmit={submit}>
      <h2>Create project</h2><label>Name<input autoFocus value={name} onChange={e=>setName(e.target.value)} required maxLength={100}/></label>
      <label>Description<textarea value={description} onChange={e=>setDescription(e.target.value)} rows={3}/></label>
      <div className="actions"><button type="button" onClick={()=>setCreating(false)}>Cancel</button><button className="primary" disabled={busy}>Create project</button></div></form></div>}
  </div>;
}
function App() {
  const [user,setUser]=useState<User|null>(null),[ready,setReady]=useState(false);
  useEffect(()=>{const expired=()=>{setAccess('');setUser(null);};addEventListener('tracepilot:session-expired',expired);return ()=>removeEventListener('tracepilot:session-expired',expired);},[]);
  useEffect(()=>{void(async()=>{if(await refreshSession())try{setUser(await api<User>('/me'));}catch{}setReady(true);})();},[]);
  if(!ready)return <div className="auth-screen">Loading workspace…</div>;
  if(!user)return <Auth onLogin={setUser}/>;
  return <Dashboard user={user} onLogout={()=>{void api('/auth/logout',post({})).catch(()=>{}).finally(()=>{setAccess('');setUser(null);});}}/>;
}
createRoot(document.getElementById('root')!).render(<App/>);
