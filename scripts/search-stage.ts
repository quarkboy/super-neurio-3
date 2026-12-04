import { readFileSync, writeFileSync } from "node:fs";
import { createHash } from "node:crypto";
import { join } from "node:path";
import { crc32 } from "node:zlib";
import { SeenMemory, atSuspendedDoor, inCourseAnimation, position, roomKey, swimManeuvers, usedSuspendedDoor } from "../service/course-motor.ts";
import { CLIMBING, EntranceMemory, grownVines, hasDoorFooting, lowerPassage, rankedStageTargets, risingLift, stageDistances, stageTile, unexploredLedges, vineTarget, type StageTarget } from "../service/stage-routes.ts";
import { saveFork } from "./encounter-host.ts";
import { stageCombat } from "../service/stage-combat.ts";
import { stepGoal } from "./course-goals.ts";
import { movingCeiling, pushedOffWall } from "../service/smb3.ts";

const hold = (mask: number, frames: number) => Array<number>(frames).fill(mask);
export const roomSearchBudget = 4800;

export async function applyMasks(host, masks: number[]) {
  let packet;
  for (let i = 0; i < masks.length;) {
    let end = i + 1;
    while (end < masks.length && masks[end] === masks[i] && end - i < 65535) end++;
    packet = await host.next({ op: "step", mask: masks[i], frames: end - i, preview: false });
    i = end;
  }
  return packet;
}

function state(packet) {
  const r = Buffer.from(packet.ram, "base64");
  const c = Buffer.from(packet.cart, "base64");
  const pose = position(packet);
  const floor = r[0x3ef] ? Math.min(16, r[0x22]+1)*240 : 432;
  const grounded = !r[0xd8] && pose.feet >= 0 && pose.feet <= floor &&
    !pushedOffWall(r, c, pose.x-8, pose.feet-32);
  const heldSlot = r.subarray(0x661, 0x666).indexOf(4);
  return { ...pose, grounded, held: heldSlot >= 0, heldSlot,
    vy: r.readInt8(0xcf), airborne: Boolean(r[0xd8]), suit: r[0xed],
    power: r[0x3dd], flyTime: r[0x56e], inWater: Boolean(r[0x575]),
    spikeRoom: movingCeiling(r,c), scrollY: r[0xfc], vertical: Boolean(r[0x3ef]),
    climbing: Boolean(r[CLIMBING]), columns: r[0x3ef] ? 16 : Math.min(15, r[0x22]+1)*16,
    rows: r[0x3ef] ? Math.min(16, r[0x22]+1)*15 : 27,
    pipe: r[0x571], junction: r[0x3de], dead: Boolean(r[0xf1]) || !r[0x70a],
    card: Boolean(c[0x1974] & 128), cart: c };
}

