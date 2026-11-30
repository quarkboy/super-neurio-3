import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { toWorld1Encounter } from "./routes.ts";
import { heldMoves, observe } from "../service/smb3.ts";
import { enterSecondCourse } from "./encounter-host.ts";
import { departingSupport } from "../service/item-maneuver.ts";
import {
  reachAfterSecondCourse,
  exposeSkyMushroom,
  enterDesertFromWoodBlock,
} from "./world1-reference.ts";

export const starts = [64, 68, 72, 76, 80, 84, 91, 97, 103, 110];
export const snapshotHash = (p) =>
  createHash("sha256")
    .update(p.ram)
    .update(p.cart)
    .update(p.image)
    .digest("hex");
export const mushroomFork = {
  prefix: [
    ...toWorld1Encounter,
    [130, 37],
    [131, 5],
    [130, 31],
    [0, 2],
    [67, 32],
    [66, 4],
  ],
  landmark: 320,
  horizon: 320,
};
export const mushroomLandmarks = {
  "1-1": mushroomFork.landmark,
  "1-2": 619,
  "1-3": 1024,
  "1-4": 991,
  "2-1": 400,
  fortress: 603,
};
export async function setupMushroom(host, stage = "1-1") {
  let p;
  if (stage === "1-3" || stage === "2-1") {
    p = await reachAfterSecondCourse(host, "1-3");
    p = await host.next({ op: "play" });
    for (let t = 0; t < 276; t += 12) {
      host.send({
        op: "input",
        steps: heldMoves(observe(p), 12).right_hold[1],
      });
      p = await host.next({ op: "step", frames: 12 });
    }
    // Approach the wooden block from the left and bump it to expose the item.
    for (const mask of [
      130, 66, 130, 130, 131, 130, 66, 131, 131, 130, 130, 130, 130, 130, 130,
      130, 130,
    ])
      p = await host.next({ op: "step", mask, frames: 10 });
    if (stage === "2-1") {
      await enterDesertFromWoodBlock(host);
      for (const mask of [
        130, 130, 130, 130, 130, 130, 130, 130, 130, 131, 130, 130, 130, 131,
        130, 130, 130, 66, 130, 66, 66, 66, 66,
      ])
        p = await host.next({ op: "step", mask, frames: 8 });
      p = await host.next({ op: "step", mask: 131, frames: 7 });
    }
  } else if (stage === "1-4") {
    p = await exposeSkyMushroom(host);
  } else if (stage === "fortress") {
    p = await reachAfterSecondCourse(host, "fortress");
    p = await host.next({ op: "play" });
    for (let t = 0; t < 192; t += 12) {
      host.send({
        op: "input",
        steps: heldMoves(observe(p), 12).right_hold[1],
      });
      p = await host.next({ op: "step", frames: 12 });
    }
    for (const [mask, frames] of [
      [130, 24],
      [66, 8],
      [130, 8],
      [131, 16],
      [130, 24],
      [66, 34],
      [0, 2],
      [1, 6],
      [131, 6],
      [1, 2],
    ])
      p = await host.next({ op: "step", mask, frames });
  } else if (stage === "1-2") {
    p = await enterSecondCourse(host);
    p = await host.next({ op: "play" });
    for (let t = 0; t < 216; t += 36) {
      host.send({
        op: "input",
        steps: heldMoves(observe(p), 36)[
          t < 180 ? "right_hold" : "right_release"
        ][1],
      });
      p = await host.next({ op: "step", frames: 36 });
    }
    for (const [mask, frames] of [
      [130, 20],
      [0, 2],
      [66, 36],
      [0, 8],
      [1, 2],
      [131, 2],
      [1, 4],
      [131, 2],
      [1, 4],
    ])
      p = await host.next({ op: "step", mask, frames });
  } else
    for (const [mask, frames] of mushroomFork.prefix)
      p = await host.next({ op: "step", mask, frames });
  assert.ok(observe(p).nearby.some((a) => a.id === 13 && a.state === 2));
  await host.next({ op: "save", slot: "world1" });
}
export async function prepareMushroom(
  host,
  lead,
  approachFrames = 0,
  footing = false,
) {
  const initial = await host.next({ op: "load", slot: "world1" });
  let p = await host.next({
    op: "step",
    mask: 0,
    frames: lead - Math.abs(approachFrames),
  });
  if (footing && approachFrames) {
    // A standing order is available throughout this approach. A newly arriving
    // order at the nominal frame uses the original fixed-time path below.
    for (let i = 0; i < Math.abs(approachFrames); i++) {
      const state = observe(p);
      if (
        state.nearby?.some((a) => a.id === 13 && a.state === 2) &&
        departingSupport(state, approachFrames)
      )
        break;
      p = await host.next({
        op: "step",
        mask: approachFrames < 0 ? 66 : 130,
        frames: 1,
      });
    }
  } else if (approachFrames)
    p = await host.next({
      op: "step",
      mask: approachFrames < 0 ? 66 : 130,
      frames: Math.abs(approachFrames),
    });
  await host.next({ op: "save", slot: "practice" });
  return { ...p, approachLead: p.frame - initial.frame, approachFrames };
}

export function rawItem(p, slot) {
  const r = Buffer.from(p.ram, "base64");
  const pos = (lo, hi) => r[lo] + 256 * r[hi];
  return {
    frame: p.frame,
    targetActive: r[0x671 + slot] === 13 && r[0x661 + slot] === 2,
    targetX: pos(0x91 + slot, 0x76 + slot),
    targetY: pos(0xa3 + slot, 0x88 + slot),
    x: pos(0x90, 0x75),
    y: pos(0xa2, 0x87),
    suit: r[0xed],
    lives: r[0x736],
    dying: !!r[0xf1],
    tileset: r[0x70a],
  };
}

// Only the initially bound item may earn pickup credit. A slot can later be reused.
// PRG1 retires the mushroom on contact, then changes the suit on the next frame.
export function itemScorer(first, landmark = mushroomFork.landmark) {
  assert.ok(
    !first.dying &&
      first.suit === 0 &&
      first.targetActive &&
      first.x < landmark,
    "Item fork requires a living small Mario and the original active target before the landmark",
  );
  let previous = first,
    retired = false,
    nearRetirement = null,
    pickup = null,
    changedForm = false,
    failed = false,
    atLandmark = false;
  return {
    sample(r) {
      if (r.frame !== previous.frame + 1)
        throw Error("Missing mushroom scoring frame");
      if (!retired && !r.targetActive) {
        retired = true;
        if (
          Math.abs(previous.targetX - previous.x) <= 18 &&
          Math.abs(previous.targetY - previous.y) <= 32
        )
          nearRetirement = r.frame;
      }
      if (r.suit !== 0) changedForm = true;
      if (
        pickup === null &&
        nearRetirement !== null &&
        r.frame - nearRetirement <= 3 &&
        previous.suit === 0 &&
        r.suit === 1
      )
        pickup = r.frame;
      failed ||=
        r.dying || r.lives !== first.lives || r.tileset !== first.tileset;
      atLandmark ||= !failed && previous.x < landmark && r.x >= landmark;
      previous = r;
    },
    verdict() {
      return {
        pickup,
        retired,
        targetLost: retired && pickup === null,
        changedForm,
        failed,
        landmark: atLandmark,
        collect:
          atLandmark && !failed && pickup !== null && previous.suit === 1,
        skip: atLandmark && !failed && !changedForm && pickup === null,
      };
    },
  };
}
