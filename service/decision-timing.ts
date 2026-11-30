// Durations are milliseconds. Percentiles use nearest rank, median uses the
// midpoint for an even number of decisions. Older runs only timed the SDK.
function distribution(values: number[]) {
  const sorted = values.filter(Number.isFinite).sort((a, b) => a - b);
  const n = sorted.length;
  if (!n) return null;
  const sum = sorted.reduce((s, v) => s + v, 0);
  return {
    count: n,
    min: sorted[0],
    median: (sorted[Math.floor((n - 1) / 2)] + sorted[Math.floor(n / 2)]) / 2,
    mean: sum / n,
    p90: sorted[Math.ceil(n * 0.9) - 1],
    max: sorted[n - 1],
    total: sum,
  };
}

export function decisionTimings(history) {
  return {
    menuWallMs: distribution(history.map((h) => h.menuWallMs)),
    over200Ms: history.filter(h=>h.menuWallMs>200).length,
    responseMs: distribution(history.map((h) => h.elapsedMs)),
    preparationMs: distribution(history.map((h) => h.preparationMs)),
    selectedWitnessMs: distribution(history.map((h) => h.selectedWitnessMs)),
    routeSearchMs: distribution(history.map((h) => h.routeSearchMs)),
    sectorMs: distribution(
      history.filter((h) => h.fixedRoute).map((h) => h.sectorMs),
    ),
    decisionPauseMs: distribution(history.map((h) => h.decisionPauseMs)),
  };
}
