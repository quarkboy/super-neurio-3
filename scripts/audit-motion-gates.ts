import assert from "node:assert/strict";
import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { gunzipSync } from "node:zlib";
import {
  motionPolicies,
  motionPredictor,
} from "../service/motion-prediction.ts";
import { terrainCell } from "../service/smb3.ts";
import { courseRngSamples } from "../service/course-motor.ts";

const [dir, output = "audit.json"] = process.argv.slice(2);
if (!dir)
  throw Error("Usage: node scripts/audit-motion-gates.ts <capture directory>");
const { archive, samples } = JSON.parse(
  gunzipSync(readFileSync(join(dir, "samples.json.gz"))).toString(),
);
const distinct = [...new Set(samples.map((s) => s.hash))];
const holdout = new Set(distinct.slice(Math.floor((distinct.length * 2) / 3)));
const ordinary = new Set(["wait", "run", "tap left", "tap right", "jump"]);
const count = (table, key) => (table[key] = (table[key] ?? 0) + 1);
const counts = () => ({
  accepted: 0,
  exactError: 0,
  motionError: 0,
  damagedDuringMove: 0,
  neutralFailed: 0,
  unsafe: 0,
  interaction: 0,
  anyError: 0,
});
const stats = motionPolicies.map((policy) => ({
  policy,
  all: counts(),
  additional: counts(),
  unique: counts(),
  holdout: counts(),
  turns: 0,
  distinctStates: new Set(),
  rejected: {},
  ordinaryRejected: {},
  byKind: {},
}));
const uniqueMoves = new Set(),
  speeds = {},
  bySpeed = {},
  cases = [],
  trials = [];
let total = 0,
  ordinaryCount = 0,
  grounded = 0,
  canonical = 0;
