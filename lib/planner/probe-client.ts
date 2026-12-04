// Dense rooms can have multiple interactive tiles. Every batch runs against
// the same paused state and the resulting array preserves candidate order.
export async function probeMoves(host, moves, endpoints?: "retain" | "reuse") {
  const forecasts = [];
  for (let i = 0; i < moves.length; i += 96) {
    const candidates = moves.slice(i, i + 96);
    const batch = await host.next({
      op: "probe_course",
      endpoints,
      share_prefixes: candidates.every((m) => !m.check_next),
      moves: candidates,
    });
    forecasts.push(...batch.forecasts);
  }
  return forecasts;
}
