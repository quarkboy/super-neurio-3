import { terrainCell, tileAt } from "../smb3/smb3.ts";

export function stageTile(cart: Buffer, col: number, row: number, vertical = false) {
  if (!vertical) return tileAt(cart, col, row);
  if (col < 0 || col >= 16 || row < 0 || row >= 240) return undefined;
  return cart[row * 16 + col];
}

export type StageTarget = { name: string; x: number; y: number; kind?: "combat" | "approach" | "screen" | "ledge" | "leaf" | "lift" | "shell" | "brick" | "vine" | "climb" };

// The brick that sprouts a vine when bumped from below, the vine it grows, and
// the flag the game sets while Mario holds on. All three are the same in every
// tileset; no course uses the vine tile for anything else.
export const VINE_BLOCK = 0x6f, VINE_TILE = 0x85, CLIMBING = 0x56b;
export type Vine = { x: number; top: number; bottom: number };

export function vineBlocks(cart: Buffer, columns: number, vertical = false, rows = 27) {
  const blocks: { x: number; y: number }[] = [];
  for (let col = 0; col < columns; col++)
    for (let row = 0; row < rows; row++)
      if (stageTile(cart, col, row, vertical) === VINE_BLOCK) blocks.push({ x: col * 16 + 8, y: row * 16 });
  return blocks;
}

// Each grown vine as one column from its top edge to its bottom edge.
export function grownVines(cart: Buffer, columns: number, vertical = false, rows = 27) {
  const vines: Vine[] = [];
  for (let col = 0; col < columns; col++)
    for (let row = 0; row < rows; row++) {
      if (stageTile(cart, col, row, vertical) !== VINE_TILE) continue;
      const top = row;
      while (row + 1 < rows && stageTile(cart, col, row + 1, vertical) === VINE_TILE) row++;
      vines.push({ x: col * 16 + 8, top: top * 16, bottom: row * 16 + 16 });
    }
  return vines;
}

// A vine is worth the trip when an exit sits above Mario near its column and
// the vine, or the brick that would grow it, starts below that exit. Prefer a
// vine that already exists over a brick still to be bumped.
export function vineTarget(room, cart: Buffer, pose, memory: EntranceMemory, r?: Buffer): StageTarget | null {
  const vertical = Boolean(room.verticalRows), columns = room.width / 16, rows = room.verticalRows || 27;
  const above = (room.portals as StageTarget[]).filter(t => t.y < pose.feet - 64 && !memory.isArrivalReturn(room.key, t));
  if (!above.length) return null;
  const serves = (x: number, y: number) => above.some(t => Math.abs(t.x - x) <= 96 && t.y < y);
  const near = (x: number) => Math.abs(x - pose.x) <= 320;
  // While the vine actor is still drawing it, aim for where it will stop:
  // the last open tile under whatever is above.
  const finalTop = (vine: Vine) => {
    let top = vine.top;
    const growing = r && [0, 1, 2, 3, 4].some(i => r[0x671 + i] === 0x1f && r[0x661 + i] === 2 &&
      Math.abs(r[0x91 + i] + 256 * r[0x76 + i] + 8 - vine.x) <= 8);
    while (growing && top > 0) {
      const tile = stageTile(cart, vine.x >> 4, (top >> 4) - 1, vertical);
      if (tile === undefined || tile >= cart[0x1e94 + (tile >> 6)]) break;
      top -= 16;
    }
    return top;
  };
  const vine = grownVines(cart, columns, vertical, rows)
    .map(v => ({ ...v, top: finalTop(v) }))
    .filter(v => near(v.x) && serves(v.x, v.bottom) && pose.feet - v.top >= 40)
    .sort((a, b) => Math.abs(a.x - pose.x) - Math.abs(b.x - pose.x))[0];
  if (vine) return { name: "Climb the vine", kind: "climb", x: vine.x, y: vine.top };
  const block = vineBlocks(cart, columns, vertical, rows)
    .filter(b => near(b.x) && serves(b.x, b.y))
    .sort((a, b) => Math.abs(a.x - pose.x) - Math.abs(b.x - pose.x))[0];
  return block ? { name: "Bump the brick from below", kind: "vine", x: block.x, y: block.y } : null;
}

