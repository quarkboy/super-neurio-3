import { stageTile } from "./stage-routes.ts";

// Immutable cache format. Each edge is tagged for every form that can use it.
// Suits with the same body size share the flood fill and motion samples.
export const sectorVersion = 42;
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
// An invisible coin, 1-up or note block. Mario falls through it, a rising
// jump stops against it, and the bump turns it into an ordinary solid block.
// It is below SOLID so every "is this open" comparison treats it as air.
export const HIDDEN = -1;
const hiddenTiles = [0x44, 0x45, 0x46];
// A note block: solid, and a jump taken from it goes higher (measured: 86 px
// against 70 from the ground).
export const SPRING = 8;
// A coin is air until a P-switch runs; then coins are bricks and bricks are coins.
export const COIN = -2;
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
  barriers?: number[];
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
  return tiles;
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

function connections(
  d: SectorData,
  layer: Layer,
  a: Platform,
  b: Platform,
): Edge[] {
  const dy = b.top - a.top,
    gap = Math.max(0, a.left - b.right, b.left - a.right);
  if (a.id === b.id || gap > MAX_X || dy < -MAX_UP || dy > MAX_DROP) return [];
  const forms = layer.height === 16 ? SMALL : TALL;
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
      for (let r = rowB - Math.ceil(layer.height / 16); r < rowA && open; r++) open = empty(at(d, c, r));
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
    for (const apex of [0, 22, 52, 68, 82, ...(spring ? [86] : []), Math.max(112, -dy + 32)]) {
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

export function buildSectors(
  cols: number,
  rows: number,
  tiles: number[],
  wrap = false,
): SectorData {
  const d: SectorData = { cols, rows, tiles, layers: [], ...(wrap && { wrap }) };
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
  return nearestPlatform(layer,p,maxDistance);
}

// Unbumped hidden blocks, each with the floor Mario can bump it from: the
// first footing in an open column beneath it, within a standing jump.
export function hiddenBlocks(d: SectorData) {
  const blocks: { x: number; y: number; stand: Point }[] = [];
  d.tiles.forEach((tile, i) => {
    if (tile !== HIDDEN) return;
    const col = i % d.cols, row = Math.floor(i / d.cols);
    for (let r = row + 1; r <= row + 5; r++) {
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
      empty(at(d, col, row + 1)) && empty(at(d, col - 1, row + 1)))
    for (let r = row + 2; r <= row + 5; r++)
      if (!empty(at(d, col, r))) return { x: exit.x, feet: r * 16 };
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
  {allowShellAcquisition = true, avoid}: {allowShellAcquisition?: boolean; avoid?: (e: Edge) => boolean} = {},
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
  };
  const queue = [{ ...initial, f: 0 }],
    costs = new Map<string, number>();
  let best = Infinity,
    answer = null;
  while (queue.length) {
    queue.sort((a, b) => b.f - a.f);
    const n = queue.pop()!;
    if (n.f >= best) break;
    if (n.g > (costs.get(n.id + "@" + n.x) ?? Infinity)) continue;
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
        if (length < (e.flight ? 192 : e.runUp!)) continue;
      }
      const key = e.to + "@" + e.x;
      const g =
        n.g + Math.abs(n.x - e.fromX) + e.cost + (e.shell && !held ? 180 : 0) +
        // A connection the motor has failed to make stays usable, but any
        // other way round is cheaper.
        (avoid?.(e) ? avoidCost : 0);
      if (g >= (costs.get(key) ?? Infinity)) continue;
      costs.set(key, g);
      queue.push({
        id: e.to,
        x: e.x,
        y: e.y,
        g,
        first: n.first ?? e,
        gate: n.gate ?? (e.shell ? e : null),
        f: g + Math.hypot(across(d, target.x - e.x), target.feet - e.y),
      });
    }
  }
  return answer;
}
