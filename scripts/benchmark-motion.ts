import assert from "node:assert/strict";
import { createHash } from "node:crypto";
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
import {
  CourseAtlas,
  SeenMemory,
  menu,
  position,
  roomKey,
} from "../service/course-motor.ts";
import { motionPredictor } from "../service/motion-prediction.ts";
import { terrainCell } from "../service/smb3.ts";
import { openEncounterHost } from "./encounter-host.ts";
import { applyMasks } from "./search-stage.ts";

// Counterbalanced menu A/B on identical archived decision states. Audit extra
// emulator trials outside the timed region, including estimates lost to grouping.
const [archive, limit] = process.argv.slice(2);
if (!archive)
  throw Error("Usage: node scripts/benchmark-motion.ts <Gary archive> [turns]");
const rows = readFileSync(join(archive, "turns.jsonl"), "utf8")
  .trim()
  .split("\n")
  .map((s) => JSON.parse(s));
const settings = JSON.parse(
  readFileSync(join(archive, "session.json"), "utf8"),
);
const out = mkdtempSync("run/motion-benchmark-"),
  temp = mkdtempSync(join(tmpdir(), "motion-bench-"));
const digest = (p) =>
  createHash("sha256").update(p.ram).update(p.cart).digest("hex");
const records = [],
  comparisons = [];
const hosts = [];
let firstPredictedBatch;
const memories = [new SeenMemory(), new SeenMemory()],
  atlases = [];
