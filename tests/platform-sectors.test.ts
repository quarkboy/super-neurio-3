import assert from "node:assert/strict";
import {
  copyFileSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { prepareEntrances } from "../lib/campaign/entrances.ts";
import { stages } from "../lib/campaign/stages.ts";
import { openEncounterHost } from "../lib/emulator/host.ts";
import { roomKey } from "../lib/planner/course-motor.ts";
import {
  CourseSectorRoutes,
  gatePickupCheck,
  prepareSectors,
  reachableShell,
} from "../lib/planner/course-sectors.ts";
import {
  buildSectors,
  footingPlatform,
  nearestPlatform,
  repairSectors,
  sectorRoute,
} from "../lib/planner/platform-sectors.ts";
import { EntranceMemory } from "../lib/planner/stage-routes.ts";

function shape(rows: string[]) {
  const types = { " ": 0, "=": 1, "#": 2, B: 3 };
  return buildSectors(
    rows[0].length,
    rows.length,
    rows.flatMap((row) => [...row].map((c) => types[c])),
  );
}
function canonical(graph) {
  return graph.layers.map((layer) =>
    layer.platforms
      .map((p) => [
        p.id,
        layer.edges[p.id].map((e) => JSON.stringify(e)).sort(),
      ])
      .sort(([a], [b]) => String(a).localeCompare(String(b))),
  );
}

test("explore past an arrival mouth but keep it available for backtracking to the goal", () => {
  const graph = shape(["                ","                ","                ","################"]);
  const mouth = {name:"transit pipe",x:40,y:48,usable:true};
  const door = {name:"door",x:200,y:48,usable:true};
  const origin = {name:"pipe",x:104,y:48,usable:true};
  const pose = {x:41,feet:48};
  const memory = new EntranceMemory();
  const choose = (portals,card?) => {
    const layout = {key:"upper",selector:"",vertical:false,graph,portals};
    const lower = {...layout,key:"lower",portals:[origin],card};
    return new CourseSectorRoutes({layouts:[layout,lower],rom:"",version:1,stage:"fixture"})
      .route({id:0},pose,0,false,memory);
  };
  memory.record("lower",origin,{room:"upper",...pose},mouth);
  assert.equal(memory.visits("upper",mouth),0);
  assert.equal(choose([mouth,door]).x,door.x);
  assert.equal(choose([mouth]).x,mouth.x);
  // Even with another untried door, follow the return when it reaches a known card.
  const paired = {...mouth,dest:1,arrival:{x:104,feet:48}};
  assert.equal(choose([paired,door],{x:184,feet:48}).x,mouth.x);
  memory.beginLife();
  assert.equal(choose([mouth,door]).x,mouth.x);
  assert.equal(memory.visits("lower",origin),1);
  memory.record("upper",mouth,{room:"onward",x:56,feet:48});
  memory.record("lower",origin,{room:"upper",...pose},mouth);
  assert.equal(memory.isArrivalReturn("upper",mouth),false);
});

test("slope footing belongs to the occupied span up to its downhill lip", () => {
  const graph=buildSectors(4,4,[0,0,0,0,0,0,0,0,0,6,6,0,0,2,2,2]);
  const layer=graph.layers[0], point={x:42,feet:45};
  assert.equal(nearestPlatform(layer,point).left,48);
  assert.equal(footingPlatform(graph,layer,point,17).left,16);
  assert.equal(sectorRoute(graph,point,{x:24,feet:32},0,false).first,null);
});

test("a walk off an overhanging shelf requires a clear shaft at its lip", () => {
  const shaft = obstacle => shape(["        ","        ","   ###  ","  "+obstacle+"     ","        "," ####   "]);
  for (const obstacle of [" ","#","="]) {
    const graph=shaft(obstacle);
    for (const layer of graph.layers) {
      const top=layer.platforms.find(s=>s.top===32);
      const drop=layer.edges[top.id].find(e=>e.action==="drop" && e.fromX===56 && e.x===40 && e.y===80);
      assert.equal(Boolean(drop),obstacle===" ");
    }
  }
});

test("a closed brick corridor has a capability gate; opening it merges platforms and closing it splits them", () => {
  const d = shape([
    "###########",
    "###########",
    "#    B    #",
    "#    B    #",
    "###########",
  ]);
  const a = { x: 40, feet: 64 },
    b = { x: 136, feet: 64 };
  assert.equal(sectorRoute(d, a, b, 0, false)?.first?.shell, true);
  const acquiring = {allowShellAcquisition:false};
  assert.equal(sectorRoute(d, a, b, 0, false, false, acquiring), null,
    "Mario cannot get his first shell by crossing a wall that already requires one");
  assert.ok(sectorRoute(d, a, {x:56,feet:64}, 0, false, false, acquiring));
  const gate = sectorRoute(d, a, b, 0, false).first;
  const sightings = [b, {x:40, feet:32}, {x:56, feet:64}].map((p,i) => {
    const sighting = {...p, name:"Buzzy Beetle", shellSource:true, available:true, visible:i < 2,
      stunned:i < 2, firstX:p.x, firstFeet:p.feet, checkingOrigin:false, searchedOrigin:false};
    return {...sighting, sighting, atOrigin:false};
  });
  assert.equal(reachableShell(sightings, a, d, 0, false, gate)?.x, 56);
  assert.equal(
    sectorRoute(d, a, b, 1, false)?.first?.shell,
    true,
    "a side wall requires more than being big",
  );
  assert.equal(
    sectorRoute(d, a, b, 3, false)?.first?.action,
    "tail-swipe the bricks",
  );
  assert.equal(sectorRoute(d, a, b, 5, false)?.first?.shell, false);
  const changed = [2 * d.cols + 5, 3 * d.cols + 5],
    tiles = d.tiles.slice();
  changed.forEach((i) => {
    tiles[i] = 0;
  });
  const opened = repairSectors(d, tiles, changed);
  assert.ok(sectorRoute(opened, a, b, 0, false, false, acquiring));
  for (const suit of [0, 1, 2, 3, 4, 5, 6])
    assert.equal(sectorRoute(opened, a, b, suit, false)?.first, null);
  assert.deepEqual(
    canonical(opened),
    canonical(buildSectors(d.cols, d.rows, tiles)),
  );
  const closed = repairSectors(opened, d.tiles, changed);
  assert.deepEqual(canonical(closed), canonical(d));
});

test("promoting a shell pickup requires a safe forecast and a return path that preserves the shell", () => {
  const graph=shape(["###########","###########","#    B    #","#    B    #","###########"]);
  const left = {x:40,feet:64}, right={x:136,feet:64};
  const gate=sectorRoute(graph,left,right,0,false).first;
  const ram=Buffer.alloc(2048);
  ram[0x661]=4;
  ram[0x671]=0x70;
  ram[0xa2]=32;
  const packet = x => {
    ram[0x90]=x-8;
    return {ram:ram.toString("base64"),cart:Buffer.alloc(8192).toString("base64"),
      rng:{samples:2,survived:2,grounded:2,damaged:0}};
  };
  const start=packet(left.x), move={masks:[130]};
  const check=gatePickupCheck(graph,gate,0,roomKey(start),{knownActors:()=>[]});
  assert.equal(check(start,move,"safe").goal.kind,"shell");
  assert.equal(check(packet(right.x),move,"safe"),null);
  assert.equal(check({...start,rng:{...start.rng,damaged:1}},move,"safe"),null);
  assert.equal(check(start,{...move,strandedLanding:true},"danger"),null);
  ram[0x661]=3;
  assert.equal(check(packet(left.x),move,"safe"),null);
});

test("removing a supporting tile repairs incoming and outgoing connections while distant edges survive", () => {
  const cols = 80,
    rows = 10,
    tiles = new Array(cols * rows).fill(0);
  for (const c of [2, 3, 4, 5, 6, 69, 70, 71]) tiles[7 * cols + c] = 2;
  const d = buildSectors(cols, rows, tiles),
    next = tiles.slice(),
    i = 7 * cols + 4;
  next[i] = 0;
  const g = repairSectors(d, next, [i]);
  assert.equal(g.layers[0].platforms.length, 3);
  const remote = g.layers[0].platforms.find((s) => s.left > 1000)!;
  assert.equal(g.layers[0].edges[remote.id], d.layers[0].edges[remote.id]);
  assert.deepEqual(canonical(g), canonical(buildSectors(cols, rows, next)));
  assert.equal(repairSectors(g, next, []), g);
});

test("cached high crossings require a flight suit and room to build speed or an active charge", () => {
  const cols = 16,
    rows = 15,
    tiles = new Array(cols * rows).fill(0);
  for (const c of [2, 3, 4]) tiles[12 * cols + c] = 2;
  for (const c of [7, 8]) tiles[4 * cols + c] = 1;
  const d = buildSectors(cols, rows, tiles),
    a = { x: 56, feet: 192 },
    b = { x: 120, feet: 64 };
  for (const suit of [0, 1, 2, 4, 6])
    assert.equal(sectorRoute(d, a, b, suit, false, true), null);
  for (const suit of [3, 5]) {
    assert.equal(sectorRoute(d, a, b, suit, false), null);
    assert.equal(sectorRoute(d, a, b, suit, false, true)?.first?.flight, true);
  }
  assert.notEqual(
    nearestPlatform(d.layers[0], a)?.id,
    nearestPlatform(d.layers[0], b)?.id,
  );
});

test("a tall form can open a ceiling brick and land on the adjacent intact lip", () => {
  const cols = 13,
    rows = 14,
    tiles = new Array(cols * rows).fill(0);
  for (let c = 0; c < cols; c++) {
    tiles[5 * cols + c] = 2;
    tiles[10 * cols + c] = 2;
  }
  tiles[5 * cols + 6] = 3;
  const d = buildSectors(cols, rows, tiles),
    a = { x: 104, feet: 160 },
    b = { x: 120, feet: 80 };
  assert.equal(sectorRoute(d, a, b, 0, false), null);
  const gate = sectorRoute(d, a, b, 1, false)?.first;
  assert.equal(gate?.action, "break the brick from below");
  assert.equal(gate?.x, 120);
  assert.deepEqual(gate?.barriers, [5 * cols + 6]);
});

test("the fixed Desert Land junction tables connect the inner pyramid to the goal-card side outside", async () => {
  const dir = mkdtempSync(join(tmpdir(), "smb3-sector-test-"));
  let host: any;
  try {
    const stage = stages.find((s) => s.id === "2-pyramid")!;
    assert.equal((await prepareEntrances(dir, [stage])).size, 0);
    mkdirSync(join(dir, "run"), { recursive: true });
    copyFileSync(
      join(dir, "entrances", stage.id + ".state"),
      join(dir, "run/world1.state"),
    );
    host = await openEncounterHost(dir);
    const atlas = await prepareSectors(
      stage.id,
      host,
      await host.next({ op: "load", slot: "world1" }),
    );
    const interior = atlas.layouts.findIndex((l) =>
      l.portals.some((t) => t.x === 2016),
    );
    const nav = new CourseSectorRoutes(atlas);
    const goal = nav.route(
      { id: interior },
      { x: 501, feet: 378 },
      0,
      false,
      new EntranceMemory(),
    );
    assert.equal(goal?.name, "pipe");
    assert.equal(goal?.x, 2016);
    const exit = atlas.layouts[interior].portals.find((t) => t.x === 2016)!;
    assert.ok(atlas.layouts[exit.dest!].card);
    assert.ok(exit.arrival!.x > 1500);
    const record = JSON.parse(
      readFileSync(
        new URL(
          "../docs/experiments/campaign-explorer-replays.json",
          import.meta.url,
        ),
        "utf8",
      ),
    ).find((r) => r.id === stage.id);
    const base = atlas.layouts[interior].graph;
    let broken = false;
    for (const [mask, frames] of record.inputs) {
      const p = await host.next({ op: "step", mask, frames, preview: false });
      if (roomKey(p) !== atlas.layouts[interior].key) continue;
      const actual = nav.observe(p);
      if (
        !actual.edits ||
        !actual.graph.tiles.some((t, i) => base.tiles[i] === 3 && t === 0)
      )
        continue;
      broken = true;
      assert.deepEqual(
        canonical(actual.graph),
        canonical(buildSectors(base.cols, base.rows, actual.graph.tiles)),
      );
      assert.notEqual(actual.graph.tiles, base.tiles);
      assert.equal(nav.observe(p).edits, 0);
      break;
    }
    assert.ok(broken, "the native pyramid trace opened a brick passage");
  } finally {
    host?.close();
    rmSync(dir, { recursive: true, force: true });
  }
});
