import { createHash } from "node:crypto";
import { trappedHandoff, witnessedEscape, witnessedRelease } from "../service/handoff-safety.ts";
import {
  atSuspendedDoor,
  bossObjective,
  courseRngSamples,
  evasiveJumps,
  fixedRoom,
  overheadPipeInputs,
  position,
  roomKey,
  standingDeckLabel,
  spadeMoves,
  swimManeuvers,
  verticalStageRoom,
} from "../service/course-motor.ts";
import { forcedScroll, observe, terrainCell } from "../service/smb3.ts";
import { dryLanding, inQuicksand, sandEscapes } from "../service/quicksand.ts";
import { stageCombat } from "../service/stage-combat.ts";
import { rankedStageTargets } from "../service/stage-routes.ts";
import { gatePickupCheck, reachableShell, shellGateKey } from "./course-sectors.ts";
import {brickGoal, levelGoal, roomGoals, routePointVisible, scrollAdvance, scrollRouteGoal, stepGoal, progressRating, takeoffGain, targetExitCount, verifiedGoalExit} from "./course-goals.ts";
import { loopChoices, untriedEntrance } from "../service/course-loop.ts";
import { directStomp, recommendStomp } from "./boss-setups.ts";

const isCombatStage = (stageId) =>
  /-fort-|-airship$|bro-|-treasure-ship$|-bowser$/.test(stageId);
export function courseMenuRevision(stageId, compact) {
  return compact && isCombatStage(stageId) ? 30 : 28;
}

