import assert from "node:assert/strict";
import test from "node:test";
import { buildSectors, dropFooting, HAZARD, HIDDEN, isRide, sectorRoute } from "../lib/planner/platform-sectors.ts";

// A 16-column shaft: floor on the bottom row, a steerable lift at columns 4-5 of row 15,
// and a band of spikes on row 6 with a gap over columns 9-11.
function shaft() {
  const cols = 16, rows = 20, tiles = Array(cols * rows).fill(0);
  for (let c = 0; c < cols; c++) tiles[19 * cols + c] = 2;
  tiles[15 * cols + 4] = tiles[15 * cols + 5] = 2;
  for (let c = 0; c < cols; c++) if (c < 9 || c > 11) tiles[6 * cols + c] = HAZARD;
  return { cols, d: buildSectors(cols, rows, tiles, false, [{ col: 4, row: 15, kind: "any" }]) };
}

test("a steerable lift is not ridden up close under spikes, only through the gap in them", () => {
  const { cols, d } = shaft();
  const ride = (c: number, r: number) => isRide(d.tiles[r * cols + c]);
  assert.equal(ride(4, 12), true);
  assert.equal(ride(4, 11), true);
  // Within four rows of the spikes a turning hop is fatal.
  for (const r of [7, 8, 9, 10]) assert.equal(ride(4, r), false, "row " + r);
  // Under the gap the lift goes on up, and through it.
  assert.equal(ride(10, 8), true);
  assert.equal(ride(10, 5), true);
});

test("a fall is measured to the first floor under it, through a lift's ride", () => {
  const { d } = shaft();
  assert.deepEqual(dropFooting(d, { x: 40, feet: 100 }), { x: 40, feet: 304 });
  assert.deepEqual(dropFooting(d, { x: 72, feet: 100 }), { x: 72, feet: 240 });
});

test("a hidden block in the floor above is not a hole to jump up through", () => {
  const cols = 12, rows = 12;
  const room = (hole: number) => {
    const tiles = Array(cols * rows).fill(0);
    for (let c = 0; c < cols; c++) tiles[10 * cols + c] = tiles[6 * cols + c] = tiles[0 * cols + c] = 2;
    tiles[6 * cols + 3] = hole;
    return buildSectors(cols, rows, tiles);
  };
  const up = (d) => sectorRoute(d, { x: 56, feet: 160 }, { x: 88, feet: 96 }, 0, false);
  assert.ok(up(room(0)), "an open hole is a way up");
  assert.equal(up(room(HIDDEN)), null);
});