const isCanonical = (v) => [0, 24, 40].includes(Math.abs(v));
for (const s of samples) {
  const r = Buffer.from(s.packet.ram, "base64"),
    cart = Buffer.from(s.packet.cart, "base64");
  const speed = r.readInt8(0xbd),
    onGround = !r[0xd8];
  if (onGround) {
    grounded++;
    count(speeds, speed);
    if (isCanonical(speed)) canonical++;
  }
  if (s.speedTrial) trials.push(s.speedTrial);
  const bucket = onGround
    ? isCanonical(speed)
      ? "canonical"
      : "otherGround"
    : "airborne";
  bySpeed[bucket] ??= {
    moves: 0,
    ...Object.fromEntries(motionPolicies.map((p) => [p, 0])),
  };
  const reasons = motionPolicies.map(() => ""),
    accepted = new Set<number>();
  const models = motionPolicies.map((policy, i) =>
    s.rng === 1
      ? motionPredictor(
          s.packet,
          s.room,
          s.bounds,
          policy,
          (reason) => (reasons[i] = reason),
        )
      : null,
  );
  for (const c of s.candidates) {
    total++;
    bySpeed[bucket].moves++;
    const basic = ordinary.has(c.move.kind) && !c.move.evasive;
    if (basic) ordinaryCount++;
    const identity = JSON.stringify([s.hash, c.move]);
    const fresh = !uniqueMoves.has(identity);
    uniqueMoves.add(identity);
    const flags = [];
    for (const [i, model] of models.entries()) {
      const stat = stats[i],
        e = model?.predict(c.move);
      flags.push(!!e);
      if (!e) {
        const reason = s.rng !== 1 ? "multiSeed" : reasons[i];
        assert.ok(reason, "unattributed rejection");
        count(stat.rejected, reason);
        if (basic) count(stat.ordinaryRejected, reason);
        continue;
      }
      accepted.add(i);
      stat.distinctStates.add(s.hash);
      bySpeed[bucket][stat.policy]++;
      const dx = Math.abs(c.end.x - e.end.x),
        dy = Math.abs(c.end.feet - e.end.feet);
      const dv = Math.abs(c.end.vx - e.end.vx),
        df = Math.abs(c.frames - e.frames);
      let platform = c.grounded && c.end.feet === e.end.feet && !c.roomChanged;
      for (
        let col = Math.min(e.end.x, c.end.x) >> 4;
        platform && col <= Math.max(e.end.x, c.end.x) >> 4;
        col++
      )
        platform = ["#", "="].includes(terrainCell(cart, col, c.end.feet >> 4));
      const motionError = !platform || dx > 4 || dy > 2 || dv > 0.25 || df > 2;
      const unsafe = !!(c.damaged || c.neutralFailed);
      const interaction = !!(
        c.card ||
        c.tileChanged ||
        c.shellChanged ||
        c.roomChanged
      );
      function add(o) {
        o.accepted++;
        if (dx || dy || dv || df || !platform) o.exactError++;
        if (motionError) o.motionError++;
        if (c.damaged) o.damagedDuringMove++;
        if (c.neutralFailed) o.neutralFailed++;
        if (unsafe) o.unsafe++;
        if (interaction) o.interaction++;
        if (motionError || unsafe || interaction) o.anyError++;
      }
      add(stat.all);
      if (!flags.slice(0, i).some(Boolean)) add(stat.additional);
      if (fresh) {
        add(stat.unique);
        if (holdout.has(s.hash)) add(stat.holdout);
      }
      stat.byKind[c.move.kind] ??= counts();
      add(stat.byKind[c.move.kind]);
      if (motionError || unsafe || interaction)
        cases.push({
          policy: stat.policy,
          turn: s.turn,
          candidate: s.candidates.indexOf(c),
          kind: c.move.kind,
          estimated: e.end,
          actual: c.end,
          estimatedFrames: e.frames,
          actualFrames: c.frames,
          dx,
          dy,
          dv,
          df,
          unsafe,
          interaction,
          platform,
        });
    }
  }
  for (const i of accepted) stats[i].turns++;
}
// Keep the next decision's inputs and observed bounds fixed. Only the start
// packet changes. This measures eligibility, not accuracy at the delayed pose.
const pairedSpeed = {
  turns: 0,
  moves: 0,
  before: 0,
  after: 0,
  gained: 0,
  lost: 0,
};
for (let i = 1; i < samples.length; i++) {
  const delayed = samples[i - 1].speedTrial?.delayedPacket;
  if (!delayed) continue;
  const next = samples[i];
  const before =
    next.rng === 1 && motionPredictor(next.packet, next.room, next.bounds);
  const after =
    courseRngSamples(delayed, next.configuredSamples) === 1 &&
    motionPredictor(delayed, next.room, next.bounds);
  pairedSpeed.turns++;
  for (const { move } of next.candidates) {
    const a = !!(before && before.predict(move)),
      b = !!(after && after.predict(move));
    pairedSpeed.moves++;
    if (a) pairedSpeed.before++;
    if (b) pairedSpeed.after++;
    if (b && !a) pairedSpeed.gained++;
    if (a && !b) pairedSpeed.lost++;
  }
}
function velocityTrial(target) {
  const first = trials.map((t) => t.speeds.findIndex(target));
  const delayed = first.filter((n) => n > 0).sort((a, b) => a - b);
  return {
    tested: first.length,
    already: first.filter((n) => n === 0).length,
    reachedIn12: delayed.length,
    medianExtraFrames: delayed.length
      ? delayed[Math.floor(delayed.length / 2)]
      : null,
    meanExtraFrames: delayed.length
      ? delayed.reduce((a, b) => a + b) / delayed.length
      : null,
    noMatch: first.filter((n) => n < 0).length,
    interruptedBeforeMatch: trials.filter(
      (t, i) => t.interrupted && first[i] < 0,
    ).length,
  };
}
const report = {
  archive,
  turns: samples.length,
  distinctStates: distinct.length,
  total,
  ordinaryCount,
  holdoutStates: holdout.size,
  stages: stats.map((s) => ({ ...s, distinctStates: s.distinctStates.size })),
  velocity: {
    grounded,
    canonical,
    speeds,
    bySpeed,
    pairedSpeed,
    trial: velocityTrial(isCanonical),
    restOnly: velocityTrial((v) => v === 0),
    runOnly: velocityTrial((v) => Math.abs(v) === 40),
  },
  cases,
};
writeFileSync(join(dir, output), JSON.stringify(report, null, 2));
console.table(
  report.stages.map((s) => ({
    policy: s.policy,
    ...s.all,
    states: s.distinctStates,
  })),
);
console.log(
  "Original rejections",
  report.stages[0].rejected,
  "velocity",
  report.velocity.trial,
);