const labels = {
  objective: 0,
  safe: 1,
  predicted: 2,
  airborne: 3,
  unknown: 4,
  danger: 5,
};
export function rankMenu(v) {
  const rec =
    v.recommended ?? /explorer recommends (\w+)/i.exec(v.courseContext)?.[1];
  const coords = [...v.screenGoal.matchAll(/\((-?\d+),\s*(-?\d+)\)/g)];
  const goal = v.screenGoal.includes("via the platform")
    ? coords.at(-1)
    : coords[0];
  const dist = (id) => {
    const end = v.considered[id]?.end;
    return end && goal
      ? Math.hypot(end.x - Number(goal[1]), end.feet - Number(goal[2]))
      : 0;
  };
  const ids = Object.keys(v.orders);
  const viable = ids.filter(id => !v.byId.get(id)?.strandedLanding && v.risks?.[id]?.survived !== 0);
  return (viable.length ? viable : ids).sort(
    (a, b) =>
      Number(b === rec) - Number(a === rec) ||
      (v.considered[b]?.stompSetup?.hits ?? 0) - (v.considered[a]?.stompSetup?.hits ?? 0) ||
      (labels[v.considered[a]?.category] ?? 4) -
        (labels[v.considered[b]?.category] ?? 4) ||
      dist(a) - dist(b),
  );
}
export function applyLoopGuidance(v, packet, history) {
  if (v.stompChoice && v.byId.has(v.stompChoice)) return;
  const ranked = rankMenu(v);
  if (v.shortGoal?.kind === "exit" && ranked.some(id => verifiedGoalExit(v.considered[id],v.risks[id]))) return;
  const guide = loopChoices(v, packet, history, ranked);
  if (!guide) return;
  const escape = ranked.find(id=>v.byId.get(id)?.continuation && v.considered[id]?.category !== "danger");
  if (escape && !guide.ids.includes(escape)) guide.ids.push(escape);
  v.loopGuidance = guide;
  v.recommended = guide.ids[0];
  v.courseContext = v.courseContext.split("\n")
    .filter(line => !/explorer recommends/i.test(line)).concat(guide.hint).join("\n");
  const select = object => Object.fromEntries(guide.ids.filter(id => Object.hasOwn(object, id)).map(id => [id, object[id]]));
  v.orders = select(v.orders);
  v.considered = select(v.considered);
  v.risks = select(v.risks);
  v.byId = new Map(guide.ids.map(id => [id, v.byId.get(id)]));
}
function verifiedScrollMove(v, id) {
  const c = v.considered[id], r = v.risks[id];
  if (!c || c.category === "danger" || v.byId.get(id).strandedLanding) return false;
  if (c.matchedWitness && !r) return true;
  return r?.samples > 0 && r.survived === r.samples && !r.damaged &&
    (c.footingChecked || c.reactionLanding || v.scrollPoint?.label === "open water" ||
      (c.replayedLanding && !c.neutralDeath && !c.neutralDamage) || c.transition || r.objectives);
}
function framesUntilHazard(candidate) {
  return Math.min(candidate.neutralDeath ?? Infinity, candidate.neutralDamage ?? Infinity);
}
export function presentMenu(v, p, _legacyNotes, compact, stageId = "", history = []) {
  const pos = position(p);
  const scroll = Buffer.from(p.ram,"base64")[0x580] ? observe(p) : null;
  const rightRoom = scroll?.rightScrollRoom;
  const survivingScroll = forcedScroll(p);
  let scrollRanked;
  if (survivingScroll) {
    v.roomGoal = "Survive until the scrolling stops.";
    v.shortGoal = scrollRouteGoal(v.scrollPoint,pos);
    v.screenGoal = v.shortGoal.text;
    v.courseContext = v.screenGoal;
    v.loopGuidance = undefined;
    const key = roomKey(p);
    const loss = history.findLast(row => {
      if (!row.approach?.died || row.room !== key || row.attempt >= v.attempt) return false;
      const at = row.approach.fallOrigin ?? row.from;
      return row === history.at(-1) || (Math.abs(at.x-pos.x) <= 96 && Math.abs(at.feet-pos.feet) <= 80);
    });
    if (loss) {
      const at = loss.approach.fallOrigin;
      v.scrollHint = at ? `Life ${loss.attempt}: ${at.action} at (${at.x},${at.feet}) before falling.` :
        `Life ${loss.attempt}: ${loss.approach.name} from (${loss.from.x},${loss.from.feet}) ended in death.`;
    }
    v.airborne = !scroll.grounded;
    if (v.scrollHint) v.courseContext += "\n" + v.scrollHint;
    v.noSuggestion = false;
    const ids = rankMenu(v);
    const plausible = ids.filter(id => v.considered[id]?.category !== "danger");
    const verified = plausible.filter(id => verifiedScrollMove(v,id));
    if (verified.length) {
      // Compare future screen positions with the camera at each candidate's
      // arrival. Extra world X can be entirely due to the scrolling clamp.
      const score = id => {
        const c = v.considered[id];
        if (c.matchedWitness && !v.risks[id]) return 80;
        const screenX = c.end.x - c.camera;
        const objective = c.transition || v.risks[id]?.objectives || c.forwardDeparture || (id === "route" && v.byId.get(id).kind === "cross moving platforms");
        const recovered = c.replayedLanding && (!v.byId.get(id).witness?.release || v.airborne);
        // Prefer a landing that leaves time to choose again. A tested escape
        // can still be the only way through, including on a sinking platform.
        const hazardAt = framesUntilHazard(c);
        // Swimming, letting go of the buttons always ends badly before long: Mario
        // sinks onto something. Only a very short margin counts against a move there.
        const swimming = v.scrollPoint?.label === "open water";
        const urgent = hazardAt < (swimming ? 10 : 18) ? 160 : 0;
        const reactionCost = urgent + Math.max(0,(swimming ? 24 : 48)-hazardAt);
        let waitScore = 0;
        if (v.shortGoal.kind === "scroll-wait") {
          // Stay on a viable launch platform until the target is revealed.
          // If it gives way, prefer another supported landing near the target.
          const g = v.scrollPoint;
          const distance = p => Number.isFinite(g.launchX) ? Math.abs(p.x-g.launchX) : Math.hypot(p.x-g.x,p.feet-g.y);
          const safeRest = c.supported && !Number.isFinite(hazardAt);
          waitScore = Math.max(-96,Math.min(96,distance(pos)-distance(c.end))) +
            (safeRest ? 80 : 0) + (safeRest && v.byId.get(id).masks.every(mask=>mask===0) ? 160 : 0);
        }
        const routeGain = scrollAdvance(v.shortGoal,pos,c);
        const reaches = v.shortGoal.kind === "scroll-platform" &&
          progressRating(v.shortGoal,pos,c,v.byId.get(id),v.risks[id]) === "reaches route point";
        // Directly below a higher deck, the useful first move can lead
        // away from the landing and toward the graph's takeoff position.
        const setupGain = takeoffGain(v.shortGoal,pos,c);
        // Swimming, anywhere in the water is as good as footing.
        const wet = v.scrollPoint?.label === "open water";
        // In water there is no landing to get back to and a longer move earns nothing
        // by itself: what counts is headway along the swim route.
        return (objective ? 400 : 0) + (recovered && !wet ? 100 : 0) + (c.supported || wet ? 70 : 0) +
          waitScore + Math.max(-160,Math.min(160,2*routeGain)) + (reaches ? 100 : 0) +
          (setupGain > 4 && !reaches ? 75 + Math.min(32,setupGain) : 0) +
          (wet ? 0 : Math.min(64,c.camera-pos.camera)) - Math.max(0,screenX-144) - reactionCost;
      };
      verified.sort((a,b)=>score(b)-score(a));
    }
    v.noSuggestion = verified.length === 0;
    const coast = v.considered.scrollWait;
    if (coast?.pauseFrame && !coast.supported && !v.airborne)
      v.coastWarning = `Releasing buttons carries Mario off the edge in ${coast.pauseFrame}f.`;
    v.footing = v.airborne ? `Airborne, vy ${scroll.vy}.` : `Standing on ${standingDeckLabel(p) ?? "ground"}.`;
    v.courseContext = [v.courseContext,v.footing,v.coastWarning].filter(Boolean).join("\n");
    const remaining = plausible.length ? plausible : ids;
    // A witnessed drop is useful evidence even before an escape search finishes.
    const hazardRank = id => {
      const c = v.considered[id];
      if (c.supported && c.groundedWait >= 18) return 0;
      if (c.neutralDeath || c.neutralDamage) return 3;
      return c.endpointChecked ? 1 : 2;
    };
    remaining.sort((a,b) => hazardRank(a)-hazardRank(b));
    scrollRanked = [...new Set([...verified, ...remaining])];
    for (const id of Object.keys(v.considered)) {
      const m = v.byId.get(id), c = v.considered[id];
      if (!v.scrolling && !c.footingChecked && !c.transition && !m.continuation && !m.kick &&
          !m.masks.some(mask=>mask & 48)) m.pauseOnFooting = true;
      v.considered[id].goalRating = progressRating(v.shortGoal,pos,v.considered[id],v.byId.get(id),v.risks[id]);
    }
  }
  const sinking = inQuicksand(Buffer.from(p.ram,"base64"));
  let sandRanked;
  if (sinking) {
    v.loopGuidance = undefined;
    const goalX = v.shortGoal?.target?.x ?? v.gx ?? pos.x;
    const ids = rankMenu(v);
    const exits = ids.filter(id => v.byId.get(id).dryLanding && !v.byId.get(id).strandedLanding)
      .sort((a,b)=>Math.abs(v.considered[a].end.x-goalX)-Math.abs(v.considered[b].end.x-goalX));
    sandRanked = [...new Set([...exits,...ids])];
    const landing = exits.length ? v.considered[exits[0]].end : undefined;
    v.screenGoal = landing ? `Escape the quicksand to firm ground at (${landing.x}, ${landing.feet}).` :
      "Escape the quicksand.";
    v.shortGoal = stepGoal(v.screenGoal,"quicksand",landing);
    v.courseContext = v.screenGoal;
    v.noSuggestion = !exits.length;
    for (const id of ids) {
      const c = v.considered[id];
      c.goalRating = exits.includes(id) ? "tested dry landing" :
        c.category === "danger" ? "danger" : "dry landing unverified";
    }
  }
  const encounter = isCombatStage(stageId) ? stageCombat(p) : null;
  if (encounter?.stompable && !v.stompChoice && !survivingScroll && !sinking) {
    const attack = directStomp(v, v.recommended);
    if (attack) recommendStomp(v,attack);
  }
  if (history.length && !survivingScroll && !sinking) applyLoopGuidance(v, p, history);
  const ranked = sandRanked ?? scrollRanked ?? v.loopGuidance?.ids ?? rankMenu(v);
  const keep = new Set(ranked.slice(0, 5));
  if (survivingScroll) {
    const jump = !v.airborne && ranked.includes("jump") ? "jump" :
      ranked.find(id => v.byId.get(id).masks.some(mask => mask & 1));
    if (jump) keep.add(jump);
    if (ranked.includes("scrollWait") && v.considered.scrollWait.endpointChecked) keep.add("scrollWait");
  }
  const escape = ranked.find(id=>v.byId.get(id)?.continuation && v.considered[id]?.category !== "danger");
  if (escape) keep.add(escape);
  if (encounter) {
    for (const objective of ["objectives", "boss_hits"]) {
      let best,
        probability = 0;
      for (const id of ranked) {
        const r = v.risks[id];
        if (r?.survived && r[objective] / r.samples > probability) {
          probability = r[objective] / r.samples;
          best = id;
        }
      }
      if (best) keep.add(best);
    }
  }
  const family = (id) => {
    const kind = String(v.byId.get(id).kind ?? id).toLowerCase();
    const m = v.byId.get(id);
    if (m.brokeBrick || m.stunnedNewShell || m.pickedUpShell)
      return "prerequisite";
    if (/shell|enter|flight|swim|evad|immediately|wait/.test(kind))
      return kind.split(" ").slice(0, 2).join(" ");
    return kind.split(" ")[0];
  };
  const families = new Set([...keep].map(family));
  for (const id of ranked)
    if (
      keep.size < 9 &&
      !families.has(family(id)) &&
      v.considered[id]?.category !== "danger"
    ) {
      keep.add(id);
      families.add(family(id));
    }
  for (const id of ranked) if (keep.size < 10) keep.add(id);
  v.compactChoices = keep;
  v.shortlistRevision = courseMenuRevision(stageId, true);
  const ids = compact ? ranked.filter((id) => keep.has(id)) : ranked;
  v.ranked = ids;
  v.recommended = v.noSuggestion ? undefined : ids[0];
  const orders = {},
    considered = {},
    risks = {};
  for (const id of ids) {
    const c = v.considered[id],
      r = v.risks[id],
      m = v.byId.get(id);
    let description = v.orders[id];
    if (compact && r && c?.end) {
      const flags = [
        m.brokeBrick ? "brick opened" : "",
        m.pickedUpShell ? "shell acquired" : "",
        m.stunnedNewShell ? "shell stunned" : "",
        m.strandedLanding ? "trapped" : "",
        m.risk || "",
        r.survived && m.follow?.masks?.length && !m.follow.release ? "escape available" : "",
        r.boss_hits
          ? encounter
            ? `hit ${r.boss_hits}/${r.samples}`
            : "boss hit"
          : "",
        r.objectives
          ? encounter
            ? `reward ${r.objectives}/${r.samples}`
            : "reward"
          : "",
        r.survived < r.samples || (encounter && r.samples > 1)
          ? `survive ${r.survived}/${r.samples}`
          : "",
        r.damaged ? `damage ${r.damaged}/${r.samples}` : "",
      ];
      const category = encounter?.stompable && c.category === "safe" && r.survived < r.samples
        ? "death possible" : c.category;
      const info = [...new Set([category, ...flags].filter(Boolean))];
      description = `${m.kind || id} → (${c.end.x},${c.end.feet}), ${m.masks.length}f · ${info.join(", ")}`;
    }
    orders[id] = description;
    considered[id] = c;
    if (r) risks[id] = r;
  }
  Object.assign(v, { orders, considered, risks });
  v.byId = new Map(ids.map((id) => [id, v.byId.get(id)]));
  v.courseContext = v.courseContext
    .split("\n")
    .filter((s) => !s.startsWith("Your notes for this room:"))
    .join("\n");
  if (!v.noSuggestion && !/explorer recommends/i.test(v.courseContext))
    v.courseContext += "\nThe explorer recommends " + ids[0] + ".";
  if (compact) {
    const actors = v.scene?.match(/Actors: (.*?)(?:\. |$)/)?.[1];
    const links = v.courseContext
      .split("\n")
      .find((s) => s.startsWith("Observed entrances:"));
    const ram = Buffer.from(p.ram, "base64");
    const suit =
      ["small", "big", "fire", "raccoon", "frog", "tanooki", "hammer"][
        ram[0xed]
      ] ?? "transformed";
    const loss = v.courseContext
      .split("\n")
      .find((s) => s.startsWith("Recent lost lives:"))
      ?.split("ended in death at ")
      .at(-1);
    const boss = encounter && bossObjective(p);
    const target =
      encounter && `${encounter.objective} at (${encounter.x},${encounter.y}).`;
    const hits =
      boss &&
      ["boom", "koopaling"].includes(boss.kind) &&
      !boss.orb &&
      !boss.wand
        ? `${boss.name}: ${Math.min(boss.hits, 3)}/3 stomps.`
        : null;
    const fightHint =
      encounter?.name === "Treasure encounter" &&
      encounter.objective.startsWith("Defeat")
        ? "Stomp the Bro or bump its supporting block from below."
        : null;
    v.shortContext = [
      v.aim,
      `Life ${v.attempt}. ${suit} Mario (${pos.x},${pos.feet}) vx ${pos.vx}.`,
      rightRoom != null ? `Camera x=${pos.camera}. ${rightRoom}px to the right screen limit; holding right there only keeps up with the scroll.` : null,
      v.footing,
      v.coastWarning,
      v.scrollHint,
      history.at(-1)?.pickups?.join(" "),
      ram.subarray(0x661, 0x666).includes(4) ? "Carrying shell." : null,
      actors && !actors.startsWith("none") ? "Actors: " + actors : null,
      v.screenGoal === encounter?.objective ? null : v.screenGoal,
      target,
      hits,
      fightHint,
      v.loopGuidance?.hint,
      !v.noSuggestion && "Suggested " + ids[0],
      links,
      loss ? "Last death " + loss : null,
    ]
      .filter(Boolean)
      .join("\n");
  }
  return v;
}

