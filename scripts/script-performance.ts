// Export one verified, uninterrupted performance from a branched full-course session.
import { hostPath } from "../service/host-path.ts";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import {
  copyFileSync,
  mkdtempSync,
  readFileSync,
  statSync,
  unlinkSync,
  writeFileSync,
} from "node:fs";
import { join, resolve } from "node:path";
import { compileScript, buttonNames } from "../service/button-script.ts";
import { findRom } from "../service/rom.ts";
import { courseCleared } from "./script-starts.ts";

const [session] = process.argv.slice(2);
if (!session) throw Error("Supply a completed script session directory.");
const records = (path) =>
  readFileSync(path, "utf8")
    .trimEnd()
    .split("\n")
    .map((line) => JSON.parse(line));
const journal = records(join(session, "turns.jsonl"));
const root = journal[0],
  scripts = journal.filter((r) => r.event === "script");
assert.ok(["course", "course-1-2"].includes(root.encounter));
const stage = root.encounter === "course" ? "1-1" : "1-2";
const winner = scripts.findLast(
  (r) => r.outcome === "Goal card retained on cleared " + stage + " map panel",
);
const firstFrame = scripts[0].trace[0];
assert.ok(
  winner &&
    courseCleared(
      root.encounter,
      winner.finalEvidence,
      root.entrance ?? {
        lives: firstFrame.lives,
        firstCard: firstFrame.card,
        panelColumn: firstFrame.panel,
      },
      winner.awarded,
    ),
  "Missing verified map return",
);
const byId = new Map(scripts.map((r) => [r.checkpoint, r]));
const path = [];
for (let id = winner.checkpoint; id; ) {
  const node = byId.get(id);
  assert.ok(node && node.parent < id, "Broken branch");
  path.unshift(node);
  id = node.parent;
}
const original = records(join(session, "session.trace.jsonl"));
assert.equal(original.at(-1).type, "end", "Close the session before exporting");
const indexFrames = (rows) =>
  new Map(rows.filter((r) => r.type === "frame").map((r) => [r.frame, r]));
const segments = new Map([[0, indexFrames(original)]]);
const entranceIndex = original.findIndex(
  (r) => r.type === "frame" && r.frame === root.nativeFrame && r.timeline === 0,
);
assert.ok(entranceIndex >= 0);
const outputTrace = original.slice(0, entranceIndex + 1);
const turns = [];
let position = root.nativeFrame;
for (const node of path) {
  const recording = node.recording ?? 0;
  if (!segments.has(recording)) {
    const rows = records(join(session, `session-${recording}.trace.jsonl`));
    assert.equal(rows.at(-1).type, "end");
    segments.set(recording, indexFrames(rows));
  }
  const originalFrames = segments.get(recording);
  const compiled = compileScript(node.source, root.forgiving);
  assert.equal(compiled.canonical, node.canonical);
  assert.ok(node.playerFrames > 0 && node.playerFrames <= compiled.frames);
  const steps = compiled.steps.map((step) => ({
    ...step,
    code: step.canonical,
  }));
  const requested = steps.flatMap((s) => Array(s.frames).fill(s.mask));
  assert.deepEqual(
    node.masks.slice(0, node.playerFrames),
    requested.slice(0, node.playerFrames),
  );
  const neutral = node.masks.length - node.playerFrames;
  assert.ok(neutral === 0 || node === winner);
  if (neutral)
    steps.push({
      line: null,
      mask: 0,
      frames: neutral,
      code: "Map return · controller released",
    });
  const turn = {
    checkpoint: node.checkpoint,
    start: position - root.nativeFrame,
    source: node.source,
    lines: [],
  };
  let offset = 0;
  for (const step of steps) {
    const count =
      step.line === null
        ? neutral
        : Math.min(step.frames, node.playerFrames - offset);
    if (count <= 0) continue;
    outputTrace.push({
      type: "control",
      frame: position,
      timeline: 0,
      command: { op: "raw_hold", mask: step.mask, frames: count },
      accepted: true,
    });
    turn.lines.push({
      start: position - root.nativeFrame,
      frames: count,
      line: step.line,
      buttons: buttonNames(step.mask),
    });
    for (let i = 0; i < count; i++) {
      const reference = originalFrames.get(node.beforeFrame + offset + 1);
      assert.equal(reference?.timeline, node.timeline);
      assert.equal(reference.result.mask, step.mask);
      assert.equal(node.masks[offset], step.mask);
      outputTrace.push({
        type: "frame",
        frame: ++position,
        timeline: 0,
        result: reference.result,
      });
      offset++;
    }
  }
  assert.equal(offset, node.masks.length);
  assert.equal(position - root.nativeFrame, node.elapsed);
  turns.push(turn);
}
outputTrace.push({ type: "end", frame: position, timeline: 0 });
const dir = mkdtempSync(join(resolve(session), "performance-"));
const trace = join(dir, "winning.trace.jsonl");
writeFileSync(
  trace,
  outputTrace.map((r) => JSON.stringify(r)).join("\n") + "\n",
);
const run = (exe, args) => {
  const r = spawnSync(exe, args, { stdio: "inherit" });
  if (r.error) throw r.error;
  if (r.status !== 0) throw Error(exe + " exited " + r.status);
};
const raw = join(dir, "frames.rgba"),
  pcm = join(dir, "audio.f32le");
