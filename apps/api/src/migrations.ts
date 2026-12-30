import type { Database, Queryable } from './database.js';

const schema = `
CREATE TABLE IF NOT EXISTS users (id TEXT PRIMARY KEY, email TEXT NOT NULL UNIQUE, password_hash TEXT NOT NULL, created_at TEXT NOT NULL);
CREATE TABLE IF NOT EXISTS workspaces (id TEXT PRIMARY KEY, name TEXT NOT NULL, created_at TEXT NOT NULL);
CREATE TABLE IF NOT EXISTS members (workspace_id TEXT NOT NULL REFERENCES workspaces(id), user_id TEXT NOT NULL REFERENCES users(id), role TEXT NOT NULL, PRIMARY KEY(workspace_id,user_id));
CREATE TABLE IF NOT EXISTS project_workspaces (project_id TEXT PRIMARY KEY REFERENCES projects(id), workspace_id TEXT NOT NULL REFERENCES workspaces(id));
CREATE TABLE IF NOT EXISTS environments (project_id TEXT NOT NULL REFERENCES projects(id), name TEXT NOT NULL, PRIMARY KEY(project_id,name));
CREATE TABLE IF NOT EXISTS project_members (project_id TEXT NOT NULL REFERENCES projects(id), user_id TEXT NOT NULL REFERENCES users(id), role TEXT NOT NULL, PRIMARY KEY(project_id,user_id));
CREATE TABLE IF NOT EXISTS project_policies (project_id TEXT PRIMARY KEY REFERENCES projects(id), restricted INTEGER NOT NULL);
CREATE TABLE IF NOT EXISTS legacy_claim (id TEXT PRIMARY KEY);
CREATE TABLE IF NOT EXISTS refresh_sessions (id TEXT PRIMARY KEY, user_id TEXT NOT NULL REFERENCES users(id), token_hash TEXT NOT NULL UNIQUE, expires_at TEXT NOT NULL);
CREATE TABLE IF NOT EXISTS api_keys (id TEXT PRIMARY KEY, project_id TEXT NOT NULL REFERENCES projects(id), name TEXT NOT NULL, token_hash TEXT NOT NULL UNIQUE, created_at TEXT NOT NULL);
CREATE TABLE IF NOT EXISTS audit_logs (id TEXT PRIMARY KEY, workspace_id TEXT NOT NULL REFERENCES workspaces(id), user_id TEXT, action TEXT NOT NULL, resource TEXT NOT NULL, created_at TEXT NOT NULL);
CREATE TABLE IF NOT EXISTS incidents (id TEXT PRIMARY KEY, project_id TEXT NOT NULL REFERENCES projects(id), title TEXT NOT NULL, service TEXT NOT NULL, environment TEXT NOT NULL, fingerprint TEXT NOT NULL, bucket TEXT NOT NULL, status TEXT NOT NULL, severity TEXT NOT NULL, created_at TEXT NOT NULL, updated_at TEXT NOT NULL, UNIQUE(project_id,fingerprint,bucket));
CREATE TABLE IF NOT EXISTS incident_events (id TEXT PRIMARY KEY, incident_id TEXT NOT NULL REFERENCES incidents(id), sample_id TEXT, type TEXT NOT NULL, message TEXT NOT NULL, created_at TEXT NOT NULL);
CREATE TABLE IF NOT EXISTS incident_assignments (incident_id TEXT PRIMARY KEY REFERENCES incidents(id), user_id TEXT NOT NULL REFERENCES users(id));
CREATE TABLE IF NOT EXISTS investigations (id TEXT PRIMARY KEY, incident_id TEXT NOT NULL REFERENCES incidents(id), status TEXT NOT NULL, report TEXT, created_at TEXT NOT NULL, updated_at TEXT NOT NULL);
CREATE TABLE IF NOT EXISTS investigation_steps (id TEXT PRIMARY KEY, investigation_id TEXT NOT NULL REFERENCES investigations(id), tool TEXT NOT NULL, result TEXT NOT NULL, created_at TEXT NOT NULL);
CREATE TABLE IF NOT EXISTS investigation_messages (id TEXT PRIMARY KEY, investigation_id TEXT NOT NULL REFERENCES investigations(id), question TEXT NOT NULL, answer TEXT NOT NULL, created_at TEXT NOT NULL);
CREATE TABLE IF NOT EXISTS repositories (project_id TEXT PRIMARY KEY REFERENCES projects(id), repository TEXT NOT NULL, token_cipher TEXT NOT NULL, updated_at TEXT NOT NULL);
CREATE TABLE IF NOT EXISTS repository_files (id TEXT PRIMARY KEY, project_id TEXT NOT NULL REFERENCES projects(id), path TEXT NOT NULL, ref TEXT NOT NULL, content TEXT NOT NULL, url TEXT NOT NULL, UNIQUE(project_id,path,ref));
CREATE TABLE IF NOT EXISTS repository_commits (id TEXT PRIMARY KEY, project_id TEXT NOT NULL REFERENCES projects(id), sha TEXT NOT NULL, message TEXT NOT NULL, url TEXT NOT NULL, created_at TEXT NOT NULL);
CREATE TABLE IF NOT EXISTS repository_changes (id TEXT PRIMARY KEY, project_id TEXT NOT NULL REFERENCES projects(id), sha TEXT NOT NULL, path TEXT NOT NULL, patch TEXT NOT NULL, url TEXT NOT NULL);
CREATE TABLE IF NOT EXISTS chunks (id TEXT PRIMARY KEY, project_id TEXT NOT NULL REFERENCES projects(id), document_id TEXT NOT NULL REFERENCES documents(id), chunk_index INTEGER NOT NULL, content TEXT NOT NULL, embedding TEXT NOT NULL, source_location TEXT NOT NULL DEFAULT '', UNIQUE(document_id,chunk_index));
CREATE TABLE IF NOT EXISTS jobs (id TEXT PRIMARY KEY, project_id TEXT NOT NULL REFERENCES projects(id), type TEXT NOT NULL, payload TEXT NOT NULL, status TEXT NOT NULL, attempts INTEGER NOT NULL DEFAULT 0, error TEXT, created_at TEXT NOT NULL, updated_at TEXT NOT NULL);
CREATE TABLE IF NOT EXISTS proposals (id TEXT PRIMARY KEY, investigation_id TEXT NOT NULL REFERENCES investigations(id), status TEXT NOT NULL, patch TEXT NOT NULL, validation TEXT, created_at TEXT NOT NULL);
CREATE INDEX IF NOT EXISTS incidents_project_time ON incidents(project_id,created_at);
CREATE INDEX IF NOT EXISTS chunks_project ON chunks(project_id);
CREATE INDEX IF NOT EXISTS jobs_status ON jobs(status,created_at);
CREATE INDEX IF NOT EXISTS events_incident ON incident_events(incident_id,created_at);
`;
const base = `
CREATE TABLE IF NOT EXISTS projects (id TEXT PRIMARY KEY, name TEXT NOT NULL, description TEXT NOT NULL, created_at TEXT NOT NULL);
CREATE TABLE IF NOT EXISTS samples (id TEXT PRIMARY KEY, project_id TEXT NOT NULL REFERENCES projects(id), service TEXT NOT NULL, environment TEXT NOT NULL, kind TEXT NOT NULL, message TEXT NOT NULL, duration_ms DOUBLE PRECISION NOT NULL, status TEXT NOT NULL, timestamp TEXT NOT NULL, demo INTEGER NOT NULL, details TEXT NOT NULL DEFAULT '{}');
CREATE INDEX IF NOT EXISTS samples_project_time ON samples(project_id,timestamp);
CREATE TABLE IF NOT EXISTS documents (id TEXT PRIMARY KEY, project_id TEXT NOT NULL REFERENCES projects(id), name TEXT NOT NULL, content TEXT NOT NULL, created_at TEXT NOT NULL);
`;
export async function migrate(db: Database) {
  await db.transaction(async c => {
    await c.query('CREATE TABLE IF NOT EXISTS schema_migrations (version INTEGER PRIMARY KEY, applied_at TEXT NOT NULL)');
    const versions=await c.query('SELECT version FROM schema_migrations');
    if (versions.some(v=>v.version===1)) {
      if (!versions.some(v=>v.version===2)) await migrateTwo(c);
      if (!versions.some(v=>v.version===3)) await migrateThree(c);
      if (!versions.some(v=>v.version===5)) await migrateFive(c);
      if (!versions.some(v=>v.version===6)) await migrateSix(c,db.kind);
      if (!versions.some(v=>v.version===7)) await migrateSeven(c);
      return;
    }
    for (const sql of (base + schema).split(';').map(s=>s.trim()).filter(Boolean)) await c.query(sql);
    await c.query("INSERT INTO environments (project_id,name) SELECT id,'development' FROM projects WHERE 1=1 ON CONFLICT DO NOTHING");
    await c.query("INSERT INTO environments (project_id,name) SELECT id,'production' FROM projects WHERE 1=1 ON CONFLICT DO NOTHING");
    if (db.kind === 'postgres') {
      await c.query("ALTER TABLE chunks ADD COLUMN IF NOT EXISTS source_location TEXT NOT NULL DEFAULT ''");
      await c.query('CREATE EXTENSION IF NOT EXISTS vector');
      await c.query('ALTER TABLE chunks ADD COLUMN IF NOT EXISTS embedding_vector vector(256)');
      await c.query('CREATE INDEX IF NOT EXISTS chunks_vector_idx ON chunks USING hnsw (embedding_vector vector_cosine_ops)');
      await c.query("CREATE INDEX IF NOT EXISTS chunks_text_idx ON chunks USING gin (to_tsvector('english',content))");
    } else {
      const samples=await c.query('PRAGMA table_info(samples)');
      if (!samples.some(col=>col.name==='details')) await c.query("ALTER TABLE samples ADD COLUMN details TEXT NOT NULL DEFAULT '{}'");
      const columns=await c.query('PRAGMA table_info(chunks)');
      if (!columns.some(col=>col.name==='source_location')) await c.query("ALTER TABLE chunks ADD COLUMN source_location TEXT NOT NULL DEFAULT ''");
    }
    await c.query('INSERT INTO schema_migrations VALUES (?,?)',[1,new Date().toISOString()]);
    await migrateTwo(c);
    await migrateThree(c);
    await migrateFive(c);
    await migrateSix(c,db.kind);
    await migrateSeven(c);
  });
}

