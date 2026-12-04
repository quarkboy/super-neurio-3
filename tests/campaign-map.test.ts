import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { WebSocketServer } from "ws";
import { boardAirship } from "../lib/campaign/entrances.ts";
import { airshipLine, inventory, mapPlaces, mapReady, marioForm, useItem } from "../lib/campaign/map.ts";
import { openEncounterHost } from "../lib/emulator/host.ts";
import { hostPath } from "../lib/emulator/host-path.ts";
import { findRom } from "../lib/emulator/rom.ts";
import { conditions, enemyWatch, events, levelActions, playLevelWithGary } from "../lib/sdk/gary-level.ts";
import { openGaryLink } from "../lib/sdk/gary-link.ts";
import { chooseMapWithGary, mapActions } from "../lib/sdk/gary-map.ts";

// Some tests here play the real game; without a ROM and a built host they are skipped.
const game = (() => {
  try {
    return Boolean(findRom() && hostPath());
  } catch {
    return false;
  }
})();
const needsGame = { skip: game ? false : "needs your ROM and the built game host" };

test("items are used from the map's item panel, and a refused item is kept", needsGame, async () => {
  const dir = mkdtempSync(join(tmpdir(), "map-items-"));
  mkdirSync(join(dir, "run"));
  const host = await openEncounterHost(dir, true, "deferred");
  try {
    let packet: any;
    const step = async (mask: number) => (packet = await host.next({ op: "step", mask, frames: 1, preview: false }));
    for (const [mask, count] of [[0, 120], [8, 2], [0, 35], [8, 2], [0, 52]]) for (let i = 0; i < count; i++) await step(mask);
    for (let n = 0; n < 900 && !mapReady(packet); n++) await step(0);
    // A hammer, then eight more so the leaf sits on the second row of the panel.
    await host.next({ op: "inventory_fixture", items: [11, 1, 1, 1, 1, 1, 1, 13, 3] });
    await step(0);
    assert.deepEqual(inventory(packet).map((item) => item.name).slice(0, 2), ["Hammer", "Super Mushroom"]);

    const hammer = await useItem(step, packet, inventory(packet)[0]);
    assert.equal(hammer.ok, false, "no rock beside the start square");
    assert.equal(inventory(hammer.packet).length, 9);
    assert.ok(mapReady(hammer.packet), "the panel is closed again");

    const leaf = await useItem(step, hammer.packet, inventory(hammer.packet)[8]);
    assert.equal(leaf.ok, true, leaf.message);
    assert.deepEqual(inventory(leaf.packet).map((item) => item.id), [11, 1, 1, 1, 1, 1, 1, 13]);
    assert.equal(marioForm(leaf.packet), "Raccoon Mario");

    // Fill all 28 slots (4 rows × 7 items) with a Tanooki Suit in slot 27 (row 4, col 7).
    await host.next({ op: "inventory_fixture", items: [...Array(27).fill(1), 5] });
    await step(0);
    assert.equal(inventory(packet).length, 28);
    assert.equal(inventory(packet)[27].name, "Tanooki Suit");
    const tanooki = await useItem(step, packet, inventory(packet)[27]);
    assert.equal(tanooki.ok, true, tanooki.message);
    assert.equal(inventory(tanooki.packet).length, 27);
    assert.equal(marioForm(tanooki.packet), "Tanooki Mario");

    const view = await mapPlaces(host, tanooki.packet, new Map());
    assert.deepEqual(view.options.map((place) => [place.name, place.steps]), [["World 1-1", 2]]);
  } finally {
    host.close();
    rmSync(dir, { recursive: true, force: true });
  }
});

