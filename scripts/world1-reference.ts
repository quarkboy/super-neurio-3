import assert from "node:assert/strict";
import { enterSecondCourse } from "./encounter-host.ts";
import { observe } from "../service/smb3.ts";
import { evidence } from "./fixtures.ts";

// Fixture transport from the 1-3 wood block. Obtain and use the retail game's
// whistle, then enter the first World 2 panel as small Mario.
export async function enterDesertFromWoodBlock(host) {
  const advance = async (steps) => {
    let p;
    for (const [mask, frames] of steps)
      p = await host.next({ op: "step", mask, frames });
    return p;
  };
  const house = await advance([
    [130, 16],
    [66, 16],
    [131, 16],
    [130, 16],
    [131, 32],
    [130, 48],
    [131, 48],
    [130, 32],
    [131, 32],
    [130, 48],
    [131, 32],
    [66, 16],
    [0, 24],
    [131, 12],
    [32, 310],
    [130, 76],
    [131, 22],
    [130, 192],
    [0, 600],
  ]);
  assert.equal(evidence(house).tileset, 7);
  const reward = await advance([
    [128, 70],
    [0, 8],
    [2, 2],
    [0, 180],
    [1, 2],
    [0, 160],
    [2, 2],
    [0, 100],
  ]);
  assert.equal(Buffer.from(reward.cart, "base64")[0x1d80], 12);
  const warp = await advance([
    [2, 2],
    [0, 90],
    [1, 2],
    [0, 520],
  ]);
  assert.equal(observe(warp).world, 9);
  const entry = await advance([
    [128, 32],
    [0, 8],
    [1, 4],
    [0, 330],
    [128, 32],
    [0, 8],
    [16, 32],
    [0, 8],
    [16, 32],
    [0, 8],
    [1, 3],
    [0, 110],
  ]);
  const s = observe(entry),
    cart = Buffer.from(entry.cart, "base64");
  assert.ok(
    s.phase === "level-play" &&
      s.world === 2 &&
      s.form === "Small" &&
      evidence(entry).tileset === 9 &&
      cart[0x1976] === 96 &&
      cart[0x197a] === 64,
  );
  return entry;
}

// Offline fixture acquisition only. The decision service never receives or runs this route.
export const secondCourseReference = [
  [130, 135],
  [131, 24],
  [130, 32],
  [131, 32],
  [130, 32],
  [66, 16],
  [131, 24],
  [130, 40],
  [131, 32],
  [130, 48],
  [131, 16],
  [130, 32],
  [131, 32],
  [130, 40],
  [131, 32],
  [130, 8],
  [66, 40],
  [131, 24],
  [130, 24],
  [131, 8],
  [130, 32],
  [131, 16],
  [130, 40],
  [131, 8],
  [130, 80],
  [131, 16],
  [130, 8],
  [66, 8],
  [130, 8],
  [66, 8],
  [131, 24],
  [130, 88],
  [131, 32],
  [130, 32],
  [131, 8],
  [130, 24],
  [131, 24],
  [130, 64],
  [131, 32],
  [130, 32],
  [131, 24],
  [130, 16],
];
export async function reachAfterSecondCourse(
  host,
  destination: "1-3" | "1-4" | "fortress",
) {
  await enterSecondCourse(host);
  let p;
  for (const [mask, frames] of secondCourseReference)
    p = await host.next({ op: "step", mask, frames });
  const clear = evidence(p),
    card = Buffer.from(p.cart, "base64")[0x1d9d];
  assert.ok(
    observe(p).phase === "course-clear" &&
      clear.endCardFlag & 128 &&
      [1, 2, 3].includes(card),
  );
  for (let i = 0; i < 40 && observe(p).phase !== "map-ready"; i++)
    p = await host.next({ op: "step", mask: 0, frames: 18 });
  const map = evidence(p),
    cart = Buffer.from(p.cart, "base64");
  assert.ok(
    observe(p).phase === "map-ready" &&
      map.mapX === 128 &&
      map.mapY === 32 &&
      map.mapTile === 0 &&
      cart[0x1d08] & 128 &&
      cart[0x1d9d] === card,
  );
  const road =
    destination === "fortress"
      ? [
          [32, 32],
          [0, 12],
          [32, 32],
          [0, 12],
          [64, 32],
        ]
      : destination === "1-4"
        ? [
            [32, 32],
            [0, 12],
            [128, 32],
          ]
        : [[128, 32]];
  for (const [mask, frames] of [...road, [0, 12], [1, 3], [0, 100]])
    p = await host.next({ op: "step", mask, frames });
  const stage = Buffer.from(p.cart, "base64");
  const [y, x, tiles] =
    destination === "fortress"
      ? [96, 96, 2]
      : destination === "1-4"
        ? [64, 160, 4]
        : [32, 160, 1];
  assert.ok(
    observe(p).phase === "level-play" &&
      stage[0x1976] === y &&
      stage[0x197a] === x &&
      evidence(p).tileset === tiles,
  );
  return p;
}

// Normal controller samples at 12-frame intervals to reach the ledge above the item.
export async function exposeSkyMushroom(host) {
  await reachAfterSecondCourse(host, "1-4");
  let p = await host.next({ op: "play" });
  const approach = [
    130, 130, 130, 130, 130, 131, 130, 66, 130, 0, 66, 66, 130, 66, 130, 0, 0,
    0, 131, 131, 130, 130, 130, 130, 130, 131, 131, 130, 130, 0, 131, 131, 130,
    130, 0, 131, 130, 66, 130, 66, 0, 66, 130, 0, 0, 0, 66, 130, 131, 131, 66,
    130, 130, 130, 131, 131, 131, 130, 130, 131, 130, 130, 131, 130, 66, 131, 0,
    66, 131, 131, 130, 66, 131, 66, 0, 0, 66, 0, 130, 0, 0, 131, 131, 130, 66,
    0, 130, 131, 131, 66, 66, 130, 131, 131, 130, 66, 66, 130, 0, 0, 130, 131,
    131, 130, 130, 131, 131, 66, 0, 0, 0, 130, 66, 131, 131, 0, 130, 130,
  ];
  for (const mask of approach)
    p = await host.next({ op: "step", mask, frames: 12 });
  assert.equal(observe(p).x, 937);
  // Drop onto the lower ledge and hit the item brick from below.
  for (const [mask, frames] of [
    [130, 86],
    [0, 4],
    [66, 30],
    [0, 2],
    [1, 2],
    [131, 6],
  ])
    p = await host.next({ op: "step", mask, frames });
  return p;
}
