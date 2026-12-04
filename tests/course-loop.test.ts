import assert from "node:assert/strict";
import test from "node:test";
import { presentMenu } from "../lib/course/decision-menu.ts";
import { approachState, untriedEntrance } from "../lib/planner/course-loop.ts";
import { position, roomKey } from "../lib/planner/course-motor.ts";

function packet() {
  const ram = Buffer.alloc(2048);
  ram[0x70a] = 1;
  ram[0x90] = 80;
  ram[0xa2] = 80;
  return {ram: ram.toString("base64"), cart: Buffer.alloc(8192).toString("base64")};
}
const p = packet(), origin = position(p), room = roomKey(p);
function row(turn, overrides = {}, details = {}) {
  return {turn, attempt: 1, room, from: origin, to: origin, ...overrides,
    approach: {state: approachState(p), endRoom: room, died: false, progress: false,
      name: "jump right", objective: "door", ...details}};
}
function menu(history, attempt = 1, state = p, objective = "door", extra = {}) {
  const moves = [
    ["old", "jump", [131], 0], ["long", "jump", [131], 100],
    ["twin", "jump", [131], 108], ["back", "run", [66], -80], ["pit", "run", [130], 150],
  ] as const;
  const view = {attempt, screenGoal: "Reach the next screen", courseContext: "The explorer recommends old.",
    aim: "Reach the exit", fixedRoute: {target: objective}, recommended: "old",
    orders: Object.fromEntries(moves.map(([id,kind]) => [id,kind])),
    byId: new Map(moves.map(([id,kind,masks]) => [id,{kind,masks}])),
    considered: Object.fromEntries(moves.map(([id,kind,,dx]) => [id,
      {kind, category: id === "pit" ? "danger" : "safe", end: {x: origin.x + dx, feet: origin.feet}}])),
    risks: Object.fromEntries(moves.map(([id]) => [id, {samples: 1, survived: Number(id !== "pit"), damaged: 0}])), ...extra};
  return presentMenu(view,state,[],true,"unfamiliar-course",history);
}

test("a stalled landing yields one hint and distinct feasible choices, even on an unknown course", () => {
  const v = menu([row(1),row(2),row(3)]);
  assert.deepEqual(v.loopGuidance.turns, [1,2,3]);
  assert.deepEqual(v.ranked, ["long","back","old"]);
  assert.match(v.shortContext, /last three moves/);
  assert.ok(v.courseContext.includes(v.loopGuidance.hint));
  assert.equal(v.ranked[0], v.recommended);
  assert.deepEqual([...v.byId.keys()], Object.keys(v.orders));
});

test("repeat deaths carry across lives while equipment, terrain, new objectives and progress distinguish situations", () => {
  const deaths = [row(4, {}, {died:true}), row(18, {attempt:2}, {died:true})];
  assert.equal(menu(deaths,3).loopGuidance.reason, "lost lives");
  for (const [property, index, value] of [["ram",0x661,4],["ram",0xed,3],["cart",92,7]] as const) {
    const bytes = Buffer.from(p[property],"base64");
    bytes[index] = value;
    assert.equal(menu(deaths,3,{...p,[property]:bytes.toString("base64")}).loopGuidance, undefined);
  }
  assert.equal(menu(deaths,3,p,"collect reward").loopGuidance, undefined);
  assert.equal(menu([...deaths,row(20,{attempt:2},{progress:true})],3).loopGuidance, undefined);
});

test("a moving carrier keeps its gate and platform identity until the route changes", () => {
  const objectiveKey = "room:42/23/30/31";
  const history = [1,2,3].map(turn => row(turn,{fixedRoute:{
    target:`Beetle at (${500-turn}, 256)`,objectiveKey}},{objective:objectiveKey}));
  const fixedRoute = {target:"Beetle at (492, 256)",objectiveKey};
  assert.equal(menu(history,1,p,"",{fixedRoute}).loopGuidance.reason,"same landing");
  assert.equal(menu(history,1,p,"",{fixedRoute:{...fixedRoute,objectiveKey:"room:42/22/28/29"}}).loopGuidance,undefined);
});

test("a passage loop requires returning twice through the same route with no intervening progress", () => {
  const visit = n => [row(n,{}, {endRoom:"other room",name:"enter"}),
    row(n + 1,{room:"other room"}, {endRoom:room})];
  assert.equal(menu(visit(1)).loopGuidance, undefined);
  const history = [...visit(1),...visit(3)];
  assert.equal(menu(history).loopGuidance.reason, "repeat passage");
  const portals = [40, 184, 340].map(x => ({name:"door",x,y:112}));
  const alternative = untriedEntrance({key:room,portals}, origin, {visits:(_, portal)=>Number(portal.x===40)});
  assert.equal(alternative.x,184);
  assert.match(menu(history,1,p,"door",{untriedEntrance:alternative}).loopGuidance.hint, /door at \(184, 112\) is untried/);
  assert.equal(menu([...visit(1),row(3,{}, {progress:true}),...visit(4)]).loopGuidance, undefined);
  const differentReturn = [row(3,{}, {endRoom:"other room",name:"enter"}),
    row(4,{room:"other room"},{endRoom:"new room"}),row(5,{room:"new room"},{endRoom:room})];
  assert.equal(menu([...visit(1),...differentReturn]).loopGuidance, undefined);
  const moving = [1,2,3].map(i=>row(i,{from:{...origin,x:origin.x-100*i}}));
  assert.equal(menu(moving).loopGuidance, undefined);
  const walking = [3,2,1].map((n,i)=>row(i+1,{from:{...origin,x:origin.x-10*n},
    to:{...origin,x:origin.x-10*(n-1)}}));
  assert.equal(menu(walking).loopGuidance, undefined);
});

test("stationary cursor games do not generate platform hints", () => {
  const bytes = Buffer.from(p.ram,"base64");
  bytes[0x70a] = 17;
  const cardGame = {...p,ram:bytes.toString("base64")};
  const history = [1,2,3].map(i=>row(i,{room:roomKey(cardGame)},{
    endRoom:roomKey(cardGame),state:approachState(cardGame)}));
  assert.equal(menu(history,1,cardGame).loopGuidance,undefined);
});

test("a prior-life stall is recalled when the same approach fails again", () => {
  const previous = row(4);
  assert.equal(menu([previous],2).loopGuidance, undefined);
  const retry = menu([previous,row(20,{attempt:2})],2);
  assert.equal(retry.loopGuidance.reason,"repeated across lives");
});
