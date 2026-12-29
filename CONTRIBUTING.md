# Contributing

Start with [AGENTS.md](AGENTS.md) and the [task list](docs/implementation-plan.md). Use PowerShell, Bun 1.4.5 for dependencies, and Node.js 24 with npm 11 for scripts. CI installs from `bun.lock`.

```powershell
bun install --frozen-lockfile
npm run setup:security
npm exec -- playwright install chromium
npm run verify:release
```

Keep the `better-call` override aligned with the exact dependency of `better-auth`. A separate patch version for the OAuth plugins gives Bun two peer dependency sets for `@better-auth/core` and breaks the shared plugin types. Check a fresh frozen install and `npm run typecheck` when upgrading the Auth packages.

`bun install` enables Husky hooks. The secret scanner bootstrap downloads pinned Gitleaks 8.30.1 and checks its release SHA-256. Pre-commit formats staged files, scans staged changes, typechecks, tests and lints. Pre-push verifies the build and scans all local Git history. Missing scanners fail closed. CI also runs Ruff formatting, Python lint, the workbook preparation tests and all database integration suites on disposable PostgreSQL databases. The lint gate covers repository JavaScript and TypeScript and fails on warnings and obsolete suppressions. CI independently repeats checks; local hooks are convenience gates, not a security boundary. Keep the `source-map-js` override until its parents resolve a patched version without it.

GitHub Actions runs the core checks, production web image smoke tests, native data tests and six Playwright shards with three workers each in parallel on Linux. `Verify` requires all of them to pass on PRs and on `main`. The native data job runs the locked Rust web and shared crate tests against a migrated PostgreSQL 17 fixture and rehearses attendance compaction and rollback in a separate empty database. The web image job still checks shared-database interoperability and also starts Node and the shipped Rust executable against separately migrated databases to verify first writes. Each browser shard uploads its own HTML report and keeps failure traces. Run `npm run verify:ui -- --shard=1/6` to reproduce the first shard with local worker defaults. On Linux, add `--workers=3 --trace=retain-on-failure` to match CI. Omit `--shard` for the full browser suite.

Two required Telegram jobs run alongside Core. They build the image and run the Rust tests independently when the worker, either shared crate, Docker build inputs, or the validation workflow change. Changes to the MCP tool catalog, the Node storage compatibility fixture, or its tooling also run the Rust tests. A manual Validation run, a missing or all-zero base, and a full or path diff that fails keep both steps enabled. Update the path lists in `.github/workflows/ci.yml` when adding build or test inputs outside these crates. Each matrix job checks its inputs and skips just the inapplicable steps. A failed or cancelled job blocks `Verify`. Native checks also run the standalone `rust-agent` tests. Keep the agent, web and Telegram lockfiles current when changing shared dependencies.

The production web build installs Bun dependencies before copying application source. Rust builds third-party dependencies in a layer keyed by the Cargo manifests and lockfile, then compiles the web and shared crates from the current checkout. The production image and offline jobs import the same BuildKit cache. Only the image job on a push to main exports layers. A cold cache still builds the full Dockerfile. The offline job prepares only its large fixture while installing headless Chromium. The asset build compresses independent files in parallel with the same Brotli and gzip settings.

On Windows, Playwright defaults to one worker to avoid paging failures. Other platforms use two. Run `npm run verify:ui -- --workers=2` when Windows has enough free memory. Add `--trace=retain-on-failure` to discard traces for passing tests.

## Atomic Git work

The release audit is `npm run security:audit`. See [Security](SECURITY.md) for the pinned picomatch backport and its checked, advisory-specific exception.

1. Inspect `git status --short` and the existing diff. Identify unrelated/user work and preserve it. Obtain permission before making a worktree.
2. Create a descriptive `feat/`, `fix/`, `docs/` or `chore/` branch from the intended base. Follow the agent routing in [AGENTS.md](AGENTS.md). Give workers disjoint file ownership and have the orchestrator commit shared changes.
3. Make one coherent user outcome or setup change. Keep behavior documentation and meaningful tests with the implementation. Add dated Asia/Damascus notes to `docs/work-log.md` with request, changes, verification and limitations; label recovered work and unknown provenance.
4. Run `npm run verify`; use the verification skill for affected UI paths. Run `npm run verify:release` for promotion. Stage named paths or hunks, inspect `git diff --cached`, then `git diff --cached --check`. Never stage everything indiscriminately.
5. Commit with a short imperative subject and a body explaining what changed, why and actual checks. Split unrelated units. Interrupted work gets a clearly labeled WIP commit naming remaining work and failed checks.
6. Complete the development delivery sequence authorized in `AGENTS.md`: push completed work, merge its PR into `main` after required checks pass, then verify the exact-main Railway deployment and affected behavior. Verify the resulting commits and final status; report hashes, deployment proof, uncommitted paths and their ownership. Preserve history; amend/rebase/force-push only when authorized. If blocked, name the exact failed command and affected paths.

## Pull requests

Use the PR template: concrete outcome, linked acceptance/task ID, proof, remaining risks and rollback. All feature and documentation PRs target `main` during the v0.1.0 development release. Nightly builds and deployments remain disabled until the owner explicitly requests them. Keep the diff focused and credentials absent. The `Verify` status must pass. Review confirmed risks against surrounding code, resolve conversations, then squash merge; a separate human approval is encouraged but not required for this single-maintainer repository. Draft/WIP PRs are not release candidates.

Release policy lives in [docs/releases.md](docs/releases.md). Agents read the root instruction file instead of duplicating policy in model-specific files. Future UI work updates the local verification feature map; `maintain-verification-skill` audits it when requested.

CI and `verify:release` use `npm run security:audit`. It prints every finding and applies only the dated development-only exception documented in [SECURITY.md](SECURITY.md); production findings and all other advisories fail. A direct `bun audit` reports registry findings for the published package version.
