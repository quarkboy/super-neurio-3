import assert from "node:assert/strict";
import { fixtures } from "./fixtures.ts";
import { enterWorld1Course } from "./world1-courses.ts";
import { observe } from "../service/smb3.ts";

// Ordinary controller history of GLM's surviving 1-4 branch through course
// frame 2287 (checkpoint 72, script frame 122). Only used to acquire fixtures.
const deckApproach = [
  [130, 40],
  [131, 60],
  [0, 190],
  [131, 25],
  [0, 10],
  [131, 25],
  [0, 240],
  [130, 10],
  [131, 40],
  [130, 25],
  [131, 45],
  [0, 30],
  [129, 30],
  [128, 90],
  [0, 210],
  [130, 15],
  [131, 40],
  [128, 45],
  [0, 80],
  [131, 60],
  [128, 30],
  [0, 170],
  [130, 10],
  [131, 50],
  [130, 30],
  [0, 20],
  [131, 40],
  [130, 30],
  [0, 110],
  [130, 15],
  [131, 60],
  [0, 40],
  [130, 15],
  [131, 45],
  [128, 20],
  [0, 30],
  [1, 60],
  [64, 40],
  [0, 40],
  [130, 30],
  [131, 30],
  [130, 3],
  [131, 45],
  [0, 14],
];

export async function prepareLandingStart(host, spec, onLevelLoad) {
  let p;
  const step = (mask, frames) => host.next({ op: "step", mask, frames });
  if (spec.course === "1-1") {
    const prefix = fixtures["goal-card"].prefix.slice(0, 21);
    const entry = fixtures["entrance-goomba"].prefix;
    for (const [m, n] of entry) p = await step(m, n);
    onLevelLoad?.(p);
    const remaining = prefix[entry.length - 1][1] - entry.at(-1)[1];
    if (remaining) p = await step(prefix[entry.length - 1][0], remaining);
    for (const [m, n] of prefix.slice(entry.length)) p = await step(m, n);
    p = await step(130, spec.advance);
  } else {
    assert.equal(spec.course, "1-4");
    p = await enterWorld1Course(host, "course-1-4");
    onLevelLoad?.(p);
    let remaining = spec.advance;
    for (const [m, n] of deckApproach) {
      if (!remaining) break;
      const count = Math.min(remaining, n);
      p = await step(m, count);
      remaining -= count;
    }
    assert.equal(remaining, 0);
    if (spec.advance === 2287)
      assert.deepEqual([observe(p).x + 8, observe(p).y + 32], [1369, 352]);
  }
  if (spec.brake) p = await step(64, spec.brake);
  if (spec.wait) p = await step(0, spec.wait);
  return p;
}
export const staticStarts = Array.from({ length: 20 }, (_, i) => ({
  course: "1-1",
  advance: 40 + (i >> 1),
  wait: i % 2,
}));
export const movingStarts = [2221, 2287].flatMap((advance) =>
  [0, 2, 4, 6, 8].map((wait) => ({
    course: "1-4",
    advance,
    brake: advance === 2221 ? 24 : 0,
    wait,
  })),
);
