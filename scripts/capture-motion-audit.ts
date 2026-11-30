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
import { gzipSync } from "node:zlib";
import {
  CourseAtlas,
  SeenMemory,
  courseRngSamples,
  menu,
  position,
  roomKey,
} from "../service/course-motor.ts";
import { openEncounterHost } from "./encounter-host.ts";
import { applyMasks } from "./search-stage.ts";

// Capture the same candidate population as benchmark-motion. Keep a compact
// native reference so changing the confidence gates never changes the sample.
const [archive, limit] = process.argv.slice(2);
if (!archive)
  throw Error("Usage: node scripts/capture-motion-audit.ts <archive> [turns]");
const settings = JSON.parse(
  readFileSync(join(archive, "session.json"), "utf8"),
);
const rows = readFileSync(join(archive, "turns.jsonl"), "utf8")
  .trim()
  .split("\n")
  .map((s) => JSON.parse(s));
const out = mkdtempSync("run/motion-audit-"),
  temp = mkdtempSync(join(tmpdir(), "motion-audit-"));
const hash = (p) =>
  createHash("sha256").update(p.ram).update(p.cart).digest("hex");
const compact = (p) => ({ ram: p.ram, cart: p.cart });
const samples = [];
let host;
try {
  mkdirSync(join(temp, "run"));
  copyFileSync(join(archive, "entrance.state"), join(temp, "run/world1.state"));
  host = await openEncounterHost(temp);
  let p = await host.next({ op: "load", slot: "world1" });
  const atlas = new CourseAtlas([p], true),
    seen = new SeenMemory();
  for (const row of rows.slice(0, Number(limit ?? rows.length))) {
    assert.equal(hash(p), row.startHash);
    const room = atlas.room(p),
      key = roomKey(p),
      bounds = { ...seen.observe(p) };
    const candidates = [],
      base = Buffer.from(p.ram, "base64"),
      cart = Buffer.from(p.cart, "base64");
    const batchHost = {
      next: async (cmd) => {
        const batch = await host.next({
          ...cmd,
          trace_simulations: true,
          moves: cmd.moves.map((m) => ({
            ...m,
            scroll_window: true,
            skip_onward: true,
          })),
        });
        const neutralFrames = new Map(
          batch.simulations
            .filter((s) => s.kind === "neutral")
            .map((s) => [s.move_index, s.frames]),
        );
        for (const [i, f] of batch.forecasts.entries()) {
          const r = Buffer.from(f.ram, "base64"),
            c = Buffer.from(f.cart, "base64");
          candidates.push({
            move: cmd.moves[i],
            end: position(f),
            frames: f.frames,
            grounded: !r[0xd8],
            roomChanged: roomKey(f) !== key || !!r[0x571] || !!r[0x3de],
            card: !!f.card,
            tileChanged: !cart
              .subarray(0, 0x1950)
              .equals(c.subarray(0, 0x1950)),
            shellChanged:
              r.subarray(0x661, 0x666).includes(4) !==
              base.subarray(0x661, 0x666).includes(4),
            damaged:
              !!r[0xf1] ||
              r[0xed] < base[0xed] ||
              r[0x552] > base[0x552] ||
              (!base[0x554] && !!r[0x554]) ||
              !!f.rng?.damaged ||
              (f.rng && f.rng.survived < f.rng.samples) ||
              false,
            neutralFailed:
              neutralFrames.get(i) !== 120 ||
              !!f.neutral_death ||
              !!f.neutral_damage,
          });
        }
        return batch;
      },
    };
    await menu(
      batchHost,
      p,
      room,
      null,
      true,
      seen,
      settings.samples,
      true,
      true,
      false,
    );
    const sample = {
      turn: row.turn,
      hash: row.startHash,
      key,
      packet: compact(p),
      bounds,
      room: {
        width: room.width,
        verticalRows: room.verticalRows,
        autoscroll: room.autoscroll,
        movingPlatforms: room.movingPlatforms,
      },
      rng: courseRngSamples(p, settings.samples),
      configuredSamples: settings.samples,
      candidates,
      speedTrial: null,
    };
    const end = await applyMasks(host, row.inputs);
    assert.equal(hash(end), row.endHash);
    const chosen = row.considered[row.order];
    // For a decision that actually returned control, hold the final input for
    // at most 12 extra frames on a fork. Preserve the recorded next decision.
    if (
      row.turn < rows.length &&
      !row.respawned &&
      row.motionFrames === row.frames &&
      roomKey(end) === key &&
      !Buffer.from(end.ram, "base64")[0xd8] &&
      ["jump", "run", "wait", "tap left", "tap right"].includes(chosen.kind) &&
      chosen.category !== "danger" &&
      !row.inputs.some((m) => m & 48)
    ) {
      const feet = position(end).feet,
        start = Buffer.from(end.ram, "base64"),
        endCart = Buffer.from(end.cart, "base64");
      const speeds = [start.readInt8(0xbd)];
      const canonical = (v) => [0, 24, 40].includes(Math.abs(v));
      let delayedPacket;
      let interrupted = false;
      await host.next({ op: "save", slot: "practice" });
      for (let i = 0; i < 12; i++) {
        const q = await host.next({
          op: "step",
          frames: 1,
          mask: row.inputs.at(-1),
          preview: false,
        });
        const r = Buffer.from(q.ram, "base64"),
          c = Buffer.from(q.cart, "base64");
        if (
          r[0xd8] ||
          r[0xf1] ||
          r[0x552] > start[0x552] ||
          r[0xed] !== start[0xed] ||
          r[0x571] ||
          r[0x3de] ||
          roomKey(q) !== key ||
          position(q).feet !== feet ||
          !r.subarray(0x661, 0x666).equals(start.subarray(0x661, 0x666)) ||
          !c.subarray(0, 0x1950).equals(endCart.subarray(0, 0x1950))
        ) {
          interrupted = true;
          break;
        }
        speeds.push(r.readInt8(0xbd));
        if (
          !canonical(speeds[0]) &&
          !delayedPacket &&
          canonical(speeds.at(-1))
        ) {
          delayedPacket = compact(q);
        }
      }
      sample.speedTrial = {
        speeds,
        interrupted,
        kind: chosen.kind,
        delayedPacket,
      };
      assert.equal(
        hash(await host.next({ op: "load", slot: "practice" })),
        row.endHash,
      );
    }
    samples.push(sample);
    if (row.respawned) seen.beginLife();
    p = row.respawned ? await host.next({ op: "load", slot: "world1" }) : end;
    if (row.turn % 20 === 0) console.log("Captured", row.turn);
  }
  writeFileSync(
    join(out, "samples.json.gz"),
    gzipSync(JSON.stringify({ archive, samples })),
  );
  console.log(
    out,
    samples.length,
    samples.reduce((n, s) => n + s.candidates.length, 0),
  );
} finally {
  host?.close();
  rmSync(temp, { recursive: true, force: true });
}