test("places on the next screen of a wide map are found, and the route there works", needsGame, async () => {
  const dir = mkdtempSync(join(tmpdir(), "map-edge-"));
  mkdirSync(join(dir, "run"));
  const host = await openEncounterHost(dir, true, "deferred");
  try {
    let packet: any;
    const step = async (mask: number) => (packet = await host.next({ op: "step", mask, frames: 1, preview: false }));
    for (const [mask, count] of [[0, 120], [8, 2], [0, 35], [8, 2], [0, 52]]) for (let i = 0; i < count; i++) await step(mask);
    await host.next({ op: "title_world_fixture", world: 2 });
    for (let n = 0; n < 900 && !mapReady(packet); n++) await step(0);
    // Stand Mario at the right edge of World 2's first screen, with the Boomerang Bro that waits there taken away.
    await host.next({ op: "campaign_map_fixture", x: 224, x_hi: 0, y: 64 });
    await host.next({ op: "dev_poke", address: 0x7f17, value: 0 });
    for (let i = 0; i < 4; i++) await step(0);
    const view = await mapPlaces(host, packet, new Map());
    assert.deepEqual(view.options.map((place) => place.id).sort(), ["2-3", "2-quicksand"]);
    const quicksand = view.options.find((place) => place.id === "2-quicksand");
    assert.ok(quicksand.path.at(-1)[0] >= 256, "the path runs on into the second screen");
    for (const mask of quicksand.masks) {
      await step(mask);
      if (Buffer.from(packet.ram, "base64")[0x70a]) break;
    }
    for (let n = 0; n < 300 && !Buffer.from(packet.ram, "base64")[0x70a]; n++) await step(0);
    const cart = Buffer.from(packet.cart, "base64");
    assert.deepEqual([Buffer.from(packet.ram, "base64")[0x70a], cart[0x1978], cart[0x197a], cart[0x1976]], [3, 1, 0, 64],
      "Mario is in the quicksand stage, entered from the second screen");
  } finally {
    host.close();
    rmSync(dir, { recursive: true, force: true });
  }
});

test("an airship that flies off is found on the map, with the stages in the way", needsGame, async () => {
  const dir = mkdtempSync(join(tmpdir(), "map-airship-"));
  mkdirSync(join(dir, "run"));
  const host = await openEncounterHost(dir, true, "deferred");
  try {
    let packet: any;
    const step = async (mask = 0) => (packet = await host.next({ op: "step", mask, frames: 1, preview: false }));
    const ram = () => Buffer.from(packet.ram, "base64");
    for (const [mask, count] of [[0, 120], [8, 2], [0, 35], [8, 2], [0, 52]]) for (let i = 0; i < count; i++) await step(mask);
    for (let n = 0; n < 900 && !mapReady(packet); n++) await step();
    assert.equal((await mapPlaces(host, packet, new Map())).airship, null, "at its castle the airship has not flown off");
    // Board the World 1 airship and lose a life on it by doing nothing.
    await host.next({ op: "campaign_map_fixture", x: 192, x_hi: 0, y: 128 });
    for (let i = 0; i < 4; i++) await step();
    for (let i = 0; i < 3; i++) await step(1);
    for (let n = 0; n < 600 && !ram()[0x70a]; n++) await step();
    await boardAirship(packet, (mask = 0) => step(mask), 1);
    for (let n = 0; n < 20000 && !mapReady(packet); n++) await step();
    const view = await mapPlaces(host, packet, new Map());
    assert.deepEqual(view.options.map((place) => place.name), ["World 1-1"]);
    assert.deepEqual(view.airship, { spot: view.airship.spot, reachable: false, found: true,
      blockers: ["World 1-1", "World 1-2", "the Fortress", "World 1-5"] });
    assert.match(view.scene, /The airship has flown off .* World 1-1, World 1-2, the Fortress and World 1-5 are in the way/);
    // Standing on the last stage in the way, that one alone is named; standing on the airship, it can be entered.
    await host.next({ op: "campaign_map_fixture", x: 64, x_hi: 0, y: 160 });
    for (let i = 0; i < 4; i++) await step();
    assert.deepEqual((await mapPlaces(host, packet, new Map())).airship.blockers, ["World 1-5"]);
    const [, x, y] = view.airship.spot.split("/").map(Number);
    await host.next({ op: "campaign_map_fixture", x, x_hi: 0, y });
    for (let i = 0; i < 4; i++) await step();
    const there = await mapPlaces(host, packet, new Map());
    assert.equal(there.airship.reachable, true);
    assert.deepEqual(there.options.map((place) => [place.name, place.id]), [["Airship", "1-airship"]]);
    assert.match(airshipLine(there.airship), /Mario can walk to it now/);
  } finally {
    host.close();
    rmSync(dir, { recursive: true, force: true });
  }
});