async function migrateSeven(c:Queryable) {
  await c.query("ALTER TABLE repository_files ADD COLUMN index_version TEXT NOT NULL DEFAULT ''");
  await c.query('INSERT INTO schema_migrations VALUES (?,?)',[7,new Date().toISOString()]);
}

async function migrateSix(c:Queryable,kind:Database['kind']) {
  await c.query("ALTER TABLE repository_files ADD COLUMN blob_sha TEXT NOT NULL DEFAULT ''");
  await c.query("ALTER TABLE repository_files ADD COLUMN content_hash TEXT NOT NULL DEFAULT ''");
  await c.query(`CREATE TABLE repository_chunks (
    id TEXT PRIMARY KEY, project_id TEXT NOT NULL REFERENCES projects(id),
    workspace_id TEXT NOT NULL REFERENCES workspaces(id), file_id TEXT NOT NULL REFERENCES repository_files(id),
    repository TEXT NOT NULL,path TEXT NOT NULL,language TEXT NOT NULL,commit_sha TEXT NOT NULL,
    start_line INTEGER NOT NULL,end_line INTEGER NOT NULL,content_hash TEXT NOT NULL,
    chunk_index INTEGER NOT NULL,content TEXT NOT NULL,embedding TEXT NOT NULL,
    embedding_identity TEXT NOT NULL,url TEXT NOT NULL,UNIQUE(file_id,chunk_index))`);
  if (kind==='postgres') {
    await c.query('ALTER TABLE repository_chunks ADD COLUMN embedding_vector vector(256)');
    await c.query('CREATE INDEX repository_chunks_vector_idx ON repository_chunks USING hnsw (embedding_vector vector_cosine_ops)');
    await c.query("CREATE INDEX repository_chunks_text_idx ON repository_chunks USING gin (to_tsvector('english',content))");
  }
  await c.query('CREATE INDEX repository_chunks_project_idx ON repository_chunks(project_id)');
  await c.query(`CREATE TABLE repository_index_status (project_id TEXT PRIMARY KEY REFERENCES projects(id),
    repository TEXT NOT NULL,status TEXT NOT NULL,processed INTEGER NOT NULL,total INTEGER NOT NULL,
    chunk_count INTEGER NOT NULL,error TEXT,last_success TEXT,commit_sha TEXT NOT NULL DEFAULT '')`);
  await c.query('INSERT INTO schema_migrations VALUES (?,?)',[6,new Date().toISOString()]);
}

