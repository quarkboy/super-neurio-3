// The world map between stages: what Mario carries, using an item, and the
// places he can walk to and enter from where he stands.

import { CART, cart, RAM, ram } from "../smb3/memory.ts";
import { type Stage, stages, transitPairs } from "./stages.ts";

const ITEMS: Record<number, [string, string]> = {
  1: ["Super Mushroom", "makes Mario big"],
  2: ["Fire Flower", "makes Mario Fire Mario"],
  3: ["Super Leaf", "makes Mario Raccoon Mario, who can fly after a run"],
  4: ["Frog Suit", "swims well, hops on land"],
  5: ["Tanooki Suit", "flies like Raccoon Mario and can turn to stone"],
  6: ["Hammer Suit", "throws hammers"],
  7: ["Jugem's Cloud", "lets Mario walk past one stage on the map without playing it"],
  8: ["P-Wing", "lets Mario fly for the whole next stage"],
  9: ["Starman", "Mario starts the next stage invincible for a short while"],
  10: ["Anchor", "stops the airship from flying away if Mario loses there"],
  11: ["Hammer", "breaks a rock next to Mario on the map"],
  12: ["Warp Whistle", "warps to another world"],
  13: ["Music Box", "puts the wandering map enemies to sleep for a few turns"],
};
export const FORMS = ["small", "big", "Fire Mario", "Raccoon Mario", "Frog Mario", "Tanooki Mario", "Hammer Mario"];

export type Item = { slot: number; id: number; name: string; effect: string };
export type Place = {
  id: string;
  /** Unique among the places listed together. */
  name: string;
  text: string;
  stage: Stage | null;
  steps: number;
  visits: number;
  masks: number[];
  /** The walk there in map pixels; a wide map's screens lie side by side, 256 pixels each. */
  path: [number, number][] | null;
  /** For a map pipe: the places to enter where it comes out, following further pipes on from there. Empty when there are none. */
  leads?: string[];
  /** Entering it undoes progress that is long to win back, such as the way down World 5's tower. Listed last; the mock never takes it. */
  retreat?: string;
};
/** Where the airship is once it has flown off after Mario lost a life on it, and what stands between him and it. */
export type Airship = { spot: string; reachable: boolean; blockers: string[]; found: boolean };
export type MapView = { world: number; lives: number; form: string; scene: string; options: Place[]; items: Item[];
  airship: Airship | null };

// The map object that is the airship once it has left the castle.
const AIRSHIP_OBJECT = 2;
const list = (names: string[]) => names.length < 2 ? names.join("") : names.slice(0, -1).join(", ") + " and " + names.at(-1);
/** Says where things stand with an airship that has flown off. */
export function airshipLine(airship: Airship) {
  if (airship.reachable) return "The airship has flown off and is waiting elsewhere on this map. Mario can walk to it now: it is on the list of places.";
  if (!airship.found) return "The airship has flown off and is waiting elsewhere on this map. Mario cannot reach it yet; something on the map blocks the way.";
  if (!airship.blockers.length) return "The airship has flown off and is waiting elsewhere on this map.";
  return `The airship has flown off and is waiting elsewhere on this map. ${list(airship.blockers)} ` +
    `${airship.blockers.length === 1 ? "is" : "are"} in the way and must be cleared to reach it.`;
}

export const mapReady = (p) => {
  const r = ram(p);
  return !r[RAM.TILESET] && r[RAM.RENDERER_OP] === 0xc0 && r[RAM.MAP_OP] === 13 && !r[RAM.MAP_TRAVEL] && !r[0x5f2] && !r[0x3e6];
};

export function inventory(packet): Item[] {
  return [...cart(packet).subarray(CART.INVENTORY_START, CART.INVENTORY_END)].flatMap((id, slot) =>
    ITEMS[id] ? [{ slot, id, name: ITEMS[id][0], effect: ITEMS[id][1] }] : []);
}
export const marioForm = (packet) => FORMS[ram(packet)[0x746]] ?? "small";

/** Items by name with how many of each, for a list a person reads. */
export function describeItems(items: Item[]) {
  const counts = new Map<string, { count: number; effect: string }>();
  for (const item of items) {
    const entry = counts.get(item.name) ?? { count: 0, effect: item.effect };
    entry.count++;
    counts.set(item.name, entry);
  }
  return [...counts].map(([name, { count, effect }]) => `${name}${count > 1 ? " ×" + count : ""}: ${effect}`);
}

/**
 * Opens the map's item panel, moves to the item and uses it, one frame at a
 * time through `step` so a viewer sees it. The game decides whether the item
 * can be used here; the answer is read from what is left in the inventory.
 */
