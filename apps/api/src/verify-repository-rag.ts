import {connectDatabase} from './database.js';
import {knowledge,retrieve} from './knowledge.js';
const db=await connectDatabase(process.env.DATABASE_URL,process.env.TRACEPILOT_DB);
try {
  const project=(await db.query("SELECT p.id FROM projects p JOIN repositories r ON r.project_id=p.id WHERE p.name=? AND LOWER(r.repository) LIKE ?",['CodeForge','%/codeforge']))[0];
  if(!project) throw new Error('CodeForge project not found');
  const cases=[
    ['How does CodeForge process code submissions?',/submissionController|submissionQueue/i,
      ['backend/controllers/submissionController.js','backend/queues/submissionQueue.js','backend/routes/submissionRoutes.js','worker/worker.js','worker/executeCpp.js']],
    ['How are Redis and BullMQ used?',/submissionQueue|worker\/worker/i,
      ['backend/queues/submissionQueue.js','worker/worker.js','backend/controllers/submissionController.js']],
    ['How does the C++ execution worker function?',/executeCpp/i,
      ['worker/executeCpp.js','worker/worker.js']],
    ['How does authentication work?',/authController|authRoutes|middleware\/auth|authMiddleware/i,
      ['backend/controllers/authController.js','backend/routes/authRoutes.js','backend/authRoutes.js','backend/middleware/auth.js','backend/authMiddleware.js','frontend/src/pages/Login.jsx','frontend/src/pages/Register.jsx']]
  ] as const;
  const metrics=[];
  for(const [question,expected,labelledPaths] of cases) {
    const labels=await db.query('SELECT DISTINCT file_id,path FROM repository_chunks WHERE project_id=?',[project.id]);
    const relevant=labels.filter(r=>(labelledPaths as readonly string[]).includes(r.path)).map(r=>'repo:'+r.file_id);
    if(!relevant.length) throw new Error('Missing expected indexed source');
    const start=performance.now();
    const vector=await knowledge('/embed',{content:question}) as number[];
    const documents=await retrieve(db,project.id,question,vector,'repository');
    if((await retrieve(db,'nonexistent-project',question,vector,'repository')).length) throw new Error('Project isolation failed');
    const retrieval_ms=Math.round(performance.now()-start);
    const answer=await knowledge('/answer',{question,documents,query_embedding:vector}) as any;
    if(answer.provider!=='gemini' || !answer.citations.length) {
      const ranked=await knowledge('/retrieve',{question,documents,query_embedding:vector}) as any[];
      throw new Error('Live grounded answer unavailable for '+question+'; provider='+answer.provider+'; ranked paths='+ranked.map(r=>r.path).join(','));
    }
    for(const c of answer.citations) {
      const actual=documents.find(d=>d.id===c.id);
      if(!actual || c.path!==actual.path || c.commit_sha!==actual.commit_sha || c.start_line!==actual.start_line || c.end_line!==actual.end_line)
        throw new Error('Citation metadata mismatch');
    }
    const comparison=await knowledge('/compare',{question,documents,query_embedding:vector,relevant}) as any;
    const expectedCitation=answer.citations.some((c:any)=>expected.test(c.path));
    if(!expectedCitation) {
      const ranked=await knowledge('/retrieve',{question,documents,query_embedding:vector}) as any[];
      throw new Error('Expected source not cited for '+question+'; cited='+answer.citations.map((c:any)=>c.path).join(',')+'; ranked='+ranked.map(r=>r.path).join(','));
    }
    const evaluation=Object.fromEntries(Object.entries(comparison.modes).map(([mode,value]:[string,any])=>[mode,{
      precision_at_3:value.precision_at_3,recall_at_3:value.recall_at_3,reciprocal_rank:value.reciprocal_rank,ranking_ms:value.ranking_ms}]));
    metrics.push({question,provider:answer.provider,citations:answer.citations.map((c:any)=>({path:c.path,lines:[c.start_line,c.end_line]})),
      expectedCitation,retrieval_ms,evaluation});
  }
  console.log(JSON.stringify(metrics,null,2));
} finally {await db.close();}
