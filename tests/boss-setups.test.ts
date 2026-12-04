import assert from "node:assert/strict";
import test from "node:test";
import { chooseStomp } from "../lib/planner/boss-setups.ts";

const boss = {x:160};
const unavailable = {next:() => assert.fail("unexpected emulator probe")};
const result = (survived, hits, damaged=0) => ({samples:8, survived, grounded:survived, boss_hits:hits, damaged, objectives:0});
function menu(): Record<string, any> {
  return {
    byId:new Map([
      ["jump",{masks:[1]}], ["wait",{masks:[0,0]}], ["tap",{masks:[64,64], follow:{masks:[3,2]}}],
    ]),
    risks:{jump:result(5,5), wait:result(8,0), tap:result(8,0)},
    considered:Object.fromEntries(["jump","wait","tap"].map(id=>[id,{end:{x:200,feet:128}}])),
  };
}

test("a boss setup must survive and score a hit across the combined controller sequence", async () => {
  const v = menu();
  const host = {async next({moves}) {
    return {forecasts:moves.map(({masks,rng_samples}) => {
      assert.equal(rng_samples,8);
      const witnessed = masks.join(",") === "64,64,3,2";
      return {frames:masks.length,rng:witnessed ? result(8,5) :
        masks[0] === 0 ? result(8,2) : result(7,7)};
    })};
  }};
  assert.equal(await chooseStomp(host,v,boss,8,"jump",false),"tap");
  assert.deepEqual(v.byId.get("tap").stompFollow.masks,[3,2]);
  assert.deepEqual(v.considered.tap.stompSetup,{hits:5,samples:8});
  assert.equal(v.risks.tap.boss_hits,0);
  assert.deepEqual(v.considered.wait.stompSetup,{hits:2,samples:8});
  assert.ok(v.byId.get("wait").stompFollow.masks.length);
});

test("an available clean hit takes precedence over another wait or a higher-risk attack", async () => {
  const v = menu();
  v.risks.tap = result(8,4);
  for (const proposed of ["wait","jump"])
    assert.equal(await chooseStomp(unavailable,v,boss,8,proposed,true),"tap");
});

test("repeated waits open the setup search, and unproductive or harmful jumps receive no credit", async () => {
  const v = menu();
  let calls = 0;
  const host = {async next({moves}) {
    calls++;
    return {forecasts:moves.map(({masks}) => ({frames:masks.length,
      rng:masks[0]===0 ? result(8,0) : result(8,5,1)}))};
  }};
  assert.equal(await chooseStomp(host,v,boss,8,"wait",false),undefined);
  assert.equal(calls,0);
  assert.equal(await chooseStomp(host,v,boss,8,"wait",true),undefined);
  assert.equal(calls,1);
  assert.equal(v.considered.wait.stompSetup,undefined);
});
