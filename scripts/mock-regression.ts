// Quick regression check for the director: eight stages with the mock Gary,
// all at once, compared with a recorded baseline. Each stage exercises a
// different part of the planner. A full eight-world run stays the end-of-day
// check; this one takes about a minute.
//
//   npm run gary:regress            compare with the baseline
//   npm run gary:regress -- --update   record the current results as the baseline
import { spawn } from "node:child_process";
import { existsSync, mkdtempSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";

export const regressionStages = [
  ["1-1", "plain platforming and the end card"],
  ["2-fort-1", "fortress doors and Boom Boom"],
  ["3-4", "floorless water and swimming"],
  ["3-airship", "autoscroll and a Koopaling"],
  ["5-tower-up", "pipe rooms, an unused exit and the vine"],
  ["6-1", "enemies timed from the frame counter"],
  ["6-fort-3", "the rising Boo room"],
  ["8-pipe-8-48", "a map-pipe connector room"],
] as const;

const baselinePath = "tests/data/mock-regression-baseline.json";
const update = process.argv.includes("--update");
for (const arg of process.argv.slice(2)) if (arg !== "--update") throw Error("Unknown option " + arg);
mkdirSync("run", { recursive: true });
const out = mkdtempSync("run/mock-regress-");
const started = performance.now();

function run(stage: string) {
  return new Promise<Record<string, any>>((resolve) => {
    const dir = join(out, stage);
    const child = spawn(process.execPath, ["scripts/mock-gary-world.ts", "--world=" + stage.split("-")[0],
      "--stage=" + stage, "--lives=10", "--max-turns=600", "--out=" + dir], { stdio: ["ignore", "pipe", "pipe"] });
    let log = "";
    child.stdout.on("data", (chunk) => (log += chunk));
    child.stderr.on("data", (chunk) => (log += chunk));
    child.on("close", () => {
      writeFileSync(join(out, stage + ".log"), log);
      const file = join(dir, "summary.json");
      const row = existsSync(file) ? JSON.parse(readFileSync(file, "utf8")).stages[0] : null;
      resolve(row ?? { stage, won: false, outcome: "Runner produced no summary" });
    });
  });
}

const results = await Promise.all(regressionStages.map(([stage]) => run(stage)));
const current = Object.fromEntries(results.map((r) =>
  [r.stage, { won: Boolean(r.won), lives: r.livesUsed ?? 0, decisions: r.decisions ?? 0 }]));
const baseline = existsSync(baselinePath) ? JSON.parse(readFileSync(baselinePath, "utf8")) : {};
let failed = 0;
console.table(regressionStages.map(([stage, covers]) => {
  const now = current[stage], before = baseline[stage];
  // Clearing, and on which life, is the result. The decision count moves with
  // any planner change and is shown for information only.
  const verdict = !before ? "no baseline" : now.won !== before.won ? (now.won ? "now clears" : "REGRESSED")
    : now.won && now.lives > before.lives ? "more lives" : now.won && now.lives < before.lives ? "fewer lives" : "same";
  if (verdict === "REGRESSED" || verdict === "more lives") failed++;
  return { stage, covers, won: now.won, lives: now.lives, decisions: now.decisions,
    baseline: before ? `${before.won ? "won" : "lost"} L${before.lives}, ${before.decisions}` : "", verdict };
}));
console.log(`${((performance.now() - started) / 1000).toFixed(0)} s. Logs and turn records: ${out}`);
if (update) {
  writeFileSync(baselinePath, JSON.stringify(current, null, 2) + "\n");
  console.log("Baseline recorded in " + baselinePath);
} else if (failed) {
  console.log(failed + " stage(s) worse than the baseline.");
  process.exitCode = 1;
}
