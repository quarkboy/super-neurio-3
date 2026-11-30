import assert from "node:assert/strict";
import { copyFileSync, existsSync, mkdirSync } from "node:fs";
import { join } from "node:path";
import { openEncounterHost } from "./encounter-host.ts";
import { toWorld1Panel } from "./routes.ts";
import { evidence } from "./fixtures.ts";

// PRG1 coordinates in map pixels, the native map tile, and entrance tileset.
export const world1Courses = {
  "course-1-3": { x: 160, y: 32, tile: 5, tileset: 1, panelBit: 0x80 },
  "course-1-4": { x: 160, y: 64, tile: 6, tileset: 4, panelBit: 0x20 },
  "course-1-fortress": {
    x: 96,
    y: 96,
    tile: 0x67,
    tileset: 2,
    panelBit: 0x08,
    goal: "Defeat Boom Boom, collect the orb and return to the ruined fortress.",
  },
  "course-1-5": { x: 64, y: 160, tile: 7, tileset: 14, panelBit: 1 },
  "course-1-6": { x: 128, y: 160, tile: 8, tileset: 4, panelBit: 1 },
  "course-1-hammer-bro": {
    x: 160,
    y: 128,
    tile: 0x47,
    tileset: 3,
    goal: "Defeat the roaming Hammer Bro and claim the chest.",
  },
  "course-1-airship": {
    x: 192,
    y: 128,
    tile: 0xc9,
    tileset: 10,
    goal: "Cross the airship, defeat Larry and recover the royal wand.",
  },
};

// The scripting trials use a continuous 1-1 to 1-2 transition and score
// Mario's second card. The motor benchmark isolates both numbered entrances.
export const isolatedWorld1Courses = {
  "course-1-1": { x: 64, y: 32, tile: 3, tileset: 1, panelBit: 0x80 },
  "course-1-2": { x: 128, y: 32, tile: 4, tileset: 3, panelBit: 0x80 },
  ...world1Courses,
};

export async function enterWorld1Course(host, encounter) {
  const spec = isolatedWorld1Courses[encounter];
  const setupDir = join(host.dir, "entrance");
  const saved = join(setupDir, "run/practice.state");
  if (!existsSync(saved)) {
    mkdirSync(setupDir, { recursive: true });
    const setup = await openEncounterHost(setupDir);
    try {
      for (const [mask, frames] of toWorld1Panel)
        await setup.next({ op: "step", mask, frames });
      await setup.next({ op: "world1_map_fixture", x: spec.x, y: spec.y });
      let p = await setup.next({ op: "step", mask: 0, frames: 4 });
      assert.equal(evidence(p).mapTile, spec.tile);
      if (encounter === "course-1-hammer-bro") {
        const cart = Buffer.from(p.cart, "base64");
        assert.deepEqual(
          [cart[0x1f17], cart[0x1efb], cart[0x1eed]],
          [3, spec.x, spec.y],
        );
      }
      await setup.next({ op: "step", mask: 1, frames: 3 });
      if (encounter === "course-1-airship") {
        // Dismiss the king's introductory dialogue and wait for the boarding
        // cutscene to release control on the playable deck.
        let boarded = false;
        for (let t = 10; t <= 1400; t += 10) {
          p = await setup.next({
            op: "step",
            mask: t > 200 && t % 40 === 0 && !boarded ? 1 : 0,
            frames: 10,
          });
          const raw = evidence(p);
          if (raw.tileset === 10 && raw.renderer === 0xa0) boarded = true;
          if (boarded && raw.renderer === 0xc0 && raw.tileset === 10) break;
        }
        assert.ok(boarded && evidence(p).renderer === 0xc0);
      } else p = await setup.next({ op: "step", mask: 0, frames: 80 });
      const raw = evidence(p),
        cart = Buffer.from(p.cart, "base64");
      assert.deepEqual(
        [
          raw.world,
          raw.tileset,
          raw.renderer,
          raw.lives,
          raw.dying,
          cart[0x197a],
          cart[0x1978],
          cart[0x1976],
        ],
        [1, spec.tileset, 0xc0, 4, 0, spec.x, 0, spec.y],
      );
      await setup.next({ op: "save", slot: "practice" });
    } finally {
      setup.close();
    }
  }
  const slot = join(host.dir, "run");
  mkdirSync(slot, { recursive: true });
  copyFileSync(saved, join(slot, "world1.state"));
  return host.next({ op: "load", slot: "world1" });
}

export function world1Result(encounter, raw, entrance) {
  const spec = isolatedWorld1Courses[encounter];
  if (!spec || raw.world !== 1 || raw.lives < entrance.lives) return "";
  if (encounter === "course-1-airship")
    return raw.tileset === 10 && raw.wandState >= 3 && raw.wandState <= 7 && raw.koopalingActive
      ? "Recovered Larry's wand"
      : "";
  if (
    raw.tileset !== 0 ||
    raw.renderer !== 0xc0 ||
    raw.mapOperation !== 13 ||
    raw.mapTravel !== 0 ||
    raw.mapX !== spec.x ||
    raw.mapY !== spec.y
  )
    return "";
  if (encounter === "course-1-hammer-bro")
    return entrance.hammerBro === 3 &&
      raw.hammerBro === 0 &&
      raw.inventoryCount > entrance.inventoryCount
      ? "Defeated Hammer Bro and collected chest"
      : "";
  if (
    entrance.completionColumn & spec.panelBit ||
    !(raw.completionColumn & spec.panelBit)
  )
    return "";
  if (encounter === "course-1-fortress")
    return raw.mapCell === 0x60
      ? "Defeated Boom Boom and cleared fortress"
      : "";
  return [0, 0x40, 0x80].includes(raw.mapCell) &&
    entrance.firstCard === 0 &&
    [1, 2, 3].includes(raw.firstCard)
    ? "Goal card retained on cleared " + encounter.slice(7) + " map panel"
    : "";
}
