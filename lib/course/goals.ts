import type {Stage} from "../campaign/stages.ts";
import {roomKey} from "../planner/course-motor.ts";
import {stageTile} from "../planner/stage-routes.ts";

export function levelGoal(stage: Stage) {
  const id = stage.id;
  if (id.endsWith("-bowser")) return "Defeat Bowser and rescue the princess.";
  if (stage.tile === 0xc9) return "Defeat the Koopaling and collect the royal wand.";
  if (id.includes("-fort-"))
    return "Defeat the boss and collect the orb.";
  if (stage.world === 8 && stage.object) return "Defeat the guarding enemy and collect its reward.";
  if (stage.category === "transit" || id.includes("-tower-")) return "Reach the paired exit to the world map.";
  if (id.includes("n-spade")) return "Match pairs of cards to win prizes.";
  if (id.includes("spade")) return "Match the picture rows to win extra lives.";
  if (id.includes("house") || id.includes("-hand-") || id.includes("-plant-")) return "Collect the prize and return to the world map.";
  if (stage.object) return "Defeat the encounter enemies and collect the prize.";
  return "Reach and collect the end card.";
}

// A room's static object list includes actors well beyond the camera. Only
// promote landmarks and exits to room knowledge once they have been observed.
export function roomGoals(stage, room, pose, seen, combat, routeTarget?) {
  const aim = levelGoal(stage), key = room.key;
  const facts = seen?.roomFacts?.get(key) ?? new Set<string>();
  const visible = t => t.x >= pose.camera && t.x < pose.camera + 256 &&
    t.y >= pose.cameraY && t.y < pose.cameraY + 240;
  for (const t of room.landmarks ?? []) if (visible(t)) facts.add(t.name);
  for (const t of room.portals ?? []) {
    if (visible(t) || seen?.entrances?.visits(key,t)) facts.add(t.name + "@" + t.x + "," + t.y);
  }
  if (combat && visible(combat)) facts.add("encounter");
  seen?.roomFacts?.set(key,facts);
  const terminal = stage.category === "bonus" || stage.category === "transit" ||
    (aim.includes("end card") && facts.has("goal card")) || facts.has("encounter") ||
    ["Bowser","Boom Boom","Koopaling"].some(name => facts.has(name) && /boss|Bowser|Koopaling/.test(aim));
  const exits = (room.portals ?? []).filter(t => facts.has(t.name + "@" + t.x + "," + t.y));
  const exit = routeTarget && exits.find(t => t.x === routeTarget.x && t.y === routeTarget.y);
  const roomGoal = terminal ? aim : exit ? "Exit to the next room through the " + exit.name + "." :
    routeTarget?.name === "goal card" ? "Look for the end card or the exit to the next room." : "Find the exit to the next room.";
  return {aim, roomGoal, roomKey:key, entry:seen?.roomEntry ?? 0};
}

export function stepGoal(text, kind, point?, label?, remembered = false) {
  const x = point?.x, y = point?.y ?? point?.feet;
  const actor = kind === "shell" && Number.isInteger(point?.slot) && !remembered
    ? {slot: point.slot, id: point.id, spawn: point.spawn} : undefined;
  const target = Number.isFinite(x) && Number.isFinite(y) ? {x,y,label:label ?? kind,remembered,actor} : null;
  return {text, kind, target};
}

export function routePointVisible(point, pose) {
  return point && point.x >= pose.camera && point.x < pose.camera + 256 &&
    point.y >= pose.cameraY && point.y < pose.cameraY + 240;
}

export function scrollRouteGoal(point, pose) {
  if (!point) return stepGoal("Survive until the scrolling stops.","survive");
  const visible = routePointVisible(point,pose);
  const location = `the ${point.label} at (${point.x}, ${point.y})`;
  const goal = stepGoal(visible ? `Reach ${location}.` : `Wait for ${location} to come on screen.`,
    visible ? "scroll-platform" : "scroll-wait",point,point.label);
  return {...goal, target:{...goal.target, left:point.left, right:point.right, launchX:point.launchX}};
}

