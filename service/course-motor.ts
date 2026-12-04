import { LandingGraph } from "./landing-graph.ts";
import { trappedHandoff, witnessedEscape, witnessedRelease } from "./handoff-safety.ts";
import { groundSpeedChoices, liveMotionPolicy, motionPredictor, type LiveMotionPolicy } from "./motion-prediction.ts";
import { CLIMBING, EntranceMemory, VINE_BLOCK, grownVines, hasDoorFooting, stageTile, vineBlocks, type StageTarget } from "./stage-routes.ts";
import {
  deckAt,
  landingRecipes,
  landingSurfaces,
  supportUnderMario,
} from "./landing-motor.ts";
import { actorName, movingCeiling, observe, terrainCell, tileAt } from "./smb3.ts";

const library = [...landingRecipes()];
const repeat = (mask, n) => Array(n).fill(mask);
export const LIFT_BOARD = "step onto the falling lift", LIFT_RIDE = "ride the lift down, then leave";
export function overheadPipeInputs(direction, approachFrames) {
  return [...repeat(direction, approachFrames), ...repeat(17, 45), ...repeat(16, 45)];
}
export function swimManeuvers() {
  const strokes = (dir: number, count: number, period: number) =>
    Array.from({length: count * period}, (_, frame) => dir | Number(frame % period < 3));
  const moves = [];
  for (const [kind, dir] of [["swim up", 0], ["swim right", 128], ["swim left", 64]] as const)
    for (const n of [5,10]) moves.push({kind, masks: strokes(dir,n,8), jump:false});
  for (const [kind, dir] of [["jump out of water right", 128], ["jump out of water left", 64], ["jump out of water", 0]] as const)
    // The short run-ups leave the water at once, before a patrolling fish arrives.
    for (const n of [1,4,8,12]) moves.push({kind, jump:true,
      masks:[...strokes(dir | 16,n,7), ...repeat(dir | 17,24), ...repeat(dir,32)]});
  // Over an obstacle: up first, then across, or both at once with quicker
  // strokes. And along the bottom of a ceiling: across with no strokes.
  for (const [side, dir] of [["right", 128], ["left", 64]] as const) {
    for (const up of [2, 4, 7])
      for (const across of [3, 6])
        moves.push({kind: "swim up, then " + side, masks: [...strokes(0,up,8), ...strokes(dir,across,8)], jump:false});
    for (const n of [6, 12]) moves.push({kind: "swim up and " + side, masks: strokes(dir,n,5), jump:false});
    for (const n of [24, 48]) moves.push({kind: "sink " + side, masks: repeat(dir,n), jump:false});
  }
  return moves;
}
const ram = (p) => Buffer.from(p.ram, "base64");
export function bossObjective(p) {
  const r = ram(p);
  // World 8's tanks and ships end in a one-screen deck room with Boom Boom,
  // not a Koopaling, so an empty search here falls through to the checks below.
  const slot = r[0x70a] === 10 && r[0x22] === 0
    ? r.subarray(0x671, 0x676).findIndex((id, i) => id === 14 && r[0x661 + i] !== 0)
    : -1;
  if (slot >= 0) {
    const c = Buffer.from(p.cart, "base64"),
      state = r[0x7bd],
      hits = r[0x7f + slot];
    const i = c.subarray(0x1fc6, 0x1fce).indexOf(0x10);
    return {
      name: ["Larry", "Morton", "Wendy", "Iggy", "Roy", "Lemmy", "Ludwig"][r[0x727]] ?? "Koopaling",
      kind: "koopaling",
      slot,
      hits,
      state,
      progress: hits * 10 + state,
      wand:
        i < 0
          ? null
          : {
              x: r[0x5c9 + i],
              y: r[0x5bf + i] + 256 * c.readInt8(0x1fd5 + i),
            },
      orb: null,
      orbCollected: false,
    };
  }
  if (r[0x70a]) {
    const orbSlot = r
      .subarray(0x671, 0x676)
      .findIndex((id, i) => id === 0x4a && r[0x661 + i] !== 0);
    if (orbSlot >= 0) {
      const collected = r[0x9a + orbSlot] !== 0;
      return {
        name: "Boom Boom",
        kind: "boom",
        slot: orbSlot,
        hits: 3,
        state: collected ? 7 : 6,
        progress: collected ? 7 : 6,
        wand: null,
        orb: collected
          ? null
          : {
              x: r[0x91 + orbSlot] + 256 * r[0x76 + orbSlot] + 8,
              y: r[0xa3 + orbSlot] + 256 * r[0x88 + orbSlot] + 16,
            },
        orbCollected: collected,
      };
    }
    const bbSlot = r
      .subarray(0x671, 0x676)
      .findIndex(
        (id, i) => (id === 0x4b || id === 0x4c) && r[0x661 + i] !== 0,
      );
    if (bbSlot >= 0) {
      const var5 = r[0x9a + bbSlot];
      const hits = Math.max(0, Math.min(3, var5 - 2));
      return {
        name: "Boom Boom",
        kind: "boom",
        slot: bbSlot,
        hits,
        state: var5,
        progress: var5,
        wand: null,
        orb: null,
        orbCollected: false,
      };
    }
  }
  if (r[0x70a] === 3) {
    const chestSlot = r
      .subarray(0x671, 0x676)
      .findIndex((id, i) => id === 0x52 && r[0x661 + i] !== 0);
    if (chestSlot >= 0) {
      return {
        name: "Hammer Bro",
        hits: 1,
        state: 2,
        progress: 2,
        wand: null,
        orb: {
          x: r[0x91 + chestSlot] + 256 * r[0x76 + chestSlot] + 8,
          y: r[0xa3 + chestSlot] + 256 * r[0x88 + chestSlot] + 16,
        },
        orbCollected: false,
      };
    }
    const hbSlot = r
      .subarray(0x671, 0x676)
      .findIndex((id, i) => id === 0x81 && r[0x661 + i] !== 0);
    if (hbSlot >= 0) {
      const alive = r[0x661 + hbSlot] === 2;
      return {
        name: "Hammer Bro",
        hits: alive ? 0 : 1,
        state: alive ? 0 : 1,
        progress: alive ? 0 : 1,
        wand: null,
        orb: null,
        orbCollected: false,
      };
    }
  }
  return null;
}
export function inCourseAnimation(packet) {
  const r = ram(packet),
    c = Buffer.from(packet.cart, "base64");
  // The fortress spike room accepts controls under renderer $A0. Only
  // advance an actual native award, map return, junction, orb victory or pipe movement.
  return Boolean(
    c[0x1974] & 128 ||
      !r[0x70a] ||
      r[0x3de] ||
      r[0x571] ||
      bossObjective(packet)?.orbCollected,
  );
}
export function roomKey(p) {
  const r = ram(p),
    c = Buffer.from(p.cart, "base64");
  return [
    r[0x70a],
    r[0x22],
    r[0x3ef],
    c.readUInt16LE(0x1dfe),
    c.readUInt16LE(0x1e00),
  ].join("/");
}
export function position(p) {
  const r = ram(p);
  const spikeRoom = r[0x100] === 0xa0 && movingCeiling(r, Buffer.from(p.cart, "base64"));
  return {
    x: r[0x90] + 256 * r[0x75] + 8,
    feet: r[0xa2] + 256 * r.readInt8(0x87) + 32,
    vx: r.readInt8(0xbd) / 16,
    camera: r[0xfd] + 256 * r[0x12] - r.readInt8(0x780),
    cameraY: r[0x3ef] ? r[0x543] + 256 * r.readInt8(0x542) : spikeRoom ? 239 : r[0xfc],
  };
}

