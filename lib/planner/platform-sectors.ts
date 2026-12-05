import { stageTile } from "./stage-routes.ts";

// Immutable cache format. Each edge is tagged for every form that can use it.
// Suits with the same body size share the flood fill and motion samples.
export const sectorVersion = 69;
const AIR = 0,
  LEDGE = 1,
  SOLID = 2,
  BRICK = 3,
  GRAB = 4;
const RISE = 5,
  FALL = 6;
// A cell held by an enemy that stays put, such as a Nipper. Mario cannot
// stand or pass there; a kicked shell can, and clears it.
export const HAZARD = 7;
export const MUNCHER_TILE = 0x66;
// An invisible coin, 1-up or note block. Mario falls through it, a rising
// jump stops against it, and the bump turns it into an ordinary solid block.
// It is below SOLID so every "is this open" comparison treats it as air.
export const HIDDEN = -1;
// $03 is the invisible note block of the desert pipe courses (7-2).
const hiddenTiles = [0x03, 0x44, 0x45, 0x46];
// Quicksand in the desert tileset: its surface and its body.
const QUICKSAND = [0x49, 0x4a];
// A note block: solid, and a jump taken from it goes higher (measured: 86 px
// against 70 from the ground).
export const SPRING = 8;
// A coin is air until a P-switch runs; then coins are bricks and bricks are coins.
export const COIN = -2;
// Where a directional lift can carry Mario: a foothold that exists only for
// someone who boarded that lift. The value carries the lift's index in the
// room's list; it is below SOLID, so jumps pass through it.
export type Lift = { col: number; row: number; kind: "up" | "left" | "right" | "any" };
const ride = (lift: number) => 0.5 + lift / 1024;
export const isRide = (tile: number) => tile >= 0.5 && tile < 1;
// The spot in mid-air under a pipe mouth that hangs with no floor near it.
// Only a flight reaches it, and Mario does not stand there: he goes straight in.
export const PERCH = 0.25;
// Mark a perch under each such mouth of a horizontal room.
export function withPerches(tiles: number[], cols: number, rows: number, exits: { name: string; x: number; y: number }[]) {
  const out = [...tiles];
  for (const exit of exits) {
    if (exit.name !== "pipe") continue;
    const col = Math.floor(exit.x / 16), row = Math.floor(exit.y / 16);
    const open = (r: number) => r < rows && [col - 1, col].every((c) => c >= 0 && tiles[r * cols + c] === AIR);
    // Opening downward into clear air, with nothing to jump from within reach.
    if (row < 1 || tiles[(row - 1) * cols + col] < SOLID || ![1, 2, 3, 4, 5, 6, 7].every((k) => open(row + k))) continue;
    for (const c of [col - 1, col]) out[(row + 3) * cols + c] = PERCH;
  }
  return out;
}
const rideLift = (tile: number) => Math.round((tile - 0.5) * 1024);
const passable = (tile: number) => tile < SOLID || tile === HAZARD;
const empty = (tile: number) => tile === AIR || tile === HIDDEN || tile === COIN;
const ALL = 127,
  SMALL = 1,
  TALL = ALL ^ SMALL,
  TAIL = (1 << 3) | (1 << 5);
const MAX_X = 352,
  MAX_UP = 320,
  MAX_DROP = 256;
const clamp = (x, a, b) => Math.max(a, Math.min(b, x));
export type Point = { x: number; feet: number };
type Platform = { id: string; left: number; right: number; top: number };
type Edge = {
  to: string;
  fromX: number;
  x: number;
  y: number;
  cost: number;
  forms: number;
  action: string;
  shell: boolean;
  flight: boolean;
  // Floor needed behind the takeoff for a jump taller than a standing one.
  runUp?: number;
  // A ride: which lift carries Mario, and whether this is where he boards it.
  lift?: number;
  board?: boolean;
  barriers?: number[];
  // A way down by standing on a falling donut lift until it drops.
  donut?: boolean;
  // A jump over unbumped blocks of a row of note blocks that would floor the gap.
  leap?: boolean;
};
type Layer = {
  height: number;
  platforms: Platform[];
  edges: Record<string, Edge[]>;
  views: Record<string, number[][]>;
};
export type SectorData = {
  cols: number;
  rows: number;
  tiles: number[];
  lifts?: Lift[];
  // Cells of a fixed lift's ride that a steerable lift can also reach,
  // with that lift's index.
  also?: Record<number, number>;
  // Cells of Munchers: floor while a Starman runs.
  munchers?: number[];
  layers: Layer[];
  // A vertical room has no side walls of its own: walking off one side
  // comes back on at the other.
  wrap?: boolean;
};

