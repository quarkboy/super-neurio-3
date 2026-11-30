import { fork } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, renameSync, rmSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { stages } from "./campaign-stages.ts";
import { prepareEntrances } from "./campaign-entrances.ts";
import { replayStage, runTrial } from "./campaign-trial.ts";
import { openEncounterHost } from "./encounter-host.ts";
import { roomSearchBudget } from "./search-stage.ts";

const args = process.argv.slice(2);
if (args.includes("--help")) {
  console.log([
    "npm run campaign:search -- [--stages=1-1,2-pyramid] [--category=course|transit|bonus]",
    "  --budget=N  Rehearsal expansions per target (default 128 for surveys, 4800 for one stage)",
    "  --total=N   Maximum expansions for the stage (default 3 times the target budget)",
    "  --jobs=N    Concurrent stage trials (default 4)",
    "  --entrances=DIR  Reuse previously prepared entrance states",
    "  --survey-explorer  Use the earlier card/portal policy with working map exits",
    "  --original-explorer  Use the original card/portal policy and original map exits",
    "  --verify=PATH  Replay a run archive or a portable JSON collection of winning inputs",
  ].join("\n"));
  process.exit(0);
}
for (const arg of args) {
  if (!/^--(stages|category|budget|total|jobs|entrances|verify|worker|out)=.+$/.test(arg) &&
      !["--original-explorer", "--survey-explorer", "--paired-exits"].includes(arg)) throw Error("Unrecognized option " + arg);
}
const option = (key: string) => args.find(a => a.startsWith("--" + key + "="))?.split("=").slice(1).join("=");
function positive(key: string, fallback: number) {
  const v = Number(option(key) ?? fallback);
  if (!Number.isSafeInteger(v) || v <= 0) throw Error("Invalid --" + key);
  return v;
}
const ids = option("stages")?.split(",");
const budget = positive("budget", ids?.length === 1 ? roomSearchBudget : 128);
const total = positive("total", 3 * budget);
if (ids?.some(id => !stages.some(s => s.id === id))) throw Error("Unrecognized stage in --stages");
const category = option("category");
if (category && !["course", "transit", "bonus"].includes(category)) throw Error("Invalid --category");
const selected = stages.filter(s => (!ids || ids.includes(s.id)) && (!category || s.category === category));
if (!selected.length) throw Error("No stages match the selection");
const worker = option("worker");
const pairedExits = worker ? args.includes("--paired-exits") : !args.includes("--original-explorer");
const enhanced = pairedExits && !args.includes("--survey-explorer");
if (option("verify")) {
  const archive = option("verify")!;
  const packed = statSync(archive).isFile();
  const records = packed ? new Map(JSON.parse(readFileSync(archive, "utf8")).map(r => [r.id, r] as const)) : null;
  const config = packed ? {} : JSON.parse(readFileSync(join(archive, "settings.json"), "utf8"));
  const dir = mkdtempSync(join(tmpdir(), "campaign-verify-")), host = await openEncounterHost(dir);
  let count = 0;
  try {
    const fixtures = selected.filter(s => records ? records.has(s.id) : config.stages.includes(s.id));
    const entrances = option("entrances") ?? config.entrances ?? join(dir, "entrances");
    if (packed && !option("entrances")) {
      const failures = await prepareEntrances(dir, fixtures);
      if (failures.size) throw Error("Failed to regenerate entrances: " + JSON.stringify([...failures]));
    }
    for (const stage of fixtures) {
      const result = records ? records.get(stage.id) : JSON.parse(readFileSync(join(archive, stage.id + ".json"), "utf8"));
      if (!records && result.status !== "verified") continue;
      await replayStage(host, stage, join(entrances, stage.id + ".state"), result);
      console.log(stage.id, result.reason, result.frames);
      count++;
    }
    console.log("Independently replayed", count, "clears");
  } finally { host.close(); rmSync(dir, { recursive: true, force: true }); }
} else if (worker) {
  const s = stages.find(s => s.id === worker)!;
  const result = await runTrial(s, join(option("entrances")!, s.id + ".state"), budget, total, pairedExits, enhanced);
  const path = join(option("out")!, s.id + ".json");
  writeFileSync(path + ".tmp", JSON.stringify(result));
  renameSync(path + ".tmp", path);
} else {
  mkdirSync("run", { recursive: true });
  const out = mkdtempSync("run/explorer-campaign-");
  const entrances = option("entrances") ?? join(out, "entrances");
  console.log("Archive", out);
  let errors = {};
  if (!option("entrances")) errors = Object.fromEntries(await prepareEntrances(out, selected));
  writeFileSync(join(out, "settings.json"), JSON.stringify({ budget, total, pairedExits, enhanced, stages: selected.map(s => s.id), entrances }, null, 2));
  let cursor = 0;
  async function dispatch() {
    while (cursor < selected.length) {
      const stage = selected[cursor++];
      const file = join(out, stage.id + ".json");
      if (existsSync(join(entrances, stage.id + ".state"))) {
        const code = await new Promise<number | null>((done, reject) => {
          const child = fork(fileURLToPath(import.meta.url), ["--worker=" + stage.id, "--out=" + resolve(out),
            "--entrances=" + resolve(entrances), "--budget=" + budget, "--total=" + total,
            ...(pairedExits ? ["--paired-exits"] : []), ...(!enhanced ? ["--survey-explorer"] : [])],
            { stdio: ["ignore", "ignore", "inherit", "ipc"] });
          child.on("error", reject); child.on("exit", done);
        });
        if (code !== 0 || !existsSync(file)) writeFileSync(file, JSON.stringify({ id: stage.id, status: "worker-error", reason: "exit " + code }));
      } else writeFileSync(file, JSON.stringify({ id: stage.id, status: "entrance-error", reason: errors[stage.id] ?? "missing fixture" }));
      console.log(stage.id, JSON.parse(readFileSync(file, "utf8")).status);
    }
  }
  await Promise.all(Array.from({ length: Math.min(positive("jobs", 4), selected.length) }, dispatch));
  const results = selected.map(stage => {
    const { inputs, searches, decisions, ...row } = JSON.parse(readFileSync(join(out, stage.id + ".json"), "utf8"));
    return { ...row, expanded: searches?.reduce((n, s) => n+s.expanded, 0) ?? 0 };
  });
  writeFileSync(join(out, "results.json"), JSON.stringify(results, null, 2));
  console.log("Finished", results.length, "stage trials", out);
}