// The object list is loaded for the whole room, including off-camera actors.
// Static route distances are estimates. Native forecasts below are authoritative.
function portalAt(cart: Buffer, tileset: number, col: number, row: number, vertical = false) {
  const t = stageTile(cart, col, row, vertical);
  const doorTile = tile => tile === 0x43 || (tile === 0x42 && tileset === 2);
  if (doorTile(t)) {
    // A tall doorway can repeat its metatile on two rows. Both contacts
    // refer to one entrance, anchored at its top tile.
    if (doorTile(stageTile(cart, col, row - 1, vertical))) return null;
    return { name: "door", junction: 3, x: col * 16 + 8, y: row * 16 + 16 };
  }
  if ([0xad, 0xaf, 0xbd].includes(t) && stageTile(cart, col + 1, row, vertical) === t + 1)
    return { name: t === 0xbd ? "exit pipe" : "pipe", junction: t === 0xbd ? 4 : t === 0xad ? 3 : 2,
      x: (col + 1) * 16, y: row * 16 };
  if ((t === 0xb3 || (vertical && t === 0x91)) && stageTile(cart,col+1,row,vertical) === t+1)
    return { name: "transit pipe", x: (col+1)*16, y: row*16 };
  // Giant Land draws its sideways exit with its own tiles; $BF is the lower mouth tile.
  if (t === 0xb5 || (vertical && t === 0x9e) || (tileset === 11 && !vertical && t === 0xbf))
    return { name: "side pipe", x: col*16+8, y: (row+1)*16 };
  return null;
}

function traversalMouth(packet, r: Buffer, at) {
  const cart = Buffer.from(packet.cart, "base64");
  const col = Math.floor(at.x / 16), row = Math.floor(at.feet / 16);
  let nearest = null, distance = Infinity;
  for (let x = Math.max(0, col - 2); x <= col + 1; x++) {
    for (let y = Math.max(0, row - 4); y <= Math.min(r[0x3ef] ? 239 : 26, row + 1); y++) {
      const portal = portalAt(cart, r[0x70a], x, y, !!r[0x3ef]);
      if (!portal || Math.abs(portal.x - at.x) > 20) continue;
      const d = Math.hypot(portal.x - at.x, portal.y - at.feet);
      if (d < distance) { nearest = portal; distance = d; }
      else if (d === distance) nearest = null;
    }
  }
  return nearest;
}

