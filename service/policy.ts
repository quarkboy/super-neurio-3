import { awaitingGoalPanel, canDecide, moves, rehearsal } from "./smb3.ts";
import { jevChoice } from "./bridges.ts";

// Live play and frame-stepped trials offer and revalidate exactly the same choices.
export function decisionOptions(policy, state) {
  const options = Object.fromEntries(
    Object.entries(moves(state)).map(([name, move]) => [name, move[0]]),
  );
  if (policy === "jev") options.complete = "Observable goal has been achieved";
  return options;
}

export async function selectMove(
  policy,
  observation,
  options,
  signal,
  onResponse,
) {
  if (policy === "jev")
    return jevChoice(observation, options, signal, onResponse);
  return rehearsal(observation.order, observation.current, options);
}

export function validateMove(observation, timeline, now, choice) {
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
  const current = moves(now.state);
  if (!Object.hasOwn(current, choice))
    return { reason: "move no longer available" };
  return { steps: current[choice][1] };
}
