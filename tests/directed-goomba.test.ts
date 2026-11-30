import test from "node:test";
import assert from "node:assert/strict";
import { openGoombaDemo, scoreGoomba } from "../scripts/directed-goomba.ts";
import { terrainStarts } from "../scripts/goomba-terrain-starts.ts";

const walking = {
  x: 0,
  y: 384,
  air: false,
  live: true,
  id: 114,
  state: 2,
  targetX: 80,
  targetY: 400,
  vy: 0,
  supported: true,
  targetSupported: true,
};
const front = [walking, { ...walking, x: 65, air: true, y: 360, vy: 32 }];
const tail = Array.from({ length: 12 }, () => ({ ...walking, x: 112 }));
const hit = [
  { ...walking, x: 76, y: 373, air: true, state: 3 },
  { ...walking, x: 80, air: true, state: 7 },
];

test("only an uninterrupted live bypass or the bound Goomba's squash scores", () => {
  assert.equal(scoreGoomba([...front, ...tail]), "spare");
  assert.equal(
    scoreGoomba([...front, ...hit, ...tail.map((f) => ({ ...f, state: 0 }))]),
    "stomp",
  );
  for (const state of [0, 3]) {
    assert.equal(
      scoreGoomba([...front, { ...walking, state }, ...tail]),
      "lost original Goomba",
    );
  }
  assert.equal(
    scoreGoomba([...front, { ...walking, id: 12 }, ...hit, ...tail]),
    "lost original Goomba",
  );
});

test("squashing the Goomba without surviving the landing cannot score", () => {
  assert.equal(
    scoreGoomba([...front, ...hit, ...tail.slice(0, 11)]),
    "no safe finish",
  );
  assert.equal(
    scoreGoomba([...front, ...hit, ...tail, { ...walking, live: false }]),
    "died or interrupted",
  );
});

test("vertical misses, a falling Goomba and a near-bank landing cannot score", () => {
  assert.equal(
    scoreGoomba([
      ...front,
      ...hit.map((f) => ({ ...f, targetY: 285 })),
      ...tail,
    ]),
    "unverified hit",
  );
  assert.equal(
    scoreGoomba([
      ...front,
      ...tail.map((f) => ({ ...f, targetSupported: false })),
    ]),
    "Goomba lacks footing",
  );
  assert.equal(scoreGoomba([...front, ...tail], 150), "no safe finish");
});

for (const [id, footDy, width, pass] of [
  ["ledge", 48, 0, true],
  ["hillside", -15, 0, true],
  ["hillsideClose", -29, 0, null],
  ["narrowPit", 0, 32, true],
  ["widePit", 0, 160, false],
]) {
  test("native terrain orders: " + id, async () => {
    const demo = await openGoombaDemo(terrainStarts[id]);
    try {
      assert.equal(demo.initial.goombaFootDy, footDy);
      const gaps = demo.initial.gaps;
      assert.deepEqual(
        gaps.map((g) => g.right - g.left),
        width ? [width] : [],
      );
      if (width) {
        assert.deepEqual(
          gaps[0],
          width === 32 ? { left: 112, right: 144 } : { left: 48, right: 208 },
        );
        assert.match(demo.view().scene, /Far bank at x=/);
      }
      for (const order of ["stomp", "spare"]) {
        const before = await demo.inspect();
        const move = await demo.execute(order);
        // A future maneuver library may also solve the crowded hillside start.
        if (pass !== null)
          assert.equal(move.outcome, pass ? order : "no verified arc");
        if (move.outcome === order) {
          assert.ok(
            move.frames > 0 && move.finish.live && move.finish.supported,
          );
          if (width) assert.ok(move.finish.x + 4 >= gaps[0].right);
          if (order === "spare")
            assert.ok(move.finish.state === 2 && move.finish.targetSupported);
          else assert.ok(move.contactFrame > 0);
        } else {
          assert.equal(move.outcome, "no verified arc");
          const after = await demo.inspect();
          for (const field of ["frame", "ram", "cart", "mask", "timeline"])
            assert.equal(after[field], before[field]);
          assert.deepEqual(move.inputs, []);
          assert.equal(move.frames, 0);
        }
      }
    } finally {
      demo.close();
    }
  });
}
