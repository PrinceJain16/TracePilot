# Testing

```powershell
npm.cmd run build
npm.cmd test
npx.cmd playwright install chromium
npm.cmd run e2e -- --workers=1
$env:TRACEPILOT_URL = "http://127.0.0.1:5173/api"
npm.cmd run smoke
npm.cmd run demo:smoke
docker compose exec -T knowledge python evaluate.py --live
```

The browser suite uses the running Compose web service and creates isolated test accounts and projects. The backend tests use an in-memory SQLite database and loopback HTTP. Smoke tests create marked sample records in dedicated test projects. Live model calls incur provider usage.

For a configured verification account and project, run

```powershell
node --env-file=.env scripts/verify-compose.mjs
node --env-file=.env scripts/verify-authorization.mjs
node --env-file=.env scripts/verify-persistence.mjs
```

The persistence check briefly restarts storage and application services and compares records before and after. Run it during a local maintenance window. Verification account credentials remain under the ignored `data/` directory.
