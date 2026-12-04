import assert from "node:assert/strict";
import { earlierHandoffs, trappedHandoff, witnessedEscape, witnessedRelease } from "../service/handoff-safety.ts";
import {liveMotionPolicy, type LiveMotionPolicy} from "../service/motion-prediction.ts";
import { createHash } from "node:crypto";
import {
  CourseAtlas,
  LIFT_BOARD,
  LIFT_RIDE,
  collectedPowerup,
  courseRngSamples,
  SeenMemory,
  evasiveJumps,
  inCourseAnimation,
  menu,
  position,
  roomKey,
  usedSuspendedDoor,
  verticalStageRoom,
  swimManeuvers,
  overheadPipeInputs,
} from "../service/course-motor.ts";
import { stageCombat } from "../service/stage-combat.ts";
import { CLIMBING, stageDistances, stageTile } from "../service/stage-routes.ts";
import { CourseSectorRoutes, liftUnder, gatePickupCheck, readSectors, reachableShell, shellGateKey } from "./course-sectors.ts";
import { PERCH, dropFooting, exitFooting, footingPlatform, runwayEnd, sectorRoute } from "../service/platform-sectors.ts";
import { StageRouteAdvisor, applyMasks, searchRoom } from "./search-stage.ts";
import { CampaignWitness } from "./campaign-trial.ts";
import { saveFork } from "./encounter-host.ts";
import { evidence } from "./fixtures.ts";
import { step } from "./campaign-entrances.ts";
import type { Stage } from "./campaign-stages.ts";
import { approachName, approachState, untriedEntrance } from "../service/course-loop.ts";
import { applyLoopGuidance, presentMenu, rankMenu } from "./course-decision-menu.ts";
import { chooseStomp, recommendStomp } from "./boss-setups.ts";
import { forcedScroll } from "../service/smb3.ts";
import { dryLanding, inQuicksand, sandEscapes } from "../service/quicksand.ts";
import {brickGoal, roomGoals, routePointVisible, stepGoal, progressRating, targetExitCount, verifiedGoalExit} from "./course-goals.ts";

const digest = (p) =>
  createHash("sha256").update(p.ram).update(p.cart).digest("hex");
const location = (p) => `(${p.x}, ${p.feet})`;
const readyMap = (raw) =>
  !raw.tileset &&
  raw.renderer === 0xc0 &&
  raw.mapOperation === 13 &&
  !raw.mapTravel;

type ShellSighting = ReturnType<SeenMemory["knownActors"]>[number];

function verticalChoices(p, aim?: { x: number; y: number } | null) {
  const hold = (mask: number, frames: number) =>
    Array<number>(frames).fill(mask);
  const moves = [
    { kind: "wait", masks: hold(0, 20) },
    // Long enough to sit out part of a Piranha Plant's cycle.
    { kind: "wait", masks: hold(0, 45) },
    { kind: "wait", masks: hold(0, 90) },
  ];
  // The map now plans these rooms too, so the menu needs the same range of
  // runs and jumps the explorer rehearses with.
  for (const [dir, side] of [[128, "right"], [64, "left"]] as const) {
    for (const n of [12, 36]) moves.push({ kind: "run " + side, masks: hold(dir | 2, n) });
    moves.push({ kind: "hop " + side, land: true, masks: [...hold(dir | 3, 18), ...hold(dir, 60)] });
    // Each jump runs until Mario lands; a move that stops in mid-air leaves
    // the next decision to start from a fall.
    for (const n of [13, 28, 48])
      moves.push({ kind: "jump " + side, land: true, masks: [dir | 2, ...hold(dir | 3, n), ...hold(dir | 2, 110 - n)] });
    for (const [n, drift] of [[28, 14], [48, 24]])
      moves.push({ kind: "jump " + side + " and drop straight", land: true,
        masks: [dir | 2, ...hold(dir | 3, n), ...hold(dir | 2, drift), ...hold(0, 100 - n - drift)] });
    // Mario jumps higher the faster he is running: a standing jump tops out
    // near 70 px, and a five-tile step needs a real run-up.
    for (const run of [12, 26, 40])
      moves.push({ kind: "running jump " + side, land: true, masks: [...hold(dir | 2, run), ...hold(dir | 3, 31), ...hold(dir | 2, 80)] });
    // Up past the end of a ledge first, then over onto it.
    for (const rise of [14, 18, 22])
      moves.push({ kind: "jump up, then " + side, land: true, masks: [2, ...hold(3, rise), ...hold(dir | 3, 24), ...hold(dir, 80)] });
    moves.push({ kind: "jump " + side + ", then back", land: true, masks: [dir | 2, ...hold(dir | 3, 16), ...hold((192 ^ dir) | 3, 24), ...hold(0, 70)] });
    moves.push({ kind: "step off " + side, land: true, masks: [...hold(dir, 14), ...hold(0, 90)] });
  }
  moves.push({ kind: "jump up", land: true, masks: [2, ...hold(3, 32), ...hold(2, 80)] });
  // Toward the route's next landing: a spread of jump heights, of moments to
  // start moving across and of how long to keep moving, so that one of them
  // comes down on a foothold as small as a single block.
  const here = position(p);
  if (aim && Math.abs(aim.x - here.x) <= 96) {
    const dir = aim.x > here.x ? 128 : 64, side = dir === 128 ? "right" : "left";
    for (const rise of [12, 20, 31])
      for (const delay of [0, 10, 18])
        for (const drift of [4, 8, 12, 16, 22, 30])
          moves.push({ kind: "aimed jump " + side, land: true,
            masks: Array.from({ length: 110 }, (_, f) => (f < rise ? 1 : 0) | (f >= delay && f < delay + drift ? dir : 0)) });
  }
  // Mario keeps bouncing on a note block. The high jump (86 px) comes from
  // pressing A as the block throws him, so the press is tried at each moment
  // of the bounce.
  const cart = Buffer.from(p.cart, "base64"), col = Math.floor(here.x / 16), row = Math.floor(here.feet / 16);
  const bouncing = [-1, 0, 1].some((dc) => [0, 1, 2, 3].some((dr) => stageTile(cart, col + dc, row + dr, true) === 0x2e));
  if (bouncing)
    for (const [dir, side] of [[128, "right"], [64, "left"]] as const) {
      if (aim && (aim.x > here.x ? 128 : 64) !== dir) continue;
      for (let wait = 0; wait <= 39; wait += 3)
        for (const [delay, drift] of [[0, 12], [0, 30], [10, 16], [14, 20], [18, 24], [22, 24]])
          moves.push({ kind: "spring jump " + side, land: true,
            masks: [...hold(0, wait), ...Array.from({ length: 100 }, (_, f) => (f < 24 ? 1 : 0) | (f >= delay && f < delay + drift ? dir : 0))] });
    }
  // Line up with a nearby pipe mouth before pressing into it, as the
  // horizontal menu does.
  const at = position(p);
  for (const pipe of verticalStageRoom(p).portals) {
    if (!pipe.name.endsWith("pipe") || Math.abs(pipe.x - at.x) > 82 || Math.abs(pipe.y - at.feet) > 128) continue;
    const dir = pipe.x > at.x ? 128 : 64;
    const mouth = { x: pipe.x, y: pipe.y };
    if (pipe.name === "side pipe") {
      moves.push({ kind: "enter side pipe", masks: hold(dir, 72), mouth });
      continue;
    }
    // A mouth accepts Mario only within a few pixels of its centre (measured:
    // about ±6 px from below), so the walk-up comes in fine steps. The longer
    // ones cross a low slot to a mouth at its far end.
    for (let n = 2; n <= 62; n += 4) {
      if (pipe.y + 20 < at.feet) {
        moves.push({ kind: "enter overhead pipe", mouth, masks: [...hold(dir, n), ...hold(0, 4), ...hold(17, 24), ...hold(16, 30)] });
        if (n <= 24) moves.push({ kind: "enter overhead pipe", mouth, masks: [0, ...hold(dir | 17, n), ...hold(17, 40), ...hold(16, 45)] });
      } else moves.push({ kind: "enter down", mouth, masks: [...hold(dir | 32, n), ...hold(32, 60)] });
    }
    if (pipe.y + 20 < at.feet) moves.push({ kind: "enter overhead pipe", mouth, masks: [0, ...hold(17, 90)] });
  }
  const r = Buffer.from(p.ram, "base64");
  // On a directional lift: stay aboard while it carries Mario, or hop to
  // turn the steerable kind, steering to come down on it again (it moves
  // about 20 px during a hop).
  const lifted = [0, 1, 2, 3, 4].some((i) => r[0x661 + i] && (r[0x671 + i] === 0xa8 || r[0x671 + i] === 0xa9) &&
    Math.abs(r[0x91 + i] + 16 - (here.x & 255)) <= 26 && Math.abs(r[0xa3 + i] + 256 * r.readInt8(0x88 + i) + 1 - here.feet) <= 6);
  const liftTile = [-1, 0].some((dc) => [0x54, 0x56, 0x58, 0x5a].includes(stageTile(cart, col + dc, Math.floor(here.feet / 16), true)));
  if (lifted || liftTile) {
    for (const n of [40, 100, 170]) moves.push({ kind: "ride the lift", masks: hold(0, n) });
    // Shift across the lift to pass a block over one of its two columns.
    for (const [dir, side] of [[128, "right"], [64, "left"]] as const)
      for (const step of [5, 10])
        for (const n of [40, 100, 160])
          moves.push({ kind: "step " + side + " on the lift and ride", masks: [...hold(dir, step), ...hold(0, n)] });
    // A block over one column further along: ride up to it first, then shift.
    for (const [dir, side] of [[128, "right"], [64, "left"]] as const)
      for (const before of [20, 40, 60])
        for (const n of [50, 110])
          // The longer step crosses from one column of the lift to the other.
          for (const step of n === 50 ? [8, 16] : [8])
            moves.push({ kind: "ride, then step " + side + " and ride on", masks: [...hold(0, before), ...hold(dir, step), ...hold(0, n)] });
    for (const [steer, side] of [[0, ""], [64, ", steering left"], [128, ", steering right"]] as const)
      for (const n of [30, 80, 130])
        moves.push({ kind: "hop to turn the lift" + side, masks: [...hold(steer | 1, 4), ...hold(steer, 10), ...hold(0, 26 + n)] });
  }
  moves.push(...evasiveJumps(r));
  if (r[0x575])
    moves.push(...swimManeuvers().filter((m) => m.masks.length === 40));
  return new Map(moves.map((m, i) => ["M" + (i + 1), { ...m, text: m.kind }]));
}

