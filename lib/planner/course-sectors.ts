import { stepGoal } from "../course/goals.ts";
import { RAM, ram } from "../smb3/memory.ts";
import { position, roomKey } from "../smb3/state.ts";
import {
  avoidCost,
  buildSectors,
  exitFooting,
  footingPlatform,
  grabGroups,
  HIDDEN,
  hiddenBlocks,
  hiddenRuns,
  isRide,
  PERCH,
  type Point,
  repairSectors,
  type SectorData,
  SPRING,
  sectorRoute,
  switchSwap,
  tileMaterials,
  withDonutDrops,
  withGrabsLifted,
  withHiddenBumped,
  withPerches,
  withStarRunning,
  withSwitchRunning,
} from "./platform-sectors.ts";
import { fixedRoom } from "./room-state.ts";
import { prepareSectors, readSectors } from "./sector-cache.ts";
import {
  type Atlas,
  directionalLifts,
  type Layout,
  liftUnder,
  muncherCells,
  type Portal,
  pairVerticalPipes,
  selector,
  settle,
  stationaryEnemies,
  withMunchers,
} from "./sector-extract.ts";
import type { SeenMemory } from "./seen-memory.ts";
import { hasDoorFooting, stageTile } from "./stage-routes.ts";

export { type Atlas, type Layout, liftUnder, type Portal, prepareSectors, readSectors };

export function shellGateKey(room: string, gate) {
  return gate?.barriers?.length
    ? `${room}:${[...gate.barriers].sort((a, b) => a - b).join(",")}`
    : null;
}

// Only promote a pickup when the forecast retains the shell and there is a
// route back to this gate without spending it on another wall.
export function gatePickupCheck(graph, gate, suit, room, seen) {
  const layer = graph.layers[suit === 0 ? 0 : 1];
  const launch = layer.platforms.find((s) => layer.edges[s.id].includes(gate));
  if (!launch) return undefined;
  const takeoff = { x: gate.fromX, feet: launch.top };
  return (forecast, move, category) => {
    const risk = forecast?.rng;
    if (
      !risk ||
      risk.survived !== risk.samples ||
      risk.damaged ||
      category === "danger" ||
      move.strandedLanding ||
      (risk.grounded !== risk.samples && !move.follow?.masks?.length)
    )
      return null;
    const r = ram(forecast);
    const slot = r.subarray(RAM.OBJ_STATE, 0x666).indexOf(4);
    if (slot < 0 || roomKey(forecast) !== room) return null;
    const back = sectorRoute(
      graph,
      position(forecast),
      takeoff,
      r[RAM.PLAYER_SUIT],
      false,
      false,
      { allowShellAcquisition: false },
    );
    if (!back) return null;
    const actor = seen
      .knownActors(room)
      .find(
        (a) =>
          a.visible &&
          a.slot === slot &&
          a.id === r[RAM.OBJ_ID + slot] &&
          a.spawn === r[RAM.OBJ_SPAWN + slot],
      );
    const text = actor
      ? `Get the shell near (${actor.x}, ${actor.feet}) for the brick passage.`
      : "Get a shell for the brick passage.";
    return { cost: back.cost + move.masks.length, goal: stepGoal(text, "shell", actor, actor?.name) };
  };
}

export function reachableShell(
  actors: ReturnType<SeenMemory["shellSources"]>,
  pose: Point,
  graph: SectorData,
  suit: number,
  flightReady: boolean,
  gate,
  previous?: ReturnType<SeenMemory["knownActors"]>[number] | null,
) {
  const layer = graph.layers[suit === 0 ? 0 : 1];
  const launch = layer.platforms.find((p) => layer.edges[p.id].includes(gate));
  if (!launch) return null;
  const gateApproach = { x: gate.fromX, feet: launch.top };
  const options = { allowShellAcquisition: false };
  const candidates = [];
  for (const actor of actors) {
    // A nearby platform across a wall or on the next floor cannot establish
    // contact with a walking enemy. Allow one tile of vertical slack for slopes.
    const platform = footingPlatform(graph, layer, actor, 17);
    if (!platform || actor.x < platform.left || actor.x >= platform.right) continue;
    const path = sectorRoute(graph, pose, actor, suit, false, flightReady, options);
    if (!path) continue;
    // The return trip must leave the shell available to open this gate.
    const back = sectorRoute(graph, actor, gateApproach, suit, false, false, options);
    if (back)
      candidates.push({ ...actor, path, cost: path.cost + back.cost + (actor.stunned ? 0 : 100) });
  }
  return candidates.sort(
    (a, b) =>
      Number(b.visible) - Number(a.visible) ||
      Number(!b.visible && b.sighting === previous) -
        Number(!a.visible && a.sighting === previous) ||
      a.cost - b.cost,
  )[0];
}

// What a landing on a falling donut lift adds to a route's cost.
const DONUT_LANDING = 200;

// Swim lengths already worked out, by map and starting tile.
const swims = new WeakMap<SectorData, Map<number, Float32Array>>();

