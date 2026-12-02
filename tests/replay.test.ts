import { hostPath } from "../service/host-path.ts";
import test from "node:test";
import assert from "node:assert/strict";
import { spawn, spawnSync } from "node:child_process";
import { once } from "node:events";
import { mkdtempSync, readFileSync, writeFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createInterface } from "node:readline";
import { setTimeout as sleep } from "node:timers/promises";
import { findRom } from "../service/rom.ts";

const host = hostPath();
const hold = (mask, frames) => ({ mask, frames });
const gate = (at, frames) => ({
  ...hold(130, frames),
  gate: { lo: 0x90, hi: 0x75, at },
});
const records = (path) =>
  readFileSync(path, "utf8")
    .trimEnd()
    .split("\n")
    .map((s) => JSON.parse(s));

async function recordLive(path, headless = false) {
  // Exercise SDL video and audio on CI without opening a user-facing window.
  const p = spawn(
    host,
    [findRom(), ...(headless ? ["--headless"] : []), "--record", path],
    {
      env: {
        ...process.env,
        SDL_VIDEODRIVER: "dummy",
        SDL_AUDIODRIVER: "dummy",
      },
      stdio: ["pipe", "pipe", "inherit"],
    },
  );
  const closed = once(p, "close");
  const timeout = setTimeout(() => p.kill(), 12000);
  const send = (...commands) =>
    p.stdin.write(commands.map((c) => JSON.stringify(c) + "\n").join(""));
  const lines = createInterface({ input: p.stdout });
  let stage = "boot",
    until = 0,
    priorTimeline;
  try {
    for await (const line of lines) {
      const pkt = JSON.parse(line);
      if (pkt.error) assert.fail(pkt.error);
      if (!pkt.ram) continue;
      if (stage === "boot") {
        send({ op: "pause" }, { op: "load", slot: "world1" });
        stage = "loaded";
      } else if (stage === "loaded" && pkt.timeline === 1) {
        priorTimeline = pkt.timeline;
        send(
          { op: "play" },
          {
            op: "input",
            timeline: priorTimeline,
            decision: 1,
            steps: [gate(72, 50), hold(131, 18), hold(130, 10)],
          },
        );
        stage = "jump";
      } else if (stage === "jump" && pkt.mask === 131) {
        send(
          { op: "input", decision: 2, steps: [hold(66, 90)] },
          { op: "input", decision: 3, until: 0, steps: [hold(8, 30)] },
        );
        stage = "interrupt";
      } else if (stage === "interrupt" && pkt.mask === 66) {
        send({ op: "pause" });
        stage = "paused";
      } else if (stage === "paused" && !pkt.playing) {
        await sleep(100);
        send(
          { op: "play" },
          {
            op: "input",
            timeline: priorTimeline,
            decision: 4,
            steps: [hold(66, 60)],
          },
          { op: "load", slot: "world1" },
          {
            op: "input",
            timeline: priorTimeline,
            decision: 5,
            steps: [hold(8, 30)],
          },
        );
        stage = "reload";
        until = pkt.frame + 8;
      } else if (
        stage === "reload" &&
        pkt.timeline === 2 &&
        pkt.frame >= until
      ) {
        assert.equal(pkt.mask, 0);
        send({
          op: "input",
          timeline: 2,
          decision: 6,
          steps: [gate(64000, 3), hold(1, 20)],
        });
        stage = "timeout";
        until = pkt.frame + 12;
      } else if (stage === "timeout" && pkt.frame >= until) {
        assert.equal(pkt.mask, 0);
        p.stdin.end('{"op":"quit"}\n');
        stage = "done";
      }
    }
    const [code] = await closed;
    assert.equal(code, 0);
    assert.equal(stage, "done");
  } finally {
    clearTimeout(timeout);
    if (p.exitCode === null && p.signalCode === null) p.kill();
  }
}

// Use the normal batch command interface independently of the replay verifier.
function batchCommands(trace) {
  const commands = [{ op: "play" }];
  let count = 0;
  function flush() {
    if (count) {
      commands.push({ op: "step", frames: count });
      count = 0;
    }
  }
  for (const entry of trace) {
    if (entry.type === "frame") {
      count++;
      continue;
    }
    flush();
    if (entry.type === "control") commands.push(entry.command);
    if (entry.type === "load") commands.push({ op: "load", slot: "world1" });
  }
  commands.push({ op: "quit" });
  return commands.map((c) => JSON.stringify(c) + "\n").join("");
}

