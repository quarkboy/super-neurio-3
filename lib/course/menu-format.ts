import { directStomp, recommendStomp } from "../planner/boss-setups.ts";
import { bossObjective, position, roomKey, standingDeckLabel } from "../planner/course-motor.ts";
import { stageCombat } from "../planner/stage-combat.ts";
import { RAM, ram } from "../smb3/memory.ts";
import { inQuicksand } from "../smb3/quicksand.ts";
import { forcedScroll, observe } from "../smb3/smb3.ts";
import {
  progressRating,
  scrollAdvance,
  scrollRouteGoal,
  stepGoal,
  takeoffGain,
} from "./goals.ts";
import {
  applyLoopGuidance,
  framesUntilHazard,
  rankMenu,
  verifiedScrollMove,
} from "./menu-rank.ts";

const isCombatStage = (stageId: string) =>
  /-fort-|-airship$|bro-|-treasure-ship$|-bowser$/.test(stageId);

export function courseMenuRevision(stageId: string, compact: boolean) {
  return compact && isCombatStage(stageId) ? 30 : 28;
}

// How long Mario has to have gone nowhere before giving the life up is offered: this many
// decisions in a row on this life, all within about one screen.
const STUCK_TURNS = 30;

/**
 * A move that gives this life up, for when Mario is stuck: he has missed the Starman of 7-7,
 * say, and nothing is left but to wait out the clock. Only a move that was tested and killed
 * him every time counts; where none is in reach, none is offered. Not in a boss fight, and
 * not while the screen scrolls by itself, which settles things soon enough.
 */
function lifeToGiveUp(v, key: string, history, busy: boolean) {
  if (busy) return null;
  const recent = history.slice(-STUCK_TURNS);
  if (recent.length < STUCK_TURNS || recent.some((row) => row.attempt !== v.attempt || row.room !== key || !row.from))
    return null;
  const span = (pick: (row) => number) => Math.max(...recent.map(pick)) - Math.min(...recent.map(pick));
  if (span((row) => row.from.x) > 256 || span((row) => row.from.feet) > 240) return null;
  let quickest: string | null = null;
  for (const [id, move] of v.byId) {
    const risk = v.risks?.[id];
    if (!risk?.samples || risk.survived !== 0 || v.considered[id]?.transition || !v.considered[id]?.end) continue;
    if (!quickest || move.masks.length < v.byId.get(quickest).masks.length) quickest = id;
  }
  return quickest && { id: quickest, move: v.byId.get(quickest), considered: v.considered[quickest], risk: v.risks[quickest], order: v.orders[quickest] };
}

