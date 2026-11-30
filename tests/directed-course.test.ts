import assert from "node:assert/strict";
import test from "node:test";
import {
  copyFileSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { openEncounterHost } from "../scripts/encounter-host.ts";
import { openDirectedCourse } from "../scripts/directed-course.ts";
import { renderGaryCourse } from "../scripts/gary-course-replay.ts";
import { decisionTimings } from "../service/decision-timing.ts";
import { summarizeEmulatorProfile } from "../scripts/summarize-emulator-profile.ts";
import { prepareScriptStart } from "../scripts/script-starts.ts";
import { enterWorld1Course } from "../scripts/world1-courses.ts";
import { stages } from "../scripts/campaign-stages.ts";
import { evidence } from "../scripts/fixtures.ts";
import { prepareEntrances } from "../scripts/campaign-entrances.ts";
import { prepareSectors } from "../scripts/course-sectors.ts";
import { SeenMemory, collectedPowerup } from "../service/course-motor.ts";
import { stageTile } from "../service/stage-routes.ts";
import { enrichQuick, quickMenu, presentMenu } from "../scripts/course-decision-menu.ts";
import { progressRating, stepGoal } from "../scripts/course-goals.ts";
import { earlierHandoffs, forecastStateHash } from "../service/handoff-safety.ts";
import { canSkipQuickReview } from "../scripts/verified-course.ts";

test("an exhaustive quick miss expires from its original footing and yields to new evidence", () => {
  const miss = {key:"room and goal", turn:12, x:461, feet:240, camera:424, cameraY:0};
  const quick = {turn:13, from:{x:457, feet:240, camera:430, cameraY:0}, considered:{}};
  assert.ok(canSkipQuickReview(miss,miss.key,quick));
  assert.ok(canSkipQuickReview(miss,miss.key,{...quick,turn:14}));
  for (const turn of [12,15]) assert.ok(!canSkipQuickReview(miss,miss.key,{...quick,turn}));
  for (const key of [false,"changed room, goal or capability"]) assert.ok(!canSkipQuickReview(miss,key,quick));
  for (const from of [{x:478},{feet:224},{camera:441},{cameraY:1}])
    assert.ok(!canSkipQuickReview(miss,miss.key,{...quick,from:{...quick.from,...from}}));
  assert.ok(!canSkipQuickReview(miss,miss.key,{...quick,cachedRoute:true}));
  assert.ok(!canSkipQuickReview(miss,miss.key,{...quick,considered:{follow:{matchedWitness:true}}}));
});

test("shortened moves retain their own tested escape and retry a nearby failed landing", async () => {
  const calls = [];
  const host = { async next({endpoints,moves}) {
    calls.push([endpoints,moves.map(m => m.masks.length)]);
    return {forecasts:moves.map(m => {
      const n = m.masks.length;
      return {frames:n, ram:String(n), cart:"terrain", path:[[{50:160,38:162,22:220}[n] ?? 140,224]],
        rng:{survived:n === 74 ? 0 : 1, damaged:0, grounded:1},
        ...(endpoints === "reuse" && n !== 50 && {follow:{masks:[1,n]}})};
    })};
  }};
  const options = await earlierHandoffs(host,[{masks:Array(86).fill(130)}],1,
    {targetX:160, known:{minX:0,maxX:256}, sameRoom:f => f.frames !== 62});
  assert.deepEqual(calls,[["retain",[74,62,50,38,22]],["reuse",[50,38,22]]]);
  assert.deepEqual(options.map(o => o.move.masks.length),[38,22]);
  for (const {move,forecast} of options) {
    assert.deepEqual(move.follow.masks,[1,move.masks.length]);
    assert.equal(move.follow.origin,forecastStateHash(forecast));
  }
});

test("an airborne run returns control on the first predicted moving-deck contact", async () => {
  const dir = mkdtempSync(join(tmpdir(),"scroll-landing-"));
  mkdirSync(join(dir,"run"));
  mkdirSync(join(dir,"probe"));
  const live = await openEncounterHost(dir);
  let probe;
  try {
    probe = await openEncounterHost(join(dir,"probe"));
    await enterWorld1Course(live,"course-1-4");
    // The first deck approach from the 59-decision clear, ending mid-jump.
    for (const [mask,frames] of [[130,1],[131,36],[130,21],[0,1],[131,32],[130,33],
      [66,17],[67,6],[66,3],[0,25],[130,9],[131,6],[130,3],[0,25],[130,1],[131,20]]) {
      await live.next({op:"step",mask,frames,preview:false});
    }
    await live.next({op:"save",slot:"world1"});
    const stage = stages.find(s=>s.id==="1-4")!;
    const session = await openDirectedCourse(live,probe,stage,{});
    const p = session.packet;
    assert.ok(Buffer.from(p.ram,"base64")[0xd8]);
    const v = quickMenu(session,stage,null);
    await enrichQuick(v,live,p,8,Infinity,()=>!v.considered.run.endpointChecked);
    const expected = v.considered.run;
    assert.ok(expected.supported && expected.pauseFrame > 0 && expected.pauseFrame < v.byId.get("run").masks.length);
    presentMenu(v,p,[],true,stage.id);
    const row = await session.takeTurn("run",session.install(v));
    assert.equal(row.motionFrames,expected.pauseFrame);
    assert.deepEqual(row.to,expected.end);
    assert.equal(Buffer.from(session.packet.ram,"base64")[0xd8],0);
  } finally {
    probe?.close(); live.close(); rmSync(dir,{recursive:true,force:true});
  }
});

test("mushroom collection is witnessed on the pickup frame even while the screen scrolls", () => {
  const before = Buffer.alloc(2048);
  before[0x671 + 5] = 13;
  before[0x661 + 5] = 2;
  const after = Buffer.from(before);
  after[0x661 + 5] = 0;
  after[0xac + 5] = 139;
  after[0x780] = 3;
  assert.equal(collectedPowerup(before, after), undefined);
  after[0x79e + 4] = 9;
  after[0x7a3 + 4] = 47;
  after[0x7ad + 4] = 136;
  assert.equal(collectedPowerup(before, after), "Collected Super Mushroom.");
  assert.equal(collectedPowerup(after, after), undefined);
});

// Actual inputs from the entrance to decision 84 of the five-life pyramid trial.
const lowerWallApproach = [[130,22],[131,36],[130,73],[16,55],[130,64],[66,1],[67,10],[1,26],
  [0,35],[66,1],[67,6],[66,32],[130,1],[131,20],[130,31],[131,36],[130,4],[128,2],
  [0,46],[130,7],[131,30],[130,12],[131,13],[130,65],[66,12],[67,31],[66,10],
  [32,90],[130,1],[131,48]];

test("at the recorded slope stall both menu paths recommend acquiring the downhill shell", async () => {
  const dir = mkdtempSync(join(tmpdir(),"pyramid-slope-pickup-"));
  const stage = stages.find(s => s.id === "2-pyramid")!;
  let live,probe;
  try {
    assert.equal((await prepareEntrances(dir,[stage])).size,0);
    mkdirSync(join(dir,"run")); mkdirSync(join(dir,"probe"));
    copyFileSync(join(dir,"entrances",stage.id+".state"),join(dir,"run/world1.state"));
    live = await openEncounterHost(dir,null,true,"deferred");
    probe = await openEncounterHost(join(dir,"probe"),null,true,"deferred");
    const topology = await prepareSectors(stage.id,live,await live.next({op:"load",slot:"world1"}));
    const seen = new SeenMemory();
    seen.observe(await live.next({op:"load",slot:"world1"}));
    const approach = [[130,22],[131,36],[130,73],[16,55],[130,64],[66,1],[67,10],[1,26],
      [0,35],[130,1],[131,36],[130,84],[131,31],[130,10],[66,48],[130,18]];
    for (const [mask,frames] of approach) {
      for (let i=0;i<frames;i++) seen.observe(await live.next({op:"step",mask,frames:1,preview:false}));
    }
    await live.next({op:"save",slot:"world1"});
    const session = await openDirectedCourse(live,probe,stage,{topology,seen});
    const full = await session.view(), packet = session.packet;
    assert.equal(full.hash,"c42d233ef6656ab3a04415f8dba557577c5035105e73b8024e05663562b407b0");
    const quick = quickMenu(session,stage,null);
    await enrichQuick(quick,live,packet,8,Infinity,()=>true);
    for (const v of [full,quick]) {
      presentMenu(v,packet,[],true,stage.id,[]);
      assert.equal(v.recommended,v.gatePickup);
      assert.equal(v.shortGoal.kind,"shell");
      assert.deepEqual([v.shortGoal.target.x,v.shortGoal.target.y],[570,413]);
      assert.equal(v.considered[v.recommended].goalRating,"gets shell");
    }
    await session.takeTurn(full.recommended,full);
    assert.ok(Buffer.from(session.packet.ram,"base64").subarray(0x661,0x666).includes(4));
  } finally {
    live?.close(); probe?.close(); rmSync(dir,{recursive:true,force:true});
  }
});

test("the pyramid director sends Mario back for a previously seen shell source at the lower wall", async () => {
  const dir = mkdtempSync(join(tmpdir(), "director-remembered-shell-"));
  const stage = stages.find(s => s.id === "2-pyramid")!;
  let live, probe;
  try {
    assert.equal((await prepareEntrances(dir, [stage])).size, 0);
    mkdirSync(join(dir, "run")); mkdirSync(join(dir, "probe"));
    copyFileSync(join(dir, "entrances", stage.id + ".state"), join(dir, "run/world1.state"));
    live = await openEncounterHost(dir);
    probe = await openEncounterHost(join(dir, "probe"));
    const entrance = await live.next({op:"load", slot:"world1"});
    const topology = await prepareSectors(stage.id, live, entrance);
    const seen = new SeenMemory();
    seen.observe(await live.next({op:"load", slot:"world1"}));
    for (const [mask, frames] of lowerWallApproach) {
      for (let i = 0; i < frames; i++)
        seen.observe(await live.next({op:"step", mask, frames:1, preview:false}));
    }
    await live.next({op:"save", slot:"world1"});
    const session = await openDirectedCourse(live, probe, stage, {topology, seen, searchMs:0});
    const view = await session.view();
    assert.equal(view.hash, "d9085e457ea9bf88e09a15aa03ec0522439dd0c9566843ad728c0bbba0764718");
    assert.match(view.screenGoal, /Buzzy Beetle .*seen/);
    const id = view.courseContext.match(/explorer recommends (\w+)/i)?.[1];
    assert.ok(id && view.considered[id].end.x < 599, view.courseContext);
  } finally {
    live?.close(); probe?.close(); rmSync(dir, {recursive:true, force:true});
  }
});

test("a kick returns the first broken brick frame in both independent and shared forecasts", async () => {
  const dir = mkdtempSync(join(tmpdir(), "pyramid-shell-impact-"));
  const stage = stages.find(s => s.id === "2-pyramid")!;
  let host;
  try {
    assert.equal((await prepareEntrances(dir, [stage])).size, 0);
    mkdirSync(join(dir, "run"));
    copyFileSync(join(dir, "entrances", stage.id + ".state"), join(dir, "run/world1.state"));
    host = await openEncounterHost(dir);
    let p = await host.next({op:"load", slot:"world1"});
    const approach = [...lowerWallApproach, [66,12],[67,31],[66,134],[67,31],[66,10],[130,5],
      [131,24],[1,14],[0,21],[66,1],[67,38],[130,10],[0,9],[66,1],[67,6],[66,64],
      [2,12],[130,128],[66,72],[130,7],[131,30],[130,11]];
    for (const [mask, frames] of approach) p = await host.next({op:"step", mask, frames, preview:false});
    const slot = Buffer.from(p.ram,"base64").subarray(0x661,0x666).indexOf(4);
    assert.ok(slot >= 0);
    const masks = [...Array(14).fill(66),130,130,128,128,...Array(46).fill(0)];
    const full = {masks, jump:false, rng_samples:1};
    const interrupt = {...full, stop_on_shell_brick:slot};
    const moves = [full, interrupt, {...interrupt, masks:masks.slice(0,43)},
      {...interrupt, stop_on_shell_brick:(slot+1)%5}];
    const run = share_prefixes => host.next({op:"probe_course", moves, share_prefixes});
    const {forecasts} = await run(false);
    assert.deepEqual((await run(true)).forecasts, forecasts);
    assert.deepEqual(forecasts.map(f => f.frames), [64,44,43,64]);
    const brick = f => stageTile(Buffer.from(f.cart, "base64"),42,20);
    assert.equal(brick(forecasts[2]),0x67);
    assert.equal(brick(forecasts[1]),0x80);
    const wall = stepGoal("Break the brick.","brick",{x:680,y:328});
    assert.equal(progressRating(wall,null,null,{},null,forecasts[1],p),"opens target brick");
    await host.next({op:"save",slot:"practice"});
    for (const [mask,frames] of [[66,14],[130,2],[128,2],[0,26]])
      p = await host.next({op:"step", mask, frames, preview:false});
    // Live play uses the real RNG; compare it with the same unseeded inputs.
    let actual = await host.next({op:"load",slot:"practice"});
    for (const [mask,frames] of [[66,14],[130,2],[128,2],[0,46]])
      actual = await host.next({op:"step", mask, frames, preview:false, watch_shell_brick:slot});
    assert.deepEqual(actual.shell_impact,[680,336]);
    assert.equal(actual.ram,p.ram);
    assert.equal(actual.cart,p.cart);
  } finally { host?.close(); rmSync(dir, {recursive:true,force:true}); }
});

test("at the pyramid wall the director recommends a safe approach to the upper platform", async () => {
  const dir = mkdtempSync(join(tmpdir(), "director-pyramid-wall-"));
  const stage = stages.find(s => s.id === "2-pyramid")!;
  let live, probe;
  try {
    assert.equal((await prepareEntrances(dir,[stage])).size,0);
    mkdirSync(join(dir,"run"), {recursive:true});
    mkdirSync(join(dir,"probe"));
    copyFileSync(join(dir,"entrances",stage.id+".state"),join(dir,"run/world1.state"));
    live = await openEncounterHost(dir);
    probe = await openEncounterHost(join(dir,"probe"));
    const entrance = await live.next({op:"load",slot:"world1"});
    const topology = await prepareSectors(stage.id,live,entrance);
    await live.next({op:"load",slot:"world1"});
    // Gary's inputs up to the first stationary decision at the wall.
    const approach = [[130,22],[131,36],[130,73],[16,55],[130,64],[66,1],[67,10],
      [1,26],[0,35],[130,1],[131,36],[130,86],[131,28],[130,13],[66,64],[130,14],
      [131,28],[130,34],[66,48],[130,14],[131,28],[130,12],[0,1],[17,48],[16,64],
      [130,71],[131,30],[130,27],[0,15]];
    for (const [mask,frames] of approach) await live.next({op:"step",mask,frames,preview:false});
    await live.next({op:"save",slot:"world1"});
    // Exercise the local recommendation even when search has no time for a plan.
    const session = await openDirectedCourse(live,probe,stage,{topology,searchMs:0});
    const v = await session.view();
    assert.equal(v.hash,"297b578a5c3ff1efb9886a4a692dbb81516948414edcdda77809bb0a9c9814f7");
    assert.match(v.screenGoal,/platform near \(760, 256\)/);
    assert.equal(v.shortGoal.kind,"platform");
    assert.deepEqual([v.shortGoal.target.x,v.shortGoal.target.y],[760,256]);
    const id = v.courseContext.match(/explorer recommends (\w+)/)?.[1];
    assert.ok(id && v.byId.has(id));
    assert.ok(v.considered[id].end.x < 843);
    assert.ok(!v.byId.get(id).strandedLanding);
    assert.ok(v.byId.has("wait15"));
  } finally { live?.close(); probe?.close(); rmSync(dir,{recursive:true,force:true}); }
});

test("timing summaries count only measured turns, including zero-millisecond searches", () => {
  const t = decisionTimings([
    { elapsedMs: 250, routeSearchMs: 0 },
    { elapsedMs: 750 },
    { elapsedMs: 1000 },
    { elapsedMs: 600 },
  ]);
  assert.equal(t.responseMs.median, 675);
  assert.equal(t.responseMs.mean, 650);
  assert.equal(t.responseMs.p90, 1000);
  assert.equal(t.routeSearchMs.count, 1);
  assert.equal(t.routeSearchMs.median, 0);
  assert.equal(t.preparationMs, null);
});

test("emulator profile counts only executed prefixes of moves starting with the same seed", async () => {
  const dir = mkdtempSync(join(tmpdir(),"course-timing-"));
  try {
    const events = [[0,0,2],[1,0,3],[0,1,2]].map(([move_index,index,frames]) => ({
      kind:"move", move_index, index, frames, elapsed_ms:3, clock_ms:2,
      slowest_frame:1, slowest_frame_ms:1,
    }));
    const row = {turn:1,batch:1,group:"candidates",host:"live",op:"probe_course",wallMs:4,
      profile:{native_ms:3, reused_endpoints:0}, moves:[{masks:[2,3,8]},{masks:[2,3,9]}], simulations:events};
    writeFileSync(join(dir,"phase-timings.jsonl"), JSON.stringify({turn:1,phases:{menu:5}})+"\n");
    writeFileSync(join(dir,"emulator-trace.jsonl"), JSON.stringify(row)+'\n{"turn":2');
    const report = await summarizeEmulatorProfile(dir,1);
    assert.deepEqual(report.movePrefixWork.candidates,{frames:7,sharedFrames:2});
    assert.equal(report.decisions[0].candidateMs,4);
    assert.equal(report.kinds.move.elapsedMs,9);
  } finally {rmSync(dir,{recursive:true,force:true});}
});

test("shared branches preserve RNG summaries, early landings, intermediate endpoints and cache reuse", async () => {
  const dir = mkdtempSync(join(tmpdir(),"prefix-branches-"));
  const host = await openEncounterHost(dir);
  try {
    await prepareScriptStart(host,"goomba","A");
    const long = [0,...Array(110).fill(1)];
    const proposals = [
      {masks:long,jump:true}, {masks:long,jump:false}, {masks:long.slice(0,10),jump:false},
      {masks:[...long.slice(0,10),128,128],jump:false}, {masks:long.slice(0,10),jump:false},
    ];
    for (const seeds of [0,1,3]) {
      const moves = proposals.map(m=>({...m,rng_samples:seeds}));
      const cmd = {op:"probe_course",moves,profile:true,endpoints:seeds===1?"retain":"off"};
      const original = await host.next({...cmd,endpoints:"off"});
      const tree = await host.next({...cmd,share_prefixes:true,trace_simulations:true});
      assert.deepEqual(tree.forecasts,original.forecasts);
      const work=tree.profile.prefix_tree;
      assert.equal(work.logical_frames,original.profile.sampled_frames);
      assert.ok(work.emulated_frames < work.logical_frames);
      assert.equal(work.trajectories, moves.length*Math.max(1,seeds));
      assert.equal(tree.simulations.reduce((sum,s)=>sum+s.frames,0),work.emulated_frames);
      for (const [i,f] of tree.forecasts.entries()) {
        const segments = tree.simulations.filter(s=>s.index===(seeds?0:null) && s.prefix.move_indices.includes(i));
        segments.sort((a,b)=>a.prefix.start_frame-b.prefix.start_frame);
        let depth=0;
        for(const s of segments) { assert.equal(s.prefix.start_frame,depth); depth+=s.frames; }
        if (seeds<=1) assert.equal(depth,f.frames);
      }
      if (seeds===1) {
        const exact={masks:long.slice(0,tree.forecasts[0].frames),jump:false,rng_samples:1,check_next:true};
        assert.ok(exact.masks.length<long.length);
        const check={op:"probe_course",moves:[exact],profile:true};
        const warm=await host.next({...check,endpoints:"reuse"});
        const cold=await host.next(check);
        assert.equal(warm.profile.reused_endpoints,1);
        assert.deepEqual(warm.forecasts[0].follow,cold.forecasts[0].follow);
      }
    }
  } finally {host.close();rmSync(dir,{recursive:true,force:true});}
});

test("landing pruning distinguishes room to stop, a skidding fall and a closing Goomba", async () => {
  for (const encounter of ["gap", "goomba"]) {
    const dir = mkdtempSync(join(tmpdir(), "landing-pruning-"));
    const live = await openEncounterHost(dir);
    try {
      await prepareScriptStart(live, encounter, "A");
      const durations = encounter === "gap" ? [20] : [8, 50];
      const moves = durations.map(n => ({
        masks: Array(n).fill(130), jump: false, check_next: true, scroll_window: true,
        known_landing_x: encounter === "gap" ? [1024, 1280] : [0, 255],
      }));
      if (encounter === "goomba") moves.push({...moves[0], masks:[1]});
      const full = await live.next({op: "probe_course", profile: true, moves});
      if (encounter === "goomba") {
        const movingThreat = {...moves[1], first_known_escape:true};
        const {forecasts:[escape]} = await live.next({op:"probe_course", profile:true, moves:[movingThreat]});
        assert.ok(!escape.neutral_safe);
        assert.equal(escape.neutral_death,full.forecasts[1].neutral_death);
        assert.equal(escape.follow.partial,true);
        assert.ok(escape.follow.masks.length);
        assert.ok(escape.landing_profile.recipes < full.forecasts[1].landing_profile.recipes);
      }
      const adaptive = await live.next({op: "probe_course", profile: true,
        moves: moves.map(m => ({...m, prune_resting: true}))});
      for (const [i, f] of adaptive.forecasts.entries()) {
        const reference = full.forecasts[i];
        assert.equal(f.ram, reference.ram);
        const airborne = Buffer.from(f.ram, "base64")[0xd8] !== 0;
        if (encounter === "goomba" && durations[i] !== 50) {
          assert.equal(airborne, i === 2);
          assert.equal(!!f.rested, !airborne);
          assert.equal(f.neutral_safe, true);
          assert.equal(f.landing_profile.neutral_frames, 120);
          assert.equal(f.landing_profile.recipes, 0);
          assert.equal(f.follow, null);
          assert.equal(f.neutral_death, null);
        } else {
          assert.ok(f.neutral_death > 0);
          assert.equal(f.neutral_death, reference.neutral_death);
          assert.ok(!f.neutral_safe);
          if (encounter === "gap") {
            // Mario can still jump on the first frame before skidding off.
            assert.ok(f.follow.masks[0] & 1);
            const [escape] = (await live.next({op:"probe_course", moves:[{
              masks:[...moves[i].masks, ...f.follow.masks, ...Array(18).fill(0)],
              jump:false, rng_samples:1,
            }], summarize_rng:true})).forecasts;
            assert.equal(escape.rng.survived,1);
            assert.equal(escape.rng.damaged,0);
          } else {
            assert.ok(f.follow.partial);
            assert.ok(f.landing_profile.recipes < 8);
            assert.equal(f.follow.exits, 1);
            assert.ok(reference.follow.exits >= f.follow.exits);
            assert.ok(f.follow.masks.length);
          }
          assert.ok(!f.rested);
        }
      }
    } finally {
      live.close();
      rmSync(dir, {recursive:true, force:true});
    }
  }
});

test("cached course endpoints require the exact executed inputs, seed and live starting state", async () => {
  const dir = mkdtempSync(join(tmpdir(), "course-endpoint-"));
  const host = await openEncounterHost(dir);
  try {
    await prepareScriptStart(host, "goomba", "A");
    const proposal = {masks: [0, ...Array(110).fill(1)], jump: true, rng_samples: 1};
    const probe = (move, endpoints, options = {}) => host.next({
      op: "probe_course", moves: [move], profile: true, endpoints, ...options,
    });
    const saved = (await probe(proposal, "retain")).forecasts[0];
    assert.ok(saved.frames > 1 && saved.frames < proposal.masks.length);
    const exact = {...proposal, masks: proposal.masks.slice(0, saved.frames), jump: false};
    const check = {...exact, check_next: true, scroll_window: true};
    const warm = await probe(check, "reuse");
    const traced = await probe(check, "reuse", {trace_simulations:true});
    assert.ok(traced.simulations.every(s => s.move_index === 0 && s.kind !== "move"));
    const neutral = traced.simulations.filter(s => s.kind === "neutral");
    assert.equal(neutral.length, 1);
    assert.equal(neutral[0].frames, warm.forecasts[0].landing_profile.neutral_frames);
    const escapes = traced.simulations.filter(s => s.kind === "escape");
    assert.equal(escapes.length, warm.forecasts[0].landing_profile.recipes);
    assert.equal(escapes.reduce((n,s) => n+s.frames, 0), warm.forecasts[0].landing_profile.jump_frames);
    assert.equal(new Set(escapes.map(s=>s.index)).size, escapes.length);
    for (const s of traced.simulations) {
      assert.ok(s.elapsed_ms >= s.clock_ms && s.clock_ms >= s.slowest_frame_ms && s.slowest_frame_ms > 0);
      assert.ok(s.slowest_frame >= 1 && s.slowest_frame <= s.frames);
    }
    assert.deepEqual(traced.forecasts[0].follow, warm.forecasts[0].follow);
    const multi = await probe({...exact,rng_samples:3}, "off", {trace_simulations:true,summarize_rng:true});
    assert.deepEqual(multi.simulations.map(s=>s.index).sort(), [0,1,2]);
    assert.equal(multi.simulations.reduce((n,s)=>n+s.frames,0), multi.profile.sampled_frames);
    assert.deepEqual(multi.forecasts, (await probe({...exact,rng_samples:3}, "off", {summarize_rng:true})).forecasts);
    const cold = await probe(check, "off");
    assert.equal(warm.profile.reused_endpoints, 1);
    assert.equal(warm.profile.sampled_frames, 0);
    const {landing_profile: work, ...cached} = warm.forecasts[0];
    const {landing_profile: originalWork, ...original} = cold.forecasts[0];
    assert.deepEqual(cached, original);
    assert.equal(work.move_frames, 0);
    assert.equal(originalWork.move_frames, saved.frames);
    assert.equal(work.wait_frames, 0);
    const independentWait = await probe({...check, scroll_window: false}, "off");
    assert.deepEqual(cached.follow, independentWait.forecasts[0].follow);
    const selected = await probe({...check, scroll_window: false}, "reuse");
    assert.equal(selected.forecasts[0].landing_profile.wait_frames, 0);
    assert.deepEqual(selected.forecasts[0].follow, independentWait.forecasts[0].follow);
    const risk = {summarize_rng: true};
    const cachedRisk = await probe(exact, "reuse", risk);
    assert.deepEqual(cachedRisk.forecasts, (await probe(exact, "off", risk)).forecasts);
    assert.equal(cachedRisk.profile.reused_endpoints, 1);
    for (const move of [
      {...exact, masks: [...exact.masks, 0]}, {...exact, rng_samples: 0},
      {...exact, jump: true},
    ]) {
      const miss = await probe(move, "reuse");
      assert.equal(miss.profile.reused_endpoints, 0);
      assert.deepEqual(miss.forecasts, (await probe(move, "off")).forecasts);
    }
    // A lone forecast runs from the live RNG, so its cached endpoint cannot
    // stand in for any of three seeded samples. Once the sampled batch is
    // retained, all three trajectories can be reused.
    const three = {...exact, rng_samples:3};
    const partial = await probe(three, "reuse", risk);
    const reference = await probe(three, "off", risk);
    assert.equal(partial.profile.reused_endpoints,0);
    assert.deepEqual(partial.forecasts,reference.forecasts);
    await probe(three, "retain", risk);
    const all = await probe(three, "reuse", risk);
    assert.equal(all.profile.reused_endpoints,3);
    assert.equal(all.profile.sampled_frames,0);
    assert.deepEqual(all.forecasts,reference.forecasts);
    await host.next({op: "save", slot: "world1"});
    assert.equal((await probe(exact, "reuse")).profile.reused_endpoints, 1);
    await host.next({op: "load", slot: "world1"});
    assert.equal((await probe(exact, "reuse")).profile.reused_endpoints, 0);
    await probe(proposal, "retain");
    const tracedStep = await host.next({op: "step", mask: 128, frames: 1, trace_simulations:true});
    assert.equal(tracedStep.step_profile.frames,1);
    assert.ok(tracedStep.step_profile.clock_ms > 0);
    assert.equal((await probe(exact, "reuse")).profile.reused_endpoints, 0);
    await host.next({op:"load",slot:"world1"});
    const ordinaryStep = await host.next({op:"step",mask:128,frames:1});
    assert.equal(ordinaryStep.step_profile,undefined);
    assert.equal(ordinaryStep.ram,tracedStep.ram);
    assert.equal(ordinaryStep.cart,tracedStep.cart);
  } finally {
    host.close();
    rmSync(dir, {recursive: true, force: true});
  }
});

test("an active Hammer Bro keeps the configured seed count for every offered action", async () => {
  const dir = mkdtempSync(join(tmpdir(), "director-hammer-risk-"));
  mkdirSync(join(dir, "probe"));
  const live = await openEncounterHost(dir);
  const probe = await openEncounterHost(join(dir, "probe"));
  try {
    await enterWorld1Course(live, "course-1-hammer-bro");
    await live.next({ op: "save", slot: "world1" });
    const stage = stages.find(s => s.id === "1-hammerbro-1")!;
    const session = await openDirectedCourse(live, probe, stage, { samples: 3, budget: 1 });
    const view = await session.view();
    assert.ok(view.byId.size > 0);
    for (const id of view.byId.keys()) {
      assert.equal(view.risks[id].samples, 3);
      assert.match(view.orders[id], /Across 3 RNG samples/);
    }
  } finally {
    live.close();
    probe.close();
    rmSync(dir, { recursive: true, force: true });
  }
});

test("a director override retains the witnessed death across lives and invalidates the old order", async () => {
  const dir = mkdtempSync(join(tmpdir(), "director-respawn-"));
  mkdirSync(join(dir, "probe"));
  const live = await openEncounterHost(dir),
    probe = await openEncounterHost(join(dir, "probe"));
  try {
    await prepareScriptStart(live, "gap", "A");
    const falling = await live.next({ op: "step", mask: 130, frames: 36 });
    assert.equal(evidence(falling).dying, 0);
    await live.next({ op: "save", slot: "world1" });
    const stage = stages.find((s) => s.id === "1-1")!;
    const session = await openDirectedCourse(live, probe, stage, {
      budget: 1,
      attempts: 2,
      samples: 3,
    });
    const first = await session.view();
    assert.equal(await session.view(), first);
    const wait = Object.keys(first.orders).find((k) => k.startsWith("wait"));
    assert.ok(wait);
    assert.equal(first.risks[wait].samples, 1);
    assert.equal(first.risks[wait].survived, 0);
    assert.match(first.orders[wait], /one .*forecast, Mario dies/);
    await assert.rejects(session.takeTurn("invented", first));
    const loss = await session.takeTurn(wait, first, {
      remember: "The gap needs an earlier takeoff.",
    });
    assert.ok(!Object.hasOwn(loss, "remember"));
    assert.ok(
      loss.routeSearchMs <= loss.preparationMs &&
        loss.preparationMs <= loss.decisionPauseMs,
    );
    assert.match(loss.outcome, /death/);
    assert.equal(loss.nextHash, first.hash);
    const second = await session.view();
    assert.equal(second.attempt, 2);
    assert.equal(second.hash, first.hash);
    assert.doesNotMatch(second.courseContext, /earlier takeoff/);
    assert.match(second.courseContext, /Recent lost lives/);
    await assert.rejects(session.takeTurn(wait, first), /current paused turn/);
    assert.equal(session.history.length, 1);
    await session.takeTurn(wait, second);
    assert.ok(session.finished);
    assert.equal(session.won, false);
    const archive = join(dir, "archive");
    mkdirSync(archive);
    writeFileSync(
      join(archive, "session.json"),
      JSON.stringify({ stage: stage.id }),
    );
    writeFileSync(
      join(archive, "turns.jsonl"),
      JSON.stringify(loss) + '\n{"turn":',
    );
    await renderGaryCourse(archive, join(dir, "run/world1.state"));
    const preview = readFileSync(join(archive, "preview.html"), "utf8");
    assert.match(preview, /"outcome":"Through decision 1\./);
    writeFileSync(
      join(archive, "result.json"),
      JSON.stringify({ stage: stage.id, won: false }),
    );
    writeFileSync(
      join(archive, "turns.jsonl"),
      session.history.map((h) => JSON.stringify(h)).join("\n"),
    );
    await renderGaryCourse(archive, join(dir, "run/world1.state"));
    const page = readFileSync(join(archive, "replay.html"), "utf8");
    const [replay] = JSON.parse(page.match(/const runs=(.*);\n/)[1]);
    assert.equal(replay.history[1].start, loss.frames + 1);
    assert.equal(
      replay.film.length,
      session.history.reduce((frames, h) => frames + h.frames, 2),
    );
    assert.match(replay.video, /^data:video\/mp4;base64,/);
    assert.doesNotMatch(replay.history[1].courseContext, /earlier takeoff/);
    assert.match(replay.history[1].courseContext, /Recent lost lives/);
  } finally {
    live.close();
    probe.close();
    rmSync(dir, { recursive: true, force: true });
  }
});

test("the course director recalls two witnessed deaths when life three reaches the same landing", async () => {
  const dir = mkdtempSync(join(tmpdir(), "course-loop-gap-"));
  mkdirSync(join(dir, "probe"));
  const live = await openEncounterHost(dir), probe = await openEncounterHost(join(dir, "probe"));
  try {
    await prepareScriptStart(live, "gap", "A");
    await live.next({op:"step",mask:130,frames:36});
    await live.next({op:"save",slot:"world1"});
    const stage = stages.find(s => s.id === "1-1");
    const session = await openDirectedCourse(live,probe,stage,{attempts:Infinity,budget:1,samples:3});
    for (const life of [1,2]) {
      const menu = await session.view();
      const wait = Object.keys(menu.orders).find(id => id.startsWith("wait"));
      const row = await session.takeTurn(wait,menu);
      assert.equal(row.attempt,life);
      assert.equal(row.approach.died,true);
      assert.equal(row.respawned,true);
    }
    const menu = await session.view();
    assert.equal(menu.attempt,3);
    assert.deepEqual(menu.loopGuidance.turns,[1,2]);
    assert.match(menu.courseContext,/Two lives ended/);
    assert.ok(menu.byId.size >= 1 && menu.byId.size <= 3);
  } finally {
    live.close(); probe.close();
    rmSync(dir,{recursive:true,force:true});
  }
});
