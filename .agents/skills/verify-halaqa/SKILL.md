---
name: verify-halaqa
description: Verify the Halaqa notebook after attendance, note, roster, correction, access, offline delivery or service worker changes on desktop and mobile.
---

# Verify Halaqa

Read root `AGENTS.md` and the affected entries in [features/README.md](features/README.md). Run from the repository root in PowerShell. Use synthetic data for recorded evidence; never record real identities, records or credentials.

1. Install dependencies with `bun install --frozen-lockfile`, configure hooks with `npm run setup:security`, and install Chromium with `npm exec -- playwright install chromium` when needed.
2. Run `npm run verify` and `npm run verify:ui`. The UI harness builds verification mode and starts its own preview. If port 4173 is occupied, preserve the listener and use a free `PLAYWRIGHT_PORT`. On Windows, run `./.agents/skills/verify-halaqa/drive.ps1 -Label <unique-label> -Spec <spec>` for focused coverage with an isolated port and evidence directory.
3. For new or changed familiar actions, use `expectIconOnlyAction` from `e2e/recordActions.ts` in the affected browser test. Check English and Arabic on desktop and phone. Drive the affected user controls and assert resulting state and side effects described in the feature map. The historically named `e2e/neon.spec.ts` and `e2e/roles.spec.ts` intercept synthetic same-origin `/api/auth` and `/api` routes; they do not contact live Auth. Preserve synthetic `.artifacts/playwright-report/`, test results and relevant screenshots. Do not claim native installation from simulated prompt tests.
4. For a real local session, run `.\scripts\start-dev.ps1`. When port 5173 is in use, rerun with `-Port` and a free port from 1024 through 65535, and leave the process already listening there alone. Compose binds the chosen port on 127.0.0.1 only, starts Postgres, applies the ordered migrations, and runs the Rust server with Vite hot reload. The database is not published on the host. `TEST_RAILWAY_DATABASE_URL` enables `tests/railway-integration.test.ts` against a migrated disposable database only. Live provider checks use synthetic accounts and records, disable tracing and clean up fixtures; see [Railway setup](../../../docs/railway-setup.md).
5. Confirm the report and artifact checks passed. Playwright tears down its preview and contexts; after interruption stop only processes started by this run and preserve evidence. Report failures and any unverified live or physical-device behavior.

For offline changes, run `npm run verify:offline` and inspect `.artifacts/offline-playwright-report/`. When a scenario changes, update its evidence in [the offline inventory](../../../docs/offline-coverage.json) and run `npm run verify:offline:coverage`. Classify an offline case by the assertions it actually makes. A selected database-backed case requires a migrated disposable PostgreSQL instance.

For service worker updates, run `e2e/pwa.spec.ts` and `e2e/deployment-sync.spec.ts` on both projects. Chromium needs a network interface for the connected phase, even when the fixture listens only on loopback. Simulate disconnection with `context.setOffline(true)`. After a failed precache, reload the old shell offline, reconnect to the repaired deployment, and verify that the same URL and saved state survive with one localized update toast.

`npm run verify:release` also checks the offline inventory and runs the browser, security, history and dependency gates. Record which provider and physical-device checks were exercised separately.
