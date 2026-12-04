import assert from "node:assert/strict";
import test from "node:test";
import { EntranceMemory, grownVines, VINE_BLOCK, VINE_TILE, vineBlocks, vineTarget } from "../lib/planner/stage-routes.ts";

// A two-screen room of open sky with a cloud ledge (a platform top) at row 9.
function room() {
  const cart = Buffer.alloc(8192, 0xc5), ram = Buffer.alloc(2048);
  cart.fill(0xff, 0x1e94, 0x1e9c);
  cart[0x1e97] = 0xe0;
  const set = (col: number, row: number, tile: number) => { cart[(col >> 4) * 432 + row * 16 + (col & 15)] = tile; };
  set(19, 9, 0xe6);
  const pipe = { name: "pipe", x: 304, y: 80 };
  return { cart, ram, set, pipe, room: { key: "sky", width: 512, verticalRows: 0, portals: [pipe] } };
}
const standing = { x: 300, feet: 384 };

test("an unbumped vine brick under an exit becomes the first thing to do", () => {
  const { cart, set, room: sky } = room();
  set(19, 20, VINE_BLOCK);
  assert.deepEqual(vineBlocks(cart, 32), [{ x: 312, y: 320 }]);
  assert.deepEqual(vineTarget(sky, cart, standing, new EntranceMemory()),
    { name: "Bump the brick from below", kind: "vine", x: 312, y: 320 });
});

test("a vine brick with no exit above it is left alone", () => {
  const { cart, set, room: sky, pipe } = room();
  set(19, 20, VINE_BLOCK);
  pipe.y = 400;
  assert.equal(vineTarget(sky, cart, standing, new EntranceMemory()), null);
  pipe.y = 80;
  pipe.x = 100;
  assert.equal(vineTarget(sky, cart, standing, new EntranceMemory()), null);
});

test("a grown vine is one column and replaces the brick as the target", () => {
  const { cart, set, room: sky } = room();
  set(19, 20, 0x5f);
  for (let row = 10; row < 20; row++) set(19, row, VINE_TILE);
  assert.deepEqual(grownVines(cart, 32), [{ x: 312, top: 160, bottom: 320 }]);
  assert.deepEqual(vineTarget(sky, cart, standing, new EntranceMemory()),
    { name: "Climb the vine", kind: "climb", x: 312, y: 160 });
  // At the top there is nothing left to climb.
  assert.equal(vineTarget(sky, cart, { x: 312, feet: 175 }, new EntranceMemory()), null);
});

test("a vine still growing is targeted where the ledge above will stop it", () => {
  const { cart, ram, set, room: sky } = room();
  set(19, 20, 0x5f);
  for (let row = 17; row < 20; row++) set(19, row, VINE_TILE);
  const brickTop = { x: 312, feet: 320 };
  assert.equal(vineTarget(sky, cart, brickTop, new EntranceMemory(), ram)?.y, 272);
  ram[0x671] = 0x1f; ram[0x661] = 2; ram[0x91] = 304 & 255; ram[0x76] = 304 >> 8;
  assert.equal(vineTarget(sky, cart, brickTop, new EntranceMemory(), ram)?.y, 160);
});
