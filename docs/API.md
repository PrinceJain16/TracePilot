# API

The web proxy exposes the API at `http://127.0.0.1:5173/api`. The standalone development API uses port 3001. JSON requests require a bearer access token except for health, authentication and scoped ingestion-key endpoints.

| Method | Path under /api | Purpose |
| --- | --- | --- |
| GET | /health, /me | Health and current user |
| POST | /auth/register, /auth/login, /auth/refresh, /auth/logout | Session lifecycle |
| GET, POST | /workspaces, /projects | List or create |
| GET, POST | /workspaces/:id/members | Manage workspace membership |
| GET | /workspaces/:id/audit | Audit events |
| GET, PATCH | /projects/:id | Project configuration |
| GET, POST | /projects/:id/keys, /environments, /members | Project settings |
| DELETE | /projects/:id/keys/:key, /members/:user | Revoke key or assignment |
| PATCH | /projects/:id/access | Set project restrictions |
| GET | /projects/:id/analytics | Observed aggregates for range, service and environment |
| GET | /projects/:id/telemetry | Paginated records with range, kind, service, environment, severity, search, page and includeSample |
| GET | /projects/:id/traces/:trace | Correlated records |
| POST | /projects/:id/samples | Ingest a single record |
| GET | /projects/:id/incidents | Incident list; includeSample=true includes marked samples |
| GET, PATCH | /projects/:id/incidents/:incident | Inspect or update |
| POST | /projects/:id/incidents/:incident/notes, /assign, /investigate | Incident actions |
| GET | /projects/:id/investigations/:investigation | Report and evidence steps |
| POST | /projects/:id/investigations/:investigation/ask, /proposals | Follow-up or proposal |
| PATCH | /projects/:id/proposals/:proposal | Record review decision |
| GET, POST | /projects/:id/documents | List or upload |
| POST | /projects/:id/documents/:document/reindex | Reindex |
| DELETE | /projects/:id/documents/:document | Delete document |
| GET, POST | /projects/:id/conversations | List or create personal conversations |
| GET | /projects/:id/conversations/:conversation | Read turns |
| POST | /projects/:id/conversations/:conversation/ask | Ask with conversation history |
| GET, POST | /projects/:id/evaluations | Read or run labelled retrieval evaluation |
| POST | /projects/:id/knowledge-config | Provider names and dimensions |
| GET, POST | /projects/:id/repository | Inspect or connect repository |
| GET | /projects/:id/repository/files | Search paginated files using search and page |
| POST | /projects/:id/repository/refresh | Schedule synchronization |
| GET | /projects/:id/jobs/:job | Job status |
| POST | /otlp/v1/traces, /otlp/v1/logs, /otlp/v1/metrics | Authenticated OTLP JSON |

OTLP requires a project ingestion bearer key and `X-TracePilot-Project`. Single-record ingestion accepts `service`, `environment`, `kind`, `message`, `duration_ms`, `status`, optional `timestamp` and `details`. Set `source` to `sample` only for development traffic. Normal records default to `application`.

Document uploads accept `name` and `content` or base64 `pdf`. Evaluation accepts `question` and an array of relevant project document IDs in `relevant`.

## Traffic and knowledge sources

Overview, telemetry and incidents accept `source=application|sample|all`. The default is application. The older `includeSample` parameter remains supported for compatibility.

Conversation asks accept a `source` selector of `all`, `documents` or `repository`. `GET /projects/:id/knowledge-sources` lists labelable sources. Evaluation `relevant` values use the source IDs returned by that endpoint, prefixed with `doc:` or `repo:`. Repository citations include the file path, commit and line range.

