import assert from "node:assert/strict";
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
import { isDeepStrictEqual } from "node:util";
import { stages } from "./campaign-stages.ts";
import { openDirectedCourse } from "./directed-course.ts";
import { openEncounterHost } from "./encounter-host.ts";

// Reuse the recorded choices so different model responses cannot change the workload.
const [archive, limit, experiment] = process.argv.slice(2);
if (
  !archive ||
  (experiment &&
    !["--compare-checks", "--verify-landings", "--profile-landings", "--audit-escapes"].includes(
      experiment,
    ))
) {
  throw Error(
    "Usage: npm run gary:profile -- <archive> [turns] [--compare-checks|--verify-landings|--profile-landings|--audit-escapes]",
  );
}
const settings = JSON.parse(
  readFileSync(join(archive, "session.json"), "utf8"),
);
const rows = readFileSync(join(archive, "turns.jsonl"), "utf8")
  .trim()
  .split("\n")
  .map((s) => JSON.parse(s));
const count = Number(limit ?? rows.length);
assert.ok(
  Number.isSafeInteger(count) && count > 0 && count <= rows.length,
  "Invalid turn count",
);
const stage = stages.find((s) => s.id === settings.stage);
assert.ok(stage, "Unknown stage in session");
mkdirSync("run", { recursive: true });
const out = mkdtempSync("run/preparation-profile-");
const work = mkdtempSync(join(tmpdir(), "course-profile-"));
const turns = [];
let batches = [],
  phases = {},
  phase = "",
  began = 0;
