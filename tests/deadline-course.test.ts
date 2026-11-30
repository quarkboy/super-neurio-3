import test from "node:test";
import assert from "node:assert/strict";
import {
  appendFileSync,
  mkdirSync,
  copyFileSync,
  mkdtempSync,
  rmSync,
} from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { createServer } from "node:http";
import { once } from "node:events";
import { WebSocketServer } from "ws";
import { setTimeout as delay } from "node:timers/promises";
import { prepareEntrances } from "../scripts/campaign-entrances.ts";
import { stages } from "../scripts/campaign-stages.ts";
import { openEncounterHost } from "../scripts/encounter-host.ts";
import { matchingPrefetch, openDeadlineCourse } from "../scripts/deadline-course.ts";
import { openDirectedCourse } from "../scripts/directed-course.ts";
import { prepareSectors } from "../scripts/course-sectors.ts";
import { bonusMenu, enrichQuick, presentMenu, quickMenu } from "../scripts/course-decision-menu.ts";
import { applyMasks } from "../scripts/search-stage.ts";
import { fixedRoom } from "../service/course-motor.ts";
import { matchGaryEvents } from "../scripts/gary-receipts.ts";
import { trappedHandoff, witnessedRelease } from "../service/handoff-safety.ts";
import { rankMenu } from "../scripts/course-decision-menu.ts";
import { numberedCourseMenu } from "../scripts/gary-course-menu.ts";
import { forcedScroll } from "../service/smb3.ts";
import {findDeckDeparture} from "../scripts/deck-departure.ts";
import {prepareLandingStart,movingStarts} from "../scripts/landing-starts.ts";
import {position,standingDeckLabel} from "../service/course-motor.ts";

