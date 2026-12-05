import { repeat } from "../shared/arrays.ts";
import { cart, type Packet, RAM, ram } from "../smb3/memory.ts";
import { observe, terrainCell, tileAt } from "../smb3/smb3.ts";
import {
  DECK_ACTORS,
  POWERUP_ACTORS,
  position,
  standingDeckLabel,
} from "../smb3/state.ts";
import {
  landingRecipes,
  landingSurfaces,
  supportUnderMario,
} from "./landing-motor.ts";
import { CLIMBING, grownVines, vineBlocks } from "./stage-routes.ts";

const library = [...landingRecipes()];
export const LIFT_BOARD = "step onto the falling lift";
export const LIFT_RIDE = "ride the lift down, then leave";

export function overheadPipeInputs(direction: number, approachFrames: number) {
  return [...repeat(direction, approachFrames), ...repeat(17, 45), ...repeat(16, 45)];
}

export function swimManeuvers() {
  const strokes = (dir: number, count: number, period: number) =>
    Array.from({ length: count * period }, (_, frame) => dir | Number(frame % period < 3));
  const moves = [];
  for (const [kind, dir] of [
    ["swim up", 0],
    ["swim right", 128],
    ["swim left", 64],
  ] as const)
    for (const n of [5, 10]) moves.push({ kind, masks: strokes(dir, n, 8), jump: false });
  for (const [kind, dir] of [
    ["jump out of water right", 128],
    ["jump out of water left", 64],
    ["jump out of water", 0],
  ] as const)
    // The short run-ups leave the water at once, before a patrolling fish arrives.
    for (const n of [1, 4, 8, 12])
      moves.push({
        kind,
        jump: true,
        masks: [...strokes(dir | 16, n, 7), ...repeat(dir | 17, 24), ...repeat(dir, 32)],
      });
  // Over an obstacle: up first, then across, or both at once with quicker
  // strokes. And along the bottom of a ceiling: across with no strokes.
  for (const [side, dir] of [
    ["right", 128],
    ["left", 64],
  ] as const) {
    for (const up of [2, 4, 7])
      for (const across of [3, 6])
        moves.push({
          kind: `swim up, then ${side}`,
          masks: [...strokes(0, up, 8), ...strokes(dir, across, 8)],
          jump: false,
        });
    for (const n of [6, 12])
      moves.push({ kind: `swim up and ${side}`, masks: strokes(dir, n, 5), jump: false });
    for (const n of [24, 48])
      moves.push({ kind: `sink ${side}`, masks: repeat(dir, n), jump: false });
  }
  return moves;
}

export function visibleQBlocks(packet: Packet, room, seen) {
  const c = cart(packet);
  const pose = position(packet);
  const minCol = Math.max(0, Math.floor(pose.camera / 16));
  const maxCol = Math.min(
    Math.floor(room.width / 16) - 1,
    Math.floor((pose.camera + 255) / 16),
  );
  const blocks = [];
  for (let col = minCol; col <= maxCol; col++) {
    const bx = col * 16 + 8;
    if (seen && !seen.knowsX(room.key, bx)) continue;
    for (let row = 0; row < 27; row++) {
      const t = tileAt(c, col, row);
      if (t !== undefined && t >= 0x60 && t <= 0x65) {
        blocks.push({ col, row, x: bx, y: row * 16 + 16 });
      }
    }
  }
  return blocks;
}

export function visibleBrickBlocks(packet: Packet, room, seen) {
  const c = cart(packet);
  const pose = position(packet);
  const minCol = Math.max(0, Math.floor(pose.camera / 16));
  const maxCol = Math.min(
    Math.floor(room.width / 16) - 1,
    Math.floor((pose.camera + 255) / 16),
  );
  const blocks = [];
  for (let col = minCol; col <= maxCol; col++) {
    const bx = col * 16 + 8;
    if (seen && !seen.knowsX(room.key, bx)) continue;
    for (let row = 0; row < 27; row++) {
      const t = tileAt(c, col, row);
      if (t !== undefined && t >= 0x67 && t <= 0x70) {
        blocks.push({ col, row, x: bx, y: row * 16 + 16 });
      }
    }
  }
  return blocks;
}

export function stunnedShellCount(r: Buffer) {
  let n = 0;
  for (let i = 0; i < 5; i++) {
    if (r[RAM.OBJ_STATE + i] === 3) n++;
  }
  return n;
}