export function risingLift(r: Buffer) {
  const i = r.subarray(0x671,0x676).findIndex((id,i) => id === 0x2e && r[0x661+i] === 2);
  if (i < 0) return null;
  return { x:r[0x91+i]+256*r[0x76+i]+16, y:r[0xa3+i]+256*r.readInt8(0x88+i),
    active: Boolean(r[0x9a+i]) };
}
export type Arrival = { room: string; x: number; feet: number };

// A junction number is a loader operation. Multiple doors can invoke the
// same operation, even when they lead to different places in the same room.
export class EntranceMemory {
  private traversals = new Map<string, Arrival[]>();
  private counts = new Map<string, number>();
  private rooms = new Map<string, { target: StageTarget; distance: ReturnType<typeof stageDistances> }[]>();
  private landings = new Set<string>();
  private recentArrival: { room: string; mouth: StageTarget; fromRoom: string; from: StageTarget } | null = null;

  beginLife() {
    this.landings.clear();
    this.recentArrival = null;
  }

  clearArrival() {
    this.recentArrival = null;
  }

  isArrivalReturn(room: string, target: StageTarget) {
    const recent = this.recentArrival;
    if (!recent || recent.room !== room || target.name !== recent.mouth.name ||
        target.x !== recent.mouth.x || target.y !== recent.mouth.y) return false;
    // Emerging from a mouth suggests a return. A witnessed onward link
    // overrides that inference, including links to another floor of this room.
    return this.destinations(room,target).every(d => d.room === recent.fromRoom &&
      Math.abs(d.x-recent.from.x)<=24 && Math.abs(d.feet-recent.from.y)<=64);
  }

  // Where Mario has been seen swimming: the tile he was in, by cell. The game's word for it is
  // not always right. For a few frames after a pipe it is the answer from before the pipe, and
  // at a surface his feet are in the water while the tile counted here is the sky above it. So
  // a kind of tile is water when he has swum in it far more often than not (measured in 7-2:
  // deep water 3121 times to 7, the sky 134 to 3085).
  private wet = new Map<string, number>();
  private swum = new Map<string, number>();
  private walked = new Map<string, number>();
  markWater(room: string, x: number, feet: number, tile: number, swimming: boolean) {
    const kind = room + "/" + tile, counts = swimming ? this.swum : this.walked;
    counts.set(kind, (counts.get(kind) ?? 0) + 1);
    if (swimming) this.wet.set([room, x >> 4, (feet - 8) >> 4].join("/"), tile);
  }
  isWet(room: string, x: number, feet: number) {
    for (let dc = -1; dc <= 1; dc++)
      for (let dr = -1; dr <= 1; dr++) {
        const tile = this.wet.get([room, (x >> 4) + dc, ((feet - 8) >> 4) + dr].join("/"));
        if (tile !== undefined && (this.swum.get(room + "/" + tile) ?? 0) > 4 * (this.walked.get(room + "/" + tile) ?? 0)) return true;
      }
    return false;
  }

  markLanding(room: string, x: number, feet: number) {
    this.landings.add(this.region(room, x, feet));
  }
  visitedLanding(room: string, x: number, feet: number) {
    return this.landings.has(this.region(room, x, feet));
  }
  private region(room: string, x: number, feet: number) {
    return [room, Math.floor(x / 96), Math.floor(feet / 64)].join("/");
  }

  rememberRoom(room, cart: Buffer) {
    const targets = [...room.portals, ...(room.landmarks ?? []).filter(t =>
      ["goal card", "Boom Boom", "Koopaling", "Bowser"].includes(t.name))];
    this.rooms.set(room.key, targets.map(target => ({
      target, distance: stageDistances(cart, room.width / 16, target, room.verticalRows),
    })));
  }

  // A recorded arrival can be on a different floor of the same room. Only
  // follow entrances reachable from the actual arrival coordinates.
  frontierDistance(room: string, target: StageTarget) {
    const initial = this.destinations(room, target);
    if (!initial.length) return 0;
    const queue = initial.map(arrival => ({ arrival, depth: 1 }));
    const seen = new Set([this.key(room, target)]);
    for (let n = 0; n < queue.length; n++) {
      const { arrival, depth } = queue[n];
      const roomTargets = this.rooms.get(arrival.room);
      if (!roomTargets) return depth;
      for (const { target: next, distance } of roomTargets) {
        // A boss is marked where it stands or jumps, not at a place to walk to: its room is one arena.
        const boss = ["Boom Boom", "Koopaling", "Bowser"].includes(next.name);
        if (!boss && !Number.isFinite(distance(arrival.x, arrival.feet, false))) continue;
        const key = this.key(arrival.room, next);
        if (seen.has(key)) continue;
        seen.add(key);
        const outgoing = this.destinations(arrival.room, next);
        if (!outgoing.length) return depth;
        for (const dest of outgoing) queue.push({ arrival: dest, depth: depth + 1 });
      }
    }
    return Infinity;
  }