let comparisonBatches = [];
const candidateEnds = new Map();
function enter(name: string) {
  const now = performance.now();
  if (phase) phases[phase] = (phases[phase] ?? 0) + now - began;
  phase = name;
  began = now;
}
function instrument(host, name) {
  return {
    ...host,
    async next(cmd) {
      if (cmd.op !== "probe_course") return await host.next(cmd);
      const selected = !phase && cmd.moves.every((m) => m.check_next);
      if (!phase && !selected) return await host.next(cmd);
      const moves = cmd.moves;
      const group =
        phase === "menu"
          ? moves.every((m) => m.check_next)
            ? "continuations"
            : "candidates"
          : selected
            ? "selectedWitness"
            : phase;
      const start = performance.now();
      const packet = await host.next({ ...cmd, profile: true });
      const wallMs = performance.now() - start;
      assert.ok(packet.profile, "Rebuild nes-host with cargo build --offline");
      let repeated = 0;
      if (
        experiment === "--profile-landings" &&
        ["candidates", "exactRisk", "continuations"].includes(group)
      ) {
        for (const [i, f] of packet.forecasts.entries()) {
          const m = moves[i];
          if (m.rng_samples !== 1) continue;
          const key = m.masks.slice(0, f.frames).join(",");
          if (group === "candidates") candidateEnds.set(key, f);
          else {
            const first = candidateEnds.get(key);
            if (
              first &&
              first.ram === f.ram &&
              first.cart === f.cart &&
              isDeepStrictEqual(first.path, f.path)
            )
              repeated++;
          }
        }
      }
      const requested = moves.reduce((s, m) => s + Math.max(1, Math.min(16, m.rng_samples || 0)), 0);
      const landingRuns = packet.forecasts.flatMap(f => f.landing_profile ?? []);
      batches.push({
        group,
        host: name,
        moves: moves.length,
        trajectories: requested,
        simulatedTrajectories: requested - (packet.profile.reused_endpoints ?? 0),
        escapeJumps: landingRuns.reduce((s, f) => s + f.recipes, 0),
        neutralTrials: landingRuns.filter(f => f.neutral_frames > 0).length,
        separateWaitTrials: landingRuns.filter(f => f.wait_frames > 0).length,
        movingDeckOnwardChecks: packet.forecasts.filter((f,i) => f.deck && !moves[i].skip_onward).length,
        wallMs,
        ...(experiment === "--audit-escapes" && group === "continuations" && {
          cases: packet.forecasts.map((f, i) => ({
            move: moves[i], neutralFrames: f.landing_profile.neutral_frames,
            death: f.neutral_death, damage: f.neutral_damage ?? null,
            jumps: f.landing_profile.recipes, neutralSafe: !!f.neutral_safe, rested: !!f.rested, partial: !!f.follow?.partial,
          })),
        }),
        ...(experiment === "--profile-landings" && {
          repeated,
          landings: packet.forecasts
            .filter((f) => f.landing_profile)
            .map((f) => ({
              outcome: f.neutral_safe
                ? "neutralSafe"
                : f.follow?.partial
                  ? "oneExit"
                  : "full",
              ...f.landing_profile,
            })),
        }),
        ...(group === "continuations" && {
          neutralSafe: packet.forecasts.filter((f) => f.neutral_safe).length,
          rested: packet.forecasts.filter((f) => f.rested).length,
          oneExit: packet.forecasts.filter((f) => f.follow?.partial).length,
        }),
        ...packet.profile,
      });
      if (
        experiment && experiment !== "--audit-escapes" &&
        ["continuations", "exactRisk", "candidates"].includes(group)
      ) {
        comparisonBatches.push({
          host,
          command: cmd,
          group,
          forecasts: packet.forecasts,
        });
      }
      return packet;
    },
  };
}
// Counterbalance order across turns. Only the baseline forecasts reach Gary's menu.
async function compare(turn) {
  const readings = [];
  for (const { host, command, group, forecasts } of comparisonBatches) {
    const moves = command.moves;
    if (experiment === "--profile-landings") {
      if (group === "exactRisk" && turn === 1) {
        // Same paused state and single worker. The one-frame case includes
        // cloning, setup and snapshotting just like the longer case.
        for (let repeat = 0; repeat < 5; repeat++) {
          for (const frames of repeat % 2 ? [60, 1] : [1, 60]) {
            const p = await host.next({
              op: "probe_course",
              profile: true,
              moves: [
                {
                  masks: Array(frames).fill(0),
                  rng_samples: 1,
                  skip_onward: true,
                  jump: false,
                },
              ],
            });
            readings.push({
              group: "singleMove",
              frames: p.profile.sampled_frames,
              nativeMs: p.profile.native_ms,
            });
          }
        }
      }
      if (group !== "continuations") continue;
      // Change only the already classified exhaustive cases on disposable forks.
      // Re-measure the unchanged command adjacent to the control, alternating order.
      for (const skipFull of turn % 2 ? [true, false] : [false, true]) {
        const p = await host.next({
          ...command,
          profile: true,
          moves: moves.map((m, i) =>
            skipFull && forecasts[i].follow && !forecasts[i].follow.partial
              ? { ...m, check_next: false }
              : m,
          ),
        });
        readings.push({ group, skipFull, nativeMs: p.profile.native_ms });
      }
      continue;
    }
    if (experiment === "--verify-landings") {
      if (group !== "continuations") continue;
      const start = performance.now();
      const full = await host.next({
        ...command,
        profile: true,
        moves: moves.map((m) => ({ ...m, prune_resting: false, first_known_escape: false })),
      });
      const wallMs = performance.now() - start;
      for (const [i, f] of forecasts.entries()) {
        const ref = full.forecasts[i];
        assert.equal(f.neutral_death, ref.neutral_death);
        assert.equal(f.neutral_damage, ref.neutral_damage);
        if (f.neutral_safe) {
          assert.equal(f.landing_profile.neutral_frames, 120);
          assert.equal(f.landing_profile.recipes, 0);
          assert.equal(f.follow, null);
          assert.ok(!ref.neutral_death && !ref.neutral_damage);
          if (f.rested) assert.equal(ref.follow.safe_wait, 45);
        } else if (f.follow?.partial) {
          assert.ok(ref.follow.exits >= f.follow.exits && ref.follow.deck_exits >= f.follow.deck_exits);
          assert.ok(f.follow.masks.length && f.follow.exits + f.follow.deck_exits === 1);
          assert.equal(f.follow.safe_wait, ref.follow.safe_wait);
        } else if (moves[i].prune_resting && moves[i].known_landing_x && moves[i].scroll_window) {
          // An exhaustive reference also counts landings reached after losing a power-up.
          assert.ok(ref.follow.exits >= f.follow.exits && ref.follow.deck_exits >= f.follow.deck_exits);
          assert.equal(f.follow.safe_wait, ref.follow.safe_wait);
        } else {
          assert.deepEqual(f.follow, ref.follow);
        }
      }
      readings.push({ group, fullMs: wallMs, moves: moves.length });
      continue;
    }
    if (group !== "continuations") {
      if (group !== "exactRisk" && !moves.every((m) => m.rng_samples > 1))
        continue;
      for (const single of turn % 2 ? [true, false] : [false, true]) {
        const seeds = single ? 1 : (settings.samples ?? 8);
        const p = await host.next({
          ...command,
          profile: true,
          moves: moves.map((m) => ({ ...m, rng_samples: seeds })),
        });
        readings.push({
          group,
          single,
          seeds,
          moves: moves.length,
          nativeMs: p.profile.native_ms,
        });
      }
      continue;
    }
    const cases = [
      [false, false],
      [true, false],
      [true, true],
      [false, true],
    ];
    for (let i = 0; i < cases.length; i++) {
      const [follow, neutral] = cases[(turn + i) % cases.length];
      const p = await host.next({
        op: "probe_course",
        profile: true,
        moves: moves.map((m) => ({
          ...m,
          check_next: follow && m.check_next,
          scroll_window: neutral && m.scroll_window,
        })),
      });
      readings.push({
        group,
        follow,
        neutral,
        moves: moves.length,
        nativeMs: p.profile.native_ms,
      });
    }
  }
  return readings;
}

