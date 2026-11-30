import { createHash } from "node:crypto";

export function forecastStateHash(packet) {
  return createHash("sha256").update(packet.ram).update(packet.cart).digest("hex");
}

export function witnessedEscape(f) {
  if (!f.follow?.masks?.length) return undefined;
  return {...f.follow, origin:forecastStateHash(f)};
}

export function witnessedRelease(f, samples = f.rng?.samples) {
  const end = f.neutral_handoff;
  if (!end || f.neutral_frames !== 120 || f.neutral_damage || f.neutral_death ||
      samples !== 1 || (f.rng && (f.rng.samples !== 1 || f.rng.survived !== 1 || f.rng.damaged))) return undefined;
  return {release:true, masks:Array(end.frames).fill(0), origin:forecastStateHash(f),
    x:end.x, ...(end.grounded && {landing_feet:end.feet})};
}

export function trappedHandoff(f) {
  return Boolean((f.neutral_death || f.neutral_damage) && !f.follow?.masks?.length);
}

// Search earlier points on an already surveyed approach. Every option and its
// continuation refer to the same fork. Never inherit a pickup or goal credit
// from the discarded tail of the original move.
export async function earlierHandoffs(host, moves, samples, {
  targetX, known, sameRoom,
}: {targetX?:number, known?:{minX:number,maxX:number}, sameRoom?:(forecast)=>boolean} = {}) {
  const prefixes = new Map();
  for (const move of moves) {
    if (move.kick || move.targetVx != null || move.masks.some(mask => mask & 48)) continue;
    for (const back of [12, 24, 36, 48, 64]) {
      const length = move.masks.length - back;
      if (length < 6) continue;
      const masks = move.masks.slice(0, length);
      const key = masks.join(",");
      if (!prefixes.has(key)) prefixes.set(key, { masks, back });
    }
  }
  const candidates = [...prefixes.values()];
  if (!candidates.length) return [];
  const request = masks => ({masks, jump:false, rng_samples:samples, skip_onward:true});
  const eligible = (f,c) => f.frames === c.masks.length && f.rng.survived === samples &&
    !f.rng.damaged && !f.card && (!sameRoom || sameRoom(f));
  // A handful of prefixes already fit in one parallel dispatch.
  const precheck = candidates.length > 4;
  const endpoints = precheck && await host.next({op:"probe_course", summarize_rng:true,
    endpoints:"retain", moves:candidates.map(c => request(c.masks))});
  const viable = precheck ? endpoints.forecasts.flatMap((f,i) => {
    const c = candidates[i];
    if (!eligible(f,c)) return [];
    const [x,y] = f.path.at(-1);
    return [{...c,x,y,grounded:f.rng.grounded === samples}];
  }) : candidates.sort((a,b) => a.back-b.back);
  const distance = c => targetX == null ? 0 : Math.abs(c.x-targetX);
  if (precheck) viable.sort((a,b) => Number(b.grounded)-Number(a.grounded) ||
    distance(a)-distance(b) || a.back-b.back);
  const choices = [];
  const near = (a,b) => Math.abs(a.x-b.x) < 16 && Math.abs(a.y-b.y) < 12;
  let widen = !precheck;
  while (viable.length && choices.length < 2) {
    // Test distinct landing sites together. Keep nearby alternatives available
    // until one actually produces a safe continuation. If a wave finds no
    // escape, check its remaining alternatives in parallel.
    const group = [];
    if (viable.length <= 3) widen = true;
    for (let i = 0; i < viable.length && (widen || group.length < 3);) {
      const candidate = viable[i];
      if (choices.some(c => near(c,candidate))) viable.splice(i,1);
      else if (!widen && group.some(c => near(c,candidate))) i++;
      else {
        group.push(candidate);
        viable.splice(i,1);
      }
    }
    if (!group.length) break;
    // Clustered landings commonly all fail together. Use the idle lanes for
    // adjacent variants before waiting for another round trip.
    if (group.length < 3 && viable.length) {
      group.push(...viable.splice(0));
      widen = true;
    }
    const { forecasts } = await host.next({
      op: "probe_course", summarize_rng: true, ...(precheck && {endpoints:"reuse"}),
      moves: group.map(({ masks }) => ({
        ...request(masks), known_landing_x:!widen && known ? [known.minX,known.maxX] : undefined,
        check_next: true, immediate_evasion: true, scroll_window: true, prune_resting: true,
      })),
    });
    const previousCount = choices.length;
    for (const [j, f] of forecasts.entries()) {
      const { masks } = group[j];
      if (!eligible(f,group[j])) continue;
      const follow = witnessedEscape(f) ?? witnessedRelease(f) ?? (f.neutral_safe ? { masks: Array(12).fill(0) } : null);
      if (!follow) continue;
      const [x, y] = f.path.at(-1);
      if (choices.some(c => near(c,{x,y}))) continue;
      const direction = masks.find(mask => mask & 192);
      const kind = (masks.some(mask => mask & 1) ? "Jump" : direction ? "Move" : "Wait") +
        (direction ? (direction & 128 ? " right" : " left") : "") + " and pause early";
      choices.push({ move: { kind, masks, follow, risk: "tested continuation", text: kind }, forecast: f, x, y });
      if (choices.length === 2) break;
    }
    widen = choices.length === previousCount;
  }
  return choices;
}
