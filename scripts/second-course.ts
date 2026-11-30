import { mkdtempSync, mkdirSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { createHash } from "node:crypto";
import { openEncounterHost, enterSecondCourse } from "./encounter-host.ts";
import { evidence } from "./fixtures.ts";
import { heldMoves, observe } from "../service/smb3.ts";
import { playerView, previousMoveResult } from "../service/policy.ts";
import { jevChoice, padQuestions } from "../service/bridges.ts";

const out = resolve(process.argv[2] ?? "run/second-course");
mkdirSync(out, { recursive: true });
const host = await openEncounterHost(mkdtempSync(join(out, "host-")));
const mission = "Clear World 1-2 and stay alive.";
const turn = 36;
const scores = [];
async function run(delay, policy) {
  await host.next({ op: "load", slot: "practice" });
  let pkt = await host.next({ op: "play" });
  const initial = evidence(pkt),
    key = "1-2_" + delay + "_" + policy;
  const hash = createHash("sha256")
    .update(pkt.ram)
    .update(pkt.cart)
    .update(pkt.image)
    .digest("hex");
  let high = initial.x,
    mark = high,
    lastGain = 0,
    lastConsult = -999,
    order = mission;
  let previous,
    sample,
    card = 0,
    outcome = "frame cap",
    endX = initial.x;
  const turns = [],
    film = [],
    orders = [];
  for (let t = 0; t < 2700; t += turn) {
    const s = observe(pkt),
      raw = evidence(pkt);
    const cart = Buffer.from(pkt.cart, "base64");
    if (raw.dying || raw.lives < initial.lives) {
      outcome = "death";
      break;
    }
    if (s.phase === "course-clear" && raw.endCardFlag & 128)
      card = cart[0x1d9d];
    if (
      card &&
      s.phase === "map-ready" &&
      raw.mapX === 128 &&
      raw.mapY === 32 &&
      raw.mapTile === 0 &&
      cart[0x1d08] & 128 &&
      cart[0x1d9d] === card
    ) {
      outcome = "cleared";
      break;
    }
    if (s.phase !== "level-play") {
      film.push({ t, image: pkt.image, choice: s.phase, x: s.x, y: s.y });
      pkt = await host.next({ op: "step", mask: 0, frames: turn });
      continue;
    }
    if (t - lastGain >= 360) {
      outcome = "no progress";
      break;
    }
    const current = playerView(s, sample, pkt.frame);
    const summary = turns
      .slice(-3)
      .map((a) => ({
        x: a.observation.current.x,
        y: a.observation.current.y,
        choice: a.choice,
      }));
    if (
      policy === "gary" &&
      orders.length < 2 &&
      t - lastConsult >= 6 * turn &&
      summary.length === 3 &&
      Math.max(s.x, ...summary.map((a) => a.x)) -
        Math.min(s.x, ...summary.map((a) => a.x)) <
        8
    ) {
      const { requestGaryOrder } = await import("./gary-encounter-orders.ts");
      const receipt = await requestGaryOrder(
        "Direct this ongoing attempt. Overall mission: " +
          mission +
          " Current order: " +
          order +
          " Recent observed positions and Jev choices, 36 frames apart: " +
          JSON.stringify(summary) +
          ". Decide what Mario should do next.",
        current,
      );
      order = receipt.instruction;
      orders.push({ t, ...receipt });
      lastConsult = t;
    }
    const observation = {
      order,
      current,
      timing: {
        turnFrames: turn,
        clock: "Emulator waits for this choice. 60 frames per second.",
      },
      previous: previousMoveResult(previous, s, pkt.frame, pkt.timeline),
    };
    let response;
    const choice =
      policy === "right_hold"
        ? "right_hold"
        : await jevChoice(
            observation,
            {},
            AbortSignal.timeout(30000),
            (r) => (response = r),
            padQuestions,
          );
    turns.push({ t, observation, choice, response });
    sample = { state: s, frame: pkt.frame };
    previous = { ...sample, timeline: pkt.timeline, choice };
    host.send({ op: "input", steps: heldMoves(s, turn)[choice][1] });
    for (let dt = 0; dt < turn; dt += 6) {
      const before = observe(pkt);
      film.push({
        t: t + dt,
        image: pkt.image,
        choice,
        x: before.x,
        y: before.y,
      });
      pkt = await host.next({ op: "step", frames: 6 });
      const next = observe(pkt);
      if (next.mode === "level") {
        endX = next.x;
        high = Math.max(high, endX);
        if (high >= mark + 8) {
          mark = high;
          lastGain = t + dt + 6;
        }
        if (next.phase === "course-clear")
          card = Buffer.from(pkt.cart, "base64")[0x1d9d];
      }
      if (next.phase === "dying") {
        outcome = "death";
        break;
      }
    }
    if (outcome === "death") break;
  }
  const last = observe(pkt);
  const t = film.at(-1).t + 6;
  film.push({ t, image: pkt.image, choice: last.phase, x: last.x, y: last.y });
  const r = {
    key,
    stage: "1-2",
    lead: delay,
    job: "course",
    policy,
    order: mission,
    hash,
    pass: outcome === "cleared",
    outcome,
    startX: initial.x,
    endX,
    maxX: high,
    card,
    orders,
    decisions: turns.length,
  };
  writeFileSync(join(out, key + ".json"), JSON.stringify({ ...r, turns }));
  writeFileSync(join(out, key + ".film.json"), JSON.stringify(film));
  scores.push(r);
  writeFileSync(join(out, "scores.json"), JSON.stringify(scores, null, 2));
  console.log(
    key,
    outcome,
    high,
    turns.length,
    orders.map((o) => o.instruction),
  );
}
try {
  await enterSecondCourse(host);
  await host.next({ op: "save", slot: "world1" });
  for (const delay of [0, 24]) {
    await host.next({ op: "load", slot: "world1" });
    await host.next({ op: "step", mask: 0, frames: delay });
    await host.next({ op: "save", slot: "practice" });
    for (const policy of ["right_hold", "jev", "gary"])
      await run(delay, policy);
  }
} finally {
  host.close();
}