test("SDL and batch share gated inputs, cancellation, deadlines and frame-exact replay", async (t) => {
  const dir = mkdtempSync(join(tmpdir(), "mario-replay-"));
  t.after(() => rmSync(dir, { force: true, recursive: true }));
  const live = join(dir, "live.jsonl"),
    batch = join(dir, "batch.jsonl");
  await recordLive(live);
  const trace = records(live),
    frames = trace.filter((e) => e.type === "frame");
  const took = frames
    .filter((e) => e.result.decision !== null)
    .map((e) => e.result.decision);
  // stdin commands are ordered but may span two real-time frame boundaries.
  assert.deepEqual(
    took.filter((id) => id !== 4),
    [1, 2, 6],
  );
  assert.ok(
    frames.every(
      (e) =>
        e.timeline !== 2 || (e.result.decision !== 4 && e.result.mask !== 66),
    ),
  );
  assert.deepEqual(
    trace
      .filter((e) => e.type === "control" && !e.accepted)
      .map((e) => e.command.decision),
    [3, 5],
  );
  const timer = frames.findIndex((e) => e.result.decision === 6);
  assert.deepEqual(
    frames.slice(timer, timer + 5).map((e) => e.result.mask),
    [130, 130, 130, 0, 0],
  );
  const paused = trace.findLastIndex(
    (e) => e.type === "control" && e.command.op === "pause",
  );
  assert.equal(trace[paused + 1].command.op, "play");
  assert.equal(trace[paused + 1].frame, trace[paused].frame);

  const rom = findRom();
  const run = spawnSync(host, [rom, "--batch", "--record", batch], {
    input: batchCommands(trace),
    stdio: ["pipe", "ignore", "pipe"],
    encoding: "utf8",
  });
  assert.equal(run.status, 0, run.stderr);
  assert.deepEqual(
    records(batch).filter((e) => e.type === "frame"),
    frames,
  );

  for (let i = 0; i < 10; i++) {
    const check = spawnSync(host, [rom, "--replay", live], {
      encoding: "utf8",
    });
    assert.equal(check.status, 0, check.stderr);
    assert.equal(JSON.parse(check.stdout).verified_frames, frames.length);
  }
  const altered = join(dir, "altered.jsonl");
  const changed = frames.find((e) => e.result.decision === 1);
  changed.result.mask ^= 1;
  writeFileSync(altered, trace.map((e) => JSON.stringify(e)).join("\n") + "\n");
  const bad = spawnSync(host, [rom, "--replay", altered], { encoding: "utf8" });
  assert.notEqual(bad.status, 0);
  assert.match(
    bad.stderr,
    new RegExp("diverged at frame " + changed.frame + "[,]"),
  );
  writeFileSync(
    altered,
    readFileSync(live, "utf8").trimEnd().split("\n").slice(0, -1).join("\n") +
      "\n",
  );
  const truncated = spawnSync(host, [rom, "--replay", altered], {
    encoding: "utf8",
  });
  assert.notEqual(truncated.status, 0);
  assert.match(truncated.stderr, /Trace incomplete/);
  const last = frames.at(-1);
  const prefix = spawnSync(
    host,
    [rom, "--replay", altered, "--through", last.timeline + ":" + last.frame],
    { encoding: "utf8" },
  );
  assert.equal(prefix.status, 0, prefix.stderr);
  assert.equal(JSON.parse(prefix.stdout).verified_frames, frames.length);
});

test("paced headless session also replays without SDL", async (t) => {
  const dir = mkdtempSync(join(tmpdir(), "mario-headless-"));
  t.after(() => rmSync(dir, { force: true, recursive: true }));
  const path = join(dir, "headless.jsonl");
  await recordLive(path, true);
  const check = spawnSync(host, [findRom(), "--replay", path], {
    encoding: "utf8",
  });
  assert.equal(check.status, 0, check.stderr);
  const frames = records(path).filter((e) => e.type === "frame");
  assert.ok(frames.some((e) => e.result.mask === 131));
  assert.equal(JSON.parse(check.stdout).verified_frames, frames.length);
});
