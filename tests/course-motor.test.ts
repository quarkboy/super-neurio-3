import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { copyFileSync, mkdirSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { prepareEntrances } from "../lib/campaign/entrances.ts";
import { stages } from "../lib/campaign/stages.ts";
import { stepGoal, targetExitCount } from "../lib/course/goals.ts";
import { openEncounterHost } from "../lib/emulator/host.ts";
import {
  bossObjective,
  CourseAtlas,
  courseRngSamples,
  evasiveJumps,
  fixedRoom,
  inCourseAnimation,
  menu,
  position,
  roomKey,
  SeenMemory,
} from "../lib/planner/course-motor.ts";
import {
  landingSurfaces,
  supportUnderMario,
} from "../lib/planner/landing-motor.ts";
import { rankedStageTargets } from "../lib/planner/stage-routes.ts";
import { observe } from "../lib/smb3/smb3.ts";

async function enterStage(host, id) {
  const stage = stages.find((s) => s.id === id);
  assert.ok(stage, `Unknown stage ${id}`);
  assert.equal((await prepareEntrances(host.dir, [stage])).size, 0);
  mkdirSync(join(host.dir, "run"), { recursive: true });
  copyFileSync(
    join(host.dir, "entrances", id + ".state"),
    join(host.dir, "run/world1.state"),
  );
  return host.next({ op: "load", slot: "world1" });
}

test("imminent enemies and sliding shells add first-frame jumps only on a closing course", () => {
  const r = Buffer.alloc(0x800);
  r[0x70a] = 1;
  r[0x90] = 128;
  r[0x91] = 172;
  r[0xa3] = 16;
  r[0x661] = 5;
  r[0x671] = 0x70;
  r.writeInt8(-48, 0xbe);
  assert.deepEqual(evasiveJumps(r).map(m => m.masks[0]), [3, 67, 131]);
  // At the wait3 brick impact the shell is 77 pixels away, on Mario's floor.
  r[0x91] = 205;
  r.writeInt8(12, 0xd0);
  assert.equal(evasiveJumps(r).length, 3);
  r[0x91] = 172;
  r.writeInt8(0, 0xd0);
  r[0x661] = 2; r[0x671] = 114; // approaching Goomba
  assert.equal(evasiveJumps(r).length, 3);
  r.writeInt8(48, 0xbe);
  assert.deepEqual(evasiveJumps(r), []);
  r[0x91] = 84; // incoming from the other direction
  assert.equal(evasiveJumps(r).length, 3);
  r[0xa3] = 88; // passes on another floor
  assert.deepEqual(evasiveJumps(r), []);
  r[0xa3] = 16;
  for (const state of [0, 3, 4]) {
    r[0x661] = state;
    assert.deepEqual(evasiveJumps(r), []);
  }
  r[0x661] = 2;
  for (const id of [0x36, 0x0d, 0x41]) {
    r[0x671] = id;
    assert.deepEqual(evasiveJumps(r), []);
  }
});

test("shell objectives distinguish live actors, remembered positions, and searched spawn areas across lives", () => {
  const memory = new SeenMemory(), r = Buffer.alloc(0x800), cart = Buffer.alloc(0x2000);
  r[0x70a] = 2;
  r[0x671] = 0x70; // Buzzy Beetle
  r[0x672] = 114;  // Goomba
  r[0x661] = r[0x662] = 2;
  r[0x91] = 72;
  r[0x92] = 100;
  r[0xa3] = r[0xa4] = 64;
  const frame = (camera = 0, layout = 0) => {
    r[0x12] = camera >> 8;
    r[0xfd] = camera & 255;
    cart.writeUInt16LE(layout, 0x1dfe);
    const packet = {ram: r.toString("base64"), cart: cart.toString("base64")};
    memory.observe(packet);
    return memory.shellSources(roomKey(packet), position(packet));
  };
  assert.deepEqual(frame(512), []); // Loaded actors outside the viewport are still unseen.
  assert.deepEqual(frame().map(a => [a.name, a.x, a.feet]), [["Buzzy Beetle", 80, 80]]);
  const key = roomKey({ram:r.toString("base64"), cart:cart.toString("base64")});
  assert.deepEqual(memory.knownActors(key).map(a => a.name), ["Buzzy Beetle", "Goomba"]);
  r[0x91] = 136;
  r[0x661] = 3;
  assert.equal(frame()[0].stunned, true);
  r[0x661] = 0;
  const [last] = frame(512);
  assert.deepEqual([last.x, last.visible, last.stunned], [144, false, false]);
  assert.deepEqual(frame(), []); // Mario checked the last position in person.
  const [first] = frame(512);
  assert.equal(first.x, 80);
  assert.ok(first.atOrigin);
  first.sighting.checkingOrigin = true;
  frame();
  assert.deepEqual(frame(512), []); // An empty search is consumed for this visit.
  assert.deepEqual(frame(512, 1), []); // Another room cannot use this sighting.
  memory.beginLife();
  assert.deepEqual(frame(512).map(a => [a.x, a.visible, a.stunned]), [[80, false, false]]);
  assert.equal(memory.knownActors(key).find(a => a.shellSource)?.x, 144);
  // The same spawn reappears in a different actor slot in the new life.
  r[0x662] = 2;
  r[0x672] = 0x70;
  assert.deepEqual(frame().map(a => [a.x, a.visible]), [[108, true]]);
  memory.beginLife();
  assert.deepEqual(memory.knownActors(key).filter(a => a.shellSource).map(a => [a.x, a.visible]), [[108, false]]);
});

test("fortress doors sharing a junction learn separate arrivals, including a loop to the same room", () => {
  const memory = new SeenMemory(), r = Buffer.alloc(0x800), c = Buffer.alloc(0x2000);
  r[0x70a] = 2;
  r[0xa2] = 128;
  c.fill(255, 0x1e94, 0x1e9c);
  const door = col => ({ name: "door", x: col * 16 + 8, y: 160 });
  const [a, b] = [door(3), door(9)];
  c[9 * 16 + 3] = c[9 * 16 + 9] = 0x43;
  const frame = (x: number, junction: number, layout = 0) => {
    r[0x90] = x - 8;
    r[0x3de] = junction;
    c.writeUInt16LE(layout, 0x1dfe);
    const p = { ram: r.toString("base64"), cart: c.toString("base64") };
    memory.observe(p);
    return roomKey(p);
  };
  const room = frame(a.x, 0);
  frame(a.x, 3);
  frame(b.x, 0);
  frame(b.x, 0);
  assert.deepEqual(memory.entrances.destinations(room, a), [{ room, x: b.x, feet: 160 }]);
  assert.equal(memory.entrances.visits(room, a), 1);
  assert.deepEqual(memory.entrances.destinations(room, b), []);
  assert.equal(memory.entrances.isArrivalReturn(room,b),true);
  const other = door(6);
  assert.equal(rankedStageTargets({ key: room, width: 256, portals: [a,b,other] },
    c, {x:b.x,feet:160}, memory.entrances)[0],other);
  frame(a.x,0);
  assert.equal(memory.entrances.isArrivalReturn(room,b),true);
  frame(b.x,0);
  frame(b.x, 3);
  const elsewhere = frame(40, 0, 1);
  assert.deepEqual(memory.entrances.destinations(room, b), [{ room: elsewhere, x: 40, feet: 160 }]);
  frame(a.x, 0);
  frame(a.x, 3);
  memory.resetTraversal();
  frame(40, 0, 1);
  assert.equal(memory.entrances.visits(room, a), 1);
});

test("the World 1 fortress records separate doors into and out of the spike room", async () => {
  const dir = mkdtempSync(join(tmpdir(), "fortress-doors-")), host = await openEncounterHost(dir);
  try {
    for (const [mask, frames] of [[0, 120], [8, 2], [0, 35], [8, 2], [0, 380], [128, 30], [0, 12], [16, 35], [0, 12]])
      await host.next({ op: "step", mask, frames, preview: false });
    await host.next({ op: "campaign_map_fixture", x: 96, y: 96 });
    await host.next({ op: "step", mask: 0, frames: 4, preview: false });
    await host.next({ op: "step", mask: 1, frames: 3, preview: false });
    let p = await host.next({ op: "step", mask: 0, frames: 80, preview: false });
    const entry = roomKey(p), seen = new SeenMemory();
    const route = JSON.parse(readFileSync(new URL("./data/fortress-doors.json", import.meta.url), "utf8"));
    seen.observe(p);
    for (const [mask, frames] of route.steps) {
      if (mask === 16) {
        const doors = [{x:1752,y:384},{x:472,y:384}];
        const target = doors[roomKey(p) === entry ? 0 : 1];
        const goal = stepGoal("Enter the door.","exit",target,"door");
        const move = {masks:Array(frames).fill(mask), jump:false, rng_samples:3};
        for (const endpoints of ["retain","reuse"]) {
          const {forecasts:[f]} = await host.next({op:"probe_course",summarize_rng:true,endpoints,moves:[move]});
          assert.equal(targetExitCount(goal,doors,f.rng),3);
        }
      }
      for (let n = 0; n < frames; n++) {
        p = await host.next({ op: "step", mask, frames: 1 });
        seen.observe(p);
      }
    }
    assert.equal(createHash("sha256").update(p.ram).update(p.cart).digest("hex"), route.endHash);
    const first = seen.entrances.destinations(entry, { name: "door", x: 1752, y: 384 });
    assert.equal(first.length, 1);
    assert.notEqual(first[0].room, entry);
    assert.deepEqual([first[0].x, first[0].feet], [24, 400]);
    assert.deepEqual(seen.entrances.destinations(first[0].room, { name: "door", x: 472, y: 384 }),
      [{ room: entry, x: 1976, feet: 400 }]);
  } finally {
    host.close();
    rmSync(dir, { recursive: true, force: true });
  }
});

test("the native Larry hit counter and wand coordinates track progress inside the boss room", () => {
  const r = Buffer.alloc(0x800),
    c = Buffer.alloc(0x2000);
  r[0x70a] = 10;
  r[0x672] = 14;
  r[0x662] = 2;
  r[0x80] = 2;
  const p = () => ({ ram: r.toString("base64"), cart: c.toString("base64") });
  const before = bossObjective(p());
  r[0x80] = 3;
  r[0x7bd] = 2;
  c[0x1fc8] = 16;
  r[0x5cb] = 128;
  r[0x5c1] = 135;
  const after = bossObjective(p());
  assert.ok(after.progress > before.progress);
  assert.deepEqual(after.wand, { x: 128, y: 135 });
  c[0x1fd7] = 0xff;
  assert.deepEqual(bossObjective(p()).wand, { x: 128, y: -121 });
  r[0x662] = 0;
  assert.equal(bossObjective(p()), null);
});

test("bossObjective tracks Boom Boom stomps, fortress orb coordinates, and orb victory animation", () => {
  const r = Buffer.alloc(0x800),
    c = Buffer.alloc(0x2000);
  r[0x70a] = 2;
  r[0x100] = 0xc0;
  r[0x675] = 0x4b;
  r[0x665] = 2;
  r[0x9e] = 0; // Objects_Var5 for slot 4 (init)
  const p = () => ({ ram: r.toString("base64"), cart: c.toString("base64") });
  assert.equal(bossObjective(p()).hits, 0);
  r[0x9e] = 2; // active primary attack (0 stomps)
  assert.equal(bossObjective(p()).hits, 0);
  r[0x9e] = 3; // 1st stomp
  assert.equal(bossObjective(p()).hits, 1);
  r[0x9e] = 4; // 2nd stomp
  assert.equal(bossObjective(p()).hits, 2);
  r[0x675] = 0x4a; // turns into fortress orb
  r[0x9e] = 0;
  r[0x95] = 200;
  r[0x7a] = 9;
  r[0xa7] = 128;
  r[0x8c] = 1;
  const orb = bossObjective(p());
  assert.equal(orb.orbCollected, false);
  assert.deepEqual(orb.orb, { x: 9 * 256 + 208, y: 256 + 144 });
  assert.equal(inCourseAnimation(p()), false);
  r[0x9e] = 1; // Mario touched the orb
  assert.equal(bossObjective(p()).orbCollected, true);
  assert.equal(inCourseAnimation(p()), true);
});

test("the fortress spike room returns control as soon as the native junction ends", () => {
  const r = Buffer.alloc(0x800),
    c = Buffer.alloc(0x2000);
  r[0x100] = 0xa0;
  c[0x1a01] = 3; // Native moving-ceiling routine, shared by the first two fortresses.
  r[0x70a] = 2;
  r[0x3de] = 3;
  const packet = () => ({
    ram: r.toString("base64"),
    cart: c.toString("base64"),
  });
  assert.ok(inCourseAnimation(packet()));
  r[0x3de] = 0;
  assert.equal(inCourseAnimation(packet()), false);
  assert.equal(observe(packet()).phase, "level-play");
  r[0x70a] = 9;
  assert.equal(observe(packet()).phase, "level-play");
  c[0x1a01] = 0;
  r[0x70a] = 10;
  assert.equal(observe(packet()).phase, "transition");
});

// Actual controller history from Gary's original 21-order run. Fixture only.
const frame695Approach = [
  [0, 30],
  [130, 22],
  [131, 36],
  [130, 23],
  [0, 2],
  [66, 1],
  [67, 3],
  [66, 7],
  [0, 21],
  [66, 1],
  [67, 12],
  [66, 2],
  [0, 88],
  [130, 1],
  [131, 32],
  [130, 4],
  [0, 13],
  [2, 1],
  [1, 3],
  [0, 31],
  [130, 1],
  [131, 3],
  [130, 7],
  [0, 19],
  [2, 1],
  [1, 3],
  [0, 26],
  [66, 1],
  [67, 3],
  [66, 7],
  [0, 19],
  [130, 1],
  [131, 3],
  [130, 7],
  [0, 49],
  [2, 1],
  [1, 3],
  [0, 86],
  [2, 1],
  [1, 3],
  [0, 56],
  [130, 1],
  [131, 36],
  [130, 23],
  [0, 2],
];

test("Mario can still reach a stationary ledge after the archived frame-695 deck commitment", async () => {
  const dir = mkdtempSync(join(tmpdir(), "course-deck-")),
    host = await openEncounterHost(dir);
  try {
    let packet = await enterStage(host, "1-4");
    const atlas = new CourseAtlas([packet]);
    for (const [mask, frames] of frame695Approach)
      packet = await host.next({ op: "step", mask, frames, preview: false });
    assert.deepEqual([position(packet).x, position(packet).feet], [543, 352]);
    const room = atlas.room(packet);
    const choices = await menu(host, packet, room);
    const crossing = [...choices.byId.values()].find(
      (v) => v.p.deck && v.follow?.exits && v.follow.x > 615,
    );
    assert.ok(crossing);
    for (const mask of [...crossing.masks, ...crossing.follow.masks]) {
      packet = await host.next({ op: "step", mask, frames: 1, preview: false });
    }
    assert.equal(position(packet).x, crossing.follow.x);
    const support = supportUnderMario(packet, landingSurfaces(packet));
    assert.ok(support && support.kind !== "deck");
  } finally {
    host.close();
    rmSync(dir, { recursive: true, force: true });
  }
});

test("a changed goal or door updates the room survey even when its standing surfaces are unchanged", () => {
  const r = Buffer.alloc(0x800),
    c = Buffer.alloc(0x2000);
  r[0x70a] = 2;
  c.fill(128, 0x1e94, 0x1e9c);
  c.fill(140, 20 * 16, 21 * 16);
  c[0x1b41] = 255;
  const packet = () => ({
    ram: r.toString("base64"),
    cart: c.toString("base64"),
  });
  const atlas = new CourseAtlas([packet()]);
  c[19 * 16 + 8] = 0x42;
  const room = atlas.room(packet());
  assert.equal(room.goal.name, "door");
  c.set([65, 13, 15, 255], 0x1b41);
  assert.deepEqual(atlas.room(packet()).goal, {
    name: "goal card",
    x: 216,
    y: 248,
  });
  assert.equal(room.graph.stats.repairs, 0);
});

test("1-4 preloads its card room without advancing Mario and exposes an executable second jump", async () => {
  const dir = mkdtempSync(join(tmpdir(), "course-atlas-")),
    host = await openEncounterHost(dir);
  try {
    const start = await enterStage(host, "1-4");
    const portal = fixedRoom(start).portals.find((p) => p.junction === 3);
    assert.ok(portal);
    const linked = (await host.next({
      op: "linked_layout",
      path: [{ x: portal.x, y: portal.y, junction: portal.junction }],
    })).rooms.map((r) => ({ ...r, junction: portal.junction }));
    const atlas = new CourseAtlas([start, ...linked]);
    assert.ok(atlas.stats().some((r) => r.goal?.name === "goal card"));
    const room = atlas.room(start);
    assert.equal(room.width, 2048);
    assert.equal(atlas.rooms.get(room.links.get(3)).goal.name, "goal card");
    assert.ok(room.graph.surfaces().some((s) => s.left >= 1536));
    const v = await menu(host, start, room);
    const same = await host.next({
      op: "step",
      mask: 0,
      frames: 0,
      preview: false,
    });
    assert.equal(same.ram, start.ram);
    assert.equal(same.cart, start.cart);
    const choice = [...v.byId.values()].find(
      (v) => v.kind === "jump" && v.follow?.exits > 0,
    );
    assert.ok(choice);
    let p = start;
    for (const mask of choice.masks)
      p = await host.next({ op: "step", mask, frames: 1, preview: false });
    assert.equal(p.ram, choice.p.ram);
    assert.equal(p.cart, choice.p.cart);
    const next = await menu(host, p, atlas.room(p), choice.follow.masks);
    const witnessed = [...next.byId.values()].find(
      (v) => v.kind === "previously surveyed jump",
    );
    assert.ok(witnessed);
    assert.equal(witnessed.end.x, choice.follow.x);
    for (const mask of witnessed.masks)
      p = await host.next({ op: "step", mask, frames: 1, preview: false });
    assert.equal(p.ram, witnessed.p.ram);
    assert.equal(position(p).x, choice.follow.x);
  } finally {
    host.close();
    rmSync(dir, { recursive: true, force: true });
  }
});

test("scroll-window menus report moving-deck follow-ups and distinguish unrecoverable falls", async () => {
  const dir = mkdtempSync(join(tmpdir(), "course-deck-follow-")),
    host = await openEncounterHost(dir);
  try {
    let packet = await enterStage(host, "1-4");
    const atlas = new CourseAtlas([packet]);
    for (const [mask, frames] of frame695Approach)
      packet = await host.next({ op: "step", mask, frames, preview: false });
    const v = await menu(host, packet, atlas.room(packet), null, true);
    const items = [...v.byId.values()];
    assert.ok(
      items.some(
        (o) =>
          (o.follow?.deck_exits ?? 0) > 0 &&
          o.text.includes("tested jumps to moving deck"),
      ),
      "Expected at least one menu entry to report reachable moving-deck follow-ups",
    );
    const unrecoverable = items.find(
      (o) =>
        o.risk === "airborne" &&
        !o.follow?.exits &&
        !(o.follow?.deck_exits ?? 0),
    );
    assert.ok(unrecoverable, "Expected an airborne move with no tested landing");
    assert.match(unrecoverable.text, /airborne; no tested landing/);
    assert.match(unrecoverable.text, /^Unrecoverable fall:/);
    for (const o of items) {
      if (o.risk !== "airborne")
        assert.doesNotMatch(o.text, /^Unrecoverable fall:/);
    }
  } finally {
    host.close();
    rmSync(dir, { recursive: true, force: true });
  }
});

test("seen-only mode masks unseen off-screen outcomes and remembers explored areas across respawn", async () => {
  const dir = mkdtempSync(join(tmpdir(), "course-seen-only-")),
    host = await openEncounterHost(dir);
  try {
    const start = await enterStage(host, "1-3");
    const atlas = new CourseAtlas([start]);
    const room = atlas.room(start);
    const seen = new SeenMemory();
    // At entrance, camera is 0..256; goal card is far off-screen.
    const m1 = await menu(host, start, room, null, true, seen);
    assert.doesNotMatch(m1.scene, /Mapped goal card/);
    assert.match(m1.scene, /Explored region in this room: x=0\.\.256/);
    // Move right so some jumps extend past x=256 (unseen)
    let p = start;
    for (let i = 0; i < 45; i++) {
      p = await host.next({ op: "step", mask: 128 | 2, frames: 1, preview: false });
      seen.observe(p);
    }
    const maxBefore = seen.bounds(room.key).maxX;
    const m2 = await menu(host, p, room, null, true, seen);
    const unknownMove = [...m2.byId.values()].find((o) => o.unseenDir);
    assert.ok(unknownMove, "Expected at least one move extending into unseen territory");
    assert.match(unknownMove.text, /outcome unknown, off screen/);
    assert.equal(m2.considered[Object.keys(m2.orders).find((k) => m2.byId.get(k) === unknownMove)].category, "unknown");
    // Simulate death + respawn at entrance while keeping SeenMemory:
    const mRespawn = await menu(host, start, room, null, true, seen);
    assert.equal(seen.bounds(room.key).maxX, maxBefore);
    assert.match(mRespawn.scene, new RegExp("x=0\\.\\." + maxBefore));
  } finally {
    host.close();
    rmSync(dir, { recursive: true, force: true });
  }
});

test("Dry Bones uses one forecast unless another active enemy warrants sampling", () => {
  const r = Buffer.alloc(0x800);
  const samples = () => courseRngSamples({ram:r.toString("base64")},8);
  r[0x661] = r[0x662] = 2;
  r[0x671] = r[0x672] = 0x3f;
  assert.equal(samples(),1);
  r[0x672] = 0x4b; // Boom Boom
  assert.equal(samples(),4);
  r[0x672] = 0x0e; // Koopaling
  assert.equal(samples(),4);
  r[0x672] = 0xad; // Rocky Wrench: one exact forecast from the live RNG
  assert.equal(samples(),1);
  r[0x662] = 0;
  assert.equal(samples(),1);
});

test("adaptive rngSamples and noLookahead skip multi-seed fan-out when no enemies are active", async () => {
  const dir = mkdtempSync(join(tmpdir(), "course-rng-calm-")),
    dir2 = mkdtempSync(join(tmpdir(), "course-rng-hb-")),
    host = await openEncounterHost(dir),
    host2 = await openEncounterHost(dir2);
  try {
    // 1-3 entrance has no RNG enemy (only deterministic walkers): adaptive RNG drops to 1 seed and noLookahead skips follow-ups.
    const calm = await enterStage(host, "1-3");
    const calmAtlas = new CourseAtlas([calm]);
    const mCalm = await menu(host, calm, calmAtlas.room(calm), null, true, null, 4, true);
    assert.equal(mCalm.effectiveRngSamples, 1);
    assert.doesNotMatch(mCalm.scene, /Next-move forecasts/);
    for (const o of mCalm.byId.values()) {
      assert.equal(o.follow, undefined);
      assert.doesNotMatch(o.text, /Next move:/);
    }

    // Hammer Bro arena has an active RNG enemy (0x81): adaptive RNG runs all 4 seeds.
    const hb = await enterStage(host2, "1-hammerbro-1");
    const hbAtlas = new CourseAtlas([hb]);
    const mHb = await menu(host2, hb, hbAtlas.room(hb), null, true, null, 4, true);
    assert.equal(mHb.effectiveRngSamples, 4);
    for (const o of mHb.byId.values()) {
      assert.equal(o.p.rng?.samples, 4);
      assert.ok(o.p.rng.survived >= 0 && o.p.rng.survived <= 4);
    }
  } finally {
    host.close();
    host2.close();
    rmSync(dir, { recursive: true, force: true });
    rmSync(dir2, { recursive: true, force: true });
  }
});

test("bonus tile-matching game (tileset 16) exposes active controls instead of only waits", async () => {
  const dir = mkdtempSync(join(tmpdir(), "course-bonus-game-")),
    host = await openEncounterHost(dir);
  try {
    const start = await enterStage(host, "1-3");
    const atlas = new CourseAtlas([start]);
    const room = atlas.room(start);
    const rSpade = Buffer.from(start.ram, "base64");
    rSpade[0x70a] = 16;
    rSpade[0x442] = 1; // BONUS_SPADE
    const mSpade = await menu(host, { ...start, ram: rSpade.toString("base64") }, room, null, true);
    assert.ok("press_a_now" in mSpade.orders);
    assert.match(mSpade.scene, /Spade Bonus Game/);

    const rNSpade = Buffer.from(start.ram, "base64");
    rNSpade[0x70a] = 16;
    rNSpade[0x442] = 2; // BONUS_NSPADE
    rNSpade[0x428] = 7; // row 2, col 2
    rNSpade[0x435] = 2; // 2 misses remaining
    const mNSpade = await menu(host, { ...start, ram: rNSpade.toString("base64") }, room, null, true);
    assert.ok("flip" in mNSpade.orders && "right" in mNSpade.orders && "down" in mNSpade.orders);
    assert.match(mNSpade.scene, /N-Spade Memory Match.*row 2, column 2.*Misses remaining: 2/);
  } finally {
    host.close();
    rmSync(dir, { recursive: true, force: true });
  }
});

test("course menu reports Mario form, visible ? blocks, and aimed ? block bump moves", async () => {
  const dir = mkdtempSync(join(tmpdir(), "course-qblock-")),
    host = await openEncounterHost(dir);
  try {
    let p = await enterStage(host, "1-1");
    const atlas = new CourseAtlas([p]);
    const seen = new SeenMemory();
    for (const [mask, frames] of [[128 | 2, 42], [128 | 2 | 1, 20], [128 | 2, 34], [0, 30]]) {
      p = await host.next({ op: "step", mask, frames, preview: false });
      seen.observe(p);
    }
    const m = await menu(host, p, atlas.room(p), null, true, seen);
    assert.match(m.scene, /Form: Small\./);
    assert.match(m.scene, /Visible \? blocks at:.*\(184, 368\)/);
    assert.ok([...m.byId.values()].some((o) => o.hitQBlock && o.text.startsWith("Hit ? block")));

    // Verify Raccoon Mario (Player_Suit = 3) exposes tail swipe and tail glide/hover moves.
    const rRaccoon = Buffer.from(p.ram, "base64");
    rRaccoon[0xed] = 3;
    const mRaccoon = await menu(
      host,
      { ...p, ram: rRaccoon.toString("base64") },
      atlas.room(p),
      null,
      true,
      seen,
    );
    assert.match(mRaccoon.scene, /Form: Raccoon\./);
    const kinds = new Set([...mRaccoon.byId.values()].map((o) => o.kind));
    assert.ok(kinds.has("tail swipe"), "Expected tail swipe move in Raccoon form");
    assert.ok(
      kinds.has("tail glide right") || kinds.has("tail hover"),
      "Expected tail glide/hover move in Raccoon form",
    );
  } finally {
    host.close();
    rmSync(dir, { recursive: true, force: true });
  }
});
