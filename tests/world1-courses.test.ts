import test from "node:test";
import assert from "node:assert/strict";
import { world1Courses, world1Result } from "../scripts/world1-courses.ts";

const entrance = {
  lives: 4,
  firstCard: 0,
  completionColumn: 0,
  hammerBro: 3,
  inventoryCount: 0,
};
const ready = {
  world: 1,
  lives: 4,
  tileset: 0,
  renderer: 192,
  mapOperation: 13,
  mapTravel: 0,
};
test("World 1 panels require a new card, the correct completion column and a flipped tile", () => {
  for (const [id, spec] of Object.entries(world1Courses).filter(
    ([, s]) => !s.goal,
  )) {
    const result = (overrides = {}) =>
      world1Result(
        id,
        {
          ...ready,
          mapX: spec.x,
          mapY: spec.y,
          completionColumn: spec.panelBit,
          mapCell: 0,
          firstCard: 2,
          ...overrides,
        },
        entrance,
      );
    assert.match(result(), /retained/);
    for (const change of [
      { mapX: 0 },
      { mapY: 0 },
      { firstCard: 0 },
      { mapCell: spec.tile },
      { completionColumn: 0 },
      { mapOperation: 0 },
      { lives: 3 },
    ])
      assert.equal(result(change), "");
  }
});
test("A whistle exit, boss defeat alone, and empty Hammer Bro square cannot score as boss wins", () => {
  const fort = {
    ...ready,
    mapX: 96,
    mapY: 96,
    mapCell: 0x67,
    completionColumn: 8,
  };
  assert.equal(world1Result("course-1-fortress", fort, entrance), "");
  assert.match(
    world1Result("course-1-fortress", { ...fort, mapCell: 0x60 }, entrance),
    /Boom Boom/,
  );
  const bro = {
    ...ready,
    mapX: 160,
    mapY: 128,
    hammerBro: 0,
    inventoryCount: 0,
  };
  assert.equal(world1Result("course-1-hammer-bro", bro, entrance), "");
  assert.match(
    world1Result(
      "course-1-hammer-bro",
      { ...bro, inventoryCount: 1 },
      entrance,
    ),
    /chest/,
  );
  const ship = { ...ready, tileset: 10, koopalingActive: true, wandState: 2 };
  assert.equal(world1Result("course-1-airship", ship, entrance), "");
  assert.match(
    world1Result("course-1-airship", { ...ship, wandState: 3 }, entrance),
    /wand/,
  );
});