test("deck departure search returns executable inputs from a different sinking-deck landmark", async () => {
  const work = mkdtempSync(join(tmpdir(),"deck-departure-test-"));
  const host = await openEncounterHost(work,null,true,"deferred");
  try {
    const p = await prepareLandingStart(host,movingStarts[5]);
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
  let active = true, calls = 0, shown;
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

test("Gary telemetry matches receipt, turn and chosen order across repeated action names", () => {
  const force = (timestamp, state) => ({
    timestamp,
    data: {
      game: { name: "Mario One Move" },
      action_names: ["maneuver_t1"],
      state,
    },
  });
  const reply = (timestamp, order, tokens) => ({
    timestamp,
    data: {
      toolCall: {
        name: "maneuver_t1",
        arguments: JSON.stringify({ data: { order } }),
      },
      metadata: {
        response: {
          model: "test",
          usage: {
            prompt_tokens: tokens,
            completion_tokens: 4,
            prompt_tokens_details: { cached_tokens: 2 },
          },
        },
      },
    },
  });
  const events = {
    forces: [force(5, "current"), force(13, "old"), force(20, "current")],
    registrations: [19, 10].map(timestamp => ({timestamp, data: {
      game: { name: "Mario One Move" }, actions: [{name: "maneuver_t1"}],
    }})),
    incoming: [{timestamp: 19, data: {
      game: { name: "Mario One Move" },
      msg: {data: {action_names: ["maneuver_t1"], state: "current"}},
    }}],
    replies: [
      reply(8, "jump", 900),
      reply(15, "jump", 800),
      reply(22, "wait", 700),
      reply(25, "jump", 300),
    ],
  };
  const result = matchGaryEvents(
    [{ turn: 1, order: "jump", prompt: "current", pauseEpochMs: 17.5 }],
    10,
    30,
    events,
  );
  assert.deepEqual(result, [
    {
      turn: 1,
      receivedAt: 20,
      pauseToIncomingMs: 1.5,
      receiverHandlingMs: 1,
      registerToForceMs: 1,
      pauseToReceiptMs: 2.5,
      promptTokens: 300,
      cachedTokens: 2,
      outputTokens: 4,
      providerModel: "test",
    },
  ]);
});

test("the SDK replaces a stale speculative schema before forcing the next move", async () => {
  const server = createServer(async (req, res) => {
    let raw = "";
    for await (const chunk of req) raw += chunk;
    const {params} = JSON.parse(raw);
    const body = params.name === "list_games" ? {games: []} : {active: "test"};
    res.end(JSON.stringify({result: {content: [{text: JSON.stringify(body)}]}}));
  });
  const sockets = new WebSocketServer({server});
  const actual = [["jump"], ["duck"], ["kick"]];
  const active = new Map(), forced = [], contexts = [], requests = [];
  let numbered = false;
  sockets.on("connection", (client) => client.on("message", (bytes) => {
    const {command, data} = JSON.parse(bytes);
    if (command === "context") {
      contexts.push(data);
    } else if (command === "actions/register") {
      const action = data.actions[0];
      assert.equal(action.schema.properties.order.type, numbered ? "integer" : "string");
      assert.equal(Object.hasOwn(action.schema.properties, "plan"), !numbered);
      if (numbered) assert.deepEqual(Object.keys(action.schema.properties), ["order"]);
      active.set(action.name, action.schema.properties.order.enum);
    } else if (command === "actions/unregister") active.delete(data.action_names[0]);
    else if (command === "actions/force") {
      const name = data.action_names[0], choices = active.get(name);
      forced.push(choices);
      requests.push(data.state);
      client.send(JSON.stringify({command: "action", data: {
        name, id: "action" + forced.length, data: JSON.stringify({order: numbered ? choices.at(-1) : actual[forced.length - 1][0],
          ...(numbered && {plan:"Chase the old waypoint.", remember:"Trust the old goal."})}),
      }}));
    }
  }));
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  const oldUrl = process.env.NEURO_SDK_WS_URL;
  try {
    process.env.NEURO_SDK_WS_URL = "ws://127.0.0.1:" + server.address().port;
    const {directWithGary} = await import("../scripts/directed-pipe-gary.ts");
    const demo = {
      history: [], finished: false,
      view() {
        const i = this.history.length;
        return {turn: i + 1, orders: {[actual[i][0]]: "Move"}, shortContext: "Clear course",
          courseContext: "Clear course", pauseStart: performance.now()};
      },
      expectedOrders() { return this.history.length === 0 ? ["duck"] : ["wrong"]; },
    };
    await directWithGary(demo, async (order, view, meta) => {
      demo.history.push(meta);
      return {outcome: order, frames: 1};
    }, {expectedEngine: "test", maxTurns: 3});
    assert.deepEqual(forced, actual);
    assert.deepEqual(demo.history.map(t => t.preparedRegistration), [false, true, false]);
    assert.ok(demo.history.every(t => Number.isFinite(t.flushedMs)));
    numbered = true;
    const ids = [["route", "M21"], ["hop", "run"], ["M2"]];
    const course = {
      history: [], finished: false,
      view() {
        const i = this.history.length, keys = ids[i], goal = i < 2 ? "Enter the pipe." : "Collect the card.";
        const options = Object.fromEntries(keys.map(k => [k, "jump → (80,96), 2f · safe"]));
        return {turn:i+1, attempt:1, aim:"Clear the course.", screenGoal:goal, shortContext:goal,
          courseContext:goal, recommended:keys[0], orders:options,
          roomKey:i < 2 ? "outside" : "inside", roomGoal:i < 2 ? "Exit to the next room." : "Collect the card.",
          considered:Object.fromEntries(keys.map(k => [k,{end:{x:80,feet:96},goalRating:"16px closer"}])),
          byId:new Map(keys.map(k=>[k,{kind:"jump", masks:[130,131]}])), pauseStart:performance.now()};
      },
      expectedOrders(){return ["old", "forecast"];},
    };
    Object.assign(course, {plan:"Chase the old waypoint."});
    await directWithGary(course, async (order, view, meta) => {
      assert.equal(Object.hasOwn(meta, "plan"), false);
      assert.equal(Object.hasOwn(meta, "remember"), false);
      course.history.push({...meta,order});
      return {outcome:"Landed.",frames:2};
    }, {expectedEngine:"test", maxTurns:3, attemptLimit:5});
    assert.deepEqual(forced.slice(3), [[1,2],[1,2],[1]]);
    assert.deepEqual(course.history.map(h=>h.order), ["M21","run","M2"]);
    assert.deepEqual(course.history.map(h=>h.selectedNumber), [2,2,1]);
    assert.deepEqual(course.history.map(h=>h.contextMessages.length), [2,0,1]);
    assert.deepEqual(contexts.map(c=>[c.silent,c.message]), [
      [true,"Level goal: Clear the course."], [true,"Room goal: Exit to the next room."],
      [true,"Room goal: Collect the card."]]);
    for (const [i,state] of requests.slice(3).entries()) {
      assert.match(state,/1 — Jump right → \(80,96\)/);
      assert.match(state,/Explorer suggests 1/);
      assert.ok(state.includes("Short-term goal: "+(i<2 ? "Enter the pipe." : "Collect the card.")));
      assert.match(state,/goal progress: 16px closer/);
      assert.doesNotMatch(state,/\broute\b|M21|Room goal:|Level goal:|Chase the old waypoint|Trust the old goal/);
    }
  } finally {
    if (oldUrl === undefined) delete process.env.NEURO_SDK_WS_URL;
    else process.env.NEURO_SDK_WS_URL = oldUrl;
    for (const client of sockets.clients) client.terminate();
    sockets.close();
    server.close();
  }
});

test("ten-option boss menus retain the best sampled hit and reward and report their probabilities", () => {
  const ram = Buffer.alloc(2048),
    cart = Buffer.alloc(8192);
  ram[0x70a] = 10;
  ram[0x671] = 14;
  ram[0x661] = 2;
  ram[0x7f] = 2;
  const packet = { ram: ram.toString("base64"), cart: cart.toString("base64") };
  const ids = Array.from({ length: 18 }, (_, i) => "M" + i);
  const v = {
    aim: "Clear 1-airship.",
    attempt: 1,
    screenGoal: "Stomp Larry",
    courseContext: "",
    recommended: ids[0],
    byId: new Map(ids.map((id) => [id, { kind: "jump", masks: [1] }])),
    orders: Object.fromEntries(ids.map((id) => [id, "Jump"])),
    considered: Object.fromEntries(
      ids.map((id) => [id, { category: "safe", end: { x: 30, feet: 40 } }]),
    ),
    risks: Object.fromEntries(
      ids.map((id, i) => [
        id,
        {
          samples: 8,
          survived: 8,
          damaged: 0,
          boss_hits: i === 17 ? 7 : 0,
          objectives: i === 16 ? 3 : 0,
        },
      ]),
    ),
  };
  const menu = presentMenu(v, packet, [], true, "1-airship");
  assert.equal(menu.byId.size, 10);
  assert.match(menu.orders.M17, /hit 7\/8/);
  assert.match(menu.orders.M16, /reward 3\/8/);
  assert.match(menu.shortContext, /Larry: 2\/3 stomps/);
});
test("deadline menus validate each ranked successor and publish on a slow cache miss", async () => {
  const work = mkdtempSync(join(tmpdir(), "deadline-menu-test-"));
  const stage = stages.find((s) => s.id === "1-1")!;
  let live, probe, session;
  try {
    assert.equal((await prepareEntrances(work, [stage])).size, 0);
    mkdirSync(join(work, "run"));
    mkdirSync(join(work, "probe"));
    copyFileSync(
      join(work, "entrances", "1-1.state"),
      join(work, "run/world1.state"),
    );
    live = await openEncounterHost(work, null, true, "deferred");
    probe = await openEncounterHost(
      join(work, "probe"),
      null,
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
  let host;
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
  let live, probe;
  try {
    assert.equal((await prepareEntrances(work, [stage])).size, 0);
    mkdirSync(join(work, "run"));
    mkdirSync(join(work, "probe"));
    copyFileSync(join(work, "entrances", stage.id + ".state"), join(work, "run/world1.state"));
    live = await openEncounterHost(work, null, true, "deferred");
    probe = await openEncounterHost(join(work, "probe"), null, true, "deferred");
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