export function hasHeldShell(r: Buffer) {
  for (let i = 0; i < 5; i++) {
    if (r[RAM.OBJ_STATE + i] === 4) return true;
  }
  return false;
}

// Project relative sprite motion briefly; the NES resolves the actual contact.
// dx is center-to-center. Mario's sprite origin sits above a walking enemy's.
export function incomingGroundThreat(r: Buffer) {
  if (r[RAM.PLAYER_IN_AIR] || r[RAM.IN_WATER] || r[RAM.PLAYER_DYING] || !r[RAM.TILESET])
    return false;
  const x = r[RAM.PLAYER_X_LO] + 256 * r[RAM.PLAYER_X_HI];
  const y = r[RAM.PLAYER_Y_LO] + 256 * r.readInt8(RAM.PLAYER_Y_HI);
  for (let i = 0; i < 5; i++) {
    const state = r[RAM.OBJ_STATE + i];
    const id = r[RAM.OBJ_ID + i];
    if (state !== 2 && state !== 5) continue;
    if (DECK_ACTORS.has(id) || POWERUP_ACTORS.has(id) || [0x41, 0x4a, 0x52].includes(id))
      continue;
    const dx = r[RAM.OBJ_X_LO + i] + 256 * r[RAM.OBJ_X_HI + i] - x;
    const dy = r[RAM.OBJ_Y_LO + i] + 256 * r.readInt8(RAM.OBJ_Y_HI + i) - y - 12;
    const vx = (r.readInt8(0xbe + i) - r.readInt8(RAM.PLAYER_VX)) / 16;
    let vy = (r.readInt8(0xd0 + i) - r.readInt8(RAM.PLAYER_VY)) / 16;
    // A shell sliding on Mario's floor can retain downward gravity in RAM
    // even as the game's floor collision keeps its feet at the same height.
    if (state === 5 && Math.abs(dy - 4) <= 4 && vy > 0) vy = 0;
    const closing = -(dx * vx + dy * vy);
    if (closing <= 0) continue;
    // A rebounding shell maintains speed; offer the jump on the impact pause.
    const frames = Math.min(state === 5 ? 30 : 18, closing / (vx * vx + vy * vy));
    if (Math.abs(dx + vx * frames) <= 16 && Math.abs(dy + vy * frames) <= 20) return true;
  }
  return false;
}

export function evasiveJumps(r: Buffer) {
  if (!incomingGroundThreat(r)) return [];
  return [0, 64, 128].map((dir) => ({
    kind: `Jump immediately ${dir === 0 ? "straight up" : dir === 64 ? "left" : "right"}`,
    masks: [...repeat(dir | 3, 30), ...repeat(hasHeldShell(r) ? 2 : 0, 70)],
    jump: true,
    evasive: true,
  }));
}

export function spadeMoves(bonusType: number) {
  return bonusType === 2
    ? [
        {
          id: "left",
          kind: "cursor left",
          masks: [64, 64, 0, 0, 0, 0],
          text: "Move cursor left to adjacent card",
        },
        {
          id: "right",
          kind: "cursor right",
          masks: [128, 128, 0, 0, 0, 0],
          text: "Move cursor right to adjacent card",
        },
        {
          id: "up",
          kind: "cursor up",
          masks: [16, 16, 0, 0, 0, 0],
          text: "Move cursor up to adjacent card",
        },
        {
          id: "down",
          kind: "cursor down",
          masks: [32, 32, 0, 0, 0, 0],
          text: "Move cursor down to adjacent card",
        },
        {
          id: "flip",
          kind: "flip card",
          masks: [1, 1, ...repeat(0, 28)],
          text: "Press A to flip the highlighted card",
        },
        {
          id: "wait30",
          kind: "wait",
          masks: repeat(0, 30),
          text: "Wait 30 frames for animation",
        },
      ]
    : [
        {
          id: "press_a_now",
          kind: "press A",
          masks: [1, 1, ...repeat(0, 24)],
          text: "Press A immediately to stop the current sliding row",
        },
        {
          id: "press_a_10",
          kind: "press A",
          masks: [...repeat(0, 10), 1, 1, ...repeat(0, 24)],
          text: "Wait 10 frames then press A to stop the sliding row",
        },
        {
          id: "press_a_20",
          kind: "press A",
          masks: [...repeat(0, 20), 1, 1, ...repeat(0, 24)],
          text: "Wait 20 frames then press A to stop the sliding row",
        },
        {
          id: "press_a_30",
          kind: "press A",
          masks: [...repeat(0, 30), 1, 1, ...repeat(0, 24)],
          text: "Wait 30 frames then press A to stop the sliding row",
        },
        {
          id: "wait30",
          kind: "wait",
          masks: repeat(0, 30),
          text: "Wait 30 frames with neutral input",
        },
      ];
}