function actions(s, target: StageTarget, enhanced: boolean) {
  const moves: { name: string; masks: number[]; jump: boolean; skip_onward: boolean; stop_on_shell_brick?: number }[] = [];
  // The route search expands its own next action from this exact endpoint.
  const add = (name, masks) => moves.push({ name, masks, jump: false, skip_onward: true,
    ...(s.held && masks.some(mask => !(mask & 2)) && { stop_on_shell_brick: s.heldSlot }) });
  if(target.kind==="shell"||target.kind==="brick"){
    const dir=target.x>=s.x?128:64;
    const approach=Math.min(70,Math.max(6,Math.round(Math.abs(target.x-s.x)/2)));
    if(target.kind==="shell")add("hold B to pick up the shell",[...hold(dir|2,approach),...hold(2,12)]);
    else if(s.held)add("approach and kick the shell",[...hold(dir|2,Math.max(3,approach-8)),...hold(dir,5),...hold(0,35)]);
  }
  if (enhanced) {
    // Grab blocks respond to a fresh B press while Mario touches the tile.
    for (const dir of [0,64,128]) {
      const sign = dir === 128 ? 1 : dir === 64 ? -1 : 0;
      const col = Math.floor(s.x/16), row = Math.floor(s.feet/16);
      const nearby = [0,1,2].some(dx => [-2,-1,0].some(dy =>
        stageTile(s.cart,col+sign*dx,row+dy,s.vertical) === 0x32));
      if (nearby) add("lift and toss a grab block", Array.from({length:5}, () =>
        [...hold(dir,4),...hold(dir|2,4)]).flat());
    }
  }
  for (const dir of [128, 64]) {
    for (const n of [6, 24, 48]) add("run", hold(dir | 2, n));
    add("hop", hold(dir | 3, 18));
    for (const n of [13, 28, 48]) {
      add("jump", [dir | 2, ...hold(dir | 3, n), ...hold(dir | 2, Math.max(0, 42 - n))]);
    }
    add("turn in air", [dir | 2, ...hold(dir | 3, 16), ...hold((192 ^ dir) | 3, 24)]);
    add("running jump", [...hold(dir | 2, 12), ...hold(dir | 3, 31), ...hold(dir | 2, 10)]);
    if (s.held) add("kick shell", [...hold(dir | 2, 3), ...hold(dir, 4), ...hold(0, 32)]);
    if (enhanced && (s.suit === 3 || s.suit === 5)) {
      if (!s.airborne && s.power < 127) add("build flight speed", hold(dir | 2, 72));
      if (s.power === 127 || s.flyTime) {
        const flap = [...hold(dir | 2, 3), ...hold(dir | 3, 5)];
        add("fly upward", Array.from({length: 8}, () => flap).flat());
      }
    }
  }
  add("vertical jump", [2, ...hold(3, 32), ...hold(2, 16)]);
  add("wait", hold(2, 20));
  if (s.climbing) {
    // Up stops at the top of the vine, so the long climb costs nothing extra.
    for (const n of [40, 120]) add("climb the vine", hold(16, n));
    add("climb down", hold(32, 40));
    // A does nothing on a vine. Stepping sideways lets go.
    for (const dir of [128, 64]) for (const n of [6, 16]) add("step off the vine", [...hold(dir, n), ...hold(0, 40)]);
  } else {
    // The game takes hold when Up is pressed while Mario overlaps the vine.
    for (const vine of grownVines(s.cart, s.columns, s.vertical, s.rows)) {
      const dx = vine.x - s.x;
      if (Math.abs(dx) > 72 || vine.bottom < s.feet - 96 || vine.top > s.feet) continue;
      const dir = dx >= 0 ? 128 : 64, walk = Math.round(Math.abs(dx) / 1.5);
      add("grab the vine", [...hold(dir, walk), ...hold(16, 30)]);
      add("grab the vine", [...hold(dir, walk), ...hold(16, 120)]);
      add("jump to the vine", [...hold(dir, walk), ...hold(1, 12), ...hold(17, 40)]);
    }
  }
  if (target.kind === "vine") {
    const dx = target.x - s.x, dir = dx >= 0 ? 128 : 64;
    // Only from close by: a probe move is at most 180 frames.
    if (Math.abs(dx) <= 160) for (const walk of [Math.round(Math.abs(dx) / 1.5), Math.round(Math.abs(dx) / 2.2)])
      add("bump the brick", [...hold(dir, walk), ...hold(0, 6), ...hold(1, 24), ...hold(0, 20)]);
  }
  if (enhanced && s.inWater) {
    for (const swim of swimManeuvers()) {
      const entering = !target.kind && target.name.endsWith("pipe") && swim.jump &&
        Math.abs(target.x-s.x) < 90 && Math.abs(target.y-s.feet) < 160;
      add(entering ? "enter pipe with swim strokes" : swim.kind, swim.masks);
    }
  }
  if (target.kind === "lift") add("ride the lift", hold(0,120));
  if (enhanced && s.spikeRoom) {
    add("wait in recess", hold(0,120));
    for (const runup of [8,14])
      add("cross under spikes", [...hold(130,runup),...hold(131,6),...hold(130,74-runup)]);
  }
  if (target.kind === "combat") {
    if (target.name === "Wait for the treasure item") add("wait for treasure item", hold(0, 180));
    add("wait for boss", hold(0, 64));
    add("hold position briefly", hold(0, 12));
    for (const dir of [128, 64]) {
      add("dodge and return", [...hold(dir | 2, 20), ...hold((192 ^ dir) | 2, 26)]);
      add("adjust position", [...hold(dir, 5), ...hold(0, 16)]);
    }
  }
  if (target.name !== "goal card" && Math.abs(target.x - s.x) < 90 && Math.abs(target.y - s.feet) < 128) {
    add(target.kind === "combat" ? "jump straight up" : "enter above", [0, ...hold(17, 48), ...hold(16, 64)]);
    add(target.kind === "combat" ? "duck" : "enter down", hold(32, 90));
    add(target.kind === "combat" ? "hold position" : "enter door", hold(16, 90));
    if (target.name === "side pipe") {
      add("enter from left", hold(128, 72));
      add("enter from right", hold(64, 72));
    }
  }
  return moves;
}

const snapshotHash = p => createHash("sha256").update(p.ram).update(p.cart).digest("hex");
export type PlannedMove = { name: string; masks: number[]; x: number; feet: number;
  hash: string; held: boolean; pickup: boolean; grounded?: boolean; end: { x: number; feet: number };
  kick?: { slot: number; masks: number[] } };

