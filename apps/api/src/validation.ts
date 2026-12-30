import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { mkdtemp, mkdir, writeFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, dirname, resolve, sep } from 'node:path';
import type { Database } from './database.js';
import { validatePatch } from './repository.js';
import { id } from './platform.js';
const run=promisify(execFile);
export async function validateProposal(db:Database,project:string,proposal:string) {
  if (process.env.ENABLE_DOCKER_VALIDATION!=='true') throw new Error('Docker validation is disabled');
  const row=(await db.query('SELECT f.* FROM proposals f JOIN investigations v ON v.id=f.investigation_id JOIN incidents n ON n.id=v.incident_id WHERE f.id=? AND n.project_id=?',[proposal,project]))[0];
  if (!row) throw new Error('Proposal not found');
  const refs=await db.query('SELECT DISTINCT ref FROM repository_files WHERE project_id=?',[project]);
  if (!row.source_ref || refs.length!==1 || refs[0].ref!==row.source_ref) throw new Error('Repository revision changed; generate a new proposal');
  const files=await db.query('SELECT path,content FROM repository_files WHERE project_id=? LIMIT 100',[project]) as {path:string;content:string}[];
  const changes=validatePatch(row.patch,files);
  const dir=await mkdtemp(join(tmpdir(),'tracepilot-')), container='tracepilot-'+id();
  let report:Record<string,unknown>;
  try {
    for (const file of files) {
      const target=resolve(dir,file.path);
      if (!target.startsWith(resolve(dir)+sep)) throw new Error('Invalid snapshot path');
      await mkdir(dirname(target),{recursive:true});
      await writeFile(target,changes.find(c=>c.path===file.path)?.content ?? file.content);
    }
    try {
      const result=await run('docker',['run','--name',container,'--pull=never','--network','none','--read-only',
        '--cap-drop','ALL','--security-opt','no-new-privileges','--pids-limit','128','--memory','512m','--cpus','1',
        '--user','65534:65534','--tmpfs','/tmp:rw,nosuid,size=64m','--mount',
        'type=bind,source='+dir+',target=/workspace,readonly','--workdir','/workspace','node:24-slim','node','--test'],
        {timeout:120000,maxBuffer:256000,windowsHide:true});
      report={status:'Passed',exit_code:0,stdout:result.stdout.slice(0,100000),stderr:result.stderr.slice(0,100000)};
    } catch(e) {
      const error=e as Error & {code?:number|string;stdout?:string;stderr?:string;killed?:boolean};
      report={status:'Failed',exit_code:error.code ?? null,stdout:(error.stdout || '').slice(0,100000),
        stderr:(error.stderr || error.message).slice(0,100000),timeout:!!error.killed};
    }
  } finally {
    await run('docker',['rm','-f',container],{timeout:15000,windowsHide:true}).catch(()=>{});
    await rm(dir,{recursive:true,force:true});
  }
  await db.query('UPDATE proposals SET validation=? WHERE id=?',[JSON.stringify(report!),proposal]);
}
