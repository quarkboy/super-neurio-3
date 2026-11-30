import { createReadStream, readFileSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { pathToFileURL } from "node:url";

type Trial = {
  kind: string, move_index: number, index: number | null, frames: number,
  clock_ms: number, elapsed_ms: number, slowest_frame: number, slowest_frame_ms: number,
};
type TimedTrial = Trial & {batch: number, group: string, host: string};
type Prefix = Map<number, Prefix>;

// Each batch starts from one NES state. Equal executed prefixes under the
// same seed lead to the same state even when two moves stop at different times.
function movePrefixes(row) {
  const tree = row.profile?.prefix_tree;
  if (tree) return {frames:tree.logical_frames, sharedFrames:tree.logical_frames-tree.emulated_frames};
  const seeds = new Map<number | null, Prefix>();
  let frames = 0, distinctFrames = 0;
  for (const trial of row.simulations) {
    if (trial.kind !== "move") continue;
    let node = seeds.get(trial.index);
    if (!node) { node = new Map(); seeds.set(trial.index, node); }
    const masks = row.moves[trial.move_index].masks;
    if (trial.frames > masks.length) throw Error("Missing executed move inputs");
    for (let i = 0; i < trial.frames; i++) {
      const mask = masks[i];
      let child = node.get(mask);
      if (!child) {
        child = new Map();
        node.set(mask, child);
        distinctFrames++;
      }
      node = child;
    }
    frames += trial.frames;
  }
  return {frames, sharedFrames: frames - distinctFrames};
}

type Counts = { trials: number, frames: number, clockMs: number, elapsedMs: number, timings: number[] };

// A live preview can see the current writer's last, incomplete line.
async function* completeLines(file: string) {
  let tail = "";
  for await (const chunk of createReadStream(file, {encoding:"utf8"})) {
    const lines = (tail + chunk).split("\n");
    tail = lines.pop()!;
    yield* lines;
  }
}

export async function summarizeEmulatorProfile(directory: string, turns: number) {
  const decisions = Array.from({length: turns}, (_, i) => ({
    turn: i + 1, trials: 0, frames: 0, escapeJumps: 0, cacheHits: 0, sharedFrames:0, prefixSegments:0,
    batchWallMs: 0, candidateMs: 0, continuationMs: 0, slowest: null as TimedTrial | null,
  }));
  const counts: Record<string, Counts> = {};
  const requests: Record<string, {count:number, wallMs:number, nativeMs:number, frames:number, stepClockMs:number}> = {};
  const phases: Record<string, number> = {};
  const movePrefixWork: Record<string, {frames:number, sharedFrames:number}> = {};
  const phaseLines = readFileSync(join(directory,"phase-timings.jsonl"),"utf8").trimEnd().split("\n");
  for (const line of phaseLines.slice(0, turns)) {
    const row = JSON.parse(line);
    for (const [phase, ms] of Object.entries<number>(row.phases)) phases[phase] = (phases[phase] ?? 0) + ms;
  }
  const lines = completeLines(join(directory,"emulator-trace.jsonl"));
  for await (const line of lines) {
    if (!line) continue;
    const row = JSON.parse(line);
    if (row.turn > turns) break;
    const d = decisions[row.turn - 1];
    if (!d) continue;
    const key = [row.group,row.host,row.op].join("/");
    const req = requests[key] ??= {count:0, wallMs:0, nativeMs:0, frames:0, stepClockMs:0};
    req.count++;
    req.wallMs += row.wallMs;
    req.frames += row.frames ?? 0;
    req.stepClockMs += row.clock_ms ?? 0;
    if (!row.profile) continue;
    const prefixes = movePrefixes(row);
    if (prefixes.frames) {
      const work = movePrefixWork[row.group] ??= {frames:0, sharedFrames:0};
      work.frames += prefixes.frames;
      work.sharedFrames += prefixes.sharedFrames;
    }
    req.nativeMs += row.profile.native_ms;
    d.batchWallMs += row.wallMs;
    if (row.group === "candidates") d.candidateMs += row.wallMs;
    if (row.group === "continuations") d.continuationMs += row.wallMs;
    d.cacheHits += row.profile.reused_endpoints;
    if (row.profile.prefix_tree) {
      d.trials += row.profile.prefix_tree.trajectories;
      d.sharedFrames += prefixes.sharedFrames;
    }
    for (const s of row.simulations) {
      const c = counts[s.kind] ??= {trials:0, frames:0, clockMs:0, elapsedMs:0, timings:[]};
      c.trials++;
      c.frames += s.frames;
      c.clockMs += s.clock_ms;
      c.elapsedMs += s.elapsed_ms;
      c.timings.push(s.elapsed_ms);
      if (s.kind === "move_prefix") d.prefixSegments++;
      else d.trials++;
      d.frames += s.frames;
      if (s.kind === "escape") d.escapeJumps++;
      if (!d.slowest || s.elapsed_ms > d.slowest.elapsed_ms) {
        d.slowest = {batch:row.batch, group:row.group, host:row.host, ...s};
      }
    }
  }
  const kinds = Object.fromEntries(Object.entries(counts).map(([kind, {timings, ...c}]) => {
    timings.sort((a,b) => a-b);
    const n = timings.length;
    return [kind, {...c, meanMs:c.elapsedMs/n,
      medianMs:(timings[(n-1)>>1] + timings[n>>1])/2,
      p90Ms:timings[Math.ceil(0.9*n)-1], maxMs:timings[n-1]}];
  }));
  return {turns, phases, requests, kinds, movePrefixWork, decisions};
}

if (process.argv[1] && pathToFileURL(resolve(process.argv[1])).href === import.meta.url) {
  const dir = process.argv[2];
  const turns = JSON.parse(readFileSync(join(dir,"result.json"),"utf8")).turns;
  const report = await summarizeEmulatorProfile(dir, turns);
  writeFileSync(join(dir,"emulator-summary.json"), JSON.stringify(report,null,2));
}
