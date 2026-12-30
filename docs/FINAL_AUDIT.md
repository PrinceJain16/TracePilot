# Final engineering audit

## Scope

The existing Compose stack, database volumes and user records were preserved. Repository access remains read-only. Patch execution remains disabled.

## Verified changes

- GitHub synchronization automatically indexes supported repository files using code-aware chunks and configured embeddings. Project-scoped retrieval combines repository and uploaded document evidence.
- Refreshes reuse unchanged chunks, index changed files and remove deleted files. Existing connections are backfilled. Index status is visible in Integrations.
- Knowledge responses validate citation references against retrieved evidence. Repository citations include revision and line links. Provider failures and insufficient evidence are surfaced.
- Shared traffic filters, trace inspection and runtime-specific setup instructions are available in the UI.
- Retrieval evaluation accepts manually labelled repository and document sources.

## Verification results

| Check | Result |
| --- | --- |
| TypeScript and production frontend build | Passed |
| Backend tests | 4 passed |
| Python tests | 17 passed |
| Chromium desktop/mobile tests | 3 passed |
| Compose build and startup | Passed |
| Live Gemini generation and embeddings | Passed |
| Authorized CodeForge repository | 36 files and 119 chunks per indexed project; four questions returned expected source citations |
| Incremental refresh | 119 of 119 chunk IDs reused on unchanged refresh |
| OTLP and authorization smoke | Correlated logs, spans and metrics ingested; workspace isolation and viewer restrictions passed |
| Persistence | PostgreSQL, Redis, ClickHouse, API and knowledge restarted; 40 records and 10 documents matched. Repository chunk IDs also matched across restart. |

Live provider quota and availability errors occurred during testing. Bounded retries allow indexing to resume after quota limits. Invalid model responses remain errors or explicit abstentions.

## Retrieval evaluation

Four manually labelled CodeForge questions were evaluated against actual indexed content with live embeddings. Results are recorded in [the measured summary](codeforge-evaluation-summary.json).

| Mode | Precision@3 | Recall@3 | MRR |
| --- | --- | --- | --- |
| Keyword | 0.583 | 0.538 | 0.583 |
| Semantic | 0.333 | 0.246 | 0.583 |
| Hybrid | 0.667 | 0.574 | 0.708 |

Retrieval took 492–866 ms per question including embedding and database work. Reported ranking timings exclude shared retrieval work. This small labelled set does not establish general retrieval quality.

## Limitations

A failed refresh can leave a partially updated index. Retry refresh to resume. Repository indexing excludes common sensitive paths and detects likely secrets heuristically. Review sensitive content before connecting a repository to an external embedding provider. Supported files are limited to 100 KB and 2,000 files per repository. Historical unmarked sample traffic cannot be reliably classified. Dependency edges require observed parent-child spans.

OpenAI was not verified in this pass. Provider quotas and availability remain external dependencies. Compose is intended for local use. Configure TLS, private services, backups, monitoring, retention and secret management before public deployment.

## Reproduce

See [deployment](DEPLOYMENT.md) and [testing](TESTING.md). Live verification calls use provider quota. Keep credentials and local verification data outside version control.
