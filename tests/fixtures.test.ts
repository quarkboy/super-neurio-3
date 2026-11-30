import test from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdtempSync, readFileSync, readdirSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

test("named encounters have independent goals and a replayable failure window", (t) => {
  const dir = mkdtempSync(join(tmpdir(), "mario-fixtures-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const run = (script, ...args) =>
    spawnSync(process.execPath, ["scripts/" + script + ".ts", ...args], {
      encoding: "utf8",
      env: { ...process.env, TYPESAFE_API_KEY: "", NES_TRACE_DIR: dir },
    });
  for (const name of [
    "first-goomba",
    "cross-gap",
    "map-to-level",
    "title-to-map",
    "death-to-map",
    "goal-card",
  ]) {
    const trial = run("fixture", name);
    assert.equal(trial.status, 0, trial.stderr);
    const result = JSON.parse(trial.stdout);
    assert.equal(result.fixture, name);
    assert.ok(result.elapsedFrames > 0);
    if (name === "death-to-map") {
      const entries = readFileSync(
        result.replay.replace(/\.jsonl$/, ".decisions.jsonl"),
        "utf8",
      )
        .trimEnd()
        .split("\n")
        .map((line) => JSON.parse(line));
      const requests = entries.filter((e) => e.type === "request");
      assert.equal(requests.length, 1);
      assert.equal(requests[0].frame, 750);
      assert.equal(requests[0].observation.when_ordered.phase, "dying");
      assert.equal(requests[0].observation.current.phase, "map-ready");
      assert.equal(entries.find((e) => e.type === "pass").evidence.lives, 3);
    }
    if (name === "cross-gap") {
      const journal = readFileSync(
        result.replay.replace(/\.jsonl$/, ".decisions.jsonl"),
        "utf8",
      );
      const request = journal
        .trimEnd()
        .split("\n")
        .map((line) => JSON.parse(line))
        .find((e) => e.type === "request");
      assert.deepEqual(request.observation.current.floorGap, {
        widthTiles: 4,
        leftDx: 49,
        rightDx: 113,
        leftY: 400,
        rightY: 416,
      });
    }
    const replay = run("replay", result.replay);
    assert.equal(replay.status, 0, replay.stderr);
  }
  const failed = run("fixture", "cross-gap", "--delay-frames=36");
  assert.equal(failed.status, 1);
  const path = join(
    dir,
    readdirSync(dir).find((n) => n.includes(".fault-")),
  );
  const report = JSON.parse(readFileSync(path, "utf8"));
  assert.equal(report.fixture, "cross-gap");
  assert.ok(
    report.events.some(
      (e) => e.type === "discard" && e.reason === "observation expired",
    ),
  );
  assert.ok(report.observations.length > 1 && report.observations.length <= 60);
  assert.equal(report.observations.at(-1).frame, report.frame);
  const replay = run("replay", path);
  assert.equal(replay.status, 0, replay.stderr);
  assert.equal(
    JSON.parse(replay.stdout.trim().split("\n").at(-1)).verified_frames,
    report.frame,
  );
  const injected = run("fixture", "first-goomba", "--fault=drop-all");
  assert.equal(injected.status, 1);
  const steppedDir = mkdtempSync(join(tmpdir(), "mario-fixed-steps-"));
  t.after(() => rmSync(steppedDir, { recursive: true, force: true }));
  const stepped = spawnSync(process.execPath,
    ["scripts/fixture.ts", "entrance-goomba", "--step-frames=7"], {
      encoding: "utf8", env: { ...process.env, NES_TRACE_DIR: steppedDir },
    });
  const journal = readdirSync(steppedDir).find(n => n.endsWith(".decisions.jsonl"));
  const requests = readFileSync(join(steppedDir, journal), "utf8").trim().split("\n")
    .map(line => JSON.parse(line)).filter(e => e.type === "request");
  assert.ok(requests.length > 4, stepped.stderr);
  assert.equal(requests[0].observation.current.x, 24);
  for (let i = 1; i < requests.length; i++)
    assert.equal(requests[i].frame - requests[i - 1].frame, 7);
});
