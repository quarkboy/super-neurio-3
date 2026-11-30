import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { CampaignWitness, replayStage, runTrial } from "../scripts/campaign-trial.ts";
import { prepareEntrances } from "../scripts/campaign-entrances.ts";
import { openEncounterHost } from "../scripts/encounter-host.ts";
import { stages, transitPairs } from "../scripts/campaign-stages.ts";

test("fresh Giant Land map setup reproduces the autonomous 4-6 clear", async () => {
  const dir = mkdtempSync(join(tmpdir(), "campaign-replay-")), host = await openEncounterHost(dir);
  try {
    const result = JSON.parse(readFileSync(new URL("./data/campaign-4-6.json", import.meta.url), "utf8"));
    const s = stages.find(s => s.id === result.id)!;
    const errors = await prepareEntrances(dir, [s]);
    assert.deepEqual([...errors], []);
    await replayStage(host, s, join(dir, "entrances", s.id + ".state"), result);
  } finally {
    host.close();
    rmSync(dir, { recursive: true, force: true });
  }
});

test("campaign coverage includes every numbered course and both directions of each transit", () => {
  assert.equal(new Set(stages.map(s => s.id)).size, stages.length);
  for (const [i, count] of [6,5,9,6,9,10,9,2].entries()) {
    const numbers = stages.filter(s => s.world === i+1 && /^\d-\d+$/.test(s.id));
    assert.equal(numbers.length, count);
    for (let n = 1; n <= count; n++) assert.ok(numbers.some(s => s.id === (i+1) + "-" + n));
  }
  const pairs = transitPairs.flat();
  assert.equal(new Set(pairs).size, pairs.length);
  assert.deepEqual(new Set(pairs), new Set(stages.filter(s => s.category === "transit" ||
    s.id.includes("tower-")).map(s => s.id)));
});

test("a card clear binds the award, playable map, changed tile and bit to the original map page", () => {
  const s = stages.find(s => s.id === "6-10")!;
  const r = Buffer.alloc(0x800), c = Buffer.alloc(0x2000);
  const packet = () => ({ ram: r.toString("base64"), cart: c.toString("base64") });
  r[0x727] = s.world - 1; r[0x736] = 4; r[0x70a] = s.tileset;
  const w = new CampaignWitness(s, packet());
  c[0x1974] = 128; c[0x1d9c] = 3;
  assert.equal(w.observe(packet()), "");
  r[0x70a] = 0; r[0x100] = 192; r[0x729] = 13; r[0x79] = s.col * 16 & 255; r[0x75] = s.y;
  c[0x1d00+s.col] = w.bit;
  assert.equal(w.observe(packet()), "");
  r[0x77] = s.col >> 4;
  const cell = r[0x77]*432 + 0x100 + s.y - 16 + (s.col & 15);
  c[cell] = s.tile;
  assert.equal(w.observe(packet()), "");
  c[cell] = 0;
  assert.equal(w.observe(packet()), "card and cleared panel");
  r[0x736]--;
  assert.equal(w.observe(packet()), "");
});

test("a travel pipe must return through its paired map location", () => {
  const [a,b] = transitPairs[0].map(id => stages.find(s => s.id === id)!);
  const r = Buffer.alloc(0x800), c = Buffer.alloc(0x2000);
  const p = () => ({ ram: r.toString("base64"), cart: c.toString("base64") });
  r[0x727] = a.world-1; r[0x736] = 4; r[0x70a] = 14;
  const w = new CampaignWitness(a,p());
  r[0x70a] = 0; r[0x729] = 13; r[0x100] = 192;
  r[0x75] = a.y; r[0x79] = a.col*16 & 255; r[0x77] = a.col >> 4;
  assert.equal(w.observe(p()), "");
  r[0x75] = b.y; r[0x79] = b.col*16 & 255; r[0x77] = b.col >> 4;
  assert.equal(w.observe(p()), "paired map exit");
});

test("the explorer traverses both Desert Land pipe directions and emerges before planning a Dark Land return", async () => {
  const dir = mkdtempSync(join(tmpdir(), "campaign-transit-"));
  try {
    const routes = [...transitPairs[0], "8-pipe-26-48"].map(id => stages.find(s => s.id === id)!);
    assert.deepEqual([...await prepareEntrances(dir, routes)], []);
    for (const stage of routes) {
      const result = await runTrial(stage, join(dir, "entrances", stage.id + ".state"), 32, 96);
      assert.equal(result.status, "verified", stage.id + " " + result.reason);
      assert.equal(result.reason, "paired map exit");
      if (stage.world === 8) assert.ok(result.decisions[0].frame > 0);
    }
  } finally { rmSync(dir, { recursive: true, force: true }); }
});