const state = (bytes: Record<number, number>) => {
  const ram = Buffer.alloc(0x800);
  for (const [at, value] of Object.entries(bytes)) ram[Number(at)] = value;
  return { ram: ram.toString("base64"), cart: Buffer.alloc(0x2000).toString("base64") };
};

test("Mario's condition is stated outright, and what happens to him becomes a message", () => {
  assert.equal(conditions(state({})), "Mario is small.");
  assert.equal(conditions(state({ 0xed: 3, 0x3dd: 127 })), "Mario is Raccoon Mario. His P-meter is full: he can take off and fly.");
  assert.match(conditions(state({ 0xed: 1, 0x575: 1, 0x553: 150, 0x567: 80 })),
    /^Mario is big\. He is in water and swims.*invincible from a Starman for about 5 seconds more\. A P-switch is running/);
  assert.match(conditions(state({ 0xed: 5, 0x56e: 60 })), /flying, with about 2 seconds of flight left/);

  const stage = "World 3-1";
  assert.deepEqual(events(state({}), state({ 0xed: 3 }), { pickups: ["Collected Super Leaf."] }, stage),
    ["Mario collected a Super Leaf and is now Raccoon Mario."]);
  assert.deepEqual(events(state({ 0xed: 3 }), state({ 0xed: 1 }), {}, stage), ["Mario was hit and is now big."]);
  assert.deepEqual(events(state({ 0xed: 1 }), state({ 0xed: 1, 0x553: 220 }), { pickups: ["Collected Starman."] }, stage),
    ["Mario collected a Starman and is invincible for a short while."]);
  assert.deepEqual(events(state({}), state({ 0x575: 1, 0x567: 128 }), {}, stage),
    ["Mario pressed a P-switch: bricks are coins and coins are bricks for a short while.", "Mario is in the water now and swims."]);
  assert.deepEqual(events(state({ 0xed: 1 }), state({ 0xed: 0 }), { outcome: "Attempt 1, room 1: 2 (jump) from (8, 400) ended in death at (90, 464). Final attempt." }, stage),
    ["Mario lost a life in World 3-1."]);
  assert.deepEqual(events(state({ 0xed: 1 }), state({ 0xed: 1 }), { outcome: "Reached room 1." }, stage), []);
  assert.deepEqual(events(state({}), state({ 0xed: 3 }), {}, stage, { entering: true }), [], "the stage dressing Mario is not news");
  assert.deepEqual(events(state({ 0xed: 3 }), state({}), {}, stage, { over: true }), []);
  assert.equal(conditions(state({ 0x746: 3 }), true), "Mario is Raccoon Mario.");

  const watch = enemyWatch();
  const actor = (stateNow: number, id: number) => state({ 0x70a: 1, 0x661: stateNow, 0x671: id });
  for (const [s1, id] of [[2, 0x72], [3, 0x72], [6, 0x72], [0, 0], [2, 0x72], [7, 0x72], [0, 0], [2, 0x6c], [3, 0x6c], [5, 0x6c], [6, 0x6c]])
    watch.observe(actor(s1, id));
  assert.deepEqual(watch.take(), ["Mario stomped 2 Goombas.", "Mario stomped a green Koopa into its shell.", "Mario defeated a green Koopa."]);
  assert.deepEqual(watch.take(), []);
});

