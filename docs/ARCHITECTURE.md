# Architecture

The React application uses the Express API through the web proxy. PostgreSQL stores workspaces, projects, jobs, document chunks, repository snapshots and repository chunks. Both chunk types use pgvector and full-text indexes. ClickHouse stores telemetry. Redis backs BullMQ workers. The standalone development fallback uses SQLite.

The read-only GitHub worker resolves a commit and tree, filters paths and likely secrets, and sends supported files to the knowledge service for line-aware chunking. It embeds changed chunks with the configured provider and reuses matching hashes within the project. Per-file transactions preserve pinned revision metadata. Deleted files and their chunks are removed after a successful scan. Existing connections are backfilled by a migration-aware startup job. Quota failures use delayed bounded retries.

The knowledge service ranks project-scoped document and repository candidates with lexical coverage, cosine similarity and reciprocal rank fusion. Answers cite validated retrieved passages, with repository links pinned to commit and line range. The service can explicitly abstain when evidence is insufficient. Conversation history and evaluations are stored per project.

The OpenTelemetry Collector exports authenticated OTLP to the API. Overview, explorer and incident views share a traffic-source filter. Dependency edges require observed parent-child spans from the same traffic source.

Patch proposals are validated against indexed snapshots and reviewed without writing to GitHub. Compose disables execution and does not mount the Docker socket.
