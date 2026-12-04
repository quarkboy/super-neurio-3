import { sha256Hex } from "../shared/hash.ts";
import { cart, RAM, ram } from "../smb3/memory.ts";
import { position, roomKey } from "./course-motor.ts";
import { stageCombat } from "./stage-combat.ts";

// Only terrain and capabilities affect this key. Enemy animation, Mario's
// subpixels and the frame counter change even when a player is stuck.
export function approachState(packet) {
  const r = ram(packet);
  const terrain = cart(packet).subarray(0, r[RAM.LEVEL_VERT_FLAG] ? 3840 : 6480);
  const boss = stageCombat(packet);
  const slots = r.subarray(RAM.OBJ_STATE, RAM.OBJ_STATE + 5);
  return [r[RAM.PLAYER_SUIT], Number(slots.includes(4)), slots.filter(s => s === 3).length,
    Number(!!(r[RAM.FLY_TIMER] || r[RAM.POW_RUN] === 127)), boss?.objective, boss?.phase,
    sha256Hex(terrain)].join("/");
}

function motionKind(move, masks) {
  const kind = (move.kind ?? "").toLowerCase();
  if (move.kick) return "kick";
  if (move.pickedUpShell) return "pick up a shell";
  if (move.stunnedNewShell) return "stomp a shell carrier";
  if (move.brokeBrick) return "break a brick";
  if (/door|pipe|enter/.test(kind)) return "enter";
  if (/swim|flap|fly|flight|duck|brake/.test(kind)) return kind.match(/swim|flap|fly|flight|duck|brake/)[0];
  if (masks.some(mask => mask & 1)) return "jump";
  if (masks.some(mask => mask & 192)) return "move";
  return masks.every(mask => mask === 0) ? "wait" : kind || "interact";
}

export function approachName(move, masks) {
  const direction = masks.find(mask => mask & 192);
  return motionKind(move, masks) + (direction & 128 ? " right" : direction & 64 ? " left" : "");
}

const near = (a, b, dx = 38, dy = 30) =>
  Math.abs(a.x - b.x) <= dx && Math.abs(a.feet - b.feet) <= dy;
const sameCamera = (a, b) =>
  Math.abs(a.camera - b.camera) < 32 && Math.abs(a.cameraY - b.cameraY) < 32;

export function untriedEntrance(room, pose, memory) {
  if (!memory) return null;
  const nearby = room.portals.filter(portal => portal.x >= pose.camera && portal.x < pose.camera + 256 &&
    Math.abs(portal.y - pose.feet) < 160 && !memory.visits(room.key, portal) &&
    !memory.isArrivalReturn?.(room.key,portal));
  const distance = portal => Math.hypot(portal.x - pose.x, portal.y - pose.feet);
  return nearby.sort((a, b) => distance(a) - distance(b))[0] ?? null;
}

function repeatEvidence(history, room, state, pos, menu) {
  const objective = menu.fixedRoute?.objectiveKey ?? menu.fixedRoute?.target;
  const local = row => row.approach?.state === state && row.room === room && near(row.from, pos) &&
    !(objective && row.approach.objective && objective !== row.approach.objective);
  const visits = history.filter(local);
  const lastSuccess = visits.findLastIndex(row => !row.approach.died && row.approach.progress);
  const unresolved = visits.slice(lastSuccess + 1);
  const deaths = unresolved.filter(row => row.approach.died);
  if (deaths.length >= 2 && new Set(deaths.map(row => row.attempt)).size >= 2)
    return {reason: "lost lives", rows: deaths.slice(-2), text: "Two lives ended after moves from near here"};

  // An acquired tool, opened passage or boss hit makes an earlier trip through
  // the same area productive. Start looking for a cycle again after that event.
  const recent = [];
  for (let i = history.length - 1; i >= 0 && recent.length < 48; i--) {
    const row = history[i];
    if (!row.approach || row.attempt !== menu.attempt || row.approach.progress) break;
    recent.unshift(row);
  }
  const retry = recent.at(-1);
  if (retry && local(retry) && retry.approach.endRoom === room && near(retry.from, retry.to, 15, 15) &&
      sameCamera(retry.from, pos)) {
    const previous = unresolved.findLast(row => row.attempt < menu.attempt && !row.approach.progress &&
      row.approach.name === retry.approach.name && row.approach.endRoom === room &&
      near(row.from, row.to, 15, 15) && near(row.from, retry.from, 16, 16) && near(row.to, retry.to, 16, 16));
    if (previous) return {reason: "repeated across lives", rows: [previous, retry],
      text: "On life " + previous.attempt + " and again this life, the same approach left you near this spot"};
  }
  const passages = recent.filter(row => local(row) && row.approach.endRoom !== room);
  const last = passages.at(-1);
  if (last) {
    const trips = passages.filter(row => row.approach.endRoom === last.approach.endRoom && near(row.from, last.from, 16, 24))
      .map(departure => {
        const transitions = [];
        for (const step of recent.slice(recent.indexOf(departure))) {
          if (step.approach.endRoom === step.room) continue;
          transitions.push(step);
          if (step.approach.endRoom === room) break;
        }
        return transitions;
      });
    const latest = trips.at(-1);
    const repeated = trips.filter(trip => trip.length === latest.length && trip.every((step,i) =>
      step.approach.endRoom === latest[i].approach.endRoom && near(step.from, latest[i].from, 24, 24)));
    if (latest.at(-1).approach.endRoom === room && repeated.length >= 2)
      return {reason: "repeat passage", rows: repeated.slice(-2).map(trip => trip[0]),
        text: "You took the same route through the rooms twice and returned here"};
  }
  const stationary = recent.slice(-3);
  if (stationary.length === 3 && near(stationary[0].from, pos, 15, 15) &&
      stationary.every(row => local(row) && row.approach.endRoom === room &&
      near(row.to, pos) && sameCamera(row.from, pos))) {
    return {reason: "same landing", rows: stationary, text: "Your last three moves stayed near the same landing"};
  }
  // Also catch a repeated out-and-back trip with substantial movement.
  const departures = recent.filter(row => local(row) && row.approach.endRoom === room && !near(row.to, pos, 64, 48));
  const away = departures.at(-1);
  if (away) {
    const repeats = departures.filter(row => near(row.to, away.to) && sameCamera(row.from, pos));
    if (repeats.length >= 2)
      return {reason: "repeated excursion", rows: repeats.slice(-2), text: "You went to the same landing twice and came back"};
  }
  return null;
}