export function presentMenu(v, p, _legacyNotes, compact, stageId = "", history = []) {
  const pos = position(p);
  const r = ram(p);
  const scroll = r[RAM.SCROLL_ENABLE] ? observe(p) : null;
  const rightRoom = scroll?.rightScrollRoom;
  const survivingScroll = forcedScroll(p);
  let scrollRanked: string[] | undefined;
  if (survivingScroll) {
    v.roomGoal = "Survive until the scrolling stops.";
    v.shortGoal = scrollRouteGoal(v.scrollPoint, pos);
    v.screenGoal = v.shortGoal.text;
    v.courseContext = v.screenGoal;
    v.loopGuidance = undefined;
    const key = roomKey(p);
    const loss = history.findLast((row) => {
      if (!row.approach?.died || row.room !== key || row.attempt >= v.attempt) return false;
      const at = row.approach.fallOrigin ?? row.from;
      return (
        row === history.at(-1) || (Math.abs(at.x - pos.x) <= 96 && Math.abs(at.feet - pos.feet) <= 80)
      );
    });
    if (loss) {
      const at = loss.approach.fallOrigin;
      v.scrollHint = at
        ? `Life ${loss.attempt}: ${at.action} at (${at.x},${at.feet}) before falling.`
        : `Life ${loss.attempt}: ${loss.approach.name} from (${loss.from.x},${loss.from.feet}) ended in death.`;
    }
    v.airborne = !scroll.grounded;
    if (v.scrollHint) v.courseContext += `\n${v.scrollHint}`;
    v.noSuggestion = false;
    const ids = rankMenu(v);
    const plausible = ids.filter((id) => v.considered[id]?.category !== "danger");
    const verified = plausible.filter((id) => verifiedScrollMove(v, id));
    if (verified.length) {
      // Compare future screen positions with the camera at each candidate's
      // arrival. Extra world X can be entirely due to the scrolling clamp.
      const score = (id: string) => {
        const c = v.considered[id];
        if (c.matchedWitness && !v.risks[id]) return 80;
        const screenX = c.end.x - c.camera;
        const objective =
          c.transition ||
          v.risks[id]?.objectives ||
          c.forwardDeparture ||
          (id === "route" && v.byId.get(id).kind === "cross moving platforms");
        const recovered = c.replayedLanding && (!v.byId.get(id).witness?.release || v.airborne);
        // Prefer a landing that leaves time to choose again. A tested escape
        // can still be the only way through, including on a sinking platform.
        const hazardAt = framesUntilHazard(c);
        // Swimming, letting go of the buttons always ends badly before long: Mario
        // sinks onto something. Only a very short margin counts against a move there.
        const swimming = v.scrollPoint?.label === "open water";
        const urgent = hazardAt < (swimming ? 10 : 18) ? 160 : 0;
        const reactionCost = urgent + Math.max(0, (swimming ? 24 : 48) - hazardAt);
        let waitScore = 0;
        if (v.shortGoal.kind === "scroll-wait") {
          // Stay on a viable launch platform until the target is revealed.
          // If it gives way, prefer another supported landing near the target.
          const g = v.scrollPoint;
          const distance = (pt) =>
            Number.isFinite(g.launchX)
              ? Math.abs(pt.x - g.launchX)
              : Math.hypot(pt.x - g.x, pt.feet - g.y);
          const safeRest = c.supported && !Number.isFinite(hazardAt);
          waitScore =
            Math.max(-96, Math.min(96, distance(pos) - distance(c.end))) +
            (safeRest ? 80 : 0) +
            (safeRest && v.byId.get(id).masks.every((mask) => mask === 0) ? 160 : 0);
        }
        const routeGain = scrollAdvance(v.shortGoal, pos, c);
        const reaches =
          v.shortGoal.kind === "scroll-platform" &&
          progressRating(v.shortGoal, pos, c, v.byId.get(id), v.risks[id]) === "reaches route point";
        // Directly below a higher deck, the useful first move can lead
        // away from the landing and toward the graph's takeoff position.
        const setupGain = takeoffGain(v.shortGoal, pos, c);
        // Swimming, anywhere in the water is as good as footing.
        const wet = v.scrollPoint?.label === "open water";
        // In water there is no landing to get back to and a longer move earns nothing
        // by itself: what counts is headway along the swim route.
        return (
          (objective ? 400 : 0) +
          (recovered && !wet ? 100 : 0) +
          (c.supported || wet ? 70 : 0) +
          waitScore +
          Math.max(-160, Math.min(160, 2 * routeGain)) +
          (reaches ? 100 : 0) +
          (setupGain > 4 && !reaches ? 75 + Math.min(32, setupGain) : 0) +
          (wet ? 0 : Math.min(64, c.camera - pos.camera)) -
          Math.max(0, screenX - 144) -
          reactionCost
        );
      };
      verified.sort((a, b) => score(b) - score(a));
    }
    v.noSuggestion = verified.length === 0;
    const coast = v.considered.scrollWait;
    if (coast?.pauseFrame && !coast.supported && !v.airborne)
      v.coastWarning = `Releasing buttons carries Mario off the edge in ${coast.pauseFrame}f.`;
    v.footing = v.airborne
      ? `Airborne, vy ${scroll.vy}.`
      : `Standing on ${standingDeckLabel(p) ?? "ground"}.`;
    v.courseContext = [v.courseContext, v.footing, v.coastWarning].filter(Boolean).join("\n");
    const remaining = plausible.length ? plausible : ids;
    // A witnessed drop is useful evidence even before an escape search finishes.
    const hazardRank = (id: string) => {
      const c = v.considered[id];
      if (c.supported && c.groundedWait >= 18) return 0;
      if (c.neutralDeath || c.neutralDamage) return 3;
      return c.endpointChecked ? 1 : 2;
    };
    remaining.sort((a, b) => hazardRank(a) - hazardRank(b));
    scrollRanked = [...new Set([...verified, ...remaining])];
    for (const id of Object.keys(v.considered)) {
      const m = v.byId.get(id);
      const c = v.considered[id];
      if (
        !v.scrolling &&
        !c.footingChecked &&
        !c.transition &&
        !m.continuation &&
        !m.kick &&
        !m.masks.some((mask) => mask & 48)
      )
        m.pauseOnFooting = true;
      v.considered[id].goalRating = progressRating(
        v.shortGoal,
        pos,
        v.considered[id],
        v.byId.get(id),
        v.risks[id],
      );
    }
  }
  const sinking = inQuicksand(r);
  let sandRanked: string[] | undefined;
  if (sinking) {
    v.loopGuidance = undefined;
    const goalX = v.shortGoal?.target?.x ?? v.gx ?? pos.x;
    const ids = rankMenu(v);
    const exits = ids
      .filter((id) => v.byId.get(id).dryLanding && !v.byId.get(id).strandedLanding)
      .sort(
        (a, b) =>
          Math.abs(v.considered[a].end.x - goalX) - Math.abs(v.considered[b].end.x - goalX),
      );
    sandRanked = [...new Set([...exits, ...ids])];
    const landing = exits.length ? v.considered[exits[0]].end : undefined;
    v.screenGoal = landing
      ? `Escape the quicksand to firm ground at (${landing.x}, ${landing.feet}).`
      : "Escape the quicksand.";
    v.shortGoal = stepGoal(v.screenGoal, "quicksand", landing);
    v.courseContext = v.screenGoal;
    v.noSuggestion = !exits.length;
    for (const id of ids) {
      const c = v.considered[id];
      c.goalRating = exits.includes(id)
        ? "tested dry landing"
        : c.category === "danger"
          ? "danger"
          : "dry landing unverified";
    }
  }
  const encounter = isCombatStage(stageId) ? stageCombat(p) : null;
  if (encounter?.stompable && !v.stompChoice && !survivingScroll && !sinking) {
    const attack = directStomp(v, v.recommended);
    if (attack) recommendStomp(v, attack);
  }
  const quit = lifeToGiveUp(v, roomKey(p), history, Boolean(encounter) || survivingScroll || sinking);
  if (history.length && !survivingScroll && !sinking) applyLoopGuidance(v, p, history);
  const ranked = sandRanked ?? scrollRanked ?? v.loopGuidance?.ids ?? rankMenu(v);
  const keep = new Set(ranked.slice(0, 5));
  if (survivingScroll) {
    const jump =
      !v.airborne && ranked.includes("jump")
        ? "jump"
        : ranked.find((id) => v.byId.get(id).masks.some((mask) => mask & 1));
    if (jump) keep.add(jump);
    if (ranked.includes("scrollWait") && v.considered.scrollWait.endpointChecked)
      keep.add("scrollWait");
  }
  const escapeMove = ranked.find(
    (id) => v.byId.get(id)?.continuation && v.considered[id]?.category !== "danger",
  );
  if (escapeMove) keep.add(escapeMove);
  if (encounter) {
    for (const objective of ["objectives", "boss_hits"]) {
      let best: string | undefined;
      let probability = 0;
      for (const id of ranked) {
        const risk = v.risks[id];
        if (risk?.survived && risk[objective] / risk.samples > probability) {
          probability = risk[objective] / risk.samples;
          best = id;
        }
      }
      if (best) keep.add(best);
    }
  }
  const family = (id: string) => {
    const kind = String(v.byId.get(id).kind ?? id).toLowerCase();
    const m = v.byId.get(id);
    if (m.brokeBrick || m.stunnedNewShell || m.pickedUpShell) return "prerequisite";
    if (/shell|enter|flight|swim|evad|immediately|wait/.test(kind))
      return kind.split(" ").slice(0, 2).join(" ");
    return kind.split(" ")[0];
  };
  const families = new Set([...keep].map(family));
  for (const id of ranked)
    if (keep.size < 9 && !families.has(family(id)) && v.considered[id]?.category !== "danger") {
      keep.add(id);
      families.add(family(id));
    }
  for (const id of ranked) if (keep.size < 10) keep.add(id);
  v.compactChoices = keep;
  v.shortlistRevision = courseMenuRevision(stageId, true);
  const ids = compact ? ranked.filter((id) => keep.has(id)) : ranked;
  // Giving the life up goes last, whatever else is on the list, and says what it costs.
  v.giveUp = undefined;
  // Not when every move left is fatal anyway: then there is nothing to choose.
  if (quit && ids.some((id) => id !== quit.id)) {
    if (ids.includes(quit.id)) ids.splice(ids.indexOf(quit.id), 1);
    ids.push(quit.id);
    v.byId.set(quit.id, { ...quit.move, kind: `Give up this life, which starts the stage again (${quit.move.kind || quit.id})` });
    v.considered[quit.id] = quit.considered;
    v.risks[quit.id] = quit.risk;
    v.orders[quit.id] = quit.order;
    v.giveUp = quit.id;
  }
  v.ranked = ids;
  v.recommended = v.noSuggestion ? undefined : ids[0];
  const orders = {};
  const considered = {};
  const risks = {};
  for (const id of ids) {
    const c = v.considered[id];
    const risk = v.risks[id];
    const m = v.byId.get(id);
    let description = v.orders[id];
    if (compact && risk && c?.end) {
      const flags = [
        m.brokeBrick ? "brick opened" : "",
        m.pickedUpShell ? "shell acquired" : "",
        m.stunnedNewShell ? "shell stunned" : "",
        m.strandedLanding ? "trapped" : "",
        m.risk || "",
        risk.survived && m.follow?.masks?.length && !m.follow.release ? "escape available" : "",
        risk.boss_hits ? (encounter ? `hit ${risk.boss_hits}/${risk.samples}` : "boss hit") : "",
        risk.objectives ? (encounter ? `reward ${risk.objectives}/${risk.samples}` : "reward") : "",
        risk.survived < risk.samples || (encounter && risk.samples > 1)
          ? `survive ${risk.survived}/${risk.samples}`
          : "",
        risk.damaged ? `damage ${risk.damaged}/${risk.samples}` : "",
      ];
      const category =
        encounter?.stompable && c.category === "safe" && risk.survived < risk.samples
          ? "death possible"
          : c.category;
      const info = [...new Set([category, ...flags].filter(Boolean))];
      description = `${m.kind || id} → (${c.end.x},${c.end.feet}), ${m.masks.length}f · ${info.join(", ")}`;
    }
    orders[id] = description;
    considered[id] = c;
    if (risk) risks[id] = risk;
  }
  Object.assign(v, { orders, considered, risks });
  v.byId = new Map(ids.map((id) => [id, v.byId.get(id)]));
  v.courseContext = v.courseContext
    .split("\n")
    .filter((s: string) => !s.startsWith("Your notes for this room:"))
    .join("\n");
  if (!v.noSuggestion && !/explorer recommends/i.test(v.courseContext))
    v.courseContext += `\nThe explorer recommends ${ids[0]}.`;
  if (compact) {
    const actors = v.scene?.match(/Actors: (.*?)(?:\. |$)/)?.[1];
    const links = v.courseContext.split("\n").find((s: string) => s.startsWith("Observed entrances:"));
    const suit =
      ["small", "big", "fire", "raccoon", "frog", "tanooki", "hammer"][r[RAM.PLAYER_SUIT]] ??
      "transformed";
    const loss = v.courseContext
      .split("\n")
      .find((s: string) => s.startsWith("Recent lost lives:"))
      ?.split("ended in death at ")
      .at(-1);
    const boss = encounter && bossObjective(p);
    const target = encounter && `${encounter.objective} at (${encounter.x},${encounter.y}).`;
    const hits =
      boss && ["boom", "koopaling"].includes(boss.kind) && !boss.orb && !boss.wand
        ? `${boss.name}: ${Math.min(boss.hits, 3)}/3 stomps.`
        : null;
    const fightHint =
      encounter?.name === "Treasure encounter" && encounter.objective.startsWith("Defeat")
        ? "Stomp the Bro or bump its supporting block from below."
        : null;
    v.shortContext = [
      v.aim,
      `Life ${v.attempt}. ${suit} Mario (${pos.x},${pos.feet}) vx ${pos.vx}.`,
      rightRoom != null
        ? `Camera x=${pos.camera}. ${rightRoom}px to the right screen limit; holding right there only keeps up with the scroll.`
        : null,
      v.footing,
      v.coastWarning,
      v.scrollHint,
      history.at(-1)?.pickups?.join(" "),
      r.subarray(RAM.OBJ_STATE, 0x666).includes(4) ? "Carrying shell." : null,
      actors && !actors.startsWith("none") ? `Actors: ${actors}` : null,
      v.screenGoal === encounter?.objective ? null : v.screenGoal,
      target,
      hits,
      fightHint,
      v.loopGuidance?.hint,
      !v.noSuggestion && `Suggested ${ids[0]}`,
      links,
      loss ? `Last death ${loss}` : null,
    ]
      .filter(Boolean)
      .join("\n");
  }
  return v;
}
