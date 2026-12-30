import {useEffect,useState} from 'react';
import {BookOpen,FileText,MessageSquare,Plus,Send,SlidersHorizontal,Upload} from 'lucide-react';
import {api,post} from './client.js';

type Doc={id:string;name:string;status:string|null;error:string|null;created_at:string};
type Conversation={id:string;title:string;updated_at:string};
type Citation={number:number;id:string;name:string;text:string;location?:string;score?:number;score_type?:string;
  source_type?:string;path?:string;commit_sha?:string;start_line?:number;end_line?:number;url?:string};
type Answer={answer:string;provider:string;citations:Citation[]};
type Turn={id:string;question:string;answer:string};
type Source={id:string;name:string;type:string};
type Evaluation={question:string;candidate_chunks:number;k:number;retrieval_ms?:number;modes:Record<string,{precision_at_3:number;recall_at_3:number|null;reciprocal_rank:number;ranking_ms?:number;hits:{id:string;name:string;score:number}[]}>};
type Config={llm:string;embedding:string;dimensions:number};
const date=(s:string)=>new Date(s).toLocaleString();
function Markdown({text}:{text:string}) {
  // Render a safe subset as React text. Model output is never treated as HTML.
  const parts=text.split(/(```[\s\S]*?```)/g);
  return <div className="markdown">{parts.map((part,i)=>part.startsWith('```')
    ? <pre key={i}><code>{part.slice(3,-3).replace(/^[\w+-]*\n/,'')}</code></pre>
    : <div key={i} className="preserve">{part.split(/(`[^`]+\`|\*\*[^*]+\*\*)/g).map((s,j)=>
      s.startsWith('`')&&s.endsWith('`')?<code key={j}>{s.slice(1,-1)}</code>:
      s.startsWith('**')&&s.endsWith('**')?<strong key={j}>{s.slice(2,-2)}</strong>:s)}</div>)}</div>;
}
function Reply({answer}:{answer:Answer}) {
  return <div className="assistant-answer"><div className="caption">Assistant · {answer.provider}</div><Markdown text={answer.answer}/>
    {!!answer.citations.length&&<div className="sources"><h3>Sources</h3>{answer.citations.map(c=><details key={c.id}>
      <summary>[{c.number}] {c.name} {c.location&&'· '+c.location} {c.score!=null&&<span className="tag">RRF {c.score.toFixed(3)}</span>}</summary>
      {c.commit_sha&&<p className="caption">Revision {c.commit_sha.slice(0,12)} · Lines {c.start_line}–{c.end_line}</p>}
      {c.url?.startsWith('https://github.com/')&&<a className="text-link" href={c.url+(c.start_line?'#L'+c.start_line+'-L'+c.end_line:'')} target="_blank" rel="noreferrer">Open on GitHub</a>}
      <pre><code>{c.text}</code></pre></details>)}</div>}</div>;
}
export function KnowledgeWorkspace({project}:{project:string}) {
  const base='/projects/'+project;
  const [tab,setTab]=useState<'assistant'|'documents'|'evaluation'>('assistant');
  const [docs,setDocs]=useState<Doc[]>([]),[conversations,setConversations]=useState<Conversation[]>([]);
  const [sources,setSources]=useState<Source[]>([]),[source,setSource]=useState('all'),[sourceSearch,setSourceSearch]=useState('');
  const [conversation,setConversation]=useState(''),[turns,setTurns]=useState<Turn[]>([]),[question,setQuestion]=useState('');
  const [config,setConfig]=useState<Config|null>(null),[error,setError]=useState(''),[busy,setBusy]=useState(false);
  const [upload,setUpload]=useState(false),[name,setName]=useState(''),[content,setContent]=useState(''),[pdf,setPdf]=useState('');
  const [evalQuestion,setEvalQuestion]=useState(''),[relevant,setRelevant]=useState<string[]>([]),[evaluations,setEvaluations]=useState<Evaluation[]>([]);
  const [revision,setRevision]=useState(0);
  const reload=()=>setRevision(n=>n+1);
  useEffect(()=>{let active=true;
    Promise.all([api<Doc[]>(base+'/documents'),api<Conversation[]>(base+'/conversations'),api<Config>(base+'/knowledge-config',post({})),api<{result:Evaluation}[]>(base+'/evaluations'),api<Source[]>(base+'/knowledge-sources')])
      .then(([d,c,k,e,s])=>{if(active){setDocs(d);setConversations(c);setConfig(k);setEvaluations(e.map(x=>x.result));setSources(s);}})
      .catch(e=>{if(active)setError(e.message);});
    return ()=>{active=false;};
  },[base,revision]);
  useEffect(()=>{if(!docs.some(d=>['Pending','Running'].includes(d.status || '')))return;
    const timer=setInterval(reload,2500);return ()=>clearInterval(timer);
  },[docs]);
  useEffect(()=>{let active=true;setTurns([]);
    if(conversation)api<Turn[]>(base+'/conversations/'+conversation).then(t=>{if(active)setTurns(t);}).catch(e=>{if(active)setError(e.message);});
    return ()=>{active=false;};
  },[base,conversation,revision]);
  async function action(fn:()=>Promise<void>) {setBusy(true);setError('');try{await fn();}catch(e){setError((e as Error).message);}finally{setBusy(false);}}
  async function ask() {
    const q=question.trim();if(!q)return;
    let id=conversation;
    if(!id){const c=await api<Conversation>(base+'/conversations',post({title:q.slice(0,100)}));id=c.id;setConversation(id);}
    await api(base+'/conversations/'+id+'/ask',post({question:q,source}));setQuestion('');reload();
  }
  async function file(f:File) {
    if(f.size>4800000)throw new Error('File exceeds 4.8 MB');
    setName(f.name);setContent('');setPdf('');
    if(f.name.toLowerCase().endsWith('.pdf')) {
      const data=await new Promise<string>((resolve,reject)=>{const r=new FileReader();r.onload=()=>resolve(String(r.result).split(',')[1]);r.onerror=()=>reject(new Error('Unable to read file'));r.readAsDataURL(f);});
      setPdf(data);
    } else setContent(await f.text());
  }
  return <>
    <div className="page-heading"><div><div className="kicker"><span className="signal-dot"/> PROJECT CONTEXT</div><h1>Knowledge workspace</h1><p>Investigate project documentation with grounded answers.</p></div></div>
    {config&&<div className="provider-strip"><span>Generation <b>{config.llm}</b></span><span>Embeddings <b>{config.embedding}</b></span><span>{config.dimensions} dimensions</span></div>}
    <div className="seg view-tabs">{([{id:'assistant',label:'Assistant',icon:MessageSquare},{id:'documents',label:'Documents',icon:FileText},{id:'evaluation',label:'Retrieval evaluation',icon:SlidersHorizontal}] as const).map(({id,label,icon:Icon})=><button key={id} className={tab===id?'chosen':''} onClick={()=>{setTab(id);setError('');}}><Icon size={15}/> {label}</button>)}</div>
    {error&&<p role="alert" className="error">{error}</p>}
    {tab==='assistant'&&<div className="knowledge-grid"><aside className="surface conversation-list"><div className="surface-head"><h2>Conversations</h2><button aria-label="New conversation" onClick={()=>{setConversation('');setTurns([]);setQuestion('');}}><Plus size={16}/></button></div>
      {conversations.length?conversations.map(c=><button className={'conversation-item '+(conversation===c.id?'selected':'')} key={c.id} onClick={()=>setConversation(c.id)}>{c.title}</button>):<p className="empty">Your conversations will appear here.</p>}</aside>
      <section className="surface chat"><div className="surface-head"><div><h2><MessageSquare size={17}/> Knowledge assistant</h2><p>Answers cite project documents and repository code.</p></div>
        <select aria-label="Knowledge source" value={source} onChange={e=>setSource(e.target.value)}><option value="all">All sources</option><option value="documents">Documents</option><option value="repository">Repository</option></select></div>
        {!turns.length&&<div className="chat-empty"><BookOpen size={25}/><h3>Ask about your project</h3><p>{sources.length?'Start a conversation or select one from the history.':'Connect a repository or index a document to provide source material.'}</p>{!sources.length&&<button onClick={()=>setTab('documents')}>Manage documents</button>}</div>}
        {turns.map(t=><div className="turn" key={t.id}><div className="caption">You</div><strong>{t.question}</strong><Reply answer={JSON.parse(t.answer)}/></div>)}
        <form className="chat-compose" onSubmit={e=>{e.preventDefault();void action(ask);}}><textarea aria-label="Documentation question" placeholder="Ask a documentation question" value={question} onChange={e=>setQuestion(e.target.value)} maxLength={1000} required/>
          <button className="primary" disabled={busy||!question.trim()}><Send size={15}/> {busy?'Working…':'Send'}</button></form>
      </section></div>}
    {tab==='documents'&&<section className="surface"><div className="surface-head"><div><h2>Document library</h2><p>Text, Markdown and text-based PDFs</p></div><button className="primary" onClick={()=>setUpload(!upload)}><Upload size={15}/> Upload document</button></div>
      {upload&&<form className="stack-form" onSubmit={e=>{e.preventDefault();void action(async()=>{await api(base+'/documents',post({name,...(pdf?{pdf}:{content})}));setUpload(false);setName('');setContent('');setPdf('');reload();});}}>
        <label>File<input type="file" accept=".txt,.md,.pdf" onChange={e=>{const f=e.target.files?.[0];if(f)void action(()=>file(f));}}/></label>
        <label>Document name<input value={name} onChange={e=>setName(e.target.value)} required maxLength={160}/></label>
        {!pdf&&<label>Text content<textarea value={content} onChange={e=>setContent(e.target.value)} rows={4} required/></label>}
        <div className="actions"><button className="primary" disabled={busy}>Start indexing</button><button type="button" onClick={()=>setUpload(false)}>Cancel</button></div></form>}
      {docs.length?docs.map(d=><div className="directory-row" key={d.id}><FileText size={17}/><div><strong>{d.name}</strong><p>{date(d.created_at)} {d.error&&'· '+d.error}</p>
        {['Pending','Running'].includes(d.status || '')&&<progress aria-label="Indexing in progress"/>}</div><span className={'tag '+(d.status==='Failed'?'bad-tag':'')}>{d.status || 'Unindexed'}</span>
        <button disabled={busy} onClick={()=>void action(async()=>{await api(base+'/documents/'+d.id+'/reindex',post({}));reload();})}>Reindex</button>
        <button disabled={busy} onClick={()=>{if(confirm('Delete this document?'))void action(async()=>{await api(base+'/documents/'+d.id,{method:'DELETE'});reload();});}}>Delete</button></div>):<p className="empty">No documents indexed yet.</p>}</section>}
    {tab==='evaluation'&&<section className="surface"><h2>Retrieval evaluation</h2><p>Compare source rankings using manually labelled documents and repository files.</p>
      <form className="stack-form" onSubmit={e=>{e.preventDefault();void action(async()=>{await api(base+'/evaluations',post({question:evalQuestion,relevant}));reload();});}}>
        <label>Evaluation query<input value={evalQuestion} onChange={e=>setEvalQuestion(e.target.value)} required/></label>
        <label>Find sources<input value={sourceSearch} onChange={e=>setSourceSearch(e.target.value)} placeholder="Filter source names"/></label>
        <fieldset><legend>Relevant sources</legend>{sources.length?sources.filter(s=>s.name.toLowerCase().includes(sourceSearch.toLowerCase())).slice(0,200).map(d=><label className="check-label" key={d.id}><input type="checkbox" checked={relevant.includes(d.id)} onChange={e=>setRelevant(old=>e.target.checked?[...old,d.id]:old.filter(x=>x!==d.id))}/>{d.name} · {d.type}</label>):<p className="empty">Index sources before evaluating.</p>}</fieldset>
        <button className="primary" disabled={busy||!relevant.length}>Run evaluation</button></form>
      {evaluations.length>0&&<p>Mean reciprocal rank across {evaluations.length} evaluations · {['keyword','semantic','hybrid'].map(m=>m+' '+(evaluations.reduce((n,e)=>n+(e.modes[m]?.reciprocal_rank || 0),0)/evaluations.length).toFixed(2)).join(' · ')}</p>}
      {evaluations.map((e,i)=><div className="evaluation" key={i}><h3>{e.question}</h3><p>{e.candidate_chunks} candidate chunks · top {e.k} sources {e.retrieval_ms!=null&&'· Retrieval '+e.retrieval_ms+' ms'}</p>
        <div className="table-wrap"><table><thead><tr><th>Method</th><th>Precision@3</th><th>Recall@3</th><th>Reciprocal rank</th><th>Ranked documents</th></tr></thead>
          <tbody>{Object.entries(e.modes).map(([mode,m])=><tr key={mode}><td>{mode} {m.ranking_ms!=null&&<small>{m.ranking_ms} ms ranking</small>}</td><td>{m.precision_at_3.toFixed(2)}</td><td>{m.recall_at_3?.toFixed(2) ?? '—'}</td><td>{m.reciprocal_rank.toFixed(2)}</td><td>{m.hits.map(h=>h.name+' ('+h.score.toFixed(3)+')').join(', ') || 'None'}</td></tr>)}</tbody></table></div></div>)}
    </section>}
  </>;
}