// Reuse the already-sampled local moves if the short search has no plan.
// Score only improvements from the present position on the same room map.
function localRecommendation(p, room, target, entries, forecasts) {
  if (!target) return null;
  const distance = target.kind
    ? (x, feet, _held) => Math.hypot(x - target.x, feet - target.y)
    : stageDistances(
        Buffer.from(p.cart, "base64"),
        room.width / 16,
        target,
        room.verticalRows,
      );
  const pose = position(p),
    held = (q) =>
      Buffer.from(q.ram, "base64").subarray(0x661, 0x666).includes(4);
  const before = distance(pose.x, pose.feet, held(p));
  // Bowser is beaten by his own weight: each time he comes down he breaks the
  // castle bricks under him, and once he has broken through he falls. What
  // counts as progress against him is bricks gone from the arena floor (the
  // screen Mario is on), and Bowser gone.
  const bowser = stageCombat(p)?.name === "Bowser";
  const first = Math.floor(pose.x / 256) * 16;
  // Only the columns with nothing but brick down to the bottom let him
  // through: the floor is thick in the middle and stone under its edges.
  // Bricks there count in full, the rest a little, and with no brick to be
  // had the place to stand is over those columns, where he aims his jump.
  const nowCart = Buffer.from(p.cart, "base64");
  const pit: number[] = [];
  if (bowser)
    for (let col = first + 1; col < first + 15; col++)
      // Still the place to lure him once every brick there is gone: he has
      // yet to come down on the hole.
      if ([24, 25, 26].every((row) => stageTile(nowCart, col, row, false) !== 0xe4)) pit.push(col);
  const pitX = pit.length ? (pit[0] + pit.at(-1)! + 1) * 8 : pose.x;
  // Once the hole is open he has to come down on it, and he comes down where
  // Mario is when he leaps. Mario cannot stand on a hole, but he can be in
  // the air over it: so he keeps jumping across.
  const holeOpen = bowser && pit.length > 0 &&
    pit.every((col) => [24, 25, 26].every((row) => stageTile(nowCart, col, row, false) !== 0x9c));
  const crosses = (f, end) => holeOpen && (f.path ?? []).some(([x]) => x >= pit[0] * 16 && x < (pit.at(-1)! + 1) * 16) &&
    (end.x < pit[0] * 16 - 4 || end.x > (pit.at(-1)! + 1) * 16 + 4);
  const bricks = (q) => {
    const cart = Buffer.from(q.cart, "base64");
    let n = 0;
    for (let row = 20; row < 27; row++)
      for (let col = first; col < first + 16; col++)
        if (stageTile(cart, col, row, false) === 0x9c) n += pit.includes(col) ? 1 : 0.15;
    return n;
  };
  const standing = bowser ? bricks(p) : 0;
  if (bowser && process.env.COURSE_DEBUG) {
    const r = Buffer.from(p.ram, "base64"), i = [0, 1, 2, 3, 4, 5, 6, 7].find((k) => r[0x671 + k] === 0x18 && r[0x661 + k] !== 0);
    let floor = "";
    for (const row of [24, 25, 26]) { for (let col = first; col < first + 16; col++) floor += stageTile(nowCart, col, row, false) === 0x9c ? "#" : stageTile(nowCart, col, row, false) === 0xe4 ? "=" : "."; floor += " "; }
    console.error("BOWSERPOS mario " + pose.x + "," + pose.feet + " bowser " + (i === undefined ? "none" : (r[0x91 + i] + 256 * r[0x76 + i]) + "," + (r[0xa3 + i] + 256 * r.readInt8(0x88 + i)) + " vy " + r.readInt8(0xcf + 1 + i)) + " floor " + floor);
  }
  const bowserThere = (q) => {
    const r = Buffer.from(q.ram, "base64");
    return [0, 1, 2, 3, 4, 5, 6, 7].some((i) => r[0x671 + i] === 0x18 && r[0x661 + i] !== 0 &&
      r[0xa3 + i] + 256 * r.readInt8(0x88 + i) <= 432);
  };
  const wantsShell =
    distance(pose.x, pose.feet, true) < distance(pose.x, pose.feet, false);
  let best = null;
  for (const [i, [id, move]] of entries.entries()) {
    const f = forecasts[i], risk = f?.rng;
    if (f && (!risk.survived || roomKey(f) !== room.key)) continue;
    const end = move.estimate?.end ?? position(f),
      cost = distance(end.x, end.feet, f ? held(f) : held(p));
    const progress =
      Number.isFinite(before) && Number.isFinite(cost) ? before - cost : 0;
    const prerequisite =
      wantsShell &&
      (move.brokeBrick || move.pickedUpShell || move.stunnedNewShell);
    const gain =
      // Against Bowser, where Mario stands matters less than staying alive
      // near him: closing the distance is worth little.
      (bowser ? Math.max(-30, Math.min(30, Math.abs(pose.x - pitX) - Math.abs(end.x - pitX))) : progress) +
      (prerequisite ? 100 : 0) +
      (risk?.boss_hits ?? 0) * 40 +
      (risk?.objectives ?? 0) * 100 +
      (bowser && f ? 120 * (standing - bricks(f)) + (bowserThere(f) ? 0 : 1000) + (crosses(f, end) ? 60 : 0) : 0);
    if (bowser && process.env.COURSE_DEBUG)
      console.error("BOWSER " + id + " " + move.kind + " end " + end.x + "," + end.feet + " gain " + Math.round(gain) + " bricks " + standing + ">" + (f ? bricks(f) : "?") +
        " there " + (f ? bowserThere(f) : "?") + " pit " + pit.join(",") + " surv " + risk?.survived + "/" + risk?.samples);
    // Against Bowser, holding the spot over the bricks is itself the move
    // while nothing is breaking; the first item of the menu is not.
    if (gain <= 0 && !(bowser && gain > -6)) continue;
    const score = !risk ? gain :
      gain * (risk.survived / risk.samples) -
      (120 * (risk.samples - risk.survived + risk.damaged)) / risk.samples;
    if ((score > 0 || (bowser && score > -6)) && (!best || score > best.score))
      best = { id, score, end, prerequisite };
  }
  return best;
}

