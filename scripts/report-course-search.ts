import { readFileSync } from "node:fs";
import { join } from "node:path";
import { decisionTimings } from "../service/decision-timing.ts";

const archives = process.argv.slice(2);
if (!archives.length) throw Error("Usage: node scripts/report-course-search.ts <run directory> [...]");

for (const archive of archives) {
  const result = JSON.parse(readFileSync(join(archive,"result.json"),"utf8"));
  const rows = readFileSync(join(archive,"turns.jsonl"),"utf8").trim().split("\n").filter(Boolean).map(line=>JSON.parse(line));
  const reviews = rows.flatMap(row => row.searchReview ? [row.searchReview] : []);
  const byMove = new Map();
  for (const review of reviews) {
    for (const move of review.outcomes ?? []) {
      const key = JSON.stringify([review.footing,move.id]);
      const group = byMove.get(key) ?? {footing:review.footing,move:move.id,trials:0,verified:0,progress:0};
      group.trials++;
      group.verified += Number(move.verified);
      group.progress += Number(move.progress);
      byMove.set(key,group);
    }
  }
  const checked = reviews.reduce((sum,review)=>sum+review.checked,0);
  const available = reviews.reduce((sum,review)=>sum+review.available,0);
  const shortMoves = rows.filter(row=>row.motionFrames<=4).length;
  const menu = decisionTimings(rows).menuWallMs;
  console.log(JSON.stringify({archive,stage:result.stage,outcome:result.outcome,
    decisions:rows.length,frames:rows.reduce((sum,row)=>sum+row.frames,0),shortMoves,
    menuWallMs:menu,reviewedMenus:reviews.length,firstGroupWithSafeMove:reviews.filter(r=>r.firstSafe>0).length,
    firstGroupWithProgress:reviews.filter(r=>r.firstProgress>0).length,widened:reviews.filter(r=>r.widened).length,
    stoppedAfterLandingRecheck:reviews.filter(r=>r.widened && r.checked<r.available &&
      r.checked===r.first.length+1 && r.outcomes?.at(-1)?.id==="follow").length,
    fallbackAfterReview:rows.filter(r=>r.searchReview && r.preparationSource==="full").length,
    directFullAfterQuickMiss:rows.filter(r=>r.quickMissTurn).length,checked,available,
    byMove:[...byMove.values()].sort((a,b)=>a.footing.localeCompare(b.footing) || b.trials-a.trials || a.move.localeCompare(b.move)),
  },null,2));
}
