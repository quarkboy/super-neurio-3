import { approachState } from "../planner/course-loop.ts";
import { standingDeckLabel } from "../planner/course-motor.ts";
import { forcedScroll } from "../smb3/smb3.ts";
import { bonusMenu, enrichQuick, presentMenu, quickMenu } from "./decision-menu.ts";
import { openDirectedCourse } from "./directed-course.ts";

// A miss selects which planner to run. It carries no safety verdict forward.
export function canSkipQuickReview(miss, groundKey, quick) {
  if (!groundKey || miss?.key !== groundKey || quick.cachedRoute || quick.considered.follow?.matchedWitness)
    return false;
  const {x,feet,camera,cameraY} = quick.from;
  const age = quick.turn - miss.turn;
  return age > 0 && age <= 2 && feet === miss.feet && cameraY === miss.cameraY &&
    Math.abs(x-miss.x) <= 16 && Math.abs(camera-miss.camera) <= 16;
}

// Run without a pause deadline. Widen the compact search when its first
// group lacks verified alternatives, then use the full planner if needed.
export async function openVerifiedCourse(live, probe, stage, options, compact = true) {
  const session = await openDirectedCourse(live, probe, stage, { ...options, deferLoopGuidance: true });
  const fullView = session.view;
  const takeTurn = session.takeTurn;
  let last: any, missed: any;
  session.view = async () => {
    if (last?.turn === session.history.length + 1) return last;
    const start = performance.now(), packet = session.packet;
    const history = options.previousTurns?.concat(session.history) ?? session.history;
    let view: any, searchReview: any, skippedAfter: any, idleQuick: any;
    // Card and chest rooms take cursor or item inputs, not a platform route.
    const bonus = bonusMenu(session, stage);
    if (bonus) {
      view = bonus;
      view.preparationSource = "bonus";
      missed = undefined;
    } else if (session.history.length && forcedScroll(packet)) {
      options.onPreparationPhase?.("quickFollowups");
      const quick = quickMenu(session, stage, session.history.at(-1));
      const ground = !Buffer.from(packet.ram,"base64")[0xd8] && !standingDeckLabel(packet);
      const key = ground && JSON.stringify([quick.attempt, quick.roomKey, quick.entry,
        quick.shortGoal, approachState(packet)]);
      const {x,feet,camera,cameraY} = quick.from;
      if (canSkipQuickReview(missed,key,quick)) {
        skippedAfter = missed.turn;
      } else {
        missed = undefined;
        await enrichQuick(quick, live, packet, options.samples, Infinity, () => true, true);
        searchReview = quick.searchReview;
        presentMenu(quick, packet, [], compact, stage.id, history);
        // A quick suggestion that only holds position leaves Mario waiting for
        // the scroll to crush him against whatever blocks the way. Ask the full
        // planner whether the explorer can rehearse a real route through the
        // scrolling room; keep the quick menu if it cannot.
        const idle = !quick.noSuggestion && /^(holds position|moves away from route point)$/
          .test(quick.considered?.[quick.recommended]?.goalRating ?? "");
        if (idle) idleQuick = quick;
        if (!quick.noSuggestion && !idle) {
          view = quick;
          view.preparationSource = "verified follow-ups";
        } else if (key && searchReview?.checked === searchReview?.available && searchReview?.checked > 0) {
          missed = {key, turn:quick.turn, x,feet,camera,cameraY};
        }
      }
      options.onPreparationPhase?.("");
    } else missed = undefined;
    if (!view) {
      view = await fullView();
      if (idleQuick && !(view.byId.has("route") && view.recommended === "route")) {
        view = idleQuick;
        view.preparationSource = "verified follow-ups";
      }
    }
    if (view.preparationSource !== "verified follow-ups") {
      if (searchReview) view.searchReview = searchReview;
      if (skippedAfter) view.quickMissTurn = skippedAfter;
      presentMenu(view, packet, [], compact, stage.id, history);
      view.preparationSource = "full";
    }
    view.pauseStart = session.pausedAt;
    view.preparationMs = performance.now() - start;
    last = session.install(view);
    return last;
  };
  /** Take over a menu that a copy of this session prepared for exactly this state, with what the copy knew then. */
  session.adopt = (view, planning, entry) => (last = session.install(view, planning, entry));
  session.takeTurn = (id, view, meta = {}) =>
    takeTurn(id, view, { ...meta, preparationSource: view.preparationSource });
  return session;
}
