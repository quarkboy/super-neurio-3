// These features change the observation or general interface description only.
// Each trial still receives the same button API, entrance, and objective.
export const variants = {
  control: [],
  checkpoints: ["checkpoint"],
  buttons: ["buttons"],
  physics: ["physics"],
  reference: ["checkpoint","cadence","buttons","physics","map","platforms","trajectory"],
  briefing: ["briefing"],
  map: ["map"],
  platforms: ["platforms"],
  history: ["memory"],
  trajectory: ["trajectory"],
  numeric: ["platforms", "numeric"],
  short: ["checkpoint", "cadence"],
  handbook: ["checkpoint", "buttons", "briefing"],
  spatial: ["checkpoint", "buttons", "map", "platforms"],
  notebook: ["checkpoint", "cadence", "map", "platforms", "memory", "briefing"],
  json: [
    "checkpoint",
    "cadence",
    "buttons",
    "briefing",
    "map",
    "platforms",
    "memory",
    "trajectory",
    "json",
  ],
  combined: [
    "checkpoint",
    "cadence",
    "buttons",
    "briefing",
    "map",
    "platforms",
    "memory",
    "trajectory",
  ],
};
const rules = {
  physics: "Movement reference measured for Small Mario from rest on flat ground. A one-frame A press rose 21 px and returned to the same height on frame 24. Holding A rose 71 px and landed on frame 55. Holding B and RIGHT from rest advanced 2, 10, and 43 px after 10, 20, and 40 frames. Initial speed, contact with terrain, and the camera limit can change those distances.",
  buttons:
    "LEFT and RIGHT steer, including in midair. B with a direction runs and builds speed. Press A while on footing to jump. Holding A affects jump height; release it before a fresh jump. Momentum persists when direction changes. DOWN crouches where possible or enters a pipe when aligned. UP enters a door or climbs where available. START pauses the console. SELECT has no normal movement function here. wait releases every button.",
  briefing:
    "World 1-4 is an outdoor rightward autoscroller with separated platforms above a pit. The camera reveals terrain over time. The right screen limit can restrict Mario’s speed in midair. A gap in the visible upper platforms can have another surface below it. Terrain beyond the screen is unknown.",
  checkpoint:
    "You choose when the script ends. If Mario is alive at its end, the game immediately pauses, shows the updated scene, and saves a checkpoint. If he dies midway, the remaining inputs are discarded. Only earlier surviving script endpoints are playable checkpoints.",
  cadence:
    "You can observe again after a fraction of a second (15 frames = 0.25 s, 30 = 0.5 s). A 300-frame script commits five seconds of inputs without a new observation. The same buttons may continue into the next script, including a held A. Choose the duration yourself.",
};
export function studyPacket(
  features,
  standard,
  { state, recent, checkpoints, language, remaining, history },
) {
  if (!features.length) return standard;
  const reference = features
    .filter((f) => Object.hasOwn(rules, f))
    .map((f) => rules[f]);
  const attempts = features.includes("memory")
    ? history
        .filter((e) => e.kind === "script" && e.origin === state.checkpoint)
        .slice(-5)
        .map((e) => ({ script: e.source, outcome: e.result }))
    : [];
  const lastRun = features.includes("trajectory")
    ? history.findLast((e) => e.kind === "script")
    : null;
  const trail = lastRun?.trail
    ? `Most recent executed script from checkpoint ${lastRun.origin}, sampled Mario positions (+frame:x,y): ${lastRun.trail}`
    : "";
  let footing;
  if (features.includes("footing")) {
    const scripts = history.filter((e) => e.kind === "script");
    const latest = scripts.at(-1);
    const origin = state.terminal ? latest?.origin : state.checkpoint;
    // After a rewind remember other branches even if they have slipped out of recent history.
    const earlier = scripts.filter((e) => e.origin === origin && e !== latest).slice(-3);
    footing = [...earlier, ...(latest ? [latest] : [])].map((e) => {
      const point = e.lastFooting;
      return {
        fromCheckpoint: e.origin,
        script: e.source,
        lastGroundContact: point
          ? `+${point.frame} frames from script start, feet at world x=${point.x}, y=${point.y}`
          : "never grounded during this script",
        outcome: e.result,
      };
    });
  }
  if (features.includes("json"))
    return JSON.stringify(
      {
        objective: state.objective,
        instructions: [language, ...reference],
        axes: "Positive x is right and positive y is down. One complete button state per hold.",
        turn: state.turn,
        frame: state.elapsed,
        checkpoint: state.checkpoint,
        terminal: state.terminal,
        playableCheckpoints: checkpoints,
        observation: state.scene.split("\n"),
        lastOutcome: state.previous,
        recent,
        earlierAttemptsFromHere: attempts,
        ...(trail ? { lastTrajectory: trail } : {}),
        ...(footing?.length ? { observedFooting: footing } : {}),
        remaining,
      },
      null,
      2,
    );
  const notes = reference.join("\n");
  return (
    standard +
    (footing?.length ? "\nFooting in previously executed scripts (includes the starting frame):\n" +
      footing.map((e) => `From ${e.fromCheckpoint}, ${e.script.replaceAll("\n"," / ")}: ${e.lastGroundContact}. Result: ${e.outcome}`).join("\n") : "") +
    (trail ? "\n" + trail : "") +
    (notes ? "\n" + notes : "") +
    (attempts.length
      ? "\nEarlier scripts from this checkpoint and their observed outcomes:\n" +
        attempts
          .map((a) => a.script.replaceAll("\n", " / ") + " → " + a.outcome)
          .join("\n")
      : "")
  );
}