export function loopChoices(menu, packet, history, ranked) {
  if (!history.length || !ranked.length) return null;
  // The spade games use a cursor or moving reels; Mario's unchanged world
  // coordinates are not evidence of a repeated landing.
  const tileset = Buffer.from(packet.ram, "base64")[0x70a];
  if ([0, 15, 16, 17].includes(tileset)) return null;
  const pos = position(packet), room = roomKey(packet);
  const trigger = repeatEvidence(history, room, approachState(packet), pos, menu);
  if (!trigger) return null;
  const attempts = trigger.rows.map(row => row.approach.name);
  const entrance = trigger.reason === "repeat passage" ? menu.untriedEntrance : null;
  const distance = point => Math.hypot(point.x - entrance.x, point.feet - entrance.y);
  const options = ranked.map(id => {
    const move = menu.byId.get(id), c = menu.considered[id], risk = menu.risks[id];
    const name = approachName(move, move.masks);
    const end = c?.end;
    const testedEnd = end && (risk || c.category !== "unknown") ? end : null;
    // Two jumps with different button timings can still land on the same block.
    const consequence = risk?.objectives ? "reward" : risk?.boss_hits ? "boss hit" :
      move.kick || move.pickedUpShell || move.stunnedNewShell || move.brokeBrick || name.startsWith("enter")
        ? name : null;
    const repeated = trigger.rows.some(row => row.approach.name === name &&
      (!testedEnd || near(testedEnd, row.to, 32, 24)));
    return {id, name, end: testedEnd, consequence, repeated,
      towardEntrance: Boolean(entrance && testedEnd && distance(testedEnd) + 8 < distance(pos)),
      costly: Boolean(risk && (risk.survived < risk.samples || risk.damaged > 0)),
      danger: c?.category === "danger" || risk?.survived === 0};
  });
  const safe = options.filter(o => !o.danger);
  const pool = safe.length ? safe : options;
  const sorted = pool.toSorted((a,b) => Number(b.id === menu.gatePickup) - Number(a.id === menu.gatePickup) || Number(a.costly) - Number(b.costly) ||
    Number(a.repeated) - Number(b.repeated) || Number(b.towardEntrance) - Number(a.towardEntrance));
  const choices = [];
  for (const o of sorted) {
    if (choices.some(other => o.consequence === other.consequence &&
        (o.end && other.end ? near(o.end, other.end, 32, 24) : o.name === other.name))) continue;
    choices.push(o);
    if (choices.length === 3) break;
  }
  const best = choices[0];
  const suggestion = best.danger ? "Every available move carries danger." :
    "Try " + best.id + " (" + best.name + ")" + (best.end ? " toward (" + best.end.x + ", " + best.end.feet + ")" : "") + ".";
  return {reason: trigger.reason, turns: trigger.rows.map(r => r.turn), attempts,
    hint: [trigger.text + " (" + [...new Set(attempts)].join(", ") + ").", menu.prerequisiteHint ||
      (entrance && "The " + entrance.name + " at (" + entrance.x + ", " + entrance.y + ") is untried."), suggestion].filter(Boolean).join(" "),
    ids: choices.map(o => o.id)};
}
