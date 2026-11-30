import assert from "node:assert/strict";
import test from "node:test";
import {openScriptSession} from "../scripts/script-session.ts";
import {studyPacket} from "../service/autoscroll-study.ts";

test("GLM's first visible moving wooden platform has its full deck on the map", async () => {
  const game = await openScriptSession({encounter:"course-1-4", sceneFeatures:["map","decks"], deferReplay:true});
  try {
    let state = game.view();
    for (const source of ['hold("B+RIGHT", 60)', 'hold("A+B+RIGHT", 45)',
      'hold("RIGHT", 16)\nhold("LEFT", 12)\nwait(20)', 'wait(30)', 'wait(120)']) {
      state = await game.submit(state.turn, source);
      assert.ok(state.ok && !state.terminal);
    }
    assert.match(state.scene, /Moving wooden platform 5: visible deck x=\[318,366\), top y=319/);
    assert.match(state.scene, /304\|[^\n]*p[^\n]*p/);
  } finally { game.close(); }
});

test("a failed run reports the last real footing after rewind, in both observation formats", async () => {
  const game = await openScriptSession({encounter:"course-1-4", sceneFeatures:["footing"], deferReplay:true});
  try {
    const source = 'hold("B+RIGHT", 300)';
    const death = await game.submit(game.view().turn, source);
    assert.match(death.previous, /\+69f Mario became airborne/);
    assert.equal(death.lastFooting.frame, 68);
    assert.equal(death.lastFooting.y, 352);
    assert.ok(death.executed > death.lastFooting.frame);
    const entry = {kind:"script", origin:0, source, lastFooting:death.lastFooting, result:death.previous};
    const state = await game.rewind(0);
    assert.equal(state.pose, "grounded, feet (32,352)");
    const context = {state, recent:[], checkpoints:"0@0", language:"test", remaining:{}, history:[entry,{kind:"rewind",checkpoint:0}]};
    assert.match(studyPacket(["footing"], "", context), /From 0, .*\+68 frames from script start/);
    assert.match(JSON.parse(studyPacket(["json","footing"], "", context)).observedFooting[0].lastGroundContact, /\+68 frames/);
  } finally { game.close(); }
});

test("GLM's 1-4 turn 15 reports approaching and reaching the native right screen limit", async () => {
  const game = await openScriptSession({encounter:"course-1-4", format:"numeric", deferReplay:true});
  try {
    const start = game.view();
    const approach = await game.submit(start.turn, 'hold("B+RIGHT", 30)\nhold("A+B+RIGHT", 25)\nhold("B+RIGHT", 30)\nhold("A+B+RIGHT", 20)\nhold("B+RIGHT", 2)');
    assert.match(approach.scene, /2 px before the right screen limit/);
    assert.doesNotMatch(approach.previous, /reached the right screen limit/);
    const hit = await game.submit(approach.turn, 'hold("B+RIGHT", 5)');
    assert.match(hit.previous, /\+1f Mario reached the right screen limit/);
    assert.match(hit.previous, /RIGHT held at the right screen limit for 5 of 5 frames/);
    assert.match(hit.scene, /Mario is at the right screen limit/);
    assert.match(hit.scene, /vx=0\.5 px\/frame/);
    const stay = await game.submit(hit.turn, 'hold("B+RIGHT", 3)');
    assert.doesNotMatch(stay.previous, /reached the right screen limit/);
    assert.match(stay.previous, /for 3 of 3 frames/);
    await game.rewind(0);
    const full = await game.submit(game.view().turn, 'hold("B+RIGHT", 30)\nhold("A+B+RIGHT", 25)\nhold("B+RIGHT", 30)\nhold("A+B+RIGHT", 20)\nhold("B+RIGHT", 195)');
    assert.match(full.previous, /\+108f Mario reached the right screen limit/);
    assert.match(full.previous, /for 57 of 165 frames/);
    assert.match(full.previous, /Mario died/);
  } finally { game.close(); }
});