export function scrollAdvance(goal, from, c) {
  if (!c?.end || !goal?.target || goal.kind !== "scroll-platform") return 0;
  const g = goal.target;
  const distance = p => Math.hypot(
    g.label === "platform" ? Math.max(g.left+4-p.x,p.x-(g.right-4),0) : p.x-g.x,
    p.feet-g.y);
  return distance(from)-distance(c.end);
}

export function takeoffGain(goal, from, c) {
  const target = goal?.target;
  // The takeoff can be a jump up to a higher deck or a walk off an edge to a
  // lower one. Either way the first move heads for the graph's launch point.
  if (goal?.kind !== "scroll-platform" || !Number.isFinite(target?.launchX) ||
      Math.abs(from.feet-target.y) < 16 || !c.end || Math.abs(c.end.feet-from.feet)>4) return 0;
  // Dropping needs a detour only while Mario stands directly over the lower
  // deck. From beside it, moving toward the deck is already progress.
  if (target.y > from.feet && !(from.x >= target.left && from.x <= target.right)) return 0;
  return Math.abs(from.x-target.launchX)-Math.abs(c.end.x-target.launchX);
}

// Aim at the remaining metatile, even when a connection originally crossed
// several bricks and an earlier kick has already opened part of the passage.
export function brickGoal(edge, graph, held) {
  if (!edge?.barriers || (edge.shell && !held)) return null;
  const cell = edge.barriers.find(i => graph.tiles[i] === 3);
  if (cell === undefined) return null;
  const x = (cell % graph.cols)*16+8, y = Math.floor(cell/graph.cols)*16+8;
  const action = edge.shell ? "Use the shell to break the brick" :
    edge.action.includes("tail") ? "Tail-swipe the brick" : "Break the brick from below";
  return stepGoal(`${action} at (${x}, ${y}).`,"brick",{x,y});
}

// Match the source when the game's pipe or junction flag first rises. The
// destination may have the same room key or be next to a different entrance.
export function targetExitCount(goal, portals, risk) {
  if (goal?.kind !== "exit" || !goal.target || !risk?.exit_contacts) return 0;
  const target = goal.target;
  return risk.exit_contacts.filter(([x,feet]) => {
    let nearest: any, distance = Infinity;
    for (const portal of portals) {
      const dx = portal.x-x, dy = portal.y-feet;
      if (Math.abs(dx)>20 || dy < -64 || dy > 24) continue;
      const d = dx*dx + dy*dy;
      if (d < distance) { nearest = portal; distance = d; }
      else if (d === distance) nearest = undefined;
    }
    return nearest?.x === target.x && nearest?.y === target.y;
  }).length;
}

export function verifiedGoalExit(candidate, risk) {
  return !!candidate?.targetExits && candidate.targetExits === risk?.samples &&
    risk.survived === risk.samples && !risk.damaged && candidate.category !== "danger";
}