export function tileMaterials(
  cart: Buffer,
  cols: number,
  rows: number,
  vertical: boolean,
  tileset = 0,
  hazards: number[] = [],
) {
  const tiles = [];
  for (let r = 0; r < rows; r++)
    for (let c = 0; c < cols; c++) {
      const t = stageTile(cart, c, r, vertical);
      const up =
        (tileset === 3 && [0x99, 0x9c, 0x9d, 0xe2, 0xe5, 0xe6].includes(t)) ||
        (tileset === 14 && [0x25, 0x28, 0x29].includes(t));
      const down =
        (tileset === 3 && [0x9b, 0x9e, 0x9f, 0xe4, 0xe7, 0xe8].includes(t)) ||
        (tileset === 14 && [0x27, 0x2a, 0x2b].includes(t));
      // Item bricks become spent solid blocks when hit. Only the plain brick
      // promises a passage. A switch or later tile edit is observed separately.
      tiles.push(
        up
          ? RISE
          : down
            ? FALL
            : hiddenTiles.includes(t)
              ? HIDDEN
            // Spikes in the pipe-room tileset: never footing, never a way through.
            : tileset === 8 && (t === 0x0c || t === 0x0d)
              ? HAZARD
            // A Muncher: deadly to stand on, except with a Starman running.
            : tileset === 4 && t === MUNCHER_TILE
              ? HAZARD
            : t === 0x40
              ? COIN
            : t === 0x67
              ? BRICK
              : t === 0x32
                ? GRAB
                : t >= cart[0x1e98 + (t >> 6)]
                  ? t === 0x2e ? SPRING : SOLID
                  : t >= cart[0x1e94 + (t >> 6)]
                    ? LEDGE
                    : AIR,
      );
    }
  for (const cell of hazards) if (tiles[cell] === AIR) tiles[cell] = HAZARD;
  // Quicksand over an open chamber (8-2): sinking all the way through is slow and is not a move
  // the menu offers, so the sand is not a way down. Sand over solid ground is left as it is.
  if (tileset === 14)
    for (let c = 0; c < cols; c++)
      for (let r = 0; r < rows; r++) {
        if (!QUICKSAND.includes(stageTile(cart, c, r, vertical))) continue;
        let below = r;
        while (below < rows && QUICKSAND.includes(stageTile(cart, c, below, vertical))) below++;
        if (below < rows && tiles[below * cols + c] === AIR)
          for (let k = r; k < below; k++) tiles[k * cols + c] = HAZARD;
        r = below;
      }
  return tiles;
}
// A row of four or more note blocks side by side, some of them still invisible, is a bridge the
// level means to be bumped into view and walked on: in 7-2 twelve invisible note blocks are the
// way from one pipe top to the next. A jump with an unbumped block of such a row under it, at
// about the height it leaves from and lands at, is not one to count on. (A stray hidden coin or
// 1-up block under a jump is no such thing.)
const BRIDGE = 4;
function hiddenBridgeUnder(d: SectorData, fromX: number, toX: number, topA: number, topB: number) {
  const low = Math.floor(Math.min(fromX, toX) / 16), high = Math.floor(Math.max(fromX, toX) / 16);
  const note = (c: number, row: number) => at(d, c, row) === HIDDEN || at(d, c, row) === SPRING;
  for (let row = Math.min(topA, topB) >> 4; row <= (Math.max(topA, topB) >> 4) + 2; row++)
    for (let c = low + 1; c < high; c++) {
      if (at(d, c, row) !== HIDDEN) continue;
      let left = c, right = c;
      while (left > 0 && note(left - 1, row)) left--;
      while (right < d.cols - 1 && note(right + 1, row)) right++;
      if (right - left + 1 >= BRIDGE) return true;
    }
  return false;
}
function formViews(edges: Edge[], height: number) {
  // Compact identical ground-travel views (Super/Fire/Frog/Hammer and
  // Raccoon/Tanooki). The query selects a precomputed adjacency list.
  return (height === 16 ? [SMALL] : [1 << 1, 1 << 3]).map((form) =>
    edges.flatMap((e, i) => (e.forms & form ? [i] : [])),
  );
}
function at(d: SectorData, c: number, r: number) {
  if (d.wrap) c = ((c % d.cols) + d.cols) % d.cols;
  if (c < 0 || c >= d.cols || r >= d.rows) return SOLID;
  return r < 0 ? AIR : d.tiles[r * d.cols + c];
}

// Flood only through cells Mario can occupy while standing. Adjacent air
// above a gap, or across two stories, cannot join the two standing sectors.
function standingRow(d: SectorData, row: number, height: number): Platform[] {
  const open = (c: number) =>
    row > 0 &&
    c >= 0 &&
    c < d.cols &&
    !empty(at(d, c, row)) &&
    at(d, c, row) !== HAZARD &&
    // Footing under a stationary enemy is still footing: it is where Mario
    // stands once a shell has cleared the cell. Getting there is shell-only.
    passable(at(d, c, row - 1)) &&
    (height <= 16 || passable(at(d, c, row - 2)));
  const seen = new Uint8Array(d.cols),
    platforms = [];
  for (let c = 0; c < d.cols; c++) {
    if (seen[c] || !open(c)) continue;
    const queue = [c];
    seen[c] = 1;
    let left = c,
      right = c;
    for (let i = 0; i < queue.length; i++)
      for (const next of [queue[i] - 1, queue[i] + 1]) {
        if (!open(next) || seen[next]) continue;
        // A lift's ride is its own foothold, apart from the ground beside it.
        const here = at(d, queue[i], row), there = at(d, next, row);
        if (isRide(here) !== isRide(there) || (isRide(here) && here !== there)) continue;
        seen[next] = 1;
        queue.push(next);
        left = Math.min(left, next);
        right = Math.max(right, next);
      }
    platforms.push({
      id: row + "/" + left + "/" + right,
      left: left * 16,
      right: (right + 1) * 16,
      top: row * 16,
    });
  }
  return platforms;
}

function connections(d: SectorData, layer: Layer, a: Platform, b: Platform): Edge[] {
  const perch = (p: Platform) => at(d, (((p.left >> 4) % d.cols) + d.cols) % d.cols, p.top >> 4) === PERCH;
  if (perch(a)) return [];
  const edges = groundConnections(d, layer, a, b);
  return perch(b) ? edges.filter((e) => e.flight) : edges;
}

