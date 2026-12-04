import assert from "node:assert/strict";
import test from "node:test";
import { CourseAtlas, position, usedSuspendedDoor, verticalStageRoom } from "../lib/planner/course-motor.ts";
import { screenGoal } from "../lib/planner/search-stage.ts";
import { stageCombat } from "../lib/planner/stage-combat.ts";
import { EntranceMemory, hasDoorFooting, lowerPassage, stageDistances, stageTile, unexploredLedges } from "../lib/planner/stage-routes.ts";

function memory() {
  const r = Buffer.alloc(2048), c = Buffer.alloc(8192);
  c.fill(128, 0x1e94, 0x1e9c);
  c[0x1b41] = 255;
  return { r, c, packet: () => ({ ram: r.toString("base64"), cart: c.toString("base64") }) };
}

test("a vertical screen goal describes the next visible landing before an offscreen pickup", () => {
  const {r,packet} = memory();
  r[0x3ef]=1; r[0x542]=2; r[0x543]=24;
  const top = position(packet()).cameraY;
  assert.equal(top,536);
  const first = {name:"jump", x:40,feet:664,end:{x:48,feet:600},hash:"",masks:[1],pickup:false,held:false};
  const next = {...first,x:48,feet:600,pickup:true,end:{x:44,feet:520}};
  assert.equal(screenGoal([first,next],{name:"pipe",x:44,y:240},top,true),"Move toward (48, 600).");
});

test("boss goals follow the native actor and reward, and identify deferred fights", () => {
  const {r,c,packet} = memory();
  r[0x70a] = 10; r[0x661] = 2; r[0x671] = 14;
  for (const [world,name] of ["Larry","Morton","Wendy","Iggy","Roy","Lemmy","Ludwig"].entries()) {
    r[0x727] = world;
    assert.equal(stageCombat(packet())?.objective, "Stomp "+name);
  }
  c[0x1fc6] = 16;
  assert.equal(stageCombat(packet())?.objective, "Collect the royal wand");
  r[0x70a] = 2; r[0x671] = 0x4c;
  assert.equal(stageCombat(packet())?.objective, "Stomp Boom Boom");
  r[0x671] = 0x4a;
  assert.equal(stageCombat(packet())?.objective, "Collect the fortress orb");
  r[0x70a] = 9;
  assert.equal(stageCombat(packet())?.objective, "Collect the fortress orb");
  r[0x70a] = 2;
  r[0x671] = 0x18; r[0x727] = 7; r[0x9a] = 1;
  assert.equal(stageCombat(packet())?.objective, "Defeat Bowser");
  assert.equal(stageCombat(packet())?.supported, false);
  r[0x661] = 0;
  assert.equal(stageCombat(packet()),null);
});

test("a learned return edge can lead to an unexplored door, and a closed cycle has no frontier", () => {
  const {c} = memory();
  const a = {name:"door",x:40,y:96}, b = {name:"door",x:104,y:96};
  const m = new EntranceMemory();
  m.rememberRoom({key:"A",width:256,portals:[a]},c);
  m.rememberRoom({key:"B",width:256,portals:[a,b]},c);
  m.record("A",a,{room:"B",x:48,feet:96});
  m.record("B",a,{room:"A",x:48,feet:96});
  assert.equal(m.frontierDistance("A",a),1);
  m.record("B",b,{room:"A",x:48,feet:96});
  assert.equal(m.frontierDistance("A",a),Infinity);
  m.markLanding("B",48,96);
  assert.equal(m.visitedLanding("B",48,224),false);
});

test("a roaming encounter follows the remaining opponents, chest and item animation", () => {
  const {r,c,packet} = memory();
  r[0x70a]=3; r[0x671]=0x81; r[0x661]=2;
  assert.equal(stageCombat(packet()),null);
  c.set([0x81,6,12,0xba,12,12,255],0x1b41);
  assert.equal(stageCombat(packet())?.objective,"Defeat the Hammer Bro");
  r[0x661]=6;
  assert.equal(stageCombat(packet())?.objective,"Wait for the treasure chest");
  r[0x671]=0x52; r[0x661]=2;
  assert.equal(stageCombat(packet())?.objective,"Collect the treasure chest");
  r[0x7f]=1;
  assert.equal(stageCombat(packet())?.objective,"Wait for the treasure item");
});

test("horizontal course rooms expose side entrances and paired transit mouths", () => {
  const {r,c,packet} = memory();
  r[0x70a]=3; c[20*16+9]=0xb5; c.set([0xb3,0xb4],18*16+3);
  const p=packet(), room=new CourseAtlas([p]).room(p);
  assert.ok(room.portals.some(t=>t.name==="side pipe" && t.x===152 && t.y===336));
  assert.ok(room.portals.some(t=>t.name==="transit pipe" && t.x===64 && t.y===288));
});

