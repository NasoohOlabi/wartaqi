---
name: benchmark-wartaqi
description: Run Wartaqi's opt-in Docker benchmark on the current checkout and summarize or compare its results.
---

# Benchmark Wartaqi

Run only on the owner's request. Use the current checkout and PowerShell. Read the [benchmark instructions](../../../scripts/performance/README.md#full-benchmark). Read [AGENTS.md](../../../AGENTS.md) for repository conventions.

1. Choose a unique label and run `./scripts/performance/benchmark.ps1 -Label <label>`. Add `-Baseline <earlier-label>` to compare with a saved run. Full is the default. Use `-Profile smoke` only for an explicitly requested quick check or while validating the runner itself.
2. Before making the requested feature changes, save the baseline on the current checkout. After the change, rerun on the requested branch with the same machine, Docker limits, suite protocol, fixture, browser, and network profile. Preserve incomplete runs with their failure status. Take a new baseline when those conditions change. Never switch branches or refresh the private production clone as a side effect of benchmarking.
3. Read the card and raw manifest under `.artifacts/performance/`. Link the generated `<label>-report-v*.html` chart report and give the owner a short summary of coverage, CPU and memory, database and WAL size, cold/warm mobile transfer, UI paint and ready times, online and reconnect sync, and load latency. Include units and sample counts. Identify unavailable measurements and failed workloads. Describe mobile transfer as an emulated scenario estimate. Keep CI and production out of the run.
4. As soon as benchmarking ends (including after failure or cancellation), stop and remove any remaining Docker containers created by this task without `-v` so volumes remain reusable. Use named volumes for data that must survive automatic container removal and record their names for reattachment. Verify removed container IDs are absent from `docker ps -a` and retained volumes appear in `docker volume ls`. Preserve benchmark reports and leave containers from other runs and services alone.

The first run establishes a reference. Report directional changes on a comparable candidate, and rerun noisy or surprising measurements before treating them as regressions.

When reproducing the Linux browser stage in Docker, use a bridge network for the service worker upgrade tests. Chromium reports offline under `--network none` even when its loopback fixtures respond. Use the Playwright browser context to toggle offline during a test. Keep browser-stage failures in the original benchmark manifest when running a focused diagnostic.