function riskRates(risks: Record<string, Record<string, number>>) {
  return Object.fromEntries(
    Object.entries(risks).map(([id, r]) => [
      id,
      [
        ...["survived", "damaged", "grounded", "boss_hits", "objectives"].map(
          (k) => r[k] / r.samples,
        ),
        r.end_spread,
      ],
    ]),
  );
}

function landingWork(turns) {
  const batches = turns.flatMap((t) =>
    t.batches.filter((b) => b.group === "continuations"),
  );
  const counts = {};
  const finishesLast = {};
  let tailMs = 0;
  for (const batch of batches) {
    const ordered = [...batch.landings].sort((a, b) => a.end_ms - b.end_ms);
    assert.equal(
      ordered.length,
      batch.moves,
      "Missing native landing counters",
    );
    const last = ordered.at(-1);
    finishesLast[last.outcome] = (finishesLast[last.outcome] ?? 0) + 1;
    tailMs +=
      last.end_ms - Math.max(last.start_ms, ordered.at(-2)?.end_ms ?? 0);
    for (const v of ordered) {
      const c = (counts[v.outcome] ??= {
        moves: 0,
        recipes: 0,
        moveFrames: 0,
        neutralFrames: 0,
        waitFrames: 0,
        jumpFrames: 0,
      });
      c.moves++;
      c.recipes += v.recipes;
      c.moveFrames += v.move_frames;
      c.neutralFrames += v.neutral_frames;
      c.waitFrames += v.wait_frames;
      c.jumpFrames += v.jump_frames;
    }
  }
  return {
    counts,
    finishesLast,
    meanLastCandidateAloneMs: tailMs / batches.length,
  };
}
let live, probe;
try {
  mkdirSync(join(work, "run"));
  mkdirSync(join(work, "probe"));
  copyFileSync(join(archive, "entrance.state"), join(work, "run/world1.state"));
  const clock = settings.deferredPpu ? "deferred" : settings.eventPpu ?? false;
  live = await openEncounterHost(work, null, settings.skipVblankWait ?? false, clock);
  probe = await openEncounterHost(join(work, "probe"), null, settings.skipVblankWait ?? false, clock);
  const session = await openDirectedCourse(
    instrument(live, "live"),
    instrument(probe, "probe"),
    stage,
    {
      samples: settings.samples ?? 8,
      predictMotion: settings.predictMotion ?? false,
      motionPolicy: settings.motionPolicy ?? "original",
      groundSpeedPauses: settings.groundSpeedPauses ?? false,
      budget: settings.budget ?? 24,
      searchMs: settings.searchMs ?? 1000,
      attempts:
        settings.attemptLimit === "unlimited" ? Infinity :
          settings.attemptLimit ?? Math.max(...rows.map((r) => r.attempt)),
      onPreparationPhase: enter,
    },
  );
  for (const row of rows.slice(0, count)) {
    batches = [];
    phases = {};
    comparisonBatches = [];
    candidateEnds.clear();
    const view = await session.view();
    enter("");
    assert.equal(
      view.hash,
      row.startHash,
      "Start state diverged on turn " + row.turn,
    );
    const comparison = experiment ? await compare(row.turn) : undefined;
    const result = await session.takeTurn(row.order, view, {
      remember: row.remember,
    });
    assert.deepEqual(
      result.inputs,
      row.inputs,
      "Recorded action diverged on turn " + row.turn,
    );
    assert.equal(result.endHash, row.endHash);
    assert.equal(result.nextHash, row.nextHash);
    turns.push({
      turn: row.turn,
      startHash: view.hash,
      endHash: result.endHash,
      offered: view.byId.size,
      matchedRecordedChoices: row.orders ? isDeepStrictEqual(view.orders, row.orders) : null,
      matchedRecordedPaths: row.considered ? isDeepStrictEqual(view.considered, row.considered) : null,
      matchedRecordedRisks: row.risks
        ? isDeepStrictEqual(view.risks, row.risks)
        : null,
      matchedRecordedRiskRates: row.risks
        ? isDeepStrictEqual(riskRates(view.risks), riskRates(row.risks))
        : null,
      preparationMs: view.preparationMs,
      selectedWitnessMs: result.selectedWitnessMs,
      phases,
      batches,
      comparison,
    });
    console.log(
      "Verified turn",
      row.turn,
      "prepared in",
      view.preparationMs,
      "ms",
    );
  }
  const path = join(out, "profile.json");
  const totals = {
    candidates: 0,
    continuations: 0,
    exactRisk: 0,
    route: 0,
    other: 0,
  };
  for (const turn of turns) {
    const menuBatches = turn.batches.filter((b) =>
      ["candidates", "continuations"].includes(b.group),
    );
    for (const batch of menuBatches) totals[batch.group] += batch.wallMs;
    totals.exactRisk += turn.phases.exactRisk;
    totals.route += turn.phases.route;
    totals.other +=
      Object.values<number>(turn.phases).reduce((a, b) => a + b, 0) -
      turn.phases.route -
      turn.phases.exactRisk -
      menuBatches.reduce((s, b) => s + b.wallMs, 0);
  }
  const totalMs = Object.values(totals).reduce((a, b) => a + b, 0);
  const summary = Object.entries(totals).map(([phase, total]) => ({
    phase,
    totalMs: Math.round(total),
    meanMs: Math.round(total / turns.length),
    percent: Number(((100 * total) / totalMs).toFixed(1)),
  }));
  const landingComparison =
    experiment === "--verify-landings"
      ? {
          candidates: turns
            .flatMap((t) => t.comparison)
            .reduce((s, c) => s + c.moves, 0),
          exhaustiveMs: turns
            .flatMap((t) => t.comparison)
            .reduce((s, c) => s + c.fullMs, 0),
          adaptiveMenuMs: totals.continuations,
          selectedWitnessMs: turns.reduce((s, t) => s + t.selectedWitnessMs, 0),
        }
      : undefined;
  writeFileSync(
    path,
    JSON.stringify(
      {
        archive,
        stage: stage.id,
        samples: settings.samples ?? 8,
        summary,
        landingComparison,
        landingWork:
          experiment === "--profile-landings" ? landingWork(turns) : undefined,
        turns,
      },
      null,
      2,
    ) + "\n",
  );
  console.table(summary);
  if (landingComparison) console.log("Landing comparison", landingComparison);
  console.log(path);
} finally {
  live?.close();
  probe?.close();
  rmSync(work, { recursive: true, force: true });
}
