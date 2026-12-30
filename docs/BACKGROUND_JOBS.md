# Background processing

The API records jobs in the application database before sending them to BullMQ. A recovery poller enqueues pending jobs if Redis enqueueing failed. Without Redis, the poller runs jobs directly.

Indexing, repository synchronization, investigations, proposals and Docker validation use this path. Jobs are claimed with a conditional update, record attempts and heartbeat while running. Failed jobs retry up to three times with backoff. A stale running job becomes eligible for recovery after five minutes.

Job status is available through the project jobs endpoint. Document status, repository sync and investigation progress are surfaced in the interface.