function groundConnections(
  d: SectorData,
  layer: Layer,
  a: Platform,
  b: Platform,
): Edge[] {
  const dy = b.top - a.top,
    gap = Math.max(0, a.left - b.right, b.left - a.right);
  if (a.id === b.id) return [];
  const forms = layer.height === 16 ? SMALL : TALL;
  // A ride foothold is reached only from its own lift, and only onward in
  // the direction the lift travels.
  const cell = (p: Platform) => at(d, (((p.left >> 4) % d.cols) + d.cols) % d.cols, p.top >> 4);
  if (isRide(cell(b))) {
    const lifts = d.lifts ?? [];
    const basis = (lift: Lift) => ({ id: "", left: lift.col * 16, right: lift.col * 16 + 32, top: lift.row * 16 });
    // Whether `lift` carries Mario from `from` to b without his being pushed
    // off on the way: every position between is somewhere a lift can be
    // ridden. Rides of different lifts can cross.
    const carried = (lift: Lift, from: Platform) => {
      const own = (c: number, r: number) => r === lift.row && [0, 1].includes((((c - lift.col) % d.cols) + d.cols) % d.cols);
      const open = (c: number, r: number) => isRide(at(d, ((c % d.cols) + d.cols) % d.cols, r)) || own(c, r);
      // The steerable lift is followed one row at a time, so the route bends
      // round whatever is overhead instead of heading straight into it.
      if (lift.kind === "any") return b.top === from.top - 16 && Math.min(b.right, from.right) > Math.max(b.left, from.left);
      if (lift.kind === "up") {
        if (!(b.top < from.top) || b.right <= lift.col * 16 || b.left >= lift.col * 16 + 32) return false;
        for (let r = (from.top >> 4) - 1; r > b.top >> 4; r--) if (!open(lift.col, r) && !open(lift.col + 1, r)) return false;
        return true;
      }
      if (b.top !== from.top || (lift.kind === "left") !== (b.left < from.left)) return false;
      const step = lift.kind === "left" ? -1 : 1;
      for (let c = step < 0 ? (from.left >> 4) - 1 : from.right >> 4, n = 0; n < 28; c += step, n++) {
        if (c * 16 >= b.left && c * 16 < b.right) return true;
        if (!open(c, b.top >> 4)) return false;
      }
      return false;
    };
    const rideEdge = (from: Platform, lift: Lift, board = false): Edge => {
      const fromX = clamp((b.left + b.right) / 2, Math.max(a.left, from.left) + 8, Math.min(a.right, from.right) - 8),
        x = clamp(fromX, b.left + 8, b.right - 8);
      return { to: b.id, fromX, x, y: b.top, cost: 8 + Math.abs(dy) + Math.abs(x - fromX), forms, action: "ride", shell: false, flight: false,
        lift: lifts.indexOf(lift), ...(board && { board }) };
    };
    const owner = lifts[rideLift(cell(b))];
    if (!owner) return [];
    // The lifts that can be at a foothold: the one whose stretch it is, and
    // a steerable one whose area crosses it.
    const there = (p: Platform) => {
      const c = (((p.left >> 4) % d.cols) + d.cols) % d.cols, i = (p.top >> 4) * d.cols + c;
      return [lifts[rideLift(cell(p))], ...(d.also?.[i] !== undefined ? [lifts[d.also[i]]] : [])];
    };
    if (isRide(cell(a))) {
      // Already riding: onward with each lift that serves both footholds.
      // The route search keeps to the lift Mario is actually on.
      return there(a).filter((lift) => lift && there(b).includes(lift) && carried(lift, a)).map((lift) => rideEdge(a, lift));
    }
    // Boarding: from a lift's own tiles, wherever that lift goes.
    const boarded = lifts.find((lift) => a.top === lift.row * 16 && a.left <= lift.col * 16 && a.right >= lift.col * 16 + 32);
    if (boarded) return carried(boarded, basis(boarded)) ? [rideEdge(basis(boarded), boarded, true)] : [];
    // From other ground, only a stretch a sideways lift reaches on its own
    // after an obstacle has pushed Mario off it: he gets round the obstacle
    // and boards again as it comes by. The lift keeps running without him.
    if (owner.kind === "any" || owner.kind === "up" || carried(owner, basis(owner))) return [];
  }
  if (gap > MAX_X || dy < -MAX_UP || dy > MAX_DROP) return [];
  const best = new Map<string, Edge>();
  // A lower shelf can extend underneath this one. A jump aimed at the
  // nearest point on it would pass through our own floor. Walk past the lip
  // first, then descend in an unobstructed column above the landing.
  if (dy > 0) {
    for (const [fromX,x] of [[a.left+8,a.left-8],[a.right-8,a.right+8]]) {
      // The landing can also begin exactly at the lip, with nothing of it underneath.
      if (x < b.left || x >= b.right) continue;
      const col = Math.floor(x/16);
      let clear = true;
      for (let row = Math.floor((a.top-layer.height)/16); row < b.top/16; row++) {
        const tile = at(d,col,row);
        if (tile >= SOLID || (tile === LEDGE && row*16 >= a.top)) { clear = false; break; }
      }
      if (clear) best.set("walk-off/"+x,{
        to:b.id, fromX, x, y:b.top, cost:16+dy, forms, action:"drop", shell:false, flight:false,
      });
    }
  }
  // A tall Mario can remove a ceiling brick from underneath and then jump
  // through the aperture onto the neighboring intact lip. The destroyed
  // tile itself cannot be the landing.
  if (forms === TALL && dy <= -48 && dy >= -82) {
    const row = b.top >> 4;
    for (
      let c = Math.max(a.left, b.left) >> 4;
      c < Math.min(a.right, b.right) / 16;
      c++
    ) {
      if (at(d, c, row) !== BRICK) continue;
      let clear = true;
      for (let r = row + 1; r < a.top / 16; r++)
        if (at(d, c, r) >= SOLID) {
          clear = false;
          break;
        }
      if (!clear) continue;
      for (const neighbor of [c - 1, c + 1]) {
        const x = neighbor * 16 + 8;
        if (
          x < b.left ||
          x >= b.right ||
          ![SOLID, SPRING, LEDGE].includes(at(d, neighbor, row))
        )
          continue;
        best.set("bump/" + c + "/" + neighbor, {
          to: b.id,
          fromX: c * 16 + 8,
          x,
          y: b.top,
          cost: Math.abs(dy) + 64,
          forms: TALL,
          action: "break the brick from below",
          shell: false,
          flight: false,
          barriers: [row * d.cols + c],
        });
      }
    }
  }
  if (Math.abs(dy) === 16) {
    const right = a.right <= b.right;
    const fromX = right ? a.right - 8 : a.left + 8,
      x = right ? b.left + 8 : b.right - 8;
    if (Math.abs(fromX - x) <= 32) {
      const required = (x - fromX) * dy < 0 ? RISE : FALL;
      if (
        at(d, fromX >> 4, a.top >> 4) === required ||
        at(d, x >> 4, b.top >> 4) === required
      )
        best.set("slope", {
          to: b.id,
          fromX,
          x,
          y: b.top,
          cost: Math.hypot(x - fromX, dy),
          forms,
          action: "follow the slope",
          shell: false,
          flight: false,
        });
    }
  }
  // A one-tile hole in the floor above, beside the end of the upper platform.
  // Mario rises straight through it and steps onto the platform; the sampled
  // arcs below move sideways too fast to fit. A standing jump clears four tiles.
  if (dy < 0 && dy >= -64) {
    const rowA = a.top >> 4, rowB = b.top >> 4;
    for (const [c, landing] of [[(b.left >> 4) - 1, b.left + 8], [b.right >> 4, b.right - 8]]) {
      const fromX = clamp(c * 16 + 8, a.left + 4, a.right - 4);
      if (Math.abs(fromX - (c * 16 + 8)) > 20) continue;
      let open = true;
      // A hidden block is no hole: a rising jump stops against it and makes it solid.
      for (let r = rowB - Math.ceil(layer.height / 16); r < rowA && open; r++) open = empty(at(d, c, r)) && at(d, c, r) !== HIDDEN;
      // Headroom over the landing tile as well.
      for (let r = rowB - Math.ceil(layer.height / 16); r < rowB && open; r++) open = at(d, landing >> 4, r) < SOLID;
      if (open) best.set("hole/" + c, {
        to: b.id, fromX, x: landing, y: b.top, cost: 48 - dy, forms, action: "jump", shell: false, flight: false,
      });
    }
  }
  // Test takeoffs at both lips and beneath the edge of an overlapping shelf.
  const xs = new Set([a.left + 8, a.right - 8]);
  for (const offset of [8, 24, 48]) {
    xs.add(clamp(b.left - offset, a.left + 8, a.right - 8));
    xs.add(clamp(b.right + offset, a.left + 8, a.right - 8));
  }
  // Landing a little further in clears the joint left standing where a grab
  // block was lifted out of a wall. Kept to that case: elsewhere the nearer
  // landing is the one the scrolling rooms aim for.
  for (const [start, inset] of [...xs].flatMap((x) => [[x, 8], [x, 24]])) {
    if (inset > 8 && b.right - b.left < 48) continue;
    const end = clamp(start, b.left + inset, b.right - inset),
      dx = end - start;
    // 68 is the jump that just clears a four-tile step under a low ceiling,
    // where the full 82 would hit it.
    const spring = at(d, Math.floor(start / 16), Math.floor(a.top / 16)) === SPRING;
    // A flight to a perch goes up to the mouth and no further: the pipe is right above it.
    const toPerch = at(d, (((b.left >> 4) % d.cols) + d.cols) % d.cols, b.top >> 4) === PERCH;
    for (const apex of [0, 22, 52, 68, 82, ...(spring ? [86] : []), toPerch ? Math.max(112, -dy + 2) : Math.max(112, -dy + 32)]) {
      const flight = apex >= 112;
      if (flight && !(forms & TAIL)) continue;
      // Measured in the game: a jump of this height is in the air for about
      // 12.5 + 0.62 × height frames, plus the extra fall to a lower landing at
      // 4.3 px a frame, and Mario covers at most 2.5 px a frame without a
      // long run-up. A low hop cannot span what a full jump can.
      // A walk-off only has the time it takes to fall, from rest at 5/16 px a frame squared.
      const airFrames = apex ? 12.5 + 0.62 * apex + dy / 4.3 : Math.sqrt(6.4 * Math.max(0, dy));
      if (
        !flight &&
        (dy < -apex ||
          Math.abs(dx) > Math.min(196, 144 + Math.max(0, dy) * 0.6, apex || dy > 0 ? 2.5 * airFrames + 8 : Infinity))
      )
        continue;
      if (!apex && (dy < 0 || (dy > 0 && Math.abs(dx) < 8))) continue;
      // Measured: a standing jump rises 71 px, 78 after a 14 px run and 86
      // after 41 px. A five-tile step needs that much floor behind the
      // takeoff, checked when routing, where a run-up across joined slopes
      // can be followed. Steps up to 78 px are left alone: Mario usually
      // arrives at the takeoff already moving.
      const runUp = !flight && -dy > 78 && !(spring && apex === 86) ? 40 : 0;
      const peak = apex
        ? Math.sqrt(apex) / (Math.sqrt(apex) + Math.sqrt(apex + dy))
        : 0;
      // How late in the jump Mario moves across. Off a note block he can go
      // straight up beside a ledge and only then step over onto it.
      for (const late of apex && Math.abs(dy) >= 32 ? (spring && apex === 86 ? [0, 1, 2] : [0, 1]) : [0]) {
        const steps = Math.max(
          2,
          Math.ceil((Math.abs(dx) + Math.abs(dy) + 2 * apex) / 5),
        );
        let previous = a.top,
          blocked = false,
          side = false,
          head = false,
          lift = false,
          hazard = false;
        const bricks = new Set<number>();
        for (let s = 1; s <= steps && !blocked; s++) {
          const t = s / steps,
            x = start + dx * t ** (late + 1);
          const feet = apex
            ? a.top - apex + apex * (1 - t / peak) ** 2
            : a.top + dy * t * t;
          const c = Math.floor(x / 16);
          // Descending through an intermediate one-way platform lands there.
          if (feet > previous) {
            const row = Math.ceil((previous - 0.001) / 16);
            if (row * 16 < feet - 0.01 && at(d, c, row) === LEDGE) {
              blocked = true;
              break;
            }
          }
          if (!apex && !dy && empty(at(d, c, Math.floor(feet / 16)))) {
            blocked = true;
            break;
          }
          for (const col of [
            Math.floor((x - 4) / 16),
            Math.floor((x + 4) / 16),
          ]) {
            for (
              let row = Math.floor((feet - layer.height + 1) / 16);
              row <= Math.floor((feet - 1) / 16);
              row++
            ) {
              const tile = at(d, col, row);
              if (tile === HIDDEN && feet < previous) {
                blocked = true;
                break;
              }
              if (tile < SOLID) continue;
              if (tile === HAZARD) {
                hazard = true;
                continue;
              }
              if (tile === SOLID || tile === SPRING || tile === RISE || tile === FALL) {
                blocked = true;
                break;
              }
              const cell = row * d.cols + (d.wrap ? ((col % d.cols) + d.cols) % d.cols : col);
              if (bricks.has(cell)) continue;
              bricks.add(cell);
              if (tile === GRAB) {
                lift = true;
                continue;
              }
              if (
                feet < previous &&
                previous - layer.height >= (row + 1) * 16 - 6
              )
                head = true;
              else if (Math.abs((row + 1) * 16 - feet) <= 18) side = true;
              else {
                blocked = true;
                break;
              }
            }
            if (blocked) break;
          }
          previous = feet;
        }
        if (blocked || (inset > 8 && !lift)) continue;
        const leap = hiddenBridgeUnder(d, start, end, a.top, b.top);
        const add = (usable: number, action: string, shell = false) => {
          usable &= forms;
          if (flight) usable &= TAIL;
          if (!usable) return;
          const cost =
            Math.hypot(dx, dy) +
            (flight ? 72 : apex ? 16 : 0) +
            bricks.size * 48;
          const edge = {
            to: b.id,
            fromX: start,
            x: end,
            y: b.top,
            cost,
            forms: usable,
            action,
            shell,
            flight,
            ...(runUp && { runUp }),
            ...(bricks.size ? { barriers: [...bricks] } : {}),
            ...(leap && { leap }),
          };
          const key = [action, usable, shell, flight].join("/");
          if (!best.has(key) || cost < best.get(key)!.cost) best.set(key, edge);
        };
        if (head && !(forms & TALL)) continue;
        // Past a stationary enemy only a shell goes first.
        if (hazard) {
          if (!head) add(ALL, "kick a shell through the bricks", true);
        } else if (side) {
          // A tail reaches bricks beside Mario, not ones he is falling past.
          if (Math.abs(dy) <= 16) add(TAIL, "tail-swipe the bricks");
          add(head ? TALL : ALL, "kick a shell through the bricks", true);
        } else
          add(
            head ? TALL : ALL,
            head
              ? "break the bricks from below"
              : lift
                ? "lift the grab block"
                : flight
                  ? "fly"
                  : apex
                    ? "jump"
                    : dy
                      ? "drop"
                      : "walk",
          );
      }
    }
  }
  return [...best.values()];
}
// Connections from a to b, including across the wrap: b is also tried one
// room-width to either side, and a landing there is brought back in range.
function links(d: SectorData, layer: Layer, a: Platform, b: Platform): Edge[] {
  const direct = connections(d, layer, a, b);
  if (!d.wrap) return direct;
  const width = d.cols * 16;
  for (const shift of [-width, width]) {
    const moved = { ...b, left: b.left + shift, right: b.right + shift };
    for (const e of connections(d, layer, a, moved)) direct.push({ ...e, x: ((e.x % width) + width) % width });
  }
  return direct;
}