// A freshly loaded doorway can accept Up for one frame before the game
// marks Mario airborne. Check the actual door and support at his position.
export function atSuspendedDoor(packet, checkContact = false) {
  const r = ram(packet), cart = Buffer.from(packet.cart, "base64");
  const {x, feet} = position(packet);
  const vertical = Boolean(r[0x3ef]);
  for (let row = Math.floor((feet-32)/16); row <= Math.floor(feet/16); row++) {
    if (row < 0) continue;
    const door = portalAt(cart,r[0x70a],x>>4,row,vertical);
    if (door?.name !== "door") continue;
    if (checkContact) {
      const groundY = feet + (movingCeiling(r,cart) ? 239-r[0xfc] : 0);
      const floor = [x-4,x,x+3].some(px => {
        const tile = stageTile(cart,px>>4,(groundY+1)>>4,vertical);
        return tile !== undefined && tile >= cart[0x1e94+(tile>>6)];
      });
      if (floor) return false;
    } else if (hasDoorFooting(door,cart,vertical)) continue;
    for (let slot=0; slot<5; slot++) {
      const deck = deckAt(r,slot);
      if (deck && Math.abs(feet-deck.top-1)<=2 && x>=deck.left-4 && x<deck.right+4) return false;
    }
    return true;
  }
  return false;
}

export function usedSuspendedDoor(before, after, mask: number) {
  if (!(mask & 16)) return false;
  const next = ram(after);
  if (!next[0x3de] || next[0x571]) return false;
  const prev = ram(before);
  return !prev[0x3de] && !prev[0x571] && atSuspendedDoor(before,true);
}

// Vertical screens store 15 consecutive rows of 16 tiles. The object
// table encodes the screen in the high nibble of its row byte (PRG005).
export function verticalStageRoom(p) {
  const r = ram(p), cart = Buffer.from(p.cart, "base64");
  const verticalRows = Math.min(16, r[0x22]+1)*15;
  const portals = [], landmarks = [];
  for (let row=0; row<verticalRows; row++) for (let col=0; col<16; col++) {
    const target = portalAt(cart,r[0x70a],col,row,true);
    if (target) portals.push(target);
  }
  for (let i=0x1b41; i+2<0x1bd0 && cart[i]!==255; i+=3) {
    if (cart[i] === 65) {
      const row = cart[i+2];
      landmarks.push({ name: "goal card", x: cart[i+1]*16+8, y: (row>>4)*240+(row&15)*16+8 });
    }
  }
  return { key: roomKey(p), verticalRows, width: 256, portals, landmarks, goal: landmarks[0] ?? portals.at(-1) };
}

export function fixedRoom(packet) {
  if (ram(packet)[0x3ef]) return verticalStageRoom(packet);
  const width = Math.min(15, ram(packet)[0x22]+1)*256;
  const cart = Buffer.from(packet.cart, "base64"),
    r = ram(packet),
    landmarks = [];
  let autoscroll = false;
  let movingPlatforms = false;
  for (let i = 0x1b41; i + 2 < 0x1bd0 && cart[i] !== 255; i += 3) {
    if (cart[i] === 0xd3) autoscroll = true;
    if ([0x36, 0x37, 0x38, 0x3a, 0x3c, 0x3e, 0x44].includes(cart[i])) movingPlatforms = true;
    const name = {
      65: "goal card",
      75: "Boom Boom",
      76: "Boom Boom",
      24: "Bowser",
      14: "Koopaling",
      129: "Hammer Bro",
    }[cart[i]];
    if (name && (name !== "Bowser" || (r[0x70a] === 2 && r[0x727] === 7)))
      landmarks.push({
        name,
        x: cart[i + 1] * 16 + 8,
        // The row is the low five bits; a boss entry can carry flags above them.
        y: (cart[i + 2] & 31) * 16 + 8,
      });
  }
  const portals = [];
  // A door that exists only while a P-switch is running is an object, not a
  // tile. It is listed with the other exits and marked dormant until then.
  for (let i = 0x1b41; i + 2 < 0x1bd0 && cart[i] !== 255; i += 3)
    if (cart[i] === 8)
      portals.push({ name: "door", junction: 3, x: cart[i + 1] * 16 + 8, y: (cart[i + 2] & 31) * 16 + 16,
        hidden: true, dormant: r[0x567] === 0 });
  for (let col = 0; col < width / 16; col++)
    for (let row = 0; row < 27; row++) {
      const portal = portalAt(cart, r[0x70a], col, row);
      if (portal) portals.push(portal);
    }
  const goal =
    landmarks.find((a) => a.name === "goal card") ??
    landmarks.at(-1) ??
    portals.at(-1);
  return {key:roomKey(packet),verticalRows:0,width,goal,portals,landmarks,autoscroll,movingPlatforms};
}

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

