import test from "node:test";
import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, readFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { compileScript } from "../service/button-script.ts";
import { openScriptSession } from "../scripts/script-session.ts";
import { scriptScene } from "../service/script-scene.ts";
import { prepareScriptStart } from "../scripts/script-starts.ts";
import { openEncounterHost } from "../scripts/encounter-host.ts";

test("full-course rewind reproduces every mask, state CRC and video CRC", async () => {
  const s = await openScriptSession({ encounter: "course", forgiving: true });
  try {
    const a = await s.submit(s.view().turn, 'hold("RIGHT+B", 51)');
    const source = 'hold("RIGHT+B", 15)\nhold("RIGHT+B+A", 10)';
    const first = await s.submit(a.turn, source);
    const again = await s.submit((await s.rewind(a.checkpoint)).turn, source);
    assert.equal(again.scene, first.scene);
    function lastFrames(name) {
      return readFileSync(join(s.dir, name), "utf8")
        .trim()
        .split("\n")
        .map((line) => JSON.parse(line))
        .filter((row) => row.type === "frame")
        .slice(-25);
    }
    const original = lastFrames("session.trace.jsonl");
    assert.equal(original.length, 25);
    assert.deepEqual(lastFrames("session-1.trace.jsonl"), original);
  } finally {
    s.close();
  }
});

test("button scripts encode whole-button holds and reject ambiguous or invalid programs atomically", () => {
  const program =
    'hold("RIGHT+B+A", 10)\nhold("RIGHT+A", 3)\nwait(1)\nhold("A", 1)';
  const valid = compileScript("\x60\x60\x60lua\n" + program + "\n\x60\x60\x60");
  assert.deepEqual(
    valid.steps.map((s) => [s.mask, s.frames]),
    [
      [131, 10],
      [129, 3],
      [0, 1],
      [1, 1],
    ],
  );
  assert.equal(compileScript("wait(300)").frames, 300);
  for (const [source, code] of [
    ['wait(1)\nhold("A")', "E_DURATION_MISSING"],
    ['hold("JUMP", 10)', "E_BUTTON_UNKNOWN"],
    ['hold("LEFT+RIGHT", 1)', "E_DIRECTION"],
    ['hold("UP+DOWN", 1)', "E_DIRECTION"],
    ["wait(0)", "E_DURATION"],
    ["wait(299)\nwait(2)", "E_TURN_LIMIT"],
    ["wait(1)\nreturn 0", "E_SYNTAX"],
    ["wait(1)\n\x60\x60\x60\nwait(2)", "E_SYNTAX"],
  ])
    for (const forgiving of [false, true]) {
      const result = compileScript(source, forgiving);
      assert.equal(result.code, code);
      assert.equal(result.executed, 0);
    }
  assert.equal(compileScript("hold(“right+b”, 18").ok, false);
  const repair = compileScript("hold(“right+b”, 18", true);
  assert.deepEqual(
    repair.steps.map((s) => [s.mask, s.frames]),
    [[130, 18]],
  );
  assert.equal(repair.repairs.length, 1);
});

test("pipe and gap views share visible geometry, and numeric feedback identifies raised landings", async () => {
  mkdirSync("run", { recursive: true });
  const host = await openEncounterHost(mkdtempSync(resolve("run/study-view-")));
  try {
    const { packet } = await prepareScriptStart(host, "gap", "B");
    const numbers = scriptScene(packet, packet.mask, "numeric");
    assert.match(numbers, /left bank dx=31 dy=0, right bank dx=95 dy=16/);
    assert.ok(!numbers.includes("M Mario"));
    assert.ok(
      scriptScene(packet, packet.mask, "map").startsWith(
        numbers + "\n16 px/cell",
      ),
    );
  } finally {
    host.close();
  }
  const s = await openScriptSession({
    encounter: "pipe",
    variant: "B",
    format: "numeric",
  });
  try {
    assert.match(s.view().scene, /lip dy=-48/);
    assert.match(s.view().scene, /one-way/);
    const result = await s.submit(
      s.view().turn,
      'wait(82)\nhold("RIGHT+B+A", 32)\nhold("RIGHT+B", 64)',
    );
    assert.match(result.previous, /landed, feet at \(397,368\)/);
    assert.match(result.previous, /Mario became airborne (?:and is falling|with zero vertical speed)/);
    assert.equal(result.terminal, false);
  } finally {
    s.close();
  }
});

test("native workbench freezes time, validates whole submissions, restores checkpoints and replays button edges", async () => {
  const s = await openScriptSession();
  try {
    const root = s.view();
    await new Promise((r) => setTimeout(r, 65));
    assert.deepEqual(s.view(), root);
    const invalid = await s.submit(root.turn, 'wait(2)\nhold("A")');
    assert.equal(invalid.line, 2);
    assert.deepEqual(s.view(), root);
    const one = await s.submit(root.turn, "wait(1)");
    assert.equal(one.elapsed, 1);
    assert.deepEqual(await s.submit(root.turn, "wait(1)"), one);
    assert.equal((await s.submit(root.turn, "wait(2)")).code, "E_STALE");
    const start = await s.rewind(0);
    assert.equal(start.scene, root.scene);
    const source =
      'hold("A", 1)\nhold("A", 1)\nwait(1)\nhold("A", 1)\nwait(56)';
    const a = await s.submit(start.turn, source);
    assert.equal(a.executed, 60);
    const b = await s.submit((await s.rewind(0)).turn, source);
    assert.equal(b.scene, a.scene);
    assert.equal(
      (await s.submit((await s.rewind(0)).turn, "wait(300)")).executed,
      300,
    );
    const log = readFileSync(join(s.dir, "turns.jsonl"), "utf8")
      .trim()
      .split("\n")
      .map((x) => JSON.parse(x));
    const scripts = log.filter((r) => r.event === "script");
    assert.equal(scripts.length, 4);
    assert.equal(scripts[1].hash, scripts[2].hash);
    assert.deepEqual(scripts[1].masks, [1, 1, 0, 1, ...Array(56).fill(0)]);
    assert.deepEqual(scripts[3].masks, Array(300).fill(0));
  } finally {
    s.close();
  }
});

test("fixed turns reject short and long scripts before applying any input", async () => {
  const s = await openScriptSession({ cadence: "fixed60", forgiving: true });
  try {
    const before = s.view();
    for (const n of [59, 61]) {
      const result = await s.submit(before.turn, "wait(" + n + ")");
      assert.equal(result.code, "E_TURN_LENGTH");
      assert.equal(result.executed, 0);
      assert.deepEqual(s.view(), before);
    }
    const valid = await s.submit(before.turn, "wait(30)\nwait(30");
    assert.equal(valid.executed, 60);
    assert.equal(valid.repairs.length, 1);
  } finally {
    s.close();
  }
});
