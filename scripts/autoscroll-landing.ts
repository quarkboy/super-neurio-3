// Extract a moving-deck landing from GLM's actual controller history for matched local trials.
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { copyFileSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { openEncounterHost } from "./encounter-host.ts";
import { enterWorld1Course } from "./world1-courses.ts";
import { observe } from "../service/smb3.ts";
import { scriptScene } from "../service/script-scene.ts";

const [journal, checkpoint, offset, output] = process.argv.slice(2);
if (!output?.endsWith(".state"))
  throw Error("Usage: node scripts/autoscroll-landing.ts turns.jsonl checkpoint scriptFrame output.state");
const records = readFileSync(journal, "utf8").trim().split("\n").map((line) => JSON.parse(line));
assert.equal(records[0].encounter, "course-1-4");
const scripts = new Map(records.filter((e) => e.event === "script").map((e) => [e.checkpoint, e]));
const branch = [];
for (let id = Number(checkpoint); id; id = scripts.get(id).parent) branch.unshift(scripts.get(id));
assert.ok(branch.length && Number.isInteger(+offset) && +offset >= 1 && +offset <= branch.at(-1).masks.length);
const dir = mkdtempSync(resolve("run/moving-deck-start-"));
const host = await openEncounterHost(dir);
try {
  let packet = await enterWorld1Course(host, "course-1-4");
  let elapsed = 0;
  for (const script of branch) {
    const count = script === branch.at(-1) ? +offset : script.masks.length;
    let i = 0;
    while (i < count) {
      const mask = script.masks[i];
      let j = i + 1;
      while (j < count && script.masks[j] === mask) j++;
      packet = await host.next({op:"step", mask, frames:j - i});
      i = j;
    }
    const state = observe(packet);
    const recorded = script.trace[count - 1];
    assert.deepEqual([state.x, state.y, state.grounded], [recorded.x, recorded.y, !recorded.air]);
    elapsed += count;
  }
  const scene = scriptScene(packet, packet.mask, "map", "1-4", ["decks","map"]);
  assert.match(scene, /grounded feet are on this moving deck/);
  await host.next({op:"save", slot:"practice"});
  mkdirSync(dirname(resolve(output)), {recursive:true});
  copyFileSync(join(dir, "run", "practice.state"), output);
  const meta = {sourceCheckpoint:+checkpoint, frameInScript:+offset, courseFrame:elapsed,
    sha256:createHash("sha256").update(readFileSync(output)).digest("hex"),
    scene:scene.split("\n").filter((line) => line.includes("grounded feet are on this moving deck"))[0]};
  writeFileSync(output.slice(0,-6) + ".json", JSON.stringify(meta, null, 2));
  console.log(meta);
} finally { host.close(); }
