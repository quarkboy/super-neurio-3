import { spawn } from "node:child_process";
import { once } from "node:events";
import { createInterface } from "node:readline";
import { fixtures, evidence } from "./fixtures.ts";
import { findRom } from "../service/rom.ts";
import { DecisionTrace } from "../service/decision-trace.ts";
import { canDecide, observe } from "../service/smb3.ts";
import {
  decisionOptions,
  selectMove,
  validateMove,
} from "../service/policy.ts";

async function run(name, args) {
  if (!Object.hasOwn(fixtures, name))
    throw Error("Choose a fixture: " + Object.keys(fixtures).join(", "));
  const fixture = fixtures[name];
  const options = { policy: "rehearsal", delay: 0, fault: "none" };
  for (const flag of args) {
    const [key, value] = flag.split("=");
    if (key === "--policy" && ["rehearsal", "jev"].includes(value))
      options.policy = value;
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
  if (options.policy === "jev" && !process.env.TYPESAFE_API_KEY)
    throw Error("Jev requires TYPESAFE_API_KEY.");
  const rom = findRom();
  const journal = new DecisionTrace({
    fixture: name,
    ...options,
    model:
      options.policy === "jev" ? process.env.JEV_MODEL || "jev-1.14.0" : null,
  });
  const p = spawn(
    "target/debug/nes-host",
    [rom, "--batch", "--record", journal.replay],
    { stdio: ["pipe", "pipe", "inherit"] },
  );
  const closed = once(p, "close"); // also observes spawn errors
  closed.catch(() => {});
  p.stdin.on("error", () => {}); // an exited host is reported through stdout/close
  const lines = createInterface({ input: p.stdout })[Symbol.asyncIterator]();
  function send(command) {
    p.stdin.write(JSON.stringify(command) + "\n");
  }
  async function snapshot() {
    while (true) {
      const line = await lines.next();
      if (line.done) throw Error("Host closed before the next snapshot.");
      const message = JSON.parse(line.value);
      if (message.error) throw Error(message.error);
      if (message.event === "applied" || message.event === "rejected")
        journal.event(message.event, message, {
          id: message.id,
          reason: message.reason,
        });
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
      text: fixture.order,
      source: "fixture",
      goal: fixture.goal,
      limit: fixture.limit,
    });
    const history = [];
    let next = start,
      pending = null,
      previousMove = "",
      passed = false;
    while (true) {
      const state = observe(pkt),
        raw = evidence(pkt);
      history.push(raw);
      journal.observe(pkt, state);
      const livesLost = first.lives - raw.lives;
      if (livesLost < 0 || livesLost > (fixture.allowedLivesLost ?? 0))
        throw Error("Lives changed during the trial");
      if (fixture.success(raw, history)) {
        passed = true;
        break;
      }
      if (pkt.frame - start >= fixture.limit) break;
      if (pkt.frame >= next && !pending && canDecide(state)) {
        const criteria = decisionOptions(options.policy, state);
        const observation = {
          order: fixture.order,
          when_ordered: origin,
          current: state,
          last_event: "Fixture in progress.",
          previous_move: previousMove,
          buttons: pkt.mask,
          frame: pkt.frame,
        };
        id++;
        journal.event("request", pkt, {
          id,
          orderId: 1,
          policy: options.policy,
          observation,
          options: criteria,
        });
        const at = performance.now();
        const dropped =
          options.fault === "drop-all" ||
          (options.fault === "drop-first" && id === 1);
        if (dropped) {
          journal.event("discard", pkt, { id, reason: "injected drop" });
          next = pkt.frame + 15;
        } else {
          const choice = await selectMove(
            options.policy,
            observation,
            criteria,
            AbortSignal.timeout(1500),
            (meta) => journal.event("provider", pkt, { id, ...meta }),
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
          observation,
          timeline,
          { state, frame: pkt.frame, timeline: pkt.timeline },
          choice,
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
          next =
            pkt.frame +
            (choice.startsWith("jump") || choice === "stomp_right"
              ? steps.reduce((a, s) => a + s.frames, 0)
              : 15);
        }
      }
      send({
        op: "step",
        frames: Math.min(3, fixture.limit - (pkt.frame - start)),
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
