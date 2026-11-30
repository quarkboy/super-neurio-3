// Gary timestamps the received force and the provider response independently.
// Join only an identical prompt, action name and selected order in this run.
export async function readGaryEvents(limit) {
  const { garyTool } = await import("./gary-mcp.ts");
  const { events } = await garyTool(
      "read_events",
      { keys: ["api/game/recv", "api/game/register", "api/game/force", "api/actor/generated"], minLevel: "verbose",
        limit: Math.min(500, 8 * limit + 8) },
      AbortSignal.timeout(5000),
    );
  return {
    forces: events.filter((event) => event.key === "api/game/force"),
    replies: events.filter((event) => event.key === "api/actor/generated"),
    registrations: events.filter((event) => event.key === "api/game/register"),
    incoming: events.filter((event) =>
      event.key === "api/game/recv" && event.data?.msg?.command === "actions/force"),
  };
}

export function matchGaryEvents(turns, start, end, events) {
  const chronological = (a, b) => a.timestamp - b.timestamp;
  const forces = events.forces.filter(
    (e) =>
      e.timestamp >= start &&
      e.timestamp <= end &&
      (e.data?.game?.name ?? e.data?.game) === "Mario One Move",
  ).sort(chronological);
  const replies = events.replies.filter(
    (e) => e.timestamp >= start && e.timestamp <= end,
  ).sort(chronological);
  const matched = [];
  for (const t of turns) {
    const name = "maneuver_t" + t.turn;
    const request = forces.findLast(
      (e) => e.data.action_names?.includes(name) && e.data.state === t.prompt,
    );
    if (!request) continue;
    const next = forces.find((e) => e.timestamp > request.timestamp);
    const reply = replies.find((e) => {
      const call = e.data?.toolCall;
      if (
        e.timestamp < request.timestamp ||
        e.timestamp > (next?.timestamp ?? end) ||
        call?.name !== name
      )
        return false;
      let args = call.arguments;
      if (typeof args === "string") {
        try {
          args = JSON.parse(args);
        } catch {
          return false;
        }
      }
      return String(args?.data?.order ?? args?.order) === String(t.selectedNumber ?? t.order);
    });
    const usage = reply?.data?.metadata?.response?.usage;
    const inbound = (events.incoming ?? []).filter(e =>
      e.timestamp >= start && e.timestamp <= request.timestamp &&
      e.data.game?.id === request.data.game?.id &&
      e.data.msg.data.action_names?.includes(name) && e.data.msg.data.state === t.prompt
    ).sort(chronological).at(-1);
    const registration = (events.registrations ?? []).filter((e) =>
      e.timestamp >= start && e.timestamp <= request.timestamp &&
      e.data.game?.id === request.data.game?.id &&
      e.data.actions?.some((action) => action.name === name)
    ).sort(chronological).at(-1);
    matched.push({
      turn: t.turn,
      receivedAt: request.timestamp,
      ...(inbound && Number.isFinite(t.pauseEpochMs) && {
        pauseToIncomingMs: inbound.timestamp - t.pauseEpochMs,
        receiverHandlingMs: request.timestamp - inbound.timestamp,
      }),
      ...(registration && { registerToForceMs: request.timestamp - registration.timestamp }),
      ...(Number.isFinite(t.pauseEpochMs) && {
        pauseToReceiptMs: request.timestamp - t.pauseEpochMs,
      }),
      ...(usage && {
        promptTokens: usage.prompt_tokens,
        cachedTokens: usage.prompt_tokens_details?.cached_tokens,
        outputTokens: usage.completion_tokens,
        providerModel: reply.data.metadata.response.model,
      }),
    });
  }
  return matched;
}
