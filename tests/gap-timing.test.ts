import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";

test("a one-frame delivery difference at the 1-1 pit changes the outcome", (t) => {
  const directory = mkdtempSync(join(tmpdir(), "mario-gap-timing-"));
  t.after(() => rmSync(directory, { recursive: true, force: true }));
  function fixed(...args) {
    const result = spawnSync(
      process.execPath,
      ["scripts/gap-timing.ts", "fixed", ...args],
      {
        env: { ...process.env, NES_TRACE_DIR: directory },
        encoding: "utf8",
      },
    );
    assert.equal(result.status, 0, result.stderr);
    return result.stdout
      .trim()
      .split("\n")
      .map((line) => JSON.parse(line));
  }
  const [last, late] = fixed("19", "20");
  assert.equal(last.observation, 396);
  assert.equal(last.takeoff, 416);
  assert.equal(last.applied, last.takeoff);
  assert.equal(last.landing, 469);
  assert.equal(last.passed, true);
  assert.equal(late.passed, false);
  assert.equal(late.applied, null);
  assert.equal(late.takeoff, null);
  assert.equal(late.walkOff, 417);
  assert.equal(late.reason, "move no longer available");
  const [early] = fixed("25", "--lead=12");
  assert.equal(early.observation, 384);
  assert.equal(early.takeoff, 410);
  assert.equal(early.landing, 463);
});