// Mark where each lift can carry Mario. Measured in 7-6: a lift moves half a
// pixel a frame until Mario's head meets something, then vanishes and resets
// to its tile. The steerable kind starts upward and turns up, left, up, right
// at each hop; it never goes down.
function withRides(cols: number, rows: number, tiles: number[], wrap: boolean, lifts: Lift[]) {
  const also: Record<number, number> = {};
  if (!lifts.length) return { tiles, also };
  const out = [...tiles];
  const col = (c: number) => (wrap ? ((c % cols) + cols) % cols : c);
  const get = (c: number, r: number) => (r < 0 || r >= rows || col(c) < 0 || col(c) >= cols ? SOLID : tiles[r * cols + col(c)]);
  // A cell holds one lift's mark. Fixed lifts go first and keep their own
  // stretches; where a steerable lift's area crosses one, that is noted beside it.
  const order = [...lifts.entries()].sort(([, a], [, b]) => Number(a.kind === "any") - Number(b.kind === "any"));
  for (const [id, lift] of order) {
    const own = (c: number, r: number) => r === lift.row && (col(c) === lift.col || col(c) === col(lift.col + 1));
    // The lift itself passes through tiles; what matters is that Mario,
    // standing over one of its two columns, has room.
    const room = (k: number, r: number) =>
      r >= 2 && (own(k, r) || empty(get(k, r))) && get(k, r - 1) < SOLID && !own(k, r - 1);
    const fits = (c: number, r: number) => room(c, r) || room(c + 1, r);
    const mark = (c: number, r: number) => {
      for (const k of [c, c + 1]) {
        if (!room(k, r) || own(k, r)) continue;
        const i = r * cols + col(k);
        if (out[i] === AIR) out[i] = ride(id);
        else if (lift.kind === "any" && isRide(out[i]) && out[i] !== ride(id)) also[i] ??= id;
      }
    };
    if (lift.kind === "any") {
      // Each turn takes a hop, and a hop needs headroom: three clear rows over
      // one of the lift's columns. Without it the lift only carries on the way it is going.
      const turns = (c: number, r: number) =>
        [c, c + 1].some((k) => room(k, r) && [2, 3].every((n) => empty(get(k, r - n))));
      // Close under spikes a hop is fatal and so is riding on: the lift is not taken there.
      const spiked = (c: number, r: number) => [c, c + 1].some((k) => [1, 2, 3, 4].some((n) => get(k, r - n) === HAZARD));
      const rides = (c: number, r: number) => fits(c, r) && !spiked(c, r);
      // It ran for somewhat over 850 frames when measured: about 28 tiles.
      // Heading: 0 up, -1 left, 1 right.
      const key = (c: number, r: number, h: number) => (r * cols + col(c)) * 3 + h + 1;
      const seen = new Set<number>([key(lift.col, lift.row, 0)]), queue = [[lift.col, lift.row, 0, 0]];
      for (let i = 0; i < queue.length; i++) {
        const [c, r, far, h] = queue[i];
        mark(c, r);
        if (far >= 28) continue;
        const turn = turns(c, r);
        for (const [nc, nr, nh] of [[c, r - 1, 0], [c - 1, r, -1], [c + 1, r, 1]])
          if ((nh === h || turn) && rides(nc, nr) && !seen.has(key(nc, nr, nh))) {
            seen.add(key(nc, nr, nh));
            queue.push([nc, nr, far + 1, nh]);
          }
      }
      continue;
    }
    const [dc, dr] = lift.kind === "up" ? [0, -1] : lift.kind === "left" ? [-1, 0] : [1, 0];
    // A sideways lift runs on past anything that pushes Mario off it. A
    // rising one is gone once his head meets something.
    for (let k = 1; k <= 28; k++) {
      const c = lift.col + dc * k, r = lift.row + dr * k;
      if (fits(c, r)) mark(c, r);
      else if (lift.kind === "up") break;
    }
  }
  return { tiles: out, also };
}

