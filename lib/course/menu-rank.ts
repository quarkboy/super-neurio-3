import { loopChoices } from "../planner/course-loop.ts";
import { verifiedGoalExit } from "./goals.ts";

const labels: Record<string, number> = {
  objective: 0,
  safe: 1,
  predicted: 2,
  airborne: 3,
  unknown: 4,
  danger: 5,
};

export function rankMenu(v) {
  const rec = v.recommended ?? /explorer recommends (\w+)/i.exec(v.courseContext)?.[1];
  const coords = [...v.screenGoal.matchAll(/\((-?\d+),\s*(-?\d+)\)/g)];
  const goal = v.screenGoal.includes("via the platform") ? coords.at(-1) : coords[0];
  const dist = (id: string) => {
    const end = v.considered[id]?.end;
    return end && goal ? Math.hypot(end.x - Number(goal[1]), end.feet - Number(goal[2])) : 0;
  };
  const ids = Object.keys(v.orders);
  const viable = ids.filter(
    (id) => !v.byId.get(id)?.strandedLanding && v.risks?.[id]?.survived !== 0,
  );
  return (viable.length ? viable : ids).sort(
    (a, b) =>
      Number(b === rec) - Number(a === rec) ||
      (v.considered[b]?.stompSetup?.hits ?? 0) - (v.considered[a]?.stompSetup?.hits ?? 0) ||
      (labels[v.considered[a]?.category] ?? 4) - (labels[v.considered[b]?.category] ?? 4) ||
      dist(a) - dist(b),
  );
}

export function applyLoopGuidance(v, packet, history) {
  if (v.stompChoice && v.byId.has(v.stompChoice)) return;
  const ranked = rankMenu(v);
  if (
    v.shortGoal?.kind === "exit" &&
    ranked.some((id) => verifiedGoalExit(v.considered[id], v.risks[id]))
  )
    return;
  const guide = loopChoices(v, packet, history, ranked);
  if (!guide) return;
  const escapeMove = ranked.find(
    (id) => v.byId.get(id)?.continuation && v.considered[id]?.category !== "danger",
  );
  if (escapeMove && !guide.ids.includes(escapeMove)) guide.ids.push(escapeMove);
  v.loopGuidance = guide;
  v.recommended = guide.ids[0];
  v.courseContext = v.courseContext
    .split("\n")
    .filter((line: string) => !/explorer recommends/i.test(line))
    .concat(guide.hint)
    .join("\n");
  const select = (object: Record<string, unknown>) =>
    Object.fromEntries(guide.ids.filter((id) => Object.hasOwn(object, id)).map((id) => [id, object[id]]));
  v.orders = select(v.orders);
  v.considered = select(v.considered);
  v.risks = select(v.risks);
  v.byId = new Map(guide.ids.map((id) => [id, v.byId.get(id)]));
}

export function verifiedScrollMove(v, id: string) {
  const c = v.considered[id];
  const r = v.risks[id];
  if (!c || c.category === "danger" || v.byId.get(id).strandedLanding) return false;
  if (c.matchedWitness && !r) return true;
  return (
    r?.samples > 0 &&
    r.survived === r.samples &&
    !r.damaged &&
    (c.footingChecked ||
      c.reactionLanding ||
      v.scrollPoint?.label === "open water" ||
      (c.replayedLanding && !c.neutralDeath && !c.neutralDamage) ||
      c.transition ||
      r.objectives)
  );
}

export function framesUntilHazard(candidate) {
  return Math.min(candidate.neutralDeath ?? Infinity, candidate.neutralDamage ?? Infinity);
}

// These are search priorities only. Measured outcomes decide the recommendation.
export function searchOrder(v, footing) {
  const ids = [...v.byId.keys()];
  const preferred: string[] = [];
  preferred.push(...ids.filter((id) => id.startsWith("sand")));
  if (v.considered.follow?.matchedWitness) preferred.push("follow");
  preferred.push("route", ...ids.filter((id) => id.startsWith("evade")));
  if (v.scrolling) {
    if (v.scrollPoint?.label === "open water")
      preferred.push(...ids.filter((id) => id.startsWith("swim")), "follow");
    else if (footing === "airborne")
      preferred.push("follow", "run", "back", "coast4", "right4", "left4");
    else if (footing === "sinking deck" || footing === "falling donut block")
      preferred.push(
        ...ids.filter((id) => id.startsWith("ride")),
        "jumpLand",
        "jumpBrake",
        "hopLand",
        "high",
        "jump",
        "run",
      );
    else if (v.shortGoal?.kind === "scroll-platform")
      preferred.push(
        "launchJump",
        ...ids.filter((id) => id.startsWith("launchTurn")),
        "jumpLand",
        "hopLand",
        "run",
        "jumpBrake",
        "jump",
        "scrollWait",
      );
    else preferred.push("wait120", "jumpLand", "run", "hopLand", "wait60", "jumpBrake");
  } else {
    const goalMoves: Record<string, string[]> = {
      shell: ["pickup", "jump", "hop"],
      brick: ["kick"],
      exit: ["pipe8", "pipe16", "pipe24", "enter"],
      combat: ["jump", "hop", "high"],
      platform: ["jump", "run", "high"],
      card: ["run", "jump"],
    };
    preferred.push(...(goalMoves[v.shortGoal?.kind] ?? []));
  }
  return [...new Set([...preferred, ...ids])].filter((id) => v.byId.has(id));
}
