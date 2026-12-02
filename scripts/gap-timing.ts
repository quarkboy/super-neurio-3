import { hostPath } from "../service/host-path.ts";
import { spawn } from "node:child_process";
import { once } from "node:events";
import { createInterface } from "node:readline";
import { evidence, fixtures } from "./fixtures.ts";
import { DecisionTrace } from "../service/decision-trace.ts";
import {
  decisionOptions,
  selectMove,
  validateMove,
} from "../service/policy.ts";
import { findRom } from "../service/rom.ts";
import { observe } from "../service/smb3.ts";

const gap = fixtures["cross-gap"];
const approachLength = gap.prefix.reduce((n, [, frames]) => n + frames, 0);

// One order and one reply per trial. Keep B+Right down throughout inference,
// exactly as in the recorded approach, then use the live policy's revalidation.
async function trial(mode, delay, lead) {
  const paced = mode === "jev";
  const journal = new DecisionTrace({
    fixture: "cross-gap",
    mode,
    delay,
    lead,
    model: paced ? process.env.JEV_MODEL || "jev-1.14.0" : null,
  });
  const host = spawn(
    hostPath(),
    [
      findRom(),
      ...(paced ? ["--headless", "--snapshot-every-frame"] : ["--batch"]),
      "--record",
      journal.replay,
    ],
    { stdio: ["pipe", "pipe", "inherit"] },
  );
  const closed = once(host, "close");
  closed.catch(() => {});
  host.stdin.on("error", () => {});
  const lines = createInterface({ input: host.stdout });
  const send = (command) => host.stdin.write(JSON.stringify(command) + "\n");
  const watchdog = setTimeout(() => host.kill(), 30000);
  const cancel = new AbortController();
  const requestAt = approachLength - lead;
  const history = [];
  let base,
    latest,
    observation,
    observationTimeline,
    requestTime,
    request,
    firstLives,
    end,
    lastFrame;
  const result = {
    mode,
    delay,
    lead,
    observation: null,
    reply: null,
    providerMs: null,
    choice: null,
    applied: null,
    firstA: null,
    takeoff: null,
    walkOff: null,
    landing: null,
    reason: null,
    fault: null,
    passed: false,
    baseFrame: null,
    replay: journal.replay,
  };
  function deliver(choice) {
    if (cancel.signal.aborted) return;
    result.choice = choice;
    result.reply = latest.frame - base;
    if (paced) result.providerMs = Math.round(performance.now() - requestTime);
    journal.event("reply", latest, {
      id: 2,
      choice,
      providerMs: result.providerMs,
    });
    const valid = validateMove(
      observation,
      observationTimeline,
      {
        state: observe(latest),
        timeline: latest.timeline,
        frame: latest.frame,
      },
      choice,
      paced ? "jev" : "rehearsal",
    );
    if (valid.reason || !valid.steps) {
      result.reason = valid.reason || "completion before landing";
      journal.event("discard", latest, { id: 2, reason: result.reason });
      return;
    }
    const input = {
      op: "input",
      steps: valid.steps,
      timeline: latest.timeline,
      until: observation.frame + 30,
      decision: 2,
    };
    send(input);
    journal.event("dispatch", latest, {
      id: 2,
      choice,
      steps: valid.steps,
      until: input.until,
    });
  }
  try {
    // Enqueue the entire approach on the native controller. The timing checks
    // below reject a run if loading or starting the prefix slipped a frame.
    for (const command of [
      { op: "pause" },
      { op: "load", slot: "world1" },
      { op: "play" },
      {
        op: "input",
        decision: 1,
        timeline: 1,
        steps: [
          ...gap.prefix.map(([mask, frames]) => ({ mask, frames })),
          { mask: 130, frames: gap.limit },
        ],
      },
    ])
      send(command);
    if (!paced) send({ op: "step", frames: requestAt });
    for await (const line of lines) {
      const p = JSON.parse(line);
      if (p.error) throw Error(p.error);
      if (p.event === "applied" || p.event === "rejected") {
        journal.event(p.event, p, { id: p.id, reason: p.reason });
        if (p.id === 1 && (p.event !== "applied" || p.frame !== base + 1))
          throw Error("Approach failed to start on the first frame after load");
        if (p.id === 2) {
          if (p.event === "applied") result.applied = p.frame - base;
          else result.reason = p.reason;
        }
      }
      if (!p.ram || p.timeline !== 1) continue;
      if (base === undefined) base = result.baseFrame = p.frame;
      const frame = p.frame - base;
      if (frame < requestAt || frame === lastFrame) continue;
      if (frame !== (lastFrame === undefined ? requestAt : lastFrame + 1))
        throw Error(
          "Missing frame telemetry at " + frame + " (rebuild the native host)",
        );
      lastFrame = frame;
      latest = p;
      const raw = evidence(p),
        state = observe(p);
      if (frame === approachLength && !gap.start(raw) && lead === 0)
        throw Error("Gap approach disagrees with the scored fixture");
      journal.observe(p, state);
      if (!observation) {
        firstLives = raw.lives;
        observationTimeline = p.timeline;
        result.observation = frame;
        observation = {
          order: gap.order,
          when_ordered: state,
          current: state,
          last_event: "Approaching the pit.",
          previous_move: "run_right",
          ...(paced ? { timing: { clock: "Real time, about 60 frames per second. This trial asks for one move only." } } : {}),
          buttons: p.mask,
          frame: p.frame,
        };
        const options = decisionOptions(paced ? "jev" : "rehearsal", state);
        if (!(paced ? options.jump_right : options.jump_at_edge) || p.mask !== 130)
          throw Error("Unexpected observation at the request point");
        journal.event("order", p, {
          orderId: 1,
          text: gap.order,
          source: "fixture",
        });
        journal.event("request", p, {
          id: 2,
          orderId: 1,
          observation,
          options,
        });
        if (paced) {
          requestTime = performance.now();
          request = selectMove(
            "jev",
            observation,
            options,
            AbortSignal.any([cancel.signal, AbortSignal.timeout(1500)]),
            (meta) => journal.event("provider", latest, { id: 2, ...meta }),
          )
            .then(deliver)
            .catch((e) => {
              if (!cancel.signal.aborted) {
                result.reason = e.message;
                result.providerMs = Math.round(performance.now() - requestTime);
                journal.event("discard", latest, { id: 2, reason: e.message });
              }
            });
        }
      }
      if (!paced && frame === requestAt + delay) deliver("jump_at_edge");
      if (result.firstA === null && p.mask & 1) result.firstA = frame;
      const prev = history.at(-1);
      if (prev && !prev.air && raw.air) {
        if (state.vy < 0 && p.mask & 1) result.takeoff ??= frame;
        else result.walkOff ??= frame;
      }
      history.push(raw);
      if (raw.lives !== firstLives) result.reason ??= "lost a life";
      else if (gap.success(raw, history)) {
        result.landing = frame;
        result.passed = true;
      }
      if (
        raw.lives !== firstLives ||
        result.passed ||
        frame >= approachLength + gap.limit
      ) {
        if (!result.passed) result.reason ??= "no landing before frame limit";
        end = true;
        if (result.passed) journal.event("pass", p, { id: 2, landing: frame });
        else
          result.fault = journal.fault(result.reason, p, {
            fixture: "cross-gap",
            id: 2,
          });
        break;
      }
      if (!paced) send({ op: "step", frames: 1 });
    }
    if (!end) throw Error("Native host closed before the trial finished");
  } finally {
    cancel.abort();
    host.stdin.end('{"op":"quit"}\n');
    try {
      const [code] = await closed;
      if (code !== 0) throw Error("Native host exited with " + code);
      await request;
    } finally {
      clearTimeout(watchdog);
    }
  }
  return result;
}

const [mode, ...args] = process.argv.slice(2);
const delays = [];
let lead = 0,
  trials = 1;
for (const arg of args) {
  if (/^--lead=\d+$/.test(arg)) lead = Number(arg.slice(7));
  else if (mode === "jev" && /^--trials=\d+$/.test(arg))
    trials = Number(arg.slice(9));
  else if (mode === "fixed" && /^\d+$/.test(arg)) delays.push(Number(arg));
  else throw Error("Unknown option " + arg);
}
if (
  !["fixed", "jev"].includes(mode) ||
  trials < 1 ||
  trials > 10 ||
  lead > 18 ||
  delays.some((d) => d > 60)
)
  throw Error(
    "Usage: npm run gap-timing -- fixed [0 6 12 15 18] | jev [--trials=1..10] [--lead=0..18]",
  );
if (mode === "jev" && !process.env.TYPESAFE_API_KEY)
  throw Error("Jev requires TYPESAFE_API_KEY");
const schedule =
  mode === "jev"
    ? Array(trials).fill(null)
    : delays.length
      ? delays
      : [0, 6, 12, 15, 18];
for (const delay of schedule)
  console.log(JSON.stringify(await trial(mode, delay, lead)));
