import assert from "node:assert/strict";
import test from "node:test";
import { openLandingDemo } from "../scripts/directed-landings.ts";
import { movingStarts } from "../scripts/landing-starts.ts";

test("Gary can spend a neutral turn on the initial stationary 1-4 ledge", async () => {
  const game = await openLandingDemo({ course: "1-4", advance: 0 }, { turnLimit: 2, waitFrames: 30 });
  try {
    const before = await game.view();
    assert.ok(before.origin && before.origin.kind !== "deck");
    assert.match(before.orders.wait, /30 frames/);
    const move = await game.execute("wait", before);
    assert.deepEqual(move.inputs, Array(30).fill(0));
    assert.equal(move.from.x, before.position.x);
    const next = await game.view();
    assert.deepEqual(next.position, move.to);
    assert.notEqual(before.hash, next.hash);
    assert.ok(next.orders.wait);
  } finally {
    game.close();
  }
});

test("a verified moving target keeps its identity as the deck travels and starts sinking", async () => {
  const game = await openLandingDemo(movingStarts[0], { turnLimit: 2 });
  try {
    const first = await game.view(),
      target = first.targets.find((t) => t.surface.kind === "deck");
    assert.ok(target && target.surface.vx < 0 && target.surface.vy === 0);
    assert.match(first.orders[target.id], /descends once Mario lands/);
    await assert.rejects(game.execute("P999", first), /unavailable/);
    const move = await game.execute(target.id, first);
    assert.equal(move.target.key, move.observed.key);
    assert.ok(move.observed.left < move.target.left && move.observed.vy > 0);
    const second = await game.view();
    assert.equal(second.origin.key, target.surface.key);
    assert.match(second.alert, /sinking/);
    await assert.rejects(game.execute(target.id, first), /Expired/);
    const exit = second.targets.find((t) => t.surface.kind !== "deck");
    assert.ok(exit);
    assert.equal(
      (await game.execute(exit.id, second)).observed.key,
      exit.surface.key,
    );
  } finally {
    game.close();
  }
});

test("an ignored sinking-deck warning leaves the neutral controller in place through death", async () => {
  const game = await openLandingDemo(movingStarts[5], { waitFrames: 120 });
  try {
    const view = await game.view(),
      result = await game.execute("wait", view);
    assert.equal(result.outcome, "dying");
    assert.ok(result.frames > 15 && result.frames < 120);
    assert.ok(result.inputs.every((mask) => mask === 0));
  } finally {
    game.close();
  }
});