// Re-run the native controller sequence on the private host to bind each
// decision to its exact starting memory, just like a normal room search.
async function timedPlatformPlan(probe, start, target: StageTarget, budget: number, autoscroll: boolean) {
  const { routes } = await probe.next({ op: "scroll_route", x: target.x, y: target.y, budget, autoscroll });
  const plan: PlannedMove[] = [];
  let packet = start;
  for (const masks of routes.moves) {
    const from = state(packet);
    const hash = snapshotHash(packet);
    packet = await applyMasks(probe, masks);
    const to = state(packet);
    plan.push({ name: from.spikeRoom ? "cross the moving ceiling room" : "cross moving platforms",
      masks, hash, x: from.x, feet: from.feet, held: from.held,
      pickup: !from.held && to.held, grounded: to.grounded, end: { x: to.x, feet: to.feet } });
  }
  if (routes.stalled && plan.length > 4) {
    // No continuation survived from the last group of branches. Keep a
    // demonstrated takeoff available when replanning the next screen.
    const earlier = plan.slice(0,-3).findLastIndex(m => m.grounded && m.end.x-plan[0].x >= 64);
    if (earlier >= 0) plan.length = earlier+1;
  }
  return { plan, expanded: routes.expanded, end: plan.at(-1)?.end ?? position(start) };
}

type Chain = { previous: Chain | null; move: PlannedMove };
type Node = { base: Buffer; chain: Chain | null; cost: number; depth: number };