test("a door suspended over water stays distinguishable from a floor-level exit", () => {
  const {c}=memory();
  const door={name:"door",x:88,y:256};
  c[20*16+5]=0xee;
  assert.equal(hasDoorFooting(door,c,false),false);
  c[17*16+5]=0xee;
  assert.equal(hasDoorFooting(door,c,false),true);
});

test("Mario beneath a solid shelf can backtrack to the nearest lip", () => {
  const shelf = { kind: "#", left: 912, right: 1152, top: 112 };
  const room = { key: "shelf", graph: { surfaces: () => [shelf] } };
  const pose = { x: 1004, feet: 176, camera: 868 };
  const memory = new EntranceMemory();
  assert.deepEqual(unexploredLedges(room, pose, memory).map(t => t.x), [920, 1144]);
  memory.markLanding(room.key, 920, shelf.top);
  assert.deepEqual(unexploredLedges(room, pose, memory).map(t => t.x), [1144]);
});

test("a pipe behind grab blocks is reachable to Small Mario without a shell", () => {
  const {c} = memory();
  c[0x1e94] = 0x32;
  c[0x1e98] = 0x32;
  const target = {name:"transit pipe", x:176, y:144};
  for (let row=0; row<27; row++) c[row*16+6]=0xf0;
  assert.equal(stageDistances(c,16,target)(40,144,false),Infinity);
  c[8*16+6]=0x32;
  const cost=stageDistances(c,16,target);
  assert.ok(Number.isFinite(cost(40,144,false)));
  assert.equal(cost(40,144,false),cost(40,144,true));
});

test("a tall mast can be passed by dropping beside its deck before the camera overtakes it", () => {
  const {c}=memory();
  for (let row=3; row<=14; row++) c[row*16+8]=0xf0;
  for (let col=6; col<13; col++) c[15*16+col]=0xf0;
  for (let col=1; col<16; col++) c[20*16+col]=0xf0;
  const pose={x:124,feet:240,camera:0};
  assert.deepEqual(lowerPassage(c,pose),{name:"Descend to the lower passage",kind:"ledge",x:88,y:320});
  assert.equal(lowerPassage(c,{...pose,camera:100}),null);
});

test("a fresh Up press cannot use a hanging doorway before the first fall frame", () => {
  const {r,c,packet}=memory();
  r[0x70a]=2; r[0x90]=80; r[0xa2]=240; r[0xd8]=0;
  c[15*16+5]=0x43; c[16*16+5]=0x43;
  const before=packet();
  r[0x3de]=3;
  assert.equal(usedSuspendedDoor(before,packet(),16),true);
  assert.equal(usedSuspendedDoor(before,packet(),0),false);
  r[0x3de]=0; c[17*16+5]=0xee;
  const standing=packet();
  r[0x3de]=3;
  assert.equal(usedSuspendedDoor(standing,packet(),16),false);
});

test("vertical tile memory, object coordinates and routing agree across the 240-pixel seam", () => {
  const {r,c,packet} = memory();
  r[0x22]=1; r[0x3ef]=1;
  c[240+3]=0x91; c[240+4]=0x92;
  c.set([65,3,0x12,255],0x1b41);
  const room=verticalStageRoom(packet());
  assert.equal(stageTile(c,3,15,true),0x91);
  assert.equal(stageTile(c,16,14,true),undefined);
  assert.equal(room.goal.y,280);
  assert.deepEqual(room.portals[0],{name:"transit pipe",x:64,y:240});
  const field=stageDistances(c,16,room.goal,room.verticalRows);
  assert.ok(Number.isFinite(field(40,232,false)));
  assert.ok(Number.isFinite(field(40,264,false)));
});

test("a pipe into a boss room stays a route after a life is lost to the boss", () => {
  const {c} = memory();
  const pipe = {name:"pipe",x:2896,y:288}, boss = {name:"Boom Boom",x:200,y:-40};
  const m = new EntranceMemory();
  m.rememberRoom({key:"ship",width:3072,portals:[pipe]},c);
  m.rememberRoom({key:"arena",width:256,portals:[],landmarks:[boss]},c);
  m.record("ship",pipe,{room:"arena",x:32,feet:300});
  assert.equal(stageDistances(c,16,boss)(32,300,false),Infinity);
  assert.equal(m.frontierDistance("ship",pipe),1);
});