export function buildSectors(
  cols: number,
  rows: number,
  plain: number[],
  wrap = false,
  lifts: Lift[] = [],
): SectorData {
  const { tiles, also } = withRides(cols, rows, plain, wrap, lifts);
  const d: SectorData = { cols, rows, tiles, layers: [], ...(wrap && { wrap }), ...(lifts.length && { lifts, also }) };
  for (const height of [16, 28]) {
    const layer: Layer = { height, platforms: [], edges: {}, views: {} };
    for (let r = 0; r < rows; r++)
      layer.platforms.push(...standingRow(d, r, height));
    for (const a of layer.platforms) {
      layer.edges[a.id] = layer.platforms.flatMap((b) =>
        links(d, layer, a, b),
      );
      layer.views[a.id] = formViews(layer.edges[a.id], height);
    }
    d.layers.push(layer);
  }
  return d;
}

// Immutable disk data stays valid across lives. Rebuild support runs only
// on affected rows. Also reconsider jumps crossing the edit, even when
// neither endpoint changed. Such a jump may have been impossible before.
/**
 * The map with the ways down that falling donut lifts give. A donut lift set into a floor
 * over a shaft drops when Mario stands on it and carries him down: to a floor at the bottom
 * of the shaft, or to one beside it that he steps onto as the lift passes. (Bowser's castle
 * is built on two of these: the first hall and the middle corridor each end at one.)
 * `donuts` are the lifts' cells.
 */