// A stand-in for Gary: records what the game sends and answers each force with the next scripted action.
async function standIn(script: ([string, unknown, number?] | null)[]) {
  const sent: any[] = [];
  let sayNow = (_name: string, _args: unknown) => {};
  const server = new WebSocketServer({ port: 0, host: "127.0.0.1" });
  let actionId = 0;
  server.on("connection", (socket) => {
    const say = (name, args) => socket.send(JSON.stringify({ command: "action", data: { id: "a" + ++actionId, name, data: JSON.stringify(args) } }));
    sayNow = say;
    const act = () => {
      const next = script.shift();
      if (next) setTimeout(() => say(next[0], next[1]), next[2] ?? 0);
    };
    socket.on("message", (data) => {
      const msg = JSON.parse(String(data));
      sent.push(msg);
      if (msg.command === "actions/force") act();
      // A refused action leaves the force standing; Gary tries again.
      if (msg.command === "action/result" && !msg.data.success) act();
    });
  });
  await new Promise((resolve) => server.once("listening", resolve));
  const of = (command: string) => sent.filter((m) => m.command === command).map((m) => m.data);
  return { url: "ws://127.0.0.1:" + (server.address() as any).port, of, act: (name: string, args: unknown) => sayNow(name, args),
    close: () => server.close() };
}

test("automatic decisions keep one force out, carry on until the buffer is rebuilt, and never play a late answer", async () => {
  // Gary takes a while over decision 1; by then the game has made it for him and moved on.
  const gary = await standIn([["mario_move", { decision: 1, number: 2 }, 150], ["mario_move", { decision: 4, number: 2 }]]);
  const link = await openGaryLink({ url: gary.url, timeoutMs: 5000 });
  try {
    const turns = [];
    const session = { history: turns, get finished() { return turns.length >= 4; }, get won() { return false; },
      get packet() { return state({}); },
      async view() {
        return { turn: turns.length + 1, attempt: 1, aim: "Reach the end card.", screenGoal: "go right", shortContext: "small Mario.",
          byId: new Map([["a", { kind: "run", masks: [128] }], ["b", { kind: "jump", masks: [129] }]]),
          orders: { a: "Run right", b: "Jump right" }, considered: {}, recommended: "a" };
      },
      async takeTurn(id, v, meta) {
        turns.push({ number: meta.selectedNumber, auto: meta.autoPicked, outcome: "Reached (40, 400)." });
        return turns.at(-1);
      } };
    await link.setActions(levelActions);
    let waits = 0, checks = 0;
    const picked = [];
    // The stream is about to pause at decision 1, and the buffer is rebuilt only by decision 4.
    const impatient = () => ({ promise: ++waits === 1 ? Promise.resolve(true) : new Promise(() => {}), cancel() {} });
    await playLevelWithGary(link, session, { autoPick: () => "first", impatient, caughtUp: () => ++checks > 2,
      onAutoPick: (d, n) => picked.push([d, n]) });
    await new Promise((resolve) => setTimeout(resolve, 60));
    assert.deepEqual(turns.map((t) => [t.number, t.auto]), [[1, "first"], [1, "first"], [1, "first"], [2, undefined]]);
    assert.deepEqual(picked, [[1, "move 1"], [2, "move 1"], [3, "move 1"]]);
    assert.equal(waits, 2, "decisions 2 and 3 were made without waiting for anyone");
    const forces = gary.of("actions/force").map((f) => f.state.split("\n")[0]);
    assert.deepEqual(forces, ["Decision 1.", "Decision 4."], "nothing is forced while decision 1's force is still out");
    const results = gary.of("action/result");
    assert.deepEqual(results.map((r) => r.success), [true, true], "the late answer is not failed, so it is not retried against its old list");
    assert.match(results[0].message, /Decision 1 was made for you \(move 1\) because the stream was about to pause\. The next list of moves follows\./);
    assert.match(gary.of("actions/force")[1].state, /Decision 3 was made for you \(move 1\)/, "the next decision says what happened");
  } finally {
    link.close();
    gary.close();
  }
});

