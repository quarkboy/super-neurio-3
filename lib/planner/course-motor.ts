import { repeat } from "../shared/arrays.ts";
import { RAM, ram, SUIT_NAMES } from "../smb3/memory.ts";
import { movingCeiling, observe, terrainCell, tileAt } from "../smb3/smb3.ts";
import {
  bossObjective,
  collectedPowerup,
  courseRngSamples,
  hasRngActor,
  inCourseAnimation,
  POWERUP_ACTORS,
  position,
  roomKey,
  standingDeckLabel,
} from "../smb3/state.ts";
import { trappedHandoff, witnessedEscape, witnessedRelease } from "./handoff-safety.ts";
import { LandingGraph } from "./landing-graph.ts";
import { supportUnderMario } from "./landing-motor.ts";
import {
  evasiveJumps,
  hasHeldShell,
  incomingGroundThreat,
  LIFT_BOARD,
  LIFT_RIDE,
  maneuvers,
  overheadPipeInputs,
  spadeMoves,
  stunnedShellCount,
  swimManeuvers,
  visibleBrickBlocks,
  visibleQBlocks,
} from "./maneuvers.ts";
import {
  groundSpeedChoices,
  type LiveMotionPolicy,
  liveMotionPolicy,
  motionPredictor,
} from "./motion-prediction.ts";
import { probeMoves } from "./probe-client.ts";
import {
  atSuspendedDoor,
  fixedRoom,
  usedSuspendedDoor,
  verticalStageRoom,
} from "./room-state.ts";
import { SeenMemory } from "./seen-memory.ts";
import { CLIMBING, VINE_BLOCK, vineBlocks } from "./stage-routes.ts";

export {
  atSuspendedDoor,
  bossObjective,
  collectedPowerup,
  courseRngSamples,
  evasiveJumps,
  fixedRoom,
  inCourseAnimation,
  LIFT_BOARD,
  LIFT_RIDE,
  overheadPipeInputs,
  position,
  roomKey,
  SeenMemory,
  spadeMoves,
  standingDeckLabel,
  swimManeuvers,
  usedSuspendedDoor,
  verticalStageRoom,
};

function roomRoutes(packet, graph, width) {
  const room = fixedRoom(packet);
  const {goal} = room;
  const distances = new Map();
  if (goal && !graph.lazy) {
    const all = graph.surfaces(),
      reverse = new Map();
    for (const { from, to } of graph.edges.values()) {
      if (!reverse.has(to)) reverse.set(to, []);
      reverse.get(to).push(from);
    }
    const distance = (s) =>
      Math.max(s.left - goal.x, goal.x - s.right, 0) + Math.abs(s.top - goal.y);
    const nearest = Math.min(...all.map(distance));
    const queue = all
      .filter((s) => distance(s) <= nearest + 24)
      .map((s) => s.key);
    for (const key of queue) distances.set(key, 0);
    for (let i = 0; i < queue.length; i++)
      for (const parent of reverse.get(queue[i]) ?? []) {
        if (!distances.has(parent)) {
          distances.set(parent, distances.get(queue[i]) + 1);
          queue.push(parent);
        }
      }
  }
  return { ...room, distances };
}

export class CourseAtlas {
  rooms = new Map();
  lazy;
  constructor(packets,lazy = false) {
    this.lazy=lazy;
    const [entrance, ...previews] = packets;
    const start = this.room(entrance);
    for (const p of previews) {
      const dest = this.room(p);
      if (p.junction) start.links.set(p.junction, dest.key);
    }
  }
  room(p) {
    const key = roomKey(p);
    const cart = Buffer.from(p.cart, "base64");
    const objects = cart.subarray(0x1b40, 0x1bd0);
    if (!this.rooms.has(key)) {
      const r = ram(p);
      if (r[0x3ef])
        throw Error("Vertical room geometry is unsupported: " + key);
      const width = Math.min(15, r[0x22] + 1) * 256;
      const graph = new LandingGraph(p, width / 16,this.lazy);
      this.rooms.set(key, {
        key,
        width,
        graph,
        objects: Buffer.from(objects),
        links: new Map(),
        rooms: this.rooms,
        ...roomRoutes(p, graph, width),
      });
    }
    const room = this.rooms.get(key);
    const tilesChanged = !room.graph.geometry.equals(
      cart.subarray(0, room.graph.geometry.length),
    );
    const supportsChanged = room.graph.refresh(p);
    // A doorway or a spawn-table edit can change the objective without
    // splitting or joining a standing surface.
    if (supportsChanged || tilesChanged || !room.objects.equals(objects)) {
      Object.assign(room, roomRoutes(p, room.graph, room.width));
      room.objects = Buffer.from(objects);
    }
    return room;
  }
  stats() {
    return [...this.rooms.values()].map(
      ({ key, width, graph, goal, distances, links }) => ({
        key,
        width,
        goal,
        surfaces: graph.surfaces().length,
        goalConnected: distances.size,
        junctions: Object.fromEntries(links),
        edges: graph.edges.size,
        ...graph.stats,
      }),
    );
  }
}

