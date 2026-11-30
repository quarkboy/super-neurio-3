import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { copyFileSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { openEncounterHost } from "../scripts/encounter-host.ts";
import { evidence } from "../scripts/fixtures.ts";
import { pyramidPanelCleared, pyramidResult } from "../scripts/pyramid-result.ts";
import { verifyPyramid } from "../scripts/verify-pyramid.ts";
import { StageRouteAdvisor } from "../scripts/search-stage.ts";
import { CourseAtlas, menu, position, SeenMemory } from "../service/course-motor.ts";
import { PassageMemory, passagePercept } from "../service/passage-memory.ts";
import { CorridorExplorer } from "../service/corridor-explorer.ts";
import { terrainCell, tileAt } from "../service/smb3.ts";

const entranceState = "states/world2-pyramid.state";
const digest = (packet) => createHash("sha256").update(packet.ram).update(packet.cart).digest("hex");

test("the paused advisor replans after an override and identifies the playable door and overhead pipe", {
  skip: !existsSync(entranceState) && "Needs the local World 2 pyramid practice state",
}, async () => {
  const dir = mkdtempSync(join(tmpdir(), "pyramid-advisor-"));
  const probeDir = join(dir, "probe");
  mkdirSync(probeDir);
  const live = await openEncounterHost(dir), probe = await openEncounterHost(probeDir);
  try {
    mkdirSync(join(dir, "run"), { recursive: true });
    copyFileSync(entranceState, join(dir, "run/world1.state"));
    let p = await live.next({ op: "load", slot: "world1" });
    const atlas = new CourseAtlas([p]), seen = new SeenMemory(), advisor = new StageRouteAdvisor();
    const suggest = () => advisor.suggest(live, probe, p, atlas.room(p), seen.entrances, 32);
    const first = await suggest();
    assert.equal(first?.target.name, "door");
    assert.equal(first.target.y, 336, "one entrance for both tiles of the exterior door");
    assert.ok(first.screenGoal.length > 0);
    assert.deepEqual(await suggest(), first);
    advisor.selected(false);
    p = await live.next({ op: "step", mask: 0, frames: 7 });
    const next = await suggest();
    assert.equal(next?.move.hash, digest(p));
    assert.notEqual(next.move.hash, first.move.hash);
    assert.equal(next.target.name, "door");
    // Move the fixture to the last pipe approach. The advisor gets the live
    // snapshot and discovers the interaction with its own private emulator.
    const route = JSON.parse(readFileSync(new URL("./data/pyramid-clear.json", import.meta.url), "utf8"));
    p = await live.next({ op: "load", slot: "world1" });
    let left = 2299;
    for (const [mask, count] of route.steps) {
      if (!left) break;
      const frames = Math.min(left, count);
      p = await live.next({ op: "step", mask, frames });
      left -= frames;
    }
    const pipe = await suggest();
    assert.equal(pipe?.target.name, "pipe");
    assert.match(pipe.screenGoal, /Reach the pipe/);
    assert.match(pipe.move.name, /^enter/);
    assert.equal(pipe.move.hash, digest(p));
  } finally {
    live.close();
    probe.close();
    rmSync(dir, { recursive: true, force: true });
  }
});

test("the autonomous route earns a card and returns to the newly cleared pyramid panel", {
  skip: !existsSync(entranceState) && "Needs the local World 2 pyramid practice state",
}, async () => {
  const route = JSON.parse(readFileSync(new URL("./data/pyramid-clear.json", import.meta.url), "utf8"));
  assert.deepEqual(await verifyPyramid(route), {
    awardFrame: 2631, awardedCard: 2, clearFrame: 3153, lives: 8,
    endHash: "e4344a80989be2b9cd520c661f1d3f404080d2497d218aa0e1c95739e241050a",
  });
});

test("trial 6 crosses the shell opening, then the explorer backtracks and lands on the upper path", {
  skip: !existsSync(entranceState) && "Needs the local World 2 pyramid practice state",
}, async () => {
  const route = JSON.parse(readFileSync(new URL("./data/pyramid-shell-route.json", import.meta.url), "utf8"));
  const dir = mkdtempSync(join(tmpdir(), "pyramid-shell-"));
  const host = await openEncounterHost(dir);
  try {
    mkdirSync(join(dir, "run"), { recursive: true });
    copyFileSync(entranceState, join(dir, "run/practice.state"));
    let packet = await host.next({ op: "load", slot: "practice" });
    assert.equal(digest(packet), route.startHash);
    const entrance = { ...evidence(packet), panelCleared: pyramidPanelCleared(packet) };
    assert.equal(entrance.panelCleared, false);
    const memory = new PassageMemory();
    const seen = new SeenMemory();
    let frame = 0;
    const events = [];
    for (const [mask, length] of route.steps) {
      for (let left = length; left > 0;) {
        const frames = frame < 3243 ? Math.min(left, 3243 - frame) : 1;
        packet = await host.next({ op: "step", mask, frames });
        frame += frames;
        left -= frames;
        seen.observe(packet);
        if (frame < 3243) continue;
        for (const event of memory.observe(passagePercept(packet))) events.push({ frame, ...event });
        const ram = Buffer.from(packet.ram, "base64");
        const cart = Buffer.from(packet.cart, "base64");
        if (frame === 3243) assert.ok(!ram.subarray(0x661, 0x666).includes(4));
        if (frame >= 3279 && frame <= 3404) {
          assert.equal(ram[0x664], 4, `held shell at frame ${frame}`);
          assert.equal(ram[0x674], 0x70);
        }
        if (frame === 3423) assert.equal(tileAt(cart, 44, 25), 0x67);
        if (frame === 3424) {
          assert.equal(terrainCell(cart, 44, 25), ".");
          assert.equal(tileAt(cart, 44, 24), 0x67);
        }
        if (frame === 3468) {
          assert.equal(ram[0x664], 5);
          const atlas = new CourseAtlas([packet]);
          const options = await menu(host, packet, atlas.room(packet), null, true, new SeenMemory(), 8);
          const advice = memory.advise(options.considered);
          assert.ok(advice?.move);
          assert.match(advice.text, /pass through.*to the right/);
          assert.ok(options.byId.has(advice.move));
          assert.deepEqual(memory.advise(options.considered), advice);
          // Test the suggestion on a branch, then resume the archived inputs.
          // The same checkpoint provides the real death/map-return control.
          await host.next({ op: "save", slot: "practice" });
          let inside = false, crossed = false;
          for (const button of options.byId.get(advice.move).masks) {
            const trial = await host.next({ op: "step", mask: button, frames: 1 });
            const { x, feet } = position(trial);
            if (feet !== 416 || x < 704) inside = false;
            else if (x < 720) inside = true;
            else if (inside) crossed = true;
          }
          assert.ok(crossed, "the suggested maneuver must actually traverse the opening");
          await host.next({ op: "load", slot: "practice" });
        }
        if (frame === 3504) {
          assert.equal(position(packet).x, 724);
          assert.match(memory.advise({}).text, /Explore the right corridor/);
        }
      }
    }
    assert.equal(frame, 3577);
    assert.equal(digest(packet), route.endHash);
    assert.deepEqual(events.map(({ kind, col, row }) => [kind, col, row]), [
      ["opened", 44, 25], ["crossed", 44, 25],
    ]);
    assert.equal(events[0].frame, 3424);
    // At the closed end of the lower corridor, use fresh motor menus from
    // the current pose each turn. Only actual emulator frames update memory.
    const atlas = new CourseAtlas([packet]);
    assert.match(memory.advise({})?.text, /Return to the ledge at \(584, 336\)/);
    let reachedUpper = false;
    let continuation = null;
    for (let turn = 0; turn < 12; turn++) {
      const options = await menu(host, packet, atlas.room(packet), continuation, true, seen, 8);
      const advice = memory.advise(options.considered);
      assert.ok(advice?.move, JSON.stringify({ turn, at: position(packet), advice,
        offered: Object.values(options.considered).map(m => [m.kind, m.category, m.end]) }));
      const choice = options.byId.get(advice.move);
      memory.startManeuver();
      continuation = choice.follow?.masks ?? null;
      for (const mask of choice.masks) {
        packet = await host.next({ op: "step", mask, frames: 1 });
        seen.observe(packet);
        memory.observe(passagePercept(packet));
      }
      const at = position(packet);
      assert.ok(!evidence(packet).dying && evidence(packet).lives === entrance.lives);
      if (at.feet === 336 && at.x >= 576 && !evidence(packet).air) {
        reachedUpper = true;
        assert.match(memory.advise({}).text, /Explore the right corridor/);
        break;
      }
    }
    assert.ok(reachedUpper, "reach the upper path from the closed end using the explorer's suggestions");
    await host.next({ op: "load", slot: "practice" });
    let map;
    for (let elapsed = 0; elapsed < 1800; elapsed += 12) {
      packet = await host.next({ op: "step", mask: 0, frames: 12 });
      const raw = evidence(packet);
      if (!raw.tileset && raw.mapOperation === 13 && raw.mapTravel === 0) {
        map = raw;
        break;
      }
    }
    assert.ok(map && map.lives < entrance.lives, "negative control must reach the map after a death");
    assert.equal(pyramidResult(packet, map, entrance, 0), false);
  } finally {
    host.close();
    rmSync(dir, { recursive: true, force: true });
  }
});

test("a leftward corridor keeps its branch across camera shifts and rejects an unstable landing", () => {
  const explorer = new CorridorExplorer();
  const key = (col, row) => row * 240 + col;
  const view = (x, feet) => ({
    room: "synthetic", x, feet, grounded: true,
    walls: new Set<number>(), empty: new Set<number>(), platforms: new Set<number>(), bricks: new Set<number>(),
  });
  const atFork = view(200, 272);
  // Three standable tiles on the upper floor extend left from the lip.
  for (const col of [12, 11, 10]) {
    atFork.platforms.add(key(col, 13));
    atFork.empty.add(key(col, 12));
  }
  atFork.empty.add(key(13, 12));
  atFork.empty.add(key(13, 13));
  explorer.observe(atFork);
  explorer.followPassage(-1, 272);
  const end = view(85, 272);
  end.walls.add(key(4, 16));
  explorer.observe(end);
  assert.match(explorer.advise({}).text, /Explore the left corridor/);
  for (const row of [15, 14, 13, 12]) end.walls.add(key(4, row));
  explorer.observe(end);
  const moves = {
    risky: { category: "safe", stableLanding: false, path: [[85, 272], [200, 208]] },
    backtrack: { category: "safe", stableLanding: true, path: [[85, 272], [135, 272]] },
  };
  const advice = explorer.advise(moves);
  assert.match(advice.text, /Return to the ledge at \(200, 208\)/);
  assert.equal(advice.move, "backtrack");
  assert.deepEqual(explorer.advise(moves), advice);
  explorer.observe(view(135, 272));
  assert.match(explorer.advise({}).text, /Return to the ledge/);
  explorer.observe(view(200, 208));
  assert.match(explorer.advise({}).text, /Explore the left corridor/);
  explorer.observe(null);
  assert.equal(explorer.advise(moves), null);
});

test("pyramid scoring requires the award and the correct newly cleared panel on map screen 1", () => {
  const ram = Buffer.alloc(0x800), cart = Buffer.alloc(0x2000);
  ram[0x77] = 1;
  const packet = () => ({ ram: ram.toString("base64"), cart: cart.toString("base64") });
  const entrance = { lives: 4, firstCard: 0, panelCleared: false };
  const map = { world: 2, tileset: 0, renderer: 0xc0, mapOperation: 13,
    mapTravel: 0, mapX: 64, mapY: 128, lives: 4, firstCard: 2 };
  cart[0x1d04] = 2;
  assert.equal(pyramidResult(packet(), map, entrance, 2), false);
  cart[0x1d14] = 2;
  assert.equal(pyramidResult(packet(), map, entrance, 2), true);
  assert.equal(pyramidResult(packet(), map, entrance, 0), false);
  assert.equal(pyramidResult(packet(), map, { ...entrance, panelCleared: true }, 2), false);
  ram[0x77] = 0;
  assert.equal(pyramidResult(packet(), map, entrance, 2), false);
});
