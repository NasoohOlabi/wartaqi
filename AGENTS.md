# wartaqi

Attendance and tagged-note app: React/TypeScript + Vite frontend, Rust web server, Better Auth-compatible sessions, and Railway Postgres.

## Environment and docs

- **Toolchain:** Use Bun for dependencies and Node/npm for scripts. Ask before creating worktrees.
- **Schema:** Keep the `neon_auth` schema name for compatibility. Add no new database tables without a concrete requirement.
- **Read before changing:**
  - Event semantics, retries, or sync: `docs/architecture.md`
  - Courses, enrollments, or course attendance: `docs/courses.md`
  - Roster, teacher access, or student fields: `docs/assigned-roster.md`
  - Rust routes, storage format, Telegram worker, or release gates: `docs/rust-architecture-audit.md` (the root `Dockerfile` and web router define what ships)
  - Deployment, rollback, role approval, roster import, or access withdrawal: `docs/railway-setup.md`
  - Commits, hooks, and PR conventions: `CONTRIBUTING.md`
  - Credentials, live checks, or publishing: `SECURITY.md`
  - Release and rollback policy: `docs/releases.md`

## Agent routing

- **Orchestrator:** Scope tasks, review diffs, run gates, handle small integration/tooling fixes, and own serial staging, commits, and publication.
- **Feature workers:** Delegate every new feature implementation to **GPT-6.2 Sol** on the `codex` provider (never `codex_techguilds`) with `high` or `medium` reasoning. Split independent units across parallel workers with bounded acceptance criteria and disjoint file ownership in this checkout. Report model unavailability before substituting. Workers implement and verify their unit without spawning further workers or committing shared state.
- **Process cleanup:** After merge, stop every dev server, watcher, or background process started for the task and verify it exited before handback.
- **Benchmark cleanup:** After any benchmark—including failure or cancellation—stop and remove task Docker containers without `-v`, preserve named volumes, and verify via `docker ps -a` and `docker volume ls`. Leave unrelated containers alone.

## Domain and UI invariants

- **Access and privacy:** Role approval is server-owned; signup grants no access. Students receive only their own projected attendance—never notes or raw events. Preserve the full student register (including inactive/unassigned students) and ignore the unmaintained old/former flag.
- **Ledger and attendance:** Append events only (`GET`/`POST` teacher transport); corrections reference existing event IDs; project in database sequence order, never device clocks. Choices and totals are Present, Absent, and Excused; project legacy `early`/`late` marks as Present while preserving raw payloads and exact retry identity.
- **Action buttons:** Use icons only for familiar actions, including Add (+), Edit (pencil), Back and Export. Preserve icons when consolidating actions. Put the localized action name in `aria-label` and `title`, with a minimum 44x44px target. Keep visible labels for records, destinations and unfamiliar actions. Include the expected icon and absence of visible text in implementation briefs, tests and review.
- **Navigation and layout:** Use mobile-first pages: open lists on saved records, give add/edit/membership/grading their own pages, and keep primary/course-row actions visible on phones. Keep Back beside the title pointing left in EN and right in AR. Omit repeated role labels and generic intros, wrap related controls, and check desktop and phone in English and Arabic with no horizontal scroll.
- **Tables, levels, and enrollment:** Use labelled table columns on desktop and vertically stacked labelled fields on phones; student selectors show names only. In a selected course, show only that course's enrollment level (blank stays blank—no roster or other-course fallback); outside courses, show the roster level. Course enrollment uses a searchable list with membership switches and course levels; course-context Add student creates student and enrollment atomically; toggling membership off preserves history and grades.
- **Filters and search:** Keep view filters in `src/queryState.ts`. Use the shared Fuse.js matcher for free-text search; keep choice filters and structured lookups (dates, numbers, phones) literal.

## Verification, security, and delivery

- **Verification:** Run `npm run verify` before finishing any change. For UI changes, follow `.agents/skills/verify-halaqa/SKILL.md` and the affected feature map. Run `npm run verify:release` before stable promotion. Fix failures and note provider checks that cannot run locally (local/synthetic checks never prove live provider behavior).
- **Security:** Keep database URLs, signing secrets, credentials, and real production/roster data server-side and out of Git, query parameters, client bundles, test fixtures, screenshots, and logs; bundle only public Auth/API endpoints. Disable traces during live Auth checks.
- **Git and work log:** Follow `CONTRIBUTING.md`. Inspect starting status/diff and preserve unrelated changes. Stage explicit paths/hunks, inspect the staged diff, and run `git diff --cached --check`. Append an Asia/Damascus entry (request, changes, verification, limits) to `docs/work-log.md`. Commit before handback (WIP commit if incomplete) and report commit hashes, remaining paths/ownership, and push status. Never bypass hooks; amend or rewrite history only when authorized.
- **Standing v0.1.0 delivery:** The owner grants standing authorization—unless explicitly limited for a task—to commit, push, open and merge a PR into `main` after required checks pass, and deploy via Railway with Wait for CI enabled. Before handback, verify Railway deployed the exact resulting `main` commit, check health and affected behavior, and record results and limits.