// These rooms use a cursor or an item interaction rather than a platform path.
export function bonusMenu(session, stage) {
  if (stage.category !== "bonus") return null;
  const p = session.packet,
    r = Buffer.from(p.ram, "base64");
  const pos = position(p),
    motions = [];
  let goal, suggested;
  if (stage.id.includes("spade") && [15, 16, 17].includes(r[0x70a])) {
    const memory = stage.id.includes("n-spade");
    for (const move of spadeMoves(memory ? 2 : 0)) {
      // The NES ignores flips during cursor travel and the card animation.
      motions.push(
        memory
          ? { ...move, masks: [...move.masks, ...Array(60).fill(0)] }
          : move,
      );
    }
    const index = r[0x428];
    goal = memory
      ? `Match card pairs. Cursor at row ${1 + Math.floor(index / 6)}, column ${1 + (index % 6)}. ${r[0x435] === 255 ? "Final animation." : r[0x435] + 1 + " attempts left."}`
      : "Match three picture rows. Press A to stop each moving row.";
    suggested = memory
      ? session.history.at(-1)?.order === "flip"
        ? index % 6 === 5
          ? "down"
          : "right"
        : "flip"
      : "press_a_now";
  } else if (stage.id.includes("house") && r[0x70a] === 7) {
    goal = "Walk to a chest, press B to open it, and collect the item.";
    for (const [id, dir] of [
      ["right", 128],
      ["left", 64],
      ["open", 0],
    ]) {
      const kind = dir
        ? "Walk " + id + " and press B at chests"
        : "Press B at this chest";
      motions.push({
        id,
        kind,
        text: kind,
        masks: Array.from(
          { length: 72 },
          (_, i) => dir | (i % 8 === 4 ? 2 : 0),
        ),
      });
    }
    motions.push({
      id: "wait",
      kind: "Wait for Toad or the prize",
      text: "Wait for Toad or the prize",
      masks: Array(100).fill(0),
    });
    suggested = pos.x < 155 ? "right" : "left";
  } else return null;
  // List the suggestion first, as every other menu does.
  motions.sort((a, b) => Number(b.id === suggested) - Number(a.id === suggested));
  const byId = new Map(motions.map((m) => [m.id, m]));
  return {
    turn: session.history.length + 1,
    attempt: session.attempt,
    hash: createHash("sha256").update(p.ram).update(p.cart).digest("hex"),
    aim: levelGoal(stage), roomGoal: levelGoal(stage), roomKey: roomKey(p),
    from: pos, shortGoal: stepGoal(goal,"bonus"),
    screenGoal: goal,
    scene: goal,
    courseContext: goal,
    recommended: suggested,
    byId,
    orders: Object.fromEntries(motions.map((m) => [m.id, m.text])),
    considered: Object.fromEntries(
      motions.map((m) => [
        m.id,
        { kind: m.kind, category: "unknown", path: [], end: pos },
      ]),
    ),
    risks: {},
    candidateCount: 0,
    routeSearchMs: 0,
    sectorMs: 0,
    preparationMs: 0,
  };
}

