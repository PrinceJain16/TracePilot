# Database design

The schema is defined in `apps/api/src/migrations.ts`. Migrations run transactionally at startup and use idempotent DDL. SQLite starts from the existing local schema and retains prior records.

Users belong to workspaces through role-bearing memberships. Projects belong to one workspace. An explicit project policy can restrict access to assigned members and workspace administrators. Queries check workspace and project access before returning records.

Incidents are unique by project, fingerprint and 15-minute bucket. Events, assignments, investigations, tool steps, messages and proposals reference their parent records. Documents own indexed chunks. Jobs retain status, attempt counts and errors.

PostgreSQL adds a 256-dimensional vector column, HNSW index and full-text index to chunks. ClickHouse uses a MergeTree table ordered by project, timestamp and ID. The API limits explorer and investigation queries.

The SQLite database defaults to `data/tracepilot.sqlite`. Use `TRACEPILOT_DB` for another path or `DATABASE_URL` for PostgreSQL.
