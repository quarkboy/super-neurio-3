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
//     [--debug-turns=40-45] [--save-turn=40]
import { appendFileSync, copyFileSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { prepareEntrances } from "./campaign-entrances.ts";
import { stages } from "./campaign-stages.ts";
import { prepareSectors } from "./course-sectors.ts";
import { openEncounterHost } from "./encounter-host.ts";
import { numberedCourseMenu } from "./gary-course-menu.ts";
import { openVerifiedCourse } from "./verified-course.ts";

const args = process.argv.slice(2);
const known = ["world", "first", "lives", "seed", "stage", "max-turns", "samples", "out", "policy", "debug-turns", "save-turn", "save-goal"];
let savedGoal = false;
for (const arg of args)
  if (!new RegExp("^--(" + known.join("|") + ")=.+$").test(arg)) throw Error("Unknown option " + arg);
const option = (name: string) => args.find((a) => a.startsWith("--" + name + "="))?.split("=")[1];
const number = (name: string, fallback: number, min: number, max: number) => {
  const value = Number(option(name) ?? fallback);
  if (!Number.isFinite(value) || value < min || value > max) throw Error("Invalid --" + name);
  return value;
};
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
if (!selected.length) throw Error("No matching stage");

// Number 1 with probability `first`; the rest split between 2 and 3. A menu
// with fewer options gives the missing share to the highest number it has.
export function mockChoice(random: () => number, options: number, first: number) {
  const roll = random();
  if (options <= 1 || roll < first) return 1;
  if (options === 2) return 2;
  return roll < first + (1 - first) / 2 ? 2 : 3;
}
function mulberry32(state: number) {
  return () => {
    state = (state + 0x6d2b79f5) | 0;
    let t = Math.imul(state ^ (state >>> 15), 1 | state);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}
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

const runStarted = performance.now();
const entranceStarted = performance.now();
const entranceErrors = await prepareEntrances(work, selected);
const entranceMs = performance.now() - entranceStarted;
const records = [];
try {
  for (const [index, stage] of selected.entries()) {
    const random = mulberry32(seed * 1000 + inWorld.indexOf(stage));
    const started = performance.now();
    const record: Record<string, unknown> = { stage: stage.id, category: stage.category };
    const dir = join(work, stage.id);
    let live, probe, session;
    const turns = [];
    try {
      if (entranceErrors.has(stage.id)) throw Error(entranceErrors.get(stage.id));
      mkdirSync(join(dir, "run"), { recursive: true });
      mkdirSync(join(dir, "probe"));
      // MOCK_START=file starts every life from a saved state instead of the
      // stage entrance: a development aid for one section of a long course.
      copyFileSync(process.env.MOCK_START ?? join(work, "entrances", stage.id + ".state"), join(dir, "run/world1.state"));
      live = await openEncounterHost(dir, null, true, "deferred");
      probe = await openEncounterHost(join(dir, "probe"), null, true, "deferred", undefined, true);
      const entrance = await live.next({ op: "load", slot: "world1" });
      const topology = await prepareSectors(stage.id, live, entrance);
      session = await openVerifiedCourse(live, probe, stage,
        { attempts: lives, samples, budget: 24, searchMs: 1000, topology });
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
        const choice = policy === "random"
          ? 1 + Math.floor(random() * menu.ids.length)
          : mockChoice(random, menu.ids.length, first);
        const id = menu.ids[choice - 1];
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
      }
      const prep = turns.map((t) => t.prepMs).sort((a, b) => a - b);
      const sum = (values: number[]) => values.reduce((a, b) => a + b, 0);
      const frames = sum(turns.map((t) => t.frames));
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
} finally {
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
