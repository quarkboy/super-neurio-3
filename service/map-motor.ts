const ram = (p) => Buffer.from(p.ram, "base64");
const cart = (p) => Buffer.from(p.cart, "base64");
const repeat = (mask, n) => Array(n).fill(mask);

export const WORLD1_ENCOUNTERS = [
  { id: "1-1", name: "World 1-1", x: 64, y: 32, col: 4, bit: 0x80 },
  { id: "1-2", name: "World 1-2", x: 128, y: 32, col: 8, bit: 0x80 },
  { id: "1-3", name: "World 1-3", x: 160, y: 32, col: 10, bit: 0x80 },
  { id: "1-4", name: "World 1-4", x: 160, y: 64, col: 10, bit: 0x20 },
  { id: "1-fortress", name: "World 1 Fortress", x: 96, y: 96, col: 6, bit: 0x08 },
  { id: "1-5", name: "World 1-5", x: 64, y: 160, col: 4, bit: 0x01 },
  { id: "1-6", name: "World 1-6", x: 128, y: 160, col: 8, bit: 0x01 },
  { id: "1-hammer-bro", name: "Roaming Hammer Bro", x: 160, y: 128, hammerBro: true },
  { id: "1-airship", name: "World 1 Castle / Airship", x: 192, y: 128, castle: true },
];

export function mapState(packet) {
  const r = ram(packet),
    c = cart(packet);
  const world = r[0x727] + 1;
  const x = r[0x79],
    y = r[0x75];
  const cell = c[0x100 + y - 16 + (x >> 4)];
  const hammerBroActive = c[0x1f17] === 3;
  const hammerBro = hammerBroActive ? { x: c[0x1efb], y: c[0x1eed] } : null;
  const cleared = new Set();
  for (const e of WORLD1_ENCOUNTERS) {
    if (e.hammerBro) {
      if (!hammerBroActive) cleared.add(e.id);
    } else if (e.castle) {
      if (world >= 2) cleared.add(e.id);
    } else if (c[0x1d00 + e.col] & e.bit) {
      cleared.add(e.id);
    }
  }
  const remaining = WORLD1_ENCOUNTERS.filter((e) => !cleared.has(e.id));
  const form = ["Small", "Super", "Fire", "Raccoon", "Frog", "Tanooki", "Hammer"][
    c[0x1970] ?? 0
  ] ?? "Small";
  const inventoryCount = c.subarray(0x1d80, 0x1d9c).filter(Boolean).length;
  return {
    world,
    x,
    y,
    cell,
    tile: r[0xe5],
    lives: r[0x736],
    form,
    inventoryCount,
    hammerBro,
    cleared,
    remaining,
    ready:
      r[0x70a] === 0 &&
      r[0x100] === 0xc0 &&
      r[0x729] === 13 &&
      r[0x7b] === 0,
  };
}

export function describeMapNode(x, y, cell, hammerBro) {
  if (hammerBro && hammerBro.x === x && hammerBro.y === y)
    return "Roaming Hammer Bro encounter";
  const enc = WORLD1_ENCOUNTERS.find((e) => !e.hammerBro && e.x === x && e.y === y);
  if (enc) {
    if (enc.castle) return "World 1 Castle / Airship";
    if (cell === 0x60) return "Ruined Fortress (cleared)";
    if ([0x00, 0x40, 0x80].includes(cell)) return enc.name + " (cleared)";
    return enc.name + " (uncleared)";
  }
  if (cell === 0xe5) return "World 1 Start";
  if (cell === 0x50) return "Toad House (optional item house)";
  if (cell === 0x48) return "Spade Panel (optional minigame)";
  if (cell === 0x4a) return "Map junction";
  return "Map path";
}

