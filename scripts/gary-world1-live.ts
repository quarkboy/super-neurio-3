import assert from "node:assert/strict";
import { appendFileSync, copyFileSync, mkdirSync, mkdtempSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { inCourseAnimation, SeenMemory } from "../service/course-motor.ts";
import { mapState } from "../service/map-motor.ts";
import { stages } from "./campaign-stages.ts";
import { awaitAirshipControl, boardAirship } from "./campaign-entrances.ts";
import { prepareSectors } from "./course-sectors.ts";
import { openCourseWatch, showCourseDecisions } from "./course-watch.ts";
import { openDeadlineCourse } from "./deadline-course.ts";
import { openVerifiedCourse } from "./verified-course.ts";
import { directWithGary } from "./directed-pipe-gary.ts";
import { openEncounterHost } from "./encounter-host.ts";
import { evidence } from "./fixtures.ts";
import { renderGaryCourse } from "./gary-course-replay.ts";

mkdirSync("run", {recursive:true});
const world = Number(process.argv.find(arg=>arg.startsWith("--world="))?.slice(8) ?? 1);
assert.ok(world===1 || world===2);
const resume = process.argv.find(arg=>arg.startsWith("--resume-map="))?.slice(13);
const out = mkdtempSync("run/gary-world"+world+"-live-");
const work = mkdtempSync(join(tmpdir(), "gary-world1-"));
mkdirSync(join(work, "run"));
mkdirSync(join(work, "probe", "run"), {recursive:true});
const engine = process.env.COURSE_GARY_ENGINE || "openRouter";
const verified = process.argv.includes("--verified-menu");
const watch = await openCourseWatch();
const live = watch.wrap(await openEncounterHost(work, null, true, "deferred"));
const probe = await openEncounterHost(join(work,"probe"), null, true, "deferred");
const visits = [];
const cleared = new Set<string>();
const memories = new Map();
const previous = new Map();
let replays = Promise.resolve();
let p;
const playCourses = stages.filter(s=>s.world===world && s.category==="course");
function worldTwoTargets(packet) {
  const cart = Buffer.from(packet.cart,"base64");
  return playCourses.filter(s=>!cleared.has(s.id)).map(s=>{
    const mobile = s.slot != null;
    const col = mobile ? cart[0x1f07+s.slot]*16+(cart[0x1ef9+s.slot]>>4) : s.col;
    return {id:s.id,name:s.id,castle:s.tile===0xc9,hammerBro:mobile,col,
      x:(col%16)*16,y:mobile ? cart[0x1eeb+s.slot] : s.y};
  });
}
const step = async (mask = 0) => p = await live.next({op:"step", frames:1, mask, preview:false});
const json = (file, value) => writeFileSync(file, JSON.stringify(value, null, 2) + "\n");
function progress(phase) {
  const state = mapState(p);
  json(join(out,"progress.tmp"), {phase, startingLives:99, lives:state.lives, world:state.world,
    cleared:[...cleared], decisions:visits.reduce((sum,v)=>sum+v.turns,0), visits});
  renameSync(join(out,"progress.tmp"), join(out,"progress.json"));
}
function transition(phase) {
  watch.update({phase,stage:"World " + mapState(p).world + " · " + evidence(p).lives + " lives",
    orders:{},choice:null,hint:null,suggested:null,levelGoal:null,roomGoal:null,goalRoom:null,shortGoal:null,goal:null,last:phase});
}
async function until(test, limit, dismiss = false) {
  for (let n = 0; n < limit && !test(); n++) {
    const raw = evidence(p);
    if (raw.lives === 255) throw Error("Game over after exhausting the campaign lives");
    await step(dismiss && n > 120 && n % 45 === 0 && !raw.tileset && raw.mapOperation !== 13 ? 1 : 0);
  }
  if (!test()) throw Error("Map or course transition timed out: " + JSON.stringify(evidence(p)));
}
function playable() {
  const r = evidence(p);
  // The renderer starts before Level_Initialize sets Player_XStart. A press
  // during that interval can expire before Mario gets his first physics tick.
  const playerInitialized = Buffer.from(p.ram,"base64")[0xeb] !== 0;
  return r.tileset && playerInitialized && !r.dying && !r.halt && !inCourseAnimation(p) &&
    (r.renderer === 0xc0 || (r.renderer === 0xa0 && r.tileset === 2));
}
console.log("Campaign archive:", out);
try {
  watch.update({stage:"World "+world, phase:"Starting campaign", orders:{}});
  if (process.argv.includes("--wait-for-viewer")) await watch.waitForViewer();
  if (resume) {
    const saved = JSON.parse(readFileSync(join(resume,"map-progress.json"),"utf8"));
    assert.equal(saved.world,world);
    visits.push(...saved.visits.map((v,i)=>({...v,archive:v.archive ??
      join(resume,String(i+1).padStart(3,"0")+"-"+v.stage)})));
    for (const id of saved.cleared) cleared.add(id);
    copyFileSync(join(resume,"map.state"),join(work,"run/world1.state"));
    p = await live.next({op:"load",slot:"world1"});
    assert.equal(mapState(p).lives,saved.lives);
  } else {
    for (const [mask,n] of [[0,120],[8,2],[0,35],[8,2]])
      for (let f=0; f<n; f++) await step(mask);
    if (world!==1) {
      for (let f=0; f<52; f++) await step();
      p = await live.next({op:"title_world_fixture",world});
    }
    await until(()=>mapState(p).ready,600);
    p = await live.next({op:"campaign_starting_lives",lives:99});
    assert.equal(mapState(p).lives,99);
  }
  assert.equal(mapState(p).world,world);
  console.log("World",world,"map with",mapState(p).lives,"lives.");
  while (mapState(p).world === world) {
    const state = mapState(p);
    assert.ok(state.ready);
    if (world===1) for (const id of state.cleared) cleared.add(id);
    transition("Selecting the next course");
    progress("On the map");
    await live.next({op:"save",slot:"world1"});
    copyFileSync(join(work,"run/world1.state"),join(out,"map.state"));
    copyFileSync(join(out,"progress.json"),join(out,"map-progress.json"));
    const {routes} = await live.next({op:"map_routes"});
    let target, route;
    const remaining = world===1 ? state.remaining : worldTwoTargets(p);
    for (const e of remaining) {
      if (e.castle && remaining.length > 1) continue;
      const pos = world===1 && e.hammerBro ? state.hammerBro : e;
      route = routes.find(r=>r.x===pos?.x && r.y===pos?.y && (world===1 ?
        (e.hammerBro || r.x!==state.hammerBro?.x || r.y!==state.hammerBro?.y) :
        Buffer.from(r.ram,"base64")[0x77]===(e.col>>4) &&
        (e.hammerBro || !remaining.some(b=>b.hammerBro && b.col===e.col && b.y===e.y))));
      if (route) { target = e; break; }
    }
    if (!target && world===2) target = remaining.find(e=>e.hammerBro) ?? remaining.find(e=>!e.castle) ?? remaining[0];
    if (!target) throw Error("No route to remaining encounters: " + remaining.map(e=>e.id));
    const id = ({"1-fortress":"1-fort-1","1-hammer-bro":"1-hammerbro-1"})[target.id] ?? target.id;
    const definition = stages.find(s=>s.id===id);
    assert.ok(definition);
    const mapPanel = target.hammerBro ? {col:world===2 ? target.col : route.x>>4,y:world===2 ? target.y : route.y} : {};
    const stage = {...definition,...mapPanel};
    watch.update({phase:"Entering " + target.name,stage:target.name + " · " + state.lives + " lives"});
    console.log("Entering",id,"with",state.lives,"lives");
    if (route) {
      for (const mask of route.masks) await step(mask);
    } else {
      console.log("Map selector to",target.id,target.col,target.y);
      p = await live.next({op:"campaign_map_fixture",x:target.x,x_hi:target.col>>4,y:target.y,align_camera:true});
      for (let f=0; f<4; f++) await step();
      for (let n=0; n<1000 && !evidence(p).tileset; n++) await step(n%40===0 ? 1 : 0);
    }
    if (target.castle) {
      transition("Castle dialogue and airship boarding");
      p = await boardAirship(p, mask=>step(mask));
      p = await awaitAirshipControl(live,p,()=>step());
      watch.update({stage:id+" · "+state.lives+" lives",phase:"Airship deck"});
    }
    await until(playable,3600,true);
    await live.next({op:"save",slot:"world1"});
    const ordinal = visits.length + 1;
    const folder = join(out,String(ordinal).padStart(3,"0")+"-"+id);
    mkdirSync(folder);
    copyFileSync(join(work,"run/world1.state"),join(folder,"entrance.state"));
    const settings = {stage:id,mapPanel,engine,bounded:!verified,verifiedFollowups:verified,compact:true,deferredPpu:true};
    json(join(folder,"session.json"),settings);
    const attempt = 1 + visits.filter(v=>v.stage===id).length;
    const visit = {stage:id,attempt,lives:state.lives,turns:0,outcome:"In progress",archive:folder};
    visits.push(visit);
    progress("Playing " + id);
    const topology = await prepareSectors(id,live,p);
    const options = {attempts:attempt,startingAttempt:attempt,
      topology,samples:8,budget:24,searchMs:1000,seen:memories.get(id) ?? new SeenMemory(),
      previousTurns:previous.get(id) ?? [],
      log(row) {
        appendFileSync(join(folder,"turns.jsonl"),JSON.stringify(row)+"\n");
        visit.turns++;
        progress("Playing " + id);
        console.log(id,"decision",visit.turns,"Gary chose",row.order,row.outcome);
      }};
    const session = verified ? await openVerifiedCourse(live,probe,stage,options,true) :
      await openDeadlineCourse(live,probe,stage,options,work,watch,true);
    if (verified) showCourseDecisions(session,watch);
    try {
      const view = session.view;
      session.view = async () => {
        const v = await view();
        v.livesRemaining = evidence(session.packet).lives;
        return v;
      };
      while (!session.finished) {
        try { await directWithGary(session,session.takeTurn,{expectedEngine:engine,maxTurns:500}); }
        catch (err) {
          if (!/^Gary (response timed out|disconnected|SDK connection failed|connection timed out|connection failed)$/.test(err.message)) throw err;
          console.warn(err.message);
          watch.update({phase:"Paused while Gary reconnects"});
          await delay(2000);
        }
      }
      p = session.packet;
      visit.outcome = session.outcome;
      if (world===2 && session.won) cleared.add(id);
      previous.set(id,(previous.get(id) ?? []).concat(session.history));
      const seen = session.seen ?? session.planningState().seen;
      if (!session.won) seen.beginLife();
      memories.set(id,seen);
      json(join(folder,"result.json"),{...settings,attempts:attempt,turns:visit.turns,won:session.won,outcome:visit.outcome});
      console.log(visit.outcome);
    } finally {session.close?.();}
    replays = replays.then(()=>renderGaryCourse(folder)).catch(err=>console.warn("Replay",folder,err.message));
    transition("Returning to the world map");
    await until(()=>mapState(p).ready,6000,true);
  }
  assert.equal(mapState(p).world,world+1);
  if (world===1) cleared.add("1-airship");
  assert.equal(cleared.size,playCourses.length,"Expected every playable encounter cleared");
  progress("World "+world+" cleared");
  transition("World "+world+" cleared");
  console.log("All",cleared.size,"encounters cleared. Reached playable World",world+1);
} catch (err) {
  if (p) progress("Stopped: " + err.message);
  watch.update({phase:"Stopped",last:err.message});
  throw err;
} finally {
  live.close();
  probe.close();
  await replays;
  watch.close();
}