  visits(room: string, entrance: StageTarget) {
    return this.counts.get(this.key(room, entrance)) ?? 0;
  }

  destinations(room: string, entrance: StageTarget): readonly Arrival[] {
    return this.traversals.get(this.key(room, entrance)) ?? [];
  }

  record(room: string, entrance: StageTarget, arrival: Arrival, arrivalMouth?: StageTarget | null) {
    this.recentArrival = arrivalMouth ? {room:arrival.room,mouth:arrivalMouth,fromRoom:room,from:entrance} : null;
    const key = this.key(room, entrance);
    this.counts.set(key, this.visits(room, entrance) + 1);
    const destinations = this.traversals.get(key) ?? [];
    if (!destinations.some(d => d.room === arrival.room &&
      Math.abs(d.x - arrival.x) < 24 && Math.abs(d.feet - arrival.feet) < 24)) {
      destinations.push({ ...arrival });
      this.traversals.set(key, destinations);
    }
  }

  private key(room: string, entrance: StageTarget) {
    return [room, entrance.name, entrance.x, entrance.y].join("/");
  }
}

export function unexploredLedges(room, pose, memory: EntranceMemory): StageTarget[] {
  if (!room.graph) return [];
  return room.graph.surfaces().flatMap(s => {
    const left = Math.max(s.left,pose.camera-48), right = Math.min(s.right,pose.camera+304);
    if (left >= right) return [];
    // Under a solid shelf, Mario has to go around a real edge to get on top.
    const under = s.kind === "#" && pose.feet > s.top && pose.x >= s.left && pose.x < s.right;
    const xs = under && s.right-s.left >= 80
      ? [s.left+8,s.right-8].filter(x => x >= left && x < right)
      : [Math.round((left+right)/2)];
    return xs.map(x => ({ name: "unexplored ledge", kind: "ledge" as const, x, y:s.top }));
  }).filter(t => Math.abs(t.y-pose.feet)>=48 && Math.abs(t.y-pose.feet)<=192 &&
    !memory.visitedLanding(room.key,t.x,t.y))
    .sort((a,b) => Math.hypot(a.x-pose.x,a.y-pose.feet)-Math.hypot(b.x-pose.x,b.y-pose.feet))
    .slice(0,2);
}

// A tall obstruction on a raised deck can leave a walkable passage below.
// Find a real drop beside the deck while it is still ahead of the camera.
export function lowerPassage(cart: Buffer, pose): StageTarget | null {
  const col = Math.floor(pose.x/16), row = Math.floor((pose.feet-1)/16);
  for (let wall=col; wall<=col+5; wall++) {
    if (!Array.from({length:7}, (_,i) => terrainCell(cart,wall,row-i)).every(t=>t==="#")) continue;
    for (let floor=row+2; floor<Math.min(27,row+12); floor++) {
      if (terrainCell(cart,wall,floor-1)!=="." || !["=","#"].includes(terrainCell(cart,wall,floor))) continue;
      for (let drop=wall-1; drop>=Math.max(0,Math.ceil(pose.camera/16),wall-10); drop--) {
        let open = ["=","#"].includes(terrainCell(cart,drop,floor));
        for (let r=row; open && r<floor; r++) open = terrainCell(cart,drop,r)===".";
        for (let c=drop; open && c<=wall+1; c++) open = terrainCell(cart,c,floor-1)===".";
        if (open) return {name:"Descend to the lower passage", kind:"ledge", x:drop*16+8, y:floor*16};
      }
    }
  }
  return null;
}

