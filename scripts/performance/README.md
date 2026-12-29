# Local performance lab

Run the lab from PowerShell with Bun 1.4.5, Node.js 24, npm 11, Docker Desktop and Playwright Chromium. It uses dedicated containers on `wartaq-perf-lab`, synthetic logins and a loopback-only web port. Each run clones one database template and drops its clone afterward.

## Offline capability audit

Use the production image and disposable templates. The gate runs isolated scenarios before the parallel shards. Do not reuse a label from an earlier run.

```powershell
./scripts/performance/build.ps1 -Tag wartaq-perf:candidate
try {
    ./scripts/performance/prepare.ps1
    node scripts/performance/offline-parallel.mjs wartaq-perf:candidate outage-check 3 wartaq-perf 48617 gate
    if ($LASTEXITCODE) { throw 'Offline audit failed' }
    node scripts/check-outage-results.mjs .artifacts/performance/outage-check-summary.json
    if ($LASTEXITCODE) { throw 'Offline report is incomplete' }
} finally {
    docker stop wartaq-perf-db
    docker ps -a --filter name=wartaq-perf
    docker volume ls
}
```

Check first that no other lab owns the database or ports. Stop only containers created by this run and preserve volumes. The phone Chromium matrix exercises prepared views, unauthenticated recovery, queued writes, cold restarts, blocked storage and dropped or delayed replies. The report checks step names, deadlines, run identity and coverage. A filtered diagnostic cannot satisfy the gate. The fixture does not establish physical-device reliability or live Railway behavior.

## Full benchmark

Use `$benchmark-wartaqi` when you want to benchmark the checked-out branch. For a before/after comparison, save a baseline before editing, then save a candidate after editing on the same machine. Run from the repository root:

```powershell
bun install --frozen-lockfile
npm exec -- playwright install chromium
./scripts/performance/benchmark.ps1 -Label before-roster-change
./scripts/performance/benchmark.ps1 -Label after-roster-change -Baseline before-roster-change
```

The runner builds the current checkout, including local changes, and uses Docker for the app and disposable test databases. The full profile runs repository correctness suites and synthetic fixtures, then measures the real Rust app with browser journeys and concurrent reads. Correctness stages record status and elapsed time. The workload stages measure the web and database containers. Use a fresh label to preserve each run. `-Profile smoke` exercises the runner with a reduced workload.

Open `<label>-report-v2.html` under `.artifacts/performance/` for offline charts of CPU, memory, disk, mobile transfer, UI render, sync, load latency, and stage duration, plus staff tab observations. The report shows the checkout and workload protocol. With `-Baseline`, matching runs get paired bars and current-minus-baseline values. The HTML links to the Markdown card, metrics JSON, and raw run manifest. The `reportVersion` field in the metrics JSON tracks the report format independently of the workload protocol.

Generate a chart report from existing run artifacts with `node scripts/performance/benchmark-card.mjs <label> [<baseline-label>]`. This regenerates the card and HTML using saved measurements.

Keep the same fixture and protocol, browser, hardware, container limits, and network conditions. Close other heavy workloads for timing comparisons. UI paint and UI ready are separate browser timings, and cross-device sync measures delivery between browser contexts. The H+ mobile transfer figures estimate the encoded HTTP and WebSocket bytes for the scenario. Carrier usage, physical device performance and Railway latency vary independently.

### Staff tab switching

Protocol v3 adds this workload to both smoke and full runs. It is also available on its own after preparing the current fixture and building the production image.

```powershell
./scripts/performance/run.ps1 -Image wartaq-benchmark:candidate -Label tabs-a -Mode staff-tabs -Fixture large
```

The administrator signs in to the isolated 480-student fixture in fresh Chromium contexts for desktop, Android portrait, and Android landscape in English and Arabic. Setup waits for the roster and seeded Messages entries, warms both views, and honors the server's sign-in cooldown. Each context measures three round trips between Students and Messages, a round trip to Courses, both directions of switching between two course rosters with different students, and a round trip to Attendance for the selected course.

The card and HTML report show timed and attempted transitions, ready-time percentiles, maximum navigation movement, loading and blank flashes, API reads, and navigation slots outside the 1 px final-position tolerance. The raw report and synthetic screenshots are saved alongside the card. A comparison requires matching transition coverage and settings. Take a new baseline for protocol v3.

### Course messaging load

Set `TEST_RAILWAY_DATABASE_URL` to a disposable PostgreSQL database with permission to create and drop a test database, and set `TEST_RUST_WEB_BINARY` to the built native web executable for the current host. Build the production assets first. Use a fresh label.

```powershell
node --import tsx scripts/performance/messaging.ts messaging-local
```

