# Railway setup and migration

Before deploying Fast mode, apply [migration 046](../neon/046-assistant-fast-mode.sql) to the selected project's PostgreSQL database with `psql -X -1 -v ON_ERROR_STOP=1`. Existing settings default to off. Deploy the web and Telegram services with Wait for CI. Keep the column on rollback.

Before deploying [WhatsApp](whatsapp-operations.md), apply migrations 042 through 045 in order after 041 on Wartaqi's private PostgreSQL connection in a single transaction with `psql -X -1 -v ON_ERROR_STOP=1`. Verify that the singleton bridge starts off and there are no grants or queued messages on a new install. Existing roster numbers do not establish consent. Keep the additive schema on image rollback. Version 19 selective transfers include additional phones. Use a protected full PostgreSQL backup to recover permission, suppression, activity and organization records.

## Serverless operation

Keep Postgres running and retain both service volumes. Deploy verified `main` with Wait for CI on both application services. Check each service's deployed commit before enabling its new mode.

- Set `WARTAQI_SERVERLESS=true` on `wartaqi`. See [message delivery](messaging.md) for idle behavior. Active clients and monitoring traffic can keep the service awake.
- Switch `wartaq-telegram` to the [authenticated webhook](telegram.md) before enabling sleep. Keep a single replica, the existing public origin, OAuth callback and encrypted volume. Preserve pending updates throughout the switch.
- Enable Railway Serverless (`deploy.sleepApplication`) for each application and redeploy. Verify both running deployment manifests, the two health endpoints and webhook registration. Check that unauthenticated webhook requests fail. Leave both services unprobed during an idle window, check for sleep through Railway, then request health again to test wake-up. A successful health check alone does not demonstrate sleeping or Telegram delivery.

To revert, disable sleep and redeploy both applications before reverting the Telegram transport or removing the web flag. Keep the existing database and volumes.

Railway replaces Neon hosting, managed Auth and Postgres. The web container serves React, Better Auth at `/api/auth`, the notebook API and Socket.IO on one HTTPS origin. The six application tables retain all role/assignment restrictions and store courses and student enrollments. See [courses](courses.md) for enrollment fields and attendance scope. Better Auth uses separate tables in the retained `neon_auth` schema; the name preserves queries without contacting Neon. Source filenames containing `neon` remain for compatibility.

## Deployment