// SMB3 accepts a door press only while Mario has footing. Suspended doors
// can be arrivals over water. Keep them available in case a moving support
// reaches them, but first try mouths that can be operated from the floor.
export function hasDoorFooting(target: StageTarget, cart: Buffer, vertical: boolean) {
  if (target.name !== "door") return true;
  for (let dy = 0; dy <= 2; dy++) {
    const tile = stageTile(cart, target.x >> 4, (target.y >> 4) + dy, vertical);
    if (tile !== undefined && tile >= cart[0x1e94+(tile >> 6)]) return true;
  }
  return false;
}

export function rankedStageTargets(room, cart: Buffer, pose, memory: EntranceMemory): StageTarget[] {
  // A P-switch door is no target until the switch is running.
  const targets = room.portals.filter(t => !t.dormant);
  if (room.goal?.name === "goal card") targets.unshift(room.goal);
  const columns = room.width / 16;
  return targets.filter(t => Number.isFinite(stageDistances(cart, columns, t, room.verticalRows)(pose.x, pose.feet, false)))
    .sort((a, b) => Number(b.name === "goal card") - Number(a.name === "goal card") ||
      Number(memory.isArrivalReturn(room.key,a)) - Number(memory.isArrivalReturn(room.key,b)) ||
      memory.visits(room.key, a) - memory.visits(room.key, b) || b.x - a.x || a.y - b.y);
}

// A tile path estimates the cost of reaching a landmark. It can pass through
// breakable bricks at a cost. The motor must establish every actual movement.
export function stageDistances(cart: Buffer, columns: number, target: StageTarget, verticalRows = 0) {
  const rows = verticalRows || 27, size = columns * rows;
  const weights = new Uint8Array(size);
  const distances = new Float64Array(size).fill(Infinity);
  const needsShell = new Uint8Array(size);
  for (let i = 0; i < size; i++) {
    const col = i % columns, row = Math.floor(i / columns);
    const tile = stageTile(cart, col, row, !!verticalRows);
    // A falling donut lift ($5B) set into a floor is a way down through it, not a wall: in
    // Bowser's castle it is the only way from the first hall to every door but the first.
    weights[i] = tile === 0x32 || tile === 0x5b ? 48 : tile >= 0x67 && tile <= 0x70 ? 70 : tile >= cart[0x1e98+(tile >> 6)] ? 0 :
      tile >= cart[0x1e94+(tile >> 6)] ? 20 : 16;
  }
  const queue: number[] = [];
  const queued = new Uint8Array(size);
  const seed = (col: number, row: number) => {
    if (col < 0 || col >= columns || row < 0 || row >= rows) return;
    const i = col + row * columns;
    if (weights[i] && distances[i] > 0) {
      distances[i] = 0;
      queued[i] = 1;
      queue.push(i);
    }
  };
  const col = Math.floor(target.x / 16), row = Math.floor(target.y / 16);
  for (let dy = -1; dy <= 1; dy++) {
    seed(col, row + dy);
    if (target.name.endsWith("pipe")) seed(col - 1, row + dy);
  }
  for (let n = 0; n < queue.length; n++) {
    const i = queue[n];
    queued[i] = 0;
    for (const delta of [-1, 1, -columns, columns]) {
      let j = i + delta;
      // A vertical room wraps: off one side is on at the other.
      const offLeft = delta === -1 && i % columns === 0, offRight = delta === 1 && j % columns === 0;
      if (verticalRows && offLeft) j = i + columns - 1;
      else if (verticalRows && offRight) j = i - columns + 1;
      else if (offLeft || offRight) continue;
      if (j < 0 || j >= size || !weights[j]) continue;
      const cost = distances[i] + weights[j] + (delta === columns ? 3 : 0);
      if (cost >= distances[j]) continue;
      distances[j] = cost;
      needsShell[j] = weights[j] === 70 ? 1 : needsShell[i];
      if (!queued[j]) { queued[j] = 1; queue.push(j); }
    }
  }
  return (x: number, feet: number, held: boolean) => {
    const col = Math.floor(x / 16);
    if (col < 0 || col >= columns) return Infinity;
    const row = Math.floor((feet - 8) / 16);
    let best = Infinity;
    // Slopes can place the foot sample inside the supporting metatile.
    for (const r of [row, row - 1]) {
      if (r < 0 || r >= rows) continue;
      const i = col + r * columns;
      const cost = distances[i] + (needsShell[i] && !held ? 170 : 0) +
        (r === row ? 0 : 18);
      best = Math.min(best, cost);
    }
    return best;
  };
}
