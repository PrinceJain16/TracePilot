import { readFile,writeFile } from 'node:fs/promises';
import { randomBytes } from 'node:crypto';
const template=await readFile('.env.example','utf8');
const secret=()=>randomBytes(32).toString('hex');
const env=template.replace('JWT_SECRET=','JWT_SECRET='+secret())
  .replace('POSTGRES_PASSWORD=','POSTGRES_PASSWORD='+secret())
  .replace('CLICKHOUSE_PASSWORD=','CLICKHOUSE_PASSWORD='+secret());
await writeFile('.env',env,{flag:'wx',mode:0o600});
console.log('Created .env with local development secrets.');
