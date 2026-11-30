import assert from "node:assert/strict";
import { copyFileSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { stages } from "./campaign-stages.ts";
import { prepareSectors } from "./course-sectors.ts";
import { openDeadlineCourse } from "./deadline-course.ts";
import { openEncounterHost } from "./encounter-host.ts";
import { routePolicyMatches } from "./report-gary-worlds.ts";

const directory = process.argv[2], output = process.argv[3];
if (!directory || !output) throw Error("Supply a campaign or replay directory and a results file");
const single = existsSync(join(directory, "turns.jsonl"));
const games = new Map();
if (single) {
  const {stage} = JSON.parse(readFileSync(join(directory, "session.json"), "utf8"));
  games.set(stage, {archive: directory});
} else for (const row of JSON.parse(readFileSync(join(directory, "scorecard.json"), "utf8"))) {
  if (row.mode !== "compact" || !row.completed || !row.terminal) continue;
  const settings = JSON.parse(readFileSync(join(row.archive, "session.json"), "utf8"));
  if (routePolicyMatches(row, settings))
    games.set(row.stage, row);
}
const results = [];
for (const stage of stages.filter(s => single ? games.has(s.id) : s.world <= 3)) {
  const archive = games.get(stage.id)?.archive;
  assert.ok(archive, "Missing completed compact trajectory for " + stage.id);
  const history = readFileSync(join(archive, "turns.jsonl"), "utf8").trim().split("\n").map(s => JSON.parse(s));
  const settings = JSON.parse(readFileSync(join(archive, "session.json"), "utf8"));
  const work = mkdtempSync(join(tmpdir(), "gary-menu-replay-"));
  let live, probe, session;
  try {
    mkdirSync(join(work, "run"));
    mkdirSync(join(work, "probe"));
    copyFileSync(join(archive, "entrance.state"), join(work, "run/world1.state"));
    live = await openEncounterHost(work, null, true, "deferred");
    probe = await openEncounterHost(join(work, "probe"), null, true, "deferred");
    const topology = await prepareSectors(stage.id, live, await live.next({op: "load", slot: "world1"}));
    session = await openDeadlineCourse(live, probe, stage,
      {attempts: settings.attemptLimit === "unlimited" ? Infinity : settings.attemptLimit,
        samples: settings.samples, budget: settings.budget, searchMs: settings.searchMs, topology, log() {}}, work, null);
    await session.ready();
    for (const turn of history) {
      const menu = await session.view();
      assert.equal(menu.hash, turn.startHash);
      const readyMs = performance.now() - menu.pauseStart;
      const motion = turn.inputs.slice(0, turn.motionFrames);
      const offered = menu.byId.get(turn.order);
      const masks = offered?.kick?.masks ?? offered?.masks;
      const matched = Boolean(masks && masks.length >= motion.length &&
        motion.every((button, index) => masks[index] === button));
      const options = menu.ranked.length;
      session.sent(menu, readyMs);
      await delay(500);
      // Keep the archived trajectory even if the earlier move is absent or a
      // shortened forecast would choose a different number of frames.
      const order = matched ? turn.order : "archived_input";
      const choice = matched ? {...offered} : {kind: turn.considered[turn.order]?.kind ?? turn.order};
      choice.masks = motion;
      if (choice.kick) choice.kick = {...choice.kick, masks: motion};
      delete choice.targetVx;
      menu.byId.set(order, choice);
      const played = await session.takeTurn(order, menu, {remember: turn.remember});
      assert.deepEqual(played.inputs, turn.inputs, stage.id + " inputs at turn " + turn.turn);
      assert.equal(played.endHash, turn.endHash, stage.id + " endpoint at turn " + turn.turn);
      results.push({stage: stage.id, turn: turn.turn, readyMs, source: menu.preparationSource,
        rank: menu.prefetchRank, options, matched, ...(menu.loopGuidance && {
          guide: menu.loopGuidance, orders: menu.orders, attempt: turn.attempt})});
    }
    console.log(stage.id, history.length, "verified decisions");
    writeFileSync(output, JSON.stringify(results) + "\n");
    if (single && existsSync(join(archive, "replay.html"))) {
      const original = readFileSync(join(archive, "replay.html"), "utf8");
      const start = original.indexOf("\nconst runs="), end = original.indexOf(";\nconst el=", start);
      assert.ok(start >= 0 && end > start, "Missing embedded replay data");
      const [record] = JSON.parse(original.slice(start + "\nconst runs=".length, end));
      for (const [i, row] of results.entries()) {
        assert.equal(record.history[i].turn, row.turn);
        if (row.guide) record.history[i].reviewGuide = {...row.guide, orders: row.orders};
      }
      const template = readFileSync(new URL("../web/directed-landings.html", import.meta.url), "utf8");
      const reviewFile = output.endsWith(".json") ? output.slice(0,-5) + ".html" : output + ".html";
      writeFileSync(reviewFile, template.replace("Mario chooses a landing", "Loop review · " + stage.id)
        .replace("/*RUNS*/", () => JSON.stringify([record]).replaceAll("<", "\\u003c")));
    }
  } finally {
    session?.close();
    probe?.close();
    live?.close();
    rmSync(work, {recursive: true, force: true});
  }
}
