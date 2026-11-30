import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { openGoombaDemo } from "./directed-goomba.ts";
import { heldOut } from "./goomba-starts.ts";

const root = "run/watch-1-1/directed-goomba";
mkdirSync(root, { recursive: true });
const archive = mkdtempSync(join(root, "bench-")),
  rows = [];
for (const start of heldOut) {
  const demo = await openGoombaDemo(start);
  try {
    const row = {
      initial: demo.initial,
      scene: demo.view().scene,
      stomp: await demo.execute("stomp"),
      spare: await demo.execute("spare"),
      hopping: await demo.execute("hopping"),
    };
    rows.push(row);
    writeFileSync(join(archive, "results.json"), JSON.stringify(rows, null, 2));
    console.log(
      start.id,
      row.stomp.outcome,
      row.spare.outcome,
      row.hopping.outcome,
    );
  } finally {
    demo.close();
  }
}
assert.equal(new Set(rows.map((r) => r.initial.digest)).size, heldOut.length);
const pairs = rows.filter(
  (r) => r.stomp.outcome === "stomp" && r.spare.outcome === "spare",
).length;
console.log("Matched pairs", pairs, "/", rows.length, archive);
if (pairs < 18) process.exitCode = 1;
