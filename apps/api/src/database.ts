import { Pool } from 'pg';
import { DatabaseSync } from 'node:sqlite';
import { mkdirSync } from 'node:fs';
import { dirname } from 'node:path';

export type Row = Record<string, any>;
export interface Queryable {
  query(sql: string, values?: unknown[]): Promise<Row[]>;
}
export interface Database extends Queryable {
  kind: 'sqlite' | 'postgres';
  transaction<T>(fn: (connection: Queryable) => Promise<T>): Promise<T>;
  close(): Promise<void>;
}
export async function connectDatabase(url?: string, path = 'data/tracepilot.sqlite'): Promise<Database> {
  if (url) {
    const pool = new Pool({connectionString:url, max:10, connectionTimeoutMillis:5000});
    // Idle connections can be terminated by a database restart.
    pool.on('error',()=>console.error('PostgreSQL idle connection lost; the pool will reconnect.'));
    const translate = (sql:string) => { let n = 0; return sql.replace(/\?/g, () => '$' + ++n); };
    const query = async (sql:string, values:unknown[] = []) => (await pool.query(translate(sql), values)).rows;
    await query('SELECT 1');
    return {
      kind:'postgres', query,
      async transaction(fn) {
        const client = await pool.connect();
        try {
          await client.query('BEGIN');
          const result = await fn({query:async (sql, values = []) => (await client.query(translate(sql), values)).rows});
          await client.query('COMMIT');
          return result;
        } catch (e) { await client.query('ROLLBACK'); throw e; }
        finally { client.release(); }
      },
      close:() => pool.end()
    };
  }
  if (path!==':memory:') mkdirSync(dirname(path),{recursive:true});
  const db=new DatabaseSync(path);
  db.exec('PRAGMA foreign_keys=ON; PRAGMA busy_timeout=5000');
  let tail: Promise<unknown> = Promise.resolve();
  const exclusive = <T>(fn:() => Promise<T>):Promise<T> => {
    const next = tail.then(fn, fn);
    tail = next.catch(() => {});
    return next;
  };
  const direct:Queryable = {async query(sql, values = []) {
    const statement = db.prepare(sql);
    return statement.columns().length ? statement.all(...values as any[]) : (statement.run(...values as any[]), []);
  }};
  return {
    kind:'sqlite',
    query:(sql, values) => exclusive(() => direct.query(sql, values)),
    transaction:fn => exclusive(async () => {
      db.exec('BEGIN IMMEDIATE');
      try {const result = await fn(direct); db.exec('COMMIT'); return result;}
      catch(e) {db.exec('ROLLBACK'); throw e;}
    }),
    async close() {await tail; db.close();}
  };
}
