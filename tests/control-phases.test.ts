import test from "node:test";
import assert from "node:assert/strict";
import { batch, step } from "../scripts/batch.ts";
import { fixtures } from "../scripts/fixtures.ts";
import { toWorld1Panel } from "../scripts/routes.ts";
import { canDecide, describe, moves, outcome } from "../service/smb3.ts";
import { validateMove } from "../service/policy.ts";

test("the World 1 map, inventory and level entrance expose controls at the recorded boundaries", async () => {
  const states = await batch([
    ...toWorld1Panel.slice(0, 4).map(([m, n]) => step(m, n)),
    step(0, 53),
    step(0, 203),
    step(0, 1),
    step(0, 123),
    ...toWorld1Panel.slice(5).map(([m, n]) => step(m, n)),
    step(2, 1),
    step(0, 100),
    step(2, 1),
    step(0, 100),
    step(1, 1),
    step(0, 57),
    step(0, 23),
    step(0, 1),
    { op: "quit" },
  ]);
  const at = (frame) => states.find((s) => s.frame === frame);
  assert.equal(at(212).phase, "world-intro");
  assert.equal(canDecide(at(415)), false);
  assert.equal(at(416).phase, "map-ready");
  assert.equal(at(629).phase, "inventory-opening");
  assert.equal(at(729).phase, "inventory");
  assert.deepEqual(Object.keys(moves(at(729))), ["wait", "close_inventory"]);
  assert.equal(at(730).phase, "inventory-closing");
  assert.equal(at(830).phase, "map-ready");
  assert.equal(at(831).phase, "stage-entry");
  assert.equal(at(888).phase, "stage-entry");
  assert.equal(canDecide(at(888)), false);
  assert.equal(at(912).phase, "level-play");
});

test("the missed jump, offscreen death, life debit and map control are distinct events", async () => {
  const states = await batch([
    { op: "load", slot: "world1" },
    ...fixtures["cross-gap"].prefix.map(([m, n]) => step(m, n)),
    step(130, 44),
    step(130, 1),
    step(0, 209),
    step(0, 1),
    step(0, 98),
    step(0, 1),
    step(128, 1),
    step(0, 15),
    { op: "quit" },
  ]);
  const at = (frame) => states.find((s) => s.frame === frame);
  assert.equal(at(440).phase, "level-play");
  assert.equal(at(441).phase, "dying");
  assert.equal(at(441).lives, 4);
  assert.equal(at(441).death, "offscreen");
  assert.match(describe(at(441)), /fell offscreen/);
  assert.deepEqual(Object.keys(moves(at(441))), ["wait"]);
  assert.equal(
    validateMove(
      { frame: 440, current: at(440) },
      1,
      { frame: 441, timeline: 1, state: at(441) },
      "complete",
    ).reason,
    "control phase changed",
  );
  assert.equal(outcome(at(650), at(651)), "Mario lost a life.");
  assert.equal(at(651).phase, "map-return");
  assert.equal(at(749).phase, "map-return");
  assert.equal(at(750).phase, "map-ready");
  assert.equal(at(751).phase, "map-moving");
  assert.equal(at(766).x, 64);
});
