import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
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
import { isDeepStrictEqual as equal } from "node:util";
import { gunzipSync } from "node:zlib";
import { position, roomKey } from "../service/course-motor.ts";
import { openEncounterHost } from "./encounter-host.ts";
import { applyMasks } from "./search-stage.ts";

const [corpus, limit, pass = "0", experiment, referenceBinary] =
  process.argv.slice(2);
const eventPpu = experiment === "--event-ppu";
const spriteCache = experiment === "--sprite-cache";
const deferredSync = experiment === "--deferred-ppu";
const compareClocks = spriteCache || deferredSync;
assert.ok(
  experiment === undefined || eventPpu || (compareClocks && referenceBinary),
  "Unknown prediction experiment",
);
const modes = deferredSync
  ? ["cached", "deferred"]
  : spriteCache
    ? ["uncached", "cached"]
    : eventPpu
      ? ["exact", "prototype", "vblank"]
      : ["exact", "prototype"];
if (!corpus)
  throw Error(
    "Usage: node scripts/benchmark-vblank.ts <motion audit directory> [turns] [pass] [--event-ppu | --sprite-cache <uncached binary> | --deferred-ppu <cached binary>]",
  );
const { archive, samples } = JSON.parse(
  gunzipSync(readFileSync(join(corpus, "samples.json.gz"))).toString(),
);
const rows = readFileSync(join(archive, "turns.jsonl"), "utf8")
  .trim()
  .split("\n")
  .map((s) => JSON.parse(s));
const count = Number(limit ?? rows.length);
assert.ok(Number.isSafeInteger(count) && count > 0 && count <= samples.length);
const out = mkdtempSync(
    deferredSync
      ? "run/deferred-ppu-benchmark-"
      : spriteCache
        ? "run/sprite-cache-benchmark-"
        : eventPpu
          ? "run/ppu-benchmark-"
          : "run/vblank-benchmark-",
  ),
  temp = mkdtempSync(join(tmpdir(), "vblank-bench-"));
const hash = (p) =>
  createHash("sha256").update(p.ram).update(p.cart).digest("hex");
const hz = Number(execFileSync("getconf", ["CLK_TCK"], { encoding: "utf8" }));
function cpuMs(pid) {
  const fields = readFileSync("/proc/" + pid + "/stat", "utf8")
    .split(") ")[1]
    .split(" ");
  return (1000 * (Number(fields[11]) + Number(fields[12]))) / hz;
}
function outcomes(f, s, startRam, startCart, neutralFrames) {
  const r = Buffer.from(f.ram, "base64"),
    c = Buffer.from(f.cart, "base64");
  const held = (r) => r.subarray(0x661, 0x666).includes(4);
  const end = position(f);
  return {
    end,
    frames: f.frames,
    grounded: !r[0xd8],
    roomChanged: roomKey(f) !== s.key || !!r[0x571] || !!r[0x3de],
    card: !!f.card,
    tileChanged: !startCart.subarray(0, 0x1950).equals(c.subarray(0, 0x1950)),
    shellChanged: held(r) !== held(startRam),
    damaged:
      !!r[0xf1] ||
      r[0xed] < startRam[0xed] ||
      r[0x552] > startRam[0x552] ||
      (!startRam[0x554] && !!r[0x554]) ||
      !!f.rng?.damaged ||
      !!(f.rng && f.rng.survived < f.rng.samples),
    neutralFailed:
      neutralFrames !== 120 || !!f.neutral_death || !!f.neutral_damage,
  };
}
const hosts = [],
  packets = [],
  turns = [],
  examples = [];
