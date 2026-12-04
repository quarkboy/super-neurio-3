import { RAM } from "../smb3/memory.ts";
import { type Lift, MUNCHER_TILE, type Point, type SectorData } from "./platform-sectors.ts";
import { stageTile } from "./stage-routes.ts";

export type Portal = {
  name: string;
  x: number;
  y: number;
  junction?: number;
  usable: boolean;
  // Exists only while a P-switch is running.
  hidden?: boolean;
  dest?: number;
  arrival?: Point;
};

export type Layout = {
  key: string;
  selector: string;
  vertical: boolean;
  graph: SectorData;
  portals: Portal[];
  card?: Point;
  // A fortress or airship ends at its boss, not at a card.
  boss?: Point;
  // The brick that holds a P-switch; the switch comes out on top of it.
  pswitch?: { x: number; y: number };
  // Visible ? blocks. What is inside one is not recorded.
  // A giant ? block is an object, two tiles wide, with no tile to watch.
  qblocks?: { x: number; y: number; giant?: boolean }[];
  // Where the level places enemies that leave a shell.
  carriers?: Point[];
};

export type Atlas = { version: number; rom: string; stage: string; layouts: Layout[] };

export const selector = (c: Buffer) =>
  `${c.subarray(0x1f54, 0x1f74).toString("hex")}/${c.subarray(0x1b40, 0x1bd0).toString("hex")}`;

// Muncher cells of a room, from its tiles.
export function muncherCells(
  c: Buffer,
  cols: number,
  rows: number,
  vertical: boolean,
  tileset: number,
) {
  const cells: number[] = [];
  if (tileset !== 4) return cells;
  for (let row = 0; row < rows; row++)
    for (let col = 0; col < cols; col++)
      if (stageTile(c, col, row, vertical) === MUNCHER_TILE) cells.push(row * cols + col);
  return cells;
}

export const withMunchers = (graph: SectorData, cells: number[]) =>
  cells.length ? { ...graph, munchers: cells } : graph;

// The directional lift Mario is standing on, from the live object list.
export function liftUnder(r: Buffer, pose: { x: number; feet: number }): "any" | "fixed" | null {
  for (let i = 0; i < 5; i++) {
    if (!r[RAM.OBJ_STATE + i] || (r[RAM.OBJ_ID + i] !== 0xa8 && r[RAM.OBJ_ID + i] !== 0xa9))
      continue;
    if (
      Math.abs(r[RAM.OBJ_X_LO + i] + 16 - (pose.x & 255)) <= 26 &&
      Math.abs(r[RAM.OBJ_Y_LO + i] + 256 * r.readInt8(RAM.OBJ_Y_HI + i) + 1 - pose.feet) <= 6
    )
      return r[RAM.OBJ_ID + i] === 0xa9 ? "any" : "fixed";
  }
  return null;
}

// The directional lifts of a vertical room, from its tiles: a pair of arrow
// tiles each. Which way each kind goes was measured in 7-6 (the right-moving
// kind is taken as the mirror of the left-moving one).
export function directionalLifts(c: Buffer, cols: number, rows: number, vertical: boolean): Lift[] {
  if (!vertical) return [];
  const kinds = new Map<number, Lift["kind"]>([
    [0x54, "up"],
    [0x56, "right"],
    [0x58, "left"],
    [0x5a, "any"],
  ]);
  const lifts: Lift[] = [];
  for (let row = 0; row < rows; row++)
    for (let col = 0; col + 1 < cols; col++) {
      const kind = kinds.get(stageTile(c, col, row, true));
      if (
        kind &&
        stageTile(c, col + 1, row, true) ===
          stageTile(c, col, row, true) + (kind === "any" ? 2 : 1)
      )
        lifts.push({ col, row, kind });
    }
  return lifts;
}

// Cells of the level's stationary enemies (the Nipper that stays in place), from its object list.
export function stationaryEnemies(c: Buffer, cols: number) {
  const cells: number[] = [];
  for (let i = 0x1b41; i + 2 < 0x1bd0 && c[i] !== 255; i += 3)
    if (c[i] === 0x33) cells.push((c[i + 2] & 31) * cols + c[i + 1]);
  return cells;
}

