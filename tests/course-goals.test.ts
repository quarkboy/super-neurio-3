import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { runInNewContext } from "node:vm";
import { roomKey, SeenMemory } from "../service/course-motor.ts";
import { brickGoal, levelGoal, progressRating, roomGoals, stepGoal, targetExitCount, verifiedGoalExit } from "../scripts/course-goals.ts";
import { stages } from "../scripts/campaign-stages.ts";
import { CourseGoalContext } from "../scripts/gary-course-menu.ts";
import { goalFrame } from "../scripts/course-goal-frame.ts";

test("room and level goals refresh independently across entries and SDK reconnects", () => {
  const ctx = new CourseGoalContext();
  const menu = {levelGoal:"Collect the card.", roomGoal:"Find the exit.", roomVisit:"1/a/0"};
  assert.equal(ctx.updates(menu).length,2);
  ctx.account("x".repeat(64000));
  assert.deepEqual(ctx.updates(menu),[]);
  menu.roomVisit = "1/a/1";
  assert.deepEqual(ctx.updates(menu),["Room goal: Find the exit."]);
  ctx.account("x".repeat(64000));
  assert.deepEqual(ctx.updates(menu),["Level goal: Collect the card."]);
  ctx.account("x".repeat(64000));
  assert.deepEqual(ctx.updates(menu),["Room goal: Find the exit."]);
  assert.equal(new CourseGoalContext().updates(menu).length,2);
});

test("a room remembers observed exits and does not inherit the last room's landmarks", () => {
  const stage = stages.find(s => s.id === "2-pyramid");
  const door = {name:"door",x:300,y:80};
  const room = {key:"a",landmarks:[],portals:[door]}, seen = new SeenMemory();
  const goal = camera => roomGoals(stage,room,{camera,cameraY:0},seen,null,door).roomGoal;
  assert.match(goal(0),/Find the exit/);
  assert.match(goal(100),/through the door/);
  assert.match(goal(0),/through the door/);
  room.key = "b";
  assert.match(goal(0),/Find the exit/);
  for (const [id, phrase] of [["2-pyramid","end card"],["1-airship","wand"],["3-fort-2","orb"],
    ["8-bowser","Bowser"],["3-pipe-4-160","world map"]])
    assert.ok(levelGoal(stages.find(s=>s.id===id)).includes(phrase));
});

test("a pipe or door completes the goal only through the targeted mouth, including same-room travel", () => {
  const mouth = {name:"transit pipe", x:1264, y:304};
  const goal = stepGoal("Enter the pipe.","exit",mouth,mouth.name);
  const next = {name:"door", x:1296, y:304}, mouths = [mouth,next];
  const from = {x:1272,feet:368}, end = {x:1265,feet:176};
  const risk = {samples:2,survived:2,damaged:0,exit_contacts:[[1265,337],[1266,337]]};
  const count = (r) => targetExitCount(goal,mouths,r);
  const candidate = {end,targetExits:count(risk)};
  assert.equal(candidate.targetExits,2);
  assert.equal(progressRating(goal,from,candidate,{},risk),"uses target exit");
  assert.ok(verifiedGoalExit(candidate,risk));
  assert.ok(!verifiedGoalExit(candidate,{...risk,damaged:1}));
  const split = {...risk,exit_contacts:[[1265,337],[1296,320]]};
  const partial = {end,targetExits:count(split)};
  assert.equal(progressRating(goal,from,partial,{},split),"uses target exit in 1/2 samples");
  assert.ok(!verifiedGoalExit(partial,split));
  assert.equal(targetExitCount(stepGoal("Enter the door.","exit",next),mouths,split),1);
  assert.equal(count({...risk,exit_contacts:[[1280,320]]}),0); // Equidistant doors.
  assert.equal(count({...risk,exit_contacts:[[1296,320]]}),0);
  assert.equal(count({...risk,exit_contacts:[]}),0);
});