// Rate the same specific target used in the request and in the overlay.
// A nearby endpoint alone cannot prove a pickup, a broken tile or a room exit.
export function progressRating(goal, from, candidate, move, risk, forecast?, before?) {
  if (!goal) return "unknown";
  if (risk && risk.survived === 0) return "fatal";
  if (move.strandedLanding) return "unsafe landing";
  if (goal.kind === "exit" && candidate?.targetExits) {
    return candidate.targetExits === risk.samples ? "uses target exit" :
      `uses target exit in ${candidate.targetExits}/${risk.samples} samples`;
  }
  if (goal.kind === "scroll-platform" || goal.kind === "scroll-wait") {
    if (risk?.damaged || (risk && risk.survived < risk.samples)) return "risk of damage or death";
    if (candidate.category === "danger") return "unsafe";
    if (candidate.transition || risk?.objectives) return "reaches objective";
    if (!candidate.footingChecked && !candidate.reactionLanding && !candidate.replayedLanding &&
        goal.target?.label !== "open water")
      return "continuation unchecked";
    if (goal.kind === "scroll-wait")
      return candidate.neutralDeath || candidate.neutralDamage ? "needs a timely departure" : "holds safe footing";
    const end = candidate.end, g = goal.target;
    // A point in open water is reached by swimming to it, not by landing.
    if (g.label === "open water" && end && Math.hypot(end.x-g.x,end.feet-g.y) <= 20) return "reaches route point";
    if (candidate.supported && end && Math.abs(end.feet-g.y)<=4 &&
      (g.label === "platform" ? end.x >= g.left && end.x < g.right : Math.abs(end.x-g.x)<=8)) return "reaches route point";
    if (takeoffGain(goal,from,candidate)>4) return "lines up the takeoff";
    const gain = scrollAdvance(goal,from,candidate);
    return gain > 4 ? "advances toward route point" : gain < -4 ? "moves away from route point" : "holds position";
  }
  if (goal.kind === "survive") {
    if (risk?.damaged) return "damage forecast";
    if (risk && risk.survived < risk.samples) return "death possible";
    if (candidate?.transition || risk?.objectives) return "reaches objective";
    if (candidate?.reactionLanding) return `tested landing, supported for ${candidate.groundedWait}f after release`;
    if (candidate?.neutralDeath) return move.follow?.masks?.length ? "take tested escape" : "release leads to death";
    if (candidate?.neutralDamage) return move.follow?.masks?.length ? "take tested escape" : "release leads to damage";
    if (candidate?.replayedLanding || candidate?.matchedWitness) return "tested landing";
    if (candidate?.footingChecked && candidate.supported) return "tested footing";
    if (move.follow?.release) return "survives after release";
    if (move.follow?.masks?.length) return "tested escape";
    if (candidate?.footingChecked) return "survives after release";
    return "continuation unchecked";
  }
  const g = goal.target, end = candidate?.end;
  if (goal.kind === "shell" && (move.pickedUpShell || (forecast?.ram &&
      Buffer.from(forecast.ram,"base64").subarray(0x661,0x666).includes(4)))) return "gets shell";
  if (goal.kind === "brick" && g && forecast?.cart && before && roomKey(forecast) === roomKey(before)) {
    const col = Math.floor(g.x/16), row = Math.floor(g.y/16), vertical = !!Buffer.from(before.ram,"base64")[0x3ef];
    const tile = p => stageTile(Buffer.from(p.cart,"base64"),col,row,vertical);
    if (tile(before) === 0x67 && tile(forecast) !== 0x67) return "opens target brick";
  }
  if (goal.kind === "card" && forecast?.card) return "gets card";
  if (goal.kind === "combat" && risk?.objectives) return "advances objective";
  if (goal.kind === "combat" && risk?.boss_hits) return "hits boss";
  if (forecast && before && roomKey(forecast) !== roomKey(before))
    return "room changes";
  if (goal.kind === "exit" && forecast?.exit_contact) return "uses another or unidentified exit";
  if (!end || !from || !g || !(forecast || risk || move.estimate || candidate.rehearsed || candidate.path?.length)) return "unknown";
  const d = Math.hypot(end.x-g.x,end.feet-g.y), delta = Math.round(Math.hypot(from.x-g.x,from.feet-g.y)-d);
  if (goal.kind === "platform" && Math.abs(end.x-g.x)<=12 && Math.abs(end.feet-g.y)<=4 &&
      (move.estimate || (risk && risk.grounded === risk.samples))) return "reaches landing";
  // A run can visit the waypoint and continue well beyond it. Intermediate
  // samples establish proximity, but do not establish grounded footing.
  if (goal.kind === "platform" || goal.kind === "position") {
    const near = (x,y) => Math.abs(x-g.x) <= 12 && Math.abs(y-g.y) <= 4;
    if (!near(from.x,from.feet) && candidate.path?.some(([x,y]) => near(x,y)))
      return near(end.x,end.feet) ? "reaches waypoint" : "passes waypoint";
  }
  if (Math.abs(delta)<4) return "no gain";
  return Math.abs(delta) + "px " + (delta>0 ? "closer" : "farther");
}