// Development/assisted planner. This host is a private rehearsal emulator.
// No branch restores or speculative inputs are applied to the player's host.
type SearchStats = { expanded: number; bestDistance: number | null; bestPose: string };
export type MapExit = { ready: (packet) => boolean; matches: (packet) => boolean };
export async function searchRoom(host, start, columns: number, target: StageTarget, budget: number,
    report?: (stats: SearchStats) => void, mapExit?: MapExit, explore?: EntranceMemory, deadline = Infinity,
    onTargetPlatform?: (pose: {x:number; feet:number}) => boolean) {
  const slot = join(host.dir, "run/practice.state");
  const save = async () => {
    await host.next({ op: "save", slot: "practice" });
    const bytes = readFileSync(slot);
    // The host accepts the native save payload alone. Drop display pixels
    // from queued branches; a separate live replay checks the actual game.
    if (bytes.subarray(0, 9).toString() !== "NESFRAME1") throw Error("Unexpected checkpoint format");
    return Buffer.from(bytes.subarray(9 + 256 * 240 * 4));
  };
  const origin = roomKey(start);
  const queue: Node[] = [{ base: await save(), chain: null, cost: 0, depth: 0 }];
  const visited = new Map<string, number>();
  const fields = new Map<number, ReturnType<typeof stageDistances>>();
  let best = Infinity, bestPose = "";
  let expandedCount = 0;
  const initial = position(start);
  const startRam = Buffer.from(start.ram, "base64");
  const verticalRows = startRam[0x3ef] ? Math.min(16, startRam[0x22]+1)*15 : 0;
  // In a paused live turn a nearer landing or an acquired prerequisite is
  // enough. Use tile distance so picking up a needed shell can count even
  // when Mario must initially travel away from the exit.
  const localField = Number.isFinite(deadline) && !target.kind ?
    stageDistances(state(start).cart,columns,target,verticalRows) : null;
  const initialDistance = localField?.(initial.x,initial.feet,state(start).held);
  const along = pos => verticalRows ? pos.feet : pos.x;
  const axisGoal = verticalRows ? target.y : target.x;
  // A block to bump (a vine brick or a hidden block) is done when its tile changes.
  const bumpTile = stageTile(state(start).cart,target.x>>4,target.y>>4,!!verticalRows);
  const fight = target.kind === "combat" ? stageCombat(start) : null;
  const inventory = cart => cart.subarray(0x1d80,0x1d9c).filter(Boolean).length;
  const initialInventory = fight?.name === "Treasure encounter" ? inventory(state(start).cart) : null;
  let landing: Chain | null = null, bestAdvance = 95;
  const pathTo = (chain: Chain) => {
    const plan: PlannedMove[] = [];
    for (let link: Chain | null = chain; link; link = link.previous) plan.push(link.move);
    return plan.reverse();
  };
  search: for (let expanded = 0; expanded < budget && queue.length && performance.now()<deadline; expanded++) {
    expandedCount++;
    queue.sort((a, b) => b.cost - a.cost);
    const node = queue.pop()!;
    writeFileSync(slot, node.base);
    let p = await host.next({ op: "load", slot: "practice" });
    if (node.chain) p = await applyMasks(host, node.chain.move.masks);
    const s = state(p);
    const hash = snapshotHash(p);
    const options = actions(s, target, !!explore);
    const { forecasts } = await host.next({ op: "probe_course", moves: options, share_prefixes: true });
    const base = node.chain ? await save() : node.base;
    for (const [i, packet] of forecasts.entries()) {
      const v = state(packet);
      const move = options[i];
      const prize = initialInventory !== null && inventory(v.cart) > initialInventory && !Buffer.from(packet.ram,"base64")[0xf1];
      if (v.dead && !prize && !(mapExit && move.name.startsWith("enter") && !Buffer.from(packet.ram, "base64")[0x70a])) continue;
      // A rehearsal that takes a hit on the way is not a route worth offering.
      if (!prize && v.suit < s.suit) continue;
      const change = roomKey(packet) !== origin;
      const warp = move.name.startsWith("enter") && packet.path?.some(([x, y], i, path) =>
        i > 0 && (Math.abs(x - path[i - 1][0]) > 32 || Math.abs(y - path[i - 1][1]) > 32));
      let entered = !target.kind && move.name.startsWith("enter") && (change || v.pipe || v.junction || warp) &&
        !s.pipe && !s.junction;
      const chain = { previous: node.chain, move: {
        name: move.name, masks: move.masks.slice(0, packet.frames), x: s.x, feet: s.feet,
        ...(move.stop_on_shell_brick != null && {kick:{slot:move.stop_on_shell_brick, masks:move.masks}}),
        hash, held: s.held, pickup: !s.held && v.held, grounded: v.grounded, end: { x: v.x, feet: v.feet },
      } };
      let suspendedArrival = false;
      if (entered) {
        // A neighboring mouth may accept the same button. Confirm the actual
        // source in the rehearsal, including warps within a single room.
        writeFileSync(slot, base);
        let trial = await host.next({ op: "load", slot: "practice" });
        const observed = new SeenMemory();
        observed.observe(trial);
        let doorEntered = false;
        for (let f=0; f<chain.move.masks.length; f++) {
          if (performance.now()>=deadline) break search;
          if (doorEntered) chain.move.masks[f] = 0;
          const mask = chain.move.masks[f], before = trial;
          trial = await host.next({ op: "step", mask, frames: 1, preview: false });
          if (usedSuspendedDoor(before,trial,mask)) { entered = false; break; }
          if (target.name === "door" && Buffer.from(trial.ram,"base64")[0x3de]) doorEntered = true;
          if (doorEntered && roomKey(trial) !== origin && atSuspendedDoor(trial)) suspendedArrival = true;
          observed.observe(trial);
        }
        if (!entered) continue;
        if (doorEntered) {
          const end = state(trial);
          chain.move.end = { x: end.x, feet: end.feet };
          chain.move.grounded = end.grounded;
          chain.move.pickup = !s.held && end.held;
        }
        for (let n = 0; n < 960 && inCourseAnimation(trial); n++) {
          if (performance.now()>=deadline) break search;
          const ram = Buffer.from(trial.ram, "base64");
          if (ram[0xf1] || (!ram[0x70a] && (!mapExit || mapExit.ready(trial)))) break;
          trial = await host.next({ op: "step", mask: 0, frames: 1, preview: false });
          if (doorEntered && roomKey(trial) !== origin && atSuspendedDoor(trial)) suspendedArrival = true;
          observed.observe(trial);
        }
        entered = mapExit && mapExit.ready(trial) ? mapExit.matches(trial) : observed.entrances.visits(origin, target) > 0;
        if (!entered) continue;
      }
      const enemy = fight || target.kind === "approach" ? stageCombat(packet) : null;
      const advanced = fight && enemy?.name === fight.name && enemy.phase > fight.phase;
      const dx = Math.abs(v.x - target.x);
      const axisDistance = Math.abs(along(v)-axisGoal);
      const reachedScreen = target.kind === "screen" && !change && (v.grounded || v.inWater) && axisDistance < 40 &&
        Math.abs(along(v)-along(initial)) >= 64 && !explore?.visitedLanding(origin, v.x, v.feet);
      const reachedLedge = target.kind === "ledge" && !change && v.grounded && dx < 36 &&
        Math.abs(v.feet-target.y)<16 && (!onTargetPlatform || onTargetPlatform(v));
      const acquiredLeaf = target.kind === "leaf" && v.suit === 3 && startRam[0xed] !== 3;
      const prerequisite=!change&&(target.kind==="shell"&&v.held || target.kind==="brick"&&
        stageTile(v.cart,target.x>>4,target.y>>4,!!verticalRows)!==0x67 ||
        target.kind==="vine"&&stageTile(v.cart,target.x>>4,target.y>>4,!!verticalRows)!==bumpTile ||
        // The climb is over once Mario stands on something up there.
        target.kind==="climb"&&v.grounded&&!v.climbing&&v.feet<=target.y+64&&v.feet<initial.feet-32);
      const lift = target.kind === "lift" ? risingLift(Buffer.from(packet.ram,"base64")) : null;
      const riding = lift?.active && Math.abs(v.x-lift.x)<25 && Math.abs(v.feet-lift.y)<20;
      if (v.card || prize || (entered && target.name !== "goal card") || advanced ||
          (target.kind === "approach" && enemy) || reachedScreen || reachedLedge || acquiredLeaf || prerequisite ||
          (riding && (lift.y < 66 || v.feet < initial.feet-48))) {
        report?.({ expanded: expandedCount, bestDistance: Number.isFinite(best) ? best : null, bestPose });
        return { plan: pathTo(chain), expanded: expanded + 1, partial: false, suspendedArrival };
      }
      if (change || v.pipe || v.junction) continue;
      const geometry = crc32(v.cart.subarray(0, verticalRows ? verticalRows*16 : Math.ceil(columns / 16) * 432));
      let field = fields.get(geometry);
      if (!field && !target.kind) {
        field = stageDistances(v.cart, columns, target, verticalRows);
        fields.set(geometry, field);
      }
      const distance = fight && enemy ? Math.abs(v.x - enemy.x) + .6 * Math.abs(v.feet - enemy.y) :
        // Under the brick, a little below it; on the vine, as high as it goes.
        target.kind === "vine" ? dx + (v.feet <= target.y+16 ? 160 : .5*Math.abs(v.feet-target.y-64)) :
        target.kind === "climb" ? dx + Math.abs(v.feet-target.y-16) + (v.climbing ? 0 : 24) :
        ["ledge","leaf","lift","shell","brick"].includes(target.kind) ? dx + Math.abs(v.feet-(lift?.y ?? target.y)) :
        target.kind ? axisDistance + (target.kind === "approach" ? .35 * Math.abs(v.feet-target.y) : 0) :
        field!(v.x, v.feet, v.held);
      const advance = Math.abs(along(initial)-axisGoal) - axisDistance;
      if (localField && Number.isFinite(initialDistance) && v.grounded && initialDistance-distance>=112 &&
          !explore?.visitedLanding(origin,v.x,v.feet)) {
        report?.({expanded:expandedCount,bestDistance:distance,bestPose:`(${v.x}, ${v.feet})`});
        return {plan:pathTo(chain),expanded:expandedCount,partial:true};
      }
      if (explore && !fight && v.grounded && advance > bestAdvance &&
          !explore.visitedLanding(origin, v.x, v.feet)) {
        landing = chain;
        bestAdvance = advance;
      }
      if (!Number.isFinite(distance)) continue;
      const depth = node.depth + 1;
      const key = [Math.round(v.x / 8), Math.round(v.feet / 8), Math.round(v.vx),
        Math.sign(v.vy), v.airborne, v.climbing, v.held, v.suit, geometry,
        ...(explore && v.inWater ? [v.vy >> 3] : []),
        ...(explore && (v.suit === 3 || v.suit === 5) ? [v.power >> 3, v.flyTime >> 3] : []),
        ...(explore && v.spikeRoom ? [v.scrollY >> 2, Buffer.from(packet.ram,"base64")[0x15] >> 4] : []),
        ...(fight ? [enemy?.actorKey, Buffer.from(packet.ram, "base64")[0x15] >> 3] : [])].join("/");
      if ((visited.get(key) ?? Infinity) <= depth) continue;
      visited.set(key, depth);
      const cost = distance + depth * 2 + .04 * (Math.abs(v.x - target.x) + Math.abs(v.feet - target.y));
      if (distance < best) {
        best = distance;
        bestPose = "(" + v.x + ", " + v.feet + (v.held ? ", carrying shell)" : ")");
      }
      queue.push({ base, chain, cost, depth });
    }
    if (expanded % 150 === 149) console.log("Room search", expanded + 1, "closest", bestPose, "tile cost", best);
    if (queue.length > 6000) { queue.sort((a, b) => a.cost - b.cost); queue.length = 4500; }
  }
  report?.({ expanded: expandedCount, bestDistance: Number.isFinite(best) ? best : null, bestPose });
  return landing ? { plan: pathTo(landing), expanded: expandedCount, partial: true } : null;
}

