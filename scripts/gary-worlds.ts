import { spawn } from "node:child_process";
import {
  createWriteStream,
  existsSync,
  mkdtempSync,
  readFileSync,
  writeFileSync,
  renameSync,
  mkdirSync,
} from "node:fs";
import { join } from "node:path";
import { stages } from "./campaign-stages.ts";
import { reportCampaign, routePolicyMatches } from "./report-gary-worlds.ts";
import { courseMenuRevision } from "./course-decision-menu.ts";
const args = process.argv.slice(2);
const option = (n) =>
  args.find((a) => a.startsWith("--" + n + "="))?.split("=")[1];
const out = option("out") ?? mkdtempSync("run/gary-worlds-1-3-");
mkdirSync(out, { recursive: true });
const logPath = join(out, "scorecard.json");
const records = existsSync(logPath)
  ? JSON.parse(readFileSync(logPath, "utf8"))
  : [];
const attempts = Number(option("attempts") ?? 1),
  max = Number(option("max-turns") ?? 400);
const modes = option("mode") ? [option("mode")] : ["full", "compact"];
// Older measurements remain available in the scorecard and their own archives.
const reusable = new Set();
for (const record of records) {
  if (!record.completed || !record.archive) continue;
  const path = join(record.archive, "result.json");
  if (!existsSync(path) || !existsSync(join(record.archive, "replay.html")))
    continue;
  const settings = JSON.parse(readFileSync(path, "utf8"));
  if (
    settings.menuRevision ===
      courseMenuRevision(record.stage, record.mode === "compact") &&
    settings.attemptLimit === attempts &&
    settings.decisionLimit === max
  ) {
    const key = record.stage + "/" + record.mode;
    if (routePolicyMatches(record, settings)) reusable.add(key);
    else reusable.delete(key);
  }
}
if (modes.some((m) => !["full", "compact"].includes(m)))
  throw Error("Unknown --mode");
const selected = stages
  .filter((s) => s.world <= 3 && (!option("stage") || s.id === option("stage")))
  .sort(
    (a, b) =>
      a.world - b.world ||
      Number(b.category === "course") - Number(a.category === "course") ||
      a.id.localeCompare(b.id, undefined, { numeric: true }),
  );
console.log("Campaign scorecard:", logPath, selected.length, "stages");
for (const [index, stage] of selected.entries()) {
  // Alternate which prompt goes first on a shared Gary profile.
  const orderedModes = index % 2 ? modes.toReversed() : modes;
  for (const mode of orderedModes) {
    if (reusable.has(stage.id + "/" + mode)) continue;
    const cmd = [
      "--env-file-if-exists=.env",
      "scripts/gary-course.ts",
      "--stage=" + stage.id,
      "--attempts=" + attempts,
      "--max-turns=" + max,
      // --stream=0.5 plays each stage through the buffered stream window instead.
      option("stream") ? "--stream=" + option("stream") : "--watch",
      ...(mode === "full" ? ["--full-context"] : []),
    ];
    const log = createWriteStream(join(out, stage.id + "-" + mode + ".log"), {
      flags: "a",
    });
    log.write(
      "\n" +
        new Date().toISOString() +
        " · menu revision " +
        courseMenuRevision(stage.id, mode === "compact") +
        "\n",
    );
    const child = spawn(process.execPath, cmd, {
      stdio: ["ignore", "pipe", "pipe"],
    });
    console.log("Playing", stage.id, mode);
    let startup = "";
    child.stdout.on("data", (data) => {
      log.write(data);
      if (startup.length < 16384) startup = (startup + data).slice(0, 16384);
    });
    child.stderr.pipe(log, { end: false });
    const code = await new Promise((resolve, reject) => {
      child.once("error", reject);
      child.once("close", resolve);
    });
    log.end();
    const archive = /Gary decision log: (.+)\/turns.jsonl/.exec(startup)?.[1];
    const read = (name) => readFileSync(join(archive, name), "utf8");
    const result =
      archive && existsSync(join(archive, "result.json"))
        ? JSON.parse(read("result.json"))
        : null;
    const turns =
      archive && existsSync(join(archive, "turns.jsonl"))
        ? read("turns.jsonl")
            .trim()
            .split("\n")
            .filter(Boolean)
            .map((line) => JSON.parse(line))
        : [];
    const values = turns
      .map((t) => t.menuWallMs)
      .filter(Number.isFinite)
      .sort((a, b) => a - b);
    const mean = (a) =>
      a.length ? a.reduce((n, v) => n + v, 0) / a.length : null;
    const stat = (a) => ({
      count: a.length,
      mean: mean(a),
      max: a.length ? Math.max(...a) : null,
      over200: a.filter((v) => v > 200).length,
    });
    const record = {
      stage: stage.id,
      menuRevision: result?.menuRevision,
      category: stage.category,
      mode,
      archive,
      completed: code === 0,
      terminal: code === 0 && !result?.outcome?.includes("limit reached"),
      won: result?.won ?? false,
      outcome: result?.outcome ?? "Runner error",
      turns: turns.length,
      menuMs: stat(values),
      hits: stat(
        turns.filter((t) => t.prefetchRank > 0).map((t) => t.menuWallMs),
      ),
      misses: stat(
        turns.filter((t) => t.prefetchRank === 0).map((t) => t.menuWallMs),
      ),
      maxOptions: Math.max(0, ...turns.map((t) => t.offered)),
      meanPromptChars: mean(turns.map((t) => t.prompt.length)),
      meanReplyMs: mean(turns.map((t) => t.elapsedMs)),
    };
    records.push(record);
    writeFileSync(logPath + ".tmp", JSON.stringify(records, null, 2) + "\n");
    renameSync(logPath + ".tmp", logPath);
    reportCampaign(out);
    console.log(JSON.stringify(record));
    if (
      records.slice(-3).length === 3 &&
      records.slice(-3).every((r) => !r.completed)
    )
      throw Error("Three consecutive runs failed to execute; see " + out);
  }
}
