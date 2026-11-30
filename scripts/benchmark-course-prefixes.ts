import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { copyFileSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { openEncounterHost } from "./encounter-host.ts";
import { applyMasks } from "./search-stage.ts";

// Linux process CPU includes all emulator workers. The timed pair uses the
// same paused state, independent of Gary or the route search's wall deadline.
const [archive, requested = "1,8,14,15,18,24,31,48"] = process.argv.slice(2);
const turns = new Set(requested.split(",").map(Number));
const lines = name => readFileSync(join(archive,name),"utf8").trimEnd().split("\n").map(s=>JSON.parse(s));
const history = lines("turns.jsonl");
assert.ok(turns.size && [...turns].every(n => Number.isInteger(n) && n >= 1 && n <= history.length));
const trace = lines("emulator-trace.jsonl").filter(r=>turns.has(r.turn));
const hash = p => createHash("sha256").update(p.ram).update(p.cart).digest("hex");
const out = mkdtempSync("run/prefix-workers-");
const work = mkdtempSync(join(tmpdir(),"prefix-workers-"));
const hz = Number(execFileSync("getconf",["CLK_TCK"],{encoding:"utf8"}));
const results = [];
let host;
function cpuMs() {
  const fields = readFileSync("/proc/"+host.pid+"/stat","utf8").split(") ")[1].split(" ");
  return (Number(fields[11])+Number(fields[12]))*1000/hz;
}
function moveFrames(trials) {
  const counts = new Map<string, {move:number,seed:number|null,frames:number}>();
  for (const s of trials) {
    if (s.kind !== "move" && s.kind !== "move_prefix") continue;
    for (const move of s.prefix?.move_indices ?? [s.move_index]) {
      const key = JSON.stringify([move,s.index]);
      const item = counts.get(key) ?? {move,seed:s.index,frames:0};
      item.frames += s.frames;
      counts.set(key,item);
    }
  }
  return [...counts.values()].sort((a,b)=>a.move-b.move || Number(a.seed)-Number(b.seed));
}
try {
  mkdirSync(join(work,"run"));
  copyFileSync(join(archive,"entrance.state"),join(work,"run/world1.state"));
  host = await openEncounterHost(work);
  let p = await host.next({op:"load",slot:"world1"});
  for (const row of history.slice(0,Math.max(...turns))) {
    assert.equal(hash(p),row.startHash);
    if (turns.has(row.turn)) {
      const records = trace.filter(r=>r.turn===row.turn);
      const route = records.filter(r=>r.group==="route");
      const root = route.findIndex(r=>r.op==="probe_course");
      // Only the first expansion from the copied live root can be reconstructed
      // without the explorer's queue of internal save states.
      const batches = records.filter(r=>r.group==="candidates" && r.op==="probe_course");
      if (root>=0 && route[0].op==="save" && route[0].host==="live" &&
          route.slice(0,root).every(r=>["save","load"].includes(r.op))) batches.push(route[root]);
      for (const b of batches) {
        const command = {op:"probe_course", moves:b.moves, profile:true,
          endpoints:b.endpoints ?? (b.group==="candidates" && b.moves.every(m=>m.rng_samples===1) ? "retain":"off")};
        const control = await host.next({...command,trace_simulations:true});
        assert.deepEqual(moveFrames(control.simulations),moveFrames(b.simulations));
        const readings=[];
        for (let rep=0;rep<4;rep++) {
          const tree = (results.length%2===0) === (rep===1 || rep===2);
          const startCpu=cpuMs(), start=performance.now();
          const packet=await host.next({...command,share_prefixes:tree});
          const wallMs=performance.now()-start, cpu=cpuMs()-startCpu;
          assert.deepEqual(packet.forecasts,control.forecasts);
          readings.push({tree,cpuMs:cpu,wallMs,profile:packet.profile});
        }
        results.push({turn:row.turn,startHash:row.startHash,batch:b.batch,group:b.group,moves:b.moves.length,readings});
      }
      console.log("Verified turn",row.turn,"of",Math.max(...turns));
    }
    p = await applyMasks(host,row.inputs);
    assert.equal(hash(p),row.endHash);
    if(row.respawned) p=await host.next({op:"load",slot:"world1"});
  }
  writeFileSync(join(out,"comparison.json"),JSON.stringify({archive,results},null,2));
  console.log(out);
} finally { host?.close();rmSync(work,{recursive:true,force:true}); }