const fps = "150247/2500"; // Host clock, 60.0988 frames/s.
try {
  run(hostPath(), [
    findRom(),
    "--replay",
    trace,
    "--capture-dir",
    dir,
    "--capture-from",
    String(root.nativeFrame),
  ]);
  assert.equal(statSync(raw).size, winner.elapsed * 256 * 240 * 4);
  assert.ok(
    Math.abs(statSync(pcm).size / 4 / 44100 - winner.elapsed / 60.0988) < 0.1,
    "Audio duration mismatch",
  );
  run("ffmpeg", [
    "-hide_banner",
    "-loglevel",
    "error",
    "-f",
    "rawvideo",
    "-pixel_format",
    "rgba",
    "-video_size",
    "256x240",
    "-framerate",
    fps,
    "-i",
    raw,
    "-f",
    "f32le",
    "-ar",
    "44100",
    "-ac",
    "1",
    "-i",
    pcm,
    "-vf",
    "scale=512:480:flags=neighbor,setsar=5/4",
    "-c:v",
    "libx264",
    "-preset",
    "fast",
    "-crf",
    "16",
    "-pix_fmt",
    "yuv420p",
    "-c:a",
    "aac",
    "-b:a",
    "128k",
    "-movflags",
    "+faststart",
    join(dir, "world-" + stage + ".mp4"),
  ]);
} finally {
  for (const f of [raw, pcm])
    try {
      unlinkSync(f);
    } catch (e) {
      if (e.code !== "ENOENT") throw e;
    }
}
const data = {
  frames: winner.elapsed,
  fps: 60.0988,
  entranceFrame: root.nativeFrame,
  cardFrame: turns.at(-1).start + winner.playerFrames,
  turns,
  card:
    stage === "1-1"
      ? winner.finalEvidence.firstCard
      : winner.finalEvidence.secondCard,
};
const template = readFileSync(
  new URL("../web/script-performance.html", import.meta.url),
  "utf8",
);
writeFileSync(
  join(dir, "index.html"),
  template
    .replaceAll("{STAGE}", stage)
    .replace("/*TIMING*/", () =>
      JSON.stringify(data).replaceAll("<", "\\u003c"),
    ),
);
copyFileSync(join(session, "replay.html"), join(dir, "branches.html"));
console.log(
  JSON.stringify({
    dir,
    frames: data.frames,
    cardFrame: data.cardFrame,
    entranceFrame: root.nativeFrame,
    accepted: path.length,
    attempts: scripts.length,
    rewinds: journal.filter((r) => r.event === "rewind").length,
  }),
);
