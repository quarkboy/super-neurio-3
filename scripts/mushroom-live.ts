import { hostPath } from "../service/host-path.ts";
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { createInterface } from "node:readline";
import { setTimeout as wait } from "node:timers/promises";
import { mkdirSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { openEncounterHost } from "./encounter-host.ts";
import {
  mushroomFork,
  mushroomLandmarks,
  setupMushroom,
  prepareMushroom,
  rawItem,
  itemScorer,
  snapshotHash,
} from "./mushroom-fixture.ts";
import {
  itemMask,
  createFootingMotor,
  itemObservation,
  chooseItemManeuver,
} from "../service/item-maneuver.ts";
import { observe } from "../service/smb3.ts";
import { findRom } from "../service/rom.ts";

const [destination, source, ...extra] = process.argv.slice(2);
const garyDir = extra.find((arg) => !arg.startsWith("--"));
const crossWalls = extra.includes("--cross-walls");
const footing = crossWalls || extra.includes("--footing");
const out = resolve(destination);
mkdirSync(out, { recursive: true });
const workspace = mkdtempSync(join(out, "host-"));
const host = await openEncounterHost(workspace);
const scores = [],
  words = JSON.parse(readFileSync(join(source, "scores.json"), "utf8"));
const stage = words[0].stage;
const earlyRequest = extra.includes("--on-sight");
const normalOnly =
  earlyRequest || extra.includes("--normal-only") || stage !== "1-1";
const gary = normalOnly
  ? []
  : JSON.parse(readFileSync(join(garyDir, "scores.json"), "utf8"));
const rom = resolve(findRom());

async function run(lead, job, delay, scenario, start, exposed) {
  // Both schedules begin motor control at the same verified emulator state.
  // Under a standing wish Jev can answer while the approach is still running.
  const handoff = earlyRequest ? start.approachLead : 0;
  const scripted = scenario !== "normal",
    swap =
      scenario === "pending" || scenario === "before" || scenario === "after";
  let order = (scripted ? gary : words).find(
    (r) => (scripted || r.lead === lead) && r.job === job,
  ).order;
  const secondOrder = gary.find((r) => r.job === "skip")?.order;
  const key = [lead, job, delay, scenario].join("_");
  const proc = spawn(
    hostPath(),
    [rom, "--headless", "--snapshot-every-frame"],
    { cwd: workspace, stdio: ["pipe", "pipe", "inherit"] },
  );
  const lines = createInterface({ input: proc.stdout });
  const send = (o) => proc.stdin.write(JSON.stringify(o) + "\n");
  const abort = new AbortController();
  const watchdog = setTimeout(() => proc.kill(), 20000);
  const turns = [],
    film = [],
    events = [];
  let generation = 0,
    active = "wait",
    lastMask = null,
    latest = 0,
    failed,
    stale = 0,
    switched = false;
  let targetSlot,
    tracking = true,
    scorer,
    base,
    wallStart,
    lastFrame = -1,
    stop,
    firstApplied,
    firstChoiceAt,
    lateOutcome;
  let nextId = 0;
  const dispatched = new Map(),
    accepted = new Map();
  const makeMotor = () =>
    createFootingMotor(
      (reason) => events.push({ t: latest, reason }),
      crossWalls,
    );
  let motor = makeMotor();
  function select(text, s, target, extra) {
    order = text;
    generation++;
    active = "wait";
    lastMask = null;
    motor = makeMotor();
    const token = generation,
      t = latest,
      observation = itemObservation(text, s, target);
    const began = performance.now();
    const entry = { t, choice: "pending", observation, generation: token };
    turns.push(entry);
    void (async () => {
      try {
        const result = await chooseItemManeuver(
          observation,
          lead % 2 === 0,
          abort.signal,
        );
        const apiMs = performance.now() - began;
        if (extra) await wait(extra, undefined, { signal: abort.signal });
        const elapsed = performance.now() - began;
        Object.assign(entry, {
          provider: result,
          apiMs,
          totalMs: elapsed,
          replyAt: latest,
        });
        if (token !== generation) {
          entry.choice = "discarded";
          stale++;
          return;
        }
        if (result.choice === "pursue" && !tracking) {
          entry.choice = "target lost";
          active = "continue";
          return;
        }
        active = result.choice;
        entry.choice = result.choice;
        firstChoiceAt ??= latest;
      } catch (e) {
        if (!abort.signal.aborted) failed = e;
      }
    })();
  }
  try {
    send({ op: "pause" });
    send({ op: "load", slot: earlyRequest ? "world1" : "practice" });
    for await (const line of lines) {
      const p = JSON.parse(line);
      if (p.error || p.event === "rejected") throw Error(p.error ?? p.reason);
      if (p.event === "applied") {
        const d = dispatched.get(p.id);
        if (d) {
          accepted.set(p.id, p.frame - base);
          if (d.token !== generation)
            throw Error("Stale order applied after replacement");
          if (d.mask) firstApplied ??= p.frame - base;
        }
        continue;
      }
      if (!p.ram || p.timeline !== 1) continue;
      if (base === undefined) {
        assert.equal(
          snapshotHash(p),
          snapshotHash(earlyRequest ? exposed : start),
        );
        base = p.frame;
        const s = observe(p),
          target = s.nearby.find((a) => a.id === 13);
        targetSlot = target.slot;
        select(order, s, target, scenario === "pending" ? 500 : delay);
        wallStart = performance.now();
        send({ op: "play" });
        if (handoff) {
          const neutral = lead - Math.abs(start.approachFrames);
          const steps = [
            { mask: 0, frames: neutral },
            {
              mask: start.approachFrames < 0 ? 66 : 130,
              frames: handoff - neutral,
            },
          ].filter((step) => step.frames > 0);
          assert.equal(
            steps.reduce((sum, step) => sum + step.frames, 0),
            handoff,
          );
          send({ op: "input", steps, timeline: p.timeline });
        }
      }
      const t = p.frame - base;
      if (t === lastFrame) continue;
      assert.equal(t, lastFrame + 1);
      lastFrame = t;
      latest = t;
      if (failed) throw failed;
      const s = observe(p),
        raw = rawItem(p, targetSlot);
      if (t < handoff) {
        assert.ok(
          raw.targetActive,
          "Original mushroom retired during the shared approach",
        );
        if (p.image)
          film.push({
            t,
            image: p.image,
            choice: "approach",
            x: s.x,
            y: s.y,
            mask: p.mask,
          });
        continue;
      }
      if (t === handoff) {
        assert.ok(
          p.ram === start.ram && p.cart === start.cart,
          "Approach diverged at handoff",
        );
        if (p.image) assert.equal(snapshotHash(p), snapshotHash(start));
        scorer = itemScorer(raw, mushroomLandmarks[stage]);
      } else scorer.sample(raw);
      const v = scorer.verdict();
      const target = tracking
        ? s.nearby.find(
            (a) => a.id === 13 && a.slot === targetSlot && a.state === 2,
          )
        : null;
      if (!target) tracking = false;
      if (
        swap &&
        !switched &&
        ((scenario === "pending" && t === 2) ||
          (scenario === "before" && t === 24) ||
          (scenario === "after" && v.pickup !== null))
      ) {
        switched = true;
        events.push({
          t,
          order: secondOrder,
          priorChoice: active,
          pickupAlreadyVerified: v.pickup !== null,
        });
        if (v.pickup !== null) {
          generation++;
          order = secondOrder;
          active = "continue";
          lateOutcome = "The mushroom was already collected. Continuing right.";
          turns.push({
            t,
            choice: "continue",
            observation: { order, outcome: lateOutcome },
          });
        } else {
          assert.ok(target);
          select(secondOrder, s, target, 0);
        }
      }
      if (p.image)
        film.push({
          t,
          image: p.image,
          choice: active,
          x: s.x,
          y: s.y,
          mask: p.mask,
        });
      if (v.landmark || v.failed || t >= handoff + mushroomFork.horizon) {
        const elapsedMs = performance.now() - wallStart;
        const pass =
          scenario === "after"
            ? v.collect && !!lateOutcome
            : swap
              ? v.skip
              : v[job];
        stop = {
          key,
          stage,
          lead,
          actualLead: start.approachLead,
          approachFrames: start.approachFrames,
          job,
          policy: "live",
          branch: earlyRequest
            ? "standing order at first sight"
            : scenario + " +" + delay + "ms",
          handoff,
          handoffRamVerified: true,
          order,
          hash: snapshotHash(start),
          pass,
          outcome: v.collect
            ? "Collected and reached landmark"
            : v.skip
              ? "Bypassed and reached landmark"
              : v.failed
                ? "Died"
                : "No verified finish",
          ...v,
          frames: t,
          elapsedMs,
          stale,
          switched,
          firstChoiceAt,
          firstApplied,
          lateOutcome,
          startX: observe(start).x,
          endX: s.x,
        };
        break;
      }
      if (!p.playing) continue;
      const mask = footing
        ? motor(active, s, target)
        : active === "wait"
          ? 0
          : itemMask(active, s, target);
      if (mask !== lastMask) {
        const id = ++nextId;
        dispatched.set(id, { token: generation, mask, maneuver: active });
        send({
          op: "input",
          steps: [{ mask, frames: 340 }],
          timeline: p.timeline,
          decision: id,
        });
        lastMask = mask;
      }
    }
    if (!stop) throw Error("Live host stopped without a scored outcome");
    if (scenario === "pending") assert.ok(stale > 0);
    if (swap) assert.ok(switched);
    if (accepted.size === 0) throw Error("No native input was acknowledged");
    const applied = [...accepted].map(([id, frame]) => ({
      id,
      frame,
      ...dispatched.get(id),
    }));
    writeFileSync(
      join(out, key + ".json"),
      JSON.stringify({ ...stop, turns, events, applied }),
    );
    writeFileSync(join(out, key + ".film.json"), JSON.stringify(film));
    scores.push(stop);
    writeFileSync(join(out, "scores.json"), JSON.stringify(scores, null, 2));
    console.log(
      key,
      stop.pass,
      stop.outcome,
      "frames",
      stop.frames,
      "stale",
      stale,
    );
  } finally {
    clearTimeout(watchdog);
    abort.abort();
    proc.stdin.end();
    lines.close();
  }
}

try {
  await setupMushroom(host, stage);
  const exposed = earlyRequest
    ? await host.next({ op: "load", slot: "world1" })
    : null;
  for (const lead of new Set(words.map((row) => row.lead))) {
    const row = words.find((row) => row.lead === lead);
    const start = await prepareMushroom(
      host,
      lead,
      row.approachFrames ?? 0,
      row.actualLead !== undefined && row.actualLead < lead,
    );
    assert.equal(snapshotHash(start), row.hash);
    for (const job of ["collect", "skip"])
      await run(lead, job, 0, "normal", start, exposed);
    if (lead === 76 && !normalOnly) {
      for (const delay of [100, 250, 500])
        for (const job of ["collect", "skip"])
          await run(lead, job, delay, "delayed", start, null);
      for (const scenario of ["pending", "before", "after"])
        await run(lead, "collect", 0, scenario, start, null);
    }
  }
} finally {
  host.close();
}