// Offer urgent inputs first so a usable menu exists at every deadline.
export function quickMenu(session, stage, prior) {
  const bonus = bonusMenu(session, stage);
  if (bonus) return bonus;
  const p = session.packet,
    r = Buffer.from(p.ram, "base64"),
    pos = position(p),
    room = r[0x3ef] ? verticalStageRoom(p) : fixedRoom(p),
    boss = stageCombat(p);
  const planning = session.planningState?.();
  const memory = planning?.seen?.entrances;
  const sameVisit = prior?.room === room.key && !prior.respawned &&
    (prior.entry == null || prior.entry === planning?.seen?.roomEntry);
  const hash = createHash("sha256").update(p.ram).update(p.cart).digest("hex");
  let cached = sameVisit && prior.order === "route"
    ? planning.advisor.cachedStep(p, room, hash)
    : null;
  if (cached && (boss ? cached.target.name !== boss.objective : cached.target.kind === "combat")) cached = null;
  if (cached?.move.masks.some(mask => mask & 16) && atSuspendedDoor(p, true)) cached = null;
  let fixedRoute = sameVisit ? prior.fixedRoute : null;
  let source = null, barrierGoal = null, roomTarget = room.goal, checkPickup;
  const scrolling = forcedScroll(p);
  const scrollPoint = scrolling && planning?.sectors ? planning.sectors.scrollPoint(
    planning.sectors.observe(p,room), pos,r,planning.seen,
    !prior?.respawned && prior?.room === room.key ? prior.shortGoal?.target : null) : null;
  if (!boss && planning?.sectors && !room.autoscroll && !room.movingPlatforms && !r[0x575]) {
    const { sectors, seen } = planning;
    const state = sectors?.observe(p, room),
      held = r.subarray(0x661, 0x666).includes(4);
    const route =
      state &&
      sectors.route(
        state,
        pos,
        r[0xed],
        held,
        seen.entrances,
        !!(r[0x56e] || r[0x3dd] === 127),
      );
    fixedRoute = null;
    if (route) {
      roomTarget = route;
      barrierGoal = brickGoal(route.path.first,state.graph,held);
      const gateKey = shellGateKey(room.key, route.path.gate);
      if (!held && (route.path.first?.shell || (gateKey && planning.seekingShellGate === gateKey)))
        source = reachableShell(seen.shellSources(roomKey(p), pos), pos, state.graph, r[0xed],
          !!(r[0x56e] || r[0x3dd] === 127), route.path.gate, planning.previousSource);
      const needShell = gateKey && !held && (planning.seekingShellGate === gateKey || Math.abs(route.path.gate.fromX-pos.x)<320);
      if (needShell) checkPickup = gatePickupCheck(state.graph,route.path.gate,r[0xed],room.key,seen);
      const path = source?.path ?? route.path;
      fixedRoute = {
        objectiveKey: needShell ? gateKey + "/" + (path.first?.to ?? path.goal) : undefined,
        target: source ? "shell source" : route.name,
        x: source?.x ?? route.x,
        y: source?.feet ?? route.y,
        next: source ? source.path.first : route.path.first,
      };
    }
  }
  if (!boss && !fixedRoute && roomTarget && memory?.isArrivalReturn(room.key,roomTarget))
    roomTarget = rankedStageTargets(room,Buffer.from(p.cart,"base64"),pos,memory)[0] ?? roomTarget;
  const target = boss ?? roomTarget;
  const priorGoal =
    fixedRoute?.next ??
    (fixedRoute ? { x: fixedRoute.x, y: fixedRoute.y } : null);
  const gx = scrollPoint?.x ?? priorGoal?.x ?? target?.x ?? pos.x + 192,
    gy = scrollPoint?.y ?? priorGoal?.y ?? target?.y ?? pos.feet;
  const dir = gx + 6 < pos.x ? 64 : 128,
    other = dir === 128 ? 64 : 128;
  const byId = new Map(),
    orders = {},
    considered = {},
    risks = {};
  function add(id, kind, masks) {
    byId.set(id, { kind, masks });
    orders[id] = kind + " · " + masks.length + "f · unchecked";
    considered[id] = { kind, category: "unknown", path: [], end: pos };
  }
  for (const move of sandEscapes(r)) add(move.id,move.kind,move.masks);
  const hold = (n, m) => Array(n).fill(m);
  if (cached) {
    const move = cached.move;
    add("route", move.name, move.masks);
    byId.get("route").kick = move.kick;
    considered.route = { kind: move.name, category: "objective", path: [], end: move.end, rehearsed:true };
    orders.route = move.name + " to (" + move.end.x + ", " + move.end.feet + ") · rehearsed route · RNG unchecked";
  }
  const observation = observe(p);
  if (scrolling) {
    if (!r[0xd8]) {
      const release = r[0x17] & 128 ? [dir | 2] : [];
      if (Number.isFinite(scrollPoint?.launchX) && scrollPoint.y < pos.feet-16 && routePointVisible(scrollPoint,pos)) {
        const dx = scrollPoint.launchX-pos.x;
        if (Math.abs(dx) > 4 && Math.abs(dx) <= 96) {
          const setup = dx < 0 ? 64 : 128;
          const jump = scrollPoint.x >= scrollPoint.launchX ? 128 : 64;
          const walk = Math.min(40,Math.ceil(Math.sqrt(2*Math.abs(dx)/0.08)));
          add("launchJump","Line up the takeoff, then jump " + (jump === 128 ? "right" : "left"),
            [...hold(walk,setup | 2), ...hold(36,jump | 3), ...hold(46,jump | 2)]);
          byId.get("launchJump").pauseOnFooting = true;
          // A takeoff behind Mario: go back at a walk, turn, then jump.
          if (setup !== jump) for (const back of [-8, 0, 8]) {
            const id = "launchTurn" + (back + 8);
            add(id,"Go back to the takeoff, then jump " + (jump === 128 ? "right" : "left"),
              [...hold(Math.max(6,Math.ceil(Math.abs(dx)/1.4)+back),setup), ...hold(10,jump), ...hold(34,jump | 1), ...hold(30,jump)]);
            byId.get(id).pauseOnFooting = true;
            // At a run, which carries him over a one-tile gap on the way back.
            add(id+"run","Run back to the takeoff, then jump " + (jump === 128 ? "right" : "left"),
              [...hold(Math.max(6,Math.ceil(Math.abs(dx)/2.4)+back),setup | 2), ...hold(14,jump | 2), ...hold(34,jump | 3), ...hold(30,jump | 2)]);
            byId.get(id+"run").pauseOnFooting = true;
          }
        }
      }
      // A ledge more than a standing jump above needs speed. Pinned against
      // its wall, Mario has to back off first to get any.
      if (scrollPoint && scrollPoint.y < pos.feet-56 && routePointVisible(scrollPoint,pos)) {
        for (const back of [14, 24]) {
          add("runUp"+back, "Back up, then take a running jump " + (dir === 128 ? "right" : "left"),
            [...hold(back,other | 2), ...hold(back+8,dir | 2), ...hold(36,dir | 3), ...hold(40,dir | 2)]);
          byId.get("runUp"+back).pauseOnFooting = true;
        }
      }
      add("jump", "Jump " + (dir === 128 ? "right" : "left"), [...release, ...hold(38-release.length,dir | 3)]);
      add("jumpBrake", "Jump " + (dir === 128 ? "right, then steer left" : "left, then steer right"),
        [...release, ...hold(22,dir | 3), ...hold(66,other)]);
      add("jumpLand","Jump " + (dir === 128 ? "right" : "left") + " and steer through landing",
        [...release, ...hold(38,dir | 3), ...hold(50,dir | 2)]);
      add("hopLand","Hop " + (dir === 128 ? "right" : "left") + " and coast to landing",
        [...release, ...hold(10,dir | 3), ...hold(72,0)]);
      add("scrollWait",pos.vx ? "Release buttons and coast" : "Wait for the scroll",hold(24,0));
      add("wait120","Coast while the screen scrolls",hold(120,0));
      add("wait60","Coast while the screen scrolls",hold(60,0));
    }
    add("coast4","Release buttons briefly",hold(4,0));
    add("left4","Steer left briefly",hold(4,64));
    add("right4","Steer right briefly",hold(4,128));
  }
  const rightRoom = r[0x580] ? observation.rightScrollRoom : undefined;
  if (rightRoom != null && rightRoom < 64 && !r[0xd8]) {
    add("scrollWait",pos.vx ? "Release buttons and coast" : "Wait for more of the platform to appear",hold(24,0));
    add("scrollBrake","Brake left before the screen edge",hold(8,64));
  }
  for (const [i, m] of evasiveJumps(r).entries())
    add("evade" + i, m.kind, m.masks);
  if (checkPickup && source?.visible && source.stunned) {
    const direction = source.x >= pos.x ? 128 : 64;
    add("pickup","Run " + (direction === 128 ? "right" : "left") + " holding B for the shell",hold(48,direction|2));
  }
  if (
    session.continuation?.length &&
    !session.continuation.some((mask) => mask & 16)
  ) {
    add(
      "follow",
      session.continuationEvidence?.stomp ? "Take the planned stomp jump" : "Continue the rehearsed escape",
      session.continuation.slice(0, 180),
    );
    byId.get("follow").continuation = true;
    byId.get("follow").witness = session.continuationEvidence;
    const witness = session.continuationEvidence;
    if (witness?.origin && Number.isFinite(witness.x)) {
      const matched = witness.origin === hash;
      const target = witness.landing_feet != null ? `(${witness.x},${witness.landing_feet})` : `x=${witness.x}`;
      byId.get("follow").kind = matched ? `Repeat tested landing at ${target}` :
        `Retry previously tested landing at ${target}`;
      if (witness.release) byId.get("follow").kind = `Release buttons to ${target}`;
      considered.follow.matchedWitness = matched;
      orders.follow = byId.get("follow").kind;
    }
  }
  const near = room.portals.find(
    (t) => Math.abs(t.x - pos.x) < 18 && Math.abs(t.y - pos.feet) < 40,
  );
  if (near && !atSuspendedDoor(p, true))
    add(
      "enter",
      "Enter " + near.name,
      near.name.includes("door") ? [16] : hold(20, 32),
    );
  const left = dir === 64 ? "left" : "right",
    right = dir === 64 ? "right" : "left";
  if (stage.category === "bonus")
    add("use", "Activate or open", [0, 1, ...hold(18, 0)]);
  if (r[0x575]) {
    const swims = swimManeuvers().filter((m) => m.masks.length === 40);
    for (const [i, m] of swims.entries()) add("swim" + i, m.kind, m.masks);
    // A forced scroll through stinging jellyfish leaves no room for a 40-frame
    // stroke. Shorter ones, rising, level and sinking, each way.
    if (scrolling)
      for (const [side, steer] of [["", 0], [" right", 128], [" left", 64]] as const)
        // A stroke every 19 frames about holds Mario's depth; every 14 he still rises.
        for (const [pace, period] of [["Swim up", 7], ["Swim up slowly", 14], ["Swim level", 19], ["Sink", 0]] as const)
          for (const n of [16, 32])
            add("swimFine" + steer + "_" + period + "_" + n, pace + side,
              Array.from({length: n}, (_, f) => steer | Number(period > 0 && f % period < 3)));
  }
  if (priorGoal?.flight && [3, 5].includes(r[0xed])) {
    const ready = !!(r[0x56e] || r[0x3dd] === 127);
    add(
      "flight",
      ready ? "Flap " + left : "Build flight speed " + left,
      ready
        ? Array.from({ length: 48 }, (_, i) => dir | 2 | Number(i % 8 >= 3))
        : hold(70, dir | 2),
    );
  }
  const shellSlot = r.subarray(0x661, 0x666).indexOf(4);
  if (shellSlot >= 0) {
    const masks = hold(24, dir);
    add("kick", "Release shell " + left, masks);
    byId.get("kick").kick = { slot: shellSlot, masks };
  }
  if (!byId.has("jump")) add("jump", "Jump " + left, [dir | 2, ...hold(37, dir | 3)]);
  add("run", "Run " + left, hold(42, dir | 2));
  add("high", "Long jump " + left, [...hold(9, dir | 2), ...hold(52, dir | 3)]);
  add("hop", "Short hop " + left, [
    dir | 2,
    ...hold(9, dir | 3),
    ...hold(18, dir | 2),
  ]);
  add("back", "Jump " + right, [other | 2, ...hold(32, other | 3)]);
  add("brake", "Brake or reposition " + right, hold(12, other | 2));
  add("up", "Jump in place", [0, ...hold(24, 1)]);
  add("wait", "Wait", hold(12, 0));
  // A falling donut lift is also a way down: ride it past whatever is in the
  // way, then step off toward a goal that lies below.
  {
    // The ride lasts over a second while the screen scrolls on, so a platform
    // just past the screen edge counts as well.
    const near = (t) => t && t.x >= pos.camera-48 && t.x < pos.camera+304 && t.y >= pos.cameraY-48 && t.y < pos.cameraY+288;
    const below = scrolling ? (near(scrollPoint) ? scrollPoint : null)
      : Number.isFinite(gx) && Number.isFinite(gy) ? {x:gx, y:gy} : null;
    const toward = below && below.x >= pos.x ? 128 : 64;
    // Only where the lift sits in a slot: a wall or more floor beside it on the goal's
    // side, so there is no stepping or jumping off toward the goal from up here.
    const hemmed = () => {
      const cart = Buffer.from(p.cart,"base64"), col = Math.floor(pos.x/16) + (toward === 128 ? 1 : -1);
      return [Math.floor((pos.feet-1)/16), Math.floor(pos.feet/16)].some(row=>terrainCell(cart,col,row) === "#");
    };
    // Once the lift is on its way down Mario is committed to the ride, hemmed in or not.
    const falling = () => { for (let i = 0; i < 5; i++) {
      if (r[0x661+i] !== 2 || r[0x671+i] !== 0x54) continue;
      const ax = r[0x91+i] + 256*r[0x76+i], ay = r[0xa3+i] + 256*r.readInt8(0x88+i);
      if (pos.x >= ax-4 && pos.x < ax+20 && Math.abs(pos.feet-(ay+1)) <= 2 && ((ay+1) & 15)) return true;
    } return false; };
    if (below && below.y > pos.feet+24 && !r[0xd8] && standingDeckLabel(p) === "falling donut block" && (hemmed() || falling())) {
      // The lift hangs for about 36 frames before it drops, then speeds up. Mario is on
      // footing the whole ride, so these cannot stop at the first footing: leaving is
      // tried at several moments, by stepping off and by jumping off.
      const side = toward === 128 ? "right" : "left";
      for (const ride of [0, 8, 16, 24, 28, 36, 44, 52]) {
        for (const step of [28, 36, 44].includes(ride) ? [28, 44] : [44])
          add("rideDown"+ride+"_"+step, "Ride the lift down, then step off " + side, [...hold(ride,0), ...hold(step,toward)]);
        add("rideJump"+ride, "Ride the lift down, then jump off " + side,
          [...hold(ride,0), ...hold(4,toward|2), ...hold(20,toward|3), ...hold(30,toward)]);
      }
    }
  }
  if (scrolling) {
    for (const id of ["scrollWait","wait60","wait120","coast4","left4","right4","scrollBrake","jump","jumpBrake","jumpLand","hopLand","run","high","hop","back","brake","up","wait"])
      if (byId.has(id)) byId.get(id).pauseOnFooting = true;
    const route = byId.get("route");
    if (route && !route.kick && !route.masks.some(mask=>mask & 48)) route.pauseOnFooting = true;
  }
  let screenGoal =
    cached?.screenGoal ?? boss?.objective ??
    (priorGoal
      ? `${priorGoal.action ?? "Reach " + fixedRoute.target} toward (${gx}, ${gy}).`
      : target
        ? `Reach ${target.name} at (${gx}, ${gy}).`
        : "Explore this screen.");
  const goals = roomGoals(stage,room,pos,planning?.seen,boss,roomTarget);
  let shortGoal = stepGoal(screenGoal,"platform",priorGoal ?? target);
  if (boss) shortGoal = stepGoal(screenGoal = boss.objective,"combat",boss,boss.name);
  else if (barrierGoal) {
    shortGoal = barrierGoal;
    screenGoal = shortGoal.text;
  } else if (source && !source.path.first) {
    screenGoal = (source.visible ? (source.stunned ? "Pick up the shell" : "Stomp "+source.name+" for a shell") :
      "Look for the shell carrier last seen") + ` at (${source.x}, ${source.feet}).`;
    shortGoal = stepGoal(screenGoal,"shell",source,source.name,!source.visible);
  } else if (source?.path.first) {
    screenGoal = `Reach the platform at (${gx}, ${gy}) to approach the shell carrier.`;
    shortGoal = stepGoal(screenGoal,"platform",priorGoal);
  } else if (priorGoal?.shell && shellSlot < 0) {
    screenGoal = "Find a reachable shell carrier.";
    shortGoal = stepGoal(screenGoal,"shell");
  } else if (cached?.shortGoal) {
    shortGoal = cached.shortGoal;
  } else if (!fixedRoute?.next) {
    const goalTarget = cached?.target ?? roomTarget;
    const kind = goalTarget?.name === "goal card" ? "card" : /pipe|door|exit/i.test(goalTarget?.name ?? "") ? "exit" : "explore";
    if (goalTarget) screenGoal = `Reach the ${goalTarget.name} at (${goalTarget.x}, ${goalTarget.y}).`;
    shortGoal = stepGoal(screenGoal,kind,goalTarget,goalTarget?.name);
  }
  const mouth = shortGoal.kind === "exit" && room.portals.find(t =>
    t.x === shortGoal.target?.x && t.y === shortGoal.target?.y && t.name.endsWith("pipe"));
  if (mouth && mouth.y+20 < pos.feet && pos.feet-mouth.y < 128 && Math.abs(mouth.x-pos.x) < 82 &&
      !room.portals.some(t => t.name === "door" && Math.abs(t.x-pos.x) < 90)) {
    const direction = mouth.x > pos.x ? 128 : 64;
    for (const frames of [8,16,24]) {
      add("pipe"+frames,"Enter overhead pipe",overheadPipeInputs(direction,frames));
    }
  }
  if (cached) considered.route.goalRating = progressRating(shortGoal,pos,considered.route,byId.get("route"),null);
  if (scrolling) {
    shortGoal = scrollRouteGoal(scrollPoint,pos);
    screenGoal = shortGoal.text;
    // Give neutral forecasts the same duration Gary will actually play.
    if (shortGoal.kind === "scroll-wait" && scrollPoint.x >= pos.camera+256 && observation.cameraVx > 0) {
      const reveal = Math.max(1,Math.ceil((scrollPoint.x-pos.camera-255)/observation.cameraVx));
      for (const move of byId.values()) if (!move.continuation && move.masks.every(mask=>mask===0))
        move.masks = move.masks.slice(0,reveal);
    }
  }
  return {
    turn: session.history.length + 1,
    attempt: session.attempt,
    hash,
    byId,
    orders,
    considered,
    risks,
    ...goals, shortGoal, from: pos, portals: room.portals,
    screenGoal,
    courseContext: screenGoal,
    untriedEntrance: untriedEntrance(room, pos, session.planningState?.().seen?.entrances),
    prerequisiteHint: source && "The passage needs a shell. You saw " + source.name +
      " near (" + source.x + ", " + source.feet + ").",
    scene:
      "Mario at (" +
      pos.x +
      ", " +
      pos.feet +
      "). Actors: " +
      ((observation.nearby ?? [])
        .filter((a) => [2,3,5].includes(a.state))
        .slice(0, 3)
        .map(
          (a) =>
            a.name + " at (" + (observation.x + a.dx) + "," + (observation.y + a.dy) + ")",
        )
        .join(", ") || "none") +
      ".",
    recommended: byId.keys().next().value,
    candidateCount: 0,
    routeSearchMs: 0,
    sectorMs: 0,
    preparationMs: 0,
    fixedRoute,
    cachedRoute: Boolean(cached),
    checkPickup,
    scrolling,
    scrollPoint,
    gx,
    gy,
  };
}
// These are search priorities only. Measured outcomes decide the recommendation.
function searchOrder(v, footing) {
  const ids = [...v.byId.keys()];
  const preferred = [];
  preferred.push(...ids.filter(id=>id.startsWith("sand")));
  if (v.considered.follow?.matchedWitness) preferred.push("follow");
  preferred.push("route", ...ids.filter(id => id.startsWith("evade")));
  if (v.scrolling) {
    if (v.scrollPoint?.label === "open water") preferred.push(...ids.filter(id=>id.startsWith("swim")),"follow");
    else if (footing === "airborne") preferred.push("follow","run","back","coast4","right4","left4");
    else if (footing === "sinking deck" || footing === "falling donut block")
      preferred.push(...ids.filter(id=>id.startsWith("ride")),"jumpLand","jumpBrake","hopLand","high","jump","run");
    else if (v.shortGoal?.kind === "scroll-platform")
      preferred.push("launchJump",...ids.filter(id=>id.startsWith("launchTurn")),"jumpLand","hopLand","run","jumpBrake","jump","scrollWait");
    else preferred.push("wait120","jumpLand","run","hopLand","wait60","jumpBrake");
  } else {
    const goalMoves = {shell:["pickup","jump","hop"], brick:["kick"], exit:["pipe8","pipe16","pipe24","enter"],
      combat:["jump","hop","high"], platform:["jump","run","high"], card:["run","jump"]};
    preferred.push(...(goalMoves[v.shortGoal?.kind] ?? []));
  }
  return [...new Set([...preferred,...ids])].filter(id=>v.byId.has(id));
}

