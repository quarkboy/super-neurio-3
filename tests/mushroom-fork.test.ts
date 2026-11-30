import test from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  itemScorer,
  setupMushroom,
  prepareMushroom,
  rawItem,
  mushroomLandmarks,
  snapshotHash,
} from "../scripts/mushroom-fixture.ts";
import { openEncounterHost } from "../scripts/encounter-host.ts";
import { observe } from "../service/smb3.ts";
import {
  createFootingMotor,
  createItemMotor,
  departingSupport,
  itemMask,
} from "../service/item-maneuver.ts";
const start = {
  frame: 0,
  targetActive: true,
  targetX: 15,
  targetY: 8,
  x: 12,
  y: 8,
  suit: 0,
  lives: 4,
  dying: false,
  tileset: 1,
};

test("the 2-1 fixture distinguishes a verified pickup in the enclosure from a completed bypass", async () => {
  const host = await openEncounterHost(
    mkdtempSync(join(tmpdir(), "desert-mushroom-")),
  );
  try {
    await setupMushroom(host, "2-1");
    const start = await prepareMushroom(host, 34, 9, true);
    for (const { masks, frames, skip } of [
      { masks: [67, 131, 66, 66, 130], frames: 6, skip: false },
      { masks: [67, 131, 130, 130, 131, 131, 130], frames: 8, skip: true },
    ]) {
      let p = await host.next({ op: "load", slot: "practice" });
      assert.equal(snapshotHash(p), snapshotHash(start));
      const slot = observe(p).nearby.find(
        (actor) => actor.id === 13 && actor.state === 2,
      ).slot;
      const scorer = itemScorer(rawItem(p, slot), mushroomLandmarks["2-1"]);
      for (const mask of masks) {
        for (let t = 0; t < frames && !scorer.verdict().landmark; t++) {
          p = await host.next({ op: "step", mask, frames: 1 });
          scorer.sample(rawItem(p, slot));
        }
      }
      const v = scorer.verdict();
      assert.equal(v.failed, false);
      assert.equal(v.pickup === null, skip);
      assert.equal(v.skip, skip);
      assert.equal(v.landmark, skip);
      assert.equal(v.collect, false);
    }
  } finally {
    host.close();
  }
});
function run(seq, first = start) {
  const scorer = itemScorer(first, 40);
  let state = first;
  for (const patch of seq) {
    state = { ...state, ...patch, frame: state.frame + 1 };
    scorer.sample(state);
  }
  return scorer.verdict();
}
test("the fork credits contact, growth and reaching the landmark alive", () => {
  assert.throws(
    () => itemScorer({ ...start, dying: true }, 40),
    /living small Mario/,
  );
  const result = run([{ targetActive: false }, { suit: 1 }, { x: 40 }]);
  assert.ok(result.collect);
  assert.equal(result.targetLost, false);
  assert.equal(result.skip, false);
  assert.ok(run([{ x: 41 }]).skip);
  assert.equal(run([{ targetActive: false }, { suit: 1 }]).collect, false);
  assert.equal(
    run([{ targetActive: false }, { suit: 1 }, { x: 41, dying: true }]).collect,
    false,
  );
});
test("offscreen despawn, slot reuse and unrelated growth cannot earn pickup credit", () => {
  const far = { ...start, targetX: 300 };
  assert.equal(run([{ targetActive: false }, { x: 41 }], far).collect, false);
  const reuse = run(
    [
      { targetActive: false },
      { targetActive: true, targetX: 13 },
      { targetActive: false },
      { suit: 1 },
      { x: 41 },
    ],
    far,
  );
  assert.equal(reuse.collect, false);
  assert.equal(reuse.targetLost, true);
  assert.equal(reuse.skip, false);
  assert.equal(run([{ x: 41, lives: 3 }]).skip, false);
});

