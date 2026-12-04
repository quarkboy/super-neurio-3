import assert from "node:assert/strict";
import {
  appendFileSync,
  copyFileSync,
  mkdirSync,
  mkdtempSync,
  rmSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { setTimeout as delay } from "node:timers/promises";
import { prepareEntrances } from "../lib/campaign/entrances.ts";
import { stages } from "../lib/campaign/stages.ts";
import { numberedCourseMenu } from "../lib/course/course-menu.ts";
import { matchingPrefetch, openDeadlineCourse } from "../lib/course/deadline-course.ts";
import { bonusMenu, enrichQuick, presentMenu, quickMenu, rankMenu } from "../lib/course/decision-menu.ts";
import { openDirectedCourse } from "../lib/course/directed-course.ts";
import { openEncounterHost } from "../lib/emulator/host.ts";
import { fixedRoom, position,standingDeckLabel} from "../lib/planner/course-motor.ts";
import { prepareSectors } from "../lib/planner/course-sectors.ts";
import {findDeckDeparture} from "../lib/planner/deck-departure.ts";
import { trappedHandoff, witnessedRelease } from "../lib/planner/handoff-safety.ts";
import { applyMasks } from "../lib/planner/search-stage.ts";
import { forcedScroll } from "../lib/smb3/smb3.ts";

const deckApproach = [
  [130, 40], [131, 60], [0, 190], [131, 25], [0, 10], [131, 25], [0, 240],
  [130, 10], [131, 40], [130, 25], [131, 45], [0, 30], [129, 30], [128, 90],
  [0, 210], [130, 15], [131, 40], [128, 45], [0, 80], [131, 60], [128, 30],
  [0, 170], [130, 10], [131, 50], [130, 30], [0, 20], [131, 40], [130, 30],
  [0, 110], [130, 15], [131, 60], [0, 40], [130, 15], [131, 45], [128, 20],
  [0, 30], [1, 60], [64, 40], [0, 40], [130, 30], [131, 30], [130, 3],
  [131, 45], [0, 14],
];

test("deck departure search returns executable inputs from a different sinking-deck landmark", async () => {
  const work = mkdtempSync(join(tmpdir(),"deck-departure-test-"));
  const host = await openEncounterHost(work,true,"deferred");
  try {
    const stage14 = stages.find((s) => s.id === "1-4")!;
    assert.equal((await prepareEntrances(work, [stage14])).size, 0);
    mkdirSync(join(work, "run"), { recursive: true });
    copyFileSync(join(work, "entrances", "1-4.state"), join(work, "run/world1.state"));
    let p = await host.next({ op: "load", slot: "world1" });
    let remaining = 2287;
    for (const [m, n] of deckApproach) {
      if (!remaining) break;
      const count = Math.min(remaining, n);
      p = await host.next({ op: "step", mask: m, frames: count, preview: false });
      remaining -= count;
    }
    assert.equal(remaining, 0);
    assert.equal(standingDeckLabel(p),"sinking deck");
    const cancelled = await findDeckDeparture({next(){assert.fail("cancelled branch probed");}},p,2000,8,()=>false);
    assert.equal(cancelled,undefined);
    const d = await findDeckDeparture(host,p,2000,8,()=>true);
    assert.ok(d);
    assert.ok(d.candidate.groundedWait >= 18);
    let end = p;
    for (const mask of d.move.masks)
      end = await host.next({op:"step",mask,frames:1,preview:false});
    assert.deepEqual(position(end),d.candidate.end);
    assert.equal(Buffer.from(end.ram,"base64")[0xd8],0);
  } finally {
    host.close();
    rmSync(work,{recursive:true,force:true});
  }
});

test("a forecast can hand back the tested neutral inputs to touchdown", () => {
  const endpoint = {ram:"ram",cart:"cart",neutral_frames:120,
    rng:{samples:1,survived:1,damaged:0},neutral_handoff:{frames:27,x:136,feet:352,grounded:true}};
  const release = witnessedRelease(endpoint);
  assert.deepEqual(release.masks,Array(27).fill(0));
  assert.equal(release.x,136);
  assert.equal(release.landing_feet,352);
  assert.deepEqual(witnessedRelease({...endpoint,rng:undefined},1),release);
  for (const overrides of [{neutral_damage:90},{neutral_death:100},{neutral_frames:26},
    {rng:{samples:8,survived:8,damaged:0}}])
    assert.equal(witnessedRelease({...endpoint,...overrides}),undefined);
});

test("prefetch adoption reads the latest completed menu with its matching planning state", () => {
  const partial = {hash:"device",v:{hash:"ram/cart"},planning:{},kind:"partial"};
  const job = {result:partial};
  const adopted = matchingPrefetch(job,"device","ram/cart");
  const full = {...partial,kind:"full",planning:{route:"cross"},v:{hash:"ram/cart",route:true}};
  job.result = full;
  assert.equal(adopted,partial);
  assert.equal(matchingPrefetch(job,"device","ram/cart"),full);
  assert.equal(matchingPrefetch(job,"other device","ram/cart"),null);
  assert.equal(matchingPrefetch(job,"device","other state"),null);
});

test("a jump pinned to the scrolling screen edge yields to a verified wait on the platform", () => {
  const ram = Buffer.alloc(2048), cart = Buffer.alloc(8192);
  ram[0x70a] = 3;
  ram[0x100] = 0xc0;
  ram[0x580] = ram[0x5fc] = 1;
  cart[0x1a0e] = 8;
  ram[0xab] = 224;
  ram[0xfd] = 57;
  ram[0x75] = 1;
  ram[0x90] = 27; // Mario's center is x=291.
  const packet = {ram:ram.toString("base64"),cart:cart.toString("base64")};
  const v = {
    from:{x:291,feet:352},screenGoal:"Reach the pipe at (1952, 336).",
    shortGoal:{kind:"exit",target:{x:1952,y:336}}, courseContext:"", recommended:"jump",
    orders:{jump:"Jump right",wait:"Wait"}, risks:{
      jump:{samples:1,survived:1,grounded:0},wait:{samples:1,survived:1,grounded:1}},
    byId:new Map([["jump",{kind:"jump",masks:Array(38).fill(131)}],["wait",{kind:"wait",masks:Array(24).fill(0)}]]),
    considered:{jump:{end:{x:310,feet:287},camera:76,category:"airborne",footingChecked:false},
      wait:{end:{x:291,feet:352},camera:69,category:"safe",supported:true,footingChecked:true}},
  };
  const unchecked = structuredClone(v);
  const menu = presentMenu(v,packet,[],true,"other-scrolling-room");
  assert.deepEqual(menu.ranked,["wait","jump"]);
  assert.equal(menu.recommended,"wait");
  assert.match(menu.shortContext,/0px to the right screen limit/);
  assert.equal(menu.shortGoal.kind,"survive");
  const shown = numberedCourseMenu(menu);
  assert.match(shown.orders[1],/survival: tested footing/);
  assert.match(shown.orders[2],/survival: continuation unchecked/);
  unchecked.byId.get("wait").masks = [0,0,0,0];
  unchecked.considered.wait.footingChecked = false;
  const fallback = numberedCourseMenu(presentMenu(unchecked,packet,[],true,"other-scrolling-room"));
  assert.deepEqual(new Set(fallback.ids),new Set(["wait","jump"]));
  assert.equal(fallback.suggested,undefined);
  assert.doesNotMatch(fallback.observation,/suggests/i);
  assert.doesNotMatch(JSON.stringify(shown),/closer|farther|1952|goal progress/i);
  // At the end of the movement program the enable flag and clamp may
  // remain set while the actual horizontal velocity is zero.
  cart[0x1a0e]=0;
  assert.equal(forcedScroll({...packet,cart:cart.toString("base64")}),false);
  cart[0x1a08]=4;
  assert.equal(forcedScroll({...packet,cart:cart.toString("base64")}),true);
  cart[0x1a01]=3; // The spike ceiling shares the scroll flag.
  assert.equal(forcedScroll({...packet,cart:cart.toString("base64")}),false);
});

test("the same scroll waypoint changes from waiting to routing when the camera reveals it", () => {
  const ram = Buffer.alloc(2048), cart = Buffer.alloc(8192);
  ram[0x70a] = 3;
  ram[0x100] = 0xc0;
  ram[0x580] = ram[0x5fc] = 1;
  ram[0x90] = 180;
  cart[0x1a0e] = 8;
  const waypoint = {x:264,y:32,left:256,right:280,label:"platform"};
  function menu(camera, safeJump = true) {
    ram[0xfd] = camera;
    const v = {screenGoal:"Survive",courseContext:"",scrollPoint:waypoint,orders:{coast:"Coast",jump:"Jump"},
      risks:{coast:{samples:1,survived:1,grounded:1},jump:{samples:1,survived:Number(safeJump),grounded:1}},
      byId:new Map([["coast",{kind:"coast",masks:[0]}],["jump",{kind:"jump",masks:[131]}]]),
      considered:{coast:{category:"safe",end:{x:188,feet:32},camera:camera+4,supported:true,footingChecked:true},
        jump:{category:safeJump?"safe":"danger",end:{x:265,feet:32},camera:camera+70,supported:true,footingChecked:true}}};
    return presentMenu(v,{ram:ram.toString("base64"),cart:cart.toString("base64")},[],true);
  }
  const before = menu(8), visible = menu(9);
  assert.equal(before.roomGoal,visible.roomGoal);
  assert.deepEqual(before.shortGoal.target,visible.shortGoal.target);
  assert.equal(before.shortGoal.kind,"scroll-wait");
  assert.equal(before.recommended,"coast");
  assert.equal(visible.shortGoal.kind,"scroll-platform");
  assert.equal(visible.recommended,"jump");
  assert.equal(visible.considered.jump.goalRating,"reaches route point");
  assert.equal(menu(9,false).recommended,"coast");
});

test("verified scroll choices allow space on the left and preserve time for the next decision", () => {
  const ram = Buffer.alloc(2048), cart = Buffer.alloc(8192);
  ram[0x70a] = 3;
  ram[0x100] = 0xc0;
  ram[0x580] = ram[0x5fc] = 1;
  cart[0x1a0e] = 8;
  const packet = {ram:ram.toString("base64"),cart:cart.toString("base64")};
  const cases = [
    {id:"tap",frames:4,camera:2,screenX:144},
    {id:"coast",frames:60,camera:30,screenX:90},
    {id:"late",frames:120,camera:60,screenX:90,neutralDeath:14},
  ];
  const v = {from:{x:8,feet:32},screenGoal:"Survive",courseContext:"",
    orders:{},risks:{},byId:new Map(),considered:{}};
  for (const c of cases) {
    v.orders[c.id] = c.id;
    v.byId.set(c.id,{kind:c.id,masks:Array(c.frames).fill(0)});
    v.risks[c.id] = {samples:1,survived:1,grounded:1,damaged:0};
    v.considered[c.id] = {category:"platform",end:{x:c.screenX+c.camera,feet:32},camera:c.camera,
      supported:true,footingChecked:true,neutralDeath:c.neutralDeath};
  }
  assert.equal(presentMenu(v,packet,[],true).recommended,"coast");
});

test("the verified search widens when the first group only found a coast", async () => {
  const ram = Buffer.alloc(2048), cart = Buffer.alloc(8192);
  ram[0x70a] = 3;
  ram[0x100] = 0xc0;
  ram[0x580] = ram[0x5fc] = 1;
  cart[0x1a0e] = 8;
  const packet = {ram:ram.toString("base64"),cart:cart.toString("base64")};
  const end = Buffer.from(ram);
  end[0xfd] = 30;
  const stage = stages.find(s=>s.id==="1-4");
  for (const scenario of ["enough choices","widen","recheck landing"]) {
    const rescue = scenario === "recheck landing" ? {continuation:[130,131],
      continuationEvidence:{masks:[130,131],origin:"earlier prediction",x:8,landing_feet:32}} : {};
    const view = quickMenu({packet,history:[],attempt:1,...rescue},stage,null);
    let batches = 0;
    await enrichQuick(view,{async next(cmd) {
      batches++;
      return {forecasts:cmd.moves.map(m=>{
        const safe = scenario === "enough choices" || batches>1 || m.masks.every(mask=>mask===0);
        return {...packet,ram:end.toString("base64"),frames:m.masks.length,path:[],neutral_safe:safe,
          rng:{samples:1,survived:Number(safe),grounded:Number(safe),damaged:0,objectives:0,boss_hits:0}};
      })};
    }},packet,8,Infinity,()=>true,true);
    assert.equal(batches,scenario === "enough choices" ? 1 : 2);
    assert.equal(view.searchReview.widened,scenario !== "enough choices");
    if (scenario === "recheck landing") {
      assert.ok(!view.searchReview.first.includes("follow"));
      assert.equal(view.searchReview.checked,view.searchReview.first.length+1);
      assert.ok(view.considered.follow.footingChecked);
    }
    assert.equal(view.byId.size,view.searchReview.checked);
    assert.ok(view.searchReview.firstProgress > 0);
    assert.ok(view.searchReview.outcomes.every(o=>view.risks[o.id]));
  }
});

test("scroll menus publish endpoints before escapes and remember the edge on the next life", async () => {
  const ram = Buffer.alloc(2048), cart = Buffer.alloc(8192);
  ram[0x70a] = 3;
  ram[0x100] = 0xc0;
  ram[0x580] = ram[0x5fc] = 1;
  cart[0x1a0e] = 8;
  const packet = {ram:ram.toString("base64"),cart:cart.toString("base64")};
  const air = Buffer.from(ram);
  air[0xd8] = 1;
  const stage = stages.find(s=>s.id==="1-4")!;
  const session = {packet,history:[],attempt:2,continuation:[130,131],continuationEvidence:{
    masks:[130,131],origin:"different forecast state",x:8,landing_feet:32}};
  const view = quickMenu(session,stage,null);
  const history = [{room:view.roomKey,attempt:1,from:view.from,approach:{
    died:true,fallOrigin:{x:8,feet:32,action:"coasted off the edge"}}}];
  let active = true, calls = 0, shown: any;
  await enrichQuick(view,{async next(cmd) {
    calls++;
    if (calls === 1) {
      assert.ok(cmd.moves.length >= 4);
      assert.ok(cmd.moves.every(m=>!m.check_next && !m.scroll_window));
    }
    if (cmd.moves.some(m=>m.check_next)) {
      // The SDK adopts and prunes the menu while expensive work is in flight.
      active = false;
      shown = numberedCourseMenu(presentMenu(view,packet,[],true,stage.id,history));
      return {forecasts:[]};
    }
    return {forecasts:cmd.moves.map(m=>{
      const follow = m.masks.length === 2;
      return {...packet,ram:follow ? packet.ram : air.toString("base64"),frames:follow ? 2 : 10,
        path:[],neutral_death:cmd.moves[0].scroll_window ? 40 : null,grounded_wait:follow ? 30 : 0,
        rng:{samples:1,survived:1,damaged:0,grounded:Number(follow),objectives:0,boss_hits:0}};
    })};
  }},packet,8,Infinity,()=>active);
  assert.equal(calls,4);
  assert.match(shown.orders[shown.suggested],/Repeat tested landing.*supported for 30f/);
  assert.match(shown.observation,/off the edge in 10f/);
  assert.match(shown.hint,/Life 1: coasted off the edge/);
  assert.equal(view.considered.follow.replayedLanding,true);
});

test("a few grounded frames before a hit cannot make a trap the recommended move", () => {
  for (const warning of [{neutral_death:4}, {neutral_damage:4}]) {
    const review = {...warning, follow:{safe_wait:3, masks:[]}};
    assert.ok(trappedHandoff(review));
    const byId = new Map([["advance",{strandedLanding:trappedHandoff(review)}],["brake",{}]]);
    const menu = {byId, recommended:"advance", screenGoal:"Reach (100, 50)", courseContext:"",
      orders:{advance:"Run",brake:"Brake"}, considered:{advance:{category:"safe"},brake:{category:"safe"}}};
    assert.deepEqual(rankMenu(menu),["brake"]);
    assert.equal(trappedHandoff({...review,follow:{masks:[1,1,0]}}),false);
  }
});

test("deadline menus validate each ranked successor and publish on a slow cache miss", async () => {
  const work = mkdtempSync(join(tmpdir(), "deadline-menu-test-"));
  const stage = stages.find((s) => s.id === "1-1")!;
  let live: any, probe: any, session: any;
  try {
    assert.equal((await prepareEntrances(work, [stage])).size, 0);
    mkdirSync(join(work, "run"));
    mkdirSync(join(work, "probe"));
    copyFileSync(
      join(work, "entrances", "1-1.state"),
      join(work, "run/world1.state"),
    );
    live = await openEncounterHost(work, true, "deferred");
    probe = await openEncounterHost(
      join(work, "probe"),
      true,
      "deferred",
    );
    const topology = await prepareSectors(
      stage.id,
      live,
      await live.next({ op: "load", slot: "world1" }),
    );
    let slow = false,
      mismatch = false;
    const timed = {
      ...live,
      async next(c) {
        if (slow && c.forecast_key) await delay(320);
        const packet = await live.next(c);
        if (mismatch && c.forecast_key)
          appendFileSync(join(work, "run/practice.key"), "other device state");
        return packet;
      },
    };
    const watchStatus: {phase?: string; choice?: string} = {};
    session = await openDeadlineCourse(
      timed,
      probe,
      stage,
      { attempts: 4, samples: 2, budget: 2, searchMs: 60, topology },
      work,
      { update(change) { Object.assign(watchStatus, change); } },
    );
    await session.ready();
    let v = await session.view();
    assert.equal(v.preparationSource, "entrance");
    for (const rank of [1, 2, 3]) {
      assert.ok(v.ranked.length >= rank && Object.keys(v.orders).length <= 10);
      session.sent(v, 0);
      await delay(2000);
      await session.takeTurn(v.ranked[rank - 1], v, {
        remember: "Watch the ledge.",
      });
      assert.equal(watchStatus.phase, "Playing");
      assert.equal(watchStatus.choice, v.ranked[rank - 1]);
      v = await session.view();
      assert.equal(v.prefetchRank, rank);
      assert.doesNotMatch(v.shortContext, /Watch the ledge/);
    }
    session.sent(v, 0);
    await delay(2000);
    await session.takeTurn(v.ranked[0], v, {});
    mismatch = true;
    v = await session.view();
    assert.equal(v.preparationSource, "state mismatch");
    assert.equal(v.prefetchRank, 0);
    mismatch = false;
    session.sent(v, 0);
    await session.takeTurn(v.ranked[3], v, {});
    slow = true;
    v = await session.view();
    assert.equal(v.prefetchRank, 0);
    assert.ok(Object.keys(v.orders).length > 0);
    assert.ok(performance.now() - v.pauseStart < 200);
    await delay(350);
  } finally {
    session?.close();
    live?.close();
    probe?.close();
    rmSync(work, { recursive: true, force: true });
  }
});

test("the N-Spade menu accepts cursor inputs and flips after the cursor settles", async () => {
  const work = mkdtempSync(join(tmpdir(), "deadline-spade-test-"));
  const stage = stages.find((s) => s.id === "1-n-spade")!;
  let host: any;
  try {
    assert.equal((await prepareEntrances(work, [stage])).size, 0);
    mkdirSync(join(work, "run"));
    copyFileSync(
      join(work, "entrances", stage.id + ".state"),
      join(work, "run/world1.state"),
    );
    host = await openEncounterHost(work);
    const session = {
      packet: await host.next({ op: "load", slot: "world1" }),
      attempt: 1,
      history: [],
    };
    const visited = new Set();
    for (let i = 0; i < 40; i++) {
      const v = bonusMenu(session, stage);
      if (!v) break;
      assert.ok(v.byId.has("flip") && v.byId.has("right"));
      const ram = Buffer.from(session.packet.ram, "base64");
      if (ram[0x70a] === 17) visited.add(ram[0x428]);
      const order = v.recommended;
      session.packet = await applyMasks(host, v.byId.get(order).masks);
      session.history.push({ order });
    }
    assert.ok(visited.size > 1);
    assert.equal(Buffer.from(session.packet.ram, "base64")[0x70a], 0);
  } finally {
    host?.close();
    rmSync(work, { recursive: true, force: true });
  }
});

test("a deadline menu continues the rehearsed Boomerang Bro route only from its exact landing", async () => {
  const work = mkdtempSync(join(tmpdir(), "deadline-bro-test-"));
  const stage = stages.find((s) => s.id === "2-boomerangbro-2")!;
  let live: any, probe: any;
  try {
    assert.equal((await prepareEntrances(work, [stage])).size, 0);
    mkdirSync(join(work, "run"));
    mkdirSync(join(work, "probe"));
    copyFileSync(join(work, "entrances", stage.id + ".state"), join(work, "run/world1.state"));
    live = await openEncounterHost(work, true, "deferred");
    probe = await openEncounterHost(join(work, "probe"), true, "deferred");
    // Obtain the route before testing its landing key. The search still has
    // its node budget; other emulator tests can share this machine.
    const session = await openDirectedCourse(live, probe, stage, {samples: 8, budget: 24, searchMs: Infinity});
    const entrance = await session.view();
    const row = await session.takeTurn("route", entrance);
    const menu = quickMenu(session, stage, row);
    assert.equal(menu.recommended, "route");
    assert.match(menu.orders.route, /duck/i);
    const next = session.planningState().advisor.cachedStep(session.packet, fixedRoom(session.packet));
    assert.deepEqual(menu.byId.get("route").masks, next.move.masks);
    assert.ok(!quickMenu(session, stage, {...row, respawned: true}).byId.has("route"));
    assert.ok(!quickMenu(session, stage, {...row, order: "jump"}).byId.has("route"));
    const ram = Buffer.from(session.packet.ram, "base64");
    ram[0x15] ^= 1;
    const changed = {...session, packet: {...session.packet, ram: ram.toString("base64")}};
    assert.ok(!quickMenu(changed, stage, row).byId.has("route"));
  } finally {
    live?.close();
    probe?.close();
    rmSync(work, {recursive: true, force: true});
  }
});
