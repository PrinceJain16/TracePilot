# Deployment and Windows setup

## Local development

Install Node.js 24.5 or newer and Python 3.12 or newer. From the repository root in PowerShell

```powershell
npm.cmd ci
python -m venv .venv
.\.venv\Scripts\python.exe -m pip install -r services/knowledge/requirements.txt
if (!(Test-Path .env)) { npm.cmd run init:env }
$env:PYTHON = (Resolve-Path .\.venv\Scripts\python.exe).Path
$env:PATH = "$(Resolve-Path .\.venv\Scripts);$env:PATH"
npm.cmd run dev
```

Open [http://127.0.0.1:5173](http://127.0.0.1:5173). The local API and knowledge service listen on ports 3001 and 8001. Use Ctrl+C to stop the development stack. The SQLite database is stored under `data/`. The virtual environment executable can be used without changing PowerShell execution policy.

## Full Compose stack

Install Docker Desktop for Windows with the WSL 2 Linux backend. Start Docker Desktop from the Start menu and wait for the engine to report that it is running. If WSL is unavailable, open an administrator PowerShell, run `wsl --install`, restart Windows when prompted, and finish the Linux distribution setup. Check `wsl --status` and `docker info` before continuing.

Stop the local development stack first so port 5173 is free. From the repository root

```powershell
if (!(Test-Path .env)) { npm.cmd run init:env }
docker version
docker compose config --quiet
docker compose up --build -d
docker compose ps
docker compose logs --tail 100 api knowledge web
```

Open [http://127.0.0.1:5173](http://127.0.0.1:5173). PostgreSQL with pgvector, Redis, ClickHouse, the API, knowledge service and web proxy run on the private Compose network. Stop with `docker compose down`. Named volumes retain data. Removing volumes permanently deletes local data.

To enable the Collector, create a project and ingestion key in Integrations. Set `TRACEPILOT_PROJECT_ID` and `TRACEPILOT_API_KEY` in the untracked `.env`, then run

```powershell
docker compose --profile telemetry up -d collector
docker compose --profile telemetry logs --tail 100 collector
```

The Collector exposes OTLP gRPC on 4317 and HTTP on 4318 on localhost. It exports to the project-scoped API endpoint. The direct sample-service exporter is a separate local workflow.

## Model configuration

Set `LLM_PROVIDER` and `EMBEDDING_PROVIDER` independently to `local`, `openai` or `gemini`. Set `OPENAI_API_KEY` or `GEMINI_API_KEY` for each selected external provider in the server environment or untracked `.env`. Model names can be configured with `OPENAI_MODEL`, `GEMINI_MODEL`, `OPENAI_EMBEDDING_MODEL` and `GEMINI_EMBEDDING_MODEL`. External calls send selected, pattern-redacted evidence to the configured provider. Review your organization's data handling requirements first.

Restart local services after changes or run `docker compose up -d --build` for Compose. Reindex every document after an embedding configuration change. Searches reject mismatched stored embeddings until reindexing finishes. No external provider failure silently falls back to local rules.

The verified Windows environment used `gemini-3.1-flash-lite` for generation and `gemini-embedding-001` for embeddings. Model availability varies by account and region.

## GitHub connection

1. Create a fine-grained GitHub token for the repository you are authorized to access. Grant read-only repository contents access.
2. Sign in to TracePilot and select the intended workspace and project.
3. Open **Integrations** and enter the HTTPS repository URL and token in **GitHub repository**.
4. Choose **Connect and index**. Wait for the sync status to complete, then inspect the source files and commits.
5. Run an investigation and review the linked source evidence and proposed changes.

Tokens are encrypted using the configured signing secret. Keep that secret stable and rotate credentials according to your policy. The live GitHub connection was not verified because no authorized repository URL was provided.

## Verification commands

With the Compose stack running, use PowerShell from the repository root

```powershell
npm.cmd run build
npm.cmd test
npx.cmd playwright install chromium
npm.cmd run e2e -- --workers=1
$env:TRACEPILOT_URL = "http://127.0.0.1:5173/api"
npm.cmd run demo:smoke
npm.cmd run smoke
docker compose exec -T knowledge python evaluate.py --live
```

The browser and live evaluation commands use the configured external provider and may incur charges. The live evaluation uses the bundled synthetic dataset. The normal backend tests use an isolated SQLite database.

The additional scripts `scripts/verify-compose.mjs` and `scripts/verify-authorization.mjs` use the dedicated verification account under the ignored `data/` directory and the scoped project configured in `.env`. On this workstation they can be run with

```powershell
node --env-file=.env scripts/verify-compose.mjs
node --env-file=.env scripts/verify-authorization.mjs
```

The first script creates synthetic telemetry and documents and calls the configured model. The second creates a temporary viewer membership and revokes it.

## Patch execution

Compose explicitly disables Docker patch execution and does not mount the host Docker socket. Proposals can be reviewed without execution. Review sandbox isolation independently before enabling any execution mode. The existing fixed Node test command does not install dependencies.

## Shared deployment

The supplied Compose configuration is for local evaluation. For a shared environment, use a managed private PostgreSQL service with pgvector, private Redis and ClickHouse, HTTPS termination, separate managed secrets, restricted network policies, backups and tested restore procedures. Run schema migrations with a controlled deployment identity and monitor API, worker and Collector health. Add retention and capacity controls for telemetry and documents. Configure secure cookies with production mode behind HTTPS. Review authentication, provider data handling and sandbox isolation independently before exposing the service.

## Repository indexing and traffic sources

After connecting GitHub in Integrations, wait for Knowledge indexing to complete. Existing connections are automatically backfilled. Use Refresh repository to check for changes. A failed refresh can leave a partially updated index; inspect the status and refresh to resume. A repository index is limited to 2,000 supported files, each at most 100 KB. GitHub truncated trees are rejected.

Use the shared Traffic source selector on Overview, Telemetry and Incidents to switch between application, sample and all traffic. Application traffic is the default. Sample records remain labelled in the record and incident lists.

For Node.js, Python and generic OTLP setup, open Project setup and select the runtime and application location. Configure collector credentials only in the server environment. Remote collectors require private authenticated TLS access. The bundled receiver is bound to localhost and should not be publicly exposed.