test("bypassing yields to an item in front moving along the route", () => {
  const s = { phase: "level-play", vx: 0 };
  const ahead = { dx: 16, dy: -32, vx: 1 };
  assert.equal(itemMask("continue", s, ahead), 0);
  assert.equal(itemMask("pursue", s, ahead), 130);
  assert.equal(itemMask("continue", s, { ...ahead, dx: 55 }), 130);
  assert.equal(itemMask("pursue", s, { dx: -20, dy: 0, vx: -1 }), 66);
  assert.equal(itemMask("continue", { ...s, phase: "dying" }, ahead), 0);
});

test("a grounded foot over the edge interrupts only outward travel", () => {
  const s = {
    x: 949,
    vx: 0,
    grounded: true,
    terrain: ["", "", "", "", "...####..."],
  };
  assert.ok(departingSupport(s, -1));
  assert.equal(departingSupport(s, 1), false);
  assert.equal(departingSupport({ ...s, grounded: false }, -1), false);
  assert.equal(departingSupport({ ...s, terrain: [] }, -1), false);
});

test("at a low wall the same motor can pursue immediately, wait to bypass, and cancel in flight", () => {
  const motor = createFootingMotor(undefined, true);
  const s = {
    phase: "level-play",
    grounded: true,
    x: 942,
    vx: 0,
    terrain: [
      "..........",
      "...#......",
      "...#......",
      "...#......",
      "##########",
    ],
  };
  const a = { dx: 18, dy: -25, vx: 0 };
  assert.equal(motor("continue", s, a), 0);
  assert.equal(motor("pursue", s, a), 131);
  assert.equal(motor("wait", { ...s, grounded: false }, a), 0);
  assert.equal(motor("continue", s, { ...a, dx: 55, vx: 1 }), 131);
  const gap = {
    ...s,
    terrain: [
      "..........",
      "...#......",
      "...#......",
      "...#......",
      "####.#####",
    ],
  };
  assert.equal(createFootingMotor(undefined, true)("pursue", gap, a), 130);
});

test("a detour brake persists on turnaround and is cleared by a replacement order", () => {
  const reasons = [];
  const motor = createItemMotor((reason) => reasons.push(reason));
  const state = {
    phase: "level-play",
    x: 537,
    vx: -2.5,
    grounded: true,
    terrain: ["", "", "", "", "..###"],
  };
  const left = { dx: -30, dy: 0, vx: -1 };
  assert.equal(motor("pursue", state, left), 130);
  const stable = { ...state, terrain: ["", "", "", "", "#####"] };
  assert.equal(motor("pursue", stable, left), 130);
  motor("continue", stable, left);
  assert.equal(motor("pursue", stable, left), 66);
  assert.equal(reasons.length, 1);
});

test("both maneuver references reach the same landmark from identical NES state", async () => {
  const h = await openEncounterHost(
    mkdtempSync(join(tmpdir(), "mushroom-reference-")),
  );
  try {
    await setupMushroom(h);
    const start = await prepareMushroom(h, 76);
    for (const choice of ["continue", "pursue"]) {
      let p = await h.next({ op: "load", slot: "practice" });
      assert.equal(snapshotHash(p), snapshotHash(start));
      const slot = observe(p).nearby.find((a) => a.id === 13).slot;
      const scorer = itemScorer(rawItem(p, slot)),
        motor = createItemMotor();
      let active = true;
      for (let t = 0; t < 320; t++) {
        const s = observe(p),
          a = active
            ? s.nearby.find((a) => a.slot === slot && a.id === 13)
            : null;
        active = !!a;
        p = await h.next({ op: "step", mask: motor(choice, s, a), frames: 1 });
        scorer.sample(rawItem(p, slot));
        if (scorer.verdict().failed || scorer.verdict().landmark) break;
      }
      const result = scorer.verdict();
      assert.equal(result.collect, choice === "pursue");
      assert.equal(result.skip, choice === "continue");
    }
  } finally {
    h.close();
  }
});
