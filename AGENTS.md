# wartaqi

Implementation and public publication were authorized on 2026-11-13. Preserve historical prototype `2d8fbe5`. Railway replacement of Neon was requested on 2026-11-15: read `docs/railway-setup.md` for current deployment, data transfer and access management; preserve `backup/neon-current-2026-11-15` at `77cedae`; `docs/implementation-plan.md` tracks delivery. Local and synthetic tests never prove live provider behavior.

Independent attendance and tagged-note app. React/TypeScript + Vite frontend, Rust web server with Better Auth-compatible sessions, OAuth and Railway Postgres. Auth tables retain the `neon_auth` schema name for compatibility. Six application tables serve roles, roster and courses: `app_accounts` maps Auth identities to Administrator, Teacher or Student, alongside `teachers`, `students`, `courses`, `course_enrollments` and append-only `events`. Read `docs/courses.md` before changing enrollment or course attendance semantics. Add no further tables without a concrete requirement. Students receive only their own projected attendance, never notes or raw events. Role approval is server-owned; signup grants no application access. Database credentials and signing secrets stay server-side and private local environment. Read `docs/architecture.md` before changing event semantics or retries.

Before changing a Rust route, storage format, Telegram worker or release gate, identify the runtime in the target commit and consult the [architecture audit and open tasks](docs/rust-architecture-audit.md). The root Dockerfile and web router establish what ships.

Teacher access and student profile fields are documented in `docs/assigned-roster.md`. Preserve the full student register, including inactive historical students with no teacher assignment. Ignore the unmaintained old/former source flag. Keep real roster data and credentials outside Git.

For role approval, roster import or access withdrawal, follow the private-input CLI in `docs/railway-setup.md`.

Use PowerShell, Bun 1.3.0 for dependencies, and Node.js 24 with npm 11 for scripts. No worktrees without asking. Keep responses concise. This file is the canonical instruction source for every agent; host-specific instruction files only point here.

## Agent routing

The orchestrator scopes tasks, reviews diffs, runs gates and owns final commits/publication. Delegate every new feature implementation to GPT-6.2 Sol on the `codex` provider (never `codex_techguilds`) with `high` or `medium` reasoning; split independent units across parallel workers when helpful. Give each worker bounded acceptance criteria and disjoint file ownership in this checkout. Report model unavailability before substituting. Workers implement and verify their unit without spawning further workers or committing shared state. The orchestrator stages and commits serially and can handle small integration fixes and repository tooling. Read the relevant feature map and source.

After implementation is complete and the PR is merged, stop the dev servers, watchers and other background processes you started for the task. Verify they have exited before handing back.

On the owner's command, use [benchmark-wartaqi](.agents/skills/benchmark-wartaqi/SKILL.md) to measure the current checkout, or [maintain-wartaqi-benchmark](.agents/skills/maintain-wartaqi-benchmark/SKILL.md) to refresh the workload and coverage. Keep benchmarks opt-in and out of CI. Reuse or extend relevant correctness tests when feature behavior changes.

**Benchmark cleanup is required before handback.** As soon as benchmarking ends, even after failure or cancellation, stop and remove any remaining Docker containers created by this task. Remove containers without `-v` and preserve their volumes for reuse. Use named volumes for data that must survive automatic container removal, and record their names for reattachment. Verify container IDs are absent from `docker ps -a` and retained volumes are listed by `docker volume ls`. Preserve benchmark reports and leave containers from other runs and services alone.

Prefer mobile-first, page-oriented navigation: list pages open on saved records, and add/edit, membership and grading actions lead to separate destinations. Keep each page focused, avoid repeated role labels and generic introductory text, and keep the course list's row actions visible on phones.

Use available horizontal space for related controls and panels. Share a row when they fit naturally, then wrap on narrow screens. During UI verification, check wide desktop and narrow phone widths in English and Arabic for stranded controls, wasted rows, and horizontal overflow.

Prefer familiar icons for buttons such as Export. Give icon buttons a localized accessible name, a tooltip, and a 44px touch target. If the icon may be unclear on its own, ask the user whether they prefer an icon or a text label.

## Validation and safety

- Run `npm run verify` before completing any repository change. For UI changes use `.agents/skills/verify-halaqa/SKILL.md` and the affected feature map. Run `npm run verify:release` before stable promotion/publication. Fix failed checks; document provider checks that cannot run locally.
- Append events only. Teacher transport permits GET and POST. Corrections reference existing event IDs. Projection uses database sequence order, never device clocks.
- Attendance choices and totals are Present, Absent and Excused. Project legacy early/late marks as Present while preserving original event payloads and exact retry identity.
- Parse external data with Zod. Use named payload variants and derive types from schemas. Single quotes, no semicolons; React functions and hooks; Tailwind for the teacher UI.
- Give distinct student/course values their own labelled table columns on desktop and labelled, vertically stacked fields on phones. Phone records and their controls must fit without horizontal scrolling, including grouped and searched attendance, roster, student portal and history. Keep primary actions visible; group secondary actions only when needed. Student selectors contain names only. In a selected course, show only that student's enrollment level; outside courses, show the current roster level. A blank course level stays blank, without a roster/other-course fallback.
- Course enrollment uses a searchable student list with membership switches and course levels. Keep course editing, membership and later grade entry on separate navigable screens. Course-context Add student reuses the normal form and creates the student/enrollment atomically; switching membership off preserves history and grades.
- Keep view filters in `src/queryState.ts`. Railway uses same-origin HttpOnly Better Auth sessions; server session checks establish identity; never put tokens or database URLs in query parameters, source, assets or logs. Only public Auth/API endpoints may be bundled.
- Use the shared Fuse.js matcher for free-text search. Keep choice filters and lookups of structured values such as dates, numbers and phone identifiers literal.
- Follow `CONTRIBUTING.md` for atomic commits, hooks, PRs and release rules. Inspect starting status/diff; preserve unrelated changes. Stage explicit paths/hunks, inspect staged diff and run `git diff --cached --check`. Append Asia/Damascus date/time, request/reason, changes, verification and limits to `docs/work-log.md`. Commit before handback unless instructed otherwise; incomplete work gets a WIP commit. Report hashes, remaining paths/ownership and push status. Rewrite/amend/push only with authorization; never bypass hooks to hide failures.
- Read `SECURITY.md` before touching credentials or publishing. Database URLs and signing secrets stay local/server-side. Neither production data nor real credentials belong in history, test fixtures, screenshots or reports. Disable traces for live Auth verification.
- The current v0.1.0 release is in development. Every completed feature, fix or documentation change must be committed, pushed, merged through a PR into `main` after required checks pass, then deployed to Railway with Wait for CI enabled. The owner gives standing authorization for this delivery sequence; complete it without asking again unless the owner explicitly limits the task. Before handback, verify Railway deployed the exact resulting `main` commit, check health and affected behavior, and record the results and limitations. Incomplete work remains a clearly labelled WIP commit. Nightly builds and deployments stay disabled until the owner explicitly requests them; legacy Pages publishing is retired. Retain Neon data/services for recovery; its old application grants are paused after cutover. Follow `docs/railway-setup.md` before any rollback. See `docs/releases.md`; the original Firebase workflow does not apply.

The first commit is an authorized snapshot of the original working copy, including changes of unknown provenance. It is preserved for reference; current behavior is described in this fork's docs.
