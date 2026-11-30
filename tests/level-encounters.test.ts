import assert from "node:assert/strict";
import test from "node:test";
import { batch, step } from "../scripts/batch.ts";
import { toWorld1Encounter, toWorld1Panel } from "../scripts/routes.ts";
import { fixtures } from "../scripts/fixtures.ts";
import { moves } from "../service/smb3.ts";

const entrance = [...toWorld1Panel, [1, 3], [0, 79]];
const koopa = [
  ...entrance,
  [0, 12],
  [130, 48],
  [131, 9],
  [130, 28],
  [0, 7],
  [130, 48],
  [0, 142],
  [130, 1],
  [131, 18],
  [130, 57],
  [0, 8],
  [130, 29],
];
const group = [
  ...entrance,
  [0, 12],
  [130, 44],
  [131, 18],
  [130, 9],
  [0, 6],
  [130, 95],
  [0, 138],
  [130, 1],
  [131, 18],
  [130, 57],
  [0, 4],
  [130, 30],
  [0, 3],
  [130, 3],
  [131, 18],
  [130, 21],
  [0, 6],
  [130, 42],
  [131, 1],
  [130, 27],
];
const stairs = [
  ...group,
  [130, 1],
  [0, 4],
  [130, 19],
  [131, 18],
  [130, 12],
  [0, 5],
  [130, 37],
  [131, 24],
  [130, 24],
  [0, 6],
  [130, 79],
  [131, 18],
  [130, 21],
  [0, 8],
  [130, 7],
  [131, 24],
  [130, 24],
  [0, 2],
];

// Exercise the gate in the same native controller that applies a live reply.
async function play(prefix, name, frames) {
  const before = prefix.map(([mask, n]) => step(mask, n));
  const state = (await batch(before)).at(-1);
  const choice = moves(state)[name];
  assert.ok(choice, name + " missing at X" + state.x);
  const after = await batch([
    ...before,
    { op: "play" },
    { op: "input", steps: choice[1] },
    ...Array.from({ length: frames }, () => ({ op: "step", frames: 1 })),
  ]);
  const samples = after.slice(-frames);
  assert.ok(
    samples.every((s) => s.phase === "level-play" && s.lives === state.lives),
  );
  return { state, samples, last: samples.at(-1) };
}

test("a Koopa on the path can be jumped from the recorded 1-1 approach", async () => {
  const { state, samples, last } = await play(koopa, "jump_over_walker", 48);
  assert.equal(state.x, 528);
  assert.equal(state.walker.name, "red Koopa");
  assert.ok(samples.some((s) => !s.grounded));
  assert.ok(last.x > 610);
  assert.ok(last.nearby.some((a) => a.id === 109 && a.dx < 0));
});

test("Mario queues another jump while airborne and gets past the group", async () => {
  const { state, samples, last } = await play(group, "jump_on_landing", 58);
  assert.equal(state.x, 825);
  assert.equal(state.grounded, false);
  assert.ok(
    samples.some((s, i) => i && !s.grounded && samples[i - 1].grounded),
  );
  assert.ok(last.x > 945);
});

test("the staircase jump links a climb with a crossing of the next pit", async () => {
  const { state, samples } = await play(stairs, "jump_ledge_then_gap", 125);
  assert.equal(state.x, 1555);
  assert.ok(samples.some((s) => s.x >= 1664 && s.grounded));
});

test("the measured gap move lands beyond the far bank", async () => {
  const { state, samples } = await play(
    [...toWorld1Encounter, ...fixtures["cross-gap"].prefix],
    "jump_across_gap",
    80,
  );
  assert.equal(state.floorGap.widthTiles, 4);
  assert.ok(samples.some((s) => s.x >= 1152 && s.grounded));
});

test("Mario can turn back for a missed card and clear the map panel", async () => {
  const approach = [...fixtures["goal-card"].prefix, [130, 140]].map(([m, n]) =>
    step(m, n),
  );
  const start = (await batch(approach)).at(-1);
  assert.equal(start.x, 2792);
  const steps = moves(start).jump_back_to_card[1];
  const states = await batch([
    ...approach,
    { op: "play" },
    { op: "input", steps },
    { op: "step", frames: 115 },
    { op: "step", frames: 600 },
  ]);
  assert.equal(states.at(-2).phase, "course-clear");
  assert.equal(states.at(-1).clearedPanel, "1-1");
  assert.equal(states.at(-1).lives, start.lives);
});
