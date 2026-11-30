import assert from "node:assert/strict";
import test from "node:test";
import { openPipeDemo, preparePipeApproach } from "../scripts/directed-pipe.ts";
import { openEncounterHost } from "../scripts/encounter-host.ts";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { evidence } from "../scripts/fixtures.ts";

test("a 15-frame correction can extend the ordinary jump; a 30-frame reply misses contact", async () => {
  const host = await openEncounterHost(
    mkdtempSync(join(tmpdir(), "mario-pipe-reaction-")),
  );
  try {
    await preparePipeApproach(host, 0);
    await host.next({ op: "save", slot: "practice" });
    for (const delay of [0, 15, 30, 60]) {
      await host.next({ op: "load", slot: "practice" });
      let result;
      // Replay the two measured motor outputs on the native clock. A delayed
      // correction may only change future inputs on this same jump.
      for (let t = 1; t <= 53; t++) {
        const hold = t <= delay ? 20 : 28;
        const mask = t > 51 ? 0 : t <= hold ? 131 : 130;
        const raw = evidence(
          await host.next({ op: "step", mask, frames: 1, preview: false }),
        );
        if (raw.dying) {
          result = ["died", t];
          break;
        }
        if (t === 53 && !raw.air && raw.x > 384) result = ["across", t];
      }
      assert.deepEqual(result, delay <= 15 ? ["across", 53] : ["died", 29]);
    }
  } finally {
    host.close();
  }
});

test("plain, constrained and wait orders run from the same pipe encounter", async () => {
  let entrance;
  for (const [order, outcome] of [
    ["cross_pipe", "died"],
    ["avoid_plant", "across"],
    ["wait_retraction", "retracted"],
  ]) {
    const demo = await openPipeDemo();
    try {
      entrance ??= demo.initial;
      assert.equal(demo.initial.ram, entrance.ram);
      assert.equal(demo.initial.cart, entrance.cart);
      const view = await demo.view();
      assert.match(view.alert, /29 frames/);
      assert.equal(demo.current.frame, entrance.frame);
      await assert.rejects(demo.execute(order, 99), /stale/);
      const move = await demo.execute(order, view.turn);
      assert.equal(move.outcome, outcome);
      const native = evidence(demo.current);
      if (order === "cross_pipe") {
        assert.ok(native.dying);
        assert.equal(move.frames, 29);
      } else if (order === "avoid_plant") {
        assert.ok(!native.dying && !native.air && native.x > 384);
      } else {
        assert.ok(demo.film.slice(1).every((f) => f.mask === 0));
        assert.ok(!native.air && !native.dying && native.x < 352);
        assert.equal(demo.history.length, 1);
        assert.equal((await demo.view()).alert, null);
        assert.equal(
          (await demo.execute("land_on_pipe", 1)).outcome,
          "pipe lip",
        );
        assert.equal((await demo.execute("avoid_plant", 2)).outcome, "across");
      }
    } finally {
      demo.close();
    }
  }
});

test("the motor evaluates the current plant phase, including an unavailable avoidance order", async () => {
  for (const [phase, expected] of [
    [15, "no verified immediate arc"],
    [60, "across"],
  ]) {
    const demo = await openPipeDemo(phase);
    try {
      const move = await demo.execute("avoid_plant", 0);
      assert.equal(move.outcome, expected);
      if (phase === 15) {
        assert.equal(move.frames, 0);
        assert.equal(demo.current.frame, demo.initial.frame);
      } else assert.equal(evidence(demo.current).dying, 0);
    } finally {
      demo.close();
    }
  }
});
