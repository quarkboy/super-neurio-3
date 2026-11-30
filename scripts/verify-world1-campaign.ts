import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { openEncounterHost } from "./encounter-host.ts";
import { evidence } from "./fixtures.ts";
import { mapState } from "../service/map-motor.ts";

const archive = process.argv[2];
if (!archive) throw Error("Pass the path of a completed World 1 campaign archive");
const run = JSON.parse(readFileSync(join(archive, "decisions.json"), "utf8"));
const hash = (p) =>
  createHash("sha256").update(p.ram).update(p.cart).digest("hex");

const dir = mkdtempSync(join(tmpdir(), "verify-campaign-"));
const host = await openEncounterHost(dir);
try {
  let p = await host.next({ op: "step", mask: 0, frames: 0, preview: false });
  assert.equal(hash(p), run.powerOnHash, "Power-on hash mismatch");
  let frame = 0;
  const runMasks = async (masks) => {
    for (let i = 0; i < masks.length; ) {
      const m = masks[i];
      let n = 1;
      while (masks[i + n] === m) n++;
      p = await host.next({ op: "step", mask: m, frames: n, preview: false });
      frame += n;
      i += n;
    }
  };
  await runMasks(run.bootInputs);
  assert.equal(hash(p), run.mapStartHash, "World 1 map start hash mismatch");
  for (let idx = 0; idx < run.history.length; idx++) {
    const turn = run.history[idx];
    assert.equal(hash(p), turn.hash, "Turn " + (idx + 1) + " start hash mismatch");
    assert.equal(turn.start, frame, "Turn " + (idx + 1) + " frame mismatch");
    assert.ok(Object.hasOwn(turn.orders, turn.order));
    assert.equal(turn.frames, turn.inputs.length);
    await runMasks(turn.inputs);
    assert.equal(hash(p), turn.endHash, "Turn " + (idx + 1) + " end hash mismatch");
  }
  assert.equal(hash(p), run.endHash, "Final hash mismatch");
  const finalEv = evidence(p);
  assert.deepEqual(finalEv, run.final, "Final evidence mismatch");
  const reachedWorld2 =
    finalEv.world === 2 &&
    finalEv.tileset === 0 &&
    finalEv.renderer === 0xc0 &&
    finalEv.mapOperation === 13 &&
    finalEv.mapTravel === 0;
  assert.equal(reachedWorld2, Boolean(run.won), "Victory check mismatch");
  const ms = mapState(p);
  console.log(
    "Verified World 1 campaign from power-on:",
    run.history.length,
    "decisions,",
    frame,
    "frames, world=" + finalEv.world,
    "won=" + reachedWorld2,
    "cleared=[" + [...ms.cleared].join(",") + "]",
    "deaths=" + run.deaths,
    "continues=" + run.continues,
  );
} finally {
  host.close();
  rmSync(dir, { recursive: true, force: true });
}
