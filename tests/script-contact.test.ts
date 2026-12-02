import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { openScriptSession } from "../scripts/script-session.ts";
import { observe } from "../service/smb3.ts";

// Fable's surviving branch up to the start of submitted script 21.
const approach = [
  'hold("RIGHT+B", 40)\nhold("RIGHT+B+A", 25)\nhold("RIGHT+B", 20)',
  'hold("RIGHT+B", 30)\nhold("RIGHT+B+A", 30)\nhold("RIGHT+B", 30)',
  'hold("RIGHT+B", 20)\nhold("RIGHT+B+A", 30)\nhold("RIGHT+B", 40)',
  'hold("RIGHT+B", 10)\nhold("RIGHT+B+A", 30)\nhold("RIGHT+B", 40)',
  'hold("RIGHT+B", 4)\nhold("RIGHT+B+A", 35)\nhold("RIGHT+B", 25)',
  'hold("RIGHT+B", 30)\nhold("RIGHT+B+A", 30)\nhold("RIGHT+B", 30)',
  'hold("RIGHT+B", 20)\nhold("RIGHT+B+A", 30)\nhold("RIGHT+B", 40)',
  'hold("RIGHT+B", 40)',
  'hold("RIGHT+B", 55)\nhold("RIGHT+B+A", 10)\nhold("RIGHT+B", 25)',
  'hold("RIGHT+B+A", 30)\nhold("RIGHT+B", 30)',
  'hold("RIGHT+B+A", 35)\nhold("RIGHT+B", 35)',
  "wait(40)",
  "wait(50)",
  'hold("RIGHT+B+A", 40)\nhold("RIGHT+B", 30)',
  'hold("RIGHT+B+A", 35)\nhold("RIGHT+B", 35)',
  'hold("LEFT", 16)\nwait(10)',
  'hold("LEFT+A", 12)\nhold("RIGHT+B+A", 25)\nhold("RIGHT+B", 30)',
];

test("Fable script 21 distinguishes the platform landing and both wall push-outs", async () => {
  const game = await openScriptSession({
    encounter: "course",
    deferReplay: true,
  });
  try {
    let state = game.view();
    for (const source of approach) {
      state = await game.submit(state.turn, source);
      assert.ok(state.ok);
    }
    const parent = state.checkpoint;
    const script =
      'hold("RIGHT+B", 14)\nhold("RIGHT+B+A", 3)\nhold("RIGHT+B", 40)';
    const full = await game.submit(state.turn, script);
    assert.ok(full.ok);
    assert.deepEqual(full.previous.split(" | ")[1].split(/, (?=\+)/), [
      "+2f landed, feet at (2148,368)",
      "+15f took off",
      "+44f wall clip, no footing, feet at (2252,371)",
      "+49f wall clip, no footing, feet at (2252,371)",
    ]);
    // The same script from the same point ends in the same game state and picture.
    // (This used to compare against one recorded fingerprint, which also covers the
    // encoded picture and so broke whenever the picture encoding changed.)
    const lastHash = () =>
      JSON.parse(readFileSync(join(game.dir, "turns.jsonl"), "utf8").trimEnd().split("\n").at(-1)).hash;
    const first = lastHash();
    assert.match(first, /^[0-9a-f]{64}$/);
    const again = await game.submit((await game.rewind(parent)).turn, script);
    assert.equal(again.previous, full.previous);
    assert.equal(lastHash(), first);

    // A player can pause on the contact frame or rewind to it.
    const start = await game.rewind(parent);
    const platform = await game.submit(start.turn, 'hold("RIGHT+B", 2)');
    assert.match(platform.scene, /grounded/);
    const clip = await game.submit(
      platform.turn,
      'hold("RIGHT+B", 12)\nhold("RIGHT+B+A", 3)\nhold("RIGHT+B", 27)',
    );
    assert.match(clip.scene, /wall clip, no footing/);
    const next = await game.submit(clip.turn, 'hold("RIGHT+B", 1)');
    assert.doesNotMatch(next.previous, /became airborne|landed|took off/);
    assert.equal((await game.rewind(clip.checkpoint)).scene, clip.scene);
  } finally {
    game.close();
  }
});

test("flat-room wall push-out works on either edge and preserves footing beside a wall", () => {
  const ram = Buffer.alloc(2048),
    cart = Buffer.alloc(8192, 0x80);
  ram[0x100] = 0xc0;
  ram[0x70a] = 1;
  ram[0xa2] = 19; // Feet at y=51 in tile row 3
  cart.set([0x25, 0x50, 0xa0, 0xe2, 0x2d, 0x53, 0xad, 0xf0], 0x1e94);
  const clipped = () =>
    observe({ ram: ram.toString("base64"), cart: cart.toString("base64") })
      .wallClip;
  for (const [x, foot, wallCol, floorCol] of [
    [20, 1, 2, 1],
    [28, 0, 1, 2],
  ]) {
    ram.fill(0x80, 0x603, 0x607);
    ram[0x90] = x;
    ram[0x603 + foot] = 0x79;
    ram[0x605] = 0x79;
    cart[48 + wallCol] = 0x79;
    cart[48 + floorCol] = 0x80;
    assert.equal(clipped(), true);
    ram[0x605] = 0x80;
    assert.equal(clipped(), false);
    ram[0x605] = 0x79;
    cart[48 + floorCol] = 0x51; // Top-only platform supports the feet after correction.
    assert.equal(clipped(), false);
  }
});