async function migrateFive(c:Queryable) {
  await c.query('CREATE TABLE IF NOT EXISTS conversations (id TEXT PRIMARY KEY,project_id TEXT NOT NULL REFERENCES projects(id),user_id TEXT NOT NULL REFERENCES users(id),title TEXT NOT NULL,updated_at TEXT NOT NULL)');
  await c.query('CREATE TABLE IF NOT EXISTS conversation_turns (id TEXT PRIMARY KEY,conversation_id TEXT NOT NULL REFERENCES conversations(id),question TEXT NOT NULL,answer TEXT NOT NULL,created_at TEXT NOT NULL)');
  await c.query('CREATE TABLE IF NOT EXISTS retrieval_evaluations (id TEXT PRIMARY KEY,project_id TEXT NOT NULL REFERENCES projects(id),result TEXT NOT NULL,created_at TEXT NOT NULL)');
  await c.query('INSERT INTO schema_migrations VALUES (?,?)',[5,new Date().toISOString()]);
}

async function migrateThree(c:Queryable) {
  await c.query('ALTER TABLE incidents ADD COLUMN is_sample INTEGER NOT NULL DEFAULT 0');
  await c.query('ALTER TABLE investigations ADD COLUMN error TEXT');
  await c.query('INSERT INTO schema_migrations VALUES (?,?)',[3,new Date().toISOString()]);
}

async function migrateTwo(c:Queryable) {
  await c.query("ALTER TABLE chunks ADD COLUMN embedding_identity TEXT NOT NULL DEFAULT 'unknown'");
  await c.query("ALTER TABLE proposals ADD COLUMN provider TEXT NOT NULL DEFAULT 'unknown'");
  await c.query("ALTER TABLE proposals ADD COLUMN source_ref TEXT NOT NULL DEFAULT ''");
  await c.query('INSERT INTO schema_migrations VALUES (?,?)',[2,new Date().toISOString()]);
}
