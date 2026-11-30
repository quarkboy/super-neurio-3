import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { openLandingDemo } from "./directed-landings.ts";
import { staticStarts, movingStarts } from "./landing-starts.ts";

// Run sequentially so the two planners do not compete for CPU.
// Time the actual view request, including emulator IPC.
const root = "run/watch-1-1/directed-landings";
mkdirSync(root, { recursive: true });
const out = mkdtempSync(join(root, "speed-"));
const rows = [];

async function measure(spec, useGraph) {
  const demo = await openLandingDemo(spec, { useGraph });
  try {
    const start = performance.now();
    const view = await demo.view();
    const ms = performance.now() - start;
    const targets = view.targets.map((t) => t.surface.key).sort();
    if (useGraph) {
      for (const key of targets) {
        const fresh = await demo.reset();
        const choice = fresh.targets.find((t) => t.surface.key === key);
        const landing = await demo.execute(choice.id, fresh);
        assert.equal(landing.observed.key, key);
      }
    }
    return { ms, hash: view.hash, targets, probes: view.attempts, graph: view.graph };
  } finally {
    demo.close();
  }
}

for (const [i, spec] of [...staticStarts, ...movingStarts].entries()) {
  const row = { spec };
  for (const useGraph of i % 2 === 0 ? [false, true] : [true, false]) {
    row[useGraph ? "preloaded" : "original"] = await measure(spec, useGraph);
  }
  assert.equal(row.preloaded.hash, row.original.hash);
  row.missing = row.original.targets.filter((k) => !row.preloaded.targets.includes(k));
  row.extra = row.preloaded.targets.filter((k) => !row.original.targets.includes(k));
  rows.push(row);
  writeFileSync(join(out, "results.json"), JSON.stringify(rows, null, 2));
  console.log(spec.course, i, Math.round(row.original.ms), Math.round(row.preloaded.ms),
    row.preloaded.probes, row.missing, row.extra);
}
console.log(out);
if (rows.some((r) => r.missing.length || r.extra.length)) process.exitCode = 1;
