import { hostPath } from "../service/host-path.ts";
import { spawn } from "node:child_process";
import { once } from "node:events";
import { readFileSync } from "node:fs";
import { createInterface } from "node:readline";
import { fixtures, evidence } from "./fixtures.ts";
import { findRom } from "../service/rom.ts";
import { DecisionTrace } from "../service/decision-trace.ts";
import { padQuestions } from "../service/bridges.ts";
import { canDecide, observe } from "../service/smb3.ts";
import {
  decisionOptions,
  previousMoveResult,
  playerView,
  selectMove,
  validateMove,
  waitsForMove,
} from "../service/policy.ts";

async function run(name, args) {
  if (!Object.hasOwn(fixtures, name))
    throw Error("Choose a fixture: " + Object.keys(fixtures).join(", "));
  const fixture = fixtures[name];
  let order = fixture.order;
  let lastLossFile = "";
  const options = {
    policy: "rehearsal", delay: 0, fault: "none", stepFrames: 0,
    controls: "standard", contactRadius: 0, closeStep: 0, targetRadius: undefined,
  };
  for (const flag of args) {
    const [key, value] = flag.split("=");
    if (flag.startsWith("--order=") && flag.slice("--order=".length).trim())
      order = flag.slice("--order=".length);
    else if (key === "--policy" && ["rehearsal", "jev"].includes(value))
      options.policy = value;
    else if (key === "--controls" && ["standard", "buttons", "chords"].includes(value))
      options.controls = value;
    else if (key === "--contact-radius" && /^\d+$/.test(value) && +value <= 192)
      options.contactRadius = +value;
    else if (key === "--close-step" && /^\d+$/.test(value) && +value <= 240)
      options.closeStep = +value;
    else if (key === "--target-radius" && /^\d+$/.test(value) && +value <= 192)
      options.targetRadius = +value;
    else if (key === "--last-loss" && value) lastLossFile = value;
    else if (key === "--step-frames" && /^\d+$/.test(value) && +value >= 1 && +value <= 5400)
      options.stepFrames = Number(value);
    else if (
      key === "--delay-frames" &&
      /^\d+$/.test(value) &&
      Number(value) <= 600
    )
      options.delay = Number(value);
    else if (
      key === "--fault" &&
      ["none", "drop-first", "drop-all"].includes(value)
    )
      options.fault = value;
    else throw Error("Invalid fixture option: " + flag);
  }
  if (options.stepFrames && (options.delay || options.fault !== "none"))
    throw Error("Fixed decision steps require immediate delivery without fault injection.");
  if (options.controls !== "standard" && (!options.stepFrames || options.policy !== "jev"))
    throw Error("Held controls require a frame-stepped Jev trial.");
  if (options.contactRadius && !options.stepFrames) throw Error("Contact interrupts require stepped play.");
  if ((options.closeStep || options.targetRadius !== undefined || lastLossFile) && !options.contactRadius)
    throw Error("Proximity settings require a contact radius.");
  if (options.policy === "jev" && !process.env.TYPESAFE_API_KEY)
    throw Error("Jev requires TYPESAFE_API_KEY.");
  const rom = findRom();
  const loss = lastLossFile ? JSON.parse(readFileSync(lastLossFile, "utf8")) : null;
  const priorLosses = loss ? [].concat(loss) : [];
  const journal = new DecisionTrace({
    fixture: name,
    ...options,
    loss,
    model:
      options.policy === "jev" ? process.env.JEV_MODEL || "jev-1.14.0" : null,
  });
  const p = spawn(
    hostPath(),
    [rom, "--batch", "--record", journal.replay],
    { stdio: ["pipe", "pipe", "inherit"] },
  );
  const closed = once(p, "close"); // also observes spawn errors
  closed.catch(() => {});
  p.stdin.on("error", () => {}); // an exited host is reported through stdout/close
  const lines = createInterface({ input: p.stdout })[Symbol.asyncIterator]();
  let cadence = options.stepFrames;
  let dispatched, previous;
  function send(command) {
    p.stdin.write(JSON.stringify(command) + "\n");
  }
  async function snapshot() {
    while (true) {
      const line = await lines.next();
      if (line.done) throw Error("Host closed before the next snapshot.");
      const message = JSON.parse(line.value);
      if (message.error) throw Error(message.error);
      if (message.event === "applied" || message.event === "rejected") {
        journal.event(message.event, message, {
          id: message.id,
          reason: message.reason,
        });
        if (message.id === dispatched?.id) {
          if (message.event === "applied") previous = dispatched;
          dispatched = null;
        }
      }
      if (message.ram) return message;
    }
  }
  let pkt = { frame: 0, timeline: 0 },
    id = 0,
    failure;
  try {
    pkt = await snapshot();
    if (fixture.slot) {
      send({ op: "load", slot: fixture.slot });
      pkt = await snapshot();
    }
    for (const [mask, frames] of fixture.prefix) {
      send({ op: "step", mask, frames });
      pkt = await snapshot();
    }
    const first = evidence(pkt),
      origin = observe(pkt),
      start = pkt.frame;
    if (!fixture.start(first))
      throw Error("Start conditions failed: " + JSON.stringify(first));
    send({ op: "play" });
    pkt = await snapshot();
    journal.event("order", pkt, {
      orderId: 1,
      text: order,
      source: "fixture",
      goal: fixture.goal,
      limit: fixture.limit,
    });
    const history = [];
    const recentMoves = [];
    let contacts = new Set<string>();
    let matchingLosses = [];
    let lastSample;
    let next = start,
      waitingForInput = false,
      pending = null,
      previousMove = "",
      passed = false;
    while (true) {
      const state = observe(pkt),
        raw = evidence(pkt);
      history.push(raw);
      journal.observe(pkt, state);
      if (previous && state.mode === "level") {
        previous.minY = Math.min(previous.minY, state.y);
        previous.maxX = Math.max(previous.maxX, state.x);
        previous.minX = Math.min(previous.minX, state.x);
      }
      const livesLost = first.lives - raw.lives;
      if (livesLost < 0 || livesLost > (fixture.allowedLivesLost ?? 0))
        throw Error("Lives changed during the trial");
      if (fixture.success(raw, history)) {
        passed = true;
        break;
      }
      if (pkt.frame - start >= fixture.limit) break;
      if (options.contactRadius && state.mode === "level") {
        // Request another decision when a new object enters Mario's local
        // space. This scheduling rule never changes the available inputs.
        const close = new Set<string>();
        matchingLosses = [];
        for (const a of state.nearby) {
          if (a.name === "goal card" && a.state === 2 && Math.abs(a.dx) <= (options.targetRadius ?? options.contactRadius))
            close.add("goal-card");
          const previousLoss = priorLosses.find(l => l.nearestActor === a.name);
          if (a.state === 2 && (!loss || previousLoss) &&
              Math.abs(a.dx) <= options.contactRadius && Math.abs(a.dy) <= (loss ? 160 : 48)) {
            close.add("actor-" + a.slot + "-" + a.id);
            if (previousLoss) matchingLosses.push(previousLoss);
          }
        }
        for (const gap of [state.floorGap, state.nextGap]) {
          if (!gap || gap.rightDx < -8 || gap.leftDx > options.contactRadius) continue;
          const previousFall = priorLosses.find(l => l.farBankSlope === Math.sign(gap.rightY - gap.leftY));
          if (previousFall) {
            close.add("floor-gap");
            matchingLosses.push(previousFall);
          }
        }
        if (!loss && state.pipe?.atFace) close.add("wall");
        if (!loss && state.floorGap && Math.abs(state.floorGap.leftDx) <= options.contactRadius) close.add("gap");
        if (Array.from(close).some(key => !contacts.has(key)) && previous && pkt.frame - previous.frame >= 3)
          next = Math.min(next, pkt.frame);
        contacts = close;
      } else if (contacts.size) {
        contacts.clear();
        matchingLosses = [];
      }
      if (waitingForInput && pkt.inputActive === false) {
        next = pkt.frame;
        waitingForInput = false;
      }
      if (pkt.frame >= next && !pending && canDecide(state)) {
        cadence = contacts.size && options.closeStep
          ? Math.min(options.stepFrames, options.closeStep) : options.stepFrames;
        const criteria = decisionOptions(options.policy, state, cadence, options.controls);
        const questions = options.controls === "buttons" && state.phase === "level-play" ? padQuestions : undefined;
        const result = previousMoveResult(previous, state, pkt.frame, pkt.timeline);
        if (!result) recentMoves.length = 0;
        if (result && previous.id !== recentMoves.at(-1)?.id) {
          recentMoves.push({ id: previous.id, ...result,
            sampledRiseAboveStartPx: previous.state.y - previous.minY,
            sampledXRange: [previous.minX, previous.maxX] });
          if (recentMoves.length > 4) recentMoves.shift();
        }
        const observation = {
          order,
          ...(options.policy !== "jev" && { when_ordered: origin, last_event: "Fixture in progress." }),
          current: options.policy === "jev" ? playerView(state, lastSample, pkt.frame) : state,
          ...(options.policy === "jev" ? { timing: {
            clock: "Frame-stepped trial. The emulator pauses during model inference.",
            configuredDeliveryDelayFrames: options.delay,
            nextRequest: options.stepFrames
              ? `The game advances ${options.contactRadius ? "up to " : ""}${cadence} frames per decision. Your next input can replace any unfinished move.`
              : "For replaceable moves, the next request is 15 frames after dispatch. Locked moves finish first.",
          } } : {}),
          previous_move: previousMove,
          ...(options.policy === "jev" && {
            previous_move_result: recentMoves.at(-1),
            ...(recentMoves.length > 1 && { earlier_results: recentMoves.slice(0, -1) }),
          }),
          buttons: pkt.mask,
          frame: pkt.frame,
        };
        if (matchingLosses.length) observation.previous_life = matchingLosses.length === 1 ? matchingLosses[0] : matchingLosses;
        id++;
        journal.event("request", pkt, {
          id,
          orderId: 1,
          policy: options.policy,
          observation,
          options: criteria,
          ...(questions && { questions }),
        });
        const at = performance.now();
        const dropped =
          options.fault === "drop-all" ||
          (options.fault === "drop-first" && id === 1);
        if (dropped) {
          journal.event("discard", pkt, { id, reason: "injected drop" });
          next = pkt.frame + 15;
        } else {
          const timeout = AbortSignal.timeout(options.stepFrames ? 10000 : 1500);
          const record = meta => journal.event("provider", pkt, { id, ...meta });
          const choice = await selectMove(
            options.policy,
            observation,
            criteria,
            timeout,
            record,
            questions,
          );
          journal.event("reply", pkt, {
            id,
            choice,
            elapsedMs: Math.round(performance.now() - at),
            injectedDelayFrames: options.delay,
          });
          pending = { choice, observation, timeline: pkt.timeline };
        }
      }
      if (pending && pkt.frame >= pending.observation.frame + options.delay) {
        const { choice, observation, timeline } = pending;
        pending = null;
        const issued = observation.frame;
        const valid = validateMove(
          { ...observation, when_ordered: origin },
          timeline,
          { state, frame: pkt.frame, timeline: pkt.timeline },
          choice,
          options.policy,
          cadence,
          options.controls,
        );
        if (valid.reason) {
          journal.event("discard", pkt, { id, reason: valid.reason });
          next = pkt.frame + 3;
        } else {
          if (choice === "complete")
            throw Error(
              "Controller claimed completion before the goal was observed",
            );
          const steps = valid.steps;
          dispatched = { id, choice, state, frame: pkt.frame, timeline: pkt.timeline,
            minY: state.y, minX: state.x, maxX: state.x };
          send({
            op: "input",
            steps,
            until: issued + 30,
            timeline: pkt.timeline,
            decision: id,
          });
          journal.event("dispatch", pkt, {
            id,
            choice,
            steps,
            until: issued + 30,
          });
          previousMove = choice;
          waitingForInput = !options.stepFrames && waitsForMove(choice);
          next =
            pkt.frame +
            (cadence || (waitingForInput ? steps.reduce((a, s) => a + s.frames, 0) : 15));
        }
      }
      lastSample = { frame: pkt.frame, state };
      send({
        op: "step",
        frames: Math.min(3, fixture.limit - (pkt.frame - start),
          options.stepFrames && next > pkt.frame ? next - pkt.frame : 3),
      });
      pkt = await snapshot();
    }
    if (!passed) throw Error("Frame limit reached without satisfying the goal");
    journal.event("pass", pkt, {
      fixture: name,
      elapsedFrames: pkt.frame - start,
      goal: fixture.goal,
      evidence: evidence(pkt),
    });
    console.log(
      JSON.stringify({
        fixture: name,
        result: "pass",
        elapsedFrames: pkt.frame - start,
        decisions: id,
        replay: journal.replay,
      }),
    );
  } catch (e) {
    const report = journal.fault(e.message, pkt, {
      fixture: name,
      id,
      goal: fixture.goal,
    });
    failure = Error(
      name +
        " failed at frame " +
        pkt.frame +
        " (decision " +
        id +
        "): " +
        e.message +
        "\nFailure report: " +
        report,
    );
  } finally {
    p.stdin.end('{"op":"quit"}\n');
    const [code] = await closed;
    if (code !== 0 && !failure)
      throw Error("Native host failed (" + code + ")");
  }
  if (failure) throw failure;
}
const [name, ...args] = process.argv.slice(2);
if (name === "--list") {
  for (const [key, f] of Object.entries(fixtures))
    console.log(key + " — " + f.goal);
} else
  try {
    await run(name, args);
  } catch (e) {
    console.error(e.message);
    process.exitCode = 1;
  }
