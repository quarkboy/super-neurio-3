import test from "node:test";
import { courseCleared } from "../scripts/script-starts.ts";

test("1-2 requires its own new card and completed panel while retaining the 1-1 card", () => {
  const entrance = {
    lives: 4,
    firstCard: 1,
    secondCard: 0,
    secondPanelColumn: 0,
  };
  const award = {
    entered12: true,
    tileset: 3,
    endCardFlag: 128,
    secondCard: 2,
  };
  const map = {
    world: 1,
    lives: 4,
    tileset: 0,
    renderer: 192,
    mapOperation: 13,
    mapTravel: 0,
    mapX: 128,
    mapY: 32,
    mapTile: 0,
    firstCard: 1,
    secondCard: 2,
    secondPanelColumn: 128,
  };
  const passed = (m = map, e = entrance, a = award) =>
    courseCleared("course-1-2", m, e, a);
  assert.ok(passed());
  for (const change of [
    { mapX: 64 },
    { mapTravel: 1 },
    { secondPanelColumn: 0 },
    { secondCard: 3 },
    { firstCard: 0 },
  ])
    assert.equal(passed({ ...map, ...change }), false);
  assert.equal(passed(map, { ...entrance, secondCard: 2 }), false);
  assert.equal(passed(map, entrance, { ...award, entered12: false }), false);
});
import assert from "node:assert/strict";
import { batch, step } from "../scripts/batch.ts";
import { fixtures, evidence } from "../scripts/fixtures.ts";
import { canDecide, moves, outcome } from "../service/smb3.ts";

test("1-1 awards a card before updating Mario's map panel and restoring control", async () => {
  const fixture = fixtures["goal-card"];
  const history = [];
  const frames = new Map();
  // A fixed input replay also gives us the last frame before each transition.
  const route = [
    ...fixture.prefix,
    [130, 29],
    [131, 18],
    [130, 1],
    [130, 1],
    [130, 7],
    [0, 362],
    [0, 50],
    [0, 1],
    [0, 86],
    [0, 1],
  ];
  await batch(
    route.map(([mask, n]) => step(mask, n)),
    (packet, state) => {
      const raw = evidence(packet);
      frames.set(packet.frame, { raw, state });
      if (packet.frame < 1892) return;
      history.push(raw);
      assert.equal(
        fixture.success(raw, history),
        packet.frame === 2448,
        "frame " + packet.frame,
      );
    },
  );
  assert.equal(frames.get(628).raw.mapTile, 3); // TILE_PANEL1 at the original entrance
  assert.equal(fixture.start(frames.get(1892).raw), true);
  assert.ok(moves(frames.get(1892).state).jump_to_card);
  const before = frames.get(1939),
    collected = frames.get(1940);
  assert.equal(before.raw.firstCard, 0);
  assert.equal(collected.raw.firstCard, 3);
  assert.equal(collected.state.phase, "course-clear");
  assert.match(
    outcome(before.state, collected.state),
    /collected the goal card/,
  );
  assert.equal(canDecide(collected.state), false);
  assert.equal(frames.get(2360).raw.mapTile, 3);
  assert.equal(frames.get(2361).raw.panelColumn, 0x80);
  assert.equal(frames.get(2361).raw.mapTile, 0); // TILE_MARIOCOMP_P
  const { raw, state } = frames.get(2448);
  assert.equal(state.clearedPanel, "1-1");
  assert.equal(moves(state).enter, undefined);
  for (const wrong of [
    { mapX: 32 },
    { mapTile: 3 },
    { panelColumn: 0x40 },
    { firstCard: 0 },
  ])
    assert.equal(fixture.success({ ...raw, ...wrong }, history), false);
  assert.equal(
    fixture.success(raw, [history[0], raw]),
    false,
    "missing the level pickup",
  );
});

test("returning to World 1 after the pit death leaves 1-1 unawarded and uncleared", async () => {
  const history = [];
  await batch(
    [
      { op: "load", slot: "world1" },
      ...fixtures["death-to-map"].prefix.map(([m, n]) => step(m, n)),
      step(0, 309),
      { op: "quit" },
    ],
    (packet, state) => {
      const raw = evidence(packet);
      history.push(raw);
      assert.equal(fixtures["goal-card"].success(raw, history), false);
      assert.equal(state.clearedPanel, undefined);
      if (packet.frame === 750) {
        assert.equal(state.phase, "map-ready");
        assert.equal(raw.lives, 3);
        assert.equal(raw.firstCard, 0);
        assert.equal(raw.panelColumn & 0x80, 0);
      }
    },
  );
  assert.equal(history.at(-1).mapOperation, 13);
});
