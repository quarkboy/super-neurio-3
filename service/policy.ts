import { awaitingGoalPanel, canDecide, describe, heldMoves, moves, playerMoves, rehearsal } from "./smb3.ts";
import { jevChoice } from "./bridges.ts";

export function waitsForMove(choice) {
  return choice.startsWith("jump") || choice === "stomp_right";
}

export function playerView(state, sample?, frame?) {
  if (state.mode !== "level") return state;
  return {
    stage: state.stage, mode: state.mode, phase: state.phase, grounded: state.grounded,
    ...(state.stage === "1-1" && { exit: state.goalCard ??
      "The course ends at the roulette card on the right. Touching it clears the stage." }),
    scene: describe(state),
    x: state.x, y: state.y, vx: state.vx, vy: state.vy,
    terrain: state.terrain,
    actors: state.nearby.map(a => {
      const prior = sample?.state.stage === state.stage && sample?.state.phase === state.phase
        ? sample?.state.nearby?.find(b => b.slot === a.slot && b.id === a.id && b.state === a.state)
        : undefined;
      const elapsed = sample ? frame - sample.frame : 0;
      const vy = prior && elapsed > 0 ? (state.y + a.dy - (sample.state.y + prior.dy)) / elapsed : null;
      return {
        name: a.name, dx: a.dx, dy: a.dy, vx: a.vx, state: a.state,
        ...(vy !== null && { measuredVy: +vy.toFixed(2) }),
        ...([0xa0, 0xa4, 0xa6].includes(a.id) && {
          contact: "Contact with an exposed plant damages Mario, including contact from above.",
          ...(vy !== null && { motion: vy > 0 ? "descending" : vy < 0 ? "ascending" : "stationary" }),
        }),
        ...([108, 109, 110, 114, 115, 116].includes(a.id) && {
          contact: "Side contact with a live walker damages Mario. Landing on it from above is a stomp.",
        }),
      };
    }),
    ...(state.pipe && { feetAbovePipeLip: state.pipe.top - (state.y + 32) }),
    ...(state.pipes?.length && { pipes: state.pipes.map(p => ({
      leftEdgeDx: p.leftDx, rightEdgeDx: p.rightDx, height: p.height,
      topRelativeToFeet: p.top - state.y - 32, plantAboveLip: p.plantAbove,
    })) }),
    ...(state.goalCard && { goalCard: state.goalCard }),
  };
}

// Compare samples from one applied move in the same level coordinate system.
export function previousMoveResult(previous, state, frame, timeline) {
  if (!previous || previous.timeline !== timeline || frame <= previous.frame)
    return undefined;
  const before = previous.state;
  if (before?.mode !== "level" || state.mode !== "level" ||
      before.phase !== state.phase || before.stage !== state.stage ||
      before.lives !== state.lives)
    return undefined;
  const dx = state.x - before.x;
  const result = {
    move: previous.choice,
    observedFrames: frame - previous.frame,
    dx,
    dy: state.y - before.y,
  };
  if (previous.choice === "run_right" && state.pipe?.atFace)
    return { ...result, outcome: dx === 0
      ? "Blocked by the pipe wall. Running right made no forward progress."
      : "Reached the pipe wall while running right." };
  if (dx === 0 && (previous.choice === "run_right" || previous.choice === "run_left"))
    return { ...result, outcome: "No net horizontal movement." };
  return result;
}

export function liveDecisionTiming(cadenceMs, lastDelayFrames) {
  const interval = Math.round(cadenceMs * 60.0988 / 1000);
  return {
    clock: "About 60 frames per second. The game advances while you decide.",
    minimumRequestIntervalMs: cadenceMs,
    nominalRequestIntervalFrames: interval,
    previousObservationToInputFrames: lastDelayFrames,
    ...(lastDelayFrames == null ? {} : {
      estimatedFramesFromNowToReplacementForInterruptibleMove:
        Math.max(interval, lastDelayFrames) + lastDelayFrames,
    }),
    scheduling: "The replacement estimate assumes the last input delay repeats. Polling or slower replies can add frames. A locked move also delays the next request until its sequence ends.",
  };
}

// Live play and frame-stepped trials offer and revalidate exactly the same choices.
export function decisionOptions(policy, state, stepFrames = 0, controls = "standard") {
  const choices = controls !== "standard" ? heldMoves(state, stepFrames) :
    policy === "jev" ? playerMoves(state, stepFrames) : moves(state);
  const options = Object.fromEntries(Object.entries(choices).map(([name, [description, steps]]) => {
    if (policy !== "jev" || controls !== "standard") return [name, description];
    const total = steps.reduce((sum, step) => sum + step.frames, 0);
    const frames = stepFrames ? Math.min(stepFrames, total) : total;
    const length = steps.some(step => step.gate) ? "up to " + frames : frames;
    const scheduling = stepFrames
      ? `replaceable after ${stepFrames} frames`
      : waitsForMove(name) ? "locked until sequence ends" : "replaceable at the next input";
    return [name, description + ` (${length} frames; ${scheduling}).`];
  }));
  if (policy === "jev" && !(controls === "buttons" && state.phase === "level-play"))
    options.complete = "Observable goal has been achieved";
  return options;
}

export async function selectMove(
  policy,
  observation,
  options,
  signal,
  onResponse,
  questions?,
) {
  if (policy === "jev")
    return jevChoice(observation, options, signal, onResponse, questions);
  return rehearsal(observation.order, observation.current, options);
}

export function validateMove(observation, timeline, now, choice, policy = "rehearsal", stepFrames = 0, controls = "standard") {
  if (now.frame - observation.frame > 30)
    return { reason: "observation expired" };
  if (observation.current.mode !== now.state?.mode || timeline !== now.timeline)
    return { reason: "scene changed" };
  if (
    observation.current.phase !== now.state.phase ||
    (now.state.phase && !canDecide(now.state))
  )
    return { reason: "control phase changed" };
  if (choice === "complete") {
    if (
      awaitingGoalPanel(observation.order, observation.when_ordered) &&
      now.state.clearedPanel !== "1-1"
    )
      return { reason: "waiting for the cleared 1-1 panel" };
    return {};
  }
  const current = controls !== "standard" ? heldMoves(now.state, stepFrames) :
    policy === "jev" ? playerMoves(now.state, stepFrames) : moves(now.state);
  // A legal buffered jump may arrive just after Mario touches down.
  if (policy === "jev" && !observation.current.grounded && now.state.grounded &&
      (choice === "jump_left_on_landing" || choice === "jump_right_on_landing")) {
    const jump = current[choice.replace("_on_landing", "")];
    if (jump) return { steps: jump[1] };
  }
  if (!Object.hasOwn(current, choice))
    return { reason: "move no longer available" };
  return { steps: current[choice][1] };
}
