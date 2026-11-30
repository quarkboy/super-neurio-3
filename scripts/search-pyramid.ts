import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { copyFileSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { CourseAtlas, SeenMemory, inCourseAnimation, position } from "../service/course-motor.ts";
import { openEncounterHost } from "./encounter-host.ts";
import { StageRouteAdvisor } from "./search-stage.ts";
import { verifyPyramid } from "./verify-pyramid.ts";
import { evidence } from "./fixtures.ts";

const root = "run/pyramid-searches";
mkdirSync(root, { recursive: true });
const out = mkdtempSync(join(root, "assisted-"));
const dir = mkdtempSync(join(tmpdir(), "pyramid-planning-"));
const liveDir = join(dir, "live"), probeDir = join(dir, "probe");
mkdirSync(join(liveDir, "run"), { recursive: true });
mkdirSync(join(probeDir, "run"), { recursive: true });
const live = await openEncounterHost(liveDir), probe = await openEncounterHost(probeDir);
try {
  copyFileSync("states/world2-pyramid.state", join(liveDir, "run/practice.state"));
  let p = await live.next({ op: "load", slot: "practice" });
  const startHash = createHash("sha256").update(p.ram).update(p.cart).digest("hex");
  const atlas = new CourseAtlas([p]), memory = new SeenMemory(), advisor = new StageRouteAdvisor();
  memory.observe(p);
  const steps: number[][] = [], decisions = [];
  const append = (masks: number[]) => {
    for (const mask of masks) {
      if (steps.at(-1)?.[0] === mask) steps.at(-1)![1]++;
      else steps.push([mask, 1]);
    }
  };
  const step = async (mask: number) => {
    p = await live.next({ op: "step", mask, frames: 1 });
    memory.observe(p);
    append([mask]);
    assert.ok(!evidence(p).dying, "Died executing the suggested maneuver");
  };
  console.log("Archive", out);
  for (let turn = 0; turn < 250; turn++) {
    const room = atlas.room(p);
    const result = await advisor.suggest(live, probe, p, room, memory.entrances);
    assert.ok(result, "No route found to an available stage target");
    const { move, target } = result;
    advisor.selected(true);
    const from = position(p);
    for (const mask of move.masks) await step(mask);
    assert.equal(position(p).x, move.end.x);
    assert.equal(position(p).feet, move.end.feet);
    decisions.push({ room: room.key, target, screenGoal: result.screenGoal, name: move.name,
      from, to: position(p), frames: move.masks.length });
    for (let n = 0; n < 960 && !(evidence(p).endCardFlag & 0x80) && inCourseAnimation(p); n++) {
      await step(0);
    }
    assert.ok((evidence(p).endCardFlag & 0x80) || !inCourseAnimation(p), "Entrance animation timed out");
    writeFileSync(join(out, "decisions.json"), JSON.stringify(decisions, null, 2));
    writeFileSync(join(out, "route.json"), JSON.stringify({ startHash, steps }));
    if (evidence(p).endCardFlag & 0x80) break;
  }
  assert.ok(evidence(p).endCardFlag & 0x80, "Stage decision budget exhausted");
  const verified = await verifyPyramid({ startHash, steps }, join(out, "clear.mp4"));
  writeFileSync(join(out, "result.json"), JSON.stringify(verified, null, 2));
  console.log("Verified", out, verified, "maneuvers", decisions.length);
} finally {
  live.close();
  probe.close();
  rmSync(dir, { recursive: true, force: true });
}