export function withDonutDrops(d: SectorData, donuts: Iterable<number>): SectorData {
  const open = (c: number, r: number) => r < d.rows && at(d, c, r) < SOLID;
  const layers = d.layers.map((layer) => {
    const edges = { ...layer.edges }, views = { ...layer.views };
    const forms = layer.height === 16 ? SMALL : TALL;
    // Given a map that has them already, they are worked out afresh, not added twice.
    for (const id of Object.keys(edges))
      if (edges[id].some((e) => e.donut)) {
        edges[id] = edges[id].filter((e) => !e.donut);
        views[id] = formViews(edges[id], layer.height);
      }
    for (const cell of donuts) {
      const col = cell % d.cols, row = Math.floor(cell / d.cols);
      const from = layer.platforms.find((p) => p.top === row * 16 && p.left <= col * 16 && p.right > col * 16);
      if (!from || !open(col, row + 1)) continue;
      const landings: Platform[] = [];
      for (let r = row + 1; r < d.rows; r++) {
        if (!open(col, r)) {
          const floor = layer.platforms.find((p) => p.top === r * 16 && p.left <= col * 16 && p.right > col * 16);
          if (floor) landings.push(floor);
          break;
        }
        for (const side of [-1, 1]) {
          const beside = layer.platforms.find((p) => p.top === (r + 1) * 16 && (side > 0 ? p.left === (col + 1) * 16 : p.right === col * 16));
          if (beside && open(col + side, r) && open(col + side, r - 1)) landings.push(beside);
        }
      }
      for (const to of landings) {
        if (to.id === from.id) continue;
        edges[from.id] = [...edges[from.id], { to: to.id, fromX: col * 16 + 8, x: clamp(col * 16 + 8, to.left + 8, to.right - 8), y: to.top,
          cost: 16 + (to.top - from.top), forms, action: "drop", shell: false, flight: false, donut: true }];
        views[from.id] = formViews(edges[from.id], layer.height);
      }
    }
    return { ...layer, edges, views };
  });
  return { ...d, layers };
}

export function repairSectors(
  base: SectorData,
  tiles: number[],
  changed: number[],
): SectorData {
  if (!changed.length) return base;
  const d = { ...base, tiles, layers: [] as Layer[] };
  for (const old of base.layers) {
    const rows = new Set<number>(),
      dirty = changed.map((i) => ({
        x: (i % d.cols) * 16,
        y: Math.floor(i / d.cols) * 16,
      }));
    for (const { y } of dirty)
      for (
        let r = y / 16;
        r <= Math.min(d.rows - 1, y / 16 + Math.ceil(old.height / 16));
        r++
      )
        rows.add(r);
    const platforms = old.platforms.filter((p) => !rows.has(p.top / 16));
    for (const r of rows) platforms.push(...standingRow(d, r, old.height));
    const layer: Layer = {
      height: old.height,
      platforms,
      edges: {},
      views: {},
    };
    const oldIds = new Set(old.platforms.map((p) => p.id)),
      newIds = new Set(platforms.map((p) => p.id));
    for (const a of platforms) {
      if (!oldIds.has(a.id)) {
        layer.edges[a.id] = platforms.flatMap((b) =>
          links(d, layer, a, b),
        );
        continue;
      }
      const recalc = platforms.filter((b) => {
        if (
          a.id === b.id ||
          b.left > a.right + MAX_X ||
          b.right < a.left - MAX_X ||
          b.top < a.top - MAX_UP ||
          b.top > a.top + MAX_DROP
        )
          return false;
        if (!oldIds.has(b.id)) return true;
        const left = Math.min(a.left, b.left) - 4,
          right = Math.max(a.right, b.right) + 4;
        const top =
          Math.min(a.top, b.top) - (old.height === 16 ? 82 : 112) - old.height;
        return dirty.some(
          (q) =>
            q.x + 16 >= left &&
            q.x <= right &&
            q.y + 16 >= top &&
            q.y <= Math.max(a.top, b.top),
        );
      });
      const oldEdges = old.edges[a.id];
      if (!recalc.length && oldEdges.every((e) => newIds.has(e.to))) {
        layer.edges[a.id] = oldEdges;
        continue;
      }
      const targets = new Set(recalc.map((b) => b.id));
      layer.edges[a.id] = oldEdges
        .filter((e) => newIds.has(e.to) && !targets.has(e.to))
        .concat(recalc.flatMap((b) => links(d, layer, a, b)));
    }
    for (const a of platforms)
      layer.views[a.id] =
        layer.edges[a.id] === old.edges[a.id]
          ? old.views[a.id]
          : formViews(layer.edges[a.id], old.height);
    d.layers.push(layer);
  }
  return d;
}
export function nearestPlatform(layer: Layer, p: Point, maxDistance = 80) {
  let best: Platform | null = null,
    distance = maxDistance;
  for (const s of layer.platforms) {
    const delta =
      Math.abs(s.top - p.feet) + Math.max(s.left - p.x, p.x - s.right, 0);
    if (delta < distance) {
      distance = delta;
      best = s;
    }
  }
  return best;
}

// Each slope span has a single nominal top, while feet follow its incline.
// Prefer the actual sloped tile under the point over a nearby flat lip.
export function footingPlatform(graph: SectorData, layer: Layer, p: Point, maxDistance = 80) {
  const col = Math.floor(p.x / 16);
  for (const row of [Math.floor(p.feet / 16), Math.floor(p.feet / 16) - 1]) {
    const tile = at(graph, col, row);
    if (tile !== RISE && tile !== FALL) continue;
    if (p.feet - row*16 > 16 || p.feet - row*16 >= maxDistance) continue;
    const span = layer.platforms.find(s => s.top === row*16 && p.x >= s.left && p.x < s.right);
    if (span) return span;
  }
  // Standing on the lip of real ground with a lift's ride beside it, Mario
  // is on the ground, not on the lift.
  const row = Math.floor(p.feet / 16);
  if (p.feet % 16 === 0)
    for (const dx of isRide(at(graph, col, row)) ? [-8, 8] : [0]) {
      const beside = at(graph, Math.floor((p.x + dx) / 16), row);
      if (empty(beside) || isRide(beside) || beside === HAZARD) continue;
      const span = layer.platforms.find(s => s.top === row*16 && p.x + dx >= s.left && p.x + dx < s.right);
      if (span) return span;
    }
  // Part-way between two rows of a ride, Mario is on his way to the upper
  // one: a lift never comes back down, so the lower row is behind him.
  if (p.feet % 16 !== 0 && isRide(at(graph, col, row))) {
    const span = layer.platforms.find(s => s.top === row*16 && p.x >= s.left && p.x < s.right);
    if (span) return span;
  }
  return nearestPlatform(layer,p,maxDistance);
}

