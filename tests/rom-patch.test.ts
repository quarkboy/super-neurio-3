import assert from "node:assert/strict";
import { test } from "node:test";
import { applyIps, makeIps, readIps } from "../lib/emulator/ips.ts";
import { decodePng, encodePng } from "../lib/emulator/png.ts";

test("an IPS patch writes its records and leaves the rest of the ROM alone", () => {
  const rom = Buffer.alloc(64, 0x11);
  const patch = makeIps([{ offset: 4, data: Buffer.from([1, 2, 3]) }, { offset: 40, data: Buffer.from([9]) }]);
  const out = applyIps(rom, patch);
  assert.deepEqual([...out.subarray(3, 8)], [0x11, 1, 2, 3, 0x11]);
  assert.equal(out[40], 9);
  assert.equal(out.filter((v) => v === 0x11).length, 60);
  assert.equal(rom[4], 0x11, "the original buffer is not changed");
});

test("an IPS run-length record fills a stretch, and a record past the end grows the ROM", () => {
  const patch = Buffer.concat([Buffer.from("PATCH"), Buffer.from([0, 0, 2, 0, 0, 0, 4, 0xaa]), Buffer.from([0, 0, 9, 0, 1, 0x55]), Buffer.from("EOF")]);
  assert.deepEqual([...applyIps(Buffer.alloc(8), patch)], [0, 0, 0xaa, 0xaa, 0xaa, 0xaa, 0, 0, 0, 0x55]);
});

test("a file that is not an IPS patch, or is cut short, is refused", () => {
  assert.throws(() => applyIps(Buffer.alloc(8), Buffer.from("hello")), /Not an IPS patch/);
  assert.throws(() => applyIps(Buffer.alloc(8), Buffer.from("PATCH")), /without EOF/);
});

test("patches joined into one do what they do one after another, the later over the earlier", () => {
  const run = Buffer.concat([Buffer.from("PATCH"), Buffer.from([0, 0, 2, 0, 0, 0, 4, 0xaa]), Buffer.from("EOF")]);
  const drawn = makeIps([{ offset: 4, data: Buffer.from([1, 2]) }, { offset: 12, data: Buffer.from([9]) }]);
  const joined = makeIps([run, drawn].flatMap(readIps));
  const rom = Buffer.alloc(16, 0x11);
  assert.deepEqual(applyIps(rom, joined), applyIps(applyIps(rom, run), drawn));
  assert.deepEqual([...applyIps(rom, joined).subarray(2, 6)], [0xaa, 0xaa, 1, 2]);
  assert.throws(() => readIps(Buffer.from("PATCH")), /without EOF/);
});

test("a PNG written here reads back the same", () => {
  const rgba = Buffer.from(Array.from({ length: 3 * 2 * 4 }, (_, i) => (i * 37) & 255));
  const image = decodePng(encodePng(3, 2, rgba));
  assert.equal(image.width, 3);
  assert.equal(image.height, 2);
  assert.deepEqual(image.data, rgba);
});
