import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { openLandingDemo } from "./directed-landings.ts";
import { staticStarts, movingStarts } from "./landing-starts.ts";

const root = "run/watch-1-1/directed-landings";
mkdirSync(root, { recursive: true });
const out = mkdtempSync(join(root, "bench-"));
async function trial(spec, i) {
  const d = await openLandingDemo(spec);
  try {
    const initial = await d.view(),
      results = [];
    const other = initial.targets.filter(
      (t) => t.surface.key !== initial.origin.key,
    );
    for (const t of initial.targets) {
      const v = await d.reset(i % 2 === 0, i % 3 !== 0);
      const target = v.targets.find((a) => a.surface.key === t.surface.key);
      assert.ok(target);
      const e = await d.execute(target.id, v);
      assert.equal(e.observed.key, t.surface.key);
      results.push({
        id: target.id,
        key: t.surface.key,
        frames: e.frames,
        actual: e.observed,
      });
    }
    let wait;
    if (initial.origin.kind === "deck") {
      const v = await d.reset(),
        e = await d.execute("wait", v);
      assert.equal(e.frames, 15);
      assert.ok(e.inputs.every((m) => m === 0));
      wait = e.outcome;
    }
    const pair =
      other.length >= 2 &&
      (spec.course !== "1-4" ||
        initial.origin.kind === "deck" ||
        other.some((t) => t.surface.kind === "deck"));
    return {
      spec,
      hash: initial.hash,
      origin: initial.origin,
      menu: initial.orders,
      unresolved: initial.unresolved,
      planMs: initial.planMs,
      graph: initial.graph,
      probes: initial.attempts,
      pair,
      results,
      wait,
    };
  } finally {
    d.close();
  }
}
async function suite(label, starts, gate) {
  const rows = [];
  for (const [i, spec] of starts.entries()) {
    try {
      rows.push(await trial(spec, i));
    } catch (e) {
      rows.push({ spec, pair: false, error: String(e) });
    }
    console.log(
      label,
      i + 1,
      rows.at(-1).pair,
      rows.at(-1).results?.length,
      rows.at(-1).error ?? "",
    );
    writeFileSync(join(out, label + ".json"), JSON.stringify(rows, null, 2));
  }
  const passed = rows.filter((r) => r.pair).length;
  console.log(label, passed, "/", starts.length, out);
  if (
    passed < gate ||
    rows.some((r) => r.error) ||
    new Set(rows.map((r) => r.hash)).size !== starts.length
  )
    process.exitCode = 1;
}
function* comparisonRecipes() {
  for (const direction of [64, 128])
    for (const runup of [2, 9, 17])
      for (const hold of [3, 10, 24, 40])
        for (const drive of [9, 22, 80])
          yield { direction, runup, hold, drive };
}
if (process.argv.includes("--audit")) {
  const rows = [];
  for (const spec of [staticStarts[0], movingStarts[0], movingStarts[5]]) {
    const menus = [];
    for (const recipes of [undefined, comparisonRecipes]) {
      const d = await openLandingDemo(spec, { recipes });
      try {
        const v = await d.view();
        menus.push({
          hash: v.hash,
          attempts: v.attempts,
          targets: v.targets.map((t) => t.surface.key),
        });
      } finally {
        d.close();
      }
    }
    assert.equal(menus[0].hash, menus[1].hash);
    const additional = menus[1].targets.filter(
      (k) => !menus[0].targets.includes(k),
    );
    rows.push({ spec, menus, additional });
    console.log(spec, additional);
    writeFileSync(join(out, "audit.json"), JSON.stringify(rows, null, 2));
  }
  console.log(out);
} else
  await Promise.all([
    suite("static", staticStarts, 18),
    suite("moving", movingStarts, 8),
  ]);
