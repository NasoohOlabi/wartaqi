---
name: maintain-wartaqi-benchmark
description: Refresh the private local Railway clone and keep Wartaqi's synthetic benchmark fixtures and journeys representative.
---

# Maintain the Wartaqi benchmark

Run on the owner's request. Read the [benchmark instructions](../../../scripts/performance/README.md#full-benchmark) and the affected entries in the [verification feature map](../verify-halaqa/features/README.md). Use a PowerShell checkout and follow [AGENTS.md](../../../AGENTS.md).

1. Scope the coverage review to the requested changes or the range since the last validated baseline. Trace affected screens, roles, writes and sync behavior against the normal E2E specs, synthetic fixtures, and performance workloads. Record which existing scenario proves each user path and where coverage or scale is missing.
2. Refresh a separate private production clone using the [refresh runbook](references/refresh-production-workload.md), unless the owner requests an offline review. Use its aggregate workload shape to tune the synthetic fixture. Keep the raw clone and provider credentials out of automated test and benchmark runs. If access is unavailable, record the snapshot date and the resulting coverage limit.
3. Extend a scenario when a common user action, sensitive write, browser bottleneck, sync path, or data shape is materially different. Reuse the existing test and workload helpers. Add a new journey only when existing journeys cannot cover the change clearly. Preserve single-record undo and disposable fixture isolation. Update the feature map when its coverage claims change.
4. Run the affected correctness tests and the changed workload against Docker. If the owner also requests a full benchmark, use the full runner and save a new baseline when fixture shape or workload protocol changes. Summarize changes, missing coverage, and the clone refresh outcome. A fixture update never adds a benchmark job to CI.
