import assert from "node:assert/strict";
import { existsSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { stages } from "./campaign-stages.ts";

// First argument is the complete survey. Additional archives may repair a
// failed fixture, use a higher search budget, or test a newer explorer.
const dirs = process.argv.slice(2);
if (!dirs.length) throw Error("Usage: node scripts/campaign-scorecard.ts SURVEY [RETEST ...]");
const read = (path: string) => JSON.parse(readFileSync(path, "utf8"));
const settings = dirs.map(dir => read(join(dir, "settings.json")));
assert.equal(settings[0].stages.length, stages.length, "A complete initial survey is required");
const rows = stages.map(stage => {
  const attempts = dirs.flatMap((dir, i) => {
    if (!settings[i].stages.includes(stage.id)) return [];
    const file = join(dir, stage.id + ".json");
    assert.ok(existsSync(file), "Missing trial " + file);
    const r = read(file);
    assert.equal(r.id, stage.id);
    // Early survey workers labeled a final unsuccessful batch before
    // accounting for that batch's expansions. The log records every node.
    if (r.status === "route-not-found" && r.searches.reduce((n,s) => n + s.expanded, 0) >= r.totalBudget)
      r.status = "stage-search-budget";
    return [{ dir, file, r }];
  });
  const valid = attempts.filter(a => a.r.startHash && !a.r.status.endsWith("error"));
  const base = valid.find(a => a.r.budget === settings[0].budget && !a.r.pairedExits);
  assert.ok(base, "Missing original explorer result for " + stage.id);
  assert.ok(valid.every(a => a.r.startHash === base.r.startHash), "Entrance changed: " + stage.id);
  const verified = valid.filter(a => a.r.status === "verified");
  const best = (verified.length ? verified : valid).reduce((a,b) =>
    b.r.budget >= a.r.budget ? b : a);
  return { stage, base, best, attempts };
});
const out = mkdtempSync("run/campaign-scorecard-");
const put = (file: string, data) => writeFileSync(join(out, file), JSON.stringify(data, null, 2));
put("settings.json", { stages: stages.map(s => s.id), entrances: settings.at(-1).entrances });
put("attempts.json", rows.map(({ stage, base, best, attempts }) => ({
  id: stage.id, category: stage.category, baseline: base.dir, selected: best.dir,
  trials: attempts.map(({ dir, r }) => ({ dir, status: r.status, budget: r.budget, total: r.totalBudget })),
})));
for (const { stage, best } of rows) writeFileSync(join(out, stage.id + ".json"), JSON.stringify(best.r));
const replays = rows.filter(({best}) => best.r.status === "verified").map(({best}) => {
  const { id, reason, frames, inputs, startHash, endHash } = best.r;
  return { id, reason, frames, startHash, endHash, inputs };
});
writeFileSync(join(out, "replays.json"), "[\n" + replays.map(r => JSON.stringify(r)).join(",\n") + "\n]\n");
const wins = (group: typeof rows, field: "best" | "base" = "best") =>
  group.filter(row => row[field].r.status === "verified").length;
const fraction = (group: typeof rows) => wins(group) + "/" + group.length;
const numbered = rows.filter(row => /^\d-\d+$/.test(row.stage.id));
const labels = { verified: "Cleared", "no-target": "No target", "route-not-found": "No route",
  "vertical-room": "Vertical room", "stage-search-budget": "Stage budget",
  "live-budget": "Live budget", "unverified-return": "Unscored return", "transition-timeout": "Transition timeout", death: "Death" };
const result = (r) => labels[r.status] ?? r.status;
const lines = [
  "# Paused explorer results across all eight worlds", "",
  "The explorer cleared **" + fraction(rows.filter(r => r.stage.category === "course")) +
    " play-course entrances**, including **" + fraction(numbered) + " numbered levels**. " +
    "It traversed **" + fraction(rows.filter(r => r.stage.category === "transit")) +
    " map-pipe entrances** and earned prizes at **" + fraction(rows.filter(r => r.stage.category === "bonus")) +
    " optional bonus entrances**. Every credited outcome was replayed from its entrance and matched the ending RAM and cartridge hash.", "",
  "## Results by world", "",
  "| World | Play courses | Numbered subset | Map pipe directions | Optional bonuses | Original survey clears | Numbered levels still open |",
  "| --- | ---: | ---: | ---: | ---: | ---: | --- |",
];
for (let world = 1; world <= 8; world++) {
  const group = rows.filter(r => r.stage.world === world);
  const category = name => fraction(group.filter(r => r.stage.category === name));
  lines.push("| " + [world, category("course"), fraction(numbered.filter(r => r.stage.world === world)),
    category("transit"), category("bonus"), wins(group, "base") + "/" + group.length,
    numbered.filter(r => r.stage.world === world && r.best.r.status !== "verified").map(r => r.stage.id).join(", ") || "None"].join(" | ") + " |");
}
lines.push("", "## What each trial measures", "",
  "Each fixture starts Small Mario with four lives and an empty card tray at a retail US PRG1 entrance. The explorer chooses its own maneuvers using a private emulator for search. The live emulator runs ordinary controller inputs, pauses between decisions and gets one life per attempt. The model and any stored winning route are absent from decision making. The world map selects the starting encounter. The shared treasure ship and N-Spade game appear once, white houses once per eligible world, and roaming enemies at their initial map slots. Conditional bonus objects are placed directly for the test. Their unlock conditions, the Warp Zone selector, multiplayer and a continuous campaign fall outside this score.", "",
  "The original survey allowed 128 node expansions per target and 384 per stage. Retests use the per-target cap shown below and three times that cap per stage. Live limits were 250 decisions and 24,000 frames. The original and selected trials start with identical game memory. A miss describes the tested explorer, entrance and budget. Reaching a room, touching a card or returning to the source pipe earns no credit.", "",
  "## Outcomes and diagnostics", "",
  "| Selected outcome | Play courses | Map pipes | Bonuses |",
  "| --- | ---: | ---: | ---: |");
for (const status of new Set(rows.map(row => row.best.r.status))) {
  const matching = rows.filter(row => row.best.r.status === status);
  lines.push("| " + [result(matching[0].best.r), ...["course", "transit", "bonus"].map(c =>
    matching.filter(row => row.stage.category === c).length)].join(" | ") + " |");
}
lines.push("", "“No target” means the selector offered no reachable supported landmark. “No route” means rehearsal offered no maneuver within its allotted searches. The expansion column counts actual expansions across all targets. “Vertical room” marks the explicit geometry guard. Turns count movements actually executed in the live emulator. Verified rows give the emulator award and ending frame. In missed rows the landmark is the last room objective, and any coordinates in parentheses are the last search’s best rehearsal pose.", "",
  "The [portable replays](campaign-explorer-replays.json) contain the controller inputs and memory hashes for every credited outcome. Run `npm run campaign:search -- --verify=docs/experiments/campaign-explorer-replays.json` to regenerate their entrances and check them. See the [implementation plan](../campaign-explorer-plan.md) for each failure group.");
for (let world = 1; world <= 8; world++) {
  lines.push("", "## World " + world, "", "| Entrance | Type | Original | Best observed | Cap | Expansions | Turns | Evidence |",
    "| --- | --- | --- | --- | ---: | ---: | ---: | --- |");
  for (const {stage, base, best} of rows.filter(row => row.stage.world === world)) {
    const r = best.r;
    const expanded = r.searches.reduce((sum, s) => sum + s.expanded, 0);
    const detail = r.status === "verified" ? r.reason + " at frame " + r.frames :
      (r.reason || "Mario at " + r.pose.x + ", " + r.pose.feet).replace("; last search", " · best pose");
    lines.push("| " + [stage.id, stage.category, result(base.r), result(r), r.budget, expanded, r.turns, detail].join(" | ") + " |");
  }
}
writeFileSync(join(out, "scorecard.md"), lines.join("\n") + "\n");
console.log(out, wins(rows), "verified outcomes across", rows.length, "entrances");