// Describe the next useful event along the selected route in the current viewport.
export function screenGoal(plan: PlannedMove[], target: StageTarget, camera: number, vertical = false) {
  return routeStepGoal(plan,target,camera,vertical).text;
}
function routeStepGoal(plan: PlannedMove[], target: StageTarget, camera: number, vertical = false) {
  const first = plan[0];
  const visible = (point: {x:number; feet:number}) => {
    const offset = (vertical ? point.feet : point.x) - camera;
    return offset >= 0 && offset <= (vertical ? 240 : 256);
  };
  let edge = first.end;
  for (const step of plan) {
    if (!visible(step)) break;
    if (step.name.startsWith("enter") || (target.name === "goal card" &&
        Math.abs(step.x - target.x) < 64 && Math.abs(step.feet - target.y) < 64))
      return stepGoal("Reach the " + target.name + " at (" + target.x + ", " + target.y + ").",
        target.name === "goal card" ? "card" : "exit",target,target.name);
    if (!visible(step.end)) break;
    edge = step.end;
    if (step.pickup) return stepGoal("Pick up the shell near (" + edge.x + ", " + edge.feet + ").","shell",edge,"shell pickup");
    if (step.name === "kick shell")
      return stepGoal("Bring the shell to (" + step.x + ", " + step.feet + ") and kick it.","position",step,"kick from here");
  }
  return stepGoal((first.held ? "Carry the shell" : "Move") + " toward (" + edge.x + ", " + edge.feet + ").",
    "position",edge,"route waypoint");
}

