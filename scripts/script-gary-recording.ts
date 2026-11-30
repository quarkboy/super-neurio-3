import assert from "node:assert/strict";
import {
  copyFileSync,
  mkdtempSync,
  readFileSync,
  writeFileSync,
} from "node:fs";
import { join, resolve } from "node:path";
import { openScriptSession } from "./script-session.ts";
const [session, mode] = process.argv.slice(2);
if (mode && mode !== "--simulate-lookahead")
  throw Error("Unknown recording mode");
const rows = (name) =>
  readFileSync(join(session, name), "utf8")
    .trim()
    .split("\n")
    .map((s) => JSON.parse(s));
const events = rows("gary.jsonl");
assert.equal(events.at(-1).kind, "end");
const page = readFileSync(join(session, "replay.html"), "utf8");
const match = /const nodes=(\[.*?\]);\s*const el=/s.exec(page);
assert.ok(match, "Missing recorded frame data");
const nodes = JSON.parse(match[1]),
  scenes = {};
const turns = rows("turns.jsonl");
for (const row of turns)
  if (row.event === "script" || row.event === "start")
    scenes[row.checkpoint] = row.scene;
// Re-cut an older, sequential session using its real SDK response durations.
// Run the original inputs uncapped locally to measure processing and verify
// every checkpoint before using that duration on the reconstructed clock.
if (mode) {
  if (events.some((e) => e.viewerStartMs !== undefined))
    throw Error("Session already contains viewer timing");
  const start = turns.find((t) => t.event === "start");
  const game = await openScriptSession({ ...start, deferReplay: true });
  let ready = 0,
    tail = 0;
  try {
    for (const e of events) {
      if (e.kind === "end") {
        e.viewerStartMs = Math.max(ready, tail);
        break;
      }
      assert.ok(Number.isFinite(e.ms) && e.ms >= 0);
      e.askedMs = ready;
      e.receivedMs = ready + e.ms;
      const before = game.view();
      const began = performance.now();
      if (e.kind === "script") {
        const result = await game.submit(before.turn, e.source);
        assert.ok(result.ok);
        assert.equal(result.checkpoint, e.checkpoint);
        assert.equal(result.elapsed, e.frame);
      } else if (e.kind === "rewind") {
        const result = await game.rewind(e.checkpoint);
        assert.equal(result.elapsed, e.frame);
      }
      ready = e.receivedMs + performance.now() - began;
      e.viewerStartMs = Math.max(
        tail,
        e.kind === "rewind" ? e.receivedMs : ready,
      );
      if (e.kind === "script") {
        e.simMs = ready - e.receivedMs;
        tail = e.viewerStartMs + ((e.frame - before.elapsed) * 1000) / 60.0988;
      } else tail = Math.max(e.viewerStartMs, ready);
      e.viewerEndMs = tail;
    }
    const hashes = (rows) =>
      rows
        .filter((t) => t.event === "start" || t.event === "script")
        .map((t) => t.hash);
    const reproduced = readFileSync(join(game.dir, "turns.jsonl"), "utf8")
      .trim()
      .split("\n")
      .map((line) => JSON.parse(line));
    assert.deepEqual(hashes(reproduced), hashes(turns));
  } finally {
    game.close();
  }
}
const html = readFileSync(
  new URL("../web/gary-script-live.html", import.meta.url),
  "utf8",
)
  .replaceAll("World 1-1", "World " + (events.at(-1).stage ?? "1-1"))
  .replace('href="/attempts"', 'href="branches.html"')
  .replace("/*RECORDING*/null", () =>
    JSON.stringify({ nodes, events, scenes, simulated: !!mode }).replaceAll(
      "<",
      "\\u003c",
    ),
  );
const dir = mkdtempSync(join(resolve(session), "gary-recording-"));
writeFileSync(join(dir, "index.html"), html);
copyFileSync(join(session, "replay.html"), join(dir, "branches.html"));
console.log(dir);
