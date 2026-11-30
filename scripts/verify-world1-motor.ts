import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { openEncounterHost } from "./encounter-host.ts";
import { enterWorld1Course, world1Result } from "./world1-courses.ts";
import { evidence } from "./fixtures.ts";
import { buttonNames } from "../service/button-script.ts";

const suite = process.argv[2];
if (!suite) throw Error("Pass the path of a completed World 1 trial");
const read = (path) => JSON.parse(readFileSync(join(suite, path), "utf8"));
const hash = (p) =>
  createHash("sha256").update(p.ram).update(p.cart).digest("hex");
for (const row of read("results.json")) {
  const run = read(row.course + "/decisions.json"),
    film = read(row.course + "/film.json");
  const dir = mkdtempSync(join(tmpdir(), "verify-course-")),
    host = await openEncounterHost(dir);
  try {
    const id = "course-" + row.course;
    let p = await enterWorld1Course(host, id),
      frame = 0,
      larryHits = null;
    const entrance = evidence(p);
    assert.equal(hash(p), run.startHash);
    if (film[0]?.image) assert.equal(p.image, film[0].image);
    for (const turn of run.history) {
      assert.equal(hash(p), turn.hash);
      assert.equal(turn.start, frame);
      assert.ok(Object.hasOwn(turn.orders, turn.order));
      assert.equal(turn.frames, turn.inputs.length);
      for (let i = 0; i < turn.inputs.length; ) {
        const m = turn.inputs[i];
        let n = 1;
        while (turn.inputs[i + n] === m) n++;
        p = await host.next({ op: "step", mask: m, frames: n, preview: true });
        if (row.course === "1-airship") {
          const ram = Buffer.from(p.ram, "base64");
          // PRG001 ObjHit_Koopaling increments Objects_Var4 on each stomp.
          for (let slot = 0; slot < 5; slot++) {
            if (
              ram[0x70a] === 10 &&
              ram[0x671 + slot] === 14 &&
              ram[0x661 + slot] === 2
            )
              larryHits = Math.max(larryHits ?? 0, ram[0x7f + slot]);
          }
        }
        for (let j = 0; j < n; j++)
          assert.equal(film[++frame].buttons, buttonNames(m));
        if (film[frame]?.image) assert.equal(p.image, film[frame].image);
        i += n;
      }
      assert.equal(hash(p), turn.endHash);
    }
    assert.equal(film.length, frame + 1);
    assert.equal(frame, row.frames);
    assert.equal(hash(p), run.endHash);
    assert.deepEqual(evidence(p), run.final);
    const result = world1Result(id, evidence(p), entrance);
    assert.equal(Boolean(result), row.won);
    if (result) assert.equal(result, run.outcome);
    if (row.course === "1-airship" && row.won) {
      // Independent post-victory check, outside the recorded Gary attempt.
      // Neutral through the airship ending, then A to dismiss the letters.
      let ready = false;
      for (let i = 0; i < 500; i++) {
        const before = evidence(p);
        const mask = before.tileset !== 10 && i % 3 === 0 ? 1 : 0;
        p = await host.next({ op: "step", mask, frames: 12, preview: false });
        const after = evidence(p);
        if (
          after.world === 2 &&
          after.tileset === 0 &&
          after.renderer === 0xc0 &&
          after.mapOperation === 13 &&
          after.mapTravel === 0
        ) {
          ready = true;
          break;
        }
      }
      assert.ok(ready, "Expected playable World 2 after the airship award");
      console.log("Post-victory check reached playable World 2");
    }
    console.log(
      row.course,
      row.turns,
      "decisions,",
      frame,
      "frames,",
      result || row.outcome,
      ...(larryHits === null ? [] : [`(Larry stomp counter ${larryHits}/3)`]),
    );
  } finally {
    host.close();
    rmSync(dir, { recursive: true, force: true });
  }
}
