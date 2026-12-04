import assert from "node:assert/strict";
import { copyFileSync, mkdirSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { openEncounterHost } from "../emulator/host.ts";
import { bossObjective, CourseAtlas, inCourseAnimation, position, roomKey, SeenMemory, usedSuspendedDoor, verticalStageRoom } from "../planner/course-motor.ts";
import { StageRouteAdvisor } from "../planner/search-stage.ts";
import { stateDigest as digest } from "../shared/hash.ts";
import { evidence } from "../smb3/state.ts";
import { step } from "./entrances.ts";
import { type Stage, stages, transitPairs } from "./stages.ts";

const ready = raw => !raw.tileset && raw.renderer === 0xc0 && raw.mapOperation === 13 && !raw.mapTravel;
export class CampaignWitness {
  stage: Stage;
  initial;
  bit: number;
  virgin: boolean;
  cardSlot: number;
  card = 0;
  orb = false;
  wand = false;
  encounterPrize = false;
  dead = false;
  constructor(stage: Stage, p) {
    this.stage = stage;
    this.initial = evidence(p);
    this.cardSlot = Buffer.from(p.cart, "base64").subarray(0x1d9c, 0x1d9f).indexOf(0);
    this.bit = 128 >> Math.min(7, (stage.y >> 4) - 2);
    this.virgin = !(Buffer.from(p.cart, "base64")[0x1d00 + stage.col] & this.bit);
  }
  observe(p) {
    const raw = evidence(p), s = this.stage;
    const r = Buffer.from(p.ram, "base64");
    this.dead ||= Boolean(raw.dying || raw.lives < this.initial.lives);
    // A full inventory (28 items) cannot grow: the game throws the prize away, and the stage is cleared all the same.
    const prize = raw.inventoryCount > this.initial.inventoryCount || this.initial.inventoryCount >= 28;
    if (s.object && raw.inventoryCount > this.initial.inventoryCount) this.encounterPrize = true;
    const card = this.cardSlot < 0 ? 0 : Buffer.from(p.cart, "base64")[0x1d9c + this.cardSlot];
    if (raw.tileset && (raw.endCardFlag & 128) && [1,2,3].includes(card))
      this.card = card;
    if (raw.tileset && !this.orb && (s.id.includes("-fort-") || (s.world === 8 && s.object)))
      this.orb = Boolean(bossObjective(p)?.orbCollected);
    if (s.tile === 0xc9 && raw.koopalingActive && raw.wandState >= 3 && raw.wandState <= 7) this.wand = true;
    if (this.dead) return "";
    // PRG030 dispatches the rescue only after a successful castle exit.
    // PRG024 then selects the two princess graphics banks.
    if (s.id === "8-bowser" && raw.world === 8 && r[0x78d] && !r[0x713] &&
        raw.renderer === 0x20 && r[0x719] === 0x5c && r[0x71a] === 0x5e) return "princess rescue";
    if (!ready(raw)) return "";
    if (s.tile === 0xc9 && this.wand && raw.world === s.world + 1) return "wand and next world";
    if (raw.world !== s.world) return "";
    const c = Buffer.from(p.cart, "base64");
    const col = r[0x77] * 16 + (raw.mapX >> 4);
    if (s.category === "transit" || s.id.includes("tower-")) {
      const pair = transitPairs.find(pair => pair.includes(s.id));
      const dest = stages.find(v => v.id === pair?.find(id => id !== s.id));
      return dest && col === dest.col && raw.mapY === dest.y ? "paired map exit" : "";
    }
    if (process.env.COURSE_DEBUG) console.error("WITNESS", s.id, {col, mapY: raw.mapY, wantCol: s.col, wantY: s.y, orb: this.orb,
      slotObject: s.slot !== undefined ? c[0x1f15+s.slot] : null, inventory: [raw.inventoryCount, this.initial.inventoryCount],
      flipped: this.virgin && Boolean(c[0x1d00 + s.col] & this.bit), card: this.card, prize: this.encounterPrize});
    if (col !== s.col || raw.mapY !== s.y) return "";
    const flipped = this.virgin && Boolean(c[0x1d00 + s.col] & this.bit);
    if (s.object && c[0x1f15+s.slot!] === 0 && prize)
      return "encounter removed and prize retained";
    if (this.orb && s.world === 8 && s.object && c[0x1f15+s.slot!] === 0) return "orb and encounter removed";
    const cell = c[(col >> 4) * 432 + 0x100 + raw.mapY - 16 + (col & 15)];
    if (this.orb && flipped && s.id.includes("-fort-") && cell === 0x60) return "orb and cleared fortress";
    if (this.card && (this.card === card || (this.cardSlot === 2 && card === 0)) && flipped && [0, 0x40, 0x80].includes(cell))
      return "card and cleared panel";
    if (s.id.includes("house") && flipped && prize) return "house prize";
    if (s.id.includes("spade") && flipped && raw.lives > this.initial.lives) return "spade prize";
    if (s.id.includes("-hand-") && flipped && prize) return "hand trap prize";
    return "";
  }
}

export async function replayStage(host, stage: Stage, entrance: string, result) {
  mkdirSync(join(host.dir, "run"), { recursive: true });
  copyFileSync(entrance, join(host.dir, "run/practice.state"));
  let q = await host.next({ op: "load", slot: "practice" });
  assert.equal(digest(q), result.startHash);
  const replay = new CampaignWitness(stage, q);
  let observed = "", frames = 0;
  for (const [mask, count] of result.inputs) {
    assert.ok(Number.isInteger(mask) && mask >= 0 && mask <= 255 && Number.isSafeInteger(count) && count > 0);
    for (let n = 0; n < count; n++) {
      const before = q;
      q = await step(host, mask, 1);
      assert.ok(!usedSuspendedDoor(before,q,mask), "Replay re-entered a suspended door without footing");
      observed = replay.observe(q);
      frames++;
    }
  }
  assert.ok(observed, "Missing stage completion");
  assert.equal(observed, result.reason);
  assert.equal(frames, result.frames);
  assert.equal(digest(q), result.endHash);
}

export async function runTrial(stage: Stage, entrance: string, budget: number, totalBudget: number,
    pairedExits = true, enhanced = pairedExits) {
  const dir = mkdtempSync(join(tmpdir(), "campaign-trial-"));
  const probeDir = join(dir, "probe");
  mkdirSync(join(dir, "run")); mkdirSync(probeDir);
  const live = await openEncounterHost(dir), probe = await openEncounterHost(probeDir);
  const advisor = new StageRouteAdvisor(enhanced), memory = new SeenMemory(), decisions = [], inputs: number[][] = [];
  const result = { id: stage.id, status: "", reason: "", budget, totalBudget, pairedExits, enhanced, frames: 0, turns: 0,
    startHash: "", endHash: "", lastRoom: "", pose: null, targets: [], searches: advisor.searches, decisions, inputs };
  try {
    copyFileSync(entrance, join(dir, "run/world1.state"));
    let p = await live.next({ op: "load", slot: "world1" });
    result.startHash = digest(p);
    const witness = new CampaignWitness(stage, p);
    // Rehearsal only asks whether this pipe leads somewhere new. The
    // independent map witness checks the exact retail pair after execution.
    const mapExit = pairedExits && stage.category === "transit" ? {
      ready: q => ready(evidence(q)),
      matches: q => {
        const r = Buffer.from(q.ram, "base64");
        return !r[0xf1] && r[0x736] >= witness.initial.lives && r[0x727] + 1 === stage.world &&
          (r[0x77] * 16 + (r[0x79] >> 4) !== stage.col || r[0x75] !== stage.y);
      },
    } : undefined;
    let award = "",
      atlas: any;
    const advance = async (mask: number) => {
      const before = p;
      p = await step(live, mask, 1);
      assert.ok(!usedSuspendedDoor(before,p,mask), "Re-entered a suspended door without footing");
      award = witness.observe(p);
      memory.observe(p);
      const last = inputs.at(-1);
      if (last?.[0] === mask) last[1]++;
      else inputs.push([mask, 1]);
      result.frames++;
    };
    // Some transit entrances are saved while Mario is still emerging
    // inside the source pipe. Only ask for a route once he has control.
    if (mapExit) {
      for (let n = 0; n < 120 && Buffer.from(p.ram, "base64")[0x571]; n++) await advance(0);
    }
    for (; decisions.length < 250 && result.frames < 24000;) {
      result.lastRoom = roomKey(p); result.pose = position(p);
      const vertical = Boolean(Buffer.from(p.ram, "base64")[0x3ef]);
      if (vertical && !enhanced) { result.status = "vertical-room"; break; }
      let courseAtlas = atlas;
      if (!vertical && !courseAtlas) {
        courseAtlas = new CourseAtlas([p]);
        atlas = courseAtlas;
      }
      const room = vertical ? verticalStageRoom(p) : courseAtlas.room(p);
      const used = advisor.searches.reduce((n, s) => n + s.expanded, 0);
      const lastQuery = advisor.searches.length;
      const suggestion = await advisor.suggest(live, probe, p, room, memory.entrances, budget, totalBudget - used, mapExit);
      const targets = advisor.targets;
      result.targets = targets.map(t => [t.name, t.x, t.y]);
      if (!suggestion) {
        const spent = advisor.searches.reduce((n, s) => n + s.expanded, 0);
        result.status = targets[0]?.name === "Defeat Bowser" ? "deferred-objective" :
          !targets.length ? "no-target" : spent >= totalBudget ? "stage-search-budget" : "route-not-found";
        result.reason = targets[0]?.name ?? room.goal?.name ?? "no recognized landmark";
        if (advisor.searches.length > lastQuery) result.reason += "; last search " + advisor.searches.at(-1).bestPose;
        break;
      }
      advisor.selected(true);
      const { move, target, screenGoal } = suggestion;
      decisions.push({ room: room.key, target, screenGoal, maneuver: move.name, frame: result.frames, from: position(p) });
      for (const mask of move.masks) {
        await advance(mask);
        if (award || witness.dead) break;
      }
      if (!award && !witness.dead)
        assert.deepEqual([position(p).x, position(p).feet], [move.end.x, move.end.feet], "Live forecast divergence");
      for (let n = 0; n < 6000 && !award && !witness.dead; n++) {
        const raw = evidence(p);
        if (ready(raw) && !witness.wand) break;
        if (!witness.wand && !witness.orb && !witness.encounterPrize && !inCourseAnimation(p)) break;
        await advance(witness.wand && raw.tileset !== 10 && n % 36 === 0 ? 1 : 0);
      }
      if (award) { result.status = "verified"; result.reason = award; break; }
      if (witness.dead) { result.status = "death"; break; }
      if (ready(evidence(p))) { result.status = "unverified-return"; break; }
      if (inCourseAnimation(p)) { result.status = "transition-timeout"; break; }
    }
    result.status ||= "live-budget";
    result.endHash = digest(p);
    if (result.status === "verified") {
      // Replay from the untouched entrance in the private host. No search,
      // restores mid-course, map positioning or controller substitution.
      await replayStage(probe, stage, entrance, result);
    }
  } catch (err) {
    result.status = "harness-error"; result.reason = err.message;
  } finally {
    result.turns = decisions.length;
    live.close(); probe.close(); rmSync(dir, { recursive: true, force: true });
  }
  return result;
}
