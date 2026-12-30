# TracePilot

TracePilot is a workspace-scoped observability and incident investigation platform. It connects OpenTelemetry signals, deployment records, source context and documentation to help developers investigate failures with cited evidence.

## Architecture

```mermaid
flowchart LR
  App[Instrumented application] --> Collector[OpenTelemetry Collector]
  Collector --> API[Express API]
  UI[React workspace] --> API
  API --> PG[(PostgreSQL + pgvector)]
  API --> CH[(ClickHouse)]
  API --> Redis[Redis / BullMQ]
  Redis --> Worker[API worker]
  Worker --> PG
  Worker --> Knowledge[FastAPI knowledge service]
  API --> Knowledge
  Knowledge --> Models[Gemini or OpenAI]
  Worker --> GitHub[GitHub read-only API]
```

## Capabilities

- **Observe** actual stored request spans, latency percentiles, error rates, service health, deployments and ingestion status. Filter by time, service and environment.
- **Explore** paginated logs, metrics and traces, inspect span attributes and correlated logs, and view dependencies derived from observed parent spans.
- **Investigate** grouped incidents with read-only evidence tools, validated citations, follow-up questions and reviewable patch proposals.
- **Retrieve** project documents with hybrid lexical/vector search, conversational history, expandable sources and user-labelled retrieval evaluation.
- **Configure** projects with guided onboarding, scoped ingestion keys, read-only GitHub indexing, a searchable source tree and commit history.
- **Protect** workspaces with rotating sessions, role checks, project restrictions, hashed ingestion keys and encrypted repository tokens. Patch execution is disabled in Compose.

## Stack

React, TypeScript, Vite, Express, PostgreSQL, pgvector, Redis, BullMQ, ClickHouse, Python, FastAPI and OpenTelemetry. Model providers are configurable independently for generation and embeddings.

## Start with Docker

Install Docker Desktop and Node.js 24.5 or newer. From PowerShell in the repository root

```powershell
if (!(Test-Path .env)) { npm.cmd run init:env }
docker compose config --quiet
docker compose up --build -d
docker compose ps
```

Open [TracePilot](http://127.0.0.1:5173), register, and create a project. Use **Project setup** to connect sources. Named volumes retain records across restarts. `docker compose down` stops the stack without deleting volumes.

## Connect an application

1. In **Integrations**, create an ingestion key and copy it once to a secret store.
2. Configure the application SDK to send OTLP to your Collector. For the bundled Collector, set `TRACEPILOT_PROJECT_ID` and `TRACEPILOT_API_KEY` in the untracked `.env` and run `docker compose --profile telemetry up -d collector`. Its local HTTP and gRPC receivers listen on ports 4318 and 4317.
3. Alternatively send OTLP JSON to `/api/otlp/v1/traces`, `/api/otlp/v1/logs` or `/api/otlp/v1/metrics` with `X-TracePilot-Project` and `Authorization: Bearer <ingestion-key>` headers.
4. Verify incoming records in **Telemetry**. GitHub connection supplies source context and does not instrument a running service.
5. Upload text, Markdown or a text-based PDF in **Knowledge base → Documents**. Wait for indexing, then ask questions or run a labelled retrieval evaluation.

For repository context, enter an authorized GitHub HTTPS repository URL and a fine-grained read-only contents token in **Integrations**. Synchronization runs in the background. Review generated patches in an incident investigation. Acceptance records a decision and never writes to GitHub.

## Model configuration

Set `LLM_PROVIDER` and `EMBEDDING_PROVIDER` independently to `gemini`, `openai` or `local` in `.env`. Supply `GEMINI_API_KEY` or `OPENAI_API_KEY` for the selected providers. Restart with `docker compose up -d --build`. Reindex documents after changing embedding models. External providers receive selected pattern-redacted context. Local generation is explicitly labelled deterministic or extractive. Provider failures are surfaced to the user.

## Development and verification

```powershell
npm.cmd ci
python -m venv .venv
.\.venv\Scripts\python.exe -m pip install -r services/knowledge/requirements.txt
$env:PATH = "$(Resolve-Path .\.venv\Scripts);$env:PATH"
npm.cmd run build
npm.cmd test
npx.cmd playwright install chromium
npm.cmd run e2e -- --workers=1
```

Browser tests use the running Compose UI. For a standalone development stack use `npm.cmd run dev`, which selects SQLite when service URLs are absent. The sample service is a separate development utility. Set a test project ID and its ingestion key in the terminal, then run `npm.cmd run demo`. Run `npm.cmd run demo:traffic -- 1 database` in another terminal. Its records are marked as sample traffic and excluded by default.

## Screenshots

Screenshots use the dedicated telemetry verification project with synthetic OTLP test traffic.

![Service overview](docs/screenshots/overview.png)

![Trace inspection](docs/screenshots/trace.png)

![Knowledge workspace](docs/screenshots/knowledge.png)

## Documentation

- [Architecture](docs/ARCHITECTURE.md)
- [API](docs/API.md)
- [AI pipeline](docs/AI_PIPELINE.md)
- [Deployment and Windows setup](docs/DEPLOYMENT.md)
- [Security](docs/SECURITY.md)
- [Final audit](docs/FINAL_AUDIT.md)
- [Implementation status](IMPLEMENTATION_STATUS.md)

## Deployment

For a public deployment, place the web/API behind TLS and an authenticated ingress, use managed private PostgreSQL with pgvector, Redis and ClickHouse, and store secrets in a secret manager. Restrict Collector access and configure backups, monitoring, retention and provider data policies. The supplied Compose file is a local development configuration.

## Repository-aware knowledge

Connecting an authorized GitHub repository automatically indexes supported source and documentation files. The background job stores code-aware chunks in PostgreSQL/pgvector with repository, revision, line ranges and content hashes. Existing connections are backfilled on startup. Refreshes reuse unchanged chunks and remove deleted files. The Integrations page shows progress, errors and the last successful index time.

In Knowledge base, select **Repository**, **Documents** or **All sources**. Expand citations to inspect the exact passage and open the pinned GitHub revision. Retrieval evaluation accepts relevance labels for either source type. Provider quotas can delay indexing; the repository job resumes with a bounded retry delay.

The index excludes common secret files, dependencies, generated files and likely credential literals. Secret detection is heuristic. Review repository content and provider data policies before connecting sensitive code.

The [CodeForge evaluation summary](docs/codeforge-evaluation-summary.json) records a small live, manually labelled retrieval comparison. See the [audit](docs/FINAL_AUDIT.md) for test results and limitations.

### Project setup

![Project setup](docs/screenshots/setup.png)
