import React,{useState} from 'react';
import { Waypoints, Activity, BookOpen, SearchCheck } from 'lucide-react';
import { api,post,setAccess } from './client.js';
import { Button } from './components/ui/button.js';
export type User={id:string;email:string};
export function Auth({onLogin}:{onLogin:(u:User)=>void}) {
  const [register,setRegister]=useState(false),[email,setEmail]=useState(''),[password,setPassword]=useState('');
  const [workspace,setWorkspace]=useState(''),[error,setError]=useState(''),[busy,setBusy]=useState(false);
  async function submit(e:React.FormEvent) {
    e.preventDefault();setBusy(true);setError('');
    try {
      const result=await api<{user:User;access:string}>('/auth/'+(register?'register':'login'),post({email,password,workspace}));
      setAccess(result.access);onLogin(result.user);
    } catch(e) {setError((e as Error).message);} finally {setBusy(false);}
  }
  return <div className="auth-screen"><div className="auth-layout"><section className="auth-intro">
    <div className="eyebrow"><span className="dot"/> DEVELOPER OBSERVABILITY</div>
    <h1>Understand your application in context.</h1>
    <p>Explore telemetry, connect source code and investigate software failures with evidence from your own project.</p>
    {[{icon:Activity,title:'Explore telemetry',text:'Review logs, metrics and distributed traces.'},
      {icon:SearchCheck,title:'Investigate incidents',text:'Group related failures and review evidence.'},
      {icon:BookOpen,title:'Search project knowledge',text:'Find relevant documentation and source context.'}].map(({icon:Icon,title,text})=>
      <div className="intro-feature" key={title}><span className="stat-icon"><Icon size={18}/></span><div><strong>{title}</strong><p>{text}</p></div></div>)}
  </section><div className="auth-card">
    <div className="brand"><span className="brandmark"><Waypoints size={23}/></span>TracePilot</div>
    <div className="eyebrow">DEVELOPER WORKSPACE</div><h1>{register?'Create your account':'Sign in'}</h1>
    <p>Explore application telemetry and investigate software incidents.</p>
    <form onSubmit={submit} className="auth-form">
      <label>Email<input type="email" value={email} onChange={e=>setEmail(e.target.value)} required autoComplete="email"/></label>
      <label>Password<input type="password" minLength={10} maxLength={128} value={password} onChange={e=>setPassword(e.target.value)} required autoComplete={register?'new-password':'current-password'}/></label>
      {register&&<label>Workspace name<input value={workspace} onChange={e=>setWorkspace(e.target.value)} required maxLength={100}/></label>}
      {error&&<p className="error" role="alert">{error}</p>}
      <Button variant="primary" disabled={busy}>{register?'Create account':'Sign in'}</Button>
    </form>
    <button className="auth-switch" onClick={()=>{setRegister(!register);setError('');}}>{register?'Already registered? Sign in':'New to TracePilot? Create an account'}</button>
  </div></div></div>;
}
