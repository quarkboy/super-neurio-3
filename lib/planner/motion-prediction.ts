import { terrainCell, tileAt } from "../smb3/smb3.ts";

// Flat, ordinary metatiles from Southbird's US PRG1 disassembly (smb3.asm).
// A new tileset needs its own whitelist: solidity alone also matches hazards.
const materials = new Map([
  [1, { air: [0x02, 0x80], floor: [0x53, 0x55, 0x57, 0x7a] }],
  [3, { air: [0x02, 0x43, 0x86], floor: [0x9a, 0xa7, 0xa9] }],
  [9, { air: [0x43, 0x4c, 0x4d, 0x80, 0x8b, 0x8c], floor: [0x55, 0x56, 0x57] }],
]);
const neutral = Array(120).fill(0);
const ordinary = new Set(["jump", "run", "tap left", "tap right", "wait"]);
const maxFrames = 180; // Native course maneuver limit.
const movementOverrides = [
  0xce,
  0xf1,
  0x3de,
  0x3ef,
  0x420, // Player halt, death, junction, vertical room, extra X velocity.
  0x545,
  0x546,
  0x551,
  0x553,
  0x554,
  0x556,
  0x559, // Slide, uphill, suit changes and course animations.
  0x567,
  0x56b,
  0x56e,
  0x571,
  0x575,
  0x577,
  0x578,
  0x579, // P-switch, climbing, flight, pipe, water and suits.
  0x580,
  0x587,
  0x588,
  0x589,
  0x58a,
  0x58c, // Autoscroll, behind scenery, ice, sand and in-pipe motion.
  0x6a4,
  0x6b6, // Holding an object or using the uphill speed override.
];

// In free flight the vertical offsets only depend on takeoff speed and the
// initial A hold. After 30 ticks even the fastest supported jump uses normal
// gravity. Translate these sixteenth-pixel offsets at the actual takeoff.
const jumpArcs = [56, 58, 60].map((speed) =>
  Array.from({ length: 31 }, (_, hold) => {
    const offset = new Int16Array(maxFrames);
    const velocity = new Int8Array(maxFrames);
    let vy = -speed;
    for (let t = 0; t < maxFrames; t++) {
      if (t) offset[t] = offset[t - 1] + Math.min(64, vy);
      vy = Math.min(64, vy) + (t < hold && vy < -32 ? 1 : 5);
      velocity[t] = vy;
    }
    return { offset, velocity };
  }),
);

// PRG008 Player_GroundHControl. The carry in the pseudo-fraction addition
// depends on a 16-phase movement counter. X velocity uses sixteenths of a pixel.
function accelerate(
  v: number,
  direction: number,
  run: boolean,
  air: boolean,
  phase: number,
  small: boolean,
) {
  const sign = direction || Math.sign(v);
  if (!sign || (!direction && air)) return v;
  const limit = run ? 40 : 24;
  let delta: number;
  if (direction && v * direction < 0) delta = 512;
  else if (direction && Math.abs(v) < limit) delta = 224;
  else if (direction && (Math.abs(v) === limit || air)) return v;
  else delta = small ? -160 : -224;
  return v + Math.floor((delta * sign + phase) / 256);
}

// Reuse horizontal transitions across recipes, starting subpixels and rooms.
const steps = new Int8Array(2 * 2 * 2 * 3 * 16 * 81);
for (let i = 0; i < steps.length; i++) {
  let n = i;
  const v = (n % 81) - 40;
  n = Math.floor(n / 81);
  const phase = n % 16;
  n >>= 4;
  const dir = (n % 3) - 1;
  n = Math.floor(n / 3);
  steps[i] = accelerate(v, dir, !!(n & 1), !!(n & 2), phase * 16, !!(n & 4));
}