const ramDifferences = new Uint32Array(2048);
const totals = {
  moves: 0,
  position: 0,
  frames: 0,
  grounded: 0,
  damage: 0,
  neutral: 0,
  falseSafe: 0,
  falseDanger: 0,
  interaction: 0,
  anyOutcome: 0,
  rngSummary: 0,
  path: 0,
  neutralTiming: 0,
  rawState: 0,
};
console.log(out);
const incremental = {
  position: 0,
  frames: 0,
  path: 0,
  grounded: 0,
  damage: 0,
  neutral: 0,
  interaction: 0,
  rng: 0,
  ramOrCart: 0,
};
const maxError = { x: 0, feet: 0, vx: 0, frames: 0 };
const clockDifferences = { forecastMoves: 0, traceBatches: 0 };
function predictionFields(forecast) {
  if (!forecast.landing_profile) return forecast;
  const { start_ms, end_ms, ...landing_profile } = forecast.landing_profile;
  return { ...forecast, landing_profile };
}
function logicalTrace(result) {
  return result.simulations
    .map(({ prefix, move_index, kind, index, frames }) =>
      JSON.stringify([prefix, move_index, kind, index, frames]),
    )
    .sort();
}
function interactionChanged(a, b, f, g) {
  return (
    a.card !== b.card ||
    a.shellChanged !== b.shellChanged ||
    a.roomChanged !== b.roomChanged ||
    roomKey(f) !== roomKey(g) ||
    !Buffer.from(f.cart, "base64")
      .subarray(0, 0x1950)
      .equals(Buffer.from(g.cart, "base64").subarray(0, 0x1950))
  );
}
try {
  for (const mode of modes) {
    const d = join(temp, mode);
    mkdirSync(join(d, "run"), { recursive: true });
    copyFileSync(join(archive, "entrance.state"), join(d, "run/world1.state"));
    const h = await openEncounterHost(
      d,
      null,
      mode !== "exact",
      mode === "deferred"
        ? "deferred"
        : compareClocks || (eventPpu && mode === "prototype"),
      compareClocks && mode === modes[0] ? referenceBinary : undefined,
    );
    hosts.push(h);
    packets.push(await h.next({ op: "load", slot: "world1" }));
  }
  for (let t = 0; t < count; t++) {
    const s = samples[t],
      row = rows[t],
      results = [],
      readings = [];
    assert.ok(
      packets.every((p) => hash(p) === s.hash && s.hash === row.startHash),
    );
    const command = {
      op: "probe_course",
      share_prefixes: true,
      trace_simulations: true,
      moves: s.candidates.map((c) => ({
        ...c.move,
        scroll_window: true,
        skip_onward: true,
      })),
    };
    const order = modes.map((_, i) => (i + t) % modes.length);
    if (Number(pass) % 2) order.reverse();
    for (const i of order) {
      const h = hosts[i],
        cpu = cpuMs(h.pid),
        start = performance.now();
      const result = await h.next(command);
      readings[i] = {
        wallMs: performance.now() - start,
        cpuMs: cpuMs(h.pid) - cpu,
        nativeMs: result.profile.native_ms,
        skippedLines: result.profile.skipped_scanlines,
        skippedDots: result.profile.skipped_ppu_dots,
      };
      results[i] = result;
    }
    if (compareClocks) {
      assert.ok(readings[0].skippedDots > 0);
      assert.equal(readings[0].skippedLines, readings[1].skippedLines);
      assert.equal(readings[0].skippedDots, readings[1].skippedDots);
      if (!equal(logicalTrace(results[0]), logicalTrace(results[1])))
        clockDifferences.traceBatches++;
    } else {
      assert.equal(readings[0].skippedLines, 0);
      assert.equal(readings[0].skippedDots, 0);
    }
    if (eventPpu) assert.equal(readings[2].skippedDots, 0);
    const neutral = results.map(
      (p) =>
        new Map(
          p.simulations
            .filter((s) => s.kind === "neutral")
            .map((s) => [s.move_index, s.frames]),
        ),
    );
    const sr = Buffer.from(s.packet.ram, "base64"),
      sc = Buffer.from(s.packet.cart, "base64");
    for (const [i, c] of s.candidates.entries()) {
      const [a, b, vblank] = results.map((p, k) =>
        outcomes(p.forecasts[i], s, sr, sc, neutral[k].get(i)),
      );
      if (!compareClocks)
        for (const key of Object.keys(a))
          assert.deepEqual(
            a[key],
            c[key],
            "Archived reference mismatch on turn " +
              s.turn +
              " candidate " +
              i +
              " " +
              key,
          );
      const [f, g, v] = results.map((p) => p.forecasts[i]);
      if (compareClocks && !equal(predictionFields(f), predictionFields(g)))
        clockDifferences.forecastMoves++;
      if (v) {
        if (!equal(b.end, vblank.end)) incremental.position++;
        for (const key of ["frames", "grounded"])
          if (b[key] !== vblank[key]) incremental[key]++;
        if (b.damaged !== vblank.damaged) incremental.damage++;
        if (b.neutralFailed !== vblank.neutralFailed) incremental.neutral++;
        if (interactionChanged(b, vblank, g, v)) incremental.interaction++;
        if (!equal(v.rng, g.rng)) incremental.rng++;
        if (!equal(v.path, g.path)) incremental.path++;
        if (v.ram !== g.ram || v.cart !== g.cart) incremental.ramOrCart++;
      }
      const changes = {
        position: !equal(a.end, b.end),
        frames: a.frames !== b.frames,
        grounded: a.grounded !== b.grounded,
        damage: a.damaged !== b.damaged,
        neutral: a.neutralFailed !== b.neutralFailed,
        falseSafe:
          (a.damaged || a.neutralFailed) && !(b.damaged || b.neutralFailed),
        falseDanger:
          (b.damaged || b.neutralFailed) && !(a.damaged || a.neutralFailed),
        interaction: interactionChanged(a, b, f, g),
      };
      const any = Object.values(changes).some(Boolean);
      totals.moves++;
      for (const k of ["x", "feet", "vx"])
        maxError[k] = Math.max(maxError[k], Math.abs(a.end[k] - b.end[k]));
      maxError.frames = Math.max(
        maxError.frames,
        Math.abs(a.frames - b.frames),
      );
      for (const [key, changed] of Object.entries(changes))
        if (changed) totals[key]++;
      if (any) totals.anyOutcome++;
      if (!equal(f.rng, g.rng)) totals.rngSummary++;
      if (!equal(f.path, g.path)) totals.path++;
      if (
        f.neutral_damage !== g.neutral_damage ||
        f.neutral_death !== g.neutral_death ||
        neutral[0].get(i) !== neutral[1].get(i)
      )
        totals.neutralTiming++;
      if (f.ram !== g.ram || f.cart !== g.cart) totals.rawState++;
      if (f.ram !== g.ram) {
        const ra = Buffer.from(f.ram, "base64"),
          rb = Buffer.from(g.ram, "base64");
        for (let j = 0; j < ra.length; j++)
          if (ra[j] !== rb[j]) ramDifferences[j]++;
      }
      if (any && examples.length < 80)
        examples.push({
          turn: s.turn,
          i,
          kind: c.move.kind,
          changes,
          exact: a,
          prototype: b,
        });
    }
    turns.push({
      turn: s.turn,
      moves: s.candidates.length,
      [modes[0]]: readings[0],
      [modes[1]]: readings[1],
      ...(eventPpu && { vblank: readings[2] }),
    });
    for (const [i, h] of hosts.entries()) {
      const end = await applyMasks(h, row.inputs);
      assert.equal(hash(end), row.endHash);
      packets[i] = row.respawned
        ? await h.next({ op: "load", slot: "world1" })
        : end;
    }
    if (s.turn % 20 === 0)
      console.log("Verified", s.turn, "decisions", totals.moves, "moves");
  }
  const timing = Object.fromEntries(
    modes.map((k) => [
      k,
      Object.fromEntries(
        Object.keys(turns[0][k]).map((field) => [
          field,
          turns.reduce((n, t) => n + t[k][field], 0),
        ]),
      ),
    ]),
  );
  const differingRam = Object.fromEntries(
    [...ramDifferences.entries()]
      .filter(([, n]) => n)
      .sort((a, b) => b[1] - a[1])
      .map(([address, n]) => ["$" + address.toString(16), n]),
  );
  const report = {
    archive,
    corpus,
    pass: Number(pass),
    totals,
    timing,
    maxError,
    ...(eventPpu && { experiment, incremental }),
    ...(spriteCache && {
      experiment,
      referenceBinary,
      cacheDifferences: clockDifferences,
    }),
    ...(deferredSync && { experiment, referenceBinary, clockDifferences }),
    turns,
    examples,
    differingRam,
  };
  writeFileSync(join(out, "comparison.json"), JSON.stringify(report, null, 2));
  console.log(JSON.stringify({ totals, timing }));
} finally {
  for (const h of hosts) h.close();
  rmSync(temp, { recursive: true, force: true });
}
