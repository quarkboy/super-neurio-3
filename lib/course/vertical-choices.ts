import {
  evasiveJumps,
  position,
  swimManeuvers,
  verticalStageRoom,
} from "../planner/course-motor.ts";
import { stageTile } from "../planner/stage-routes.ts";
import { repeat } from "../shared/arrays.ts";
import { cart, type Packet, RAM, ram } from "../smb3/memory.ts";

export function verticalChoices(p: Packet, aim?: { x: number; y: number } | null) {
  const hold = (mask: number, frames: number) => repeat(mask, frames);
  const moves: Array<{
    kind: string;
    masks: number[];
    land?: boolean;
    mouth?: { x: number; y: number };
    jump?: boolean;
    evasive?: boolean;
  }> = [
    { kind: "wait", masks: hold(0, 20) },
    // Long enough to sit out part of a Piranha Plant's cycle.
    { kind: "wait", masks: hold(0, 45) },
    { kind: "wait", masks: hold(0, 90) },
  ];
  // The map now plans these rooms too, so the menu needs the same range of
  // runs and jumps the explorer rehearses with.
  for (const [dir, side] of [
    [128, "right"],
    [64, "left"],
  ] as const) {
    for (const n of [12, 36]) moves.push({ kind: `run ${side}`, masks: hold(dir | 2, n) });
    moves.push({
      kind: `hop ${side}`,
      land: true,
      masks: [...hold(dir | 3, 18), ...hold(dir, 60)],
    });
    // Each jump runs until Mario lands; a move that stops in mid-air leaves
    // the next decision to start from a fall.
    for (const n of [13, 28, 48])
      moves.push({
        kind: `jump ${side}`,
        land: true,
        masks: [dir | 2, ...hold(dir | 3, n), ...hold(dir | 2, 110 - n)],
      });
    for (const [n, drift] of [
      [28, 14],
      [48, 24],
    ])
      moves.push({
        kind: `jump ${side} and drop straight`,
        land: true,
        masks: [dir | 2, ...hold(dir | 3, n), ...hold(dir | 2, drift), ...hold(0, 100 - n - drift)],
      });
    // Mario jumps higher the faster he is running: a standing jump tops out
    // near 70 px, and a five-tile step needs a real run-up.
    for (const run of [12, 26, 40])
      moves.push({
        kind: `running jump ${side}`,
        land: true,
        masks: [...hold(dir | 2, run), ...hold(dir | 3, 31), ...hold(dir | 2, 80)],
      });
    // Up past the end of a ledge first, then over onto it.
    for (const rise of [14, 18, 22])
      moves.push({
        kind: `jump up, then ${side}`,
        land: true,
        masks: [2, ...hold(3, rise), ...hold(dir | 3, 24), ...hold(dir, 80)],
      });
    moves.push({
      kind: `jump ${side}, then back`,
      land: true,
      masks: [dir | 2, ...hold(dir | 3, 16), ...hold((192 ^ dir) | 3, 24), ...hold(0, 70)],
    });
    moves.push({
      kind: `step off ${side}`,
      land: true,
      masks: [...hold(dir, 14), ...hold(0, 90)],
    });
  }
  moves.push({ kind: "jump up", land: true, masks: [2, ...hold(3, 32), ...hold(2, 80)] });
  // Toward the route's next landing: a spread of jump heights, of moments to
  // start moving across and of how long to keep moving, so that one of them
  // comes down on a foothold as small as a single block.
  const here = position(p);
  if (aim && Math.abs(aim.x - here.x) <= 96) {
    const dir = aim.x > here.x ? 128 : 64;
    const side = dir === 128 ? "right" : "left";
    for (const rise of [12, 20, 31])
      for (const delay of [0, 10, 18])
        for (const drift of [4, 8, 12, 16, 22, 30])
          moves.push({
            kind: `aimed jump ${side}`,
            land: true,
            masks: Array.from(
              { length: 110 },
              (_, f) => (f < rise ? 1 : 0) | (f >= delay && f < delay + drift ? dir : 0),
            ),
          });
  }
  // Mario keeps bouncing on a note block. The high jump (86 px) comes from
  // pressing A as the block throws him, so the press is tried at each moment
  // of the bounce.
  const c = cart(p);
  const col = Math.floor(here.x / 16);
  const row = Math.floor(here.feet / 16);
  const bouncing = [-1, 0, 1].some((dc) =>
    [0, 1, 2, 3].some((dr) => stageTile(c, col + dc, row + dr, true) === 0x2e),
  );
  if (bouncing)
    for (const [dir, side] of [
      [128, "right"],
      [64, "left"],
    ] as const) {
      if (aim && (aim.x > here.x ? 128 : 64) !== dir) continue;
      for (let wait = 0; wait <= 39; wait += 3)
        for (const [delay, drift] of [
          [0, 12],
          [0, 30],
          [10, 16],
          [14, 20],
          [18, 24],
          [22, 24],
        ])
          moves.push({
            kind: `spring jump ${side}`,
            land: true,
            masks: [
              ...hold(0, wait),
              ...Array.from(
                { length: 100 },
                (_, f) => (f < 24 ? 1 : 0) | (f >= delay && f < delay + drift ? dir : 0),
              ),
            ],
          });
    }
  // Line up with a nearby pipe mouth before pressing into it, as the
  // horizontal menu does.
  const at = position(p);
  for (const pipe of verticalStageRoom(p).portals) {
    if (!pipe.name.endsWith("pipe") || Math.abs(pipe.x - at.x) > 82 || Math.abs(pipe.y - at.feet) > 128)
      continue;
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
        moves.push({
          kind: "enter overhead pipe",
          mouth,
          masks: [...hold(dir, n), ...hold(0, 4), ...hold(17, 24), ...hold(16, 30)],
        });
        if (n <= 24)
          moves.push({
            kind: "enter overhead pipe",
            mouth,
            masks: [0, ...hold(dir | 17, n), ...hold(17, 40), ...hold(16, 45)],
          });
      } else {
        moves.push({ kind: "enter down", mouth, masks: [...hold(dir | 32, n), ...hold(32, 60)] });
      }
    }
    if (pipe.y + 20 < at.feet)
      moves.push({ kind: "enter overhead pipe", mouth, masks: [0, ...hold(17, 90)] });
  }
  // A door on Mario's floor: walk to it and press Up, as the horizontal menu
  // does. Without this a route out through a door had no move to end on.
  for (const door of verticalStageRoom(p).portals) {
    if (door.name !== "door" || Math.abs(door.x - at.x) > 84 || Math.abs(door.y + 16 - at.feet) > 24) continue;
    const dx = door.x - at.x,
      dir = dx >= 0 ? 128 : 64;
    for (const n of new Set([Math.ceil(Math.sqrt(35 * Math.abs(dx))), Math.ceil(Math.abs(dx) / 2)]))
      moves.push({ kind: "enter up", masks: [...hold(dir, Math.min(n, 60)), ...hold(16, 65)] });
  }
  const r = ram(p);
  // On a directional lift: stay aboard while it carries Mario, or hop to
  // turn the steerable kind, steering to come down on it again (it moves
  // about 20 px during a hop).
  const lifted = [0, 1, 2, 3, 4].some(
    (i) =>
      r[RAM.OBJ_STATE + i] &&
      (r[RAM.OBJ_ID + i] === 0xa8 || r[RAM.OBJ_ID + i] === 0xa9) &&
      Math.abs(r[RAM.OBJ_X_LO + i] + 16 - (here.x & 255)) <= 26 &&
      Math.abs(r[RAM.OBJ_Y_LO + i] + 256 * r.readInt8(RAM.OBJ_Y_HI + i) + 1 - here.feet) <= 6,
  );
  const liftTile = [-1, 0].some((dc) =>
    [0x54, 0x56, 0x58, 0x5a].includes(stageTile(c, col + dc, Math.floor(here.feet / 16), true)),
  );
  if (lifted || liftTile) {
    for (const n of [40, 100, 170]) moves.push({ kind: "ride the lift", masks: hold(0, n) });
    // Shift across the lift to pass a block over one of its two columns.
    for (const [dir, side] of [
      [128, "right"],
      [64, "left"],
    ] as const)
      for (const stepFrames of [5, 10])
        for (const n of [40, 100, 160])
          moves.push({
            kind: `step ${side} on the lift and ride`,
            masks: [...hold(dir, stepFrames), ...hold(0, n)],
          });
    // A block over one column further along: ride up to it first, then shift.
    for (const [dir, side] of [
      [128, "right"],
      [64, "left"],
    ] as const)
      for (const before of [20, 40, 60])
        for (const n of [50, 110])
          // The longer step crosses from one column of the lift to the other.
          for (const stepFrames of n === 50 ? [8, 16] : [8])
            moves.push({
              kind: `ride, then step ${side} and ride on`,
              masks: [...hold(0, before), ...hold(dir, stepFrames), ...hold(0, n)],
            });
    for (const [steer, side] of [
      [0, ""],
      [64, ", steering left"],
      [128, ", steering right"],
    ] as const)
      for (const n of [30, 80, 130])
        moves.push({
          kind: `hop to turn the lift${side}`,
          masks: [...hold(steer | 1, 4), ...hold(steer, 10), ...hold(0, 26 + n)],
        });
  }
  moves.push(...evasiveJumps(r));
  if (r[RAM.IN_WATER]) moves.push(...swimManeuvers().filter((m) => m.masks.length === 40));
  return new Map(moves.map((m, i) => [`M${i + 1}`, { ...m, text: m.kind }]));
}