export async function useItem(step: (mask: number) => Promise<any>, packet, item: Item) {
  if (!mapReady(packet)) return { ok: false, message: "Items can only be used on the world map.", packet };
  if (item.id === 12) return { ok: false, message: "The Warp Whistle is not supported yet.", packet };
  const before = inventory(packet).map((i) => i.id);
  const index = inventory(packet).findIndex((i) => i.slot === item.slot);
  if (index < 0 || before[index] !== item.id) return { ok: false, message: "Mario does not have that item.", packet };
  const press = async (mask: number, rest = 10) => {
    for (let i = 0; i < 2; i++) packet = await step(mask);
    for (let i = 0; i < rest; i++) packet = await step(0);
  };
  await press(2, 0);
  for (let n = 0; n < 90 && ram(packet)[0x3e6] !== 4; n++) packet = await step(0);
  if (ram(packet)[0x3e6] !== 4) return { ok: false, message: "The item panel did not open.", packet };
  // Seven items to a row.
  for (let n = 0; n < Math.floor(index / 7); n++) await press(32);
  for (let n = 0; n < index % 7; n++) await press(128);
  await press(1, 0);
  for (let n = 0; n < 240 && !mapReady(packet); n++) {
    packet = await step(0);
    // Still open after a while: the game refused the item.
    if (n === 90 && ram(packet)[0x5f2]) await press(2, 0);
  }
  for (let n = 0; n < 40; n++) packet = await step(0);
  const after = inventory(packet).map((i) => i.id);
  const expected = before.filter((_, i) => i !== index);
  if (after.join() === before.join()) return { ok: false, message: `The ${item.name} cannot be used here.`, packet };
  if (after.join() !== expected.join())
    return { ok: true, message: `An item was used, but the inventory is not what was expected after using the ${item.name}.`, packet };
  return { ok: true, message: `Used the ${item.name}: it ${item.effect}.`, packet };
}

export function stageName(stage: Stage | null) {
  if (!stage) return "Unmarked map spot";
  const [, ...rest] = stage.id.split("-");
  const kind = rest.join("-");
  if (/^\d+$/.test(kind)) return `World ${stage.world}-${kind}`;
  if (kind.startsWith("fort")) return "Fortress";
  if (kind === "airship") return "Castle and airship";
  if (kind === "white-house") return "White Toad House";
  if (kind.startsWith("house")) return "Toad House";
  if (kind === "n-spade") return "N-Spade card game";
  if (kind.startsWith("spade")) return "Spade Panel";
  if (kind === "treasure-ship") return "Treasure ship";
  if (kind.startsWith("pipe")) return "Map pipe";
  if (/bro/.test(kind)) return kind.replace(/bro.*/, " Bro").replace(/^./, (c) => c.toUpperCase());
  return kind.replace(/-/g, " ").replace(/^./, (c) => c.toUpperCase());
}

const SPECIAL_OBJECTS: Record<number, string> = { 9: "n-spade", 10: "white-house", 11: "treasure-ship" };
/** The stage at a map spot: a wandering map object standing there, else the panel. */
export function stageAt(world: number, page: number, x: number, y: number, cart: Buffer) {
  for (let slot = 0; slot < 14; slot++) {
    const object = cart[0x1f15 + slot];
    if (object && cart[0x1ef9 + slot] === x && cart[0x1f07 + slot] === page && cart[0x1eeb + slot] === y) {
      const found = object === AIRSHIP_OBJECT ? stages.find((s) => s.id === world + "-airship")
        : stages.find((s) => s.world === world && s.slot === slot && s.object === object) ??
          stages.find((s) => s.world === world && s.object === object);
      if (found) return found;
      // The card game, the White Toad House and the treasure ship take over a wandering enemy's place in any world.
      const special = SPECIAL_OBJECTS[object];
      const like = special && stages.find((s) => s.id.endsWith(special));
      if (like) return { ...like, id: `${world}-${special}`, world, col: page * 16 + (x >> 4), y, slot, object };
    }
  }
  return stages.find((s) => s.world === world && s.slot === undefined && s.col === page * 16 + (x >> 4) && s.y === y) ?? null;
}

/**
 * Every place Mario can walk to and enter from where he stands. The host
 * finds them by flood fill with the game itself: from Mario's spot it tries
 * each direction on a copy of the game and carries on from wherever he comes
 * to rest, so locks, rocks, bridges and cleared panels behave as they really do.
 * At the edge of a screen of a wide map it holds the direction while the map
 * scrolls, so places on the other screens are found too.
 */