type Point = [number, number];
type Bounds = { minX: number; maxX: number };
export const motionPolicies = [
  "original",
  "localActors",
  "staticTerrain",
  "actorPaths",
  "moveHorizon",
  "geometryOnly",
  "coarseGeometry",
  "flatFloor",
] as const;
type Policy = (typeof motionPolicies)[number];
export type LiveMotionPolicy = "original" | "staticTerrain" | "actorPaths";
export const liveMotionPolicy: LiveMotionPolicy = "actorPaths";
export function motionPredictor(
  packet,
  room,
  bounds?: Bounds | null,
  policy: Policy = liveMotionPolicy,
  onReject?: (reason: string) => void,
) {
  const reject = (reason: string) => {
    onReject?.(reason);
    return null;
  };
  const localActors = policy !== "original";
  const staticTerrain = localActors && policy !== "localActors";
  const flat = policy === "flatFloor";
  const coarse = policy === "coarseGeometry" || flat;
  // Audit-only policies can estimate displacement without claiming a safe coast.
  const geometryOnly = policy === "geometryOnly" || coarse;
  const checkCoast = !geometryOnly && policy !== "moveHorizon";
  const actorPaths = policy === "actorPaths" || policy === "moveHorizon";
  const r = Buffer.from(packet.ram, "base64"),
    c = Buffer.from(packet.cart, "base64");
  const tiles = materials.get(r[0x70a]);
  if (!tiles || room.verticalRows || room.autoscroll || room.movingPlatforms)
    return reject("room");
  if (r[0xed] > 1 || ![0x80, 0xc0].includes(r[0x100]))
    return reject("formOrRenderer");
  if (r[0xd8]) return reject("airborneStart");
  if (r[0x3dd] >= 64 && !coarse) return reject("powerMeter");
  if (r[0x5ee] * 100 + r[0x5ef] * 10 + r[0x5f0] < 15) return reject("timer");
  const override = movementOverrides.find(
    (a) =>
      r[a] &&
      !(geometryOnly && a === 0x6a4) &&
      !(coarse && [0x546, 0x6b6].includes(a)),
  );
  if (override) return reject("override-" + override.toString(16));
  if (
    !geometryOnly &&
    (c.subarray(0x1fc6, 0x1fce).some(Boolean) ||
      c.subarray(0x1a15, 0x1a1d).some(Boolean))
  )
    return reject("projectileOrCannon");
  const cam = r[0xfd] + 256 * r[0x12] - r.readInt8(0x780);
  // PRG004 GroundTroop_XVel. Ordinary green Koopas and upright Buzzy Beetles
  // walk at half a pixel/frame. Reserve a whole pixel/frame plus body clearance.
  // Stunned shells can wake up. Kicked shells have different reach and can
  // change terrain on impact. Legacy policies retain their original gates.
  type Troop = {
    x: number;
    y: number;
    speed: number;
    shellVx?: number;
    onFloor?: boolean;
  };
  const walkers: Troop[] = [];
  const fixedActors: number[] = [];
  const stationary = (id) => id === 0x41 || (id >= 0xa0 && id <= 0xa3);
  const groundTroop = (id) =>
    id === 0x6c || id === 0x70 || (actorPaths && id === 0x6d);
  for (let slot = 0; slot < 8; slot++) {
    const state = r[0x661 + slot];
    if (!state || geometryOnly) continue;
    if (localActors && state === 2 && stationary(r[0x671 + slot])) {
      fixedActors.push(r[0x91 + slot] + 256 * r[0x76 + slot] + 8);
      continue;
    }
    const vx = r.readInt8(0xbe + slot) / 16;
    const kicked = actorPaths && state === 5 && groundTroop(r[0x671 + slot]);
    if (
      !kicked &&
      ((state !== 2 && !(staticTerrain && state === 3)) ||
        !groundTroop(r[0x671 + slot]) ||
        r[0x679 + slot] & 128 ||
        Math.abs(r.readInt8(0xbe + slot)) > 16)
    )
      return reject(
        state === 3 || state === 4 || state === 5
          ? "liveShell"
          : "unmodeledActor",
      );
    walkers.push({
      x: r[0x91 + slot] + 256 * r[0x76 + slot] + 8,
      y: r[0xa3 + slot] + 256 * r.readInt8(0x88 + slot),
      // PRG004 caps an ordinary walk at 8/16 px per tick. A red Koopa
      // can take a second half-step when turning at a ledge.
      speed: kicked
        ? Math.max(1.5, Math.abs(vx))
        : Math.max(r[0x671 + slot] === 0x6d ? 1 : 0.5, Math.abs(vx)),
      shellVx: kicked ? vx : undefined,
      onFloor:
        !!(r[0xd9 + slot] & 4) &&
        r.readInt8(0xd0 + slot) >= 0 &&
        (state !== 3 || r[0xd0 + slot] < 8) &&
        slot < 5 &&
        !r[0x6b7 + slot],
    });
  }
  // Only forecast inside the current viewport. Include the spawn margin on
  // both sides, and objects not yet seen or assigned a live sprite slot.
  for (let i = 0x1b41; i < 0x1bd0 && c[i] !== 255; i += 3) {
    const x = c[i + 1] * 16;
    if (geometryOnly || x < cam - 176 || x > cam + 432) continue;
    if (localActors && stationary(c[i])) {
      fixedActors.push(x + 8);
      continue;
    }
    if (!groundTroop(c[i])) return reject("spawnedOrDormantActor");
    walkers.push({
      x: x + 8,
      y: c[i + 2] * 16,
      speed: c[i] === 0x6d ? 1 : 0.5,
    });
  }
  const startX = r[0x90] + r[0x75] * 256 + 8;
  const startFeet = r[0xa2] + r.readInt8(0x87) * 256 + 32;
  // The camera pushes the player inward at the viewport margins before
  // the map edge itself. Stay outside that correction for the entire coast.
  const left = Math.max(cam + 25, bounds?.minX ?? 0);
  const right = Math.min(room.width - 25, bounds?.maxX ?? Infinity, cam + 231);
  const height = r[0xed] ? 32 : 16;
  const floor = (col, row) => {
    const t = tileAt(c, col, row),
      kind = terrainCell(c, col, row);
    return (
      (kind === "#" || kind === "=") &&
      (coarse ||
        tiles.floor.includes(t) ||
        (staticTerrain &&
          r[0x70a] === 3 &&
          [0x61, 0x67, 0xb1, 0xb2, 0xbd, 0xbe].includes(t)) ||
        (staticTerrain && r[0x70a] === 9 && [0x98, 0x99, 0x9a].includes(t)))
    );
  };
  const air = (col, row) => {
    const t = tileAt(c, col, row);
    const kind = terrainCell(c, col, row);
    if (
      staticTerrain &&
      r[0x70a] === 9 &&
      [0x98, 0x99, 0x9a].includes(t) &&
      kind === "="
    )
      return true;
    return (
      kind === "." &&
      (coarse ||
        tiles.air.includes(t) ||
        (staticTerrain &&
          r[0x70a] === 3 &&
          [0x80, 0x81, 0x82, 0x83, 0x87].includes(t)) ||
        (staticTerrain &&
          r[0x70a] === 9 &&
          [0x81, 0x82, 0x83, 0x84, 0x86, 0x87].includes(t)))
    );
  };
  function supported(x, feet) {
    return (
      feet % 16 === 0 &&
      floor((x - 6) >> 4, feet >> 4) &&
      floor((x + 6) >> 4, feet >> 4)
    );
  }
  function clearBody(x, feet) {
    for (let col = (x - 7) >> 4; col <= (x + 7) >> 4; col++)
      for (let row = (feet - height) >> 4; row <= (feet - 1) >> 4; row++)
        if (!air(col, row)) return false;
    return true;
  }
  // Find ordinary flat ground supporting each live enemy, once per decision.
  // Beyond the first edge, wall or unknown tile its height becomes uncertain.
  // The actor's origin is the top of its 16-pixel movement box.
  const lanes = actorPaths
    ? walkers.map((actor) => {
        const row = (actor.y + 16) >> 4,
          col = actor.x >> 4;
        function plain(k: number) {
          return (
            k >= 0 &&
            k * 16 < room.width &&
            floor(k, row) &&
            air(k, row - 1) &&
            terrainCell(c, k, row - 1) === "." &&
            air(k, row - 2) &&
            terrainCell(c, k, row - 2) === "."
          );
        }
        if (!actor.onFloor || actor.y % 16 || !plain(col)) return null;
        let left = col,
          right = col;
        while (plain(left - 1)) left--;
        while (plain(right + 1)) right++;
        return { left: left * 16 + 9, right: (right + 1) * 16 - 10 };
      })
    : [];
  const kickedCount = walkers.filter((a) => a.shellVx != null).length;
  if (!flat && !supported(startX, startFeet)) return reject("startingFooting");
  if (Math.abs(r.readInt8(0xbd)) > 40) return reject("startingSpeed");
  const small = !r[0xed];
  // A solid unbreakable row across the actor's entire reachable X interval
  // separates two floors even when their screen X coordinates overlap.
  function separated(actor, reach, top, bottom) {
    if (!staticTerrain || r[0x70a] !== 3) return false;
    const y1 = actor.y >= bottom ? bottom : actor.y + 32;
    const y2 = actor.y >= bottom ? actor.y : top;
    for (
      let row = Math.max(0, Math.ceil(y1 / 16));
      row < Math.min(27, Math.floor(y2 / 16));
      row++
    ) {
      let solid = true;
      for (
        let col = Math.max(0, (actor.x - reach) >> 4);
        col <= Math.min(room.width / 16 - 1, (actor.x + reach) >> 4);
        col++
      ) {
        if (
          ![0x9a, 0xa6, 0xa7, 0xa8, 0xa9, 0xaa, 0xab, 0xac, 0xbf].includes(
            tileAt(c, col, row),
          ) ||
          terrainCell(c, col, row) !== "#"
        ) {
          solid = false;
          break;
        }
      }
      if (solid) return true;
    }
    return false;
  }
  function actorContact(
    x: number,
    feet: number,
    tick: number,
    duringMove: boolean,
  ) {
    for (let i = 0; i < walkers.length; i++) {
      const actor = walkers[i],
        lane = lanes[i],
        kicked = actor.shellVx != null;
      const distance = Math.ceil(actor.speed * tick) + 2;
      let lo = actor.x - distance,
        hi = actor.x + distance;
      // A single moving shell on a clear lane keeps its heading up to the
      // first possible rebound. Include slower progress and subpixel rounding.
      if (kicked && lane && actor.shellVx && kickedCount === 1) {
        const to = actor.x + actor.shellVx * tick;
        const left = Math.min(actor.x, to) - 2,
          right = Math.max(actor.x, to) + 2;
        if (left >= lane.left && right <= lane.right) {
          lo = left;
          hi = right;
        }
      }
      const flatLane = lane && lo >= lane.left && hi <= lane.right;
      // At unknown terrain a kicked shell can open a brick or activate a
      // block even when it misses Mario. Preserve those action outcomes.
      if (kicked && duringMove && !flatLane) return "shellTerrain";
      if (x < lo - 24 || x > hi + 24) continue;
      if (
        flatLane &&
        kickedCount === Number(kicked) &&
        (feet < actor.y - 16 || feet - height > actor.y + 32)
      )
        continue;
      if (!separated(actor, distance + 24, feet - height, feet))
        return kicked ? "shellReach" : "walkerReach";
    }
    return null;
  }
  function predict(move, restOnly = false) {
    if (
      !ordinary.has(move.kind) ||
      move.evasive ||
      move.stop_on_shell_brick != null ||
      !move.masks.length ||
      move.masks.length > maxFrames
    )
      return reject("action");
    let x16 = startX * 16 + (r[0x74d] >> 4),
      y16 = startFeet * 16 + (r[0x75f] >> 4);
    let vx = r.readInt8(0xbd),
      phase = r[0x55c] >> 4,
      airborne = false;
    let arc: any,
      flightFrame = 0,
      takeoffY16 = y16;
    let pressed = !!(r[0x17] & 128),
      jumped = false,
      settled = 0,
      runningFrames = 0;
    let x = startX,
      feet = startFeet,
      furthest = startX,
      nearest = startX;
    const path: Point[] = [[x, feet]];
    let frames = 0,
      minTop = startFeet - height,
      maxBottom = startFeet,
      firstRun = 0;
    for (const mask of move.masks) {
      if (mask & ~195 || (mask & 192) === 192) return reject("input");
      frames++;
      const prevFeet = feet;
      x16 += vx;
      if (airborne) y16 = takeoffY16 + arc.offset[++flightFrame];
      x = Math.floor(x16 / 16);
      feet = Math.floor(y16 / 16);
      furthest = Math.max(furthest, x);
      nearest = Math.min(nearest, x);
      if (
        !flat &&
        (x < Math.max(left, furthest - 112) ||
          x > right ||
          feet - height < r[0xfc] ||
          feet > 431)
      )
        return reject("camera");
      phase = (phase + 7) & 15;
      const direction = mask & 128 ? 1 : mask & 64 ? -1 : 0;
      const mode =
        Number(!!(mask & 2)) + 2 * Number(airborne) + 4 * Number(small);
      vx = steps[((mode * 3 + direction + 1) * 16 + phase) * 81 + vx + 40];
      if (Math.abs(vx) > 40) return reject("speed");
      if (!airborne && Math.abs(vx) === 40) {
        runningFrames++;
        if (!firstRun) firstRun = frames;
        // PRG008 can add one bit to the P-meter immediately and at most
        // one more every eight frames. Fall back before full power is possible.
        const charges = 1 + Math.floor((frames - firstRun) / 8);
        if (
          !coarse &&
          (staticTerrain
            ? (r[0x3dd] + 1) * 2 ** charges >= 128
            : runningFrames >= 12)
        )
          return reject("sustainedRun");
      }
      if (mask & 1 && !pressed) {
        if (airborne) return reject("airborneRetrigger");
        let hold = 1;
        while (hold < 30 && move.masks[frames - 1 + hold] & 1) hold++;
        arc = jumpArcs[Math.abs(vx) >> 4][hold];
        takeoffY16 = y16;
        flightFrame = 0;
        airborne = jumped = true;
      }
      pressed = !!(mask & 1);
      if (airborne && arc.velocity[flightFrame] >= 5 && feet >= prevFeet) {
        const top = flat ? startFeet : feet & ~15;
        if (prevFeet <= top && feet >= top && (flat || supported(x, top))) {
          feet = top;
          y16 = top * 16 + (y16 & 15);
          airborne = false;
        } else if (
          staticTerrain &&
          !coarse &&
          (floor((x - 7) >> 4, top >> 4) || floor((x + 7) >> 4, top >> 4))
        ) {
          // The NES can snap Mario onto a one-way top as he turns at the
          // apex inside its tile, even without crossing its exact top plane.
          return reject("ambiguousLandingEdge");
        }
      }
      if (!flat && !airborne && !supported(x, feet))
        return reject("lostFooting");
      if (!flat && !clearBody(x, feet)) return reject("bodyContact");
      if (actorPaths) {
        const reason = actorContact(x, feet, frames, !restOnly);
        if (reason) return reject(reason);
      }
      minTop = Math.min(minTop, feet - height);
      maxBottom = Math.max(maxBottom, feet);
      if (
        !restOnly &&
        frames % 2 === 0 &&
        (x !== path.at(-1)[0] || feet !== path.at(-1)[1])
      )
        path.push([x, feet]);
      settled = jumped && !airborne ? settled + 1 : 0;
      if (move.targetVx != null && !airborne && vx === move.targetVx) break;
      if (move.jump && settled === 3) break;
      if (restOnly && !airborne && vx === 0) break;
    }
    if (airborne || (move.jump && !jumped) || (restOnly && vx !== 0))
      return reject("unsettledEnd");
    if (move.targetVx != null && vx !== move.targetVx)
      return reject("targetSpeed");
    if (x !== path.at(-1)[0] || feet !== path.at(-1)[1]) path.push([x, feet]);
    const end = { x, feet, vx: vx / 16 };
    let coastFrames = 0;
    // Follow neutral momentum to rest on the same ordinary floor. Any edge,
    // contact or unknown tile sends the entire candidate to the native checker.
    if (!restOnly && checkCoast) {
      while (vx !== 0) {
        x16 += vx;
        x = Math.floor(x16 / 16);
        phase = (phase + 7) & 15;
        if (
          x < Math.max(left, furthest - 112) ||
          x > right ||
          !supported(x, feet)
        )
          return reject("coastFootingOrCamera");
        if (!clearBody(x, feet)) return reject("coastContact");
        coastFrames++;
        if (actorPaths) {
          const reason = actorContact(x, feet, frames + coastFrames, false);
          if (reason) return reject(reason);
        }
        vx = accelerate(vx, 0, false, false, phase * 16, small);
      }
    }
    const reach = 32 + (checkCoast ? 120 : 0) + (restOnly ? 0 : frames);
    if (actorPaths && checkCoast) {
      // At rest the occupied point is fixed. Reach intervals widen with
      // time, so the last tick covers the entire remaining neutral window.
      const reason = actorContact(
        x,
        feet,
        (restOnly ? 0 : frames) + 120,
        false,
      );
      if (reason) return reject(reason);
    }
    if (
      !actorPaths &&
      walkers.some(
        (actor) =>
          actor.x >= Math.min(nearest, x) - reach &&
          actor.x <= Math.max(furthest, x) + reach &&
          !separated(actor, reach, minTop, maxBottom),
      )
    )
      return reject("walkerReach");
    if (
      fixedActors.some(
        (actor) =>
          actor >= Math.min(nearest, x) - 32 &&
          actor <= Math.max(furthest, x) + 32,
      )
    )
      return reject("stationaryActorReach");
    return { end, path, frames, restX: x };
  }
  return {
    predict,
    rest: () => predict({ kind: "wait", masks: neutral }, true),
  };
}

