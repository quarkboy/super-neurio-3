// Play every stage of one world with a mock Gary instead of a model.
// The mock picks menu number 1 with probability --first, and numbers 2 and 3
// with the remaining probability split evenly. Each stage starts from its own
// map entrance and gets --lives lives in one session, so what the director
// learned on an earlier life carries to the next. Runs headless with no
// viewer and no replay rendering, and records how long everything takes.
//
// With --policy=random it instead picks uniformly among every option offered.
//
//   npm run gary:mock -- --world=1 --first=0.9 --lives=10 [--seed=1]
//     [--policy=random] [--stage=1-4] [--max-turns=2000] [--samples=8] [--out=run/dir]
//     [--debug-turns=40-45] [--save-turn=40] [--save-inputs=1] [--compound=120]
//     [--compound-budget=3000  ms a compound move may take to play ahead, as the continuous game allows]
//
// --stream=0.5 opens the buffered stream window at that playback speed, and
// --think-ms=1500-4000 makes the mock take that long over each decision, as a
// model would. The stream's other settings, with their defaults:
//   --stream-low=4       playback seconds buffered below which playback slows
//   --stream-floor=0.5   slowest playback, as a share of the set speed
//   --stream-slew=0.15   most the speed may change per second, as a share of the set speed
//   --stream-resume=2    playback seconds needed to start again after a stall
//   --stream-max=20      playback seconds buffered at which the game waits
//   --stream-hold-ms=2500  how long each life's first picture is held
//   --stream-port=4183   --stream-wait=1 (start when the page opens)
import { appendFileSync, copyFileSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { prepareEntrances } from "../lib/campaign/entrances.ts";
import { stageAt } from "../lib/campaign/map.ts";
import { mockChoice, mulberry32 } from "../lib/campaign/mock-choice.ts";
import { stages } from "../lib/campaign/stages.ts";
import { openCompoundCourse } from "../lib/course/compound-course.ts";
import { numberedCourseMenu } from "../lib/course/course-menu.ts";
import { openEncounterHost } from "../lib/emulator/host.ts";
import { prepareSectors } from "../lib/planner/course-sectors.ts";
import { numberOption as number, option } from "../lib/shared/cli.ts";
import { cart } from "../lib/smb3/memory.ts";
import { describeStream, menuPaths, openStreamWatch } from "../lib/stream/watch.ts";

const args = process.argv.slice(2);
const known = ["world", "first", "lives", "seed", "stage", "max-turns", "samples", "out", "policy", "debug-turns", "save-turn", "save-goal", "save-inputs", "compound", "compound-budget",
  "stream", "think-ms", "stream-port", "stream-hold-ms", "stream-max", "stream-low", "stream-floor", "stream-resume", "stream-wait", "stream-slew", "think-scale"];
let savedGoal = false;
for (const arg of args)
  if (!new RegExp("^--(" + known.join("|") + ")=.+$").test(arg)) throw Error("Unknown option " + arg);
const world = number("world", 1, 1, 8),
  first = number("first", 0.9, 0, 1),
  lives = number("lives", 10, 1, 99),
  seed = number("seed", 1, 0, 2 ** 31),
  maxTurns = number("max-turns", 2000, 1, 100000),
  samples = number("samples", 8, 2, 16);
// --debug-turns=40-45 writes each of those menus, with a tile map around Mario, to <stage>.debug.txt.
const [debugFrom, debugTo] = (option("debug-turns") ?? "").split("-").map(Number);
function describe(view, menu, packet) {
  const r = Buffer.from(packet.ram, "base64"), c = Buffer.from(packet.cart, "base64");
  const lines = [`=== turn ${view.turn} life ${view.attempt} room ${view.roomKey}`,
    `from ${JSON.stringify(view.from)} tileset ${r[0x70a]} vertical ${r[0x3ef]} timer ${r[0x5ee]}${r[0x5ef]}${r[0x5f0]} suit ${r[0xed]}`,
    `scroll: enable ${r[0x580]} mode ${c[0x1a01]} section ${c[0x1a04]} hvel ${c[0x1a05]} vvel ${c[0x1a08]} loop ${c[0x1a0e]} cameraX ${r[0xfd] + 256 * r[0x12]} cameraY ${r[0xfc]}`,
    `level goal: ${view.aim}`, `screen goal: ${view.screenGoal}`, `short goal: ${JSON.stringify(view.shortGoal)}`,
    `recommended: ${view.recommended} source: ${view.preparationSource} noSuggestion: ${!!view.noSuggestion}`];
  for (const [n, text] of Object.entries(menu.orders)) {
    const id = menu.ids[Number(n) - 1], k = view.considered?.[id];
    lines.push(`  ${n}. [${id}] ${text}` + (k ? `  {${k.category ?? ""} ${k.goalRating ?? ""}}` : ""));
  }
  const offered = new Set(menu.ids);
  for (const [id, k] of Object.entries<any>(view.considered ?? {})) if (!offered.has(id))
    lines.push(`  -- [${id}] ${k.kind ?? ""} → ${k.end ? `(${k.end.x},${k.end.feet})` : "?"} {${k.category ?? ""} ${k.goalRating ?? ""}}` +
      (k.neutralDeath ? ` neutralDeath ${k.neutralDeath}` : "") + (k.omitted ? ` omitted: ${k.omitted}` : ""));
  const actors = [];
  for (let i = 0; i < 5; i++) if (r[0x661 + i])
    actors.push(`slot${i} id ${r[0x671 + i].toString(16)} state ${r[0x661 + i]} at (${r[0x91 + i] + 256 * r[0x76 + i]},${r[0xa3 + i] + 256 * r.readInt8(0x88 + i)})`);
  lines.push("actors: " + actors.join("; "));
  if (!r[0x3ef]) {
    const px = r[0x90] + 256 * r[0x75] + 8, feet = r[0xa2] + 256 * r.readInt8(0x87) + 32;
    const col0 = Math.max(0, Math.floor(px / 16) - 14), mcol = Math.floor(px / 16), mrow = Math.floor((feet - 1) / 16);
    lines.push(`tiles from column ${col0} (x ${col0 * 16}); M is Mario; # solid, = platform top, other tiles in hex`);
    for (let row = 0; row < 27; row++) {
      let text = String(row * 16).padStart(4) + " ";
      for (let col = col0; col < col0 + 44; col++) {
        const t = c[(col >> 4) * 432 + row * 16 + (col & 15)], q = t >> 6;
        text += col === mcol && row === mrow ? "M " : process.env.MOCK_RAW_TILES ? t.toString(16).padStart(2, "0") :
          t >= c[0x1e98 + q] ? "##" : t >= c[0x1e94 + q] ? "==" :
          [0x80, 0x00, 0x40, 0xc0].includes(t) || t === c[0] ? ". " : t.toString(16).padStart(2, "0");
      }
      lines.push(text);
    }
  }
  return lines.join("\n") + "\n";
}
const policy = option("policy") ?? "first";
if (!["first", "random"].includes(policy)) throw Error("Invalid --policy");
const inWorld = stages
  .filter((s) => s.world === world)
  .sort((a, b) =>
    Number(b.category === "course") - Number(a.category === "course") ||
    a.id.localeCompare(b.id, undefined, { numeric: true }));
// A stage's random stream depends on its place in the whole world, so a
// single-stage run repeats what the full-world run did.
const selected = inWorld.filter((s) => !option("stage") || s.id === option("stage"));
// With MOCK_START, a place that takes over a wandering enemy's spot (3-n-spade, say) is read from the saved state.
const fromState = process.env.MOCK_START && !selected.length && /-(n-spade|white-house|treasure-ship)$/.test(option("stage") ?? "");
if (fromState) selected.push({ ...stages.find((s) => s.id.endsWith(option("stage")!.replace(/^\d-/, "")))!, id: option("stage")!, world });
if (!selected.length) throw Error("No matching stage");

const percentile = (sorted: number[], p: number) =>
  sorted.length ? sorted[Math.min(sorted.length - 1, Math.ceil(sorted.length * p) - 1)] : null;
const round = (value: number | null) => (value === null ? null : Math.round(value));

mkdirSync("run", { recursive: true });
const out = option("out") ?? mkdtempSync(`run/mock-gary-world${world}-`);
mkdirSync(out, { recursive: true });
const work = mkdtempSync(join(tmpdir(), "mock-gary-"));
const settings = { world, policy, first: policy === "first" ? first : null, lives, seed, maxTurns, samples, mode: "verified",
  logicCore: process.env.NES_PREDICTION_LOGIC_CORE ?? "1", stages: selected.map((s) => s.id) };
writeFileSync(join(out, "settings.json"), JSON.stringify(settings, null, 2) + "\n");
console.log("Mock Gary results:", out);
// --think-ms=1500-4000 draws each delay from that range; --think-ms=FILE draws
// from the reply times recorded in a real run's turns.jsonl.
const thinkOption = option("think-ms") ?? "0";
const recordedReplies = /^[\d.]+(-[\d.]+)?$/.test(thinkOption) ? null
  : readFileSync(thinkOption, "utf8").trim().split("\n").map((line) => JSON.parse(line).elapsedMs).filter(Number.isFinite);
// --think-scale=0.4 multiplies every delay, to stand in for a faster or slower model.
const thinkScale = number("think-scale", 1, 0, 100);
const [thinkLow, thinkHigh = thinkLow] = recordedReplies ? [0] : thinkOption.split("-").map(Number);
const watch = option("stream") ? await openStreamWatch({
  speed: number("stream", 0.5, 0.05, 4), port: number("stream-port", 4183, 0, 65535),
  holdMs: number("stream-hold-ms", 2500, 0, 60000), maxS: number("stream-max", 20, 2, 600),
  lowS: number("stream-low", 4, 0.1, 600), floor: number("stream-floor", 0.5, 0.05, 1),
  resumeS: number("stream-resume", 2, 0, 600), slewPerS: number("stream-slew", 0.15, 0.001, 100), log: join(out, "stream.jsonl") }) : null;
if (watch && option("stream-wait")) await watch.waitForViewer();

const runStarted = performance.now();
const entranceStarted = performance.now();
const entranceErrors = fromState ? new Map<string, string>() : await prepareEntrances(work, selected);
const entranceMs = performance.now() - entranceStarted;
const records = [];
try {
  for (let [index, stage] of selected.entries()) {
    const random = mulberry32(seed * 1000 + inWorld.indexOf(stage));
    const started = performance.now();
    const record: Record<string, unknown> = { stage: stage.id, category: stage.category };
    const dir = join(work, stage.id);
    let live: any, probe: any, session: any;
    const turns = [];
    try {
      if (entranceErrors.has(stage.id)) throw Error(entranceErrors.get(stage.id));
      mkdirSync(join(dir, "run"), { recursive: true });
      mkdirSync(join(dir, "probe"));
      // MOCK_START=file starts every life from a saved state instead of the
      // stage entrance: a development aid for one section of a long course.
      copyFileSync(process.env.MOCK_START ?? join(work, "entrances", stage.id + ".state"), join(dir, "run/world1.state"));
      live = await openEncounterHost(dir, true, "deferred");
      if (watch) {
        watch.update({ stage: stage.id, phase: "Preparing " + stage.id, turn: null, orders: {}, choice: null, last: "" });
        live = watch.wrap(live);
      }
      probe = await openEncounterHost(join(dir, "probe"), true, "deferred", undefined, true);
      let entrance = await live.next({ op: "load", slot: "world1" });
      // MOCK_FORM=3 starts every life in that form (1 big, 2 fire, 3 raccoon, ...): a development aid
      // for a place that only gives trouble to a Mario who is not small.
      if (process.env.MOCK_FORM) {
        for (const address of [0xed, 0x746]) await live.next({ op: "dev_poke", address, value: Number(process.env.MOCK_FORM) });
        await live.next({ op: "save", slot: "world1" });
        entrance = await live.next({ op: "load", slot: "world1" });
      }
      if (fromState) {
        const cart = Buffer.from(entrance.cart, "base64");
        stage = stageAt(world, cart[0x1978], cart[0x197a], cart[0x1976], cart) ?? stage;
      }
      const topology = await prepareSectors(stage.id, live, entrance);
      // --compound=120 makes the top options compound moves of about that many frames, as the continuous game does.
      session = await openCompoundCourse(live, probe, stage,
        { attempts: lives, samples, budget: 24, searchMs: 1000, topology },
        { work: dir, targetFrames: Number(option("compound") ?? 0), budgetMs: Number(option("compound-budget") ?? Infinity) });
      const setupMs = performance.now() - started;
      while (!session.finished && session.history.length < maxTurns) {
        const prepareStarted = performance.now();
        const view = await session.view();
        const menu = numberedCourseMenu(view, lives);
        const prepMs = performance.now() - prepareStarted;
        // --save-turn=N keeps the live state before turn N as <stage>.turnN.state.
        // --save-goal=TEXT keeps the state at the first turn whose goal mentions TEXT.
        if (option("save-goal") && !savedGoal && String(view.screenGoal ?? view.courseContext ?? "").includes(option("save-goal"))) {
          savedGoal = true;
          await live.next({ op: "save", slot: "practice" });
          copyFileSync(join(dir, "run/practice.state"), join(out, `${stage.id}.goal.state`));
        }
        if (view.turn === Number(option("save-turn"))) {
          await live.next({ op: "save", slot: "practice" });
          copyFileSync(join(dir, "run/practice.state"), join(out, `${stage.id}.turn${view.turn}.state`));
        }
        if (view.turn >= debugFrom && view.turn <= debugTo)
          appendFileSync(join(out, stage.id + ".debug.txt"), describe(view, menu, session.packet));
        // MOCK_CHOICES=1,1,2 makes the first decisions these option numbers: a development aid for reproducing a recorded visit.
        const scripted = Number(process.env.MOCK_CHOICES?.split(",")[turns.length]);
        const choice = scripted >= 1 && scripted <= menu.ids.length ? scripted : policy === "random"
          ? 1 + Math.floor(random() * menu.choices)
          : mockChoice(random, menu.choices, first);
        const id = menu.ids[choice - 1];
        const shownMenu = { turn: view.turn, goal: view.screenGoal, goalRoom: view.roomKey, shortGoal: view.shortGoal,
          levelGoal: view.aim, roomGoal: view.roomGoal, hint: menu.hint ?? null, suggested: menu.suggested ?? null,
          orders: menu.orders, menuWallMs: prepMs, paths: menuPaths(view, menu) };
        watch?.update({ phase: "Gary is deciding", ...shownMenu, choice: null, replyMs: null });
        const thinkMs = thinkScale * (recordedReplies ? recordedReplies[Math.floor(Math.random() * recordedReplies.length)]
          : thinkLow + Math.random() * (thinkHigh - thinkLow));
        if (thinkMs > 0) await delay(thinkMs);
        watch?.update({ phase: "Playing", choice: String(choice), replyMs: thinkMs,
          last: "Gary chose " + choice + " · " + menu.orders[choice] });
        const playStarted = performance.now();
        const row = await session.takeTurn(id, view, {
          selectedNumber: choice, suggestedNumber: menu.suggested, menuIds: menu.ids,
          numberedOrders: menu.orders, prompt: menu.observation, menuWallMs: prepMs, elapsedMs: 0,
        });
        const turn = { turn: row.turn, attempt: row.attempt, choice, suggested: menu.suggested ?? null,
          offered: menu.ids.length, order: id, text: menu.orders[choice], goal: view.screenGoal,
          from: row.from && { x: row.from.x, feet: row.from.feet }, prepMs,
          playMs: performance.now() - playStarted, frames: row.inputs?.length ?? 0,
          source: view.preparationSource, died: Boolean(row.respawned), outcome: row.outcome };
        turns.push(turn);
        appendFileSync(join(out, stage.id + ".turns.jsonl"), JSON.stringify(turn) + "\n");
        // --save-inputs=1 keeps the buttons of every frame played, a line per decision, as <stage>.inputs.jsonl.
        if (option("save-inputs")) appendFileSync(join(out, stage.id + ".inputs.jsonl"), JSON.stringify(row.inputs ?? []) + "\n");
      }
      const prep = turns.map((t) => t.prepMs).sort((a, b) => a - b);
      const sum = (values: number[]) => values.reduce((a, b) => a + b, 0);
      const frames = sum(turns.map((t) => t.frames));
      watch?.update({ phase: session.won ? "Cleared" : "Finished", last: session.outcome || "Decision limit reached." });
      Object.assign(record, {
        won: session.won,
        outcome: session.outcome || "Decision limit reached.",
        livesUsed: turns.at(-1)?.attempt ?? 0,
        // A lost final life ends the session without a respawn.
        deaths: turns.filter((t) => t.died).length + Number(/Final attempt/.test(session.outcome)),
        decisions: turns.length,
        choices: Array.from({ length: Math.max(3, ...turns.map((t) => t.choice)) },
          (_, n) => turns.filter((t) => t.choice === n + 1).length),
        meanOffered: Number((sum(turns.map((t) => t.offered)) / Math.max(1, turns.length)).toFixed(1)),
        choseSuggestion: turns.filter((t) => t.choice === t.suggested).length,
        suggestionWasFirst: turns.filter((t) => t.suggested === 1).length,
        noSuggestion: turns.filter((t) => t.suggested === null).length,
        setupMs: round(setupMs),
        prepMs: { total: round(sum(prep)), median: round(percentile(prep, 0.5)),
          p95: round(percentile(prep, 0.95)), max: round(prep.at(-1) ?? null) },
        playMs: round(sum(turns.map((t) => t.playMs))),
        gameFrames: frames,
        gameSeconds: Number((frames / 60.0988).toFixed(1)),
      });
    } catch (error) {
      if (process.env.COURSE_DEBUG) console.error("RUNNER ERROR STACK", error?.stack ?? error);
      Object.assign(record, { won: false, outcome: "Runner error: " + (error?.message ?? error),
        decisions: turns.length, livesUsed: turns.at(-1)?.attempt ?? 0 });
    } finally {
      session?.close?.();
      probe?.close();
      live?.close();
    }
    record.wallMs = round(performance.now() - started);
    records.push(record);
    const summary = { ...settings, entranceMs: round(entranceMs),
      totalWallMs: round(performance.now() - runStarted), stages: records };
    writeFileSync(join(out, "summary.json"), JSON.stringify(summary, null, 2) + "\n");
    console.log(`${stage.id}: ${record.won ? "cleared" : "NOT cleared"} on life ${record.livesUsed}, ` +
      `${record.decisions} decisions, ${(Number(record.wallMs) / 1000).toFixed(1)} s. ${record.outcome}`);
  }
  if (watch) {
    const stream = await watch.finish();
    writeFileSync(join(out, "stream.json"), JSON.stringify(stream, null, 2) + "\n");
    console.log(describeStream(stream));
  }
} finally {
  watch?.close();
  rmSync(work, { recursive: true, force: true });
}
console.table(records.map((r: any) => ({
  stage: r.stage, won: r.won, lives: r.livesUsed, decisions: r.decisions,
  "wall s": (r.wallMs / 1000).toFixed(1), "prep s": r.prepMs ? (r.prepMs.total / 1000).toFixed(1) : "",
  "median ms": r.prepMs?.median ?? "", "p95 ms": r.prepMs?.p95 ?? "", "max ms": r.prepMs?.max ?? "",
  "play s": r.playMs != null ? (r.playMs / 1000).toFixed(1) : "", "game s": r.gameSeconds ?? "",
})));
const cleared = records.filter((r: any) => r.won);
console.log(`${cleared.length} of ${records.length} stages cleared, ` +
  `${cleared.filter((r: any) => r.livesUsed === 1).length} on the first life. ` +
  `Total ${((performance.now() - runStarted) / 1000).toFixed(1)} s including ${(entranceMs / 1000).toFixed(1)} s preparing entrances.`);
console.log(join(out, "summary.json"));