export class CourseSectorRoutes {
  atlas: Atlas;
  // Which kind of directional lift Mario is standing on right now, set by
  // the director before it asks for a route: a steerable one, a fixed one or none.
  riding: "any" | "fixed" | null = null;
  // Whether Mario is in water right now, set by the director the same way.
  swimming = false;
  // The platform map has no water in it: from a point under water every exit reads as out of
  // reach. Where Mario is known to be swimming (now, or on arriving there through a pipe before),
  // an exit that open tiles lead to is in reach by swimming, at the length of that way in pixels.
  // The map does not say where the water ends, so open tiles more than four above the starting
  // depth are left out: an exit up in the air over a pool is not counted.
  private swim(graph: SectorData, from: Point, exit: { x: number; y: number }) {
    const col = Math.floor(from.x / 16), row = Math.floor((from.feet - 8) / 16), start = row * graph.cols + col;
    let fields = swims.get(graph);
    if (!fields) {
      fields = new Map();
      swims.set(graph, fields);
    }
    let field = fields.get(start);
    if (!field) {
      field = new Float32Array(graph.tiles.length).fill(Infinity);
      const open = (i: number) => graph.tiles[i] <= 0;
      if (col >= 0 && col < graph.cols && row >= 0 && row < graph.rows && open(start)) {
        field[start] = 0;
        const queue = [start];
        for (let n = 0; n < queue.length; n++) {
          const i = queue[n], c = i % graph.cols, r = Math.floor(i / graph.cols);
          for (const [nc, nr] of [[c + 1, r], [c - 1, r], [c, r + 1], [c, r - 1]]) {
            if (nc < 0 || nc >= graph.cols || nr < Math.max(0, row - 4) || nr >= graph.rows) continue;
            const j = nr * graph.cols + nc;
            if (!open(j) || field[j] <= field[i] + 16) continue;
            field[j] = field[i] + 16;
            queue.push(j);
          }
        }
      }
      fields.set(start, field);
    }
    // Any open tile beside the mouth: under one that hangs from a ceiling, over one in the floor.
    const exitCol = Math.floor(exit.x / 16), exitRow = Math.floor(exit.y / 16);
    let best = Infinity;
    for (const c of [exitCol - 1, exitCol])
      for (const r of [exitRow - 1, exitRow, exitRow + 1])
        if (c >= 0 && c < graph.cols && r >= 0 && r < graph.rows) best = Math.min(best, field[r * graph.cols + c]);
    return best;
  }
  private active = new Map<number, SectorData>();
  // The cells that are falling donut lifts, by layout, as they have been seen in the live room.
  // (One that has dropped is not a tile until it comes back, so they are gathered over time.)
  private donuts = new Map<number, Set<number>>();
  private dropped = new Map<number, { lifts: number; graph: SectorData }>();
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
    const solid = (x: number, y: number) => graph.tiles[Math.floor(y / 16) * graph.cols + Math.floor(x / 16)] > 0;
    // A wall no jump clears: six tiles of it standing above a floor at `top`.
    const tallWall = (x: number, top: number) => [16, 32, 48, 64, 80, 96].every(up => solid(x, top - up));
    // A one-tile stub in front of such a wall is where the scrolling screen catches Mario,
    // and a landing cannot be walked or jumped to when a wall stands between it and him
    // unbroken from the lower of the two to six tiles above the higher. The way on is over
    // the top, by whatever is moving there (the cloud lifts of 6-2). A wider landing that
    // ends at a wall is another matter, and so is a wall with a way through lower down: in
    // 6-7 the way on from those is down, through a donut lift.
    const walled = (s: {left: number; right: number; top: number}) => {
      if (s.right - s.left <= 16 && tallWall(s.right + 8, s.top)) return true;
      const high = Math.min(s.top, pose.feet), low = Math.max(s.top, pose.feet);
      for (let x = (Math.floor(pose.x / 16) + 1) * 16 + 8; x < s.left; x += 16) {
        let unbroken = true;
        for (let y = high - 96; y < low && unbroken; y += 16) unbroken = solid(x, y);
        if (unbroken) return true;
      }
      return false;
    };
    const under = graph.tiles[Math.floor(pose.feet / 16) * graph.cols + Math.floor(pose.x / 16)];
    if (!ram[0xd8] && !(under > 0)) {
      const next = footingPlatform(graph, layer, pose);
      if (next && !walled(next) && Math.abs(next.top - pose.feet) > 4 && next.right > pose.x - 8 && next.left >= pose.camera)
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
      s.left <= exit.x && s.top >= pose.cameraY && s.top < pose.cameraY + 240 && !pocket(s) && !walled(s))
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
    let graph = repairSectors(best.graph, best.tiles, best.changed);
    if (!best.layout.vertical) {
      const lifts = this.donuts.get(best.id) ?? new Set<number>();
      for (let row = 0; row < graph.rows; row++)
        for (let col = 0; col < graph.cols; col++) if (stageTile(cart, col, row) === 0x5b) lifts.add(row * graph.cols + col);
      if (lifts.size) {
        this.donuts.set(best.id, lifts);
        // The lifts are ways down as well as floor. Worked out again only when the map or the lifts known change.
        const made = this.dropped.get(best.id);
        if (made?.graph !== graph || made.lifts !== lifts.size) {
          graph = withDonutDrops(graph, lifts);
          this.dropped.set(best.id, { lifts: lifts.size, graph });
        }
      }
    }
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
    const search = (graphOf: (id: number) => SectorData, wanted?: Set<string>, noLeaps = false) =>
      this.search(state, pose, suit, held, memory, flightReady, avoid, entry, graphOf, wanted, false, [], noLeaps);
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
    const hidden = this.atlas.layouts.map((_, id) => id).filter((id) => live(id).tiles.includes(HIDDEN));
    // The stand under the nearest hidden block the way to the end depends on, when it has one
    // with the blocks solid. Only the runs the finished route depends on: leave each one out in
    // turn and see whether the way to the end survives.
    const bumpNext = (noLeaps: boolean) => {
      if (!hidden.length || !search((id) => this.bumped(id), undefined, noLeaps).complete) return undefined;
      const key = noLeaps + "/" + hidden.map((id) => id + ":" + live(id).tiles.join("")).join("|");
      if (this.neededKey !== key) {
        this.neededKey = key;
        this.needed = new Set();
        for (const id of hidden)
          for (const run of hiddenRuns(live(id))) {
            const without = withHiddenBumped(live(id), run);
            if (!search((other) => (other === id ? without : this.bumped(other)), undefined, noLeaps).complete)
              for (const cell of run) this.needed.add(id + "/" + cell);
          }
      }
      // The way to the stand under a block may drop past the others: only the way to the end is held to the rule.
      return search(live, this.needed).bump?.first;
    };
    if (real.complete) {
      if (!hidden.length) return real.first;
      // A way to the end that jumps a wide gap over hidden blocks is not one to count on: the
      // level means them to be bumped from below and walked across (7-2's invisible note blocks).
      // Any other whole way is taken first; failing that, the blocks are bumped.
      const sure = search(live, undefined, true);
      return sure.complete ? sure.first : bumpNext(true) ?? real.first;
    }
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
    return bumpNext(false) ?? real.first;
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
    // Leave out jumps over a gap that hidden blocks would floor.
    noLeaps = false,
  ) {
    const queue: { id: number; point: Point; cost: number; first: any; water?: boolean }[] =
      [{ id: state.id, point: pose, cost: 0, first: null, water: this.swimming }],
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
      const stalled = avoid.filter((a) => a.room === layout.key && a.action !== "reach" && a.action !== "exit");
      // A jump that needs a run-up (one rising five tiles) cannot be counted on from a platform
      // made of donut lifts: they sink while Mario runs across them. In Bowser's castle the way
      // up to the upper door by smaller jumps is longer on the map and far more reliable.
      const lifts = this.donuts.get(n.id);
      const sinking = (from: string) => {
        if (!lifts) return false;
        const [row, left, right] = from.split("/").map(Number);
        for (let col = left; col <= right; col++) if (!lifts.has(row * graph.cols + col)) return false;
        return true;
      };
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
            ...((stalled.length || lifts) && { avoid: (e, from) => stalled.some((a) => Math.abs(a.x - e.x) <= 40 && Math.abs(a.y - e.y) <= 48) ||
              Boolean(e.runUp && sinking(from)) }),
            // A donut lift is nowhere to stand for long, and a miss from one is usually a fall: each
            // landing on one costs about as much as two ordinary jumps. Between two ways on, the one
            // with fewer of them wins unless it is much the longer. In Bowser's castle that is the
            // middle corridor (three such landings), not the climb to the upper door (seven).
            ...(lifts && { surcharge: (e) => (sinking(e.to) ? DONUT_LANDING : 0) }),
            ...(noLeaps && { forbid: (e) => Boolean(e.leap) }),
          },
        );
        if (!path) return null;
        if (!path.first && avoid.some((a) => a.room === layout.key && a.action === "reach" && a.x === x && a.y === y))
          path.cost += avoidCost;
        // An exit the route kept failing to get to, whatever the connection it failed at.
        if (avoid.some((a) => a.room === layout.key && a.action === "exit" && a.x === x && a.y === y)) path.cost += avoidCost;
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
        let r = test(t.name, t.x, t.y);
        // Swimming from where Mario is, the exit counts only as a step on a whole way to the end:
        // which exit to try next in water not yet explored is left to the explorer, as before.
        let swum = false;
        if (!r && n.water) {
          const length = this.swim(graph, n.point, t);
          if (Number.isFinite(length)) {
            r = { cost: n.cost + length, first: n.first ?? { name: t.name, x: t.x, y: t.y, path: { cost: length, first: null, gate: null } } };
            swum = !n.first;
          }
        }
        if (!r) {
          if (n.id === state.id && !n.first && !memory.visits(layout.key,t) && !memory.isArrivalReturn(layout.key,t))
            unreachedExit = true;
          continue;
        }
        const arrivalMouth = memory.isArrivalReturn(layout.key,t);
        if (swum) {
          // Nothing for the explorer here.
        } else if (returning || arrivalMouth) {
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
              water: memory.isWet(layouts[id].key, dest.x, dest.feet),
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
