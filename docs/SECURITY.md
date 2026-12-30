# Security and deployment boundaries

The API uses bcrypt password hashes, short-lived signed access tokens and rotating, hashed refresh tokens in HTTP-only, same-site cookies. Production mode marks refresh cookies secure and requires a configured signing secret. Serve production traffic over HTTPS.

Workspace and project access checks run on the API. Ingestion keys are stored as hashes and scoped to one project. GitHub tokens are encrypted at rest using a key derived from the configured signing secret. Keep this secret stable and protect backups. A future deployment should separate encryption and signing keys and add a rotation procedure.

Repository access is read-only. Generated patches must apply to indexed files and are never pushed to a repository. Optional Docker validation uses a fixed test command, a temporary snapshot, a read-only mount, no network, resource limits and a non-root container user. It is disabled by default.

The local Compose configuration is for development. Before a shared deployment, configure HTTPS, managed secrets, backups, retention, monitoring and operational controls. Review external model data handling, dependency security, container isolation and rate limits. Redaction covers common secret patterns and cannot guarantee removal of every secret from arbitrary text.

Access tokens remain valid until their short expiration after logout. Account recovery, MFA, distributed rate limiting and a full independent security review are not implemented.