export async function enrichQuick(v, host, p, samples, until, current, reviewContinuations = false) {
  const footing = v.scrolling ? (Buffer.from(p.ram,"base64")[0xd8] ? "airborne" :
    standingDeckLabel(p) ?? "ground") : undefined;
  const orderedIds = searchOrder(v,footing);
  const entries = orderedIds.map(id => [id,v.byId.get(id)]),
    count = courseRngSamples(p, samples),
    scores = new Map();
  const room = roomKey(p);
  const checked = new Map(), pickups = new Map();
  const initialGoal = v.shortGoal;
  const initialHint = v.prerequisiteHint;
  const live = () => current() && performance.now() < until;
  async function check(group, landing, neutral = landing) {
    const batch = await host.next({
      op: "probe_course",
      summarize_rng: true,
      endpoints: landing ? "reuse" : "retain",
      moves: group.map(([id, m]) => ({
        masks: m.masks,
        jump: false,
        pause_on_footing: !!m.pauseOnFooting,
        rng_samples: count,
        stop_on_shell_brick: m.kick?.slot,
        skip_onward: true,
        check_next: landing,
        swim_follow: Buffer.from(p.ram, "base64")[0x575] !== 0,
        immediate_evasion: landing,
        scroll_window: neutral || !!m.witness?.release || id.startsWith("sand"),
        prune_resting: true,
      })),
    });
    if (!live()) return;
    for (const [i, [id, m]] of group.entries()) {
      const f = batch.forecasts[i],
        r = f.rng,
        end = position(f);
      if (inQuicksand(Buffer.from(p.ram,"base64"))) m.dryLanding = dryLanding(f);
      const escape = !!(
        r.survived &&
        f.follow?.masks?.length &&
        (f.follow.exits || f.follow.deck_exits || f.follow.card)
      );
      const needsEscape = !!(f.neutral_death || f.neutral_damage);
      const neutralChecked = neutral || !!m.witness?.release;
      const survivedRelease = v.scrolling && count === 1 && neutralChecked &&
        f.neutral_frames === 120 && !needsEscape && r.survived === count && !r.damaged;
      const replayedLanding = m.continuation && m.witness?.masks?.length === m.masks.length &&
        f.frames === m.masks.length && r.survived === r.samples && !r.damaged &&
        ((r.grounded === r.samples && end.x === m.witness.x && end.feet === m.witness.landing_feet) || (m.witness.card && f.card));
      // As in the native escape search, allow 18 frames to react at touchdown.
      // Waiting indefinitely on a moving platform is a different forecast.
      const reactionLanding = v.scrolling && count === 1 && r.survived === count && r.grounded === count && !r.damaged &&
        f.grounded_wait >= 18 && (f.neutral_damage == null || f.neutral_damage > 18) &&
        (replayedLanding || (m.pauseOnFooting && f.frames < m.masks.length && f.deck));
      if (landing) m.strandedLanding = !reactionLanding && trappedHandoff(f);
      const danger = !r.survived || (landing && needsEscape && !escape && !reactionLanding);
      const category = danger
        ? "danger"
        : f.neutral_safe || survivedRelease
          ? "safe"
          : r.grounded
            ? "platform"
            : "airborne";
      m.risk = v.scrolling && f.neutral_death ? `release afterward: death in ${f.neutral_death}f` :
        v.scrolling && f.neutral_damage ? `release afterward: damage in ${f.neutral_damage}f` :
        !landing && !survivedRelease && !replayedLanding && !reactionLanding
        ? "footing unchecked"
        : needsEscape
          ? "neutral unsafe"
          : "";
      if (escape) m.follow = witnessedEscape(f);
      else if (survivedRelease) m.follow = witnessedRelease(f);
      m.forecastFrames = f.frames;
      const routeBonus = id === "route" && r.survived === r.samples && !r.damaged && !danger ? 10000 : 0;
      const placement = v.scrolling
        ? (f.neutral_safe || escape ? 100 : 0) + (r.grounded ? 50 : 0) - Math.max(0,end.x-end.camera-144)
        : -Math.hypot(end.x - v.gx, end.feet - v.gy);
      const score = routeBonus +
        (r.objectives + r.boss_hits) * 300 +
        (f.card ? 1000 : 0) + placement -
        (250 * (r.samples - r.survived + r.damaged)) / r.samples -
        (danger ? 2000 : 0) +
        (initialGoal?.kind !== "exit" && id === "enter" && roomKey(f) !== room ? 500 : 0);
      scores.set(id, score);
      v.risks[id] = r;
      v.considered[id] = { kind: m.kind, category, end, path: f.path, camera:end.camera,
        transition: !!f.exit_contact || roomKey(f) !== room,
        supported:r.grounded===r.samples || f.deck, footingChecked:survivedRelease || (landing && (f.neutral_safe || escape)),
        ...(v.scrolling && {neutralDeath:f.neutral_death,neutralDamage:f.neutral_damage,replayedLanding,reactionLanding,
          groundedWait:f.grounded_wait,
          endpointChecked:true,neutralChecked,escapeChecked:landing,
          pauseFrame:m.pauseOnFooting && r.survived && f.frames < m.masks.length ? f.frames : undefined}) };
      checked.set(id,f);
      const pickup = v.checkPickup?.(f,m,category);
      if (pickup) pickups.set(id,pickup);
      else pickups.delete(id);
      v.orders[id] =
        m.kind +
        " to (" +
        end.x +
        ", " +
        end.feet +
        ") · " +
        r.survived +
        "/" +
        r.samples +
        " survived, " +
        r.damaged +
        " damaged · " +
        [category, m.risk, escape ? "escape available" : ""]
          .filter(Boolean)
          .join(", ");
    }
    v.candidateCount = Object.keys(v.risks).length;
    const priority = [...pickups].sort((a,b) => a[1].cost-b[1].cost)[0];
    v.gatePickup = priority?.[0];
    v.shortGoal = priority?.[1].goal ?? initialGoal;
    v.screenGoal = v.courseContext = v.shortGoal.text;
    v.prerequisiteHint = priority ? undefined : initialHint;
    for (const [id,move] of entries) {
      v.considered[id].targetExits = targetExitCount(v.shortGoal,v.portals,v.risks[id]);
      v.considered[id].goalRating = progressRating(v.shortGoal,v.from,v.considered[id],move,v.risks[id],checked.get(id),p);
    }
    const ranked = [...scores].sort((a,b) => b[1]-a[1]);
    const best = v.gatePickup ?? ranked.find(([id]) => verifiedGoalExit(v.considered[id],v.risks[id]))?.[0] ?? ranked[0]?.[0];
    v.recommended =
      best && v.considered[best].category === "danger"
        ? (entries.find(([id]) => !scores.has(id))?.[0] ?? best)
        : best;
  }
  if (v.scrolling) {
    if (reviewContinuations) {
      // Start with alternatives for the current footing. Widen if the only
      // escapes are tiny corrections or if Gary has no distinct safe action.
      const first = entries.slice(0,6), rest = entries.slice(first.length);
      if (!live() || !first.length) return;
      await check(first, true);
      if (!live()) return;
      const safe = first.filter(([id]) => verifiedScrollMove(v, id));
      const family = ([,move]) => {
        if (move.masks.some(mask => mask & 1)) return "jump";
        return move.masks.some(mask => mask & 192) ? "steer" : "coast";
      };
      const advances = ([id,move]) => {
        const candidate = v.considered[id];
        if (v.shortGoal?.kind === "scroll-platform" && scrollAdvance(v.shortGoal,v.from,candidate) < 4 &&
            !v.risks[id]?.objectives) return false;
        return verifiedScrollMove(v,id) && (v.risks[id].objectives ||
          (candidate.supported && move.forecastFrames >= 20 && candidate.camera > v.from.camera &&
           framesUntilHazard(candidate) >= 18));
      };
      const needsAlternatives = choices => new Set(choices.map(family)).size < 2 || !choices.some(advances);
      if (needsAlternatives(safe) && rest.length && live()) {
        // A landing from a different predicted state can rescue this menu.
        // Retest it before the wider batch, without displacing a distinct
        // first-group maneuver with an unconfirmed continuation.
        const reserve = rest.filter(([id,m]) => id === "follow" && m.witness?.landing_feet != null && !m.witness.release);
        if (reserve.length) await check(reserve, true);
        const viable = [...safe, ...reserve.filter(([id]) => verifiedScrollMove(v,id))];
        const remaining = rest.filter(([id])=>!checked.has(id));
        if (needsAlternatives(viable) && remaining.length && live()) await check(remaining, true);
      }
      const later = rest.filter(([id])=>checked.has(id));
      v.searchReview = {footing, first:first.map(([id])=>id), firstSafe:safe.length,
        firstProgress:safe.filter(advances).length, widened:later.length > 0, checked:checked.size,
        laterSafe:later.filter(([id])=>verifiedScrollMove(v,id)).length,
        laterProgress:later.filter(advances).length, available:entries.length,
        outcomes:[...first,...later].filter(([id])=>checked.has(id)).map(entry=>({
          id:entry[0], verified:Boolean(verifiedScrollMove(v,entry[0])), progress:Boolean(advances(entry)),
        }))};
      // Only the evaluated options are eligible for this verified menu.
      for (const [id] of entries) if (!checked.has(id)) {
        v.byId.delete(id);
        delete v.orders[id];
        delete v.considered[id];
      }
      return;
    }
    const ordered = orderedIds;
    const primary = [...new Set(["follow","route",...ordered.filter(id=>id.startsWith("evade")),
      "jump","scrollWait",...ordered])].filter(id=>v.byId.has(id)).slice(0,8);
    const batch = ids => ids.map(id=>[id,v.byId.get(id)]);
    const first = primary.filter(id=>v.byId.has(id) && !v.considered[id].endpointChecked);
    for (let i=0;i<first.length && live();i+=4) await check(batch(first.slice(i,i+4)),false,false);
    if (!live()) return;
    const neutral = primary.filter(id=>v.byId.has(id) && !v.considered[id].neutralChecked && v.risks[id]?.survived);
    if (neutral.length && live()) await check(batch(neutral),false,true);
    if (!live()) return;
    // Publish the endpoint and neutral warnings before spending the remaining
    // time finding a continuation. Resumed prefetches keep the completed checks.
    const rescue = ordered.filter(id=>v.considered[id].endpointChecked && !v.considered[id].escapeChecked &&
      !v.considered[id].footingChecked && !v.considered[id].reactionLanding && !v.considered[id].replayedLanding && v.risks[id]?.survived);
    if (rescue.length && live()) await check(batch(rescue.slice(0,1)),true);
    if (!live()) return;
    const rest = ordered.filter(id=>!v.considered[id].endpointChecked);
    for (let i=0;i<rest.length && live();i+=4) await check(batch(rest.slice(i,i+4)),false,true);
    return;
  }
  // Establish endpoints across the menu before spending the remainder on coasting and escapes.
  for (let i = 0; i < entries.length && live(); i += 3)
    await check(entries.slice(i, i + 3), false);
  const ranked = entries
    .filter(([id]) => scores.has(id))
    .sort(([a], [b]) => scores.get(b) - scores.get(a));
  for (let i = 0; i < ranked.length && live(); i += 2)
    await check(ranked.slice(i, i + 2), true);
}