export async function mapMenu(host, packet, { allEncounters = true } = {}) {
  const start = performance.now();
  const state = mapState(packet);
  const c = cart(packet);
  const res = await host.next({ op: "map_routes" });
  const routes = res.routes ?? [];

  const byId = new Map();
  const orders = {};
  const considered = {};
  const usedIds = new Set();

  const makeId = (route, nodeName) => {
    let base;
    if (state.hammerBro && state.hammerBro.x === route.x && state.hammerBro.y === route.y) {
      base = "enter_hammer_bro";
    } else {
      const enc = WORLD1_ENCOUNTERS.find(
        (e) => !e.hammerBro && e.x === route.x && e.y === route.y,
      );
      if (enc) base = "enter_" + enc.id;
      else if (nodeName.includes("Toad House")) base = "enter_toad_house";
      else if (nodeName.includes("Spade Panel")) base = "enter_spade_panel";
      else base = "enter_node_" + route.x + "_" + route.y;
    }
    if (!usedIds.has(base)) {
      usedIds.add(base);
      return base;
    }
    let k = 2;
    while (usedIds.has(base + "_" + k)) k++;
    const id = base + "_" + k;
    usedIds.add(id);
    return id;
  };

  // Sort reachable destinations: uncleared main encounters first, then optional houses/panels, by step count.
  const enriched = routes.map((route) => {
    const cell = c[0x100 + route.y - 16 + (route.x >> 4)];
    const nodeName = describeMapNode(route.x, route.y, cell, state.hammerBro);
    const isObjective =
      nodeName.includes("uncleared") ||
      nodeName.includes("Castle") ||
      nodeName.includes("Hammer Bro");
    return { route, cell, nodeName, isObjective };
  });
  enriched.sort(
    (a, b) =>
      Number(b.isObjective) - Number(a.isObjective) ||
      a.route.steps - b.route.steps ||
      a.route.x - b.route.x ||
      a.route.y - b.route.y,
  );

  for (const { route, nodeName, isObjective } of enriched) {
    const id = makeId(route, nodeName);
    const stepText =
      route.steps === 0
        ? "Enter " + nodeName + " at (" + route.x + ", " + route.y + ") (already here)."
        : "Travel " +
          route.steps +
          " tile" +
          (route.steps === 1 ? "" : "s") +
          " to " +
          nodeName +
          " at (" +
          route.x +
          ", " +
          route.y +
          ") and enter" +
          (route.immediate ? " (starts encounter immediately)." : ".");
    byId.set(id, {
      id,
      kind: "enter",
      masks: route.masks,
      p: route,
      text: stepText,
      end: { x: route.x + 8, feet: route.y + 16 },
    });
    orders[id] = stepText;
    considered[id] = {
      kind: "enter",
      category: isObjective ? "objective" : "platform",
      end: { x: route.x + 8, feet: route.y + 16 },
      path: route.path ?? [
        [state.x + 8, state.y + 16],
        [route.x + 8, route.y + 16],
      ],
    };
  }

  const currentHere = describeMapNode(
    state.x,
    state.y,
    state.cell,
    state.hammerBro,
  );
  const remList = state.remaining
    .map((e) => {
      if (e.hammerBro && state.hammerBro)
        return e.name + " at (" + state.hammerBro.x + ", " + state.hammerBro.y + ")";
      return e.name + " at (" + e.x + ", " + e.y + ")";
    })
    .join("; ");
  const scene =
    "World " +
    state.world +
    " map. Mario is on " +
    currentHere +
    " at (" +
    state.x +
    ", " +
    state.y +
    "). Lives: " +
    state.lives +
    ", inventory items: " +
    state.inventoryCount +
    ". Cleared: " +
    ([...state.cleared].join(", ") || "none yet") +
    ". Remaining: " +
    (remList || "none") +
    ". Choose a reachable destination to travel to and enter automatically." +
    (allEncounters && state.remaining.length > 1
      ? " Clear all remaining encounters before entering the Castle at (192, 128)."
      : "");
  return {
    byId,
    orders,
    considered,
    scene,
    from: { x: state.x + 8, feet: state.y + 16, vx: 0, camera: 0, cameraY: 0 },
    planMs: Math.round(performance.now() - start),
    probes: routes.length,
  };
}