test("a wait handed the same give-up promise as an earlier wait is not disarmed by it", async () => {
  const gary = await standIn([]);
  const link = await openGaryLink({ url: gary.url, timeoutMs: 5000 });
  try {
    let giveUp: any;
    const promise = new Promise((resolve) => (giveUp = resolve));
    await link.setActions(levelActions);
    setTimeout(() => gary.act("mario_move", { decision: 1, number: 1 }), 30);
    assert.equal((await link.next(promise)).name, "mario_move", "the first wait ends with an action");
    const second = link.next(promise);
    setTimeout(giveUp, 30);
    assert.equal(await second, null, "the second wait ends when the promise settles");
    const third = link.next(promise);
    assert.equal(await third, null);
    const fourth = link.next();
    setTimeout(() => gary.act("mario_move", { decision: 1, number: 2 }), 30);
    assert.deepEqual((await fourth).args, { decision: 1, number: 2 }, "a later wait still hears actions");
  } finally {
    link.close();
    gary.close();
  }
});

test("Gary plays a map turn and a stage on one connection, changing actions only between them", async () => {
  const items = [{ slot: 0, id: 3, name: "Super Leaf", effect: "makes Mario Raccoon Mario" }];
  const view = { world: 1, lives: 4, form: "small", scene: "World 1 map.", items,
    options: [{ id: "1-1", name: "World 1-1", text: "World 1-1" }, { id: "1-house-1", name: "Toad House", text: "Toad House" }] };
  const used = [];
  const turn = { get view() { return view; }, notices: ["The airship escaped! It flew off and is now waiting elsewhere on this map. World 1-5 is in the way and must be cleared to reach it."],
    async useItem(item) {
      used.push(item.name);
      view.items = [];
      return { ok: true, message: "Used the Super Leaf." };
    } };
  const gary = await standIn([
    ["mario_list_items", {}], ["mario_use_item", { item: 1 }], ["mario_use_item", { item: 1 }], ["mario_list_places", {}],
    ["mario_go_to", { place: 3 }], ["mario_go_to", { place: "Toad House" }], ["mario_go_to", { place: 2 }],
    ["mario_go_to", { place: 1 }], ["mario_move", { decision: 5, number: 7 }], ["mario_move", { number: 2 }], ["mario_move", { decision: 5, number: 2 }],
    ["mario_move", { decision: 5, number: 1 }], ["mario_move", { decision: 7, number: 1 }], ["mario_move", { decision: 6, number: 1 }],
  ]);
  const link = await openGaryLink({ url: gary.url, timeoutMs: 5000 });
  try {
    await link.setActions(mapActions);
    assert.equal(await chooseMapWithGary(link, turn as any), "1-house-1");
    assert.deepEqual(used, ["Super Leaf"]);
    const settle = () => new Promise((resolve) => setTimeout(resolve, 60)); // let the last messages arrive
    await settle();
    const results = gary.of("action/result");
    assert.deepEqual(results.map((r) => r.success), [true, true, false, true, false, false, true]);
    assert.match(results[0].message, /1\. Super Leaf: makes Mario Raccoon Mario/);
    assert.match(results[2].message, /No item has that number.*no items/s);
    assert.match(results[3].message, /1\. World 1-1\n2\. Toad House/);
    assert.match(results[5].message, /No place has that number/, "a name is not accepted");
    assert.match(gary.of("actions/force")[2].state, /Used the Super Leaf\. Mario is carrying no items\./, "what the item did opens the next decision");

    // A stage: three decisions' worth of script, the first two answers wrong for their menus.
    const turns = [];
    let packet = state({ 0xed: 1 });
    const session = { history: turns, get finished() { return turns.length >= 2; }, get won() { return turns.length >= 2; },
      get packet() { return packet; },
      async view() {
        return { turn: turns.length + 1, attempt: 1, aim: "Reach the end card.", screenGoal: "go right", byId: new Map([["a", { kind: "run", masks: [128, 128] }], ["b", { kind: "jump", masks: [129] }]]), shortContext: "small Mario (8,400).",
          ranked: ["a", "b"], orders: { a: "Run right", b: "Jump right" }, considered: {}, recommended: "a" };
      },
      async takeTurn(id, v, meta) {
        packet = state({ 0xed: 0 }); // hit by something on the way
        turns.push({ id, number: meta.selectedNumber, outcome: "Reached (40, 400)." });
        return turns.at(-1);
      } };
    await link.setActions(levelActions);
    assert.equal(await playLevelWithGary(link, session, { life: 1, counter: { decision: 4 }, stage: "World 1-1" }), 2);
    assert.deepEqual(turns.map((t) => t.number), [2, 1]);
    await settle();
    const levelResults = gary.of("action/result").slice(results.length);
    assert.deepEqual(levelResults.map((r) => r.success), [false, false, false, true, false, false, true]);
    assert.match(levelResults[0].message, /no action called mario_go_to inside a stage/);
    assert.match(levelResults[1].message, /No move has that number. This is decision 5. The moves are:\n1\. /);
    assert.match(levelResults[2].message, /Give the decision number/);
    assert.match(levelResults[4].message, /You already chose a move for decision 5. This is decision 6/, "a repeat is not played against the new menu");
    assert.match(levelResults[5].message, /Decision 7 has not come up yet/);
    assert.match(gary.of("actions/force").at(-1).state, /^Decision 6\.\nMario is small\./);
    assert.deepEqual(gary.of("context").map((c) => [c.message, c.silent]).filter(([m]) => !/goal:|airship/.test(m)), [
      ["Mario enters World 1-1.", true], ["Mario cleared World 1-1.", false]]);
    assert.match(gary.of("actions/force").at(-1).state, /Last move: Reached \(40, 400\)\./);

    assert.deepEqual(gary.of("context")[0], { message: turn.notices[0], silent: false }, "news from the map is told before the first force");
    const all = ["mario_list_items", "mario_use_item", "mario_list_places", "mario_go_to"];
    assert.equal(gary.of("startup").length, 1);
    assert.deepEqual(gary.of("actions/register").map((r) => r.actions.map((a) => a.name)), [all, ["mario_move"]]);
    assert.deepEqual(gary.of("actions/unregister").map((r) => r.action_names), [all]);
  } finally {
    link.close();
    gary.close();
  }
});

