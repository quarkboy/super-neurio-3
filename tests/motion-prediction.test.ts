import assert from "node:assert/strict";
import { copyFileSync, mkdirSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { prepareEntrances } from "../lib/campaign/entrances.ts";
import { stages } from "../lib/campaign/stages.ts";
import { openDirectedCourse } from "../lib/course/directed-course.ts";
import { openEncounterHost } from "../lib/emulator/host.ts";
import { fixedRoom, position } from "../lib/planner/course-motor.ts";
import { motionPredictor } from "../lib/planner/motion-prediction.ts";

test("ordinary pyramid motions from different subpixels agree with native movement", async () => {
  const dir = mkdtempSync(join(tmpdir(), "motion-prediction-"));
  const stage = stages.find((s) => s.id === "2-pyramid")!;
  let host: any, probe: any;
  try {
    assert.equal((await prepareEntrances(dir, [stage])).size, 0);
    mkdirSync(join(dir, "run"));
    mkdirSync(join(dir, "probe"));
    copyFileSync(
      join(dir, "entrances", stage.id + ".state"),
      join(dir, "run/world1.state"),
    );
    host = await openEncounterHost(dir);
    probe = await openEncounterHost(join(dir, "probe"));
    let tested = 0,
      jumps = 0;
    for (const delay of [0, 3, 8, 13, 21]) {
      let p = await host.next({ op: "load", slot: "world1" });
      if (delay)
        p = await host.next({
          op: "step",
          mask: 130,
          frames: delay,
          preview: false,
        });
      const room = fixedRoom(p);
      const predictor = motionPredictor(p, room);
      assert.ok(predictor);
      for (const offset of [0x661, 0x575, 0x3ef, 0x589, 0x6a4]) {
        const ram = Buffer.from(p.ram, "base64");
        ram[offset] = 1;
        assert.equal(
          motionPredictor({ ...p, ram: ram.toString("base64") }, room),
          null,
        );
      }
      assert.equal(
        predictor.predict({ kind: "kick shell", masks: [130] }),
        null,
      );
      if (delay === 0) {
        const wait = { kind: "wait", masks: [0] };
        const ram = Buffer.from(p.ram, "base64");
        ram[0x661] = 2;
        ram[0x671] = 0x70;
        ram[0x91] = 60;
        const withWalker = () =>
          motionPredictor({ ...p, ram: ram.toString("base64") }, room);
        assert.equal(withWalker()?.predict(wait), null);
        ram[0x76] = 3;
        assert.ok(withWalker()?.predict(wait));
        ram[0x661] = 5;
        assert.equal(withWalker()?.predict(wait), null);
        // Same starting pose and Koopa. The jump clears its head and
        // coasts out of reach, while running along the ground meets it.
        const flat = Buffer.from(p.cart, "base64");
        const floor = flat[26 * 16 + 2],
          air = flat[25 * 16 + 2];
        for (let i = 0; i < 432 * 4; i++)
          flat[i] = i % 432 >= 26 * 16 ? floor : air;
        flat[0x1b41] = 255;
        ram.fill(0, 0x661, 0x669);
        ram[0x661] = 2;
        ram[0x671] = 0x6c;
        ram[0x76] = 0;
        ram[0x91] = 86 - 8;
        ram[0x88] = 1;
        ram[0xa3] = 144;
        ram[0xd9] = 4;
        ram[0xbe] = 0;
        ram[0xd0] = 0;
        ram[0xbd] = 36;
        const laneModel = () =>
          motionPredictor(
            { ram: ram.toString("base64"), cart: flat.toString("base64") },
            room,
          );
        const jump = {
          kind: "jump",
          jump: true,
          masks: [...Array(24).fill(129), ...Array(80).fill(0)],
        };
        const clear = laneModel()?.predict(jump);
        assert.ok(clear && clear.end.x > 86 && clear.restX > clear.end.x);
        assert.equal(
          laneModel()?.predict({
            kind: "run",
            masks: Array(clear.frames).fill(128),
          }),
          null,
        );
        // Two shells at the opposite end of the screen in separate trials.
        // Its direction matters even for a one-frame wait plus neutral.
        ram[0xbd] = 0;
        ram[0x661] = 5;
        ram[0x91] = 214 - 8;
        ram[0xbe] = 48;
        assert.ok(laneModel()?.predict(wait));
        ram.writeInt8(-48, 0xbe);
        assert.equal(laneModel()?.predict(wait), null);
        const cart = Buffer.from(p.cart, "base64");
        cart[26 * 16 + 2] = 0x80; // Remove one tile under the player's feet.
        assert.equal(
          motionPredictor({ ...p, cart: cart.toString("base64") }, room),
          null,
        );
      }
      const moves = (
        [
          { kind: "wait", masks: Array(30).fill(0) },
          ...[64, 128, 66, 130].map((mask) => ({
            kind: "run",
            masks: Array(12).fill(mask),
          })),
          ...[4, 9, 20, 30].flatMap((hold) =>
            [0, 64, 128].map((dir) => ({
              kind: "jump",
              jump: true,
              masks: [...Array(hold).fill(dir | 3), ...Array(80).fill(0)],
            })),
          ),
        ] as Array<{ kind: string; masks: number[]; jump?: boolean }>
      )
        .map((move) => ({ move, estimate: predictor.predict(move) }))
        .filter((x) => x.estimate);
      const native = await host.next({
        op: "probe_course",
        moves: moves.map((x) => ({ jump: false, ...x.move })),
      });
      for (const [i, { move, estimate }] of moves.entries()) {
        const f = native.forecasts[i],
          end = position(f);
        assert.equal(end.feet, estimate.end.feet);
        assert.ok(
          Math.abs(end.x - estimate.end.x) <= 2,
          JSON.stringify({
            delay,
            move: move.masks.slice(0, 16),
            kind: move.kind,
            from: position(p),
            expected: estimate.end,
            actual: end,
            frames: [estimate.frames, f.frames],
          }),
        );
        assert.ok(Math.abs(f.frames - estimate.frames) <= 1);
        assert.ok(Math.abs(end.vx - estimate.end.vx) <= 1 / 16);
        tested++;
        if (move.jump) jumps++;
      }
    }
    assert.ok(tested >= 40 && jumps >= 15);
    const session = await openDirectedCourse(host, probe, stage, {
      searchMs: 0,
    });
    const view = await session.view();
    assert.ok(!view.byId.has("walk-right-speed"));
    const [id, m] = [...view.byId].find(
      ([, m]) => m.kind === "jump" && m.estimate,
    )!;
    assert.equal(view.considered[id].source, "prediction");
    assert.equal(view.risks[id], undefined);
    assert.match(view.orders[id], /estimated/);
    const row = await session.takeTurn(id, view);
    assert.deepEqual(row.predictionResult.expected, m.estimate.end);
    assert.deepEqual(row.predictionResult.actual, row.to);
    assert.equal(row.motionFrames, m.estimate.frames);
    assert.equal(row.to.feet, m.estimate.end.feet);
    assert.ok(Math.abs(row.to.x - m.estimate.end.x) <= 2);
    const speedSession = await openDirectedCourse(host, probe, stage, {
      searchMs: 0,
      groundSpeedPauses: true,
    });
    const speedView = await speedSession.view();
    const walk = speedView.byId.get("walk-right-speed");
    assert.ok(walk);
    const speedRow = await speedSession.takeTurn(walk.id, speedView);
    assert.equal(speedRow.to.vx, 1.5);
    assert.equal(speedRow.motionFrames, walk.estimate.frames);
    assert.equal(speedRow.inputs.length, speedRow.motionFrames);
    // Independent approaches to the second platform exercise the added
    // materials and one-way top near the apex of a shallow jump.
    let extra = 0;
    for (const delay of [0, 2, 5, 8, 12]) {
      await host.next({ op: "load", slot: "world1" });
      for (const [mask, frames] of [
        [130, 22],
        [131, 36],
        [130, 9],
      ]) {
        await host.next({ op: "step", mask, frames, preview: false });
      }
      const p = await host.next({
        op: "step",
        mask: 0,
        frames: delay + 1,
        preview: false,
      });
      const room = fixedRoom(p),
        legacy = motionPredictor(p, room, null, "original"),
        model = motionPredictor(p, room);
      const cases = [];
      for (const dir of [64, 128])
        for (const hold of [2, 3, 6, 12, 20, 30])
          for (const drive of [6, 16, 36]) {
            const move = {
              kind: "jump",
              jump: true,
              masks: [
                dir | 2,
                ...Array.from(
                  { length: 96 },
                  (_, i) => (i < drive ? dir | 2 : 0) | (i < hold ? 1 : 0),
                ),
              ],
            };
            const estimate = model?.predict(move);
            if (estimate && !legacy?.predict(move))
              cases.push({ move, estimate });
          }
      if (!cases.length) continue;
      const batch = await host.next({
        op: "probe_course",
        moves: cases.map((c) => ({
          ...c.move,
          scroll_window: true,
          check_next: true,
          prune_resting: true,
        })),
      });
      for (const [i, f] of batch.forecasts.entries()) {
        const e = cases[i].estimate,
          end = position(f);
        assert.ok(f.neutral_safe);
        assert.equal(
          end.feet,
          e.end.feet,
          JSON.stringify({ delay, i, e: e.end, end }),
        );
        assert.ok(
          Math.abs(end.x - e.end.x) <= 4 && Math.abs(f.frames - e.frames) <= 2,
        );
        assert.ok(Math.abs(end.vx - e.end.vx) <= 0.25);
        extra++;
      }
    }
    assert.ok(extra > 0);
    console.log("Checked", extra, "additional one-way platform trajectories.");
  } finally {
    host?.close();
    probe?.close();
    rmSync(dir, { recursive: true, force: true });
  }
});