// Where a fall straight down from a point in mid-air ends: the first floor under it.
export function dropFooting(d: SectorData, p: Point): Point {
  const col = Math.floor(p.x / 16);
  for (let r = Math.max(0, Math.floor(p.feet / 16)); r < d.rows; r++)
    if (!passable(at(d, col, r))) return { x: p.x, feet: r * 16 };
  return { x: p.x, feet: d.rows * 16 };
}

// Unbumped hidden blocks, each with the floor Mario can bump it from: the
// first footing in an open column beneath it, within a standing jump (70 px
// measured; from six rows below the block is 64 px over small Mario's head).
export function hiddenBlocks(d: SectorData) {
  const blocks: { x: number; y: number; stand: Point }[] = [];
  d.tiles.forEach((tile, i) => {
    if (tile !== HIDDEN) return;
    const col = i % d.cols, row = Math.floor(i / d.cols);
    for (let r = row + 1; r <= row + 6; r++) {
      const below = at(d, col, r);
      if (below === HIDDEN) continue;
      if (below >= SOLID || below === LEDGE) {
        if (r > row + 1) blocks.push({ x: col * 16 + 8, y: row * 16, stand: { x: col * 16 + 8, feet: r * 16 } });
        return;
      }
    }
  });
  return blocks;
}

// The same map as it will be once every hidden block has been bumped,
// optionally leaving one run of them (cells in one row) as it is.
export function withHiddenBumped(d: SectorData, except?: Set<number>): SectorData {
  const changed: number[] = [];
  const tiles = d.tiles.map((tile, i) => (tile === HIDDEN && !except?.has(i) ? (changed.push(i), SOLID) : tile));
  return repairSectors(d, tiles, changed);
}

// The same map while a Starman runs: Munchers are floor.
export function withStarRunning(d: SectorData) {
  const cells = (d.munchers ?? []).filter((i) => d.tiles[i] === HAZARD);
  if (!cells.length) return d;
  const tiles = [...d.tiles];
  for (const i of cells) tiles[i] = SOLID;
  return repairSectors(d, tiles, cells);
}

// The swap a running P-switch makes, on a list of materials.
export const switchSwap = (tiles: number[]) => tiles.map((tile) => (tile === BRICK ? AIR : tile === COIN ? SOLID : tile));

// The same map while a P-switch runs.
export function withSwitchRunning(d: SectorData): SectorData {
  const tiles = switchSwap(d.tiles);
  return repairSectors(d, tiles, tiles.flatMap((tile, i) => (tile === d.tiles[i] ? [] : [i])));
}

// The same map with every grab block lifted out of the way, optionally
// leaving one group of them where it is.
export function withGrabsLifted(d: SectorData, except?: Set<number>): SectorData {
  const changed: number[] = [];
  const tiles = d.tiles.map((tile, i) => (tile === GRAB && !except?.has(i) ? (changed.push(i), AIR) : tile));
  return repairSectors(d, tiles, changed);
}

// Grab blocks that touch, as sets of cell indices.
export function grabGroups(d: SectorData) {
  const seen = new Set<number>(), groups: Set<number>[] = [];
  d.tiles.forEach((tile, i) => {
    if (tile !== GRAB || seen.has(i)) return;
    const group = new Set([i]), queue = [i];
    seen.add(i);
    for (const cell of queue)
      for (const next of [cell - 1, cell + 1, cell - d.cols, cell + d.cols])
        if (d.tiles[next] === GRAB && !seen.has(next)) { seen.add(next); group.add(next); queue.push(next); }
    groups.push(group);
  });
  return groups;
}

// Hidden blocks side by side in one row, as sets of cell indices.
export function hiddenRuns(d: SectorData) {
  const runs: Set<number>[] = [];
  d.tiles.forEach((tile, i) => {
    if (tile !== HIDDEN) return;
    const last = runs.at(-1);
    if (last?.has(i - 1) && i % d.cols) last.add(i);
    else runs.push(new Set([i]));
  });
  return runs;
}

// Where Mario stands to use an exit. A pipe mouth that opens downward is
// entered by jumping up from the floor directly beneath it, not from the
// nearest ledge at about the mouth's height.
export function exitFooting(d: SectorData, exit: { name: string; x: number; y: number }): Point {
  const col = Math.floor(exit.x / 16), row = Math.floor(exit.y / 16);
  if (exit.name.endsWith("pipe") && exit.name !== "side pipe" &&
      [col, col - 1].every((c) => empty(at(d, c, row + 1)) || isRide(at(d, c, row + 1))))
  {
    // Up to five tiles of air under the mouth: a standing jump still reaches it from there
    // (measured in the lower room of 5-7, whose up pipe hangs that far above its blocks).
    const under = (real: boolean) => {
      for (let r = row + 2; r <= row + 6; r++)
        if (!empty(at(d, col, r)) && (!real || !isRide(at(d, col, r)))) return { x: exit.x, feet: r * 16 };
      return null;
    };
    const floor = under(true);
    if (floor) return floor;
    // No floor beneath: a block just beside the mouth, a little below it, is
    // where Mario jumps in from, moving across as he rises.
    for (let r = row + 2; r <= row + 4; r++)
      for (const [beside, x] of [[col - 2, (col - 1) * 16 - 4], [col + 1, (col + 1) * 16 + 4]])
        if (at(d, beside, r) >= SOLID && at(d, beside, r) !== HAZARD && passable(at(d, beside, r - 1)))
          return { x, feet: r * 16 };
    // A rising lift that passes just beside the mouth: Mario jumps across into it on the way up,
    // from high on the ride but with headroom left, since the lift is gone once his head meets something.
    const clear = (c: number, r: number) => empty(at(d, c, r)) || isRide(at(d, c, r));
    for (let r = row + 3; r <= row + 7; r++)
      for (const [beside, x] of [[col - 2, (col - 1) * 16 - 4], [col + 1, (col + 1) * 16 + 4]]) {
        const tile = at(d, beside, r);
        if (isRide(tile) && d.lifts?.[rideLift(tile)]?.kind === "up" && clear(beside, r - 1) && clear(beside, r - 2))
          return { x, feet: r * 16 };
      }
    // Otherwise from a lift passing underneath.
    const ridden = under(false);
    if (ridden) return ridden;
  }
  return { x: exit.x, feet: exit.y };
}