export async function mapPlaces(host, packet, visits: Map<string, number>): Promise<MapView> {
  const r = ram(packet),
    c = cart(packet);
  const world = r[0x727] + 1;
  const { routes = [] } = await host.next({ op: "map_routes" });
  // The airship away from its castle, as [screen, x, y].
  let ship: number[] | null = null;
  for (let slot = 0; slot < 14; slot++)
    if (c[0x1f15 + slot] === AIRSHIP_OBJECT) ship = [c[0x1f07 + slot], c[0x1ef9 + slot], c[0x1eeb + slot]];
  const at = (route) => ship && route.page === ship[0] && route.x === ship[1] && route.y === ship[2];
  const ids = new Set<string>();
  const options: Place[] = routes.map((route) => {
    const stage = stageAt(world, route.page, route.x, route.y, c);
    let id = stage?.id ?? `spot-${route.page}-${route.x}-${route.y}`;
    while (ids.has(id)) id += "+";
    ids.add(id);
    const flown = ship && ship[0] === route.page && ship[1] === route.x && ship[2] === route.y;
    return { id, name: flown ? "Airship" : stageName(stage), text: "", stage, steps: route.steps, visits: visits.get(id) ?? 0,
      masks: route.masks, path: route.path };
  });
  // With the airship gone from it, the castle has nothing to offer.
  if (ship) for (let i = options.length; i--;) if (options[i].stage?.tile === 0xc9 && options[i].name !== "Airship") options.splice(i, 1);
  // Where each pipe comes out: the same search from its far end, and on through any pipes found there.
  const twin = (stage: Stage) => {
    const pair = transitPairs.find((pair) => pair.includes(stage.id));
    return pair && stages.find((s) => s.id === pair[pair[0] === stage.id ? 1 : 0]);
  };
  const here = new Set(options.map((place) => place.stage?.id));
  const beyond = new Map<string, Stage[]>();
  const comesOutAt = async (pipe: Stage) => {
    if (!beyond.has(pipe.id)) {
      const far = twin(pipe);
      // A far end Mario can walk to already: everything past it is on the list too. The search takes seconds.
      const found = far && !here.has(far.id) ? (await host.next({ op: "map_routes", from: [far.col >> 4, (far.col & 15) * 16, far.y] })).routes ?? [] : [];
      beyond.set(pipe.id, found.map((route) => stageAt(world, route.page, route.x, route.y, c)).filter((stage) => stage && stage.id !== far?.id));
    }
    return beyond.get(pipe.id)!;
  };
  for (const place of options) {
    if (place.stage?.category !== "transit" || !twin(place.stage)) continue;
    const leads: string[] = [],
      seen = new Set([...here, twin(place.stage)!.id]);
    for (let queue = [place.stage], depth = 0; queue.length && depth < 4; depth++) {
      const next: Stage[] = [];
      for (const pipe of queue)
        for (const stage of await comesOutAt(pipe)) {
          if (seen.has(stage.id)) continue;
          seen.add(stage.id);
          if (stage.category === "transit") next.push(stage);
          else leads.push(stageName(stage));
        }
      queue = next;
    }
    place.leads = leads;
  }
  // The tower in the sky of World 5 only goes down, and the way back is the whole climb again. It is worth it
  // only when the airship has flown off to somewhere Mario cannot walk to from up here.
  for (const place of options)
    if (place.stage?.id === "5-tower-down" && !(ship && !routes.some(at)))
      place.retreat = "one way: it goes back down to the ground, and Mario would have to climb the whole tower again to return";
  // Nearest first; a stage already tried gives way to ones that were not, and a pipe with nothing beyond it comes last.
  const rank = (place: Place) => place.steps + 6 * place.visits + (place.leads ? (place.leads.length ? 3 : 1000) : 0) + (place.retreat ? 2000 : 0);
  options.sort((a, b) => rank(a) - rank(b));
  const seen = new Map<string, number>();
  for (const place of options) {
    const n = (seen.get(place.name) ?? 0) + 1;
    seen.set(place.name, n);
    if (n > 1) place.name += " " + n;
    const notes = [!place.steps && "Mario is standing on it",
      place.leads && (place.leads.length ? "comes out by " + list(place.leads.map((name) => name.replace(/^Fortress$/, "the Fortress")))
        : "nothing new to enter where it comes out"), place.retreat].filter(Boolean);
    place.text = place.name + (notes.length ? ` (${notes.join("; ")})` : "");
  }
  const items = inventory(packet);
  let airship: Airship | null = null;
  if (ship) {
    airship = { spot: ship.join("/"), reachable: routes.some(at), blockers: [], found: true };
    if (!airship.reachable) {
      // Look again as if Mario could walk past stages he has not cleared, to see which ones lie on the way.
      const beyond = (await host.next({ op: "map_routes", through: true })).routes ?? [];
      const way = beyond.find(at);
      airship.found = Boolean(way);
      // Toad Houses and Spade Panels can be walked past; they are not in the way.
      airship.blockers = (way?.via ?? []).map(([page, x, y]) => stageAt(world, page, x, y, c))
        .filter((stage) => stage?.category !== "bonus").map((stage) => stageName(stage).replace(/^Fortress$/, "the Fortress"));
    }
  }
  return { world, lives: r[0x736], form: marioForm(packet), options, items, airship,
    scene: [`World ${world} map. Mario is ${marioForm(packet)} with ${r[0x736]} lives and ${items.length} item${items.length === 1 ? "" : "s"}.`,
      airship && airshipLine(airship)].filter(Boolean).join(" ") };
}