try {
  for (let i = 0; i < 2; i++) {
    const dir = join(temp, String(i));
    mkdirSync(join(dir, "run"), { recursive: true });
    copyFileSync(
      join(archive, "entrance.state"),
      join(dir, "run/world1.state"),
    );
    hosts.push(await openEncounterHost(dir));
  }
  let packets = await Promise.all(
    hosts.map((h) => h.next({ op: "load", slot: "world1" })),
  );
  for (const [i, p] of packets.entries())
    atlases.push(new CourseAtlas([p], true));
  for (const row of rows.slice(0, Number(limit ?? rows.length))) {
    const pair = [],
      checks = [],
      rests = [];
    for (const i of row.turn % 2 ? [0, 1] : [1, 0]) {
      const p = packets[i],
        host = hosts[i],
        room = atlases[i].room(p);
      assert.equal(digest(p), row.startHash);
      const known = memories[i].observe(p);
      const predictor =
        settings.samples > 0 ? motionPredictor(p, room, known) : null;
      let candidates = 0,
        continuations = 0;
      const batches = [];
      const instrument = {
        next: async (cmd) => {
          const batch = await host.next(cmd);
          batches.push({ cmd, batch });
          if (cmd.moves[0]?.check_next) continuations += cmd.moves.length;
          else candidates += cmd.moves.length;
          return batch;
        },
      };
      const start = performance.now();
      const result = await menu(
        instrument,
        p,
        room,
        null,
        true,
        memories[i],
        settings.samples,
        false,
        true,
        Boolean(i),
      );
      pair[i] = {
        ms: performance.now() - start,
        candidates,
        continuations,
        predicted: result.predictedCandidates,
      };
      if (i === 0)
        for (const { cmd, batch } of batches) {
          for (const [k, m] of cmd.moves.entries()) {
            const f = batch.forecasts[k];
            if (m.check_next) {
              if (f.neutral_safe !== undefined || f.follow) {
                const rest =
                  roomKey(f) === room.key &&
                  motionPredictor(f, room, known)?.rest();
                if (rest)
                  rests.push({ safe: !!f.neutral_safe, restX: rest.restX });
              }
              continue;
            }
            const estimate = predictor?.predict(m);
            if (!estimate) continue;
            const end = position(f),
              er = Buffer.from(f.ram, "base64"),
              sr = Buffer.from(p.ram, "base64");
            checks.push({
              move: m,
              kind: m.kind,
              masks: m.masks.slice(0, estimate.frames),
              estimate,
              dx: end.x - estimate.end.x,
              dy: end.feet - estimate.end.feet,
              dvx: end.vx - estimate.end.vx,
              df: f.frames - estimate.frames,
              grounded: !er[0xd8],
              platform:
                roomKey(f) === room.key &&
                end.feet === estimate.end.feet &&
                Array.from(
                  { length: Math.abs(end.x - estimate.end.x) + 1 },
                  (_, j) => Math.min(end.x, estimate.end.x) + j,
                ).every((x) => terrainAt(f, x, end.feet)),
              safe:
                !er[0xf1] &&
                er[0xed] === sr[0xed] &&
                er[0x552] <= sr[0x552] &&
                !er[0x554],
            });
          }
        }
    }
    assert.equal(
      checks.length,
      pair[0].candidates - pair[1].candidates,
      "Audited moves must match skipped candidates",
    );
    if (checks.length) {
      if (!firstPredictedBatch) {
        const nativeMs = [],
          predictedMs = [];
        const moves = checks.map((c) => c.move);
        const p = packets[0],
          room = atlases[0].room(p);
        const bounds = memories[0].bounds(room.key);
        // One warm-up, seven timed batches. Include the predictor setup and
        // full native IPC round trip used by the director, with prefix sharing.
        for (let n = 0; n <= 7; n++) {
          let start = performance.now();
          const predictor = motionPredictor(p, room, bounds);
          for (const m of moves) assert.ok(predictor?.predict(m));
          const estimateMs = performance.now() - start;
          start = performance.now();
          await hosts[0].next({
            op: "probe_course",
            share_prefixes: true,
            moves,
          });
          if (n) {
            nativeMs.push(performance.now() - start);
            predictedMs.push(estimateMs);
          }
        }
        const median = (values) =>
          [...values].sort((a, b) => a - b)[Math.floor(values.length / 2)];
        firstPredictedBatch = {
          turn: row.turn,
          moves: moves.length,
          nativeMs,
          predictedMs,
          medianNativeMs: median(nativeMs),
          medianPredictedMs: median(predictedMs),
        };
      }
      const { forecasts } = await hosts[0].next({
        op: "probe_course",
        moves: checks.map((c) => ({
          masks: c.masks,
          jump: false,
          check_next: true,
          scroll_window: true,
          prune_resting: true,
          skip_onward: true,
          rng_samples: 1,
        })),
      });
      const stopped = await hosts[0].next({
        op: "probe_course",
        moves: checks.map((c) => ({
          masks: [
            ...c.masks,
            ...Array(Math.min(120, 180 - c.masks.length)).fill(0),
          ],
          jump: false,
          skip_onward: true,
          rng_samples: 1,
        })),
      });
      for (const [i, c] of checks.entries()) {
        const f = forecasts[i],
          end = position(stopped.forecasts[i]);
        comparisons.push({
          turn: row.turn,
          kind: c.kind,
          dx: c.dx,
          dy: c.dy,
          dvx: c.dvx,
          df: c.df,
          platform: c.platform,
          grounded: c.grounded,
          falseSafe:
            !c.safe ||
            !f.neutral_safe ||
            !c.grounded ||
            end.vx !== 0 ||
            roomKey(stopped.forecasts[i]) !== row.room ||
            end.feet !== c.estimate.end.feet,
          restError: end.x - c.estimate.restX,
        });
      }
    }
    records.push({
      turn: row.turn,
      hash: row.startHash,
      baseline: pair[0],
      hybrid: pair[1],
      rests,
    });
    packets = await Promise.all(
      hosts.map(async (h, i) => {
        const end = await applyMasks(h, row.inputs);
        assert.equal(digest(end), row.endHash);
        if (row.respawned) {
          memories[i].beginLife();
          return h.next({ op: "load", slot: "world1" });
        }
        return end;
      }),
    );
    if (row.turn % 20 === 0) console.log("Checked", row.turn, "decisions");
  }
  const sum = (fn) => records.reduce((total, r) => total + fn(r), 0);
  const summary = {
    turns: records.length,
    distinctStates: new Set(records.map((r) => r.hash)).size,
    distinctPredictedStates: new Set(
      records.filter((r) => r.hybrid.predicted).map((r) => r.hash),
    ).size,
    rawMoves: sum((r) => r.baseline.candidates),
    predictions: comparisons.length,
    predictedTurns: records.filter((r) => r.hybrid.predicted).length,
    predictedJumps: comparisons.filter((c) => c.kind === "jump").length,
    platformMismatches: comparisons.filter((c) => !c.platform || !c.grounded)
      .length,
    falseSafe: comparisons.filter((c) => c.falseSafe).length,
    maxError: Object.fromEntries(
      ["dx", "dy", "df", "dvx", "restError"].map((k) => [
        k,
        Math.max(0, ...comparisons.map((c) => Math.abs(c[k]))),
      ]),
    ),
    auditedNativeRests: sum((r) => r.rests.length),
    unsafeNativeRests: sum((r) => r.rests.filter((x) => !x.safe).length),
    baselineMenuMs: sum((r) => r.baseline.ms),
    hybridMenuMs: sum((r) => r.hybrid.ms),
    baselineContinuations: sum((r) => r.baseline.continuations),
    hybridContinuations: sum((r) => r.hybrid.continuations),
  };
  writeFileSync(
    join(out, "comparison.json"),
    JSON.stringify(
      { archive, summary, firstPredictedBatch, records, comparisons },
      null,
      2,
    ),
  );
  console.log(out, summary);
  assert.equal(
    summary.falseSafe + summary.platformMismatches + summary.unsafeNativeRests,
    0,
    "Review unsafe predictions in " + out,
  );
} finally {
  for (const host of hosts) host.close();
  rmSync(temp, { force: true, recursive: true });
}
function terrainAt(packet, x, y) {
  return ["#", "="].includes(
    terrainCell(Buffer.from(packet.cart, "base64"), x >> 4, y >> 4),
  );
}
