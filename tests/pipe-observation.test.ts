import assert from "node:assert/strict";
import test from "node:test";
import { batch, step } from "../scripts/batch.ts";
import { toWorld1Panel } from "../scripts/routes.ts";
import { describe, moves } from "../service/smb3.ts";
import { decisionOptions, previousMoveResult, validateMove } from "../service/policy.ts";

// Recorded entrance inputs until Mario reaches the first pipe.
const approach = [
  ...toWorld1Panel, [1, 3], [0, 90], [130, 49], [131, 9],
  [130, 28], [0, 8], [130, 95],
].map(([mask, n]) => step(mask, n));

test("the first pipe jump depends on plant timing and follow-through", async () => {
  const base = [...approach, step(0, 90)];
  const states = await batch(base);
  const exposed = states.at(-2), hidden = states.at(-1);
  assert.deepEqual(
    [exposed.pipe.leftDx, exposed.pipe.rightDx, exposed.pipe.top, exposed.pipe.height],
    [5, 37, 368, 48],
  );
  assert.equal(exposed.pipe.atFace, true);
  const afterRun = (await batch([...approach, step(130, 15)])).at(-1);
  const previous = { choice: "run_right", state: exposed, frame: 0, timeline: 1 };
  assert.deepEqual(previousMoveResult(previous, afterRun, 15, 1), {
    move: "run_right", observedFrames: 15, dx: 0, dy: 0,
    outcome: "Blocked by the pipe wall. Running right made no forward progress.",
  });
  assert.equal(previousMoveResult({ ...previous, choice: "wait" }, afterRun, 15, 1).outcome, undefined);
  assert.equal(previousMoveResult(previous, afterRun, 15, 2), undefined);
  assert.equal(previousMoveResult(previous, afterRun, 0, 1), undefined);
  assert.equal(exposed.pipe.plantAbove, 32);
  assert.match(describe(exposed), /protrudes 32 px/);
  assert.match(describe(hidden), /is retracted/);
  const menu = decisionOptions("jev", exposed);
  assert.deepEqual(menu, decisionOptions("jev", hidden));
  assert.deepEqual(Object.keys(menu).sort(), [
    "complete", "continuous_jumps_left", "continuous_jumps_right", "duck",
    "jump_left", "jump_right", "jump_up", "jump_up_then_left", "jump_up_then_right",
    "run_left", "run_right", "wait",
  ]);
  const midair = { ...hidden, grounded: false, pipe: null, nearby: [], vx: 0 };
  const airborneMenu = decisionOptions("jev", midair);
  for (const direction of ["left", "right"]) {
    const choice = `jump_${direction}_on_landing`;
    assert.ok(airborneMenu[choice]);
    assert.ok(validateMove({ frame: 0, current: midair }, 1, { frame: 1, timeline: 1, state: hidden }, choice, "jev").steps);
  }
  assert.equal(validateMove({ frame: 0, current: hidden }, 1, { frame: 1, timeline: 1, state: hidden }, "jump_across_pipe", "jev").reason, "move no longer available");
  assert.equal(moves(exposed).jump_across_pipe, undefined);
  assert.equal(hidden.pipe.plantAbove, 0);

  async function finish(prefix, steps) {
    return (await batch([...prefix, ...steps.map(s => step(s.mask, s.frames))])).at(-1);
  }
  const jump = moves(hidden).jump_right[1];
  const coast = [...jump, { mask: 0, frames: 65 }];
  const collision = await finish(approach, coast);
  assert.equal(collision.phase, "dying");
  const landing = await finish(base, coast);
  assert.equal(landing.pipe.onTop, true);
  assert.equal(landing.phase, "level-play");
  const beyond = await finish(base, moves(hidden).jump_across_pipe[1]);
  assert.equal(beyond.phase, "level-play");
  assert.equal(beyond.lives, 4);
  assert.equal(beyond.grounded, true);
  assert.ok(beyond.x >= 384);
});