// A run-up can continue across platforms joined by a slope. The far end of
// the run behind a takeoff heading in `heading` (1 right, -1 left).
const slopeLinks = new WeakMap<Layer, Map<string, Set<string>>>();
export function runwayEnd(layer: Layer, start: Platform, heading: 1 | -1) {
  let links = slopeLinks.get(layer);
  if (!links) {
    links = new Map();
    const join = (a: string, b: string) => (links!.get(a) ?? links!.set(a, new Set()).get(a)!).add(b);
    for (const p of layer.platforms)
      for (const e of layer.edges[p.id] ?? [])
        if (e.action === "follow the slope") { join(p.id, e.to); join(e.to, p.id); }
    slopeLinks.set(layer, links);
  }
  const byId = new Map(layer.platforms.map((p) => [p.id, p]));
  const seen = new Set([start.id]);
  let current = start;
  for (;;) {
    const next = [...(links.get(current.id) ?? [])].map((id) => byId.get(id)!)
      .find((p) => p && !seen.has(p.id) && (heading > 0 ? p.right <= current.left + 16 : p.left >= current.right - 16));
    if (!next) return heading > 0 ? current.left : current.right;
    seen.add(next.id);
    current = next;
  }
}

// States retain the arrival X on a span. Crossing a long flat floor costs
// distance even though the entire floor belongs to one sector. Euclidean
// distance to the target is a lower bound on walking and airborne travel.
export const avoidCost = 3000;
// Floor needed behind a takeoff. The P meter fills after 192 px from a standstill on ice (measured),
// but a run that starts on a slope or from a turn fills it later: in 6-5 it was full about 205 px on.
export const FLIGHT_RUNWAY = 224;
// Horizontal distance, the short way round where the room wraps.
const across = (d: SectorData, dx: number) =>
  d.wrap ? Math.min(Math.abs(dx), d.cols * 16 - Math.abs(dx)) : Math.abs(dx);
export function sectorRoute(
  d: SectorData,
  from: Point,
  target: Point,
  suit: number,
  held: boolean,
  flightReady = false,
  {allowShellAcquisition = true, avoid, surcharge, riding, forbid}: {allowShellAcquisition?: boolean;
    // Connections not to use at all.
    forbid?: (e: Edge) => boolean;
    // Connections to cost more: given the connection and the id of the platform it leaves from.
    avoid?: (e: Edge, from: string) => boolean;
    // What a connection costs on top of its length, for a landing that is risky to make.
    surcharge?: (e: Edge) => number;
    // What Mario is standing on at the start: a steerable lift, a fixed one,
    // or no lift (null). Left out when not known.
    riding?: "any" | "fixed" | null} = {},
) {
  const layer = d.layers[suit === 0 ? 0 : 1],
    start = footingPlatform(d, layer, from),
    goal = footingPlatform(d, layer, target);
  if (!start || !goal) return null;
  const initial = {
    id: start.id,
    x: clamp(from.x, start.left + 4, start.right - 4),
    y: start.top,
    g: 0,
    first: null as Edge | null,
    gate: null as Edge | null,
    // The lift being ridden on arrival here, if any.
    lift: undefined as number | undefined,
  };
  // The lift whose stretch a foothold is, for arriving on it other than by riding.
  const stretch = (id: string) => {
    const [row, left] = id.split("/").map(Number), tile = d.tiles[row * d.cols + left];
    return isRide(tile) ? rideLift(tile) : undefined;
  };
  const queue = [{ ...initial, f: 0 }],
    costs = new Map<string, number>();
  let best = Infinity,
    answer = null;
  while (queue.length) {
    queue.sort((a, b) => b.f - a.f);
    const n = queue.pop()!;
    if (n.f >= best) break;
    if (n.g > (costs.get(n.id + "@" + n.x + "/" + (n.lift ?? "")) ?? Infinity)) continue;
    if (n.id === goal.id) {
      const total =
        n.g + Math.abs(n.x - target.x) + Math.abs(n.y - target.feet);
      if (total < best) {
        best = total;
        answer = {
          cost: total,
          first: n.first,
          gate: n.gate,
          sector: start.id,
          goal: goal.id,
        };
      }
    }
    for (const index of layer.views[n.id][suit === 3 || suit === 5 ? 1 : 0]) {
      const e = layer.edges[n.id][index];
      if (e.shell && !held && !allowShellAcquisition) continue;
      // A ride continues only with the lift Mario is on. Where two lifts'
      // stretches cross, a sideways lift does not start going up.
      if (e.action === "ride" && !e.board) {
        const kind = d.lifts?.[e.lift!]?.kind === "any" ? "any" : "fixed";
        if (n.first ? n.lift !== e.lift : riding === null || (riding !== undefined && riding !== kind)) continue;
      }
      if (forbid?.(e)) continue;
      const lift = e.action === "ride" ? e.lift : stretch(e.to);
      if (e.flight && !(n.id === start.id && flightReady) || e.runUp) {
        const runway = layer.platforms.find((p) => p.id === n.id)!;
        const length =
          e.x > e.fromX
            ? e.fromX - runwayEnd(layer, runway, 1)
            : e.x < e.fromX
              ? runwayEnd(layer, runway, -1) - e.fromX
              : Math.max(e.fromX - runwayEnd(layer, runway, 1), runwayEnd(layer, runway, -1) - e.fromX);
        // Measured on ice, the slowest footing: the P meter fills after
        // 192 px of running from a standstill.
        if (length < (e.flight ? FLIGHT_RUNWAY : e.runUp!)) continue;
      }
      const key = e.to + "@" + e.x + "/" + (lift ?? "");
      const g =
        n.g + Math.abs(n.x - e.fromX) + e.cost + (e.shell && !held ? 180 : 0) +
        // A connection the motor has failed to make stays usable, but any
        // other way round is cheaper.
        (avoid?.(e, n.id) ? avoidCost : 0) + (surcharge?.(e) ?? 0);
      if (g >= (costs.get(key) ?? Infinity)) continue;
      costs.set(key, g);
      queue.push({
        id: e.to,
        x: e.x,
        y: e.y,
        g,
        first: n.first ?? e,
        gate: n.gate ?? (e.shell ? e : null),
        lift,
        f: g + Math.hypot(across(d, target.x - e.x), target.feet - e.y),
      });
    }
  }
  return answer;
}