// Optional ground maneuvers are independent choices. They never lengthen a
// selected jump, shell kick, door interaction, or existing timed movement.
export function groundSpeedChoices(predictor, initialVx: number) {
  if (!predictor) return [];
  const choices = [];
  for (const [mask, targetVx] of [
    [0, 0],
    [128, 24],
    [64, -24],
    [130, 40],
    [66, -40],
  ]) {
    if (initialVx * 16 === targetVx) continue;
    const action =
      targetVx === 0 ? "brake" : Math.abs(targetVx) === 24 ? "walk" : "run";
    const name =
      action + (targetVx === 0 ? "" : targetVx > 0 ? " right" : " left");
    const move = {
      kind: targetVx === 0 ? "wait" : "run",
      targetVx,
      masks: Array(96).fill(mask),
    };
    const estimate = predictor.predict(move);
    if (!estimate) continue;
    choices.push({
      id: name.replace(" ", "-") + "-speed",
      kind: name,
      targetVx,
      estimate,
      end: estimate.end,
      masks: move.masks.slice(0, estimate.frames),
      risk: "grounded",
      predictedRest: true,
      text: `${name} until grounded at vx ${targetVx / 16} px/frame. Estimated pause in ${estimate.frames} frames at (${estimate.end.x}, ${estimate.end.feet}).`,
    });
  }
  return choices;
}
