import {
  existsSync,
  mkdirSync,
  readFileSync,
  renameSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { randomUUID } from "node:crypto";
import { join, resolve } from "node:path";
import { gzipSync, gunzipSync } from "node:zlib";
import { fixedRoom, position, roomKey, type SeenMemory } from "../service/course-motor.ts";
import { payloadHash } from "../service/smb3.ts";
import { hasDoorFooting, stageTile } from "../service/stage-routes.ts";
import { stepGoal } from "./course-goals.ts";
import {
  buildSectors,
  repairSectors,
  footingPlatform,
  sectorRoute,
  exitFooting,
  hiddenBlocks,
  hiddenRuns,
  withHiddenBumped,
  withSwitchRunning,
  withGrabsLifted,
  grabGroups,
  switchSwap,
  avoidCost,
  HIDDEN,
  SPRING,
  isRide,
  PERCH,
  withPerches,
  withStarRunning,
  MUNCHER_TILE,
  type Lift,
  sectorVersion,
  tileMaterials,
  type SectorData,
  type Point,
} from "../service/platform-sectors.ts";

export function shellGateKey(room: string, gate) {
  return gate?.barriers?.length
    ? room + ":" + [...gate.barriers].sort((a, b) => a - b).join(",")
    : null;
}

// Only promote a pickup when the forecast retains the shell and there is a
// route back to this gate without spending it on another wall.
export function gatePickupCheck(graph, gate, suit, room, seen) {
  const layer = graph.layers[suit === 0 ? 0 : 1];
  const launch = layer.platforms.find(s => layer.edges[s.id].includes(gate));
  if (!launch) return undefined;
  const takeoff = {x:gate.fromX, feet:launch.top};
  return (forecast, move, category) => {
    const risk = forecast?.rng;
    if (!risk || risk.survived !== risk.samples || risk.damaged || category === "danger" ||
        move.strandedLanding || (risk.grounded !== risk.samples && !move.follow?.masks?.length)) return null;
    const ram = Buffer.from(forecast.ram,"base64");
    const slot = ram.subarray(0x661,0x666).indexOf(4);
    if (slot < 0 || roomKey(forecast) !== room) return null;
    const back = sectorRoute(graph,position(forecast),takeoff,ram[0xed],false,false,{allowShellAcquisition:false});
    if (!back) return null;
    const actor = seen.knownActors(room).find(a => a.visible && a.slot === slot &&
      a.id === ram[0x671+slot] && a.spawn === ram[0x659+slot]);
    const text = actor ? `Get the shell near (${actor.x}, ${actor.feet}) for the brick passage.` :
      "Get a shell for the brick passage.";
    return {cost:back.cost + move.masks.length, goal:stepGoal(text,"shell",actor,actor?.name)};
  };
}

export function reachableShell(actors: ReturnType<SeenMemory["shellSources"]>, pose: Point, graph: SectorData,
  suit: number, flightReady: boolean, gate, previous?: ReturnType<SeenMemory["knownActors"]>[number] | null) {
  const layer = graph.layers[suit === 0 ? 0 : 1];
  const launch = layer.platforms.find(p => layer.edges[p.id].includes(gate));
  if (!launch) return null;
  const gateApproach = {x: gate.fromX, feet: launch.top};
  const options = {allowShellAcquisition: false};
  const candidates = [];
  for (const actor of actors) {
    // A nearby platform across a wall or on the next floor cannot establish
    // contact with a walking enemy. Allow one tile of vertical slack for slopes.
    const platform = footingPlatform(graph,layer,actor,17);
    if (!platform || actor.x < platform.left || actor.x >= platform.right) continue;
    const path = sectorRoute(graph, pose, actor, suit, false, flightReady, options);
    if (!path) continue;
    // The return trip must leave the shell available to open this gate.
    const back = sectorRoute(graph, actor, gateApproach, suit, false, false, options);
    if (back) candidates.push({...actor, path, cost: path.cost + back.cost + (actor.stunned ? 0 : 100)});
  }
  return candidates.sort((a, b) =>
    Number(b.visible) - Number(a.visible) ||
    Number(!b.visible && b.sighting === previous) - Number(!a.visible && a.sighting === previous) ||
    a.cost - b.cost)[0];
}

type Portal = {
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
type Layout = {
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
type Atlas = { version: number; rom: string; stage: string; layouts: Layout[] };
const folder = () =>
  resolve("run", "course-sectors", "v" + sectorVersion + "-" + payloadHash);
const file = (stage: string) => join(folder(), stage + ".json.gz");
const selector = (cart: Buffer) =>
  cart.subarray(0x1f54, 0x1f74).toString("hex") +
  "/" +
  cart.subarray(0x1b40, 0x1bd0).toString("hex");
export function readSectors(stage: string): Atlas | null {
  if (!existsSync(file(stage))) return null;
  const data = JSON.parse(gunzipSync(readFileSync(file(stage))).toString());
  if (
    data.version !== sectorVersion ||
    data.rom !== payloadHash ||
    data.stage !== stage
  )
    throw Error("Mismatched sector cache");
  return data;
}

// Enumerate fixed layout pointers using the retail decoder, on a private
// entrance snapshot. Neither NPC positions nor the player's choices enter
// the cache. A junction is resolved at its own source screen.
export async function prepareSectors(
  stage: string,
  host,
  entrance,
): Promise<Atlas> {
  const existing = readSectors(stage);
  if (existing) return existing;
  const layouts: Layout[] = [],
    pending = [],
    ids = new Map<string, number>();
  function insert(p, path) {
    const room = fixedRoom(p),
      r = Buffer.from(p.ram, "base64"),
      cart = Buffer.from(p.cart, "base64");
    const cols = room.width / 16,
      rows = room.verticalRows || 27,
      vertical = !!room.verticalRows;
    const tiles = tileMaterials(cart, cols, rows, vertical, r[0x70a], stationaryEnemies(cart, cols));
    const portals = room.portals.map(({ dormant, ...t }) => ({
      ...t,
      usable: !t.hidden && hasDoorFooting(t, cart, vertical),
    }));
    let pswitch;
    for (let col = 0; col < cols && !pswitch; col++)
      for (let row = 1; row < rows; row++)
        if (stageTile(cart, col, row, vertical) === 0x70) { pswitch = { x: col * 16 + 8, y: row * 16 }; break; }
    const qblocks = [];
    for (let col = 0; col < cols; col++)
      for (let row = 0; row < rows; row++) {
        const t = stageTile(cart, col, row, vertical);
        // 0x63 is the ? block that holds a single coin.
        if (t !== undefined && t >= 0x60 && t <= 0x65 && t !== 0x63) qblocks.push({ x: col * 16 + 8, y: row * 16 });
      }
    for (let i = 0x1b41; i + 2 < 0x1bd0 && cart[i] !== 255; i += 3)
      if (cart[i] === 0x98 || cart[i] === 0x9a) qblocks.push({ x: cart[i + 1] * 16 + 16, y: (cart[i + 2] & 31) * 16, giant: true });
    const carriers: Point[] = [];
    for (let i = 0x1b41; i + 2 < 0x1bd0 && cart[i] !== 255; i += 3)
      if ([0x6c, 0x6d, 0x70].includes(cart[i])) carriers.push({ x: cart[i + 1] * 16 + 8, feet: (cart[i + 2] & 31) * 16 + 16 });
    const boss = room.landmarks.find((t) => ["Boom Boom", "Koopaling", "Bowser"].includes(t.name));
    const key = JSON.stringify([
      room.key,
      tiles,
      portals,
      room.landmarks,
      cart.subarray(0x1f54, 0x1f74).toString("hex"),
    ]);
    if (ids.has(key)) return ids.get(key);
    const id = layouts.length;
    ids.set(key, id);
    // Horizontal layouts encode straight transit pipes with the same mouth
    // tile at each end and a contiguous vertical pipe body between them.
    if (!vertical)
      for (const t of portals.filter((t) => t.name === "transit pipe")) {
        const col = (t.x >> 4) - 1;
        for (const direction of [-1, 1]) {
          let row = (t.y >> 4) + direction;
          while (
            row >= 0 &&
            row < rows &&
            stageTile(cart, col, row) === 0xba &&
            stageTile(cart, col + 1, row) === 0xbb
          )
            row += direction;
          const other = portals.find(
            (u) => u.name === t.name && u.x === t.x && u.y === row * 16,
          );
          if (other) {
            t.dest = id;
            t.arrival = {
              x: other.x,
              feet: other.y + (direction > 0 ? 32 : 0),
            };
            break;
          }
        }
      }
    if (vertical) pairVerticalPipes(cart, cols, rows, portals, id, tiles);
    const card = room.landmarks.find((t) => t.name === "goal card");
    layouts.push({
      key: room.key,
      selector: selector(cart),
      vertical,
      graph: withMunchers(buildSectors(cols, rows, vertical ? tiles : withPerches(tiles, cols, rows, portals), vertical, directionalLifts(cart, cols, rows, vertical)),
        muncherCells(cart, cols, rows, vertical, r[0x70a])),
      portals,
      ...(card ? { card: { x: card.x, feet: card.y } } : {}),
      ...(boss ? { boss: { x: boss.x, feet: boss.y + 8 } } : {}),
      ...(pswitch ? { pswitch } : {}),
      ...(qblocks.length ? { qblocks } : {}),
      ...(carriers.length ? { carriers } : {}),
    });
    pending.push({ id, path, doorLinks: r[0x375] !== 0 });
    return id;
  }
  insert(entrance, []);
  for (let n = 0; n < pending.length; n++) {
    const { id, path, doorLinks } = pending[n];
    for (const portal of layouts[id].portals) {
      if (!portal.junction) continue;
      const nextPath = [
        ...path,
        { x: portal.x, y: portal.y, junction: portal.junction },
      ];
      let { rooms } = await host.next({
        op: "linked_layout",
        path: nextPath,
      });
      // The forced junction refuses some doors that open in play. Walk
      // through those the way the player does.
      let walked = false;
      if (!rooms.length && portal.name === "door") {
        nextPath[nextPath.length - 1] = { ...nextPath.at(-1)!, door: true };
        ({ rooms } = await host.next({ op: "linked_layout", path: nextPath }));
        walked = rooms.length > 0;
      }
      if (!rooms.length) continue;
      portal.dest = insert(rooms[0], nextPath);
      // A level with no junction table swaps to its other layout and leaves
      // Mario where he stood, at the foot of the door. The loader alone
      // reports a placeholder position for those.
      const { x, feet } = portal.name === "door" && !doorLinks && !walked
        ? { x: portal.x, feet: portal.y + 16 }
        : position(rooms[0]);
      portal.arrival = { x, feet };
    }
  }
  const data = { version: sectorVersion, rom: payloadHash, stage, layouts };
  mkdirSync(folder(), { recursive: true });
  const temp = file(stage) + "." + randomUUID() + ".tmp";
  try {
    writeFileSync(temp, gzipSync(JSON.stringify(data)));
    renameSync(temp, file(stage));
  } finally {
    rmSync(temp, { force: true });
  }
  return data;
}

// Muncher cells of a room, from its tiles.
function muncherCells(cart: Buffer, cols: number, rows: number, vertical: boolean, tileset: number) {
  const cells: number[] = [];
  if (tileset !== 4) return cells;
  for (let row = 0; row < rows; row++)
    for (let col = 0; col < cols; col++) if (stageTile(cart, col, row, vertical) === MUNCHER_TILE) cells.push(row * cols + col);
  return cells;
}
const withMunchers = (graph: SectorData, cells: number[]) => (cells.length ? { ...graph, munchers: cells } : graph);

// The directional lift Mario is standing on, from the live object list.
export function liftUnder(ram: Buffer, pose: { x: number; feet: number }): "any" | "fixed" | null {
  for (let i = 0; i < 5; i++) {
    if (!ram[0x661 + i] || (ram[0x671 + i] !== 0xa8 && ram[0x671 + i] !== 0xa9)) continue;
    if (Math.abs(ram[0x91 + i] + 16 - (pose.x & 255)) <= 26 && Math.abs(ram[0xa3 + i] + 256 * ram.readInt8(0x88 + i) + 1 - pose.feet) <= 6)
      return ram[0x671 + i] === 0xa9 ? "any" : "fixed";
  }
  return null;
}

// The directional lifts of a vertical room, from its tiles: a pair of arrow
// tiles each. Which way each kind goes was measured in 7-6 (the right-moving
// kind is taken as the mirror of the left-moving one).
function directionalLifts(cart: Buffer, cols: number, rows: number, vertical: boolean): Lift[] {
  if (!vertical) return [];
  const kinds = new Map<number, Lift["kind"]>([[0x54, "up"], [0x56, "right"], [0x58, "left"], [0x5a, "any"]]);
  const lifts: Lift[] = [];
  for (let row = 0; row < rows; row++)
    for (let col = 0; col + 1 < cols; col++) {
      const kind = kinds.get(stageTile(cart, col, row, true));
      if (kind && stageTile(cart, col + 1, row, true) === stageTile(cart, col, row, true) + (kind === "any" ? 2 : 1))
        lifts.push({ col, row, kind });
    }
  return lifts;
}

// Cells of the level's stationary enemies (the Nipper that stays in place), from its object list.
function stationaryEnemies(cart: Buffer, cols: number) {
  const cells: number[] = [];
  for (let i = 0x1b41; i + 2 < 0x1bd0 && cart[i] !== 255; i += 3)
    if (cart[i] === 0x33) cells.push((cart[i + 2] & 31) * cols + cart[i + 1]);
  return cells;
}

// Where each transit pipe of a vertical room comes out, read from the level's
// own tiles. The game carries Mario along the pipe's body, so following the
// body from one mouth, round any elbows, to the next mouth gives the pair.
// Sideways steps are only taken along horizontal body or corner tiles, since
// two upright pipes can stand side by side; a crossing is passed straight
// through, since an upright pipe can run behind a level one.
function pairVerticalPipes(cart: Buffer, cols: number, rows: number, portals: Portal[], id: number, materials: number[]) {
  const tile = (c: number, r: number) => (c < 0 || c >= cols || r < 0 || r >= rows ? -1 : cart[r * cols + c]);
  const upright = new Set([0xba, 0xbb]), level = new Set([0x99, 0x9d]);
  const corner = new Set([0x50, 0x4d, 0x4c, 0x51, 0x4e, 0x4f, 0x52, 0x53]), crossing = new Set([0xa3, 0xa4, 0xa5, 0xa6, 0xa8, 0xa9, 0xaa, 0xab,
    // A sideways pipe can also lie across an upright one.
    0xb6, 0xb7, 0xb8, 0xb9]);
  const mouth = new Set([0x91, 0x92]);
  const cap = new Set([0x9a, 0x9e]);
  for (const pipe of portals) {
    if (!/^(transit|side) pipe$/.test(pipe.name) || pipe.dest !== undefined) continue;
    const side = pipe.name === "side pipe";
    // A transit mouth is two tiles wide, named by its right tile's left edge.
    // A sideways mouth is the end cap of a level pipe, named by its lower tile.
    const col = side ? pipe.x >> 4 : (pipe.x >> 4) - 1, row = side ? (pipe.y >> 4) - 1 : pipe.y >> 4;
    const runs = (t: number) => upright.has(t) || corner.has(t) || crossing.has(t);
    const along = (t: number) => level.has(t) || corner.has(t);
    let first: number[];
    if (side) {
      if (!cap.has(tile(col, row))) continue;
      const right = along(tile(col + 1, row)), left = along(tile(col - 1, row));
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
      const below = runs(tile(col, row + 1)), above = runs(tile(col, row - 1));
      if (below === above) continue;
      first = [col, row + (below ? 1 : -1)];
      // A mouth resting on a level pipe is where that pipe turns upward, not
      // an opening: Mario gets in through the level pipe's own end.
      if (level.has(tile(col, row + (below ? -1 : 1)))) {
        pipe.usable = false;
        continue;
      }
    }
    const own = (c: number, r: number) => side ? c === col && (r === row || r === row - 1) : r === row && (c === col || c === col + 1);
    // A level pipe is two tiles high; follow both rows from a sideways mouth.
    const seen = new Set<number>(), queue = side ? [first, [first[0], first[1] - 1]] : [first];
    let end: { c: number; r: number; dc: number; dr: number } | null = null;
    let capEnd: typeof end = null;
    while (queue.length && !end) {
      const [c, r] = queue.pop()!;
      if (seen.has(r * cols + c)) continue;
      seen.add(r * cols + c);
      const here = tile(c, r);
      for (const [dc, dr] of [[0, 1], [0, -1], [1, 0], [-1, 0]]) {
        const next = tile(c + dc, r + dr);
        if (own(c + dc, r + dr)) continue;
        if (dr) {
          if (mouth.has(next)) {
            // A mouth resting on a level pipe is not joined to it: the game
            // only turns Mario at an elbow, and carries him on to the far cap.
            if (level.has(here)) continue;
            end = { c: c + dc, r: r + dr, dc, dr };
            break;
          }
          if (upright.has(next) || corner.has(next) || crossing.has(next)) queue.push([c + dc, r + dr]);
        } else if (!crossing.has(here) && along(here)) {
          // The far cap of the same level pipe is an end only if nothing
          // better turns up: a pipe that also rises ends at its upright mouth.
          if (cap.has(next)) { capEnd ??= { c: c + dc, r: r + dr, dc, dr }; continue; }
          if (along(next)) queue.push([c + dc, r + dr]);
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
      pipe.arrival = end.dr < 0 ? { x: (left + 1) * 16, feet: end.r * 16 } : { x: (left + 1) * 16, feet: (end.r + 1) * 16 + 16 };
    } else {
      // Out of a sideways mouth, beside it at the level of its lower tile.
      const lower = tile(end.c, end.r) === 0x9e ? end.r : end.r + 1;
      pipe.arrival = { x: (end.c + end.dc) * 16 + 8, feet: (lower + 1) * 16 };
    }
  }
}

// A door can open in mid-air. Mario's first footing is whatever is below it.
function settle(graph: SectorData, point: Point): Point {
  const col = Math.floor(point.x / 16);
  for (let row = Math.floor(point.feet / 16); row < graph.rows; row++)
    if (graph.tiles[row * graph.cols + col] >= 1) return { x: point.x, feet: row * 16 };
  return point;
}

export class CourseSectorRoutes {
  atlas: Atlas;
  // Which kind of directional lift Mario is standing on right now, set by
  // the director before it asks for a route: a steerable one, a fixed one or none.
  riding: "any" | "fixed" | null = null;
  private active = new Map<number, SectorData>();
  private portals = new Map<number, Portal[]>();
  constructor(atlas: Atlas) {
    this.atlas = atlas;
  }
  reset() {
    this.active.clear();
    this.portals.clear();
    this.carrierGone.clear();
    this.carrierScroll.clear();
    // A new life finds the level's enemies, switches and blocks back in place.
    this.cleared.clear();
    this.switches.clear();
    this.spentBlocks.clear();
  }
  scrollPoint(state, pose, ram, seen, previous) {
    if (!state) return null;
    const suit = ram[0xed], graph = state.graph, layer = graph.layers[suit === 0 ? 0 : 1];
    // Under water there are no decks to hop between: the way on is whatever
    // open water leads toward the exit. Follow the shortest swim through the
    // tile map and aim a few tiles along it, staying on screen.
    if (ram[0x575]) {
      const exit = state.layout.card ?? state.layout.portals.find(p => p.usable);
      const open = (c: number, r: number) => c >= 0 && c < graph.cols && r >= 1 && r < graph.rows - 1 &&
        graph.tiles[r * graph.cols + c] <= 0 && graph.tiles[(r - 1) * graph.cols + c] <= 0;
      const start = [Math.floor(pose.x / 16), Math.floor((pose.feet - 1) / 16)];
      const ahead = Math.min(Math.floor((pose.camera + 232) / 16), exit ? Math.floor(exit.x / 16) : graph.cols - 1, start[0] + 10);
      // Mario sinks between strokes and each stroke lifts him most of a tile, so a
      // passage two tiles high between stinging blocks cannot be held for long.
      // Look first for a way with a spare tile above and below, then for any way.
      const roomy = (c: number, r: number) => open(c, r) && open(c, r - 1) && open(c, r + 1);
      let from = new Map<number, number>(), end = -1;
      for (const free of [roomy, open]) {
        from = new Map<number, number>([[start[1] * graph.cols + start[0], -1]]);
        const queue = [start];
        for (let i = 0; i < queue.length && end < 0; i++) {
          const [c, r] = queue[i];
          if (c >= ahead) { end = r * graph.cols + c; break; }
          for (const [nc, nr] of [[c + 1, r], [c, r - 1], [c, r + 1], [c - 1, r]]) {
            const key = nr * graph.cols + nc;
            // Not back off the left of the screen, and not past its top or bottom:
            // Mario cannot swim out of view, so a block at the edge of the screen
            // has to be passed on the side that is in view.
            if (!free(nc, nr) || from.has(key) || nc * 16 < pose.camera + 16) continue;
            if (nr !== r && ((nr - 1) * 16 < pose.cameraY + 8 || (nr + 1) * 16 > pose.cameraY + 232)) continue;
            from.set(key, r * graph.cols + c);
            queue.push([nc, nr]);
          }
        }
        if (end >= 0) break;
      }
      if (end >= 0) {
        const path = [];
        for (let at = end; at >= 0; at = from.get(at)!) path.push(at);
        path.reverse();
        const cell = path[Math.min(path.length - 1, 4)], c = cell % graph.cols, r = Math.floor(cell / graph.cols);
        return {x: c * 16 + 8, y: (r + 1) * 16, left: c * 16, right: c * 16 + 16, label: "open water"};
      }
    }
    // Keep the landing target during a jump. Nearest static footing can
    // change under Mario before he has actually reached the new platform.
    if (ram[0xd8] && previous?.x >= pose.camera && previous.left <= pose.x + 256)
      return previous;
    // Riding a lift, Mario stands on no tile. The map's nearest platform is
    // then where he is headed, not where he is: aim for it before anything
    // beyond it, or a drop back to the floor reads as progress.
    const under = graph.tiles[Math.floor(pose.feet / 16) * graph.cols + Math.floor(pose.x / 16)];
    if (!ram[0xd8] && !(under > 0)) {
      const next = footingPlatform(graph, layer, pose);
      if (next && Math.abs(next.top - pose.feet) > 4 && next.right > pose.x - 8 && next.left >= pose.camera)
        return {x: Math.max(next.left + 8, Math.min(next.right - 8, pose.x)), y: next.top,
          left: next.left, right: next.right, label: "platform"};
    }
    const held = ram.subarray(0x661,0x666).includes(4);
    const route = this.route(state,pose,suit,held,seen.entrances,!!(ram[0x56e] || ram[0x3dd] === 127));
    const edge = route?.path.first;
    if (route) {
      const span = layer.platforms.find(s => s.id === (edge?.to ?? route.path.goal));
      const x = edge?.x ?? route.x;
      if (span && x >= pose.camera)
        return {x, y:edge?.y ?? route.y, left:span.left, right:span.right,
          launchX:edge?.fromX, label:edge ? "platform" : route.name};
    }
    // Moving decks can bridge gaps that disconnect the static graph.
    // Aim for the next fixed landing in the direction of the room exit.
    // Its reachability and the intermediate deck motions are tested live.
    const exit = state.layout.card ?? state.layout.portals.find(p => p.usable);
    if (!exit || exit.x <= pose.x) return null;
    const footing = footingPlatform(graph,layer,pose);
    // Under a ledge with a wall ahead there is no way on at this height: the
    // ledge overhead, where it runs on past the wall, is. Its near lip is
    // behind Mario, so the takeoff is back there.
    const solid = (x: number, y: number) => graph.tiles[Math.floor(y / 16) * graph.cols + Math.floor(x / 16)] > 0;
    const wall = [16, 32, 48].map(dx => pose.x + dx).find(x => solid(x, pose.feet - 1));
    if (wall !== undefined) {
      // The takeoff is ground at Mario's height under or just short of the lip,
      // which may lie across a one-tile gap behind him.
      const ground = layer.platforms.filter(g => Math.abs(g.top - pose.feet) <= 8);
      const takeoff = (s: {left: number}) => {
        for (const g of ground) {
          const x = g.left <= s.left - 16 && g.right > s.left - 16 ? s.left - 14
            : g.right <= s.left && s.left - g.right <= 40 ? g.right - 12 : null;
          if (x !== null && x >= pose.camera + 8 && pose.x - x <= 96) return x;
        }
        return null;
      };
      const over = layer.platforms.filter(s => s !== footing && s.top <= pose.feet - 32 && s.top >= pose.feet - 80 &&
        s.left <= pose.x && s.right > wall && takeoff(s) !== null)
        .sort((a,b) => b.top - a.top)[0];
      if (over) return {x:over.left+8, y:over.top, left:over.left, right:over.right, launchX:takeoff(over), label:"platform"};
    }
    // A landing with a wall at its far end and a roof over the rest is a pocket:
    // nothing leads on from it, and the scroll closes it.
    const pocket = (s: {left: number; right: number; top: number}) => {
      let wall = -1;
      for (let x = s.left; x <= s.right + 8 && wall < 0; x += 16) if (solid(x, s.top - 1)) wall = x;
      if (wall < 0) return false;
      for (let x = s.left; x < wall; x += 16)
        if (![32, 48, 64, 80].some(up => solid(x, s.top - up))) return false;
      return true;
    };
    const next = layer.platforms.filter(s => s !== footing && s.left >= Math.max(pose.x,pose.camera) &&
      s.left <= exit.x && s.top >= pose.cameraY && s.top < pose.cameraY + 240 && !pocket(s))
      .sort((a,b) => a.left-b.left || Math.abs(a.top-pose.feet)-Math.abs(b.top-pose.feet))[0];
    if (!next) return null;
    return {x:next.left+8, y:next.top, left:next.left, right:next.right, label:"platform"};
  }
  observe(p, room?) {
    const key = roomKey(p),
      cart = Buffer.from(p.cart, "base64");
    let matching = this.atlas.layouts
      .map((layout, id) => ({ layout, id }))
      .filter((v) => v.layout.key === key);
    if (!matching.length) {
      // A room the offline extraction could not reach, such as one behind a
      // door it had no way to open. Map it from the live game the first time
      // Mario stands in it; its exits are learned as he uses them.
      const room = fixedRoom(p), vertical = !!room.verticalRows;
      const cols = room.width / 16, rows = room.verticalRows || 27;
      const tiles = tileMaterials(cart, cols, rows, vertical, Number(key.split("/")[0]));
      const card = room.landmarks.find((t) => t.name === "goal card");
      const boss = room.landmarks.find((t) => ["Boom Boom", "Koopaling", "Bowser"].includes(t.name));
      const mapped = room.portals.map(({ dormant, ...t }) => ({ ...t, usable: !t.hidden && hasDoorFooting(t, cart, vertical) }));
      if (vertical) pairVerticalPipes(cart, cols, rows, mapped, this.atlas.layouts.length, tiles);
      this.atlas.layouts.push({
        key, selector: selector(cart), vertical,
        graph: withMunchers(buildSectors(cols, rows, vertical ? tiles : withPerches(tiles, cols, rows, mapped), vertical, directionalLifts(cart, cols, rows, vertical)),
          muncherCells(cart, cols, rows, vertical, Number(key.split("/")[0]))),
        portals: mapped,
        ...(card ? { card: { x: card.x, feet: card.y } } : {}),
        ...(boss ? { boss: { x: boss.x, feet: boss.y + 8 } } : {}),
      });
      matching = [{ layout: this.atlas.layouts.at(-1)!, id: this.atlas.layouts.length - 1 }];
    }
    if (matching.length > 1) {
      const tag = selector(cart),
        exact = matching.filter((v) => v.layout.selector === tag);
      if (exact.length) matching = exact;
    }
    // Multiple decoded layouts can share SMB3's alternate-layout pointer.
    // Pick the one closest to the current collision map before applying edits.
    let best = null;
    for (const { layout, id } of matching) {
      const base = layout.graph,
        graph = this.active.get(id) ?? base;
      // An enemy that stays put counts until Mario has had its spot on screen
      // and found it gone.
      const ram = Buffer.from(p.ram, "base64"), camera = ram[0xfd] + 256 * ram[0x12];
      for (const cell of stationaryEnemies(cart, base.cols)) {
        const x = (cell % base.cols) * 16, y = Math.floor(cell / base.cols) * 16;
        // On screen both ways: the view also scrolls up and down.
        const cameraY = position(p).cameraY;
        if (x < camera + 16 || x > camera + 224 || y < cameraY + 16 || y > cameraY + 200) continue;
        const alive = [0, 1, 2, 3, 4].some((i) => ram[0x661 + i] && ram[0x671 + i] === 0x33 &&
          Math.abs(ram[0x91 + i] + 256 * ram[0x76 + i] - x) <= 24 && Math.abs(ram[0xa3 + i] + 256 * ram.readInt8(0x88 + i) - y) <= 32);
        if (!alive) this.cleared.add(id + "/" + cell);
      }
      let tiles = tileMaterials(
        cart,
        base.cols,
        base.rows,
        layout.vertical,
        Number(key.split("/")[0]),
        stationaryEnemies(cart, base.cols).filter((cell) => !this.cleared.has(id + "/" + cell)),
      );
      // The game does not rewrite the map while a P-switch runs; it reads
      // bricks as coins and coins as bricks until the timer ends.
      if (Buffer.from(p.ram, "base64")[0x567]) tiles = switchSwap(tiles);
      // With a Starman running, Munchers are floor.
      if (Buffer.from(p.ram, "base64")[0x553] > 6) for (const i of graph.munchers ?? []) tiles[i] = 2;
      // A note block is drawn as a sprite while it dips under Mario; it is still there.
      for (let i = 0; i < tiles.length; i++)
        if (graph.tiles[i] === SPRING || ((isRide(graph.tiles[i]) || graph.tiles[i] === PERCH) && tiles[i] === 0)) tiles[i] = graph.tiles[i];
      const changed = [];
      for (let i = 0; i < tiles.length; i++)
        if (graph.tiles[i] !== tiles[i]) changed.push(i);
      if (!best || changed.length < best.changed.length)
        best = { id, layout, graph, tiles, changed };
    }
    // How long the Starman has left (its timer falls by one every two
    // frames), and where the room's unhit Starman blocks are.
    this.starFrames = 2 * Buffer.from(p.ram, "base64")[0x553];
    const stars = [];
    if (best.graph.munchers)
      for (let row = 0; row < best.graph.rows; row++)
        for (let col = 0; col < best.graph.cols; col++)
          if (stageTile(cart, col, row, best.layout.vertical) === 0x62) stars.push({ x: col * 16 + 8, y: row * 16 });
    this.starBlocks.set(best.id, stars);
    // A Starman that has come out of its block and not been caught yet. It
    // rises for about 50 frames, then bounces off to the right at 1 px a frame.
    // The same object carries whatever a giant ? block gives.
    this.looseStar = null;
    {
      const r = Buffer.from(p.ram, "base64");
      for (let i = 0; i < 8; i++)
        if (r[0x661 + i] && [0x0b, 0x0c, 0x0d, 0x19, 0x1e].includes(r[0x671 + i]))
          this.looseStar = { id: best.id, x: r[0x91 + i] + 256 * r[0x76 + i] + 8, y: r[0xa3 + i] + 256 * r.readInt8(0x88 + i) };
    }
    for (const q of best.layout.qblocks ?? []) {
      if (q.giant) continue;
      const t = stageTile(cart, q.x >> 4, q.y >> 4, best.layout.vertical);
      const key = this.blockKey(best.id, q);
      // A flower block (tile 0x60) gives small Mario a mushroom and big Mario
      // a Fire Flower, never a tail.
      if (t === 0x60) this.noTail.add(key);
      // A room loaded afresh has its blocks back.
      if (t === undefined || t < 0x60 || t > 0x65) {
        // Hit as big Mario and still no tail: it does not hold one.
        if (!this.spentBlocks.has(key) && this.suitSeen >= 1) this.noTail.add(key);
        this.spentBlocks.add(key);
      } else this.spentBlocks.delete(key);
    }
    this.suitSeen = Buffer.from(p.ram, "base64")[0xed];
    // Coming back into a room finds its shell carrier there again.
    if (best.id !== this.lastLayout) {
      this.carrierGone.delete(best.id);
      this.carrierScroll.delete(best.id);
      // The room just left reloads when Mario comes back, blocks and all: a
      // block that gave small Mario a mushroom gives big Mario the next thing.
      const left = this.atlas.layouts[this.lastLayout]?.key;
      if (left !== best.layout.key)
        for (const key of [...this.spentBlocks]) if (key.startsWith(left + "@")) this.spentBlocks.delete(key);
    }
    this.lastLayout = best.id;
    // Where the P-switch stands now: still in its brick, out and waiting, or spent.
    const sw = best.layout.pswitch;
    if (sw) {
      const brick = stageTile(cart, sw.x >> 4, sw.y >> 4, best.layout.vertical),
        above = stageTile(cart, sw.x >> 4, (sw.y >> 4) - 1, best.layout.vertical);
      this.switches.set(best.id, brick === 0x70 ? "brick" : above === 0xf2 ? "out" : "spent");
    }
    const graph = repairSectors(best.graph, best.tiles, best.changed);
    this.active.set(best.id, graph);
    if (room) {
      this.portals.set(
        best.id,
        room.portals.map((t) => {
          const fixed = best.layout.portals.find(
            (u) => u.name === t.name && u.x === t.x && u.y === t.y,
          );
          return {
            ...fixed,
            ...t,
            usable: (!t.hidden || !t.dormant) && hasDoorFooting(t, cart, best.layout.vertical),
          };
        }),
      );
    }
    return {
      id: best.id,
      layout: best.layout,
      graph,
      edits: best.changed.length,
    };
  }
  private switchedGraphs = new Map<number, { from: SectorData; to: SectorData }>();
  // The layout as it is while its P-switch runs.
  private switched(id: number) {
    const from = this.active.get(id) ?? this.atlas.layouts[id].graph;
    const cached = this.switchedGraphs.get(id);
    if (cached?.from === from) return cached.to;
    const to = withSwitchRunning(from);
    this.switchedGraphs.set(id, { from, to });
    return to;
  }
  private liftedGraphs = new Map<number, { from: SectorData; to: SectorData }>();
  // The layout with its grab blocks out of the way.
  private lifted(id: number) {
    const from = this.active.get(id) ?? this.atlas.layouts[id].graph;
    const cached = this.liftedGraphs.get(id);
    if (cached?.from === from) return cached.to;
    const to = withGrabsLifted(from);
    this.liftedGraphs.set(id, { from, to });
    return to;
  }
  // Grab blocks with the floor beside each to lift it from.
  private grabTargets(live: (id: number) => SectorData) {
    const targets = [];
    for (const id of this.atlas.layouts.keys()) {
      const graph = live(id);
      graph.tiles.forEach((tile, i) => {
        if (tile !== 4) return;
        const col = i % graph.cols, row = Math.floor(i / graph.cols);
        for (const side of [-1, 1])
          for (let r = row; r <= row + 3; r++) {
            const here = graph.tiles[r * graph.cols + col + side], below = graph.tiles[(r + 1) * graph.cols + col + side];
            if (here > 0) break;
            if (below > 0) {
              targets.push({ id, name: "grab block", x: (col + side) * 16 + 8, feet: (r + 1) * 16,
                block: { x: col * 16 + 8, y: row * 16 } });
              break;
            }
          }
      });
    }
    return targets;
  }
  private starFrames = 0;
  private looseStar: { id: number; x: number; y: number } | null = null;
  private starBlocks = new Map<number, { x: number; y: number }[]>();
  private starryGraphs = new Map<number, { from: SectorData; to: SectorData }>();
  // The layout as it is while a Starman runs.
  private starry(id: number) {
    const from = this.active.get(id) ?? this.atlas.layouts[id].graph;
    const cached = this.starryGraphs.get(id);
    if (cached?.from === from) return cached.to;
    const to = withStarRunning(from);
    this.starryGraphs.set(id, { from, to });
    return to;
  }
  // Unhit Starman blocks of the current room with the spot under each.
  private starTargets(current: number, live: (id: number) => SectorData) {
    const graph = live(current), targets = [];
    for (const block of this.starBlocks.get(current) ?? [])
      for (let row = (block.y >> 4) + 1; row <= (block.y >> 4) + 5; row++)
        if (graph.tiles[row * graph.cols + (block.x >> 4)] >= 1) {
          targets.push({ id: current, name: "Starman block", x: block.x, feet: row * 16, block });
          break;
        }
    return targets;
  }
  private bumpedGraphs = new Map<number, { from: SectorData; to: SectorData }>();
  // The layout as it will be once its hidden blocks are solid.
  private bumped(id: number) {
    const from = this.active.get(id) ?? this.atlas.layouts[id].graph;
    const cached = this.bumpedGraphs.get(id);
    if (cached?.from === from) return cached.to;
    const to = withHiddenBumped(from);
    this.bumpedGraphs.set(id, { from, to });
    return to;
  }
  // Whether the map as it stands has a whole way to the end for this form,
  // with no block, switch or item still to be fetched.
  finishes(state, pose: Point, suit: number, held: boolean, memory, flightReady = false) {
    if (!state) return false;
    const live = (id: number) => this.active.get(id) ?? this.atlas.layouts[id].graph;
    return Boolean(this.search(state, pose, suit, held, memory, flightReady, [], undefined, live).complete);
  }
  // Hidden blocks are footing only after Mario bumps them from below. When
  // the map has no way to the end as it stands, but would have one with the
  // blocks solid, the next thing to do is go and bump the nearest one.
  route(state, pose: Point, suit: number, held: boolean, memory, flightReady = false,
      avoid: { room: string; action: string; x: number; y: number }[] = [], entry?: Point,
      // Whether a shell is in hand or a carrier has been seen in this room. A
      // wall that needs one is no way through otherwise.
      shellKnown = true) {
    if (!state) return null;
    // What was learned in a layout holds after leaving it; one not yet
    // visited gets the benefit of the doubt.
    this.shellByLayout.set(state.id, shellKnown);
    const live = (id: number) => this.active.get(id) ?? this.atlas.layouts[id].graph;
    const search = (graphOf: (id: number) => SectorData, wanted?: Set<string>) =>
      this.search(state, pose, suit, held, memory, flightReady, avoid, entry, graphOf, wanted);
    const real = search(live);
    // The way on needs a shell and none has been seen here yet: go to where
    // the level places a carrier before anything that cannot be undone.
    if (real.first?.path?.gate && !held && !shellKnown) {
      const carriers = (this.atlas.layouts[state.id].carriers ?? [])
        .map((c) => ({ id: state.id, name: "shell carrier", x: c.x, feet: c.feet }));
      const pick = this.carrierGone.has(state.id) ? null :
        this.search(state, pose, suit, held, memory, flightReady, avoid, entry, live, undefined, false, carriers).extra;
      if (pick && Math.hypot(pick.first.x - pose.x, pick.first.y - pose.feet) > 96) return pick.first;
      // At its spot and it is not there: it has been used up. Leaving the
      // room and coming back puts it, and everything else, back. The verdict
      // stands until then, or he would turn round as soon as he walked off.
      if (carriers.length) {
        // First walk its starting spot off the screen and come back: a Koopa that wandered off or
        // whose shell slid away is put back when its spot scrolls into view again (measured in 6-5),
        // and unlike leaving the room that keeps the grab blocks lifted. One killed outright is not.
        const stage = this.carrierScroll.get(state.id) ?? 0;
        if (stage < 2) {
          const c = carriers[0], away = { id: state.id, name: "place out of sight of the Koopa's spot", x: c.x - 240, feet: c.feet };
          const go = Math.abs(pose.x - away.x) > 40
            ? this.search(state, pose, suit, held, memory, flightReady, avoid, entry, live, undefined, false, [away]).extra : null;
          if (go) {
            this.carrierScroll.set(state.id, 1);
            return go.first;
          }
          this.carrierScroll.set(state.id, 2);
          if (pick) return pick.first;
        }
        this.carrierGone.add(state.id);
        return real.elsewhere;
      }
    } else if (held || shellKnown) this.carrierScroll.delete(state.id);
    // A field of Munchers is crossed on Starmen, one block to the next. With
    // one running and not enough of it left to reach the end, head for the
    // next block; with none running and no other way, for the nearest block
    // that can be reached. (About 2.2 px a frame at a run.)
    // A Starman on the loose is caught before anything else: Mario runs
    // faster than it bounces, so going on means leaving it behind. Aim a
    // little ahead of it, on the floor it is travelling over.
    // On a Muncher course always; elsewhere when the map has no way to the
    // end as Mario is, and what is in the item may be what he lacks.
    if (this.looseStar?.id === state.id && (!real.complete || live(state.id).munchers)) {
      const graph = live(state.id), x = this.looseStar.x + 32, col = x >> 4;
      for (let row = Math.max(1, this.looseStar.y >> 4); row < graph.rows; row++)
        if (graph.tiles[row * graph.cols + col] >= 1) {
          const pick = this.search(state, pose, suit, held, memory, flightReady, avoid, entry, live, undefined, false,
            [{ id: state.id, name: "Starman", x, feet: row * 16 }]).extra;
          if (pick) return pick.first;
          break;
        }
    }
    const stars = this.starTargets(state.id, live);
    if (stars.length) {
      const toBlock = (blocks: typeof stars) =>
        this.search(state, pose, suit, held, memory, flightReady, avoid, entry, live, undefined, false, blocks).extra;
      // The way on can be an exit not yet used rather than a known way to the end.
      const need = real.complete?.cost ?? real.first?.path?.cost ?? Infinity;
      if (this.starFrames > 12) {
        const ahead = stars.filter((t) => t.x > pose.x - 96);
        const pick = ahead.length && need > this.starFrames * 2.2 ? toBlock(ahead) : null;
        if (pick) return pick.first;
      } else if (!real.complete && !real.first) {
        const starred = search((id) => this.starry(id));
        const pick = starred.complete || starred.first ? toBlock(stars) : null;
        if (pick) return pick.first;
      }
    }
    if (real.complete) return real.first;
    const hidden = this.atlas.layouts.map((_, id) => id).filter((id) => live(id).tiles.includes(HIDDEN));
    // The same idea for doors and brick walls behind P-switches. A course can
    // need more than one, so the question is whether the way to the end
    // exists with every switch running; then go and release whichever switch
    // can be reached, and stand on it.
    const running = (id: number) => (this.atlas.layouts[id].pswitch ? this.switched(id) : live(id));
    // Judged from where Mario stands now and from on top of each switch:
    // the bricks under his feet may be among those the switch takes away,
    // while the switch block itself stays.
    const withSwitches = (as: number, targets?) => {
      const here = this.search(state, pose, as, held, memory, flightReady, avoid, entry, running, undefined, true, targets);
      if (here.complete || here.extra) return here;
      for (const [id, layout] of this.atlas.layouts.entries()) {
        if (!layout.pswitch || !layout.portals.some((t) => t.hidden)) continue;
        const there = this.search({ ...state, id }, { x: layout.pswitch.x, feet: layout.pswitch.y }, as, held, memory, false, avoid,
          undefined, running, undefined, true, targets);
        if (there.complete || there.extra) return there;
      }
      return here;
    };
    const switches = this.switchTargets(state.id, live, suit);
    if (switches.length && withSwitches(suit).complete) {
      const pick = this.search(state, pose, suit, held, memory, flightReady, avoid, entry, live, undefined, false, switches).extra;
      if (pick) return pick.first;
    }
    // And for a bigger form: if big or raccoon Mario would have a way, with
    // or without the switches, go and bump the nearest ? block not yet hit.
    // A bigger form can also be what it takes just to reach a switch, on a
    // course whose last stretch only small Mario fits through.
    const better = suit === 0 ? [1, 3] : suit === 3 || suit === 5 ? [] : [3];
    const reachesSwitch = (form: number) => switches.length && withSwitches(suit).complete &&
      this.search(state, pose, form, held, memory, flightReady, avoid, entry, live, undefined, false, switches).extra;
    // Grab blocks can stand on a runway. With them lifted a flight connection
    // may exist that does not now.
    const cleared = (as: number) =>
      this.search(state, pose, as, held, memory, flightReady, avoid, entry, (id) => this.lifted(id)).complete;
    if (better.some((form) => this.search(state, pose, form, held, memory, flightReady, avoid, entry, live).complete ||
        withSwitches(form).complete || reachesSwitch(form) || cleared(form))) {
      const pick = this.search(state, pose, suit, held, memory, flightReady, avoid, entry, live, undefined, false,
        this.powerTargets(live, suit > 0)).extra;
      if (pick) return pick.first;
      // A block that can only be reached with a P-switch running, such as
      // one in a bonus room behind a hidden door: go and work the switch.
      if (switches.length && withSwitches(suit, this.powerTargets(running, suit > 0)).extra) {
        const press = this.search(state, pose, suit, held, memory, flightReady, avoid, entry, live, undefined, false, switches).extra;
        if (press) return press.first;
      }
      // Nothing left to bump here, but this room's own block has been used
      // and would be back if Mario left and returned: go out by the nearest
      // exit. (The mushroom got away, or it takes two visits to get a tail.)
      const usedHere = (this.atlas.layouts[state.id].qblocks ?? []).some((q) =>
        !q.giant && this.spentBlocks.has(this.blockKey(state.id, q)) && !(suit > 0 && this.noTail.has(this.blockKey(state.id, q))));
      if (usedHere) {
        const exits = (this.portals.get(state.id) ?? this.atlas.layouts[state.id].portals).filter((t) => t.usable)
          .map((t) => ({ id: state.id, name: t.name, x: t.x, feet: t.y }));
        const out = this.search(state, pose, suit, held, memory, flightReady, avoid, entry, live, undefined, false, exits).extra;
        if (out) return out.first;
      }
    }
    if (cleared(suit)) {
      // Only the blocks the route depends on: leave each in place in turn and
      // see whether the way to the end survives without lifting it. Block by
      // block, because the top of a tall column can stay: Mario runs under it.
      const key = this.atlas.layouts.map((_, id) => live(id).tiles.join("")).join("|") + "/" + suit;
      if (this.neededGrabsKey !== key) {
        this.neededGrabsKey = key;
        this.neededGrabs = new Set();
        for (const id of this.atlas.layouts.keys())
          for (const group of [...grabGroups(live(id))].flatMap((g) => [...g].map((cell) => new Set([cell])))) {
            const without = withGrabsLifted(live(id), group);
            if (!this.search(state, pose, suit, held, memory, flightReady, avoid, entry,
                (other) => (other === id ? without : this.lifted(other))).complete)
              for (const cell of group) this.neededGrabs.add(id + "/" + cell);
          }
      }
      const targets = this.grabTargets(live).filter((t) => {
        const graph = live(t.id);
        return this.neededGrabs.has(t.id + "/" + ((t.block.y >> 4) * graph.cols + (t.block.x >> 4)));
      });
      const pick = this.search(state, pose, suit, held, memory, flightReady, avoid, entry, live, undefined, false, targets).extra;
      if (pick) return pick.first;
    }
    if (!hidden.length || !search((id) => this.bumped(id)).complete) return real.first;
    // Only the runs the finished route depends on: leave each one out in turn
    // and see whether the way to the end survives.
    const key = hidden.map((id) => id + ":" + live(id).tiles.join("")).join("|");
    if (this.neededKey !== key) {
      this.neededKey = key;
      this.needed = new Set();
      for (const id of hidden)
        for (const run of hiddenRuns(live(id))) {
          const without = withHiddenBumped(live(id), run);
          if (!search((other) => (other === id ? without : this.bumped(other))).complete)
            for (const cell of run) this.needed.add(id + "/" + cell);
        }
    }
    return search(live, this.needed).bump?.first ?? real.first;
  }
  private carrierGone = new Set<number>();
  // How far the walk-away-and-back for a missing Koopa has got in a room: 1 walking away, 2 done.
  private carrierScroll = new Map<number, number>();
  private lastLayout = -1;
  private cleared = new Set<string>();
  private spentBlocks = new Set<string>();
  private suitSeen = 0;
  private noTail = new Set<string>();
  // A block is known by its room and place, not by the layout it was decoded
  // in: the map can hold the same room twice, once for each way into it.
  private blockKey(id: number, q: { x: number; y: number }) {
    return this.atlas.layouts[id].key + "@" + q.x + "/" + q.y;
  }
  // Unhit ? blocks with the floor to bump each from. For big Mario, only
  // those not already known to hold something other than a tail.
  private powerTargets(live: (id: number) => SectorData, big = false) {
    const targets = [];
    for (const [id, layout] of this.atlas.layouts.entries())
      for (const q of layout.qblocks ?? []) {
        if (this.spentBlocks.has(this.blockKey(id, q))) continue;
        if (big && this.noTail.has(this.blockKey(id, q))) continue;
        const graph = live(id), col = q.x >> 4;
        for (let row = (q.y >> 4) + 2; row <= (q.y >> 4) + 5; row++)
          if (graph.tiles[row * graph.cols + col] > 0) {
            targets.push({ id, name: "? block", x: q.x, feet: row * 16, block: q });
            break;
          }
      }
    return targets;
  }
  private shellByLayout = new Map<number, boolean>();
  private switches = new Map<number, "brick" | "out" | "spent">();
  // The next thing to do about a P-switch in any layout, nearest state first:
  // bump its brick from below, or stand on the switch once it is out.
  private switchTargets(current: number, live: (id: number) => SectorData, suit = 0) {
    const targets = [];
    for (const [id, layout] of this.atlas.layouts.entries()) {
      const sw = layout.pswitch;
      if (!sw || !layout.portals.some((t) => t.hidden)) continue;
      const state = this.switches.get(id) ?? (id === current ? "spent" : "brick");
      if (state === "out") targets.push({ id, name: "P-switch", x: sw.x, feet: sw.y - 16 });
      if (state === "brick") {
        // The floor to bump it from: the first footing below with room to
        // stand. Plain bricks packed under the switch brick are no bar to big
        // Mario, who breaks them from below one jump at a time; small Mario
        // needs the cell under it open.
        const graph = live(id), col = sw.x >> 4, tileAt = (row: number) => graph.tiles[row * graph.cols + col];
        let open = false;
        for (let row = (sw.y >> 4) + 1; row <= (sw.y >> 4) + 8; row++) {
          const tile = tileAt(row);
          if (!(tile > 0)) { open = true; continue; }
          if (tile === 3 && suit > 0 && !open) continue;
          if (tile > 0) {
            if (row >= (sw.y >> 4) + 2 && !(tileAt(row - 1) > 0)) targets.push({ id, name: "switch brick", x: sw.x, feet: row * 16, block: sw });
            break;
          }
        }
      }
    }
    return targets;
  }
  private neededGrabsKey = "";
  private neededGrabs = new Set<string>();
  private neededKey = "";
  private needed = new Set<string>();
  private search(
    state,
    pose: Point,
    suit: number,
    held: boolean,
    memory,
    flightReady = false,
    // Connections and direct exit approaches that have stalled. The map
    // usually has several connections over the same obstacle, so every one
    // landing near a stalled landing costs more and a way round them wins.
    avoid: { room: string; action: string; x: number; y: number }[] = [],
    // In a transit room Mario starts beside the pipe that brought him in.
    // Leaving through it returns him to where he came from on the map, so it
    // is the last choice among exits not yet tried.
    entry: Point | undefined,
    graphOf: (id: number) => SectorData,
    // Hidden blocks worth bumping, as layout/cell.
    wanted?: Set<string>,
    // Count P-switch doors as open.
    switchRunning = false,
    // More places to price a way to; the cheapest is reported.
    extraTargets: { id: number; name: string; x: number; feet: number; block?: { x: number; y: number } }[] = [],
  ) {
    const queue = [{ id: state.id, point: pose, cost: 0, first: null }],
      seen = new Map(),
      layouts = this.atlas.layouts;
    let frontier = null, returnFrontier = null, again = null,
      complete = null;
    // An exit in this room that has never been used and that the platform
    // graph cannot reach. The graph misses stairs in narrow shafts and other
    // tight terrain, so such an exit is worth a physical search before Mario
    // goes back the way he came.
    let unreachedExit = false;
    let entryFrontier = null, bump = null, extra = null;
    const near = (t) => Math.hypot(t.x - entry!.x, t.y - entry!.feet);
    const entryMouth = entry && (this.portals.get(state.id) ?? layouts[state.id].portals)
      .filter((t) => t.usable && near(t) < 160).sort((a, b) => near(a) - near(b))[0];
    while (queue.length) {
      queue.sort((a, b) => b.cost - a.cost);
      const n = queue.pop()!;
      if (complete && n.cost >= complete.cost) break;
      const returning = !!n.first && memory.isArrivalReturn(layouts[state.id].key,n.first);
      const key = [n.id, n.point.x, n.point.feet, returning].join("/");
      if ((seen.get(key) ?? Infinity) <= n.cost) continue;
      seen.set(key, n.cost);
      const layout = layouts[n.id],
        graph = graphOf(n.id);
      const stalled = avoid.filter((a) => a.room === layout.key && a.action !== "reach");
      const test = (name, x, y) => {
        const path = sectorRoute(
          graph,
          n.point,
          exitFooting(graph, { name, x, y }),
          suit,
          held,
          n.first === null && flightReady,
          {
            // A shell is to be had where one has been seen, or where the
            // level is known to place an enemy that leaves one.
            allowShellAcquisition: Boolean(this.shellByLayout.get(n.id) || layout.carriers?.length),
            ...(n.first === null && graph.lifts && { riding: this.riding }),
            ...(stalled.length && { avoid: (e) => stalled.some((a) => Math.abs(a.x - e.x) <= 40 && Math.abs(a.y - e.y) <= 48) }),
          },
        );
        if (!path) return null;
        if (!path.first && avoid.some((a) => a.room === layout.key && a.action === "reach" && a.x === x && a.y === y))
          path.cost += avoidCost;
        return {
          cost: n.cost + path.cost,
          first: n.first ?? { name, x, y, path },
        };
      };
      const end = layout.card ?? layout.boss;
      if (end) {
        const r = test(layout.card ? "goal card" : "boss", end.x, end.feet);
        if (r && (!complete || r.cost < complete.cost)) complete = r;
      }
      for (const target of extraTargets) {
        if (target.id !== n.id) continue;
        const r = test(target.name, target.x, target.feet);
        if (r && (!extra || r.cost < extra.cost))
          extra = n.first || !target.block ? r : { cost: r.cost, first: { ...r.first, block: target.block } };
      }
      for (const block of wanted ? hiddenBlocks(graph) : []) {
        if (!wanted.has(n.id + "/" + (Math.floor(block.y / 16) * graph.cols + Math.floor(block.x / 16)))) continue;
        const r = test("hidden block", block.stand.x, block.stand.feet);
        if (r && (!bump || r.cost < bump.cost))
          bump = n.first ? r : { cost: r.cost, first: { ...r.first, block: { x: block.x, y: block.y } } };
      }
      for (const t of this.portals.get(n.id) ?? layout.portals) {
        if (!t.usable && !(switchRunning && t.hidden)) continue;
        const r = test(t.name, t.x, t.y);
        if (!r) {
          if (n.id === state.id && !n.first && !memory.visits(layout.key,t) && !memory.isArrivalReturn(layout.key,t))
            unreachedExit = true;
          continue;
        }
        const arrivalMouth = memory.isArrivalReturn(layout.key,t);
        if (returning || arrivalMouth) {
          // Going straight back through the mouth Mario arrived from is worth
          // one try. After that it is a shuttle, and the explorer should look
          // for somewhere new instead.
          if ((!memory.visits(layout.key,t) || (!n.first && arrivalMouth && memory.visits(layout.key,t) < 2)) &&
              (!returnFrontier || r.cost < returnFrontier.cost)) returnFrontier = r;
        } else if (!memory.visits(layout.key,t)) {
          if (entryMouth === t) entryFrontier = r;
          else if (!frontier || r.cost < frontier.cost) frontier = r;
        }
        // An exit already used whose far side the map does not have, such as
        // the pipe to an airship's cabin. A later life has to use it again.
        else if (t.dest === undefined && (!again || r.cost < again.cost)) again = r;
        // Where play has seen this exit lead, when that is a room the map
        // knows. A boss room can read differently live than in the map (the
        // fight changes it); then the map's own pairing still stands, or a
        // second life would find no way to the exit it used on the first.
        const observed = memory.destinations(layout.key, t).flatMap((dest) => {
          const id =
            t.dest !== undefined && layouts[t.dest].key === dest.room
              ? t.dest
              : layouts.findIndex((l) => l.key === dest.room);
          return id >= 0 ? [{ id, dest }] : [];
        });
        if (observed.length) {
          for (const { id, dest } of observed)
            queue.push({
              id,
              point: dest,
              cost: r.cost + 32,
              first: r.first,
            });
        } else if (t.dest !== undefined && t.arrival)
          queue.push({
            id: t.dest,
            point: settle(graphOf(t.dest), t.arrival),
            cost: r.cost + 32,
            first: r.first,
          });
      }
    }
    const pick = complete ?? frontier ?? entryFrontier ?? (unreachedExit ? null : returnFrontier ?? again);
    // Two rooms joined by one door can each plan a way onward through that
    // door. After several trips the map is evidently wrong about what lies
    // beyond it, so hand the room to the explorer.
    const handOver = pick && !complete && memory.visits(layouts[state.id].key, pick.first) >= 4;
    const leave = frontier ?? entryFrontier ?? returnFrontier;
    return { complete, bump, extra, first: handOver ? null : pick?.first ?? null, elsewhere: leave?.first ?? null };
  }
}
