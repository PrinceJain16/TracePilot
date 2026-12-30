import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { dirname, resolve } from 'node:path';
const root = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const commands = [
  [process.execPath, ['--import', 'tsx', 'apps/api/src/server.ts']],
  [process.env.PYTHON || 'python', ['-m','uvicorn','main:app','--app-dir','services/knowledge','--host','127.0.0.1','--port','8001']],
  [process.execPath, ['node_modules/vite/bin/vite.js', '--config', 'vite.config.ts']]
];
const children = commands.map(([command, args]) => spawn(command, args, {cwd: root, stdio:'inherit'}));
let stopping = false;
function stop(code = 0) {
  if (stopping) return;
  stopping = true;
  for (const child of children) child.kill();
  process.exitCode = code;
}
for (const child of children) {
  child.on('error', e => { console.error(e.message); stop(1); });
  child.on('exit', code => { if (!stopping) stop(code || 1); });
}
process.on('SIGINT', () => stop());
process.on('SIGTERM', () => stop());