// Where each transit pipe of a vertical room comes out, read from the level's
// own tiles. The game carries Mario along the pipe's body, so following the
// body from one mouth, round any elbows, to the next mouth gives the pair.
// Sideways steps are only taken along horizontal body or corner tiles, since
// two upright pipes can stand side by side; a crossing is passed straight
// through, since an upright pipe can run behind a level one.
export function pairVerticalPipes(
  c: Buffer,
  cols: number,
  rows: number,
  portals: Portal[],
  id: number,
  materials: number[],
) {
  const tile = (col: number, r: number) =>
    col < 0 || col >= cols || r < 0 || r >= rows ? -1 : c[r * cols + col];
  const upright = new Set([0xba, 0xbb]);
  const level = new Set([0x99, 0x9d]);
  const corner = new Set([0x50, 0x4d, 0x4c, 0x51, 0x4e, 0x4f, 0x52, 0x53]);
  const crossing = new Set([
    0xa3, 0xa4, 0xa5, 0xa6, 0xa8, 0xa9, 0xaa, 0xab,
    // A sideways pipe can also lie across an upright one.
    0xb6, 0xb7, 0xb8, 0xb9,
  ]);
  const mouth = new Set([0x91, 0x92]);
  const cap = new Set([0x9a, 0x9e]);
  for (const pipe of portals) {
    if (!/^(transit|side) pipe$/.test(pipe.name) || pipe.dest !== undefined) continue;
    const side = pipe.name === "side pipe";
    // A transit mouth is two tiles wide, named by its right tile's left edge.
    // A sideways mouth is the end cap of a level pipe, named by its lower tile.
    const col = side ? pipe.x >> 4 : (pipe.x >> 4) - 1;
    const row = side ? (pipe.y >> 4) - 1 : pipe.y >> 4;
    const runs = (t: number) => upright.has(t) || corner.has(t) || crossing.has(t);
    const along = (t: number) => level.has(t) || corner.has(t);
    let first: number[];
    if (side) {
      if (!cap.has(tile(col, row))) continue;
      const right = along(tile(col + 1, row));
      const left = along(tile(col - 1, row));
      if (right === left) continue;
      first = [col + (right ? 1 : -1), row];
      // Mario walks into a sideways mouth, so there must be floor in front of it.
      if (!(materials[(row + 1) * cols + col + (right ? -1 : 1)] > 0)) {
        pipe.usable = false;
        continue;
      }
    } else {
      // Which way the pipe runs from this mouth. A level pipe lying against
      // the mouth's open side is not part of it.
      const below = runs(tile(col, row + 1));
      const above = runs(tile(col, row - 1));
      if (below === above) continue;
      first = [col, row + (below ? 1 : -1)];
      // A mouth resting on a level pipe is where that pipe turns upward, not
      // an opening: Mario gets in through the level pipe's own end.
      if (level.has(tile(col, row + (below ? -1 : 1)))) {
        pipe.usable = false;
        continue;
      }
    }
    const own = (colIdx: number, r: number) =>
      side ? colIdx === col && (r === row || r === row - 1) : r === row && (colIdx === col || colIdx === col + 1);
    // A level pipe is two tiles high; follow both rows from a sideways mouth.
    const seen = new Set<number>();
    const queue = side ? [first, [first[0], first[1] - 1]] : [first];
    let end: { c: number; r: number; dc: number; dr: number } | null = null;
    let capEnd: typeof end = null;
    while (queue.length && !end) {
      const [colIdx, r] = queue.pop()!;
      if (seen.has(r * cols + colIdx)) continue;
      seen.add(r * cols + colIdx);
      const here = tile(colIdx, r);
      for (const [dc, dr] of [
        [0, 1],
        [0, -1],
        [1, 0],
        [-1, 0],
      ]) {
        const next = tile(colIdx + dc, r + dr);
        if (own(colIdx + dc, r + dr)) continue;
        if (dr) {
          if (mouth.has(next)) {
            // A mouth resting on a level pipe is not joined to it: the game
            // only turns Mario at an elbow, and carries him on to the far cap.
            if (level.has(here)) continue;
            end = { c: colIdx + dc, r: r + dr, dc, dr };
            break;
          }
          if (upright.has(next) || corner.has(next) || crossing.has(next))
            queue.push([colIdx + dc, r + dr]);
        } else if (!crossing.has(here) && along(here)) {
          // The far cap of the same level pipe is an end only if nothing
          // better turns up: a pipe that also rises ends at its upright mouth.
          if (cap.has(next)) {
            capEnd ??= { c: colIdx + dc, r: r + dr, dc, dr };
            continue;
          }
          if (along(next)) queue.push([colIdx + dc, r + dr]);
        }
      }
    }
    // A level pipe capped at both ends with no upright run is a ledge, not a way through.
    end ??= capEnd;
    if (!end) continue;
    pipe.dest = id;
    if (end.dr) {
      // Arriving by moving up, Mario comes out on top; moving down, underneath.
      const left = tile(end.c, end.r) === 0x91 ? end.c : end.c - 1;
      pipe.arrival =
        end.dr < 0
          ? { x: (left + 1) * 16, feet: end.r * 16 }
          : { x: (left + 1) * 16, feet: (end.r + 1) * 16 + 16 };
    } else {
      // Out of a sideways mouth, beside it at the level of its lower tile.
      const lower = tile(end.c, end.r) === 0x9e ? end.r : end.r + 1;
      pipe.arrival = { x: (end.c + end.dc) * 16 + 8, feet: (lower + 1) * 16 };
    }
  }
}

// A door can open in mid-air. Mario's first footing is whatever is below it.
export function settle(graph: SectorData, point: Point): Point {
  const col = Math.floor(point.x / 16);
  for (let row = Math.floor(point.feet / 16); row < graph.rows; row++)
    if (graph.tiles[row * graph.cols + col] >= 1) return { x: point.x, feet: row * 16 };
  return point;
}
