import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, rmSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { openEncounterHost, saveFork } from "./encounter-host.ts";
import { toWorld1Panel } from "./routes.ts";
import { observe } from "../service/smb3.ts";
import {
  bindPipe,
  jumpHolds,
  pipeOrders,
  plantAt,
  runPipeMove,
} from "../service/pipe-motor.ts";

// Inputs only to set up the encounter. Search and execution start after the approach.
export async function preparePipeApproach(host, phase) {
  const step = (mask, frames) => host.next({ op: "step", mask, frames });
  let p;
  for (const [m, n] of [
    ...toWorld1Panel,
    [1, 3],
    [0, 90],
    [130, 49],
    [131, 9],
    [130, 28],
    [0, 8],
  ])
    p = await step(m, n);
  for (let i = 0; observe(p).vx > 0 && i < 60; i++) p = await step(64, 1);
  p = await step(0, 20 + phase);
  for (let i = 0; observe(p).x < 278 && i < 100; i++) p = await step(130, 1);
  assert.ok(observe(p).grounded && observe(p).pipe?.leftDx > 0);
  return p;
}

export async function openPipeDemo(phase = 0) {
  const dir = mkdtempSync(join(tmpdir(), "mario-directed-pipe-"));
  let host, probe;
  const close = () => {
    probe?.close();
    host?.close();
    rmSync(dir, { recursive: true, force: true });
  };
  try {
    host = await openEncounterHost(dir);
    const scratch = join(dir, "search");
    mkdirSync(scratch);
    probe = await openEncounterHost(scratch);
    // Compile the edges in a retracted phase, independent of the live danger.
    const reference = await preparePipeApproach(probe, 100),
      geometry = bindPipe(observe(reference));
    await probe.next({ op: "save", slot: "practice" });
    const edges = [];
    for (const hold of jumpHolds) {
      const p = await probe.next({ op: "load", slot: "practice" });
      const { outcome } = await runPipeMove(probe, p, geometry, hold);
      if (outcome === "across" || outcome === "pipe lip")
        edges.push({ hold, destination: outcome });
    }
    assert.ok(
      edges.some((e) => e.destination === "across"),
      "Reference lacks a verified crossing",
    );
    let packet = await preparePipeApproach(host, phase);
    const target = bindPipe(observe(packet)),
      initial = packet;
    let turn = 0,
      finished = false;
    const history = [],
      film = [{ t: 0, image: packet.image, mask: packet.mask, line: null }];
    const scene = () => {
      const state = observe(packet),
        plant = plantAt(state, target);
      return (
        `Small Mario at x=${state.x}, moving ${state.vx} px/frame. Pipe P1 spans x=${target.left}..${target.right}. ` +
        (plant
          ? `Piranha Plant E1 ${plant.above ? "protrudes " + plant.above + " pixels above the lip" : "is retracted"}.`
          : "E1 is out of sight.")
      );
    };
    async function forecast(hold) {
      const p = await probe.next({ op: "load", slot: "practice" });
      return runPipeMove(probe, p, target, hold);
    }
    async function view() {
      await saveFork(host, probe, packet);
      const ordinary = edges.find((e) => e.destination === "across");
      const preview = await forecast(ordinary.hold);
      return {
        turn,
        scene: scene(),
        alert:
          preview.outcome === "died"
            ? `Urgent: the ordinary jump toward the occupied pipe predicts death in ${preview.frames} frames.`
            : null,
      };
    }
    async function execute(order, expectedTurn) {
      if (
        finished ||
        !Object.hasOwn(pipeOrders, order) ||
        expectedTurn !== turn
      )
        throw Error("Inactive or stale maneuver");
      const before = packet,
        description = scene(),
        start = film.at(-1).t;
      await saveFork(host, probe, before);
      let hold = null,
        prediction = null;
      if (order !== "wait_retraction") {
        const dest = order === "land_on_pipe" ? "pipe lip" : "across";
        const candidates = edges.filter((e) => e.destination === dest);
        for (const edge of candidates) {
          const trial = await forecast(edge.hold);
          if (order !== "avoid_plant" || trial.outcome === dest) {
            hold = edge.hold;
            prediction = trial;
            break;
          }
        }
        if (hold === null) {
          turn++;
          history.push({
            order,
            description,
            frames: 0,
            outcome: "no verified immediate arc",
            start,
          });
          return history.at(-1);
        }
      } else prediction = await forecast(null);
      const result = await runPipeMove(
        host,
        before,
        target,
        hold,
        (p, frame, mask) => {
          film.push({ t: start + frame, image: p.image, mask, line: 1 });
        },
      );
      assert.ok(
        result.outcome === prediction.outcome &&
          result.frames === prediction.frames &&
          result.packet.ram === prediction.packet.ram &&
          result.packet.cart === prediction.packet.cart,
        "Live maneuver diverged from private native rollout",
      );
      packet = result.packet;
      turn++;
      finished =
        result.outcome === "died" ||
        result.outcome === "across" ||
        result.outcome === "interrupted";
      history.push({
        order,
        description,
        start,
        hold,
        frames: result.frames,
        outcome: result.outcome,
        x: observe(packet).x,
        y: observe(packet).y,
      });
      return history.at(-1);
    }
    return {
      view,
      execute,
      initial,
      edges,
      history,
      film,
      get current() {
        return packet;
      },
      get finished() {
        return finished;
      },
      close,
    };
  } catch (e) {
    close();
    throw e;
  }
}