// Keep the rehearsed route while the player follows it. Each menu is bound to
// the exact live snapshot so a director override or respawn triggers fresh planning.
export class StageRouteAdvisor {
  searches: (SearchStats & { room: string; target: StageTarget; found: boolean })[] = [];
  private plan: PlannedMove[] = [];
  private target: StageTarget | null = null;
  private lastQuery: string | null = null;
  private enhanced: boolean;
  private distantMisses = new Set<string>();
  private staleMisses = new Map<string, number>();
  private riddenLifts = new Set<string>();
  private failedApproaches = new Map<string, number>();
  targets: StageTarget[] = [];
  constructor(enhanced = true) { this.enhanced = enhanced; }
  async suggest(live, probe, packet, room, memory: EntranceMemory, budget = roomSearchBudget,
      remaining = Infinity, mapExit?: MapExit, deadline = Infinity) {
    const hash = snapshotHash(packet);
    const encounter = this.enhanced && !mapExit ? stageCombat(packet) : null;
    const lift = this.enhanced && !mapExit && room.goal?.name !== "goal card" ? risingLift(Buffer.from(packet.ram,"base64")) : null;
    const liftKey = room.key + "/" + lift?.x;
    if (lift?.active && lift.y < 66 && Math.abs(position(packet).feet-lift.y)<20)
      this.riddenLifts.add(liftKey);
    const tryLift = lift && !this.riddenLifts.has(liftKey) && lift.y >= 64;
    const objectiveChanged = encounter ? this.target?.name !== encounter.objective : tryLift && this.target?.kind !== "lift";
    if (objectiveChanged && this.plan[0]?.hash === hash && this.lastQuery !== hash)
      this.plan = [];
    if (this.plan[0]?.hash !== hash && this.lastQuery !== hash) {
      this.plan = [];
      this.target = null;
      this.lastQuery = hash;
      const cart = Buffer.from(packet.cart, "base64"), pose = position(packet);
      // Level_Initialize checks Player_XStart. The map can report the new
      // tileset before Mario or the encounter actors are ready for input.
      const initialRam = Buffer.from(packet.ram, "base64");
      const fallingFromDoor = atSuspendedDoor(packet);
      if (this.enhanced && remaining > 0 && initialRam[0x70a] && (!initialRam[0xeb] || initialRam[0x3de] || fallingFromDoor)) {
        await saveFork(live,probe,packet);
        const masks = hold(0,32);
        const loaded = await applyMasks(probe,masks);
        const end = state(loaded);
        if (!end.dead && !end.junction && Buffer.from(loaded.ram, "base64")[0xeb] &&
            (!fallingFromDoor || !atSuspendedDoor(loaded) || end.feet > pose.feet)) {
          this.target = { name:fallingFromDoor ? "Drop clear of the doorway" : "Wait for the course to load",
            kind:"screen", x:end.x, y:end.feet };
          this.targets = [this.target];
          const move = {name:this.target.name, masks, hash, x:pose.x, feet:pose.feet,
            held:false, pickup:false, grounded:end.grounded, end:{x:end.x,feet:end.feet}};
          this.plan = [move];
          this.searches.push({room:room.key, target:this.target, expanded:1, found:true, bestDistance:0, bestPose:`(${end.x}, ${end.feet})`});
          return {move, target:this.target, screenGoal:this.target.name};
        }
      }
      let targets = rankedStageTargets(room, cart, pose, memory);
      const explore = this.enhanced && !mapExit;
      if (explore) {
        memory.rememberRoom(room, cart);
        if (state(packet).grounded) memory.markLanding(room.key, pose.x, pose.feet);
        const boss = encounter;
        if (boss && !boss.supported) {
          this.targets = [{ name: boss.objective, x: boss.x, y: boss.y, kind: "combat" }];
          return null;
        }
        if (boss) targets = [{ name: boss.objective, x: boss.x, y: boss.y, kind: "combat" }];
        else {
          const doors = room.portals.filter(t => t.name === "door");
          const maze = doors.length >= 2;
          const screen = (t: StageTarget) => room.verticalRows ? Math.floor(t.y/240) : Math.floor(t.x/256);
          const sampled = new Set(doors.filter(t => memory.visits(room.key,t)).map(screen));
          const routes = targets.map(t => ({ t, depth: memory.frontierDistance(room.key, t),
            footing: hasDoorFooting(t, cart, Boolean(room.verticalRows)),
            sampled: doors.length >= 4 && t.name === "door" && sampled.has(screen(t)),
            distance: Math.hypot(t.x-pose.x, t.y-pose.feet) }));
          targets = routes.filter(r => Number.isFinite(r.depth) || memory.isArrivalReturn(room.key,r.t)).sort((a,b) =>
            Number(b.t.name === "goal card") - Number(a.t.name === "goal card") ||
            Number(memory.isArrivalReturn(room.key,a.t))-Number(memory.isArrivalReturn(room.key,b.t)) ||
            (maze ? Number(b.footing)-Number(a.footing) : 0) ||
            a.depth-b.depth || Number(a.sampled)-Number(b.sampled) ||
            (maze ? a.distance-b.distance : 0)).map(r => r.t);
          const bosses = (room.landmarks ?? []).filter(t => ["Boom Boom", "Koopaling", "Bowser"].includes(t.name))
            .sort((a,b) => Math.abs(a.x-pose.x)-Math.abs(b.x-pose.x));
          const boss = bosses[0];
          if (boss) {
            const approach: StageTarget = { ...boss, kind: "approach" };
            if (Math.abs(boss.x - pose.x) < 256 || !targets.some(t => !memory.visits(room.key,t))) targets.unshift(approach);
            else targets.push(approach);
          }
          // Single-screen bonus games use a different input model.
          if (room.width > 256) {
            // Distant pipes can share several screens of approach. Traverse
            // that stretch once before spending a search on each mouth.
            const pipes = targets.filter(t => t.name.endsWith("pipe"));
            const commonApproach = !room.autoscroll && !room.movingPlatforms && pipes.length > 0 &&
              room.portals.filter(t => t.name.endsWith("pipe")).length > 1 &&
              pipes.length === targets.length && pipes.every(t => !memory.visits(room.key,t));
            for (const dir of [1,-1]) {
              const x = Math.max(16, Math.min(room.width-16, pose.x + dir*192));
              if (Math.abs(x-pose.x) >= 80 && !memory.visitedLanding(room.key, x, pose.feet)) {
                const local: StageTarget = { name: "screen landing", x, y: pose.feet, kind: "screen" };
                const goal = room.goal;
                if ((goal?.name === "goal card" && this.distantMisses.has(room.key) &&
                    (goal.x - pose.x)*dir > 384) ||
                    (commonApproach && pipes.every(t => (t.x-pose.x)*dir > 384))) targets.unshift(local);
                else targets.push(local);
              }
            }
          }
          if (room.verticalRows) {
            const height = room.verticalRows * 16;
            for (const dir of (pose.feet > height/2 ? [-1,1] : [1,-1])) {
              const y = Math.max(16, Math.min(height-8, pose.feet + dir*160));
              if (Math.abs(y-pose.feet) >= 80 && !memory.visitedLanding(room.key, pose.x,y))
                targets.push({ name: "vertical landing", x: pose.x, y, kind: "screen" });
            }
          }
          const ledges = unexploredLedges(room, pose, memory);
          targets.push(...ledges);
          const vine = vineTarget(room, cart, pose, memory, initialRam);
          if (vine) targets.unshift(vine);
          if (tryLift) targets.unshift({ name: "Ride the rising lift",kind:"lift",x:lift.x,y:lift.y });
          const r = Buffer.from(packet.ram,"base64");
          const leaf = r.subarray(0x671,0x676).findIndex((id,i) => id === 0x1e && r[0x661+i] === 2);
          if (leaf >= 0 && ![3,5].includes(r[0xed]) && ledges.some(t => pose.feet-t.y >= 96)) {
            targets.unshift({ name:"Collect the Super Leaf", kind:"leaf", x:r[0x91+leaf]+256*r[0x76+leaf]+8,
              y:r[0xa3+leaf]+256*r.readInt8(0x88+leaf)+8 });
          }
        }
      }
      this.targets = targets;
      if (mapExit && targets.every(t => t.name.endsWith("pipe"))) {
        // In a transit room Mario starts at the entry pipe. Try the other
        // mouth first. The actual destination still has to be demonstrated.
        const x = position(packet).x;
        targets.sort((a, b) => Math.abs(b.x - x) - Math.abs(a.x - x));
      }
      let fallback: PlannedMove[] | null = null;
      const startState = state(packet);
      const scrollGoal = targets[0];
      if (explore && room.autoscroll && startState.grounded && !startState.spikeRoom &&
          scrollGoal && !scrollGoal.kind && scrollGoal.x > pose.x+80 && remaining>0) {
        const passage = lowerPassage(cart,pose);
        if (passage && !memory.visitedLanding(room.key,passage.x,passage.y)) {
          await saveFork(live,probe,packet);
          const route = await searchRoom(probe,packet,room.width/16,passage,Math.min(24,budget,remaining),
            stats => {
              remaining -= stats.expanded;
              this.searches.push({...stats,room:room.key,target:passage,found:false});
            },undefined,memory,deadline);
          if (route && !route.partial) {
            this.plan = route.plan;
            this.target = passage;
            this.searches.at(-1)!.found = true;
          }
        }
      }
      if (!this.plan.length && explore && (room.autoscroll || room.movingPlatforms) && scrollGoal && !scrollGoal.kind &&
          scrollGoal.x > pose.x + 80 && remaining > 0) {
        await saveFork(live, probe, packet);
        const { plan, expanded, end } = await timedPlatformPlan(probe, packet, scrollGoal,
          Math.min(budget, remaining, Number.isFinite(deadline) && !room.autoscroll ? 1 : Infinity), room.autoscroll);
        remaining -= expanded;
        const landing: StageTarget = { name: "screen landing", kind: "screen", x: end.x, y: end.feet };
        this.searches.push({ room: room.key, target: plan.length ? landing : scrollGoal, expanded,
          found: Boolean(plan.length), bestDistance: plan.length ? 0 : Math.abs(scrollGoal.x-end.x),
          bestPose: `(${end.x}, ${end.feet})` });
        if (plan.length) {
          this.plan = plan;
          this.target = landing;
        }
      }
      const region = [room.key, Math.floor(pose.x/96), Math.floor(pose.feet/64), startState.held,
        startState.suit, crc32(cart.subarray(0,room.verticalRows ? room.verticalRows*16 : room.width/256*432))];
      let doors = targets.filter(t => t.name === "door").length;
      const compareDoors = explore && doors >= 4;
      let dropRoute: { plan: PlannedMove[]; target: StageTarget } | null = null;
      for (const target of targets) {
        if (this.plan.length || remaining <= 0 || performance.now()>=deadline) break;
        if (dropRoute && target.kind) break;
        const attempt = [...region,target.name,target.x,target.y].join("/");
        const portal = !target.kind && target.name !== "goal card";
        let cap = target.kind === "approach" || target.kind === "ledge" ? Math.min(48,budget) : budget;
        if (explore && target.name === "door" && doors-- > 3)
          cap = Math.min(cap, Math.max(8, Math.floor(remaining/(doors+1))));
        const remembered = portal || target.kind === "vine" || target.kind === "climb";
        if (explore && remembered && !startState.spikeRoom && (this.failedApproaches.get(attempt) ?? 0) >= cap) continue;
        // A landing a few tiles ahead moves with Mario, and the goal card is far away: neither search is
        // remembered by its target. Once one has found nothing twice from this part of the room, the
        // other targets (the ledges behind him, say) get the search instead, with a fresh try every third time.
        const stale = !remembered && (target.kind === "screen" || target.name === "goal card")
          ? [...region, target.name, Math.sign(target.x - pose.x), Math.sign(target.y - pose.feet)].join("/") : null;
        const misses = stale ? this.staleMisses.get(stale) ?? 0 : 0;
        if (stale && misses >= 2) {
          this.staleMisses.set(stale, misses + 1);
          if (misses % 3 !== 2 && targets.some(t => t !== target && t.kind === "ledge")) continue;
        }
        console.log("Rehearsing route to", target.name, target.x, target.y);
        await saveFork(live, probe, packet);
        let stats: SearchStats;
        const allowance = Math.min(cap, remaining);
        const result = await searchRoom(probe, packet, room.width / 16, target, allowance,
          observed => { stats = observed; }, mapExit, explore ? memory : undefined, deadline);
        remaining -= stats!.expanded;
        if (target.name === "goal card" && (!result || result.partial)) this.distantMisses.add(room.key);
        if (explore && remembered && !result) this.failedApproaches.set(attempt, allowance);
        if (stale) {
          if (result && !result.partial) this.staleMisses.delete(stale);
          else if (!result) this.staleMisses.set(stale, misses + 1);
        }
        this.searches.push({ ...stats!, room: room.key, target, found: Boolean(result && !result.partial) });
        if (result?.partial) {
          fallback ??= result.plan;
          if (Number.isFinite(deadline)) break;
          if (target.kind === "approach" && targets.every(t => t.kind || memory.visits(room.key,t))) break;
          continue;
        }
        if (result) {
          if (compareDoors && result.suspendedArrival) {
            dropRoute ??= { plan:result.plan, target };
            continue;
          }
          this.plan = result.plan;
          this.target = target;
          break;
        }
      }
      if (!this.plan.length && dropRoute) {
        this.plan = dropRoute.plan;
        this.target = dropRoute.target;
      }
      if (!this.plan.length && fallback) {
        // Commit only through the first grounded subgoal of the rehearsed route.
        const landing = fallback.findIndex(m => m.grounded && Math.hypot(m.end.x-pose.x,m.end.feet-pose.feet) >= 120 &&
          !memory.visitedLanding(room.key,m.end.x,m.end.feet));
        this.plan = landing < 0 ? fallback : fallback.slice(0,landing+1);
        const end = this.plan.at(-1)!.end;
        this.target = { name: "screen landing", x: end.x, y: end.feet, kind: "screen" };
      }
    }
    return this.cachedStep(packet,room,hash);
  }
  cachedStep(packet,room,hash=snapshotHash(packet)) {
    if (this.plan[0]?.hash !== hash || !this.target) return null;
    const pose = position(packet), vertical = Boolean(room.verticalRows);
    const shortGoal = this.target.kind === "combat" ? stepGoal(this.target.name,"combat",this.target) :
      routeStepGoal(this.plan, this.target, vertical ? pose.cameraY : pose.camera, vertical);
    return {move:this.plan[0], target:this.target, screenGoal:shortGoal.text, shortGoal};
  }
  selected(followed: boolean) {
    if (followed) this.plan.shift();
    else this.plan = [];
    this.lastQuery = null;
  }
}