export async function menu(
  host,
  packet,
  room,
  witness = null,
  scrollWindows = false,
  seen = null,
  rngSamples = 0,
  noLookahead = false,
  pruneResting = false,
  predictMotion = false,
  options: { motionPolicy?: LiveMotionPolicy; groundSpeedPauses?: boolean; swimEntry?: boolean } = {},
) {
  const start = performance.now(),
    moves = maneuvers(packet, room),
    pose = position(packet),
    s = observe(packet);
  const seenBounds = seen ? seen.observe(packet) : null;
  const r = ram(packet);
  if (r[0x70a] === 16) {
    const bonusType = r[0x442];
    const bonusMoves = spadeMoves(bonusType);
    const bonusForecasts = await probeMoves(
      host,
      bonusMoves.map((m) => ({ masks: m.masks, jump: false })),
    );
    const byId = new Map();
    const considered = {};
    for (const [i, bm] of bonusMoves.entries()) {
      const p = bonusForecasts[i];
      const end = position(p);
      byId.set(bm.id, {
        p,
        kind: bm.kind,
        end,
        transition: roomKey(p) !== room.key,
        risk: "safe",
        masks: bm.masks.slice(0, p.frames),
        text: bm.text,
      });
      considered[bm.id] = {
        kind: bm.kind,
        category: bm.id === "wait30" ? "safe" : "objective",
        end: { x: pose.x, feet: pose.feet },
        path: [[pose.x, pose.feet]],
      };
    }
    const cardIdx = r[0x428];
    const cardRow = Math.floor(cardIdx / 6) + 1;
    const cardCol = (cardIdx % 6) + 1;
    const missesLeft = r[0x435];
    const scene =
      bonusType === 2
        ? "N-Spade Memory Match card game (3 rows x 6 columns). Cursor is at row " +
          cardRow +
          ", column " +
          cardCol +
          " (card #" +
          (cardIdx + 1) +
          "). Misses remaining: " +
          missesLeft +
          ". Use left/right/up/down to move the cursor and flip (A) to turn over cards and match pairs."
        : "Spade Bonus Game (picture matching). Three horizontal rows slide across the screen showing parts of a Mushroom, Flower, or Star. Press A (press_a_now / press_a_10 / press_a_20 / press_a_30) to stop the active sliding row and try to line up a matching picture.";
    return {
      byId,
      orders: Object.fromEntries([...byId].map(([k, v]) => [k, v.text])),
      considered,
      autoscroll: false,
      scene,
      planMs: Math.round(performance.now() - start),
      probes: bonusMoves.length,
    };
  }
  const spikeRoom = r[0x100] === 0xa0 && movingCeiling(r, Buffer.from(packet.cart, "base64"));
  moves.push(...evasiveJumps(r));
  const toadHouse = r[0x70a] === 7;
  if (scrollWindows || spikeRoom)
    moves.push({ kind: "wait", masks: repeat(0, 120), jump: false });
  if (toadHouse) {
    moves.push({
      kind: "open chest",
      masks: [0, ...repeat(2, 6), ...repeat(0, 80)],
      jump: false,
    });
    for (const cx of [72, 120, 168]) {
      const dx = cx - pose.x;
      const dir = dx >= 0 ? 128 : 64;
      const walk = Math.min(70, Math.max(0, Math.round(Math.abs(dx) / 1.4)));
      moves.push({
        kind: "open chest",
        masks: [...repeat(dir, walk), 0, ...repeat(2, 6), ...repeat(0, 80)],
        jump: false,
      });
    }
  }
  if (spikeRoom) {
    for (const runup of [8, 14]) {
      moves.push({
        kind: "jump",
        masks: Array.from(
          { length: 80 },
          (_, f) => (128 | 2) | (f >= runup && f < runup + 6 ? 1 : 0),
        ),
        jump: true,
      });
    }
    for (const portal of room.portals.filter(
      (a) => a.name === "door" && Math.abs(a.x - pose.x) < 85,
    )) {
      const dx = portal.x - pose.x,
        dir = dx >= 0 ? 128 : 64;
      for (const n of [
        Math.ceil(Math.sqrt(35 * Math.abs(dx))),
        Math.ceil(Math.abs(dx) / 2),
      ]) {
        moves.push({
          kind: "enter up",
          masks: [...repeat(dir, Math.min(n, 60)), ...repeat(16, 65)],
          jump: false,
        });
      }
    }
  }
  if (witness?.length)
    moves.push({
      kind: "previously surveyed jump",
      masks: witness,
      jump: false,
    });
  for (const portal of room.portals.filter(
    (a) =>
      a.name.endsWith("pipe") &&
      Math.abs(a.x - pose.x) < 82 &&
      Math.abs(a.y - pose.feet) < 128,
  )) {
    const dir = portal.x > pose.x ? 128 : 64;
    for (const n of [4, 8, 16, 24, 32]) {
      if (portal.y + 20 < pose.feet) {
        moves.push({
          kind: "enter overhead pipe",
          masks: overheadPipeInputs(dir,n),
          jump: false,
        });
        moves.push({
          kind: "enter overhead pipe",
          masks: [
            0,
            ...repeat(dir | 17, n),
            ...repeat(17, 40),
            ...repeat(16, 45),
          ],
          jump: false,
        });
        continue;
      }
      moves.push({
        kind: "enter down",
        masks: [...repeat(dir | 32, n), ...repeat(32, 60)],
        jump: false,
      });
    }
    if (portal.y + 20 < pose.feet)
      moves.push({
        kind: "enter overhead pipe",
        masks: [0, ...repeat(17, 90)],
        jump: false,
      });
  }
  const qBlocks = visibleQBlocks(packet, room, seen);
  const brickBlocks = visibleBrickBlocks(packet, room, seen);
  // Detect visible vertical breakable brick walls (2+ stacked bricks) with their (x, y) vertical band.
  const brickCols = new Map();
  for (const bb of brickBlocks) {
    const list = brickCols.get(bb.col) ?? [];
    list.push(bb.y);
    brickCols.set(bb.col, list);
  }
  const cartNow = Buffer.from(packet.cart, "base64");
  const visibleWalls = [];
  for (const [col, ys] of brickCols) {
    ys.sort((a, b) => a - b);
    let runStart = 0;
    for (let i = 1; i <= ys.length; i++) {
      if (i === ys.length || ys[i] - ys[i - 1] > 16) {
        if (i - runStart >= 2) {
          const wx = col * 16 + 8;
          const wy = ys[i - 1];
          const bottomRow = Math.floor(wy / 16);
          const blocksFloor =
            terrainCell(cartNow, col, bottomRow) !== "." ||
            (r[0xed] > 0 && terrainCell(cartNow, col, bottomRow + 1) !== ".");
          if (blocksFloor) {
            visibleWalls.push({ x: wx, y: wy, ahead: wx > pose.x });
          }
        }
        runStart = i;
      }
    }
  }
  visibleWalls.sort((a, b) => a.x - b.x || a.y - b.y);
  if (seen) {
    for (const w of visibleWalls) seen.recordWall(room.key, w.x, w.y);
    seen.pruneWallsInView(room.key, pose.camera, visibleWalls);
    for (const qb of qBlocks) seen.recordQBlock(room.key, qb.x, qb.y);
    seen.pruneQBlocksInView(room.key, pose.camera, qBlocks);
  }
  // Check if Mario is standing directly against an impassable solid non-breakable wall to the right
  // (sealed by a ceiling or >= 5 tiles tall so it cannot simply be jumped over).
  const wallCol = Math.floor((pose.x + 12) / 16);
  const footRow = Math.floor((pose.feet - 1) / 16);
  const isSolidNonBrick = (c, rw) => {
    const t = tileAt(cartNow, c, rw);
    return (
      t !== undefined &&
      !(t >= 0x67 && t <= 0x70) &&
      terrainCell(cartNow, c, rw) === "#"
    );
  };
  let solidWallAhead = false;
  if (isSolidNonBrick(wallCol, footRow) && isSolidNonBrick(wallCol, footRow - 1)) {
    let sealed = false;
    let height = 2;
    for (let dy = 2; dy <= 5; dy++) {
      const rw = footRow - dy;
      if (rw < 0) {
        sealed = true;
        break;
      }
      if (terrainCell(cartNow, wallCol - 1, rw) === "#") {
        sealed = true;
        break;
      }
      if (!isSolidNonBrick(wallCol, rw)) break;
      height++;
    }
    solidWallAhead = sealed || height >= 5;
  }
  if (seen && solidWallAhead) {
    seen.recordDeadEnd(room.key, pose.x, pose.feet);
  }
  // Detect reachable higher ledge / vertical opening overhead within jump reach.
  let overheadLedge = null;
  const marioCol = Math.floor(pose.x / 16);
  for (let dc = -3; dc <= 4 && !overheadLedge; dc++) {
    const c = marioCol + dc;
    if (c < 0 || c >= Math.floor(room.width / 16)) continue;
    const lx = c * 16 + 8;
    if (seen && !seen.knowsX(room.key, lx)) continue;
    // Check if there is a clear vertical chimney at column c or adjacent column up to a higher standing surface.
    for (let dy = 3; dy <= 6; dy++) {
      const ledgeRow = footRow - dy + 1;
      if (ledgeRow < 2) continue;
      const cell = terrainCell(cartNow, c, ledgeRow);
      if (cell !== "=" && cell !== "#") continue;
      if (
        terrainCell(cartNow, c, ledgeRow - 1) !== "." ||
        terrainCell(cartNow, c, ledgeRow - 2) !== "."
      ) {
        continue;
      }
      // Must be reachable: either semi-solid '=' right above open air, or solid '#' with open air beside it.
      const clearUnder =
        cell === "="
          ? terrainCell(cartNow, c, ledgeRow + 1) === "."
          : terrainCell(cartNow, c - 1, ledgeRow) === "." ||
            terrainCell(cartNow, c + 1, ledgeRow) === ".";
      if (!clearUnder) continue;
      // Ensure no solid '#' ceiling directly blocks rising from Mario's head up to ledgeRow.
      let blocked = false;
      const openCol =
        cell === "="
          ? c
          : terrainCell(cartNow, c - 1, ledgeRow) === "."
            ? c - 1
            : c + 1;
      for (let rCheck = footRow - 1; rCheck >= ledgeRow; rCheck--) {
        if (terrainCell(cartNow, openCol, rCheck) === "#") {
          blocked = true;
          break;
        }
      }
      if (!blocked) {
        overheadLedge = { x: lx, y: ledgeRow * 16 };
        break;
      }
    }
  }
  const knownDeadEnds = seen ? seen.knownDeadEnds(room.key) : [];
  const earlierLandmarks = seen
    ? seen.offscreenLandmarks(room.key, pose.camera)
    : [];
  const holdingShell = hasHeldShell(r);
  const inWater = r[0x575] !== 0;
  // While carrying a shell, preserve B (mask |= 2) on all normal moves so Mario doesn't accidentally drop/kick it.
  if (holdingShell) {
    for (const mv of moves) {
      mv.masks = mv.masks.map((m) => m | 2);
    }
    const heldSlot = r.subarray(0x661, 0x666).indexOf(4);
    const pushKick = (mv) => {
      if (moves.length < 96) moves.push({ ...mv, stop_on_shell_brick: heldSlot });
    };
    pushKick({
      kind: "kick shell right",
      masks: [128, 128, ...repeat(0, 46)],
      jump: false,
    });
    pushKick({
      kind: "kick shell left",
      masks: [64, 64, ...repeat(0, 46)],
      jump: false,
    });
    // When standing flush against a brick wall, step back briefly while holding B, then turn and kick cleanly into the wall.
    pushKick({
      kind: "kick shell right",
      masks: [...repeat(64 | 2, 14), 128 | 2, 128 | 2, 128, 128, ...repeat(0, 46)],
      jump: false,
    });
    pushKick({
      kind: "kick shell left",
      masks: [...repeat(128 | 2, 14), 64 | 2, 64 | 2, 64, 64, ...repeat(0, 46)],
      jump: false,
    });
  } else {
    // Check for stunned shells (state === 3) nearby to pick up or kick.
    for (let i = 0; i < 5; i++) {
      if (r[0x661 + i] !== 3) continue;
      const sx = r[0x91 + i] + 256 * r[0x76 + i] + 8;
      const sy = r[0xa3 + i] + 256 * r.readInt8(0x88 + i) + 16;
      const dx = sx - pose.x;
      if (Math.abs(dx) > 96 || Math.abs(sy - pose.feet) > 48) continue;
      const dir = dx >= 0 ? 128 : 64;
      const walk = Math.min(48, Math.max(8, Math.round(Math.abs(dx) / 1.5) + 6));
      if (moves.length < 94) {
        moves.push({
          kind: "pick up shell",
          masks: [...repeat(dir | 2, walk), ...repeat(2, 8)],
          jump: false,
        });
      }
      if (moves.length < 94) {
        moves.push({
          kind: dx >= 0 ? "kick shell right" : "kick shell left",
          stop_on_shell_brick: i,
          masks: [...repeat(dir, walk), ...repeat(0, 44)],
          jump: false,
        });
      }
    }
  }
  // Slope sliding (hold Down on slopes) & run-duck-sliding (when tall: build speed then duck under 1-tile gaps).
  if (s.grounded && !inWater) {
    const holdB = holdingShell ? 2 : 0;
    if (moves.length < 96) {
      moves.push({
        kind: "slide down",
        masks: repeat(32 | holdB, 54),
        jump: false,
      });
    }
    if (r[0xed] > 0) {
      if (moves.length < 96) {
        moves.push({
          kind: "duck-slide right",
          masks: [...repeat(128 | 2, 22), ...repeat(32 | holdB, 30)],
          jump: false,
        });
      }
      if (moves.length < 96) {
        moves.push({
          kind: "duck-slide left",
          masks: [...repeat(64 | 2, 22), ...repeat(32 | holdB, 30)],
          jump: false,
        });
      }
    }
  }
  if (inWater) moves.push(...swimManeuvers().slice(0, Math.max(0, 96-moves.length)));
  const raccoon = r[0xed] === 3 || r[0xed] === 5;
  if (raccoon) {
    const flutter = (dir, cycles) => {
      const seq = [];
      for (let c = 0; c < cycles; c++) {
        seq.push(dir | 1, dir | 1, dir, dir, dir, dir);
      }
      return seq;
    };
    const pushIfRoom = (mv) => {
      if (moves.length < 96) moves.push(mv);
    };
    // Tail swipes (B tap) in place and facing left/right.
    pushIfRoom({
      kind: "tail swipe",
      masks: [2, 2, ...repeat(0, 18)],
      jump: false,
    });
    pushIfRoom({
      kind: "tail swipe right",
      masks: [128, 128, 128 | 2, 128 | 2, ...repeat(0, 18)],
      jump: false,
    });
    pushIfRoom({
      kind: "tail swipe left",
      masks: [64, 64, 64 | 2, 64 | 2, ...repeat(0, 18)],
      jump: false,
    });
    // A small hop first puts the tail level with a brick one tile up.
    for (const dir of [128, 64])
      pushIfRoom({
        kind: dir === 128 ? "tail swipe right" : "tail swipe left",
        masks: [dir | 1, dir | 1, dir | 1, dir, dir, dir | 2, dir | 2, dir | 2, ...repeat(0, 22)],
        jump: true,
      });
    // Tail flutter / glide jumps (jump then tap A repeatedly to slow descent).
    if (s.grounded) {
      pushIfRoom({
        kind: "tail glide right",
        masks: [...repeat(128 | 2 | 1, 20), ...flutter(128, 12)],
        jump: true,
      });
      pushIfRoom({
        kind: "tail glide left",
        masks: [...repeat(64 | 2 | 1, 20), ...flutter(64, 12)],
        jump: true,
      });
      pushIfRoom({
        kind: "tail hover",
        masks: [...repeat(1, 20), ...flutter(0, 10)],
        jump: true,
      });
    } else {
      pushIfRoom({
        kind: "tail flutter right",
        masks: flutter(128, 10),
        jump: true,
      });
      pushIfRoom({
        kind: "tail flutter left",
        masks: flutter(64, 10),
        jump: true,
      });
      pushIfRoom({
        kind: "tail flutter",
        masks: flutter(0, 10),
        jump: true,
      });
    }
  }
  const hasVisiblePowerup = (s.nearby ?? []).some(
    (a) => a.state === 2 && POWERUP_ACTORS.has(a.id),
  );
  for (const qb of qBlocks) {
    if (moves.length >= 92) break;
    const dx = qb.x - pose.x;
    const dy = pose.feet - qb.y;
    if (Math.abs(dx) > 84 || dy < 12 || dy > 112) continue;
    const holdB = holdingShell ? 2 : 0;
    const dir = dx >= 0 ? 128 : 64;
    if (Math.abs(dx) <= 24) {
      moves.push({
        kind: "hit ? block",
        masks: [...repeat(1 | holdB, 18), ...repeat(holdB, 42)],
        jump: true,
      });
      moves.push({
        kind: "hit ? block",
        masks: [...repeat(dir | 1 | holdB, 18), ...repeat(holdB, 42)],
        jump: true,
      });
    } else {
      const walk = Math.min(48, Math.max(4, Math.round(Math.abs(dx) / 1.8)));
      moves.push({
        kind: "hit ? block",
        masks: [
          ...repeat(dir | holdB, walk),
          ...repeat(1 | holdB, 18),
          ...repeat(holdB, 42),
        ],
        jump: true,
      });
      if (moves.length < 94) {
        moves.push({
          kind: "hit ? block",
          masks: [
            ...repeat(dir | 2, Math.max(2, Math.round(walk * 0.65))),
            ...repeat(dir | 1 | holdB, 16),
            ...repeat(holdB, 42),
          ],
          jump: true,
        });
      }
    }
  }
  const effectiveRngSamples = courseRngSamples(packet, rngSamples);
  // Archived session settings come from JSON. Experimental audit policies
  // cannot certify a playable landing or its neutral follow-up.
  const policy = options.motionPolicy ?? liveMotionPolicy;
  if (policy !== "original" && policy !== "staticTerrain" && policy !== liveMotionPolicy) {
    throw new Error("Unsupported live motion policy: " + policy);
  }
  const retainEndpoints = pruneResting && effectiveRngSamples > 0;
  const predictor = predictMotion && retainEndpoints && effectiveRngSamples === 1 && !noLookahead && !bossObjective(packet)
    ? motionPredictor(packet, room, seenBounds, policy) : null;
  const estimates = moves.map(m => m.kind === LIFT_RIDE || m.kind === LIFT_BOARD ? undefined : predictor?.predict(m));
  const trials = moves.filter((_, i) => !estimates[i]);
  const forecasts = await probeMoves(
    host,
    effectiveRngSamples > 0
      ? trials.map((m) => ({ ...m, rng_samples: effectiveRngSamples }))
      : trials,
    retainEndpoints ? "retain" : undefined,
  );
  const groups = new Map();
  const beforeCart = Buffer.from(packet.cart, "base64");
  const beforeInv = beforeCart
    .subarray(0x1d80, 0x1d9c)
    .filter(Boolean).length;
  const vineBricks = r[0x3ef] ? [] : vineBlocks(beforeCart, room.width / 16);
  // Grab blocks within a few tiles of Mario; a lift removes one from the map.
  const grabCount = (c: Buffer) => {
    let n = 0;
    for (let col = Math.floor(pose.x / 16) - 3; col <= Math.floor(pose.x / 16) + 3; col++)
      for (let row = Math.floor(pose.feet / 16) - 3; row <= Math.floor(pose.feet / 16); row++)
        if (tileAt(c, col, row) === 0x32) n++;
    return n;
  };
  const grabBlocksBefore = r[0x3ef] ? 0 : grabCount(beforeCart);
  const beforeSuit = r[0xed];
  const beforeQueueSuit = r[0x578] & 0x0f;
  const beforeFlashInv = r[0x552];
  const beforeSuitLost = r[0x554];
  const beforeLives = r[0x736];
  const beforeStar = r[0x553];
  const beforeStunnedShells = stunnedShellCount(r);
  for (const [i, p] of forecasts.entries()) {
    const m = trials[i],
      end = position(p),
      next = observe(p),
      change = roomKey(p) !== room.key;
    // A lift ride that did not take Mario down toward the goal is only a detour.
    if (m.kind === LIFT_RIDE && !change &&
      (end.feet < pose.feet + 24 || (end.x - pose.x) * (room.goal.x >= pose.x ? 1 : -1) < 8)) continue;
    // Boarding counts only when Mario has come to rest on the lift before it drops.
    if (m.kind === LIFT_BOARD && (change || Math.abs(end.feet - pose.feet) > 2 || Math.abs(end.vx) > 0.4 ||
      Math.abs((end.x & 15) - 8) > 4 || standingDeckLabel(p) !== "falling donut block")) continue;
    // The menu uses the sampled duration. The live kick watches its own shell
    // so timing differences between its RNG and the forecast cannot miss impact.
    const kick = m.stop_on_shell_brick == null ? undefined : {slot:m.stop_on_shell_brick, masks:m.masks};
    const endRam = ram(p);
    const endCart = Buffer.from(p.cart, "base64");
    const hitQBlock =
      !change &&
      qBlocks.some((qb) => {
        const t = tileAt(endCart, qb.col, qb.row);
        return t === undefined || t < 0x60 || t > 0x65;
      });
    // A bumped vine brick turns into a used block and the vine grows from it.
    const sproutedVine = !change && vineBricks.some((b) => tileAt(endCart, b.x >> 4, b.y >> 4) !== VINE_BLOCK);
    const onVine = !change && endRam[CLIMBING] !== 0;
    const liftedBlock = !change && m.kind === "lift grab block" && grabCount(endCart) < grabBlocksBefore;
    const canBreakBrick =
      m.kind.startsWith("kick shell") ||
      m.kind.startsWith("tail ") ||
      (beforeSuit > 0 && m.jump);
    const brokenBrick =
      !change && canBreakBrick
        ? brickBlocks.find((bb) => {
            const t = tileAt(endCart, bb.col, bb.row);
            return t === undefined || t < 0x67 || t > 0x70;
          }) ?? null
        : null;
    const brokeBrick = brokenBrick !== null;
    const pickedUpShell = !holdingShell && hasHeldShell(endRam);
    const kickedShell = holdingShell && !hasHeldShell(endRam) && !next.death;
    const stunnedNewShell =
      !change &&
      !next.death &&
      stunnedShellCount(endRam) > beforeStunnedShells;
    const gainedLife = endRam[0x736] > beforeLives;
    const queuedSuit = endRam[0x578] & 0x0f;
    const gainedSuit =
      endRam[0xed] > beforeSuit ||
      (queuedSuit > 0 && queuedSuit !== beforeQueueSuit);
    // Only advertise powerup pickup when a powerup was already visible on screen
    // (never spoil the contents of an unhit ? block).
    // A Starman caught: its timer jumps up.
    const gainedStar = endRam[0x553] > beforeStar + 40;
    const powerupGain =
      gainedStar ? "Starman" :
      hasVisiblePowerup && (gainedLife || gainedSuit)
        ? gainedLife
          ? "1-Up"
          : SUIT_NAMES[Math.max(endRam[0xed], queuedSuit > 0 ? queuedSuit - 1 : 0)] ??
            "powerup"
        : null;
    const rawPath = p.path ?? [
      [pose.x, pose.feet],
      [end.x, end.feet],
    ];
    const unseenDir =
      seen && !change
        ? seen.unseenDirection(room.key, rawPath, end, pose)
        : null;
    const invGain =
      toadHouse &&
      Buffer.from(p.cart, "base64")
        .subarray(0x1d80, 0x1d9c)
        .filter(Boolean).length > beforeInv;
    const interaction = m.kind.startsWith("enter") || m.kind === "open chest";
    const transition =
      !!p.exit_contact || change ||
      invGain ||
      ram(p)[0x3de] !== ram(packet)[0x3de] ||
      (ram(p)[0x571] !== 0 && interaction);
    if (interaction && !transition && !p.card) continue;
    if (m.evasive && next.death && !p.rng?.survived) continue;
    if (unseenDir) {
      const clipped = seen.clipPath(room.key, rawPath);
      const exitPt = clipped.at(-1);
      const actionLabel =
        m.kind === "wait"
          ? "Wait with neutral input"
          : m.kind === "jump"
            ? "Jump"
            : m.kind;
      const edgeText =
        unseenDir === "to the right"
          ? "past seen x=" + seenBounds.maxX
          : unseenDir === "to the left"
            ? "past seen x=" + seenBounds.minX
            : unseenDir;
      const key = [
        "unseen",
        m.kind === "wait" ? "wait" + m.masks.length : m.kind,
        unseenDir,
        Math.round(exitPt[1] / 32),
      ].join("/");
      const entry = {
        p,
        kind: m.kind,
        end: { x: exitPt[0], feet: exitPt[1], vx: end.vx, camera: end.camera, cameraY: end.cameraY },
        transition: false,
        risk: "unknown",
        unseenDir,
        clippedPath: clipped,
        kick,
        masks: m.masks.slice(0, p.frames),
        text:
          actionLabel +
          " · outcome unknown, off screen (" +
          unseenDir +
          ", " +
          edgeText +
          ").",
      };
      if (!groups.has(key)) groups.set(key, entry);
      continue;
    }
    const deckLabel =
      p.deck &&
      ram(p)
        .subarray(0x671, 0x676)
        .some((id, idx) => id === 0x36 && ram(p)[0x661 + idx] === 2)
        ? "sinking deck"
        : "moving platform";
    const onwardKnown =
      p.onward != null && (!seen || seen.knowsX(room.key, p.onward));
    const tookDamage =
      !next.death &&
      (endRam[0xed] < beforeSuit ||
        endRam[0x552] > beforeFlashInv ||
        (endRam[0x554] > 0 && beforeSuitLost === 0));
    const damageLabel =
      endRam[0xed] < beforeSuit
        ? "takes damage (loses powerup -> " +
          (SUIT_NAMES[endRam[0xed]] ?? "Small") +
          ")"
        : "takes damage";
    const risk = next.death
      ? "dies (" + next.death + ")"
      : tookDamage
        ? damageLabel
        : p.deck
        ? p.onward == null
          ? deckLabel + "; no stationary exit verified"
          : onwardKnown
            ? deckLabel +
              "; next jump can reach stationary ground at x=" +
              p.onward
            : deckLabel + "; next jump extends into unseen area"
        : next.wallClip
          ? "brief wall contact"
          : onVine
            ? "holding the vine"
          : !next.grounded
            ? "airborne"
            : "grounded";
    if (m.kind !== "wait" && !p.rng?.survived && (next.death || next.wallClip)) continue;
    if (
      m.kind !== "wait" &&
      !m.evasive &&
      !m.kind.startsWith("tail ") &&
      !m.kind.startsWith("kick shell") &&
      !p.card &&
      !transition &&
      !hitQBlock &&
      !sproutedVine &&
      !liftedBlock &&
      !brokeBrick &&
      !pickedUpShell &&
      !kickedShell &&
      !stunnedNewShell &&
      !powerupGain &&
      !s.nearby?.some((a) => [0x4a, 0x4b, 0x4c, 0xe, 0x81, 0x52].includes(a.id)) &&
      Math.abs(end.x - pose.x) < 4 &&
      Math.abs(end.feet - pose.feet) < 4
    )
      continue;
    const flags = p.card
      ? "card"
      : transition
        ? "portal"
        : powerupGain
          ? "powerup"
          : pickedUpShell
            ? "pickup_shell"
            : brokeBrick
              ? "brick"
              : stunnedNewShell
                ? "stun_shell"
                : kickedShell
                  ? "kick_shell"
                : sproutedVine
                  ? "vine"
                : liftedBlock
                  ? "grab"
                : hitQBlock
                  ? "qblock"
                  : m.kind === "wait"
                    ? "wait" + m.masks.length
                    : m.kind === "hit ? block"
                      ? "jump"
                      : m.kind;
    const key = [
      flags,
      Math.round(end.x / 32),
      Math.round(end.feet / 12),
      risk,
    ].join("/");
    const entry = {
      p,
      kind: m.kind,
      end,
      transition,
      risk,
      hitQBlock,
      sproutedVine,
      liftedBlock,
      brokeBrick,
      kick,
      pickedUpShell,
      kickedShell,
      stunnedNewShell,
      powerupGain,
      masks: m.masks.slice(0, p.frames),
      text:
        (p.card
          ? "Collect the goal card"
          : invGain
            ? "Open treasure chest and collect item"
            : powerupGain
              ? "Collect powerup (" + powerupGain + ")"
              : pickedUpShell
                ? "Pick up shell"
                : brokeBrick
                  ? m.kind.startsWith("kick shell")
                    ? m.kind + " & break brick at (" + brokenBrick.x + ", " + brokenBrick.y + ")"
                    : "Break brick at (" + brokenBrick.x + ", " + brokenBrick.y + ")"
                  : stunnedNewShell
                    ? "Stomp enemy (stuns shell)"
                    : kickedShell
                    ? m.kind
                    : sproutedVine
                      ? "Bump the brick; a vine grows from it"
                    : liftedBlock
                      ? "Lift the grab block out of the way"
                    : hitQBlock
                      ? m.kind.startsWith("jump out") || m.kind.startsWith("swim ")
                        ? m.kind + " + hit ? block"
                        : "Hit ? block"
                      : m.kind === "wait"
                        ? "Wait with neutral input"
                        : m.kind === "jump" || m.kind === "hit ? block"
                          ? "Jump"
                          : m.kind === "pick up shell"
                            ? "run"
                            : m.kind) +
        " · " +
        p.frames +
        " frames to (" +
        end.x +
        ", " +
        end.feet +
        "), vx " +
        end.vx +
        " · " +
        (transition ? "room transition" : risk),
    };
    const old = groups.get(key);
    if (transition) {
      const dist = (p) => Math.hypot(p.x - pose.x, p.y - pose.feet);
      const nearest = room.portals.reduce(
        (a, b) => (!a || dist(b) < dist(a) ? b : a),
        null,
      );
      const loaded = change && room.rooms.get(roomKey(p));
      const preview =
        loaded ||
        (nearest &&
          dist(nearest) < 90 &&
          room.rooms.get(room.links.get(nearest.junction)));
      if (seen) {
        const path = p.path ?? [[pose.x, pose.feet]];
        const warp = path.findIndex(([x, y], i) => i > 0 &&
          (Math.abs(x - path[i - 1][0]) > 32 || Math.abs(y - path[i - 1][1]) > 32));
        const approach = warp < 0 ? path : path.slice(0, warp);
        const mouths = room.portals.filter(portal => seen.knowsX(room.key, portal.x) &&
          approach.some(([x, y]) => Math.abs(x - portal.x) <= 14 && Math.abs(y - portal.y) <= 48));
        const arrivals = mouths.length === 1 ? seen.entrances.destinations(room.key, mouths[0]) : [];
        entry.text += arrivals.length
          ? ". Previously arrived at " + arrivals.map(a => "x=" + a.x + ", feet=" + a.feet +
            (a.room === room.key ? " in this room" : " in another room")).join(" or ") + "."
          : ". Destination unexplored.";
      } else if (preview?.goal) {
        entry.text +=
          ". " +
          (loaded
            ? "Destination contains "
            : "Mapped destination for this entrance contains ") +
          preview.goal.name +
          " at x=" +
          preview.goal.x +
          ".";
      }
    }
    const betterRng =
      p.rng && old?.p.rng
        ? p.rng.objectives !== old.p.rng.objectives
          ? p.rng.objectives > old.p.rng.objectives
          : p.rng.boss_hits !== old.p.rng.boss_hits
            ? p.rng.boss_hits > old.p.rng.boss_hits
            : p.rng.survived !== old.p.rng.survived
              ? p.rng.survived > old.p.rng.survived
              : (p.rng.damaged ?? 0) !== (old.p.rng.damaged ?? 0)
                ? (p.rng.damaged ?? 0) < (old.p.rng.damaged ?? 0)
                : null
        : null;
    if (
      !old ||
      betterRng === true ||
      (betterRng === null &&
        (Math.abs(end.x - pose.x) > Math.abs(old.end.x - pose.x) ||
          (end.x === old.end.x && p.frames < old.p.frames)))
    )
      groups.set(key, entry);
  }
  const choices = [...groups.values()].sort(
    (a, b) => a.end.x - b.end.x || a.end.feet - b.end.feet,
  );
  const boss = bossObjective(packet);
  if (boss)
    for (const v of choices) {
      if (v.p.rng) {
        const { samples, survived, damaged = 0, boss_hits, objectives } = v.p.rng;
        const survPct = Math.round((survived / samples) * 100);
        const dmgPct = Math.round((damaged / samples) * 100);
        const hitPct = Math.round((boss_hits / samples) * 100);
        const objPct = Math.round((objectives / samples) * 100);
        const dmgNote = dmgPct > 0 ? ", " + dmgPct + "% take damage" : "";
        if (objPct > 0) {
          const item =
            boss.kind === "koopaling"
              ? "royal wand"
              : boss.name === "Hammer Bro"
                ? "treasure chest"
                : "fortress orb";
          v.text =
            "Collect the " +
            item +
            " (" +
            objPct +
            "% success, " +
            survPct +
            "% survive" +
            dmgNote +
            " across " +
            samples +
            " RNG seeds). " +
            v.text;
        } else if (hitPct > 0) {
          const verb = boss.name === "Hammer Bro" ? "Defeat " : "Stomp ";
          v.text =
            verb +
            boss.name +
            " (" +
            hitPct +
            "% hit, " +
            survPct +
            "% survive" +
            dmgNote +
            " across " +
            samples +
            " RNG seeds). " +
            v.text;
        } else if (survPct < 100 || dmgPct > 0) {
          v.text =
            "[" +
            survPct +
            "% survive" +
            dmgNote +
            " across " +
            samples +
            " RNG seeds] " +
            v.text;
        }
        continue;
      }
      const future = bossObjective(v.p);
      if (boss.kind === "koopaling") {
        if (future?.state >= 3 && boss.state < 3)
          v.text = "Collect the royal wand. " + v.text;
        else if (future?.hits > boss.hits)
          v.text = "Stomp " + boss.name + " (" + future.hits + "/3). " + v.text;
      } else if (boss.name === "Boom Boom") {
        if (future?.orbCollected && !boss.orbCollected)
          v.text = "Collect the fortress orb. " + v.text;
        else if (future?.hits > boss.hits)
          v.text = "Stomp Boom Boom (" + future.hits + "/3). " + v.text;
      }
    }
  else
    for (const v of choices) {
      if (v.p.rng && (v.p.rng.survived < v.p.rng.samples || (v.p.rng.damaged ?? 0) > 0)) {
        const survPct = Math.round((v.p.rng.survived / v.p.rng.samples) * 100);
        const dmgPct = Math.round(((v.p.rng.damaged ?? 0) / v.p.rng.samples) * 100);
        const dmgNote = dmgPct > 0 ? ", " + dmgPct + "% take damage" : "";
        v.text =
          "[" +
          survPct +
          "% survive" +
          dmgNote +
          " across " +
          v.p.rng.samples +
          " RNG seeds] " +
          v.text;
      }
    }
  const checked = choices.filter(
    (v) =>
      !v.unseenDir &&
      !v.p.card &&
      !v.transition &&
      !observe(v.p).death &&
      (!v.p.rng || v.p.rng.survived === v.p.rng.samples),
  );
  if (!noLookahead && checked.length) {
    const canUseNeutral = pruneResting && !hasRngActor(packet);
    const known = seen?.bounds(room.key);
    const remaining = checked.filter(v => {
      if (!predictMotion || !canUseNeutral || !retainEndpoints || boss || v.p.deck || v.risk !== "grounded" ||
          roomKey(v.p) !== room.key || !motionPredictor(v.p, room, known, policy)?.rest()) return true;
      v.predictedRest = true;
      v.text += ". Mario is expected to coast to rest on this platform with neutral input.";
      return false;
    });
    const next = await probeMoves(
      host,
      remaining.map((v) => ({
        masks: v.masks,
        jump: false,
        check_next: true,
        immediate_evasion: incomingGroundThreat(ram(v.p)),
        // Swimming counts as a way on once Mario is in water or dry routes have failed.
        swim_follow: Boolean(r[0x575] || options.swimEntry),
        prune_resting: canUseNeutral && !hasRngActor(v.p),
        first_known_escape: pruneResting && effectiveRngSamples > 1 && !!known,
        known_landing_x: known && [known.minX, known.maxX],
        scroll_window: scrollWindows,
        rng_samples: rngSamples > 0 ? 1 : 0,
      })),
      retainEndpoints ? "reuse" : undefined,
    );
    for (const [i, v] of remaining.entries()) {
      const review = next[i];
      if (review.ram !== v.p.ram || review.cart !== v.p.cart) {
        if (!v.p.rng) throw Error("Follow-up fork diverged");
      }
      const f = review.follow;
      v.neutralDeath = review.neutral_death;
      v.neutralDamage = review.neutral_damage;
      if (review.neutral_safe) {
        if (scrollWindows) v.follow = witnessedRelease(review,effectiveRngSamples);
        v.stableLanding = !!review.rested;
        v.neutralSafe = true;
        v.text += ". In the forecast, Mario survived the next 120 frames without damage after releasing the controls.";
        continue;
      }
      if (review.neutral_damage)
        v.text += ". Holding neutral leads to damage in " + review.neutral_damage + " frames.";
      v.follow = witnessedEscape(review) ?? f;
      const staticKnown = f.exits > 0 && (!seen || seen.knowsX(room.key, f.x));
      const deckKnown =
        (f.deck_exits ?? 0) > 0 && (!seen || seen.knowsX(room.key, f.deck_x));
      const unseenFollow =
        seen &&
        ((f.exits > 0 && !staticKnown) ||
          ((f.deck_exits ?? 0) > 0 && !deckKnown));
      const hasFollow = staticKnown || deckKnown;
      v.strandedLanding = trappedHandoff(review);
      // A grounded endpoint can still leave Mario with only a fatal wait.
      // Publish the landing check alongside the path for route selection.
      v.stableLanding = v.risk === "grounded" && (hasFollow ||
        (f.safe_wait === 45 && !review.neutral_damage && !review.neutral_death));
      if (v.risk === "airborne") {
        const status = hasFollow
          ? "airborne with tested continuation"
          : unseenFollow
            ? "airborne; continuation enters unseen area"
            : "airborne; no tested landing";
        v.text = v.text.replace(/ · airborne$/, " · " + status);
      }
      const death = scrollWindows ? review.neutral_death : null;
      if (death && v.risk === "airborne" && !hasFollow && !unseenFollow) {
        v.text =
          "Unrecoverable fall: neutral input leads to death in " +
          death +
          " frames. " +
          v.text;
      }
      if (scrollWindows) {
        v.text += ". Visible right edge then x=" + (v.end.camera + 256);
      }
      const deckNote =
        deckKnown && (!staticKnown || f.deck_x > f.x)
          ? f.deck_exits +
            " tested jumps to moving deck (furthest x=" +
            f.deck_x +
            ")"
          : "";
      const staticNote = f.partial && staticKnown
        ? "a tested jump reaches solid ground or the card at x=" + f.x
        : staticKnown
        ? f.exits +
          " tested paths to solid ground or card" +
          (deckNote ? " (furthest x=" + f.x + ")" : "; furthest x=" + f.x)
        : "";
      const unseenNote = unseenFollow
        ? "further paths extend into unseen area (outcome unknown)"
        : "";
      v.text +=
        ". Next move: " +
        ([staticNote, deckNote, unseenNote].filter(Boolean).join("; ") ||
          "no tested landing") +
        ". Can stay grounded with neutral input for " +
        f.safe_wait +
        "/45 frames.";
      if (death && !(v.risk === "airborne" && !hasFollow && !unseenFollow)) {
        v.text += " Holding neutral leads to death in " + death + " frames.";
      }
      const surface = supportUnderMario(v.p, room.graph.surfaces());
      if (
        surface &&
        room.distances.has(surface.key) &&
        (!seen || (room.goal && seen.knowsX(room.key, room.goal.x)))
      )
        v.text +=
          " Static map: " +
          room.distances.get(surface.key) +
          " platform changes from goal region.";
    }
  }
  // Keep forecasts that discovered an interaction. Give ordinary estimated
  // endpoints the same position bins and representative policy as native moves.
  const predictedGroups = new Map();
  for (const [i, estimate] of estimates.entries()) {
    if (!estimate) continue;
    const m = moves[i], { end, frames } = estimate;
    if (m.kind !== "wait" && Math.abs(end.x-pose.x) < 4 && Math.abs(end.feet-pose.feet) < 4) continue;
    const key = [m.kind === "wait" ? "wait" + frames : m.kind, Math.round(end.x/32), Math.round(end.feet/12), "grounded"].join("/");
    const sampled = groups.get(key);
    if (sampled && Math.abs(sampled.end.x-end.x) < 8 && Math.abs(sampled.end.vx-end.vx) < 0.5) continue;
    const old = predictedGroups.get(key);
    if (old && (Math.abs(old.end.x-pose.x) > Math.abs(end.x-pose.x) ||
        (old.end.x === end.x && old.masks.length <= frames))) continue;
    predictedGroups.set(key, {
      kind: m.kind, end, estimate, masks: m.masks.slice(0, frames),
      risk: "grounded", predictedRest: true,
      text: `${m.kind} · estimated ${frames} frames to (${end.x}, ${end.feet}), vx ${end.vx}. With neutral input, expect to stop near x=${estimate.restX}.`,
    });
  }
  if (predictedGroups.size) {
    choices.push(...predictedGroups.values());
    choices.sort((a,b) => a.end.x - b.end.x || a.end.feet - b.end.feet);
  }
  const byId = new Map(
    choices.map((v, i) => [
      v.kind === "wait" ? "wait" + v.masks.length : "M" + (i + 1),
      v,
    ]),
  );
  if (options.groundSpeedPauses) {
    for (const choice of groundSpeedChoices(predictor, pose.vx)) {
      byId.set(choice.id, choice);
    }
  }
  const considered = Object.fromEntries(
    [...byId].map(([k, v]) => {
      const hasFollow =
        (v.follow?.exits ?? 0) > 0 || (v.follow?.deck_exits ?? 0) > 0;
      const category = v.strandedLanding ? "danger" : v.estimate ? "predicted" : v.unseenDir
        ? "unknown"
        : v.p.card ||
            v.transition ||
            v.powerupGain ||
            v.hitQBlock ||
            v.sproutedVine ||
            v.liftedBlock ||
            v.kind === LIFT_BOARD || v.kind === LIFT_RIDE ||
            v.brokeBrick ||
            v.pickedUpShell ||
            v.stunnedNewShell ||
            /^(Collect |Stomp |Defeat |Hit \? block|Pick up shell|Break brick)/.test(v.text)
          ? "objective"
          : v.risk.startsWith("dies") ||
              v.risk.startsWith("takes damage") ||
              (v.risk === "airborne" && !hasFollow && !v.neutralSafe)
            ? "danger"
            : v.p.deck
              ? "platform"
              : v.risk === "airborne"
                ? "airborne"
                : "safe";
      const path =
        v.estimate?.path ?? v.clippedPath ??
        v.p.path ?? [
          [pose.x, pose.feet],
          [v.end.x, v.end.feet],
        ];
      return [
        k,
        {
          kind: v.kind,
          category,
          stableLanding: v.stableLanding === true,
          end: { x: path.at(-1)[0], feet: path.at(-1)[1] },
          path,
        },
      ];
    }),
  );
  const actors = (s.nearby ?? [])
    .filter(
      (a) =>
        (a.state === 2 || a.state === 3 || a.state === 5) &&
        (!seen || seen.knowsX(room.key, s.x + a.dx)),
    )
    .slice(0, 8)
    .map(
      (a) =>
        a.name +
        (a.state === 3
          ? " shell (stunned)"
          : a.state === 5
            ? " shell (sliding " + (a.vx < 0 ? "left" : a.vx > 0 ? "right" : "in place") + ")"
            : "") +
        " at x=" +
        (s.x + a.dx) +
        ", y=" +
        (s.y + a.dy),
    );
  const autoscroll =
    s.rightScrollRoom !== undefined && pose.camera + 256 < room.width;
  const deckNow = standingDeckLabel(packet);
  return {
    byId,
    orders: Object.fromEntries([...byId].map(([k, v]) => [k, v.text])),
    considered,
    autoscroll,
    scene:
      "Mario at (" +
      pose.x +
      ", " +
      pose.feet +
      "), vx " +
      pose.vx +
      (autoscroll
        ? " (screen x=" + (pose.x - pose.camera) + "/256)"
        : "") +
      (deckNow ? " (standing on a " + deckNow + ")" : "") +
      (inWater ? " (in water)" : "") +
      (holdingShell ? " (carrying shell)" : "") +
      ". Form: " +
      (SUIT_NAMES[r[0xed]] ?? "Small") +
      "." +
      " Right is increasing x, down is increasing y." +
      (seenBounds && !(seenBounds.minX <= 0 && seenBounds.maxX >= room.width)
        ? " Explored region in this room: x=" +
          seenBounds.minX +
          ".." +
          seenBounds.maxX +
          (room.autoscroll || room.movingPlatforms
            ? " (waiting can bring a moving platform or scrolling terrain into reach)."
            : " (forecasts beyond this area have unknown outcomes).")
        : " Room spans x=0.." + (room.width - 1) + ".") +
      " Camera x=" +
      pose.camera +
      (autoscroll
        ? " and autoscrolling right. Keep Mario toward the left or middle of the screen and wait for the level to scroll right to reveal unseen terrain."
        : !boss &&
            !toadHouse &&
            pose.camera + 256 >= room.width &&
            room.portals.length > 0
          ? " (at the rightmost edge of the room; if no goal card is visible here, take a pipe or door to another screen)."
          : ".") +
      " Actors: " +
      (actors.join("; ") || "none nearby") +
      "." +
      (qBlocks.length
        ? " Visible ? blocks at: " +
          qBlocks
            .slice(0, 6)
            .map((qb) => "(" + qb.x + ", " + qb.y + ")")
            .join(", ") +
          "."
        : "") +
      (visibleWalls.length
        ? " Visible breakable brick walls at: " +
          visibleWalls
            .slice(0, 4)
            .map((w) => {
              const dy = w.y - pose.feet;
              const hTag =
                Math.abs(dy) <= 24
                  ? "same height"
                  : dy < 0
                    ? "higher floor — climb to y=" + w.y + " first"
                    : "lower floor — drop to y=" + w.y + " first";
              return (
                "(" +
                w.x +
                ", " +
                w.y +
                ") [" +
                (w.ahead ? "ahead" : "behind/left") +
                ", " +
                hTag +
                "]"
              );
            })
            .join(", ") +
          " (kick a shell into a brick wall at matching height to break through)."
        : "") +
      (overheadLedge
        ? " Upper ledge/passage reachable overhead around (" +
          overheadLedge.x +
          ", " +
          overheadLedge.y +
          ")."
        : "") +
      (solidWallAhead
        ? " Solid unbreakable wall immediately ahead to the right (dead end at this height — look for an upper/lower route)."
        : "") +
      (knownDeadEnds.length
        ? " Dead ends already hit in this room (avoid returning): " +
          knownDeadEnds.map((d) => "(" + d.x + ", " + d.y + ")").join(", ") +
          "."
        : "") +
      (earlierLandmarks.length
        ? " Seen earlier in this room: " +
          earlierLandmarks
            .map((l) =>
              l.y != null
                ? l.name + " at (" + l.x + ", " + l.y + ")"
                : l.name + " around x=" + l.x,
            )
            .join("; ") +
          "."
        : "") +
      (spikeRoom
        ? " Moving fortress floor/spike ceiling active (vertical scroll " +
          r[0xfc] +
          "/239; lower scroll means the spike ceiling is closing. Safe recesses survive neutral waits; the door at y=400 opens when scroll returns to 229..239)."
        : "") +
      (boss
        ? boss.kind === "koopaling"
          ? " " + boss.name + " has taken " +
            boss.hits +
            " of 3 stomps." +
            (boss.wand
              ? " The dropped royal wand is at (" +
                boss.wand.x +
                ", " +
                boss.wand.y +
                "). Touch it to recover it."
              : "")
          : boss.name === "Hammer Bro"
            ? boss.orb
              ? " Hammer Bro is defeated. The treasure chest is at (" +
                boss.orb.x +
                ", " +
                boss.orb.y +
                "). Touch it to claim the item."
              : " Hammer Bro is active (1 stomp or brick bump underneath defeats him)."
            : boss.orb
              ? " Boom Boom is defeated. The fortress orb is at (" +
                boss.orb.x +
                ", " +
                boss.orb.y +
                "). Touch it to clear the fortress."
              : " Boom Boom has taken " + boss.hits + " of 3 stomps."
        : "") +
      (room.goal && (!seen || seen.knowsX(room.key, room.goal.x))
        ? " Mapped " +
          room.goal.name +
          " at (" +
          room.goal.x +
          ", " +
          room.goal.y +
          ")."
        : "") +
      (noLookahead
        ? ""
        : " A landing can leave Mario trapped. Next-move forecasts are available before commitment."),
    planMs: Math.round(performance.now() - start),
    probes: moves.length,
    predictedCandidates: moves.length - trials.length,
    effectiveRngSamples,
    landingChecks: pruneResting && !noLookahead ? {
      neutralSafe: checked.filter(v => v.neutralSafe).length,
      predictedRest: checked.filter(v => v.predictedRest).length,
      oneExit: checked.filter(v => v.follow?.partial).length,
      full: checked.filter(v => v.follow && !v.follow.partial && !v.follow.release).length,
    } : undefined,
  };
}
