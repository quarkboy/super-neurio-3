import { readFileSync } from "node:fs";
import { basename, dirname, join } from "node:path";

function readLoss(reportPath) {
  const report = JSON.parse(readFileSync(reportPath, "utf8"));
  const observation = report.observations.find(o => o.state.phase === "dying");
  if (report.reason !== "Lives changed during the trial" || !observation)
    throw Error("No observed level death in " + reportPath);

  const journalPath = join(dirname(reportPath), basename(report.replay).replace(/\.jsonl$/, ".decisions.jsonl"));
  const events = readFileSync(journalPath, "utf8").trim().split("\n").map(line => JSON.parse(line));
  const input = events.findLast(e => e.type === "applied" &&
    e.timeline === observation.timeline && e.frame <= observation.frame);
  const reply = input && events.findLast(e => e.type === "reply" && e.id === input.id);
  if (!reply) throw Error("Missing applied move for " + reportPath);

  const state = observation.state;
  if (state.death === "offscreen" && state.floorGap) {
    const { leftY, rightY, widthTiles } = state.floorGap;
    return {
      farBankHeightRelativeToNearPx: leftY - rightY,
      outcome: "Fell offscreen and lost a life",
      farBankSlope: Math.sign(rightY - leftY),
      gapWidthTiles: widthTiles,
      move: reply.choice,
    };
  }
  const actors = state.nearby.filter(a => a.state === 2);
  actors.sort((a, b) => Math.hypot(a.dx, a.dy) - Math.hypot(b.dx, b.dy));
  if (!actors.length) throw Error("No nearby active actor at death in " + reportPath);
  const nearest = actors[0];
  return {
    move: reply.choice, outcome: "Lost a life", nearestActor: nearest.name,
    dxAtDeath: nearest.dx, dyAtDeath: nearest.dy,
  };
}

const paths = process.argv.slice(2);
if (!paths.length) throw Error("Usage: node scripts/loss-observations.ts LOSS.fault-1.json [...]");
console.log(JSON.stringify(paths.map(readLoss), null, 2));
