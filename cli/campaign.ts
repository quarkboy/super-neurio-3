// Plays one continuous game, from power-on, through the buffered stream window.
//
//   npm run gary:campaign
//
// starts the window's server and the game, and waits at the title screen. In
// the window, choose who plays (the Neuro SDK or the mock), the SDK address,
// the starting world and lives (and, under Game options, the mock's thinking time, compound moves,
// stopping after one world and the ROM patches), and press Start. Full reset throws the game
// away and returns to the title screen. The options below set what the window
// starts out showing.
//
//   --mock            the mock plays [--first=0.9] [--seed=1] [--think-ms=1500-4000] [--think-scale=1] [--use-items]
//   --sdk=ws://…      the Neuro SDK address (default: NEURO_SDK_WS_URL)
//   --world=1 --lives=4
//   --continue-lives=10  lives after each Continue, in place of the game's own (a development aid)
//   --start           begin at once, without waiting for the Start button
//   --once            end the process when the game ends
//   --no-stream       no window: implies --start and --once
//   --silent-moves    stage moves are forced without asking for speech
//   --auto-pick=off|first|random|wait   when the stream is about to pause for a stage decision, make
//                     move 1, a random move, or a 30-frame wait without waiting for the answer
//                     [--auto-pick-below=1 seconds of buffer] and keep doing so until the buffer
//                     is back to [--auto-pick-until=4] seconds
//   --compound=120    stage options are compound: the move and the suggested moves after it, played
//                     ahead until about this many frames have gone by (0: single moves only)
//                     [--compound-options=3 how many of the options are made compound]
//   --wing-for=6-5    the mock uses a P-Wing, if it carries one, before entering these stages (comma-separated)
//   --items=3,1,11    start with these item ids (a development aid)
//   --start-state=F   carry on from a saved game on the world map (a development aid)
//   --patch=a.ips,b.ips  apply these IPS patches to the ROM first (new drawings, say); see patches/
//   --one-world       end the game when the starting world is cleared
//   --level=4-fort-2  play that one level, once, with one life, in place of a whole game
//   --max-visits=400 --max-turns=600 --out=run/dir
//   --stream=0.5 and the other --stream-* options, as for the stream window
import { appendFileSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { prepareEntrances } from "../lib/campaign/entrances.ts";
import { mockChoice, mulberry32 } from "../lib/campaign/mock-choice.ts";
import { type MapTurn, playCampaign, stageName } from "../lib/campaign/play.ts";
import { stages } from "../lib/campaign/stages.ts";
import { openCompoundCourse } from "../lib/course/compound-course.ts";
import { numberedCourseMenu } from "../lib/course/course-menu.ts";
import { flag, numberOption as number, option } from "../lib/shared/cli.ts";
import { describeStream, menuPaths, openStreamWatch } from "../lib/stream/watch.ts";

const args = process.argv.slice(2);
const flags = ["mock", "no-stream", "one-world", "wait-for-viewer", "use-items", "silent-moves", "start", "once"],
  values = ["first", "seed", "think-ms", "think-scale", "world", "lives", "continue-lives", "stream", "max-visits", "max-turns", "samples", "out",
    "items", "start-state", "level", "sdk", "patch", "wing-for", "compound", "compound-options", "auto-pick", "auto-pick-below", "auto-pick-until", "stream-low", "stream-floor", "stream-slew", "stream-resume", "stream-max", "stream-hold-ms", "stream-port"];
for (const arg of args)
  if (!flags.includes(arg.slice(2)) && !new RegExp("^--(" + values.join("|") + ")=.+$").test(arg)) throw Error("Unknown option " + arg);
// The ROM is looked up, and patched, when the first game host opens.
if (option("patch")) process.env.ROM_PATCHES = option("patch");
const mock = flag("mock");
const first = number("first", 0.9, 0, 1),
  seed = number("seed", 1, 0, 2 ** 31),
  maxTurns = number("max-turns", 600, 1, 100000),
  samples = number("samples", 8, 2, 16),
  world = number("world", 1, 1, 8);
// How long the mock takes over a decision: milliseconds, a range of them ("1500-4000"), or a file of
// recorded replies (JSON lines with elapsedMs). Read again whenever it is changed in the window.
function thinkTimes(text: string) {
  if (/^\d+(\.\d+)?(-\d+(\.\d+)?)?$/.test(text)) {
    const [low, high = low] = text.split("-").map(Number);
    if (high < low) throw Error("The mock's thinking time must be a number of milliseconds or a range such as 1500-4000.");
    return { low, high, recorded: null as number[] | null };
  }
  if (!existsSync(text)) throw Error("The mock's thinking time must be a number of milliseconds or a range such as 1500-4000.");
  const recorded = readFileSync(text, "utf8").trim().split("\n").map((line) => JSON.parse(line).elapsedMs).filter(Number.isFinite);
  return { low: 0, high: 0, recorded };
}
const thinkScale = number("think-scale", 1, 0, 100);
let thinking = thinkTimes(option("think-ms") ?? "0");
const think = async () => {
  const { low, high, recorded } = thinking;
  const ms = thinkScale * (recorded ? recorded[Math.floor(Math.random() * recorded.length)] : low + Math.random() * (high - low));
  if (ms > 0) await delay(ms);
  return ms;
};

mkdirSync("run", { recursive: true });
const out = option("out") ?? mkdtempSync("run/campaign-");
mkdirSync(out, { recursive: true });
const work = mkdtempSync(join(tmpdir(), "campaign-"));
console.log("Campaign results:", out);
const watch = flag("no-stream") ? null : await openStreamWatch({
  speed: number("stream", 0.5, 0.05, 4), port: number("stream-port", 4183, 0, 65535),
  holdMs: number("stream-hold-ms", 2500, 0, 60000), maxS: number("stream-max", 20, 2, 600),
  lowS: number("stream-low", 4, 0.1, 600), floor: number("stream-floor", 0.5, 0.05, 1),
  resumeS: number("stream-resume", 2, 0, 600), slewPerS: number("stream-slew", 0.15, 0.001, 100),
  log: join(out, "stream.jsonl") });
if (watch && flag("wait-for-viewer")) await watch.waitForViewer();
const random = mulberry32(seed);
// Timing the window can change while the game runs.
const pace = { autoPick: option("auto-pick") ?? "off", autoPickBelowS: number("auto-pick-below", 1, 0, 60),
  autoPickUntilS: number("auto-pick-until", 4, 0, 600), picked: 0, catchingUp: false };
// Once decisions are being made automatically, they carry on until this much is buffered again.
const caughtUp = () => !watch || watch.bufferedSeconds >= pace.autoPickUntilS;
if (!["off", "first", "random", "wait"].includes(pace.autoPick)) throw Error("Invalid --auto-pick");
const impatient = () => watch!.whenLow(pace.autoPickBelowS);
const autoMode = () => (watch ? pace.autoPick : "off") as "off" | "first" | "random" | "wait";
const timingShown = () => watch && { timing: { ...watch.timing, autoPick: pace.autoPick, autoPickBelowS: pace.autoPickBelowS, autoPickUntilS: pace.autoPickUntilS, autoPicked: pace.picked } };
const journal = (row) => appendFileSync(join(out, "campaign.jsonl"), JSON.stringify(row) + "\n");

// The mock's side of the two decisions.
async function mockMap(turn: MapTurn) {
  // With --use-items a small Mario first puts on the first power-up he carries.
  const powerUp = flag("use-items") && turn.view.form === "small" && turn.view.items.find((item) => item.id <= 6);
  if (powerUp) {
    await think();
    await turn.useItem(powerUp);
  }
  await think();
  // Never a place that throws progress away (the tower back down in World 5), unless there is nowhere else.
  const forward = turn.view.options.filter((place) => !place.retreat);
  const options = forward.length ? forward : turn.view.options;
  const choice = options[mockChoice(random, options.length, first) - 1];
  // With --wing-for=6-5,8-1 a P-Wing he carries is used before entering one of those stages.
  const wing = wingFor.includes(choice.stage?.id ?? "") && turn.view.items.find((item) => item.id === 8);
  if (wing) await turn.useItem(wing);
  return choice.id;
}
// A stage visited again is the next life of the same course: the session
// starts from what the earlier visits learned and ends when this life does.
const lifeOf = (carried) => (carried?.attempt ?? 0) + 1;
async function mockStage({ stage, live, probe, topology, dir, visit, carried }) {
  // The mock has nobody to tell, but records the same events Gary would be sent.
  const { addAutoWait, conditions, enemyWatch, events } = await import("../lib/sdk/gary-level.ts");
  const enemies = enemyWatch();
  const game = live;
  live = { ...game, async next(cmd) {
    const packet = await game.next(cmd);
    if (cmd.op === "step" && cmd.frames === 1) enemies.observe(packet);
    return packet;
  } };
  const session = await openCompoundCourse(live, probe, stage,
    { attempts: lifeOf(carried), samples, budget: 24, searchMs: 1000, topology, carried },
    { work: dir, life: lifeOf(carried), targetFrames: settings.compoundFrames, chains: settings.compoundOptions,
      // A viewer is waiting: a chain that takes more than a few seconds to play ahead is offered as it stands.
      budgetMs: 3000 });
  const before0 = session.history.length;
  let made = 0;
  try {
    while (!session.finished && made < maxTurns) {
      const started = performance.now();
      const view = await session.view();
      const menu = numberedCourseMenu(view, lifeOf(carried));
      const prepMs = performance.now() - started;
      let choice = mockChoice(random, menu.choices, first);
      watch?.update({ phase: "Gary is deciding", turn: view.turn, goal: view.screenGoal, goalRoom: view.roomKey,
        shortGoal: view.shortGoal, levelGoal: view.aim, roomGoal: view.roomGoal, hint: menu.hint ?? null,
        suggested: menu.suggested ?? null, orders: menu.orders, menuWallMs: prepMs, paths: menuPaths(view, menu),
        choice: null, replyMs: null });
      // The mock "thinks"; with auto-pick on, a move is made for it if the stream is about to pause first.
      const mode = autoMode();
      // As with a real player: once decisions are being made automatically, they go on until the buffer is rebuilt.
      const rebuilding = mode !== "off" && pace.catchingUp && !caughtUp();
      const low = mode !== "off" && !rebuilding ? impatient() : null;
      const replyMs = rebuilding ? null : await Promise.race([think(), ...(low ? [low.promise.then(() => null)] : [])]);
      low?.cancel();
      const auto = replyMs === null;
      pace.catchingUp = auto;
      const waited = auto && mode === "wait" ? addAutoWait(view) : null;
      if (auto) {
        choice = mode === "random" ? 1 + Math.floor(Math.random() * menu.choices) : 1;
        pace.picked++;
        watch?.controls(timingShown());
      }
      watch?.update({ phase: "Playing", choice: waited ? null : String(choice), replyMs,
        last: waited ? "Waited 30 frames automatically" : (auto ? "Picked automatically: " : "Gary chose ") + choice + " · " + menu.orders[choice] });
      const firstTurn = session.history.length === before0, before = session.packet, condition = conditions(before, firstTurn);
      const row = await session.takeTurn(waited ?? menu.ids[choice - 1], view, {
        selectedNumber: waited ? undefined : choice, suggestedNumber: menu.suggested, menuIds: menu.ids, numberedOrders: menu.orders,
        prompt: menu.observation, menuWallMs: prepMs, elapsedMs: 0 });
      made++;
      const told = [...enemies.take(), ...events(before, session.packet, row, stageName(stage), { entering: firstTurn, over: session.finished })];
      if (told.length) watch?.update({ last: told.join(" ") });
      appendFileSync(join(out, "turns.jsonl"), JSON.stringify({ visit, stage: stage.id, turn: row.turn, choice,
        text: waited ? "Wait 30 frames" : menu.orders[choice], ...(auto && { autoPicked: mode }), goal: view.screenGoal, condition, ...(told.length && { events: told }), prepMs, ...(row.chained && { moves: row.chained }), frames: row.inputs?.length ?? 0, outcome: row.outcome }) + "\n");
    }
    const outcome = session.outcome || "Decision limit reached.";
    watch?.update({ phase: session.won ? "Cleared" : "Finished", last: outcome });
    return { won: session.won, outcome, decisions: made, carry: session.carryOver() };
  } finally {
    session.close?.();
  }
}

// Gary's side. One connection for the whole game. The actions change only on
// arriving at the map and on entering a stage.
const { openGaryLink, withReconnect } = await import("../lib/sdk/gary-link.ts");
const { chooseMapWithGary, mapActions } = await import("../lib/sdk/gary-map.ts");
const { enemyWatch, levelActions, playLevelWithGary } = await import("../lib/sdk/gary-level.ts");
let link: any;
const counter = { decision: 0 };
const introduction = `You are playing Super Mario Bros. 3 one decision at a time; the game waits for each decision.
- **On the world map** you can look at your items and the places you can reach, use an item, and go to a place.
- **Inside a stage** each decision offers a numbered list of moves that have been tried ahead of time. Each line says where the move leaves Mario and how safe it is. Choose with \`mario_move\`.`;
async function garyMap(turn: MapTurn) {
  await link.setActions(mapActions);
  return withReconnect(() => chooseMapWithGary(link, turn, { onEvent: (text) => watch?.update({ last: text }) }));
}
async function garyStage({ stage, live, probe, topology, dir, visit, carried }) {
  const { openDeadlineCourse } = await import("../lib/course/deadline-course.ts");
  // Every frame the session plays passes the enemy watch.
  const enemies = enemyWatch();
  const watched = { ...live, async next(cmd) {
    const packet = await live.next(cmd);
    if (cmd.op === "step" && cmd.frames === 1) enemies.observe(packet);
    return packet;
  } };
  const courseOptions = {
    attempts: lifeOf(carried), samples, budget: 24, searchMs: 1000, topology, carried,
    log(row) {
      appendFileSync(join(out, "turns.jsonl"), JSON.stringify({ visit, stage: stage.id, ...row }) + "\n");
      console.log(row.chainedFrom != null ? `  ${stage.id} turn ${row.turn}: then ${row.order}. ${row.outcome}`
        : `  ${stage.id} turn ${row.turn}: Gary chose ${row.selectedNumber ?? row.order}. ${row.outcome}`);
    },
  };
  // Compound moves are played ahead before the menu is sent, so they use the session that
  // takes the time it needs. Single moves keep the one that prepares the next menu in advance.
  const session = settings.compoundFrames ? await compoundSession() : await openDeadlineCourse(watched, probe, stage, courseOptions, dir, watch, true);
  async function compoundSession() {
    const session = await openCompoundCourse(watched, probe, stage, courseOptions,
      { work: dir, life: lifeOf(carried), targetFrames: settings.compoundFrames, chains: settings.compoundOptions,
      // A viewer is waiting: a chain that takes more than a few seconds to play ahead is offered as it stands.
      budgetMs: 3000 });
    const takeTurn = session.takeTurn;
    session.sent = (v, ms) => watch?.update({ phase: "Gary is deciding", turn: v.turn, goal: v.screenGoal, goalRoom: v.roomKey,
      shortGoal: v.shortGoal, levelGoal: v.aim, roomGoal: v.roomGoal, hint: v.garyMenu?.hint ?? null,
      suggested: v.garyMenu?.suggested ?? null, menuWallMs: ms, orders: v.garyMenu?.orders ?? v.orders,
      paths: menuPaths(v, v.garyMenu), choice: null });
    session.takeTurn = (order, v, meta) => {
      watch?.update({ phase: "Playing", choice: String(meta?.selectedNumber ?? order), replyMs: meta?.elapsedMs,
        last: "Gary chose " + (meta?.selectedNumber ?? order) + " · " + (v.garyMenu?.orders[meta?.selectedNumber] ?? v.orders[order]) });
      return takeTurn(order, v, meta);
    };
    return session;
  }
  try {
    await link.setActions(levelActions);
    let played = 0, announce = true;
    await withReconnect(async () => {
      const options = { life: lifeOf(carried), maxTurns: maxTurns - played, silent: flag("silent-moves"), counter,
        stage: stageName(stage), announce, enemies,
        autoPick: autoMode, impatient: watch ? impatient : null, caughtUp,
        onAutoPick(decision, did) {
          pace.picked++;
          watch?.controls(timingShown());
          watch?.update({ last: `Decision ${decision} made automatically: ${did}` });
        } };
      announce = false;
      // A compound move is one decision, however many moves it played.
      const decisions = () => session.decisions?.() ?? session.history.length;
      const before = decisions();
      try {
        await playLevelWithGary(link, session, options);
      } finally {
        played += decisions() - before;
      }
    });
    const outcome = session.outcome || "Decision limit reached.";
    watch?.update({ phase: session.won ? "Cleared" : "Finished", last: outcome });
    return { won: session.won, outcome, decisions: played, carry: session.carryOver() };
  } finally {
    session.close?.();
  }
}

// What the page's control panel is set to. The command line gives the starting values.
const settings = {
  player: mock ? "mock" : "sdk",
  world,
  lives: option("lives") ? number("lives", 4, 1, 99) : 4,
  address: option("sdk") ?? process.env.NEURO_SDK_WS_URL ?? "ws://127.0.0.1:8000",
  thinkMs: option("think-ms") ?? "0",
  // How long a compound move aims to be, in frames (0: single moves only), and how many options get one.
  compoundFrames: number("compound", 120, 0, 600),
  compoundOptions: number("compound-options", 3, 1, 9),
  oneWorld: flag("one-world"),
  // A single level to play once with one life, by its id; "" for a whole game.
  level: option("level") ?? "",
  // ROM patches in use. Changing them in the window reloads the title screen with the patched ROM.
  patches: (process.env.ROM_PATCHES ?? "").split(",").map((name) => name.trim()).filter(Boolean),
};
// The levels that can be played alone: the courses, fortresses, airships and the like, in the order
// the game has them. Not the wandering enemies and the treasure ship, which have no place of their own.
const levelOrder = (id: string) => {
  const kind = id.slice(id.indexOf("-") + 1);
  return /^\d+$/.test(kind) ? Number(kind) : /airship|bowser/.test(kind) ? 99 : 50;
};
const levels = stages.filter((stage) => stage.category === "course" && !/bro|treasure-ship/.test(stage.id))
  .sort((a, b) => a.world - b.world || levelOrder(a.id) - levelOrder(b.id) || a.id.localeCompare(b.id))
  .map((stage) => {
    const kind = stage.id.slice(stage.id.indexOf("-") + 1);
    return { id: stage.id, name: /^\d+$/.test(kind) ? `World ${stage.world}-${kind}` : `World ${stage.world}: ${kind.replace(/-/g, " ")}` };
  });
if (settings.level && !levels.some((level) => level.id === settings.level))
  throw Error(`There is no level ${settings.level} to play alone. Try one of: ${levels.map((level) => level.id).join(", ")}.`);
/** The saved entrance of the level chosen to be played alone. */
async function levelEntrance() {
  const stage = stages.find((stage) => stage.id === settings.level)!;
  const failed = (await prepareEntrances(work, [stage])).get(stage.id);
  if (failed) throw Error(`Level ${stage.id} could not be entered: ${failed}`);
  return { world: stage.world, lives: null, oneWorld: false, startState: join(work, "entrances", stage.id + ".state"), maxVisits: 1 };
}
// The patches the window offers: those in patches/, and any given on the command line.
const patchFiles = () => {
  let found: string[] = [];
  try {
    found = readdirSync("patches").filter((name) => name.toLowerCase().endsWith(".ips")).sort().map((name) => "patches/" + name);
  } catch {}
  return [...new Set([...found, ...settings.patches])];
};
const panelSettings = () => ({ ...settings, patchFiles: patchFiles(), levels });
// With the window, the game waits at the title screen for the Start button
// and the server stays up for another game after a reset. --start begins at
// once and --once ends the process with the game.
const interactive = Boolean(watch) && !flag("start");
const wingFor = option("wing-for")?.split(",") ?? [];
const startItems = option("items")?.split(",").map(Number) ?? null;

// A Gary profile must be idle to play. Anything else at the address (Neuro herself) has no such check.
async function garyIdle(address: string) {
  let engine: any, games: any;
  try {
    const mcp = new URL("/mcp", address);
    mcp.protocol = mcp.protocol === "wss:" ? "https:" : "http:";
    const call = async (name: string) => {
      const reply = await fetch(mcp, { method: "POST", signal: AbortSignal.timeout(2000),
        headers: { "content-type": "application/json", accept: "application/json, text/event-stream" },
        body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/call", params: { name, arguments: {} } }) });
      const text = await reply.text();
      return JSON.parse(JSON.parse(text.split("\n").find((line) => line.startsWith("data:"))?.slice(5) ?? text).result.content[0].text);
    };
    engine = await call("list_engines");
    games = await call("list_games");
  } catch {
    return; // not a Gary profile
  }
  if (engine.busy || engine.muted || engine.autoAct || games.games?.length)
    throw Error("The Gary profile at that address must be idle and unmuted, with auto-act off and no other game connected.");
}
async function connect() {
  if (settings.player !== "sdk" || link) return;
  await garyIdle(settings.address);
  link = await openGaryLink({ url: settings.address });
  await link.context(introduction, true);
}

let abort = new AbortController(),
  pressStart: (() => void) | null = null,
  pressReset: (() => void) | null = null;
watch?.onControl((message) => {
  if (message.control === "start" && pressStart) {
    const lives = Number(message.lives), startWorld = Number(message.world), address = String(message.address ?? "").trim();
    if (!Number.isInteger(lives) || lives < 1 || lives > 99) return watch.controls({ error: "Starting lives must be from 1 to 99." });
    if (!Number.isInteger(startWorld) || startWorld < 1 || startWorld > 8) return watch.controls({ error: "Starting world must be from 1 to 8." });
    if (!["sdk", "mock"].includes(String(message.player))) return watch.controls({ error: "Choose who plays." });
    if (message.player === "sdk" && !/^wss?:\/\/\S+$/.test(address)) return watch.controls({ error: "The SDK address must start with ws:// or wss://." });
    const compound = Number(message.compoundFrames), chains = Number(message.compoundOptions), thinkMs = String(message.thinkMs ?? "0").trim() || "0";
    const level = String(message.level ?? "");
    if (level && !levels.some((entry) => entry.id === level)) return watch.controls({ error: "Choose one of the levels listed." });
    if (!Number.isInteger(compound) || compound < 0 || compound > 600)
      return watch.controls({ error: "The compound move length must be from 0 to 600 frames." });
    if (!Number.isInteger(chains) || chains < 1 || chains > 9) return watch.controls({ error: "Compound options must be from 1 to 9." });
    try {
      thinking = thinkTimes(thinkMs);
    } catch (error) {
      return watch.controls({ error: error.message });
    }
    Object.assign(settings, { lives, world: startWorld, player: message.player, address, thinkMs, compoundFrames: compound,
      compoundOptions: chains, oneWorld: Boolean(message.oneWorld), level });
    pressStart();
  } else if (message.control === "patches" && pressStart) {
    // Only at the title screen: the game is restarted on the patched ROM, back to the title screen.
    const chosen = Array.isArray(message.patches) ? message.patches.map(String) : [];
    const missing = chosen.find((name) => !patchFiles().includes(name) || !existsSync(name));
    if (missing) return watch.controls({ error: `The ROM patch ${missing} does not exist.` });
    settings.patches = chosen;
    if (chosen.length) process.env.ROM_PATCHES = chosen.join(",");
    else delete process.env.ROM_PATCHES;
    console.log(chosen.length ? `ROM patches: ${chosen.join(", ")}. Reloading the title screen.` : "No ROM patches. Reloading the title screen.");
    watch.controls({ ...panelSettings(), error: null });
    abort.abort();
    pressStart();
  } else if (message.control === "timing") {
    // Timing can be changed at any time, also while a game runs.
    const names = { speed: "The top speed", minSpeed: "The slowest speed", lowS: "The slow-down level", resumeS: "The resume level",
      maxS: "The buffer limit", holdS: "The hold before each life", autoPickBelowS: "The automatic-move level", autoPickUntilS: "The level that ends automatic moves" };
    const value = (key: string, min: number, max: number) => {
      const n = Number(message[key]), percent = key === "speed" || key === "minSpeed";
      const shown = (v: number) => (percent ? Math.round(v * 100) + "%" : v + " s");
      if (!Number.isFinite(n) || n < min || n > max) throw Error(`${names[key]} must be from ${shown(min)} to ${shown(max)}.`);
      return n;
    };
    try {
      const speed = value("speed", 0.05, 1), minSpeed = value("minSpeed", 0.02, 1);
      if (minSpeed > speed) throw Error("The slowest speed cannot be above the top speed.");
      const lowS = value("lowS", 0.1, 600), resumeS = value("resumeS", 0, 600), maxS = value("maxS", 2, 600);
      if (resumeS >= maxS || lowS > maxS) throw Error("The buffer limit must be above the other buffer levels.");
      if (!["off", "first", "random", "wait"].includes(String(message.autoPick))) throw Error("Choose what to do when the stream is about to pause.");
      const autoPickBelowS = value("autoPickBelowS", 0, 60), autoPickUntilS = value("autoPickUntilS", 0, 600);
      if (autoPickUntilS < autoPickBelowS) throw Error("The buffer level that ends automatic moves cannot be below the one that starts them.");
      watch.configure({ speed, minSpeed, lowS, resumeS, maxS, holdMs: value("holdS", 0, 60) * 1000 });
      Object.assign(pace, { autoPick: String(message.autoPick), autoPickBelowS, autoPickUntilS });
      watch.controls({ ...timingShown(), timingError: null });
    } catch (error) {
      watch.controls({ timingError: error.message });
    }
  } else if (message.control === "reset") {
    console.log("Full reset requested from the window.");
    abort.abort();
    link?.close();
    pressStart?.();
    pressReset?.();
  }
});
const pressed = (set: (resolve: (() => void) | null) => void) =>
  new Promise<void>((resolve) => set(() => (set(null), resolve())));

// Set when the game about to start is a single level: where it starts and how it is limited.
let single: Awaited<ReturnType<typeof levelEntrance>> | null = null;
async function waitForStart() {
  single = null;
  for (;;) {
    watch.controls({ state: "title", ...panelSettings(), ...timingShown() });
    await pressed((resolve) => (pressStart = resolve));
    if (abort.signal.aborted) return;
    let entrance: Awaited<ReturnType<typeof levelEntrance>> | null = null;
    try {
      watch.controls({ state: "connecting", ...settings, error: null });
      if (settings.level) entrance = await levelEntrance();
    } catch (error) {
      watch.controls({ error: error.message });
      continue;
    }
    try {
      await connect();
      single = entrance;
      break;
    } catch (error) {
      link?.close();
      link = null;
      watch.controls({ error: `Could not connect to the Neuro SDK at ${settings.address}: ${String(error.message).replace(/^Gary /, "")}.` });
    }
  }
  if (single) {
    watch.controls({ state: "running", ...settings, error: null });
    console.log(`Starting: ${settings.player === "mock" ? "the mock" : "the SDK at " + settings.address} plays level ${settings.level} once, with one life.`);
    return single;
  }
  watch.controls({ state: "running", ...settings, error: null });
  console.log(`Starting: ${settings.player === "mock" ? "the mock" : "the SDK at " + settings.address} plays, world ${settings.world}, ${settings.lives} lives` +
    `${settings.oneWorld ? ", this world only" : ""}; compound moves ${settings.compoundFrames ? settings.compoundFrames + " frames, " + settings.compoundOptions + " options" : "off"}.`);
  return { world: settings.world, lives: settings.lives, oneWorld: settings.oneWorld };
}

const cleanUp = () => {
  link?.close();
  watch?.close();
  // Best effort: on Windows a folder cannot go while a game host that is still shutting down sits in it.
  try {
    rmSync(work, { recursive: true, force: true, maxRetries: 20, retryDelay: 100 });
  } catch {}
};
process.once("SIGINT", () => (cleanUp(), process.exit(130)));
try {
  for (let game = 1; ; game++) {
    abort = new AbortController();
    pace.picked = 0;
    watch?.controls({ ...timingShown(), error: null, timingError: null });
    const started = performance.now();
    const playsMock = () => settings.player === "mock";
    try {
      if (!interactive) await connect();
      // Without the window there is no Start button: a level given on the command line is set up here.
      if (!interactive && settings.level) single = await levelEntrance();
      const result: any = await playCampaign({
        work: join(work, "game-" + game), watch, signal: abort.signal, world: !interactive && single ? single.world : settings.world, startItems,
        startState: (!interactive && single?.startState) || (option("start-state") ?? null),
        lives: !interactive && single ? null : interactive || option("lives") ? settings.lives : null,
        continueLives: option("continue-lives") ? number("continue-lives", 4, 1, 99) : null,
        waitForStart: interactive ? waitForStart : null,
        maxVisits: !interactive && single ? 1 : number("max-visits", 400, 1, 100000), oneWorld: settings.oneWorld,
        chooseMap: (turn) => (playsMock() ? mockMap(turn) : garyMap(turn)),
        playStage: (visit) => (playsMock() ? mockStage(visit) : garyStage(visit)),
        log(row) {
          journal({ game, ...row });
          if (row.stage) console.log(`Visit ${row.visit}: ${row.stage} ${row.won ? "cleared" : row.died ? "lost a life" : "left"} ` +
            `after ${row.decisions} decisions. World ${row.world}, lives ${row.lives}. ${row.outcome}`);
          else console.log(JSON.stringify(row));
        },
      });
      // A level played alone ends with how that one visit went.
      if (single && result.visits.length && !result.outcome.startsWith("Game cleared"))
        result.outcome = result.visits[0].won ? `Level ${settings.level} cleared.` : `Level ${settings.level} not cleared. ${result.visits[0].outcome}`;
      if (watch) {
        watch.update({ phase: "Finished", last: result.outcome });
        result.stream = await watch.finish();
        console.log(describeStream(result.stream));
      }
      result.wallSeconds = Math.round((performance.now() - started) / 1000);
      result.autoPicked = pace.picked;
      writeFileSync(join(out, game === 1 ? "result.json" : `result-${game}.json`), JSON.stringify(result, null, 2) + "\n");
      const cleared = result.visits.filter((v) => v.won).length;
      console.log(`${result.outcome} ${result.visits.length} visits, ${cleared} cleared, ${result.deaths} lives lost, ` +
        `${result.continues} continues${pace.picked ? `, ${pace.picked} decisions made automatically` : ""}. Ended in world ${result.world}. ${(result.frames / 60.0988 / 60).toFixed(1)} game minutes.`);
      watch?.controls({ state: "finished", error: null });
    } catch (error) {
      if (!abort.signal.aborted) {
        if (!interactive) throw error;
        console.error("The game stopped:", error?.stack ?? error);
        watch.update({ phase: "Stopped", last: String(error?.message ?? error) });
        watch.controls({ state: "finished", error: "The game stopped: " + (error?.message ?? error) });
      }
    } finally {
      link?.close();
      link = null;
    }
    if (!interactive || flag("once")) break;
    // The server stays up; Full reset brings the title screen back for another game.
    if (!abort.signal.aborted) await pressed((resolve) => (pressReset = resolve));
    watch.reset();
  }
} finally {
  cleanUp();
}
