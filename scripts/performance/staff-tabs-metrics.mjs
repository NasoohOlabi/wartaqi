export function signInWaitMs(attempts, elapsed, limit, cooldownMs) {
  return attempts >= limit ? Math.max(0, Math.ceil(cooldownMs - elapsed)) : 0
}

export function navSlotsRetained({ startBoxes, endBoxes }, controls, tolerance) {
  return controls.every(({ key }) => {
    const before = startBoxes[key]
    const after = endBoxes[key]
    return (
      before && after && before.every((edge, index) => Math.abs(edge - after[index]) <= tolerance)
    )
  })
}

export function summarize(samples) {
  return [...Map.groupBy(samples, ({ transition }) => transition)].map(([transition, group]) => {
    const timings = group
      .flatMap(({ readyMs }) => (readyMs === null ? [] : [readyMs]))
      .sort((a, b) => a - b)
    const percentile = (fraction) => timings[Math.ceil(timings.length * fraction) - 1] ?? null
    return {
      transition,
      attempted: group.length,
      timed: timings.length,
      p50Ms: percentile(0.5),
      p95Ms: percentile(0.95),
      maxMovementPx: Math.max(...group.map(({ maxMovementPx }) => maxMovementPx)),
      skeletonFlashes: group.reduce((total, { flashes }) => total + flashes.skeleton, 0),
      loadingFlashes: group.reduce((total, { flashes }) => total + flashes.loading, 0),
      blankFlashes: group.reduce((total, { flashes }) => total + flashes.blank, 0),
      reads: group.reduce((total, sample) => total + sample.reads.length, 0),
      navSlotChanges: group.filter(({ navSlotsRetained }) => navSlotsRetained === false).length,
    }
  })
}

export function staffTabCoverage(report) {
  if (!report) return null
  const { protocol, browser, role, fixture, activeStudents, settings, configurations } = report
  return {
    protocol,
    browser,
    role,
    fixture,
    activeStudents,
    settings,
    configurations: configurations.map(({ device, language, viewport, summary, error }) => ({
      device,
      language,
      viewport,
      passed: !error,
      transitions: summary.map(({ transition, timed, attempted }) => ({
        transition,
        timed,
        attempted,
      })),
    })),
  }
}