The script migrates its own database, starts two web instances and signs in three synthetic users. It reports posting and delivery latency across 1, 16, 48 and 96 concurrent long polls, with nine measured rounds per load. It then verifies that a reader catches up in order after missing 60 concurrent writes. The output under `.artifacts/performance/` records response body bytes and timing in milliseconds. Use a build with Web Push unconfigured for comparable local transport results. The script closes both servers and drops its database.

Protocol v2 reads cumulative CPU and I/O counters and sampled memory through the local Docker Engine socket used by the CLI. This works with the shell-free production image. Use the same protocol for both runs. The LAN journey checks that a prepared teacher can queue a mark during an isolated PostgreSQL session lookup failure and deliver it after recovery. That check is recorded separately from timed steps. The run manifest records the retained dependency volume after the benchmark containers stop.

Use [$maintain-wartaqi-benchmark](../../.agents/skills/maintain-wartaqi-benchmark/SKILL.md) when workloads or fixture scale drift. A private production clone can inform synthetic counts and distributions. The benchmark connects only to its own disposable databases and stays outside CI.

### Deployment update benchmark

Build the before and after revisions and save each `dist` in a separate directory. Run the same loopback fixture and Chromium on both. Each repetition starts fresh anonymous and signed-in contexts. The signed-in case replaces the worker and closes the socket like a deployment. The JSON report records first visible heading, successful HTTP request and uncompressed body counts after precaching, and deployment-to-new-shell time. A `null` update time means the page was still stale at five seconds. Use the full Docker suite for encoded transfer, container CPU, and notebook sync comparisons.

```powershell
node --import tsx scripts/performance/deployment-sync.ts .artifacts/assets-before deploy-before 5
node --import tsx scripts/performance/deployment-sync.ts .artifacts/assets-after deploy-after 5
```

Build the baseline image from the pinned source revision before measuring a candidate. This comparison used `7f5ae9a` and PostgreSQL migrations through 022 for its baseline.

```powershell
bun install --frozen-lockfile
npm exec -- playwright install chromium
./scripts/performance/prepare.ps1 -ThroughMigration 22
./scripts/performance/build.ps1 -Tag wartaq-perf:baseline
./scripts/performance/run.ps1 -Image wartaq-perf:baseline -Label baseline-a -Mode hplus
./scripts/performance/run.ps1 -Image wartaq-perf:baseline -Label baseline-b -Mode hplus
./scripts/performance/run.ps1 -Image wartaq-perf:baseline -Label baseline-load-a -Mode stress -Fixture large
./scripts/performance/run.ps1 -Image wartaq-perf:baseline -Label baseline-load-b -Mode stress -Fixture large
node scripts/performance/report.mjs .artifacts/performance/baseline-a-hplus.json
```

Run workloads serially and use fresh containers from the same two images in each final comparison. Both services have a one-CPU quota and a 512 MiB limit. The H+ model uses a 600 ms simulated latency, 400 kbit/s download, 100 kbit/s upload, and 2× CPU slowdown on emulated phones. It covers first sign-in, online teacher-to-student delivery, note save, warm reload, offline edits and reconnection. The LAN run also opens administrator Settings. The small fixture has 48 learners and 2,408 events. The stress fixture has 480 learners and 120,729 events. Seven concurrent authorized readers perform 56 validated reads. Multiple tabs can share the same signed-in account.

## Local user-journey audit

Use the audit for an on-demand check of saved roster, course, group, attendance and grade workflows against the Rust Docker app. It runs separately from the Playwright specs and CI. From the repository root, with dependencies and Chromium installed, run:

```powershell
./scripts/performance/prepare.ps1 -Fixture audit
./scripts/performance/build.ps1 -Tag wartaq-perf:audit
./scripts/performance/run.ps1 -Mode audit -Image wartaq-perf:audit -Label roster-audit
```

The audit starts with 52 learners assigned to teachers in a synthetic register of 134, and one open and one closed course. The small and stress workload sizes stay fixed.

Prepare and build once, then reuse the template and image for repeat runs. The audit fixture has 134 synthetic students, two courses, 74 enrollments and 783 ledger events. `prepare.ps1` without `-Fixture audit` prepares all three profiles, and `run.ps1 -Mode audit -Fixture large` selects the stress-scale dataset for the same journeys.

The audit creates a student, finds and edits the student through search, enrolls them, moves their course group and records attendance, grades and a note. Individual undo actions clear, correct, withdraw or close only records created by that run. An attendance correction keeps the original event. Every run uses a fresh database container that is removed on exit, so the synthetic template stays the same size across runs, including when a journey fails. The dev clone and Railway are separate from this lab.

Look in `.artifacts/performance/` for the per-journey timings and the `<label>-storage.json` report with database bytes and record counts before and after the run. Use distinct labels to preserve results for comparison.