For [automatic attendance updates](assistant.md#automatic-updates), verify the existing Sheets destination and exceptions before enabling `WARTAQ_SHEETS_AUTO_SYNC=true` on the web service alone. The first pass includes historical dates. Expect a startup pass and a pass every five minutes during use. In serverless mode, completed API requests queue a follow-up pass. An unsuccessful pass gets one retry after 15 seconds (75 seconds for lock contention), then waits for activity. Idle instances can sleep.

Check web logs for `Automatic attendance Sheets reconciliation complete` and the verified change count. A zero count can also mean there were no unique matches. For missing checks, compare the worksheet names and dates against the course using the manual comparison. To stop automatic updates, unset the flag and redeploy. Existing checks remain in the workbook. Use the workbook version history to review any changes before correcting them.

Apply [migration 041](../neon/041-assistant-fixes.sql) after 040 in one private PostgreSQL transaction before deploying the website fix queue. It creates an empty administrator allowlist and an expiring queue. No account is enabled by migration. Follow [desktop pairing and revocation](t3-fixes.md) to enable an individual owner. A rollback can leave both tables in place with the desktop task disabled.

Before deploying the cache-aware assistant, run [migration 040](../neon/040-assistant-cache.sql) after 039 on private Railway Postgres with `psql -X -1 -v ON_ERROR_STOP=1`. Verify that both new counters default to zero and that existing input and output totals are unchanged. Deploy the web service before the Telegram worker. The counters track only requests with provider cache data. Keep both columns during an application rollback so previously collected usage survives.

The web process retires unused pool connections without checking out a connection for maintenance. Verify idle behavior with traffic stopped, then verify the next health request succeeds. Exercise a long-running transaction separately. Use the paired notebook workload in [the benchmark guide](../scripts/performance/README.md) to compare response equality, memory and CPU with the same fixtures and CPU limits.

Apply [migration 039](../neon/039-retire-student-active.sql) after 038 in one transaction on private Railway Postgres with `psql -X -1 -v ON_ERROR_STOP=1`. It updates messaging and phone matching without changing existing enrollments or provisioning accounts. Check that withdrawn memberships still block new marks and that shared numbers cannot establish a roster login. A rollback must restore the prior function definitions for messaging and roster account reconciliation alongside the old application. Preserve student records and enrollment history.

Before deploying [student identity checks](student-identity.md), apply [migration 038](../neon/038-student-father-name.sql) after 037 on private Railway Postgres using `psql -X -1 -v ON_ERROR_STOP=1`. Verify the nullable column, lookup index and conflict function. Existing roster IDs, assignments and attendance stay unchanged. Keep these additions if the app rolls back.

Before deploying [assistant model settings](assistant.md#choose-the-model-and-review-usage), apply [migration 037](../neon/037-assistant-model.sql) after 036 on private Railway Postgres in one transaction using `psql -X -1 -v ON_ERROR_STOP=1`. The singleton starts with no override. The two services keep their existing OpenAI credentials. The shared Telegram worker reads the override and reports anonymous counters through the web service using its existing worker secret. If that read fails the worker uses its environment setting. Verify both deployments, denial of anonymous settings requests and a worker read. An older build ignores the two new tables. Keep them on rollback.

For [assistant quality](assistant-quality.md), apply [migration 036](../neon/036-assistant-quality.sql) after 035 on private Railway Postgres in one transaction with `psql -X -1 -v ON_ERROR_STOP=1`. The new table is separate from account history. The review view omits identifiers and chat contents. The running web process cleans up expired rows every 15 minutes. A previous build can ignore the new table on rollback. Pause the T3 review during an extended rollback and ensure expired rows are purged if the web cleanup is offline. Keep infrastructure backups private. Check anonymous feedback and summary denial, then use `node scripts/assistant-quality.mjs --check-live` to validate the review sources without advancing the checkpoint.

Before deploying the web build with site assistant history, apply `neon/035-assistant-chats.sql` once on private Railway Postgres with `psql -X -1 -v ON_ERROR_STOP=1`. The migration creates the account-owned chat table and indexes and is safe to repeat. The previous application ignores the table. Preserve it on rollback. Check an anonymous history request returns 401, then use an isolated synthetic account to verify a saved chat can be reopened and deleted. Full PostgreSQL backups include private chats. The selective notebook transfer omits them. Keep database backups private.

After deploying the web build for pending teacher chats and checking `/health`, apply `neon/034-pending-teacher-direct-messaging.sql` on private Railway Postgres with `psql`, `ON_ERROR_STOP` and a single transaction. The new build can run against migration 033 until this step. Verify a synthetic administrator can message a teacher who still has setup pending, and that the teacher can sign in with a one-time link and reply without setting a password. Remove the synthetic messages and accounts after the check. Before rolling back to an older web build, reapply migration 033 to restore its matching picker eligibility and retain the saved messages.

After migration 032, apply `neon/033-teacher-direct-messaging.sql` before deploying the teacher chat picker. Run it on private Railway Postgres with `psql`, `ON_ERROR_STOP` and a single transaction. It updates peer eligibility and leaves saved messages in place. Keep the migration and chat history on web image rollback. Verify `/health`, then use synthetic staff accounts to start a chat with a teacher, reply and reopen it from both inboxes. Remove the synthetic messages and accounts after the check.

Apply `neon/032-direct-messaging.sql` on the private Railway Postgres connection before deploying direct messaging. Use `psql` with `ON_ERROR_STOP` and a single transaction. Keep the table and history if rolling back the web image. Check `/health`, then use two synthetic accounts to verify delivery and participant access. Remove the synthetic messages and accounts after the check.

Before deploying [course messaging](messaging.md), apply `neon/027-course-messaging.sql` and `neon/028-message-push.sql` in order in one transaction on the private Railway Postgres connection using `psql` with `ON_ERROR_STOP`. The web runtime uses its existing PostgreSQL listener. Keep both migrations and their data if rolling the web image back.

Before enabling polls and attachments, apply `neon/030-message-polls.sql` and `neon/031-message-media.sql` together using the same private connection. Keep their schema and data during a web rollback. A web image from before these migrations cannot render poll choices or attachments, so restore a compatible image before resuming their use. Full PostgreSQL backups include poll votes and all attachment bytes.

To enable Web Push, set `WEB_PUSH_VAPID_PRIVATE_KEY` to a persistent, base64url-encoded P-256 private key and `WEB_PUSH_VAPID_SUBJECT` to an HTTPS contact URL or a `mailto:` address on the Railway web service. Keep the key in server configuration and in private recovery storage. Changing the key requires browsers to subscribe again. Deploy from `main` with Wait for CI enabled. Test announcements and group messages with synthetic accounts, including a notification sent while the recipient is out of the conversation. Record provider and device coverage separately.

Before deploying workspace sync, apply `neon/019-workspace-invalidation.sql` and `neon/020-grade-sync-receipts.sql` to the application database using the private Railway connection and a single transaction with psql's ON_ERROR_STOP. The web service needs one additional PostgreSQL connection per instance for LISTEN. Full database backups and selective backup version 14 preserve grade receipts, so a retry after restore retains its identity. Older selective backups can restore into a migrated empty target. Comparison rejects a target with receipts if the backup predates version 14. Check the six enabled domain triggers and verify an authenticated client can reconnect through the public Socket.IO path.

Before deploying stale-write rejection, apply `neon/021-edit-versions.sql` using the same private connection and transaction. It adds nullable edit versions without rewriting existing values. Verify that all three version triggers are enabled and `/health` passes after deployment. Selective backup version 15 preserves edit times and operation IDs. Older backups can restore into a migrated empty target, and comparison rejects a target with edit versions that the backup cannot represent. Preserve these versions on rollback and restore. See [stale edits](stale-writes.md).

Before deploying optional password changes, apply `neon/026-temporary-password.sql` in one transaction over the private PostgreSQL connection. It adds the generated reset status with a default of false. Pending invitations keep their existing status. Selective backup version 16 retains generated reset status and comparisons reject older backup formats when the target contains this status.

Before deploying roster accounts, apply `neon/029-roster-accounts.sql` in one transaction over the private PostgreSQL connection. It adds the teacher roster phone fields and provisions existing eligible roster records. Existing credential hashes and record IDs are preserved. Selective backup version 17 also preserves pending teacher roster records. Restore into an empty migrated database and preserve account and roster IDs on rollback. Recipient sign-in links are temporary and can be reissued after a restore.

Use the `wartaqi` project in the workspace previously named AppSuite, the `production` environment, and the service linked to `NasoohOlabi/wartaqi`. The [production origin](https://wartaqi.masjid-albouti.net/) also serves Auth and MCP OAuth.

Set `BETTER_AUTH_URL` on the web service and `WARTAQI_ORIGIN` on the Telegram worker to `https://wartaqi.masjid-albouti.net`. The Railway edge rule matches `wartaqi.up.railway.app` and returns a permanent HTTP 308 redirect to the custom domain, preserving the path and query string. Browser sessions are scoped to their original host. Sign in again on the custom domain and reconnect [MCP clients](mcp.md) at the new endpoint.

For direct CLI management, reuse the verified login or a token from private credential storage. Run `railway list --json` and confirm that `wartaqi` has project ID `c6fef2bc-da82-436b-b359-7a6bff9ff753`. The workspace display name can change. The personal workspace project (`6755aed9-cc26-43d1-b9bf-fe544d3eb8c8`) is retired. Pass the active project ID and `production` environment explicitly to Railway commands. `railway logout` clears the shared CLI login across local checkouts. Temporary secure handoffs expire and do not establish a shared login.

Use `railway status --project c6fef2bc-da82-436b-b359-7a6bff9ff753 --environment production --json` to check the web service's repository and custom domain. For each of `wartaqi`, `wartaq-telegram` and `wartaq-whatsapp`, confirm that the `main` trigger has Wait for CI enabled. After CI and deployment, verify the deployed commit hash against the merged `main` SHA. A sleeping service can still be on the correct commit. Keep raw CLI responses private.

For read-only release verification, GitHub also records Railway deployments for each commit. Query `gh api "repos/NasoohOlabi/wartaqi/deployments?sha=$sha"` with the merged commit SHA. Find the `wartaqi / production` deployment from `railway-app[bot]`, then check its latest status with `gh api "repos/NasoohOlabi/wartaqi/deployments/$deploymentId/statuses"`. Verify success for the AppSuite project and check `/health` and the affected feature at the production origin.

Standard releases use the existing GitHub connection and deployment records. This path works across checkouts with GitHub access. If post-merge CI fails, rerun the failed check for that SHA and check Railway's deployment status separately. Railway can leave a skipped deployment inactive after CI passes on retry. When the failure has a repository fix, merge it through a new PR so the resulting `main` commit triggers a new guarded deployment. With existing AppSuite access, Railway can also deploy the already verified commit directly.

During the v0.1.0 development release, all changes deploy from `main`. Nightly builds and deployments remain disabled until the owner explicitly requests them. The production project contains the web application, Postgres and the independently deployed [Telegram worker](telegram.md).

`Dockerfile` builds the React assets, and the Rust web executable. The final image contains the executable and web assets. Its allowlisted context excludes private inputs and Git history. Configure Docker builds, health path `/health`, and port 3000 on the Railway service. Health verifies database tables. Set server-only `DATABASE_URL` to the private Railway Postgres connection, `BETTER_AUTH_SECRET` to a random value of at least 32 characters, `BETTER_AUTH_URL` to the public HTTPS origin, and `PORT=3000`. No browser endpoint variables are needed. Deploy verified `main` only. Legacy Pages publishing is retired.

### Web runtime and rollback

The web service and Telegram worker each compile the [shared Rust assistant](assistant.md). Set the provider and secrets on each server separately. Site history requires migration 035. Web approvals expire on restart and Telegram retains its encrypted volume.

The local Docker image serves assets, readiness, Socket.IO, browser authentication, notebook reads and writes, and account administration in Rust. The same executable serves OAuth discovery, authorization, token operations, MCP and the private Telegram APIs. The PostgreSQL schema, public origin and session format stay compatible.

Record the successful production web deployment ID before switching. Apply `neon/023-compact-attendance.sql` and `neon/024-ledger-invalidation.sql` on the private database in one transaction before switching. The current deployment still sees the original attendance JSON during the rollout. Verify the new deployed SHA, removal of the prior web deployment, the homepage, `/health`, the anonymous session and OAuth resource metadata. Then apply `neon/025-enable-attendance-packing.sql` in a separate transaction and recheck health. Run the full migration set directly on disposable or empty databases.

Before rolling back to an image from before migration 023, drop the `wartaq_pack_event` trigger and unpack the packed rows in a single transaction. Use `UPDATE events SET payload = wartaq_event_payload(payload, payload_packed, student_id, enrollment_id), payload_packed = false WHERE payload_packed`. The current image can read either layout while this runs. Use Railway's rollback action once this transaction commits, then check health and the deployed SHA. Preserve the database, signing secrets and Telegram volume.

Apply the ordered `railway/*.sql` authentication migrations, then ordered `neon/*.sql` application migrations to the new database. These are repeatable; preserve the Neon source data and record any access pause separately. Run `npm run verify:release` before stable promotion. The service's main deployment trigger has **Wait for CI** enabled.

Apply `neon/022-retire-website-telemetry.sql` over the private PostgreSQL connection after the exact web deployment with retired website telemetry passes `/health`. Use `psql` with `ON_ERROR_STOP=1` and a single transaction. Verify that both retired tables are absent and `/health` still passes. Reapply migration 022 after restoring an older full archive. [Website telemetry retirement](website-diagnostics.md) covers compatibility and rollback.

Apply `neon/018-telegram-conversations.sql` using the same private migration procedure before deploying Telegram conversation diagnostics. The health check verifies the table. Use the existing shared `TELEGRAM_WORKER_SECRET` for ingestion, and keep full infrastructure backups containing conversations private. The selective notebook transfer omits the three-day transcript table.

Apply `railway/002-mcp-oauth.sql` before deploying the [MCP endpoint](mcp.md). Run the file with `psql` using `ON_ERROR_STOP=1` and a single transaction through the private Railway database network. The migration creates only Better Auth provider tables in `neon_auth`. `/health` checks that those tables exist. The same `BETTER_AUTH_URL` determines the public OAuth issuer and MCP resource. Clients must reconnect after an origin change or a restore that omits OAuth and session data.

The separate-name student editor requires `neon/004-student-names.sql` before deploying its API/UI. The migration adds nullable `first_name` and `last_name` columns without guessing how existing full names should split. Version 3 backups retain name parts, courses, enrollment levels/scores and attendance enrollment references in dependency order. Version 1 (original schema) and version 2 (name parts only) remain supported; legacy comparisons refuse to hide courses in the target. Partial schemas fail closed. Keep the protected original recovery snapshots unchanged.

The searchable course-membership workflow additionally requires `neon/005-active-enrollments.sql` before deployment. It adds `course_enrollments.active` with an existing-row default of true; the health check requires this column. Membership switches preserve the enrollment ID, attendance and scores. Version 4 backups preserve active/inactive membership; versions 1أ¢â‚¬â€œ3 still import into a compatible empty target. Legacy comparisons refuse to hide inactive target enrollments, and partial membership schemas fail closed.

For authenticated development with hot reload and a disposable database, use the [local Compose stack](../README.md#run-it-locally). Postgres stays on the Compose network and is not published on the host. To exercise the production image locally, build the root Dockerfile and supply a disposable database, a local Auth signing secret and the same origin through which you open the image. Plain `npm run dev` supports the public shell.

## Transfer and recovery

On 2026-11-19, the AppSuite rebuild restored a complete PostgreSQL archive into an empty database over authenticated Railway SSH. It preserved Auth data, the signing secret and the public origin. The AppSuite Postgres service uses a new database password and a private connection. Railway scheduled the old project for deletion after the restored data and original URL passed live checks. The protected PostgreSQL archive is the recovery point for this rebuild. The selective transfer CLI below still applies to the original Neon migration.

Course closure requires `neon/006-closed-courses.sql` before deployment. Existing courses default open; version 5 backups preserve status. Older backups import courses as open and comparison refuses to hide closed target courses.

The pushed code backup is `backup/neon-current-2026-11-15` at `77cedae`. The data snapshot is separate: it contains personal roster and password hashes. Keep it in ignored `.local`, restrict its Windows ACL and retain a protected external copy. Git ignore does not encrypt a file.

The private transfer CLI uses source `DATABASE_URL_UNPOOLED` for export and destination `MIGRATION_TARGET_DATABASE_URL` for import/compare:

```powershell
node --import tsx scripts/railway-transfer.ts export .local/neon-backup.json
node --import tsx scripts/railway-transfer.ts import .local/neon-backup.json
node --import tsx scripts/railway-transfer.ts compare .local/neon-backup.json
```

Event sequences are exported as decimal strings to retain PostgreSQL bigint precision. The importer accepts older numeric sequences in the JavaScript safe-integer range and rejects ambiguous values. It locks the destination tables before checking that they are empty.

Export takes a consistent read-only snapshot, refusing unsupported credentials and banned identities. Import requires an empty migrated destination, commits atomically after comparing every transferred row, and resumes numbering after the largest restored event sequence. Hash comparisons include original credential hashes. UUIDs, application grants and roster assignments are retained. Sessions, signing keys, OAuth/SMTP configuration and organization tables are excluded; users sign in again at the new origin. Administrators can reset another credential user's password in Settings without SMTP; reset invalidates that user's sessions.

Take a final snapshot after stopping old-host writes and compare the destination before cutover. At the 2026-11-15 cutover, the source snapshot still exactly matched the copied data. The one active source application grant was then set inactive, preventing old Pages/installed clients from writing to a separate database. The original grant is retained privately in `.local/neon-cutover-original-grants.json` and the original backup; Railway retains its active Administrator grant. The source data and Neon services remain for recovery. Once Railway accepts writes, returning to Neon requires reconciling new events before restoring those original grants; a hosting rollback alone cannot transfer database writes. Never overwrite a nonempty destination.

## Observed publication

PR #31 passed required Verify, CodeQL and security checks, then merged to main `e9408cd`. Railway Docker deployment `08b82682-730b-4d8c-b6be-738c49042e96` built successfully and passed `/health`. The original public hostname served that deployment. Real synthetic signup, secure HttpOnly cookies, unapproved denial, forged-identity and foreign-origin rejection, teacher assignment scope, phone sign-in, attendance/note appends, Postgres readback, reload, Arabic layout and signout passed. All synthetic rows were cleaned; target rows/hashes again matched the original private snapshot. Browser traffic stayed on the Railway origin. Sanitized JSON and a synthetic phone screenshot remain ignored under `.artifacts/verification/railway-live*`.

The first live browser attempt hit a known Bun/Windows launch stall; Node completed the browser run. A subsequent test incorrectly reloaded when matching the note still in its input, before the network save finished. Waiting for the actual successful POST and database count resolved that verification error; no application change was needed. This proves the new account path and migrated hash compatibility, not an interactive sign-in with the owner's existing password. Native installation on a physical device remains unverified.

## Administration and verification

The existing private-input `scripts/neon-admin.ts` works against Railway when `DATABASE_URL_UNPOOLED` explicitly points there; its historical name does not select a provider. Use the private-input examples below. Signup grants no role. Seven inactive provisional teacher placeholders need identity reconciliation before approval.

The temporary public Postgres TCP proxy and migration SSH key were removed after cutover; production uses private Railway networking. For local owner administration, establish temporary Railway database access, retrieve its CA through an authenticated provider channel, and explicitly target that connection. Remove temporary access afterward. Generated migration connection files and the disposable test database were also removed; retained private data snapshots and the original-grant manifest remain protected locally.

`TEST_RAILWAY_DATABASE_URL` enables the real-session integration test against a migrated disposable database. It creates synthetic identities/application fixtures and cleans them up. The desktop/mobile suite uses synthetic HTTP boundaries and does not prove provider behavior. Live proof must cover actual-origin login/reload/signout, database persistence and denied access. Disable traces and keep real account/roster information out of screenshots and reports.

## Private CLI inputs

Apply `neon/013-invitations.sql` before deploying account invitations. Version 12 backups retain the original invitation fields, including request IDs, historical usernames, contact phones, dates of birth and setup status. Earlier backups can restore to an empty migrated database. Legacy comparisons reject invitation data that the older format cannot represent. Protect these backups as private personal and credential data.

Apply `neon/014-verified-phone.sql` before deploying phone sign-in, using `psql` with `ON_ERROR_STOP=1` and a single transaction over the private Railway connection. The nullable unique column contains only numbers confirmed by an administrator. Historical contact phones require confirmation before they can be used for sign-in. Version 13 backups preserve the verified phone. Older backups can restore into a migrated empty target, and comparison rejects a target containing verified phones if the backup format cannot represent them.

Set `DATABASE_URL_UNPOOLED` to the intended Railway database. After migrating the schema, create the first administrator with `account bootstrap` and an ignored private JSON file containing `name`, `phone`, `phoneConfirmed: true` and a strong `password`. The command creates the identity, credential and role together.

To migrate or recover an existing account, use `account phone` with an ignored private JSON file containing `authUserId`, `phone` and `phoneConfirmed: true`. For an unmigrated account, the command also accepts its former `email` in place of `authUserId`. An array of mappings applies in one transaction. The command preserves the account, password and role, replaces its former identifiers with an internal Auth address, and signs out existing sessions when the phone changes. Confirm ownership before using a real number. Keep private inputs out of Git.

```powershell
npm run db:migrate
npm run neon:admin account bootstrap .local/administrator.json
npm run neon:admin account phone .local/account-phone.json
npm run neon:admin account grant .local/account-role.json
npm run neon:admin account disable <auth-user-id>
npm run neon:admin teacher grant .local/teacher.json
npm run neon:admin students upsert .local/students.json
npm run neon:admin teacher disable <teacher-uuid>
```

A Teacher input contains `id`, an existing `authUserId`, `name`, and optional ISO `expiresAt`. Existing Teacher accounts use the role's standard permissions regardless of the stored legacy access mode. A Student grant uses `role: "student"`, an `authUserId`, an existing `studentId`, and optional `expiresAt`. A roster input is an array of objects with `id`, `teacherId`, `name` and `group`. The legacy student `active` field has no effect on course membership. Preserve stable IDs and keep real identities and records in private files. The browser Settings screen manages other accounts and roster assignments. The acting Administrator manages their own contact details from Profile settings and their sign-in phone through the private CLI.

Apply `neon/007-student-profiles-handbooks.sql` before deploying this version. Version 6 backups preserve optional student profile fields and each enrollment handbook flag. Older backups restore blank profiles and false handbook flags; comparisons reject targets containing values older backups cannot represent. Private roster imports accept optional `whatsapp`, `location` and numeric `birthYear`; omitted fields are preserved. Null clears any profile field, and blank text clears WhatsApp or location. Test on a disposable database first.

Migration 008 adds per-course grading thresholds (attendance 70%, practical 80, theory 80 by default). Version 7 transfers preserve them; older backups restore defaults and cannot compare against non-default target thresholds.

Apply `neon/009-unassigned-students.sql` before deploying unassigned-student support. It permits `students.teacher_id` to be null while retaining its foreign key. The full administrator register retains historical students without assignments; Teacher access still requires an assigned student. Private roster inputs accept `teacherId: null`. Version 8 backups preserve unassigned students, require a compatible target and retain versions 1أ¢â‚¬â€œ7 for legacy recovery; legacy comparisons reject a target containing unassigned students. Profile edits can retain an existing provisional or inactive assignment, while a new assignment requires an approved active Teacher.

Apply `neon/010-enrollment-notes.sql` before deploying enrollment notes. Version 9 transfers preserve notes; older backups restore empty notes and comparison rejects targets with nonempty notes.

Apply `neon/011-grade-decisions.sql` before deploying grade overrides. Version 10 backups retain the decision history; legacy backups cannot compare with a target containing decisions. Verify migration and backup/restore on a disposable database first.

Apply `neon/012-enrollment-teacher.sql` before deploying course teacher assignments. Version 11 backups preserve the nullable enrollment teacher. Earlier backups restore without course teacher assignments and comparison rejects targets containing them.

After migration 012, a validated private historical enrollment plan can populate course teacher assignments without changing the roster or other enrollment fields. The command requires each existing enrollment and roster assignment to match the plan and rejects a conflicting course teacher. It updates only blank assignments; reruns are idempotent. Set `DATABASE_URL_UNPOOLED` privately, run a dry run first, then apply the same validated plan. The dry run rolls back its transaction. Keep the plan, workbook and credentials outside Git; the importer does not create enrollments or infer teachers for blank workbook cells.

For the historical workbook, prepare a new private plan by checking its student and teacher cells against the original import plan and its private pre-import roster snapshot. This requires Python with `openpyxl` installed. The output path must not already exist. The adapter rejects unmatched or duplicate students and ambiguous or unmatched teachers; blank teacher cells are skipped.

```powershell
python scripts/prepare-enrollment-teachers.py <workbook.xlsx> <historical-plan.json> <before-import.json> <validated-plan.json>
node --import tsx scripts/import-enrollment-teachers.ts dry-run <validated-plan.json>
node --import tsx scripts/import-enrollment-teachers.ts apply <validated-plan.json>
```