function maneuvers(packet, room) {
  const s = observe(packet),
    pose = position(packet);
  const surfaces = landingSurfaces(packet, room.graph.surfaces());
  const origin = supportUnderMario(packet, surfaces, s);
  const moves = [];
  function add(kind, masks, jump = false) {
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
  const cart = Buffer.from(packet.cart, "base64");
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
      const id = tileAt(cart, col, row);
      const switchDoor = room.portals?.some((t) => t.hidden && !t.dormant &&
        t.x === col * 16 + 8 && [t.y - 16, t.y].includes(row * 16));
      if (!switchDoor && id !== 0x43 && !(id === 0x42 && ram(packet)[0x70a] === 2)) continue;
      const dx = col * 16 + 8 - pose.x,
        dir = dx >= 0 ? 128 : 64;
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
    for (const [key, indices] of room.graph.routes(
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
  if (!ram(packet)[0x3ef]) {
    if (ram(packet)[CLIMBING]) {
      // Up stops at the top of the vine. A does nothing; stepping sideways lets go.
      for (const n of [40, 120]) add("climb vine", repeat(16, n));
      add("climb down", repeat(32, 40));
      for (const dir of [128, 64])
        for (const n of [6, 16]) add("step off vine", [...repeat(dir, n), ...repeat(0, 50)], true);
    } else {
      // The game takes hold when Up is pressed while Mario overlaps the vine.
      for (const vine of grownVines(cart, room.width / 16)) {
        const dx = vine.x - pose.x;
        if (Math.abs(dx) > 72 || vine.bottom < pose.feet - 96 || vine.top > pose.feet) continue;
        const dir = dx >= 0 ? 128 : 64, walk = Math.round(Math.abs(dx) / 1.5);
        for (const n of [30, 120]) add("grab vine", [...repeat(dir, walk), ...repeat(16, n)]);
        add("grab vine", [...repeat(dir, walk), ...repeat(1, 12), ...repeat(17, 40)], true);
      }
    }
    // A grab block comes away on a fresh B press while Mario touches it,
    // and is thrown when B is released.
    for (const dir of [128, 64]) {
      const sign = dir === 128 ? 1 : -1, col = Math.floor(pose.x / 16), row = Math.floor(pose.feet / 16);
      if ([0, 1, 2].some((dx) => [-2, -1, 0].some((dy) => tileAt(cart, col + sign * dx, row + dy) === 0x32))) {
        // The block flies the way Mario faces and kills what it hits. With a shell carrier
        // ahead of it (the Koopa a later step needs), Mario turns round with the block
        // in hand and throws it behind him.
        const r = ram(packet), opposite = dir === 128 ? 64 : 128;
        const carrierAhead = [0, 1, 2, 3, 4].some((i) => r[0x661 + i] && [0x6c, 0x6d, 0x70].includes(r[0x671 + i]) &&
          (r[0x91 + i] + 256 * r[0x76 + i] + 8 - pose.x) * sign > 0 && (r[0x91 + i] + 256 * r[0x76 + i] + 8 - pose.x) * sign < 240 &&
          Math.abs(r[0xa3 + i] + 256 * r.readInt8(0x88 + i) + 16 - pose.feet) < 72);
        if (carrierAhead)
          // The press has to be a fresh one with Mario against the block: from a step away and from beside it.
          for (const walk of [4, 14])
            add("lift grab block", [...repeat(dir, walk), ...repeat(dir | 2, 8), ...repeat(opposite | 2, 18), ...repeat(opposite, 4), ...repeat(0, 10)]);
        else add("lift grab block", Array.from({ length: 5 }, () => [...repeat(dir, 4), ...repeat(dir | 2, 4)]).flat());
        // A block higher in a column, once the one beside Mario's feet is gone, comes away
        // only from a short hop (measured in 6-5: walking into the column does nothing).
        const beside = (dy: number) => [0, 1, 2].some((dx) => tileAt(cart, col + sign * dx, row + dy) === 0x32);
        if (!beside(-1) && (beside(-2) || beside(-3))) add("lift grab block", carrierAhead
          ? [...repeat(1, 4), ...repeat(dir, 4), ...repeat(dir | 2, 6), ...repeat(opposite | 2, 16), ...repeat(opposite, 4), ...repeat(0, 16)]
          : [...repeat(1, 4), ...repeat(dir, 4), ...repeat(dir | 2, 6), ...repeat(dir, 4), ...repeat(dir | 2, 6), ...repeat(0, 30)]);
      }
    }
    for (const brick of vineBlocks(cart, room.width / 16)) {
      const dx = brick.x - pose.x, below = pose.feet - brick.y - 16;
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
  if (room.goal && room.goal.y > pose.feet + 24 && !ram(packet)[0xd8]) {
    const dir = room.goal.x >= pose.x ? 128 : 64, side = dir === 128 ? 1 : -1;
    const row = Math.floor(pose.feet / 16);
    const hemmed = (col) => [row - 1, row].some((r) => terrainCell(cart, col + side, r) === "#");
    const aboard = standingDeckLabel(packet) === "falling donut block" && hemmed(Math.floor(pose.x / 16));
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
      for (let col = Math.floor((pose.x - 96) / 16); col <= Math.floor((pose.x + 96) / 16); col++)
        if (tileAt(cart, col, row) === 0x5b) lifts.add(col);
      const r = ram(packet);
      for (let i = 0; i < 5; i++) {
        if (r[0x661 + i] !== 2 || r[0x671 + i] !== 0x54) continue;
        const ax = r[0x91 + i] + 256 * r[0x76 + i], ay = r[0xa3 + i] + 256 * r.readInt8(0x88 + i);
        if (Math.abs(ay + 1 - pose.feet) <= 2 && Math.abs(ax + 8 - pose.x) <= 96) lifts.add(Math.floor((ax + 8) / 16));
      }
      for (const col of lifts) {
        if (!hemmed(col)) continue;
        const dx = col * 16 + 8 - pose.x, toward = dx >= 0 ? 128 : 64, back = dx >= 0 ? 64 : 128;
        for (let walk = 0; walk <= 44; walk += 2) {
          add(LIFT_BOARD, [...repeat(toward, walk), ...repeat(0, 56)]);
          add(LIFT_BOARD, [...repeat(toward, walk), ...repeat(back, Math.ceil(walk / 3) + 2), ...repeat(0, 20)]);
        }
      }
    }
  }
  return moves;
}

// Dense rooms can have multiple interactive tiles. Every batch runs against
// the same paused state and the resulting array preserves candidate order.
async function probeMoves(host, moves, endpoints?: "retain" | "reuse") {
  const forecasts = [];
  for (let i = 0; i < moves.length; i += 96) {
    const candidates = moves.slice(i, i + 96);
    const batch = await host.next({
      op: "probe_course",
      endpoints,
      share_prefixes: candidates.every(m => !m.check_next),
      moves: candidates,
    });
    forecasts.push(...batch.forecasts);
  }
  return forecasts;
}

type ActorSighting = {
  slot?: number;
  id?: number;
  spawn?: number;
  name: string;
  shellSource: boolean;
  firstX: number;
  firstFeet: number;
  x: number;
  feet: number;
  visible: boolean;
  stunned: boolean;
  available: boolean;
  checkingOrigin: boolean;
  searchedOrigin: boolean;
};

const insideView = (x: number, feet: number, pos, margin: number) =>
  x >= pos.camera + margin && x < pos.camera + 256 - margin &&
  feet >= pos.cameraY + margin && feet < pos.cameraY + 240;

export class SeenMemory {
  roomFacts = new Map<string,Set<string>>();
  roomEntry = 0;
  entrances = new EntranceMemory();
  private actorRooms = new Map<string, Map<string, ActorSighting>>();
  private activeActorRoom: string | null = null;
  private leaveActorRoom() {
    if (this.activeActorRoom === null) return;
    // Keep the actual last sighting. After a reload the first encounter
    // area is a better place to search than the end of the old patrol.
    for (const actor of this.knownActors(this.activeActorRoom)) {
      actor.visible = false;
      actor.stunned = false;
      actor.available = false;
      actor.checkingOrigin = false;
      actor.searchedOrigin = false;
    }
    this.activeActorRoom = null;
  }
  beginLife() {
    this.leaveActorRoom();
    this.resetTraversal();
    this.entrances.beginLife();
  }
  knownActors(key: string) {
    return [...(this.actorRooms.get(key)?.values() ?? [])];
  }
  private observeActors(key: string, r: Buffer, pos) {
    if (!r[0x70a] || r[0xf1] || r[0x3de] || r[0x571]) return;
    if (this.activeActorRoom !== key) this.leaveActorRoom();
    let room = this.actorRooms.get(key);
    if (!room) {
      room = new Map();
      this.actorRooms.set(key, room);
    }
    for (const actor of room.values()) {
      actor.visible = false;
      actor.stunned = false;
    }
    this.activeActorRoom = key;
    for (let i = 0; i < 8; i++) {
      const state = r[0x661 + i];
      if (state < 2) continue;
      const x = r[0x91 + i] + 256 * r[0x76 + i] + 8;
      const feet = r[0xa3 + i] + 256 * r.readInt8(0x88 + i) + 16;
      if (x < pos.camera || x >= pos.camera + 256 ||
          feet <= pos.cameraY || feet - 16 >= pos.cameraY + 240) continue;
      const id = r[0x671 + i], spawn = r[0x659 + i];
      // Generated actors lack a level-object index. Keep their sightings local.
      const identity = spawn === 0xff
        ? [id, spawn, i, x >> 7, feet >> 6].join("/")
        : id + "/" + spawn;
      let actor = room.get(identity);
      if (state !== 2 && state !== 3) {
        if (actor) actor.available = false;
        continue;
      }
      if (!actor) {
        actor = { name: actorName(id), shellSource: i < 5 && [0x6c, 0x6d, 0x70].includes(id),
          firstX: x, firstFeet: feet, x, feet, visible: true, stunned: false, available: true,
          checkingOrigin: false, searchedOrigin: false };
        room.set(identity, actor);
      }
      Object.assign(actor, { slot: i, id, spawn, x, feet, visible: true, stunned: state === 3, available: true,
        checkingOrigin: false, searchedOrigin: false });
    }
    for (const actor of room.values()) {
      if (!actor.visible && insideView(actor.x, actor.feet, pos, 16))
        actor.available = false;
      if (actor.checkingOrigin && insideView(actor.firstX, actor.firstFeet, pos, 16)) {
        actor.checkingOrigin = false;
        actor.searchedOrigin = true;
      }
    }
  }
  shellSources(key: string, pos) {
    return this.knownActors(key).filter(a => a.shellSource).flatMap(actor => {
      if (actor.available) return [{ ...actor, sighting: actor, atOrigin: false }];
      // A walking enemy can leave the last spot. Check the area where it was
      // first encountered once before ruling that source out for this visit.
      if (actor.searchedOrigin || insideView(actor.firstX, actor.firstFeet, pos, 16)) return [];
      return [{ ...actor, x: actor.firstX, feet: actor.firstFeet, sighting: actor, atOrigin: true }];
    });
  }
  private previousPacket = null;
  private departure: { room: string; entrance: StageTarget } | null = null;
  resetTraversal() {
    this.previousPacket = null;
    this.departure = null;
    this.entrances.clearArrival();
  }
  private observeTraversal(packet, r: Buffer, key: string, pos) {
    if (!r[0x70a] || r[0xf1]) {
      this.resetTraversal();
      return;
    }
    if (this.previousPacket === packet) return;
    const previous = this.previousPacket;
    this.previousPacket = packet;
    if (!previous) return;
    const moving = r[0x3de] || r[0x571];
    if (this.departure) {
      if (moving) return;
      const { room, entrance } = this.departure;
      if (key !== room || Math.abs(pos.x - entrance.x) > 24 || Math.abs(pos.feet - entrance.y) > 48) {
        this.roomEntry++;
        this.entrances.record(room, entrance, { room: key, x: pos.x, feet: pos.feet }, traversalMouth(packet,r,pos));
      }
      this.departure = null;
      return;
    }
    if (!moving) return;
    const before = ram(previous);
    if (before[0x3de] || before[0x571]) return;
    const nearest = traversalMouth(previous,before,position(previous));
    this.entrances.clearArrival();
    if (nearest) this.departure = { room: roomKey(previous), entrance: nearest };
  }
  rooms = new Map();
  landmarks = new Map();
  deadEnds = new Map();
  observe(packet) {
    const key = roomKey(packet);
    const pos = position(packet);
    const r = ram(packet);
    this.observeTraversal(packet, r, key, pos);
    this.observeActors(key, r, pos);
    const left = Math.max(0, pos.camera);
    const right = pos.camera + 256;
    const prev = this.rooms.get(key);
    if (!prev) {
      this.rooms.set(key, { minX: left, maxX: right });
    } else {
      prev.minX = Math.min(prev.minX, left);
      prev.maxX = Math.max(prev.maxX, right);
    }
    return this.rooms.get(key);
  }
  recordDeadEnd(key, x, y) {
    let de = this.deadEnds.get(key);
    if (!de) {
      de = new Map();
      this.deadEnds.set(key, de);
    }
    const bx = Math.round(x / 32) * 32;
    const by = Math.round(y / 32) * 32;
    de.set(bx + "," + by, { x: bx, y: by });
  }
  knownDeadEnds(key) {
    const de = this.deadEnds.get(key);
    return de ? [...de.values()].sort((a, b) => a.x - b.x || a.y - b.y) : [];
  }
  recordWall(key, x, y) {
    let lm = this.landmarks.get(key);
    if (!lm) {
      lm = new Map();
      this.landmarks.set(key, lm);
    }
    const bx = Math.round(x / 16) * 16;
    const by = Math.round(y / 32) * 32;
    lm.set("brick wall@" + bx + "," + by, {
      name: "breakable brick wall",
      x: bx,
      y: by,
    });
  }
  pruneWallsInView(key, camera, currentWalls) {
    const lm = this.landmarks.get(key);
    if (!lm) return;
    for (const [k, item] of lm) {
      if (item.name !== "breakable brick wall") continue;
      if (item.x < camera + 16 || item.x > camera + 240) continue;
      const stillThere = currentWalls.some(
        (w) => Math.abs(w.x - item.x) <= 16 && Math.abs(w.y - item.y) <= 32,
      );
      if (!stillThere) lm.delete(k);
    }
  }
  recordQBlock(key, x, y) {
    let lm = this.landmarks.get(key);
    if (!lm) {
      lm = new Map();
      this.landmarks.set(key, lm);
    }
    const bx = Math.round(x / 16) * 16;
    const by = Math.round(y / 16) * 16;
    lm.set("qblock@" + bx + "," + by, {
      name: "unhit ? block",
      x: bx,
      y: by,
    });
  }
  pruneQBlocksInView(key, camera, currentQBlocks) {
    const lm = this.landmarks.get(key);
    if (!lm) return;
    for (const [k, item] of lm) {
      if (item.name !== "unhit ? block") continue;
      if (item.x < camera + 16 || item.x > camera + 240) continue;
      const stillThere = currentQBlocks.some(
        (q) => Math.abs(q.x - item.x) <= 16 && Math.abs(q.y - item.y) <= 16,
      );
      if (!stillThere) lm.delete(k);
    }
  }
  offscreenLandmarks(key, camera) {
    const statics = [...(this.landmarks.get(key)?.values() ?? [])]
      .filter((item) => item.x < camera - 16 || item.x > camera + 272)
      .sort((a, b) => a.x - b.x || (a.y ?? 0) - (b.y ?? 0));
    const enemies = this.knownActors(key)
      .filter(a => !a.visible && (a.available || a.x < camera || a.x >= camera + 256))
      .sort((a,b) => Number(b.shellSource) - Number(a.shellSource) ||
        Math.abs(a.x - camera - 128) - Math.abs(b.x - camera - 128))
      .map(a => ({ name: a.name, x: a.x, y: a.feet }));
    return [...statics.slice(0, 5), ...enemies.slice(0, 3)].sort(
      (a, b) => a.x - b.x || (a.y ?? 0) - (b.y ?? 0),
    );
  }
  bounds(key) {
    return this.rooms.get(key) ?? null;
  }
  hasVisited(key) {
    return this.rooms.has(key);
  }
  knowsX(key, x) {
    const b = this.rooms.get(key);
    return b ? x >= b.minX && x <= b.maxX : false;
  }
  unseenDirection(key, path, end, pose) {
    const b = this.rooms.get(key);
    if (!b) return null;
    for (const [x] of path) {
      if (x > b.maxX) return "to the right";
      if (x < b.minX) return "to the left";
    }
    if (end.x > b.maxX) return "to the right";
    if (end.x < b.minX) return "to the left";
    if (end.feet < pose.cameraY - 16) return "above the screen";
    return null;
  }
  clipPath(key, path) {
    const b = this.rooms.get(key);
    if (!b || !path?.length) return path;
    const out = [path[0]];
    for (let i = 1; i < path.length; i++) {
      const [x, feet] = path[i];
      if (x > b.maxX || x < b.minX) {
        const [px, py] = path[i - 1];
        const edge = x > b.maxX ? b.maxX : b.minX;
        const frac = x === px ? 1 : (edge - px) / (x - px);
        out.push([edge, Math.round(py + (feet - py) * frac)]);
        break;
      }
      out.push(path[i]);
    }
    return out;
  }
}

// Sample actors whose choices depend materially on the PRNG or enemy timing phase.
// Dry Bones walks and reassembles on a fixed schedule. A single forecast accepts
// the small timing uncertainty when it bumps another enemy.
const RNG_ACTORS = new Set([
  0x0e, // Koopalings (Larry, Morton, Wendy, Iggy, Roy, Lemmy, Ludwig)
  0x32, 0x33, 0x40, // Inverted Stretch, stationary Nipper, Buster Beetle
  0x4b, 0x4c, // Boom Boom (ground & flying)
  0x50, // Fire Snake
  0x57, // Lakitu
  0x81, 0x82, 0x83, 0x84, // Hammer / Boomerang / Sledge / Fire Bros
  0x89, // Angry Sun
  0x9e, 0x9f, // Podoboo, Fire Chomp
]);
// Rocky Wrench (0xad) is deliberately absent. Its only random read is the
// wrench's starting Y velocity, and the native host forecasts a lone
// trajectory beside one from the live RNG, so the single forecast is exact.

// Seeded trajectories per move beside any other RNG actor. Never the live seed.
export const RNG_ACTOR_SAMPLES = 4;

const DECK_ACTORS = new Set([
  0x26, 0x27, 0x28, 0x36, 0x37, 0x38, 0x3a, 0x3c, 0x3e, 0x44, 0x54,
]);

export function standingDeckLabel(packet) {
  const r = ram(packet);
  if (r[0xd8] !== 0) return null;
  const pose = position(packet);
  for (let i = 0; i < 5; i++) {
    if (r[0x661 + i] !== 2) continue;
    const id = r[0x671 + i];
    if (!DECK_ACTORS.has(id)) continue;
    const ax = r[0x91 + i] + 256 * r[0x76 + i];
    const ay = r[0xa3 + i] + 256 * r.readInt8(0x88 + i);
    if (
      pose.x >= ax - 4 &&
      pose.x < ax + 52 &&
      Math.abs(pose.feet - (ay + 1)) <= 2
    ) {
      if (id === 0x54 || id === 0x3a) return "falling donut block";
      return id === 0x36 ? "sinking deck" : "moving platform";
    }
  }
  const cart = Buffer.from(packet.cart, "base64");
  if (tileAt(cart, Math.floor(pose.x / 16), Math.floor(pose.feet / 16)) === 0x5b) {
    return "falling donut block";
  }
  return null;
}

const POWERUP_ACTORS = new Set([0x0b, 0x0c, 0x0d, 0x19, 0x1e]);
const SUIT_NAMES = [
  "Small",
  "Super",
  "Fire",
  "Raccoon",
  "Frog",
  "Tanooki",
  "Hammer",
];

// PRG001 removes the item and creates a score popup in the same frame.
// An item can also disappear when it scrolls off screen.
export function collectedPowerup(before: Buffer, after: Buffer) {
  for (let slot = 0; slot < 8; slot++) {
    if (before[0x661 + slot] !== 2 || after[0x661 + slot] !== 0) continue;
    const id = before[0x671 + slot];
    if (![11, 12, 13, 0x19, 0x1e].includes(id)) continue;
    for (let i = 0; i < 5; i++) {
      const value = after[0x79e + i], counter = after[0x7a3 + i];
      // PRG007 scrolls the popup after PRG001 copies the item's sprite X.
      const popupX = (after[0xac + slot] - (counter === 0x2f ? after[0x780] : 0)) & 255;
      if (value !== (id === 11 ? 13 : 9) || counter < 0x2f ||
          (value === before[0x79e + i] && counter <= before[0x7a3 + i]) ||
          after[0x7ad + i] !== popupX) continue;
      const item = id === 12
        ? ["Starman", "Tanooki Suit", "Frog Suit", "Hammer Suit"][before[0x669 + slot]]
        : actorName(id);
      if (item) return "Collected " + item + ".";
    }
  }
}

function visibleQBlocks(packet, room, seen) {
  const cart = Buffer.from(packet.cart, "base64");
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
      const t = tileAt(cart, col, row);
      if (t !== undefined && t >= 0x60 && t <= 0x65) {
        blocks.push({ col, row, x: bx, y: row * 16 + 16 });
      }
    }
  }
  return blocks;
}

function visibleBrickBlocks(packet, room, seen) {
  const cart = Buffer.from(packet.cart, "base64");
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
      const t = tileAt(cart, col, row);
      if (t !== undefined && t >= 0x67 && t <= 0x70) {
        blocks.push({ col, row, x: bx, y: row * 16 + 16 });
      }
    }
  }
  return blocks;
}