## Performance measurements

The proxy counts real HTTP messages, including service-worker fetches and socket upgrades. It counts encoded bodies and HTTP headers and includes WebSocket frames under their connection. It excludes TCP and TLS framing. Simulated network timing comes from Chromium. Container CPU uses the cgroup usage delta, and sampled working set uses current memory minus inactive file pages. Lifetime memory peaks are separate from the sampled working set. Compare equivalent successful jobs and report failed operations alongside byte counts.

Use `storage.sql` with `psql` against the appropriate local fixture. It reports logical row counts, relation bytes, and whole-database bytes. Measure `pg_wal` and the complete data directory separately when comparing Docker volume footprint. Equal rewrites on both databases avoid counting the compacting effect of index rebuilds as a schema saving.

For the compact schema comparison, prepare the baseline templates with `./scripts/performance/prepare.ps1 -ThroughMigration 22`, then run `./scripts/performance/compare-storage.ps1 -Label storage-a` and repeat with another label. The script compares identical database clones after equal event table rewrites and checks that the ordered canonical ledger digest matches. For candidate browser and load runs, pass `-Migrations @('neon/023-compact-attendance.sql','neon/024-ledger-invalidation.sql','neon/025-enable-attendance-packing.sql') -ReclaimEvents`. Use `-Mode hplus-dashboard -Fixture large` for administrator first open, attendance, summary, notes, correction and history paging. `-Mode hplus-warm` measures active work separately after a 95-second idle window. Set `WARTAQ_PERF_BLACKHOLE_WS=1` to test a network that silently drops WebSocket upgrades.

Use `-IsolateDatabase` to restore the same fixture into a fresh PostgreSQL container for each run when other scenarios might have changed the shared cluster's working set. `-Mode lan-preparation -Fixture large` checks that the large administrator notebook prepares a full offline copy on a fast link and opens its course summary after disconnecting.

For a runtime comparison, run `./scripts/performance/pair.ps1 -ControlImage wartaq-perf:candidate -CandidateImage wartaq-runtime:native-v1 -Label runtime-ab` after preparing the current migrations. The two web containers receive the same requests against separate copies of the small fixture. The report stores response digests and statuses. Add `-KeepRunning` to inspect the two loopback endpoints on ports 48717 and 48727. Stop `wartaq-pair-control` and `wartaq-pair-candidate` and drop `wartaq_pair_control` and `wartaq_pair_candidate` on the disposable `wartaq-perf-db` before re-creating a retained pair.

## Notebook memory

Build both revisions with the root Dockerfile and use the same prepared large fixture for every pair. Use fresh labels and repeat each quota several times.

```powershell
./scripts/performance/pair.ps1 -NotebookMemory -ControlImage wartaq-perf:before -CandidateImage wartaq-perf:after -WebCpus 1 -Label memory-1cpu-a
./scripts/performance/pair.ps1 -NotebookMemory -ControlImage wartaq-perf:before -CandidateImage wartaq-perf:after -WebCpus 8 -Label memory-8cpu-a
```

Each web process gets 512 MiB and a separate clone of the large fixture. The client runs the workloads serially. It signs in as Administrator, Teacher and Student, checks focused catalog, session, summary, student profile, history and register reads, tests an ETag revalidation, and loads the full notebook and admin board. Three rounds of five concurrent reads include Teacher notebook and Student attendance. The report compares status codes, decompressed byte lengths and SHA-256 digests for all 24 reads.

The report at `.artifacts/performance/<label>-memory.json` includes resident and anonymous KiB, approximate lifetime high-water RSS, thread count, and cumulative web cgroup CPU. Measurements cover startup, sign-in, sequential reads, each concurrent round and 20 seconds idle. A short-lived network-disabled local `postgres:17` helper reads Linux PID 1's `smaps_rollup` and `status` because the production image has no shell. PostgreSQL and browser working sets are covered by the full benchmark.

For an idle connection check, retain the pair with `-KeepRunning`, allow 135 seconds after the final request, and count idle `wartaq-rust-api` sessions per disposable database in `pg_stat_activity`. Check both health endpoints and follow the retained-pair cleanup above.

When Cargo registry downloads are unavailable in Docker, run `cargo fetch --locked --manifest-path rust-sync/Cargo.toml` on the host and use `build.ps1 -UseCachedRuntime`. It builds the frontend with the installed npm packages and builds Rust offline using the host Cargo registry and Git dependency cache. Both builds use the Bookworm compiler and package the web binary and its linked libraries with the same script.

Reports and the generated fixture password live in the ignored `.artifacts/performance` directory. Stop only the named `wartaq-perf-db` container when finished. The lab has no provider connection.