test("a map pipe is left by its far end from either side, and the list says what is beyond it", needsGame, async () => {
  const { playCampaign } = await import("../lib/campaign/play.ts");
  const { openVerifiedCourse } = await import("../lib/course/verified-course.ts");
  const { numberedCourseMenu } = await import("../lib/course/course-menu.ts");
  const work = mkdtempSync(join(tmpdir(), "map-pipe-"));
  const seen: string[][] = [];
  try {
    const played = await playCampaign({
      work, world: 3, maxVisits: 2,
      async chooseMap(turn) {
        seen.push(turn.view.options.map((place) => place.text));
        return turn.view.options.find((place) => place.stage?.category === "transit")!.id;
      },
      async playStage({ stage, live, probe, topology }) {
        const session = await openVerifiedCourse(live, probe, stage, { attempts: 1, samples: 8, budget: 24, searchMs: 1000, topology });
        try {
          while (!session.finished && session.history.length < 30) {
            const view = await session.view();
            const menu = numberedCourseMenu(view, 1);
            await session.takeTurn(menu.ids[0], view, { selectedNumber: 1, menuIds: menu.ids, numberedOrders: menu.orders });
          }
          return { won: session.won, outcome: session.outcome, decisions: session.history.length };
        } finally {
          session.close?.();
        }
      },
    });
    // World 3 starts beside a pipe to a walled-off corner: it is listed last and says so.
    assert.deepEqual(seen[0], ["World 3-1", "Map pipe (nothing new to enter where it comes out)"]);
    assert.match(seen[1].find((text) => text.startsWith("Map pipe"))!, /Mario is standing on it; comes out by World 3-1/);
    assert.deepEqual(played.visits.map((visit) => [visit.stage.id, visit.won]), [["3-pipe-4-160", true], ["3-pipe-10-128", true]]);
  } finally {
    rmSync(work, { recursive: true, force: true });
  }
});