function stunnedShellCount(r) {
  let n = 0;
  for (let i = 0; i < 5; i++) {
    if (r[0x661 + i] === 3) n++;
  }
  return n;
}

function hasHeldShell(r) {
  for (let i = 0; i < 5; i++) {
    if (r[0x661 + i] === 4) return true;
  }
  return false;
}

// Project relative sprite motion briefly; the NES resolves the actual contact.
// dx is center-to-center. Mario's sprite origin sits above a walking enemy's.
function incomingGroundThreat(r: Buffer) {
  if (r[0xd8] || r[0x575] || r[0xf1] || !r[0x70a]) return false;
  const x = r[0x90] + 256 * r[0x75];
  const y = r[0xa2] + 256 * r.readInt8(0x87);
  for (let i = 0; i < 5; i++) {
    const state = r[0x661 + i], id = r[0x671 + i];
    if (state !== 2 && state !== 5) continue;
    if (DECK_ACTORS.has(id) || POWERUP_ACTORS.has(id) || [0x41, 0x4a, 0x52].includes(id)) continue;
    const dx = r[0x91 + i] + 256 * r[0x76 + i] - x;
    const dy = r[0xa3 + i] + 256 * r.readInt8(0x88 + i) - y - 12;
    const vx = (r.readInt8(0xbe + i) - r.readInt8(0xbd)) / 16;
    let vy = (r.readInt8(0xd0 + i) - r.readInt8(0xcf)) / 16;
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
  return [0, 64, 128].map(dir => ({
    kind: "Jump immediately " + (dir === 0 ? "straight up" : dir === 64 ? "left" : "right"),
    masks: [...repeat(dir | 3, 30), ...repeat(hasHeldShell(r) ? 2 : 0, 70)],
    jump: true,
    evasive: true,
  }));
}

export function hasRngActor(packet) {
  const r = ram(packet);
  for (let i = 0; i < 5; i++) {
    if (r[0x661 + i] !== 2) continue;
    if (RNG_ACTORS.has(r[0x671 + i])) return true;
  }
  return false;
}

export function courseRngSamples(packet, requested: number) {
  if (requested <= 1) return requested;
  return hasRngActor(packet) ? Math.min(requested, RNG_ACTOR_SAMPLES) : 1;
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

export async function menu(
  host,
  packet,
  room,
  witness,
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