export function maneuvers(packet: Packet, room) {
  const s = observe(packet);
  const pose = position(packet);
  const surfaces = landingSurfaces(packet, room.graph.surfaces());
  const origin = supportUnderMario(packet, surfaces, s);
  const moves = [];
  function add(kind: string, masks: number[], jump = false) {
    moves.push({ kind, masks, jump });
  }
  // The scroll and enemies advance during both waits. Each can lead to death.
  add("wait", repeat(0, 15));
  add("wait", repeat(0, 60));
  for (const dir of [128, 64]) {
    for (const n of [12, 36, 64]) add("run", repeat(dir | 2, n));
    add(dir === 128 ? "tap right" : "tap left", repeat(dir, 8));
  }
  add("enter up", repeat(16, 55));
  add("enter down", repeat(32, 55));
  const c = cart(packet);
  // Align at a nearby native doorway before pressing Up. A single interaction
  // is only exposed when the forecast actually triggers the loader.
  for (
    let col = Math.max(0, Math.floor((pose.x - 85) / 16));
    col <= Math.floor((pose.x + 85) / 16);
    col++
  ) {
    for (const row of [
      Math.floor((pose.feet - 8) / 16),
      Math.floor((pose.feet - 24) / 16),
    ]) {
      const id = tileAt(c, col, row);
      const switchDoor = room.portals?.some(
        (t) =>
          t.hidden &&
          !t.dormant &&
          t.x === col * 16 + 8 &&
          [t.y - 16, t.y].includes(row * 16),
      );
      if (!switchDoor && id !== 0x43 && !(id === 0x42 && ram(packet)[RAM.TILESET] === 2))
        continue;
      const dx = col * 16 + 8 - pose.x;
      const dir = dx >= 0 ? 128 : 64;
      for (const n of [
        Math.ceil(Math.sqrt(35 * Math.abs(dx))),
        Math.ceil(Math.abs(dx) / 2),
      ]) {
        add("enter up", [...repeat(dir, Math.min(n, 60)), ...repeat(16, 65)]);
      }
    }
  }
  const pool = new Set([0, 1, 2, 3, 4, 7, 8, 9, 13, 17, 22, 23, 24]);
  if (origin) {
    const lowerDeck = surfaces.find(
      (t) =>
        t.kind === "deck" &&
        t.top > pose.feet + 16 &&
        Math.abs((t.left + t.right) / 2 - pose.x) < 140,
    );
    if (lowerDeck) {
      // Allow stepping off either edge of an elevated ledge to drop onto a lower platform or staging block.
      for (const [edgeX, dir, back] of [
        [origin.left - 6, 64, 128],
        [origin.right + 6, 128, 64],
      ]) {
        const dist = Math.abs(edgeX - pose.x);
        if (dist > 130) continue;
        const walk = Math.min(60, Math.max(8, Math.ceil(dist / 1.4) + 6));
        add("drop", [...repeat(dir, walk), ...repeat(0, 65)], true);
        add(
          "drop",
          [...repeat(dir, walk), ...repeat(back, 36), ...repeat(0, 30)],
          true,
        );
      }
    }
    const nearby = room.graph
      .surfaces()
      .filter((t) => t.left < pose.x + 370 && t.right > pose.x - 310);
    for (const [, indices] of room.graph.routes(
      origin,
      [...nearby, ...surfaces.filter((t) => t.kind === "deck")],
      s,
    )) {
      for (const index of indices.slice(0, 3)) pool.add(index);
    }
  }
  for (const index of pool) {
    const r = library[index];
    const masks = Array.from(
      { length: 108 },
      (_, f) =>
        (f < r.runup + r.drive ? r.direction | 2 : 0) |
        (f >= r.runup && f < r.runup + r.hold ? 1 : 0),
    );
    add("jump", masks, true);
  }
  // Different arrival speeds can have radically different onward jumps.
  for (const dir of [128, 64])
    for (const drive of [12, 25, 38]) {
      add(
        "jump",
        [
          dir | 2,
          ...repeat(dir | 3, drive),
          ...repeat((dir === 128 ? 64 : 128) | 2, 10),
          ...repeat(0, 65),
        ],
        true,
      );
    }
  if (!ram(packet)[RAM.LEVEL_VERT_FLAG]) {
    if (ram(packet)[CLIMBING]) {
      // Up stops at the top of the vine. A does nothing; stepping sideways lets go.
      for (const n of [40, 120]) add("climb vine", repeat(16, n));
      add("climb down", repeat(32, 40));
      for (const dir of [128, 64])
        for (const n of [6, 16])
          add("step off vine", [...repeat(dir, n), ...repeat(0, 50)], true);
    } else {
      // The game takes hold when Up is pressed while Mario overlaps the vine.
      for (const vine of grownVines(c, room.width / 16)) {
        const dx = vine.x - pose.x;
        if (Math.abs(dx) > 72 || vine.bottom < pose.feet - 96 || vine.top > pose.feet) continue;
        const dir = dx >= 0 ? 128 : 64;
        const walk = Math.round(Math.abs(dx) / 1.5);
        for (const n of [30, 120]) add("grab vine", [...repeat(dir, walk), ...repeat(16, n)]);
        add("grab vine", [...repeat(dir, walk), ...repeat(1, 12), ...repeat(17, 40)], true);
      }
    }
    // A grab block comes away on a fresh B press while Mario touches it,
    // and is thrown when B is released.
    for (const dir of [128, 64]) {
      const sign = dir === 128 ? 1 : -1;
      const col = Math.floor(pose.x / 16);
      const row = Math.floor(pose.feet / 16);
      if (
        [0, 1, 2].some((dx) =>
          [-2, -1, 0].some((dy) => tileAt(c, col + sign * dx, row + dy) === 0x32),
        )
      ) {
        // The block flies the way Mario faces and kills what it hits. With a shell carrier
        // ahead of it (the Koopa a later step needs), Mario turns round with the block
        // in hand and throws it behind him.
        const r = ram(packet);
        const opposite = dir === 128 ? 64 : 128;
        const carrierAhead = [0, 1, 2, 3, 4].some(
          (i) =>
            r[RAM.OBJ_STATE + i] &&
            [0x6c, 0x6d, 0x70].includes(r[RAM.OBJ_ID + i]) &&
            (r[RAM.OBJ_X_LO + i] + 256 * r[RAM.OBJ_X_HI + i] + 8 - pose.x) * sign > 0 &&
            (r[RAM.OBJ_X_LO + i] + 256 * r[RAM.OBJ_X_HI + i] + 8 - pose.x) * sign < 240 &&
            Math.abs(r[RAM.OBJ_Y_LO + i] + 256 * r.readInt8(RAM.OBJ_Y_HI + i) + 16 - pose.feet) <
              72,
        );
        if (carrierAhead)
          // The press has to be a fresh one with Mario against the block: from a step away and from beside it.
          for (const walk of [4, 14])
            add("lift grab block", [
              ...repeat(dir, walk),
              ...repeat(dir | 2, 8),
              ...repeat(opposite | 2, 18),
              ...repeat(opposite, 4),
              ...repeat(0, 10),
            ]);
        else
          add(
            "lift grab block",
            Array.from({ length: 5 }, () => [...repeat(dir, 4), ...repeat(dir | 2, 4)]).flat(),
          );
        // A block higher in a column, once the one beside Mario's feet is gone, comes away
        // only from a short hop (measured in 6-5: walking into the column does nothing).
        const beside = (dy: number) =>
          [0, 1, 2].some((dx) => tileAt(c, col + sign * dx, row + dy) === 0x32);
        if (!beside(-1) && (beside(-2) || beside(-3)))
          add(
            "lift grab block",
            carrierAhead
              ? [
                  ...repeat(1, 4),
                  ...repeat(dir, 4),
                  ...repeat(dir | 2, 6),
                  ...repeat(opposite | 2, 16),
                  ...repeat(opposite, 4),
                  ...repeat(0, 16),
                ]
              : [
                  ...repeat(1, 4),
                  ...repeat(dir, 4),
                  ...repeat(dir | 2, 6),
                  ...repeat(dir, 4),
                  ...repeat(dir | 2, 6),
                  ...repeat(0, 30),
                ],
          );
      }
    }
    for (const brick of vineBlocks(c, room.width / 16)) {
      const dx = brick.x - pose.x;
      const below = pose.feet - brick.y - 16;
      if (Math.abs(dx) > 84 || below < 12 || below > 96) continue;
      const dir = dx >= 0 ? 128 : 64;
      for (const walk of [Math.round(Math.abs(dx) / 1.5), Math.round(Math.abs(dx) / 2.2)])
        add("bump brick", [...repeat(dir, walk), ...repeat(0, 6), ...repeat(1, 24), ...repeat(0, 30)], true);
    }
  }
  // A falling donut lift set into a floor is the way down through that floor:
  // stand on it, ride it, then leave toward a goal that lies below. The lift
  // hangs briefly and then speeds up, and on ice Mario slides, so both steps
  // are tried at many timings and only those that work are kept (see LIFT_*).
  if (room.goal && room.goal.y > pose.feet + 24 && !ram(packet)[RAM.PLAYER_IN_AIR]) {
    const dir = room.goal.x >= pose.x ? 128 : 64;
    const side = dir === 128 ? 1 : -1;
    const row = Math.floor(pose.feet / 16);
    const hemmed = (col: number) =>
      [row - 1, row].some((rw) => terrainCell(c, col + side, rw) === "#");
    const aboard =
      standingDeckLabel(packet) === "falling donut block" && hemmed(Math.floor(pose.x / 16));
    if (aboard) {
      const against = s.vx > 0.3 ? 64 : s.vx < -0.3 ? 128 : 0;
      for (const brake of against ? [0, 8, 14] : [0])
        for (const wait of [0, 8, 16, 24, 32, 40, 48, 56, 64]) {
          const start = [...repeat(against, brake), ...repeat(0, wait)];
          add(LIFT_RIDE, [...start, ...repeat(dir | 2, 6), ...repeat(dir | 3, 24), ...repeat(dir, 30)]);
          add(LIFT_RIDE, [...start, ...repeat(dir | 2, 60)]);
        }
    }
    if (!aboard || Math.abs(s.vx) > 0.3) {
      // The lift is a tile until Mario touches it, and an actor from then on.
      const lifts = new Set<number>();
      // Anywhere on the screen's width: where the scrolling of 6-7 stops, Mario can be standing
      // at the far end of the shelf from the one lift that leads down to the pipe.
      // Nine tiles: the walk there and the wait on the lift still fit in one tested move (180 frames).
      const REACH = 144;
      for (let col = Math.floor((pose.x - REACH) / 16); col <= Math.floor((pose.x + REACH) / 16); col++)
        if (tileAt(c, col, row) === 0x5b) lifts.add(col);
      const r = ram(packet);
      for (let i = 0; i < 5; i++) {
        if (r[RAM.OBJ_STATE + i] !== 2 || r[RAM.OBJ_ID + i] !== 0x54) continue;
        const ax = r[RAM.OBJ_X_LO + i] + 256 * r[RAM.OBJ_X_HI + i];
        const ay = r[RAM.OBJ_Y_LO + i] + 256 * r.readInt8(RAM.OBJ_Y_HI + i);
        if (Math.abs(ay + 1 - pose.feet) <= 2 && Math.abs(ax + 8 - pose.x) <= REACH)
          lifts.add(Math.floor((ax + 8) / 16));
      }
      // Every lift within a few tiles, as before; further off only the nearest, so the
      // number of timings to test stays within what one probe takes.
      const offset = (col: number) => Math.abs(col * 16 + 8 - pose.x);
      const usable = [...lifts].filter(hemmed).sort((a, b) => offset(a) - offset(b));
      const near = usable.filter((col) => offset(col) <= 96);
      for (const col of near.length ? near : usable.slice(0, 1)) {
        const dx = col * 16 + 8 - pose.x;
        const toward = dx >= 0 ? 128 : 64;
        const back = dx >= 0 ? 64 : 128;
        // A walk covers about 1.5 px a frame, so a lift further off needs longer walks: the
        // same number of timings, moved out to its distance. For a lift within a few tiles
        // they are the timings there always were, short ones included: Mario can be coasting
        // toward it already.
        const longest = Math.abs(dx) <= 96 ? 44 : Math.min(118, 2 * Math.round(Math.abs(dx) / 3) + 22);
        for (let walk = longest - 44; walk <= longest; walk += 2) {
          add(LIFT_BOARD, [...repeat(toward, walk), ...repeat(0, 56)]);
          add(LIFT_BOARD, [
            ...repeat(toward, walk),
            ...repeat(back, Math.ceil(walk / 3) + 2),
            ...repeat(0, 20),
          ]);
        }
      }
    }
  }
  return moves;
}