// The caller owns both batch hosts. Only takeTurn advances the player's host.
export async function openDirectedCourse(
  live,
  probe,
  stage: Stage,
  {
    attempts = 4,
    startingAttempt = 1,
    budget = 24,
    searchMs = 1000,
    samples = 8,
    predictMotion = true,
    motionPolicy = liveMotionPolicy as LiveMotionPolicy,
    groundSpeedPauses = false,
    topology = readSectors(stage.id),
    seen = new SeenMemory(),
    checkpoint = undefined,
    // What an earlier visit to this stage learned (see carryOver below). The
    // game is already at the entrance again; this is the next life.
    carried = undefined,
    deferLoopGuidance = false,
    onPreparationPhase = undefined as ((name: string) => void) | undefined,
    log = (_row) => {},
  } = {},
) {
  let p = checkpoint?.packet ?? await live.next({ op: "load", slot: "world1" });
  let pausedAt = performance.now();
  let witness = new CampaignWitness(stage, p),
    advisor = new StageRouteAdvisor();
  let roomNames = new Map<string, string>();
  let history = [],
    deaths: string[] = [];
  let sectors = topology ? new CourseSectorRoutes(topology) : null;
  let openedAt = 0;
  let seekingShellGate: string | null = null;
  let previousSource: ShellSighting | null = null;
  let atlas,
    pending,
    follow,
    followEvidence,
    busy = false,
    attempt = startingAttempt,
    frame = 0,
    outcome = "",
    won = false;
  // A platform connection the motor has failed to make. The sector graph is
  // built from terrain alone; water, hidden footing or a missing run-up can
  // make a mapped jump impossible. After several turns without getting closer
  // the director stops following that connection and asks the explorer instead.
  let stalledEdges = new Map<string, {turn: number; x: number; feet: number}[]>();
  // Each block lapses after a while so the mapped route is tried again if the
  // explorer found nothing better.
  let blockedEdges = new Map<string, number>();
  // A stalled connection is first routed around inside the map, for the rest
  // of the session, so later lives do not spend their clock relearning it.
  // Where this stage began, for telling a transit room's entry pipe from its exit.
  // Read once he has control: from some pipes he is still sliding out when the stage opens.
  let entryRoom = "", entryPoint: {x: number; feet: number} | null = null;
  let slidingIn: {room: string; pose: {x: number; feet: number}} | null = null;
  // The mapped connection Mario was on when the turn began, in case he dies on it.
  let mappedEdge: {room: string; action: string; x: number; y: number} | null = null;
  let flightTarget: {x: number; y: number; fromX: number; turn: number; room?: string} | null = null;
  let dryMisses = {room: "", turns: 0};
  let avoidedEdges = new Map<string, {until: number; room: string; action: string; x: number; y: number}>();
  function planningState() {
    return {advisor, sectors, atlas, seen, seekingShellGate, previousSource, roomNames, stalledEdges, blockedEdges, avoidedEdges};
  }
  function restorePlanning(s) {
    ({advisor, sectors, atlas, seen, seekingShellGate, previousSource, roomNames} = s);
    stalledEdges = s.stalledEdges ?? new Map();
    blockedEdges = s.blockedEdges ?? new Map();
    avoidedEdges = s.avoidedEdges ?? new Map();
  }
  if (checkpoint) {
    restorePlanning(checkpoint.planning);
    ({witness,history,deaths,follow,followEvidence,attempt,frame,pending} = checkpoint);
    // A fork taken mid-stage starts from where the original stands, not from a fresh entrance.
    if (checkpoint.entry) ({entryRoom, entryPoint, flightTarget, dryMisses, mappedEdge} = checkpoint.entry);
  } else if (carried) {
    restorePlanning(carried.planning);
    // As after a death inside a session: the level is back as it was, what was learned stays.
    advisor = new StageRouteAdvisor();
    sectors?.reset();
    seekingShellGate = null;
    seen.beginLife();
    seen.observe(p);
    history = carried.history;
    deaths = carried.deaths;
    attempt = carried.attempt + 1;
    frame = carried.frame;
  } else seen.observe(p);
  // A card or picture game waits for a press with no animation of its own to
  // sit out, whatever flags the last stage left set.
  // Set once the game has shown the map, and once a stage has loaded after that.
  let leftStage = false, elsewhere = false;
  const bonusGame = (q) => stage.id.includes("spade") && [15, 16, 17].includes(Buffer.from(q.ram, "base64")[0x70a]);
  const label = (key: string) => {
    if (!roomNames.has(key)) roomNames.set(key, "room " + (roomNames.size + 1));
    return roomNames.get(key);
  };
  async function view() {
    if (outcome || busy) throw Error("No decision is open");
    if (pending) return pending;
    openedAt = performance.now();
    onPreparationPhase?.("room");
    const pose = position(p),
      key = roomKey(p),
      ram = Buffer.from(p.ram, "base64");
    // The first decision can open while he is still sliding out of the entry pipe, and its move can
    // carry him well away before he has control: where he was seen in the pipe is then the entry point.
    if (!entryPoint && !slidingIn && ram[0x571]) slidingIn = {room: key, pose};
    if (!entryPoint && ram[0xeb] && !ram[0x3de] && !ram[0x571] && !inCourseAnimation(p))
      (entryRoom = key), (entryPoint = slidingIn?.room === key ? slidingIn.pose : pose);
    const room = ram[0x3ef]
      ? verticalStageRoom(p)
      : (atlas ??= new CourseAtlas([p], Boolean(sectors))).room(p);
    const boss = stageCombat(p);
    const searchStart = performance.now();
    onPreparationPhase?.("route");
    const state = sectors?.observe(p, room),
      suit = ram[0xed],
      held = ram.subarray(0x661, 0x666).includes(4);
    const flightReady = Boolean(ram[0x56e] || ram[0x3dd] === 127);
    const turn = history.length;
    const avoid = [...avoidedEdges.values()].filter(a => a.until > turn);
    const mapped = (avoiding: typeof avoid) =>
      state &&
      !boss &&
      !room.autoscroll &&
      !room.movingPlatforms &&
      !ram[0x575] &&
      // The platform map has no footing for a vine. The explorer plans from one.
      !ram[CLIMBING] &&
      !inCourseAnimation(p)
        ? (sectors.riding = liftUnder(ram, pose), sectors.route(state, pose, suit, held, seen.entrances, flightReady, avoiding,
            stage.category === "transit" && entryPoint && key === entryRoom ? entryPoint : undefined,
            held || seen.shellSources(key, pose).length > 0))
        : null;
    // With no connection left to cross, the map says the exit itself is in
    // reach from here. That can be just as wrong, so it is watched the same way.
    const firstEdge = (route) => {
      const first = route.path.first ?? {action: "reach", x: route.x, y: route.y};
      return {room: key, action: first.action as string, x: first.x as number, y: first.y as number};
    };
    const firstKey = (route) => Object.values(firstEdge(route)).join("/");
    let fixed = mapped(avoid);
    if (fixed) {
      let edgeKey = firstKey(fixed);
      // Stalled means twelve of the last sixteen decisions started on this
      // connection from within a few tiles of each other. A long approach or
      // a detour around terrain keeps moving and never qualifies.
      const visits = (stalledEdges.get(edgeKey) ?? []).filter(v => v.turn > turn - 16);
      visits.push({turn, x: pose.x, feet: pose.feet});
      stalledEdges.set(edgeKey, visits);
      const span = (pick: (v) => number) => Math.max(...visits.map(pick)) - Math.min(...visits.map(pick));
      if (visits.length >= 12 && span(v => v.x) < 112 && span(v => v.feet) < 96) {
        stalledEdges.delete(edgeKey);
        // Ask the map for another way first. Only when it has none does the
        // explorer take over the room for a while.
        // What the level taught on one life holds for the rest of the session.
        const stalled = {...firstEdge(fixed), until: Infinity};
        avoidedEdges.set(edgeKey, stalled);
        const detour = mapped([...avoid, stalled]);
        if (detour && firstKey(detour) !== edgeKey) {
          fixed = detour;
          edgeKey = firstKey(detour);
        } else {
          // The only way the map knows. Giving it up for good would leave every
          // later life wandering below it, so it is only set aside for a while.
          avoidedEdges.delete(edgeKey);
          blockedEdges.set(edgeKey, turn + 25);
        }
      }
      if ((blockedEdges.get(edgeKey) ?? -1) > turn) fixed = null;
      else blockedEdges.delete(edgeKey);
    }
    mappedEdge = fixed ? firstEdge(fixed) : null;
    if (process.env.COURSE_DEBUG)
      console.error("COURSE_DEBUG route turn " + (turn + 1) + " at " + pose.x + "," + pose.feet + " suit " + suit + (ram[0x553] ? " star" + ram[0x553] : "") + (held ? " shell" : "") + (flightReady ? " P" : "") + " fixed " +
        (fixed ? fixed.name + "@" + fixed.x + "," + fixed.y + " first " + firstKey(fixed) + " cost " + Math.round(fixed.path.cost) : "none") +
        " avoiding " + avoid.map(a => [a.action, a.x, a.y].join("/")).join(" ") +
        " blocked " + [...blockedEdges].filter(([, until]) => until > turn).map(([k]) => k.split("/").slice(-3).join("/")).join(" "));
    // Entering water is a last resort: only after a dry connection here has failed.
    // The map having no dry way on from here for several turns counts as well.
    if (fixed || dryMisses.room !== key) dryMisses = {room: key, turns: 0};
    else if (state && !boss && !room.autoscroll && !room.movingPlatforms) dryMisses.turns++;
    const swimEntry = Boolean(ram[0x575]) || dryMisses.turns >= 6 ||
      [...blockedEdges].some(([k, until]) => until > history.length && k.startsWith(key + "/"));
    const edge = fixed?.path.first,
      gate = fixed?.path.gate;
    const sectorMs = performance.now() - searchStart;
    // A new form or opening can bypass one gate while another remains later
    // in the same room. Only keep searching for the original barrier.
    const gateKey = shellGateKey(key, gate);
    if (!gateKey || held || seekingShellGate !== gateKey) {
      seekingShellGate = null;
      previousSource = null;
    }
    const needShell = gate && (seekingShellGate !== null || Math.abs(gate.fromX - pose.x) < 320);
    // A flight on the way to the wall is one-way, so the shell is fetched before takeoff.
    if (needShell && (edge?.shell || edge?.flight) && !held) seekingShellGate = gateKey;
    const shell =
      seekingShellGate
        ? reachableShell(seen.shellSources(key, pose), pose, state.graph, suit, flightReady, gate, previousSource)
        : null;
    if (process.env.COURSE_DEBUG && gate)
      console.error("COURSE_DEBUG shell gate " + gate.action + "@" + gate.fromX + " needShell " + Boolean(needShell) + " seeking " + seekingShellGate +
        " sources " + JSON.stringify(seen.shellSources(key, pose).map(a => [a.name, a.x, a.feet, a.visible, a.stunned])) + " picked " + (shell ? shell.name + "@" + shell.x : "none"));
    previousSource = shell?.sighting ?? null;
    if (shell?.atOrigin) shell.sighting.checkingOrigin = true;
    const source = shell && shell.name + " " +
      (shell.visible ? "at " : shell.atOrigin ? "first seen near " : "previously seen near ") + location(shell);
    const flying = Boolean(flightTarget && ram[0x56e] && ram[0xd8]);
    let advice = fixed || flying
      ? null
      : await advisor.suggest(
          live,
          probe,
          p,
          room,
          seen.entrances,
          budget,
          budget,
          undefined,
          searchStart + searchMs,
        );
    const barrier =
      edge?.shell && held && Math.abs(edge.fromX - pose.x) < 112
        ? edge.barriers?.find((i) => state.graph.tiles[i] === 3)
        : undefined;
    // A shell gate later in the route can be directly overhead on another floor.
    // Follow the current connection before asking Mario to approach an actor.
    const approach = shell ? shell.path.first : needShell && !edge?.shell ? edge : null;
    const ledge =
      approach && (shell || ["jump", "drop", "walk"].includes(approach.action))
        ? {
            name: shell ? "Approach the " + source + " via the platform" : "Reach the approach to the brick passage",
            kind: "ledge" as const,
            x: approach.x,
            y: approach.y,
          }
        : null;
    const resource = ledge ?? (shell
      ? {
          name: !shell.visible ? "Look for the " + source : shell.stunned
            ? "Pick up the shell" : "Stomp the " + shell.name + " and pick up its shell",
          kind: shell.visible ? "shell" as const : "ledge" as const,
          x: shell.x,
          y: shell.feet,
        }
      : barrier !== undefined
        ? {
            name: "Open the brick passage",
            kind: "brick" as const,
            x: (barrier % state.graph.cols) * 16 + 8,
            y: Math.floor(barrier / state.graph.cols) * 16 + 8,
          }
        // Standing on the floor under a hidden block the route needs solid.
        : fixed?.block && !fixed.path.first
          ? { name: "Bump the hidden block from below", kind: "vine" as const, x: fixed.block.x, y: fixed.block.y }
          : null);
    if (resource) {
      await saveFork(live, probe, p);
      const path = await searchRoom(
        probe,
        p,
        room.width / 16,
        resource,
        budget,
        undefined,
        undefined,
        seen.entrances,
        searchStart + searchMs,
        ledge ? end => footingPlatform(state.graph,state.graph.layers[suit === 0 ? 0 : 1],end)?.id === approach.to : undefined,
      );
      if (path && !path.partial)
        advice = {
          move: path.plan[0],
          target: resource,
          screenGoal:
            resource.name + " at (" + resource.x + ", " + resource.y + ").",
        };
    }
    // Under a block the route wants bumped: try standing still, or a step
    // either way, then a jump, and take the first that changes the block.
    // Mario often arrives with some speed left, and a jump on the move
    // carries him out from under it.
    // Not for a grab block: that is lifted from beside it, not bumped.
    if (resource?.kind === "vine" && fixed?.block && fixed.name !== "grab block" && !ram[0xd8] &&
        Math.abs(pose.x - resource.x) <= 130 && pose.feet > resource.y) {
      // The block itself, and anything between it and Mario's head: bricks
      // packed under a switch brick are broken on the way to it.
      const at = (cart: Buffer) => Array.from({ length: Math.max(1, Math.min(8, (pose.feet >> 4) - (resource.y >> 4) - 1)) },
        (_, k) => stageTile(cart, resource.x >> 4, (resource.y >> 4) + k, Boolean(room.verticalRows))).join(",");
      const now = at(Buffer.from(p.cart, "base64")), tries: number[][] = [];
      for (const settle of [0, 12])
        for (const step of [0, 2, 4, 6, 8, 10, 14])
          for (const dir of step ? [128, 64] : [0])
            tries.push([...Array(settle).fill(0), ...Array(step).fill(dir), ...Array(step ? 8 : 0).fill(0), ...Array(14).fill(1), ...Array(70).fill(0)]);
      // From further off: keep going for so many frames, then jump and
      // steer back. Which side of the block Mario meets decides which way
      // what comes out of it goes, so the moment of the jump matters.
      {
        const toward = resource.x >= pose.x ? 128 : 64, away = toward === 128 ? 64 : 128;
        for (let run = 2; run <= 44; run += 3)
          for (const hold of [toward | 2, toward])
            tries.push([...Array(run).fill(hold), ...Array(14).fill(1), ...Array(16).fill(away), ...Array(50).fill(0)]);
      }
      // Arriving at a run: jump at once and steer back, so as to come down
      // by the block and not a hundred pixels past it.
      for (const back of [64, 128]) {
        for (const wait of [0, 3, 6])
          tries.push([...Array(wait).fill(0), ...Array(14).fill(back | 1), ...Array(24).fill(back), ...Array(50).fill(0)]);
        // Or brake first, to meet the block slower and nearer its near side.
        for (const brake of [4, 8, 12, 18])
          tries.push([...Array(brake).fill(back), ...Array(14).fill(1), ...Array(16).fill(back), ...Array(50).fill(0)]);
      }
      const { forecasts: bumps = [] } = await live.next({ op: "probe_course", summarize_rng: true,
        moves: tries.map((masks) => ({ masks, jump: false, skip_onward: true, rng_samples: 1 })) })
        .catch((error) => (console.error("bump probe failed: " + error), { forecasts: [] }));
      // A giant ? block is an object and leaves the tiles alone: there the
      // sign is the item coming out.
      const items = (ramOf: Buffer) => [0, 1, 2, 3, 4, 5, 6, 7].filter((i) => ramOf[0x661 + i] && [0x0b, 0x0c, 0x0d, 0x19, 0x1e].includes(ramOf[0x671 + i])).length;
      // Of those that work, the one that leaves Mario nearest the block:
      // what comes out of it has to be caught next.
      // On a Muncher course the star must head onward, to the right: it
      // comes out moving away from the side of the block Mario hit, and one
      // going back the way he came costs several decisions to catch.
      const starX = (f) => {
        const r = Buffer.from(f.ram, "base64");
        const i = [0, 1, 2, 3, 4, 5, 6, 7].find((k) => r[0x661 + k] && r[0x671 + k] === 0x0c);
        return i === undefined ? null : r[0x91 + i] + 256 * r[0x76 + i] + 8;
      };
      const rank = (f) => {
        if (!state.graph.munchers) return Math.abs(position(f).x - resource.x);
        // A star no longer there has been left behind off the screen,
        // which is worse than one heading the wrong way.
        const star = starX(f);
        return Math.abs(position(f).x - resource.x) + (star === null ? 800 : star < resource.x - 2 ? 500 : 0);
      };
      let hit = -1;
      for (const [i, f] of bumps.entries()) {
        // Same room only: walking into a pipe changes every tile at once.
        if (!f.rng?.survived || roomKey(f) !== key || Buffer.from(f.ram, "base64")[0x571]) continue;
        if (!(at(Buffer.from(f.cart, "base64")) !== now || items(Buffer.from(f.ram, "base64")) > items(ram))) continue;
        if (hit < 0 || rank(f) < rank(bumps[hit])) hit = i;
      }
      if (hit >= 0)
        advice = {
          move: { name: "Bump the block", masks: tries[hit], end: position(bumps[hit]) },
          target: resource,
          screenGoal: resource.name + " at (" + resource.x + ", " + resource.y + ").",
        };
    }
    const routeSearchMs = Math.round(performance.now() - searchStart);
    onPreparationPhase?.("menu");
    const motor = room.verticalRows
      ? null
      : await menu(live, p, room, follow, true, seen, samples, false, true, predictMotion,
          {motionPolicy,groundSpeedPauses,swimEntry});
    const byId = motor ? new Map(motor.byId) : verticalChoices(p, edge?.action === "jump" ? edge : null);
    for (const move of sandEscapes(ram)) byId.set(move.id,move);
    // On or over a note block the high jump comes from pressing A as the block
    // throws Mario, so the press is tried at several moments of the bounce.
    if (motor && edge?.action === "jump") {
      const cart = Buffer.from(p.cart, "base64"), col = Math.floor(pose.x / 16), row = Math.floor(pose.feet / 16);
      if ([-1, 0, 1].some((dc) => [0, 1, 2, 3].some((dr) => stageTile(cart, col + dc, row + dr) === 0x2e))) {
        const dir = edge.x > pose.x ? 128 : 64, side = dir === 128 ? "right" : "left";
        let n = 0;
        for (let wait = 0; wait <= 36; wait += 6)
          for (const [delay, drift] of [[0, 30], [10, 16], [18, 24]])
            byId.set("spring" + n++, { kind: "spring jump " + side, land: true,
              masks: [...Array(wait).fill(0), ...Array.from({ length: 100 }, (_, f) => (f < 24 ? 1 : 0) | (f >= delay && f < delay + drift ? dir : 0))] });
        // A held all the way down onto the block, moving across only once it has thrown him.
        for (const delay of [10, 20, 30, 40, 50, 60])
          for (const drift of [14, 40])
            byId.set("spring" + n++, { kind: "spring jump " + side,
              masks: Array.from({ length: delay + 50 }, (_, f) => 1 | (f >= delay && f < delay + drift ? dir : 0)) });
      }
    }
    // A flight is several decisions long: back up, run the whole runway,
    // take off under the opening, climb, then steer onto the landing. The
    // target is kept while Mario is in the air, where the map has no footing
    // to plan from. B stays held throughout, so a carried shell comes along.
    // Backing up the runway puts Mario on another platform, where the next
    // mapped connection is the walk back. The plan stays for a few decisions.
    // No takeoff toward a shell wall without the shell.
    const shellFirst = Boolean(gate && !held);
    // No tail, no flight: a plan made before a hit is dropped.
    if ((shellFirst && !flying) || (suit !== 3 && suit !== 5)) flightTarget = null;
    else if (edge?.flight) flightTarget = {x: edge.x, y: edge.y, fromX: edge.fromX, turn: history.length};
    else if (flightTarget && (history.length - flightTarget.turn > 6 || flightTarget.room !== undefined)) flightTarget = null;
    const onRunway = Boolean(flightTarget && !ram[0xd8] && Math.abs(flightTarget.fromX - pose.x) < 330);
    let staleShell = false;
    if (flightTarget && (edge?.flight || flying || onRunway)) {
      if (flying) flightTarget.turn = history.length;
      const t = flightTarget, dir = t.x >= t.fromX ? 128 : 64, back = dir === 128 ? 64 : 128;
      // Flying up to a pipe mouth that hangs in the air, Up is held so that
      // Mario goes straight in, and he lines up with it more closely.
      // Only where the flight ends at a perch: a flight up a shaft to a
      // ledge beside a pipe lands first and is steered the ordinary way.
      const intoPipe = Boolean(fixed?.name.endsWith("pipe") && Math.abs(fixed.x - t.x) <= 24 && fixed.y < t.y &&
        state.graph.tiles[(t.y >> 4) * state.graph.cols + (t.x >> 4)] === PERCH);
      const flap = (steer: number, cycles: number) =>
        Array.from({length: Math.max(1, cycles)}, () => [steer | 2, steer | 2, steer | 2, ...Array(5).fill(steer | 3)]).flat()
          .map((mask) => (intoPipe ? mask | 16 : mask));
      const toTakeoff = Math.abs(t.fromX - pose.x), toward = t.fromX >= pose.x ? 128 : 64;
      // Up into a hanging mouth, steered flap by flap. In the air a sideways
      // drift never dies away, so no fixed schedule keeps Mario under the
      // mouth: each flap is aimed from where he is and how fast he is
      // drifting, on the probe emulator, and the flaps that result are the move.
      const guided = async (prefix: number[], cycles: number) => {
        await saveFork(live, probe, p);
        let q = prefix.length ? await applyMasks(probe, prefix) : p;
        const out = [...prefix];
        for (let c = 0; c < cycles; c++) {
          const r = Buffer.from(q.ram, "base64"), at = position(q);
          if (r[0xf1] || (c > 0 && !r[0xd8])) break;
          if (r[0x571] || roomKey(q) !== key) { out.push(...Array(Math.min(16, 180 - out.length)).fill(16)); break; }
          const ahead = fixed.x - at.x - (r.readInt8(0xbd) / 16) * 12;
          const steer = ahead > 2 ? 128 : ahead < -2 ? 64 : 0;
          const cycle = [steer | 18, steer | 18, steer | 18, ...Array(5).fill(steer | 19)];
          out.push(...cycle);
          q = await applyMasks(probe, cycle);
        }
        return out;
      };
      // Up a shaft to a ledge: the same flap-by-flap steering, held under the opening
      // until Mario is above the landing's height and then turned onto the landing.
      const climb = async (prefix: number[], cycles: number) => {
        await saveFork(live, probe, p);
        let q = prefix.length ? await applyMasks(probe, prefix) : p;
        const out = [...prefix];
        for (let c = 0; c < cycles; c++) {
          const r = Buffer.from(q.ram, "base64"), at = position(q);
          if (r[0xf1] || roomKey(q) !== key || (c > 0 && !r[0xd8])) break;
          // A run-up's speed takes a couple of dozen frames to steer off, so the aim leads well ahead.
          const ahead = t.fromX - at.x - (r.readInt8(0xbd) / 16) * 24;
          const steer = at.feet <= t.y + 8 ? dir : ahead > 2 ? 128 : ahead < -2 ? 64 : 0;
          const cycle = [steer | 2, steer | 2, steer | 2, ...Array(5).fill(steer | 3)];
          out.push(...cycle);
          q = await applyMasks(probe, cycle);
        }
        const end = Buffer.from(q.ram, "base64");
        return { masks: out, feet: end[0xf1] ? Infinity : position(q).feet };
      };
      let masks: number[], text: string;
      if (flying) {
        // Straight up the opening, then over to the landing once above it.
        const mouthX = intoPipe ? fixed.x : t.fromX, off = Math.abs(mouthX - pose.x);
        const steer = intoPipe ? (off > 4 ? (mouthX >= pose.x ? 128 : 64) : 0)
          : pose.feet > t.y + 8 ? (toTakeoff > 10 ? toward : 0) : dir;
        masks = flap(steer, 20);
        text = pose.feet > t.y + 8 ? "Keep flapping up the opening." : "Steer onto the landing.";
        if (intoPipe) masks = await guided([], 20);
        else masks = (await climb([], 20)).masks;
      } else {
        const layer = state.graph.layers[suit === 0 ? 0 : 1], runway = footingPlatform(state.graph, layer, pose);
        // The P meter needs about 192 px of running; the run can start up a slope.
        const start = !runway ? pose.x : dir === 128
          ? Math.max(runwayEnd(layer, runway, 1) + 10, t.fromX - 230) : Math.min(runwayEnd(layer, runway, -1) - 10, t.fromX + 230);
        // Backed up against something solid (a grab block left on the slope, a wall): this is the start.
        const behind = (dir === 128 ? pose.x - 12 : pose.x + 12) >> 4;
        const walled = [2, 3, 4, 8].includes(state.graph.tiles[((pose.feet - 1) >> 4) * state.graph.cols + behind]);
        if (!flightReady && !walled && (dir === 128 ? pose.x > start + 16 : pose.x < start - 16)) {
          // At a run Mario covers about 2.3 px a frame once moving: no further back than the start.
          masks = Array(Math.min(170, Math.ceil(Math.abs(pose.x - start) / 2.3) + 10)).fill(back | 2);
          text = "Back up to the start of the runway.";
        } else {
          // The P meter fills only after a stretch at full speed, later on a slope or on ice than the
          // distance alone says. Rehearse the run and take off when the meter is full, a little short of
          // the takeoff point at the earliest and no further than just beyond it.
          let run = Math.min(150, Math.ceil(toTakeoff / 2.3));
          if (!flightReady) {
            await saveFork(live, probe, p);
            let q = p;
            for (run = 0; run < 150; run++) {
              const r = Buffer.from(q.ram, "base64"), at = position(q), ahead = (t.fromX - at.x) * (toward === 128 ? 1 : -1);
              if (r[0xf1] || roomKey(q) !== key || ahead < -20) break;
              if (r[0x56e] || r[0x3dd] === 127) break;
              q = await applyMasks(probe, [toward | 2]);
            }
            run = Math.max(1, run);
          }
          masks = [...Array(run).fill(toward | 2), ...flap(0, Math.floor((176 - run) / 8))];
          text = "Run the runway and take off.";
          if (intoPipe && run < 150) masks = await guided(Array(run).fill(toward | 2), Math.floor((176 - run) / 8));
          else if (run < 150) {
            // Where along the run to leave the ground is tried out: too late and the speed carries
            // Mario past the opening into the ceiling beside it. The takeoff that climbs highest is taken.
            let best: Awaited<ReturnType<typeof climb>> | null = null;
            for (const later of [0, 8, 16, 24, 32, 40, 48]) {
              if (run + later >= 150) break;
              const tried = await climb(Array(run + later).fill(toward | 2), Math.floor((176 - run - later) / 8));
              if (!best || tried.feet < best.feet) best = tried;
              if (tried.feet <= t.y + 8) break;
            }
            masks = best!.masks;
          }
          // A stunned Koopa wakes after a while, even in hand. Rehearse the
          // whole climb before committing: if the shell would not last it,
          // wait for the Koopa to wake and stomp it again for a fresh one.
          if (held) {
            await saveFork(live, probe, p);
            let q = await applyMasks(probe, masks);
            for (let n = 0; n < 3; n++) {
              const r = Buffer.from(q.ram, "base64"), at = position(q);
              if (!r[0xd8] || r[0xf1] || at.feet <= t.y + 8) break;
              q = await applyMasks(probe, flap(Math.abs(t.fromX - at.x) > 10 ? (t.fromX >= at.x ? 128 : 64) : 0, 20));
            }
            staleShell = !Buffer.from(q.ram, "base64").subarray(0x661, 0x666).includes(4);
          }
        }
      }
      if (!staleShell) byId.set("flight", {kind: "flight", masks, text});
    }
    // A rehearsed step that crosses a lift is not timed for riding it: where
    // tested lift moves exist, they are the way on.
    if (advice && ![...byId.values()].some((v) => v.kind === LIFT_BOARD || v.kind === LIFT_RIDE))
      byId.set("route", {
        masks: advice.move.masks,
        kick: advice.move.kick,
        kind: advice.move.name,
        text: `${advice.move.name}. This step ends near ${location(advice.move.end)}. Route target: ${advice.target.name} at (${advice.target.x}, ${advice.target.y}).`,
      });

    // Grouping by landing can drop a specific escape. Keep its actual timing.
    if (follow?.length && !follow.some(mask => mask & 16)) {
      const equivalent = [...byId.values()].find(m => m.masks.length === follow.length &&
        m.masks.every((mask,i) => mask === follow[i]));
      const move = equivalent ?? {kind:"Continue rehearsed escape", masks:follow,text:"Continue rehearsed escape"};
      move.continuation = true;
      move.witness = followEvidence;
      if (followEvidence?.release) move.kind = move.text = "Continue tested button release";
      if (followEvidence?.stomp) move.kind = move.text = "Take the planned stomp jump";
      if (!equivalent) byId.set("follow",move);
    }
    // With a mapped route, the only pipe worth lining up with is the one it
    // names. A neighbouring mouth can lead straight back down.
    if (fixed)
      for (const [id, m] of byId)
        if (m.mouth && (m.mouth.x !== fixed.x || m.mouth.y !== fixed.y)) byId.delete(id);
    // In a connector room the pipe over the starting point leads back to
    // where Mario came from on the map. Entering it is not offered from there.
    const cameIn = entryPoint && key === entryRoom ? entryPoint : !entryPoint && slidingIn?.room === key ? slidingIn.pose : null;
    if (stage.category === "transit" && cameIn && Math.abs(pose.x - cameIn.x) < 48)
      for (const [id, m] of byId) if (/^enter (overhead pipe|up|above)/.test(m.kind ?? "")) byId.delete(id);
    // Check conventional door footing on the exact inputs, including overrides.
    onPreparationPhase?.("doorFooting");
    const upMoves = [...byId].filter(([, m]) =>
      m.masks.some((mask) => mask & 16),
    );
    if (upMoves.length && room.portals.some((t) => t.name === "door")) {
      await saveFork(live, probe, p);
      for (const [id, m] of upMoves) {
        let before = await probe.next({ op: "load", slot: "practice" });
        for (const mask of m.masks) {
          const after = await step(probe, mask, 1);
          if (usedSuspendedDoor(before, after, mask)) {
            byId.delete(id);
            break;
          }
          before = after;
          if (evidence(before).dying) break;
        }
      }
    }
    // Sample the exact offered durations. A forecast used to form an ordinary
    // menu item may have stopped early on its representative landing.
    const entries = [...byId];
    onPreparationPhase?.("exactRisk");
    const riskSamples = motor?.effectiveRngSamples ?? courseRngSamples(p, samples);
    const knownLandings = riskSamples > 1 ? seen.bounds(key) : undefined;
    const exact = entries.filter(([, m]) => !m.estimate);
    // The host takes a limited number of moves per request.
    const batch = { forecasts: [] as any[] };
    for (let at = 0; at < exact.length; at += 96) {
      const part = exact.slice(at, at + 96);
      const reply = await live.next({
      op: "probe_course",
      summarize_rng: true,
      endpoints: "reuse",
      moves: part.map(([, m]) => ({
        masks: m.masks,
        jump: Boolean(m.land),
        skip_onward: true,
        rng_samples: riskSamples,
        ...((m.unseenDir || !m.p) && !m.kick && stage.category !== "bonus" &&
          {check_next:true, scroll_window:true, prune_resting:true, immediate_evasion:true, swim_follow:swimEntry,
           known_landing_x:knownLandings && [knownLandings.minX,knownLandings.maxX]}),
      })),
    });
      batch.forecasts.push(...reply.forecasts);
    }
    let exactIndex = 0;
    const forecasts = entries.map(([, m]) => m.estimate ? undefined : batch.forecasts[exactIndex++]);
    // A move that runs until landing is played for exactly as long as its forecast took.
    for (const [i, [, m]] of entries.entries())
      if (m.land && forecasts[i]?.frames) m.masks = m.masks.slice(0, forecasts[i].frames);
    // A course whose way on only small Mario fits: with a power-up loose on
    // the screen, a move that picks it up ends the run as surely as a fall.
    // Asked only when the map has a route now and an item is in sight.
    const itemInSight = [0, 1, 2, 3, 4, 5, 6, 7].some((i) => ram[0x661 + i] && [0x0b, 0x0c, 0x0d, 0x19, 0x1e].includes(ram[0x671 + i]));
    const smallOnly = Boolean(suit === 0 && fixed && itemInSight && sectors && state && !state.graph.munchers &&
      sectors.finishes(state, pose, 0, held, seen.entrances, flightReady) &&
      !sectors.finishes(state, pose, 1, held, seen.entrances, flightReady));
    const traps = [];
    for (const [i,[,move]] of entries.entries()) {
      const f = forecasts[i];
      if (!f || f.card || roomKey(f) !== key || move.transition) continue;
      // Walking into a pipe the route does not want carries Mario off somewhere else.
      if (room.verticalRows && !move.mouth && Buffer.from(f.ram, "base64")[0x571]) move.strandedLanding = true;
      if (f.follow?.masks?.length) move.follow = witnessedEscape(f);
      else if (forcedScroll(p) && f.neutral_handoff) move.follow = witnessedRelease(f) ?? move.follow;
      // A foothold beside a wall Piranha Plant is never safe to stand on for
      // long, but it is safe to land on and leave at the next decision.
      const brief = room.verticalRows && !f.neutral_damage && (f.neutral_death ?? 0) >= 30 &&
        f.rng.survived === f.rng.samples && !f.rng.damaged;
      if (trappedHandoff(f) && !brief) move.strandedLanding = true;
      if (smallOnly && Buffer.from(f.ram, "base64")[0xed] > 0) move.strandedLanding = true;
      if (move.strandedLanding && f.rng.survived) traps.push(move);
    }
    const targetX = resource?.x ?? advice?.target?.x ?? fixed?.x ?? room.goal?.x ?? pose.x;
    traps.sort((a,b) => Math.abs((a.end?.x ?? pose.x)-targetX) - Math.abs((b.end?.x ?? pose.x)-targetX));
    // In a vertical room an early pause is a pause in mid-air: the next
    // decision would start from a fall, with no footing to plan from.
    const earlier = await earlierHandoffs(live,room.verticalRows ? [] : traps.slice(0,3),riskSamples,
      {targetX, known:seen.bounds(key), sameRoom:f => roomKey(f) === key});
    for (const [index,{move,forecast}] of earlier.entries()) {
      const id = "earlier"+index;
      byId.set(id,move);
      entries.push([id,move]);
      forecasts.push(forecast);
    }
    onPreparationPhase?.("rankingAndPrompt");
    const orders = {},
      risks = {},
      considered = {};
    for (const [i, [id, m]] of entries.entries()) {
      if (m.estimate) {
        considered[id] = { kind: m.kind, category: "predicted", source: "prediction",
          path: m.estimate.path, end: m.estimate.end };
        orders[id] = m.text;
        continue;
      }
      const rng = forecasts[i].rng;
      if (inQuicksand(ram)) m.dryLanding = dryLanding(forecasts[i]);
      risks[id] = rng;
      const path = forecasts[i].path,
        [x, feet] = path.at(-1);
      considered[id] = {
        kind: m.kind,
        camera: position(forecasts[i]).camera,
        transition: m.transition || roomKey(forecasts[i]) !== key,
        supported: rng.grounded === rng.samples || forecasts[i].deck,
        neutralDeath: forecasts[i].neutral_death ?? m.neutralDeath,
        neutralDamage: forecasts[i].neutral_damage ?? m.neutralDamage,
        footingChecked: Boolean(m.neutralSafe || m.stableLanding || m.follow?.masks?.length ||
          forecasts[i].neutral_safe),
        category:
          rng.survived === 0 || m.strandedLanding
            ? "danger"
            : m.risk === "tested continuation" ? "safe"
            : id === "route"
              ? "objective"
              : (motor?.considered[id]?.category ?? "unknown"),
        path,
        end: { x, feet },
      };
      orders[id] =
        m.text +
        (rng.samples === 1
          ? ` In one ${m.masks.length}-frame forecast, Mario ${!rng.survived ? "dies" : rng.damaged ? "survives with damage" : "survives without damage"}`
          : ` Across ${rng.samples} RNG samples for these ${m.masks.length} frames: ${rng.survived} survived, ${rng.damaged} survivors took damage`) +
        (boss
          ? `, ${rng.boss_hits} scored a hit, ${rng.objectives} secured a reward`
          : "") +
        ".";
    }
    // A move that already killed Mario from this spot on an earlier life is
    // not offered as safe again, whatever a single forecast says. The forecast
    // can miss an enemy whose timing or aim it does not sample.
    for (const row of history) {
      if (!row.approach?.died || row.room !== key || row.attempt >= attempt || !row.from ||
          Math.abs(row.from.x - pose.x) > 12 || Math.abs(row.from.feet - pose.feet) > 8) continue;
      const executed = row.inputs.slice(0, row.motionFrames);
      if (executed.length < 4) continue;
      for (const [id, m] of entries) {
        const masks = m.kick?.masks ?? m.masks;
        if (!considered[id] || masks.length < executed.length || !executed.every((mask, i) => masks[i] === mask)) continue;
        considered[id].category = "danger";
        considered[id].killedOnLife = row.attempt;
        m.risk = "killed Mario on life " + row.attempt;
        m.strandedLanding = true;
      }
    }
    // The same for a landing from which an earlier life had no way out.
    for (const row of history) {
      const spot = row.doomed;
      if (!spot || spot.room !== key || row.attempt >= attempt) continue;
      for (const [id, m] of entries) {
        const end = considered[id]?.end;
        if (!end || considered[id].transition || Math.abs(end.x - spot.x) > 10 || Math.abs(end.feet - spot.feet) > 12) continue;
        considered[id].category = "danger";
        considered[id].killedOnLife = row.attempt;
        m.risk = "no way out from there on life " + row.attempt;
        m.strandedLanding = true;
      }
    }
    if (process.env.COURSE_DEBUG)
      console.error("COURSE_DEBUG room width " + room.width + " goal " + JSON.stringify(room.goal) + " portals " +
        JSON.stringify(room.portals?.map(t => [t.name, t.x, t.y, "visits", seen.entrances.visits(key, t), "return", seen.entrances.isArrivalReturn(key, t)])) + " targets " + JSON.stringify(advisor.targets?.map(t => [t.name, t.x, t.y])) +
        " fixed " + (fixed ? fixed.name + "@" + fixed.x + "," + fixed.y : "none") + "\n" +
        "COURSE_DEBUG turn " + (history.length + 1) + " advice " + (advice ? advice.move.name + " → " + JSON.stringify(advice.move.end) : "none") +
        " motor " + (motor ? motor.byId.size : 0) + "\n" + entries.map(([id, m], i) =>
        `   ${id} ${m.kind} → ${JSON.stringify(considered[id]?.end)} ${considered[id]?.category} risk=${m.risk} stranded=${!!m.strandedLanding} ` +
        `neutralDeath=${considered[id]?.neutralDeath} rng=${JSON.stringify(forecasts[i]?.rng && {s: forecasts[i].rng.survived, d: forecasts[i].rng.damaged, g: forecasts[i].rng.grounded})} follow=${m.follow?.masks?.length ?? 0} water=${Buffer.from(forecasts[i]?.ram ?? "", "base64")[0x575]}`).join("\n"));
    const links = room.portals.flatMap((t) =>
      seen.entrances
        .destinations(key, t)
        .map(
          (dest) =>
            `${t.name} at (${t.x}, ${t.y}) led to ${label(dest.room)} at ${location(dest)}`,
        ),
    );
    const currentRoom = label(key);
    const goals = roomGoals(stage, room, pose, seen, boss, fixed ?? advice?.target ?? room.goal);
    const checkPickup = needShell && !held && gatePickupCheck(state.graph,gate,suit,key,seen);
    let pickup;
    if (checkPickup) {
      for (const [i,[id,move]] of entries.entries()) {
        const result = checkPickup(forecasts[i],move,considered[id].category);
        if (result && (!pickup || result.cost < pickup.cost)) pickup = {...result,id};
      }
    }
    // A rehearsed step that the forecast says costs a hit is not recommended
    // while some other move here is rated safe.
    const routeRisk = risks.route;
    const routeHurts = routeRisk && (routeRisk.survived < routeRisk.samples || routeRisk.damaged > 0) &&
      entries.some(([id]) => id !== "route" && considered[id].category === "safe");
    const routed = byId.has("route") && considered.route.category !== "danger" && !pickup && !routeHurts;
    const waypoint = fixed
      ? {
          name: edge?.action ?? fixed.name,
          x: edge?.x ?? fixed.x,
          y: edge?.y ?? fixed.y,
          kind: "screen",
        }
      : null;
    let local = routed
      ? null
      : localRecommendation(
          p,
          room,
          waypoint ?? advisor.targets[0],
          entries,
          forecasts,
        );
    if (pickup) local = {id:pickup.id, end:considered[pickup.id].end, prerequisite:true};
    if (fixed && !routed && !pickup) {
      // Compare sampled endpoints against the cached route, including
      // prerequisite actions whose endpoint may initially move away.
      let best = -Infinity;
      for (const [i, [id, m]] of entries.entries()) {
        const f = forecasts[i],
          risk = f?.rng,
          same = !f || roomKey(f) === key;
        // In a room of lifts a fall mostly ends on a floor far below, not in death. A move that
        // stops in mid-air is measured from where the fall under it ends, not from a foothold it passes.
        const midAir = Boolean(state.graph.lifts && f && same && !m.estimate && risk && risk.grounded === 0);
        const end = midAir ? dropFooting(state.graph, position(f)) : m.estimate?.end ?? position(f);
        if (m.strandedLanding || (risk && !risk.survived)) continue;
        if (!same && !f.card) continue;
        const path = same
          ? sectorRoute(
              state.graph,
              end,
              // Measured to where Mario stands to use the exit, as the route does.
              shell ?? exitFooting(state.graph, fixed),
              suit,
              held,
              flightReady,
              { allowShellAcquisition: !shell,
                ...(state.graph.lifts && f && { riding: liftUnder(Buffer.from(f.ram, "base64"), end) }) },
            )
          : null;
        // With a Starman running the measure is ground covered per frame,
        // not per decision: a long floaty jump covers more than a short run
        // and still loses the race against the star.
        const hurry = state.graph.munchers && ram[0x553] > 6 ? 64 / Math.max(24, f?.frames ?? m.masks.length) : 1;
        const progress = path ? ((shell?.path ?? fixed.path).cost - path.cost) * hurry : -60;
        const aim = ledge
          ? { x: ledge.x, feet: ledge.y }
          : shell ?? { x: waypoint.x, feet: waypoint.y };
        const toward =
          Math.hypot(pose.x - aim.x, pose.feet - aim.feet) -
          Math.hypot(end.x - aim.x, end.feet - aim.feet);
        const nextRam = f && Buffer.from(f.ram, "base64"),
          nextCart = f && Buffer.from(f.cart, "base64");
        const brokeGate =
          f && same &&
          edge?.barriers?.some((cell) => {
            const tile = stageTile(
              nextCart,
              cell % state.graph.cols,
              Math.floor(cell / state.graph.cols),
              state.layout.vertical,
            );
            return state.graph.tiles[cell] === 3
              ? tile !== 0x67
              : tile !== 0x32;
          });
        const usefulShell =
          f && needShell &&
          (held
            ? brokeGate
            : nextRam.subarray(0x661, 0x666).includes(4) || m.stunnedNewShell);
        const pickup =
          f && needShell && !held && nextRam.subarray(0x661, 0x666).includes(4);
        const wastedShell =
          f && needShell &&
          held &&
          !brokeGate &&
          !nextRam.subarray(0x661, 0x666).includes(4);
        // Clearing a runway of grab blocks: the lift that takes one away is the move, and the
        // Koopa walking among them is the shell a later step needs, so it is not kicked or killed.
        const clearing = fixed.name === "grab block";
        const carriers = (r: Buffer) => [0, 1, 2, 3, 4].filter((i) => r[0x661 + i] && [0x6c, 0x6d, 0x70].includes(r[0x671 + i])).length;
        const losesCarrier = Boolean(clearing && f && same &&
          (m.kind?.startsWith("kick shell") || carriers(nextRam) < carriers(ram)));
        const entersExit = Boolean(m.mouth && f && same && nextRam[0x571] && risk?.survived === risk?.samples);
        const score =
          (f?.card ? 10000 : 0) +
          (entersExit ? 1000 : 0) +
          (clearing && m.liftedBlock ? 700 : 0) -
          (losesCarrier ? 500 : 0) +
          (brokeGate ? 400 : pickup ? 340 : usefulShell ? 160 : 0) +
          // A power-up in reach is worth a detour of a few tiles.
          (m.powerupGain ? 300 : 0) +
          // The flight plan is the way on whenever the map asks for one.
          // Not with a forecast hit: the Koopa in hand is about to wake, and a hit costs the tail.
          (m.kind === "flight" && !(risk && (risk.damaged || risk.survived < risk.samples)) ? 800 : 0) -
          (wastedShell ? 220 : 0) +
          progress +
          (shell && !ledge ? 1.2 : 0.45) * toward -
          (risk ? 220 * (risk.samples - risk.survived + risk.damaged) / risk.samples : 0) -
          (m.risk?.startsWith("dies") || m.strandedLanding ? 200 : 0) -
          // On the lifts: a jump at the pipe that does not go in, and a ride that ends
          // with too little time left to do anything about what is overhead.
          (state.graph.lifts && m.mouth && !entersExit ? 150 : 0) -
          (state.graph.lifts && (considered[id].neutralDeath ?? Infinity) < 90 ? 150 : 0);
        if (score > best) {
          best = score;
          local = { id, end, prerequisite: usefulShell };
        }
      }
    }
    // Standing where an exit is used from, with every way into it forecast
    // as harmful right now, the thing in the way is timing: a Piranha Plant
    // out of its pipe, say. Waiting is then the move, not a hop elsewhere.
    if (fixed && !fixed.path.first && !routed && !pickup) {
      const enters = entries.filter(([, m]) => /^enter/.test(m.kind ?? ""));
      const opens = enters.some(([id]) => considered[id].transition && considered[id].category !== "danger");
      if (!opens && enters.some(([id]) => considered[id].category === "danger")) {
        const wait = entries.filter(([id, m]) => m.kind === "wait" && considered[id].category !== "danger")
          .sort((a, b) => a[1].masks.length - b[1].masks.length)[0];
        if (wait) local = {id: wait[0], end: considered[wait[0]].end};
      }
    }
    // With no mapped step to weigh it against, a move that collects a
    // power-up in sight is the one to recommend.
    if (!fixed && !routed && !pickup) {
      const power = entries.find(([id, m]) => m.powerupGain && considered[id].category !== "danger");
      if (power) local = {id: power[0], end: considered[power[0]].end};
    }
    // Tested lift moves are the way down through a floor: riding it first,
    // else coming to rest on it nearest its middle.
    {
      const lifts = entries.filter(([id, m]) => (m.kind === LIFT_BOARD || m.kind === LIFT_RIDE) && considered[id].category !== "danger");
      const rides = lifts.filter(([, m]) => m.kind === LIFT_RIDE);
      const best = rides.length
        ? rides.sort((a, b) => considered[b[0]].end.feet - considered[a[0]].end.feet)[0]
        : lifts.sort((a, b) => Math.abs((considered[a[0]].end.x & 15) - 8) - Math.abs((considered[b[0]].end.x & 15) - 8))[0];
      if (best) local = {id: best[0], end: considered[best[0]].end};
    }
    if (flying && byId.has("flight") && considered.flight?.category !== "danger")
      local = {id: "flight", end: considered.flight.end};
    let goal =
      (routed ? advice.screenGoal : null) ??
      boss?.objective ??
      (ledge
        ? "Reach the platform near " + location({ x: ledge.x, feet: ledge.y }) +
          (shell ? " to approach the " + source + "." : " on the way to the brick passage.")
        : null) ??
      (shell
        ? (!shell.visible ? "Look for the " + shell.name + " previously seen" : shell.stunned
            ? "Pick up the stunned shell"
            : "Stomp the shell-bearing enemy") +
          " near " +
          location(shell) +
          " for the brick passage near (" +
          gate.fromX +
          ", " +
          gate.y +
          ")."
        : null) ??
      (fixed
        ? edge
          ? (edge.shell && !held
              ? "Find a shell, then "
              : edge.flight && !flightReady
                ? "Build flight speed, then "
                : "") +
            edge.action +
            " toward " +
            location({ x: edge.x, feet: edge.y }) +
            "."
          : "Reach the " +
            fixed.name +
            " at (" +
            fixed.x +
            ", " +
            fixed.y +
            ")."
        : null) ??
      (local?.prerequisite
        ? "Use the shell to open a path through the bricks."
        : local
          ? "Advance toward " + location(local.end) + " on this screen."
          : advisor.targets[0]?.name) ??
      "Explore this screen for a way forward.";
    const focus = routed ? advice.target : resource ?? waypoint ?? local?.end;
    let shortGoal = stepGoal(goal, "platform", focus);
    if (pickup) {
      shortGoal = pickup.goal;
      goal = shortGoal.text;
    } else if (boss) shortGoal = stepGoal(goal,"combat",boss,boss.name);
    else if (!ledge && !shell && edge?.barriers && (!edge.shell || held)) {
      const brick = brickGoal(edge,state.graph,held);
      if (brick) {shortGoal = brick; goal = brick.text;}
    } else if (!ledge && shell) shortGoal = stepGoal(goal,"shell",shell,shell.name,!shell.visible);
    else if (edge?.shell && !held && !shell) {
      goal = "Find a reachable shell carrier.";
      shortGoal = stepGoal(goal,"shell");
    } else if (routed && advice.shortGoal) {
      shortGoal = advice.shortGoal;
    } else if (!edge && !resource) {
      const target = routed ? advice.target : fixed ?? advisor.targets[0];
      if (target?.name === "goal card") shortGoal = stepGoal(goal,"card",target,"end card");
      else if (target && /door|pipe|exit/i.test(target.name)) shortGoal = stepGoal(goal,"exit",target,target.name);
      else if (!focus) shortGoal = stepGoal(goal,"explore");
    }
    for (const [i,[id,move]] of entries.entries()) {
      considered[id].targetExits = targetExitCount(shortGoal,room.portals,risks[id]);
      considered[id].goalRating = progressRating(shortGoal,pose,considered[id],move,risks[id],forecasts[i],p);
    }
    const goalExit = entries.find(([id]) => verifiedGoalExit(considered[id],risks[id]))?.[0];
    const courseContext = [
      `Attempt ${attempt}${Number.isFinite(attempts) ? " of " + attempts : ""}. In ${currentRoom}, screen ${1 + Math.max(0, Math.floor(room.verticalRows ? pose.feet / 240 : pose.x / 256))}, at ${location(pose)}. Screen goal: ${goal}`,
      fixed
        ? "The platform route leads to the " +
          fixed.name +
          " at (" +
          fixed.x +
          ", " +
          fixed.y +
          ")."
        : "",
      goalExit ? "The explorer recommends " + goalExit + " to use the target exit." : routed
        ? "The explorer recommends route for this decision. You can choose any listed move."
        : local
          ? "The explorer recommends " +
            local.id +
            (motor?.predictedCandidates ? " from the local moves." : " from the sampled local moves.") +
            " You can choose any listed move."
          : "Choose a local move to explore or reposition.",
      links.length ? "Observed entrances: " + links.join(". ") : "",
      deaths.length ? "Recent lost lives: " + deaths.slice(-3).join(". ") : "",
    ]
      .filter(Boolean)
      .join("\n");
    const activePath = shell?.path ?? fixed?.path;
    const last = history.at(-1);
    const scrollPoint = forcedScroll(p) && sectors ? sectors.scrollPoint(state,pose,ram,seen,
      last?.attempt === attempt && last.room === key ? last.shortGoal?.target : null) : null;
    pending = {
      scrollPoint,
      turn: history.length + 1,
      attempt,
      hash: digest(p),
      orders,
      risks,
      considered,
      byId,
      recommended: goalExit,
      gatePickup: pickup?.id,
      ...goals,
      shortGoal,
      from: pose,
      courseContext,
      scene:
        motor?.scene ??
        `Vertical room. Nearby entrances: ${
          room.portals
            .filter((t) => Math.abs(t.y - pose.feet) < 240)
            .map((t) => t.name + " at " + t.x + "," + t.y)
            .join(", ") || "none"
        }.`,
      screenGoal: goal,
      untriedEntrance: untriedEntrance(room, pose, seen.entrances),
      prerequisiteHint: !pickup && source && "The brick passage needs a shell. " + source + ".",
      landingChecks: motor?.landingChecks,
      candidateCount: motor?.probes ?? 0,
      predictedCandidates: motor?.predictedCandidates ?? 0,
      routeSearchMs,
      sectorMs,
      fixedRoute: fixed && {
        objectiveKey: needShell && !held ? gateKey + "/" + (activePath.first?.to ?? activePath.goal) : undefined,
        target: shell ? source : fixed.name,
        x: shell?.x ?? fixed.x,
        y: shell?.feet ?? fixed.y,
        sector: activePath.sector,
        next: activePath.first,
        edits: state.edits,
        platforms: state.graph.layers[suit === 0 ? 0 : 1].platforms.filter(
          (s) => s.id === activePath.sector || s.id === activePath.first?.to,
        ),
      },
      preparationMs: Math.round(performance.now() - openedAt),
    };
    if (boss?.stompable) {
      onPreparationPhase?.("stompSetup");
      pending.bossPhase = boss.phase;
      const recent = history.slice(-2);
      const stalled = recent.length === 2 && recent.every(h => h.room === key &&
        h.attempt === attempt && h.bossPhase === boss.phase && h.inputs.slice(0,h.motionFrames).every(mask => !(mask & 1)));
      const id = await chooseStomp(live,pending,boss,riskSamples,rankMenu(pending)[0],stalled);
      if (id) recommendStomp(pending,id);
      pending.preparationMs = Math.round(performance.now()-openedAt);
    }
    if (!deferLoopGuidance) {
      if (forcedScroll(p) || inQuicksand(ram)) presentMenu(pending,p,[],false,stage.id,history);
      else applyLoopGuidance(pending, p, history);
    }
    onPreparationPhase?.("");
    return pending;
  }
  async function takeTurn(order, v, {plan: _legacyPlan, remember: _legacyNote, ...meta} = {}) {
    if (
      busy ||
      !pending ||
      v !== pending ||
      v.hash !== digest(p) ||
      !v.byId.has(order)
    )
      throw Error("Choose a listed move for the current paused turn");
    const decisionPauseMs = Math.round(performance.now() - openedAt);
    const start = frame,
      from = position(p),
      key = roomKey(p),
      currentLife = attempt;
    const choice = v.byId.get(order),
      inputs: number[] = [];
    const state = approachState(p);
    busy = true;
    pending = null;
    try {
      advisor.selected(order === "route");
      let award = "";
      let previousRam = Buffer.from(p.ram, "base64");
      const scrolling = forcedScroll(p);
      const interrupt = scrolling && choice.pauseOnFooting;
      const waitTarget = v.shortGoal?.kind === "scroll-wait" && choice.masks.every(mask => mask === 0)
        ? v.shortGoal.target : null;
      let fallOrigin = previousRam[0xd8] && history.at(-1)?.attempt === attempt &&
        history.at(-1)?.room === key ? history.at(-1).approach?.fallOrigin : undefined;
      const pickups: string[] = [];
      const advance = async (mask: number, shellSlot?: number) => {
        const previous = p;
        p = shellSlot == null ? await step(live, mask, 1) :
          await live.next({op:"step", mask, frames:1, preview:false, watch_shell_brick:shellSlot});
        pausedAt = performance.now();
        const ram = Buffer.from(p.ram, "base64");
        const pickup = collectedPowerup(previousRam, ram);
        if (pickup) pickups.push(pickup);
        previousRam = ram;
        assert.ok(!usedSuspendedDoor(previous, p, mask));
        frame++;
        inputs.push(mask);
        award = witness.observe(p);
        if (!witness.dead) seen.observe(p);
        // Back on the map, whatever stands on Mario's spot (a wandering enemy, the card game) starts
        // by itself. That is another place: this session ends and the new place is played as its own.
        if (!ram[0x70a]) leftStage = true;
        else if (leftStage && !award && !witness.dead && !witness.wand) elsewhere = true;
      };
      const speedStart = choice.targetVx == null ? null : Buffer.from(p.ram,"base64");
      for (const mask of choice.kick?.masks ?? choice.masks) {
        const wasAir = previousRam[0xd8] !== 0;
        const before = p;
        await advance(mask, choice.kick?.slot);
        if (award || witness.dead || p.shell_impact) break;
        if (waitTarget && routePointVisible(waitTarget,position(p))) break;
        const air = previousRam[0xd8] !== 0;
        if (scrolling && air !== wasAir) {
          fallOrigin = air ? {...position(before),action:(mask & 1) ? "jumped" :
            (mask & 192) ? "steered off the edge" : "coasted off the edge"} : undefined;
          if (interrupt && (!air || !(mask & 1))) break;
        }
        if (speedStart) {
          const r = Buffer.from(p.ram,"base64");
          if (r[0xd8] || r.readInt8(0xbd)===choice.targetVx || r[0xed]!==speedStart[0xed] ||
              r[0x552]>speedStart[0x552] || r[0x571] || roomKey(p)!==key ||
              !r.subarray(0x661,0x669).equals(speedStart.subarray(0x661,0x669)) ||
              evasiveJumps(r).length) break;
        }
      }
      const impact = p.shell_impact;
      const motionFrames = inputs.length;
      const predictionResult = choice.estimate && {
        expected: choice.estimate.end,
        actual: position(p),
        expectedFrames: choice.estimate.frames,
        actualFrames: motionFrames,
      };
      const attack = choice.stompFollow && roomKey(p) === key && stageCombat(p)?.phase === v.bossPhase
        ? choice.stompFollow : undefined;
      const continuation = attack ?? choice.follow;
      follow = motionFrames === choice.masks.length || motionFrames === choice.forecastFrames ?
        continuation?.masks : undefined;
      followEvidence = follow && continuation;
      for (let n = 0; n < 6000 && !award && !witness.dead; n++) {
        const raw = evidence(p);
        if (readyMap(raw) && !witness.wand) break;
        // A card game hands out its prizes while it is still being played: it never waits for the map.
        if (bonusGame(p) || elsewhere) break;
        if (
          !witness.wand &&
          !witness.orb &&
          !witness.encounterPrize &&
          !inCourseAnimation(p)
        )
          break;
        follow = null;
        followEvidence = null;
        await advance(
          witness.wand && raw.tileset !== 10 && n % 36 === 0 ? 1 : 0,
        );
      }
      const to = position(p),
        endHash = digest(p);
      const endRoom = roomKey(p);
      const approach = {
        state, endRoom, died: witness.dead,
        name: approachName(choice, inputs.slice(0, motionFrames)),
        ...(fallOrigin && {fallOrigin}),
        objective: v.fixedRoute?.objectiveKey ?? v.fixedRoute?.target,
        progress: Boolean(award || impact || (endRoom === key && !witness.dead && approachState(p) !== state)),
      };
      let result = `Reached ${label(roomKey(p))} at ${location(to)}.`;
      if (impact) {
        result = `The kicked shell hit and broke the brick at (${impact[0]}, ${impact[1]}). Mario is at ${location(to)}.`;
      }
      if (award) {
        won = true;
        outcome = stage.id + " cleared: " + award;
      } else if (witness.dead) {
        const loss = `Attempt ${attempt}, ${label(key)}: ${meta.selectedNumber ?? order} (${choice.kind ?? "explorer move"}) from ${location(from)} ended in death at ${location(to)}`;
        deaths.push(loss);
        // When every move on offer was already fatal, the life was lost earlier:
        // at the last move made while there was still a choice. Remember where
        // that move put Mario, so nothing that lands there is offered as sound again.
        const trapped = (considered) => {
          const all = Object.values(considered ?? {}) as {category?: string}[];
          return all.length > 0 && all.every((c) => c.category === "danger");
        };
        if (trapped(v.considered)) {
          let i = history.length - 1;
          while (i >= 0 && history[i].attempt === currentLife && trapped(history[i].considered)) i--;
          const root = history[i];
          if (root && root.attempt === currentLife && root.to && !root.approach?.died)
            root.doomed = {room: root.approach?.endRoom ?? root.room, x: root.to.x, feet: root.to.feet};
        }
        // Dying on a mapped connection is the strongest sign to go another
        // way. It stays expensive well into the next life.
        if (mappedEdge)
          avoidedEdges.set(Object.values(mappedEdge).join("/"), {...mappedEdge, until: history.length + 300});
        if (attempt === attempts) outcome = loss + ". Final attempt.";
        else {
          attempt++;
          p = await live.next({ op: "load", slot: "world1" });
          pausedAt = performance.now();
          witness = new CampaignWitness(stage, p);
          advisor = new StageRouteAdvisor();
          sectors?.reset();
          seekingShellGate = null;
          seen.beginLife();
          seen.observe(p);
          follow = null;
          followEvidence = null;
          result = loss + ". Restarted at the entrance.";
        }
      } else if (elsewhere) outcome = "Another place began on the way back to the map.";
      else if (readyMap(evidence(p)))
        outcome = "Returned to the map without a verified clear.";
      else if (inCourseAnimation(p) && !bonusGame(p)) outcome = "Course transition timed out.";
      const row = {
        turn: v.turn,
        attempt: currentLife,
        order,
        ...meta,
        approach,
        ...(pickups.length && {pickups}),
        ...(v.loopGuidance && {loopGuidance: v.loopGuidance}),
        from,
        to,
        room: key,
        entry: v.entry,
        screenGoal: v.screenGoal,
        ...(v.bossPhase != null && {bossPhase:v.bossPhase}),
        shortGoal: v.shortGoal,
        roomGoal: v.roomGoal,
        orders: v.orders,
        risks: v.risks,
        considered: v.considered,
        aim: v.aim,
        scene: v.scene,
        courseContext: v.courseContext,
        preparationMs: v.preparationMs,
        selectedWitnessMs: 0,
        landingChecks: v.landingChecks,
        candidateCount: v.candidateCount,
        ...(v.searchReview && {searchReview: v.searchReview}),
        ...(v.quickMissTurn && {quickMissTurn:v.quickMissTurn}),
        predictedCandidates: v.predictedCandidates,
        routeSearchMs: v.routeSearchMs,
        sectorMs: v.sectorMs,
        fixedRoute: v.fixedRoute,
        decisionPauseMs,
        start,
        motionFrames,
        ...(predictionResult && { predictionResult }),
        frames: frame - start,
        inputs,
        startHash: v.hash,
        endHash,
        nextHash: digest(p),
        respawned: attempt !== currentLife,
        outcome: [...pickups, outcome || result].join(" "),
      };
      history.push(row);
      log(row);
      return row;
    } finally {
      busy = false;
    }
  }
  return {
    view,
    takeTurn,
    history,
    get packet() {return p;},
    get pausedAt() {return pausedAt;},
    get attempt() {return attempt;},
    get continuation() {return follow;},
    get continuationEvidence() {return followEvidence;},
    planningState,
    /** Everything learned so far, for a later session that starts this stage again as the next life. */
    carryOver() {
      return {planning: planningState(), history: history.slice(), deaths, attempt, frame};
    },
    checkpoint() {
      return {packet:p, planning:planningState(), witness, history:history.slice(),
        deaths, follow, followEvidence, attempt, frame, pending,
        entry: {entryRoom, entryPoint, flightTarget, dryMisses, mappedEdge}};
    },
    install(v, planning?, entry?) {
      assert.equal(v.hash, digest(p));
      assert.equal(v.turn, history.length+1);
      assert.equal(v.attempt, attempt);
      if (planning) restorePlanning(planning);
      if (entry) ({entryRoom, entryPoint, flightTarget, dryMisses, mappedEdge} = entry);
      pending=v;
      openedAt=pausedAt;
      return pending;
    },
    get finished() {
      return Boolean(outcome);
    },
    get won() {
      return won;
    },
    get outcome() {
      return outcome;
    },
  };
}