test("opening the named brick advances its goal and rebuilds the target from the surviving bricks", () => {
  const ram = Buffer.alloc(2048), cart = Buffer.alloc(8192);
  ram[0x3ef]=1;
  const packet = () => ({ram:ram.toString("base64"),cart:cart.toString("base64")});
  const graph = {cols:16,tiles:[0,3,3]};
  const edge = {barriers:[1,2],shell:true};
  assert.equal(brickGoal(edge,graph,false),null);
  const goal = brickGoal(edge,graph,true);
  assert.deepEqual([goal.target.x,goal.target.y],[24,8]);
  cart[1]=cart[2]=0x67;
  const start=packet(), from={x:8,feet:8}, candidate={end:{x:16,feet:8}};
  cart[2]=0x80;
  assert.equal(progressRating(goal,from,candidate,{},null,packet(),start),"8px closer");
  cart[1]=0x80;
  assert.equal(progressRating(goal,from,candidate,{},null,packet(),start),"opens target brick");
  graph.tiles[1]=0;
  assert.equal(brickGoal(edge,graph,true).target.x,40);
  assert.equal(progressRating(goal,from,candidate,{},null),"unknown");
  assert.equal(progressRating(goal,from,candidate,{},{survived:0}),"fatal");
});

test("the overlay follows the selected visible shell, preserves its last sighting and hides on room change", () => {
  const ram=Buffer.alloc(2048), cart=Buffer.alloc(8192);
  ram[0x661]=2; ram[0x671]=0x6c; ram[0x659]=7; ram[0x91]=30; ram[0xa3]=60;
  const packet=()=>({ram:ram.toString("base64"),cart:cart.toString("base64")});
  const goal=stepGoal("Get a shell.","shell",{x:38,feet:76,slot:0,id:0x6c,spawn:7},"Koopa");
  const key=roomKey(packet());
  ram[0x91]=50;
  const visible=goalFrame(packet(),key,goal.target);
  assert.deepEqual([visible.marker.x,visible.marker.y,visible.marker.remembered],[58,68,false]);
  ram[0x659]=8; ram[0x91]=80;
  const lost=goalFrame(packet(),key,goal.target,visible.marker);
  assert.deepEqual([lost.marker.x,lost.marker.y,lost.marker.remembered],[58,68,true]);
  assert.equal(goalFrame(packet(),"other",goal.target).marker,undefined);
});

test("the pyramid run at decision 63 crossed the waypoint before ending farther away", () => {
  const goal=stepGoal("Follow the slope.","platform",{x:1752,y:272});
  const from={x:1756,feet:253};
  const candidate={end:{x:1819,feet:272},path:[[1756,253],[1754,261],[1752,269],[1750,272],[1819,272]]};
  assert.equal(progressRating(goal,from,candidate,{},null),"passes waypoint");
  assert.match(progressRating(goal,from,{...candidate,path:[[1756,253],[1819,272]]},{},null),/farther/);
});

test("the arrow points to world coordinates and to the screen edge when they scroll out of view", () => {
  const source=readFileSync(new URL("../web/course-goal-arrow.js",import.meta.url),"utf8");
  const svg={children:[],get firstElementChild(){return this.children[0];},
    replaceChildren(){this.children=[];},append(node){this.children.push(node);}};
  const draw=runInNewContext(source+"\ndrawCourseGoalArrow",{document:{createElementNS(){
    return {attrs:{},setAttribute(key,value){this.attrs[key]=value;}};
  }}});
  const marker={label:"brick",x:600,y:316};
  draw(svg,{camX:500,camY:200,marker});
  assert.match(svg.children[0].attrs.d,/ L 100 116 /);
  draw(svg,{camX:0,camY:196,marker});
  assert.match(svg.children[0].attrs.d,/ L 252 120 /);
  assert.match(svg.children[2].textContent,/brick · offscreen/);
  draw(svg,null);
  assert.equal(svg.children.length,0);
});
