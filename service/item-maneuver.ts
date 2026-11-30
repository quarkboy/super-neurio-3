import { jevRequest } from "./bridges.ts";

export const itemChoices = {
  continue: "Continue along the route to the right, passing the visible item.",
  pursue:
    "Follow the visible item to collect it, then continue along the route to the right.",
};

export function itemObservation(order, state, target) {
  return {
    order,
    mario: { form: state.form, vx: state.vx, grounded: state.grounded },
    item: { name: target.name, dx: target.dx, dy: target.dy, vx: target.vx },
    coordinates:
      "Distances are pixels from Mario. Positive X is right and positive Y is down.",
  };
}

export async function chooseItemManeuver(
  observation,
  reverse = false,
  signal = AbortSignal.timeout(15000),
) {
  const entries = Object.entries(itemChoices);
  const question = {
    type: "choice",
    instructions: "Which maneuver carries out the player's current order?",
    criteria: Object.fromEntries(reverse ? entries.reverse() : entries),
  };
  const reply = await jevRequest(observation, { maneuver: question }, signal);
  const choice = reply.answers?.maneuver?.choice;
  if (!Object.hasOwn(itemChoices, choice)) throw Error("Unknown item maneuver");
  return { choice, model: reply.model, criteria: question.criteria };
}

// Steer toward a moving item using relative position and measured velocity.
// This ground pursuit can intercept an item that falls off a ledge.
export function itemMask(choice, state, target) {
  if (state.phase !== "level-play") return 0;
  if (choice === "continue") {
    // Give an item travelling along the route room to move ahead before overtaking.
    if (
      target &&
      target.vx > 0 &&
      target.dx >= -8 &&
      target.dx < 48 &&
      target.dy >= -80 &&
      target.dy <= 24
    )
      return 0;
    return 130;
  }
  if (!target) return 130;
  if (choice !== "pursue") return 0;
  const offset = target.dx + (target.vx - state.vx) * 5;
  return Math.abs(offset) <= 2 ? 0 : offset > 0 ? 130 : 66;
}

export function simpleItemChoice(order) {
  if (/leave|skip|ignore|without|avoid|don't|do not|stay small/i.test(order))
    return "continue";
  if (/collect|grab|pick up|grow|get|take/i.test(order)) return "pursue";
  return "continue";
}

// The terrain grid is centered on Mario. He can still stand briefly with his
// center beyond the last tile because the outside of his foot overlaps it.
export function departingSupport(state, direction) {
  const row = state.terrain?.[4];
  if (!state.grounded || !row || !direction) return false;
  const next = 2 + Math.sign(direction);
  const supported = (tile) => tile === "#" || tile === "=";
  if (row[2] === ".")
    return row[next] === "." && supported(row[2 - Math.sign(direction)]);
  const offset = (state.x + 8) % 16;
  const distance = direction < 0 ? offset : 16 - offset;
  return (
    supported(row[2]) &&
    row[next] === "." &&
    distance <= 3 + state.vx ** 2 / 0.25
  );
}

export function createFootingMotor(
  onEvent = (_reason: string) => {},
  crossWalls = false,
) {
  let steer;
  let jumpFrames = 0;
  let jumped = false;
  let crossing = false;
  let previousChoice;
  return (choice, state, target) => {
    if (choice !== previousChoice) {
      steer = createItemMotor(onEvent);
      jumpFrames = 0;
      jumped = false;
      crossing = false;
      previousChoice = choice;
    }
    if (state.phase !== "level-play") return 0;
    if (choice === "wait") {
      if (departingSupport(state, state.vx)) return state.vx < 0 ? 130 : 66;
      return 0;
    }
    if (jumpFrames > 0) {
      jumpFrames--;
      return 131;
    }
    if (crossing && !state.grounded) return 130;
    crossing = false;
    const wall =
      state.terrain?.[3]?.[3] === "#" &&
      state.terrain?.[3]?.[2] === "." &&
      state.terrain?.[0]?.[3] === "." &&
      ["#", "="].includes(state.terrain?.[4]?.[4]);
    if (
      crossWalls &&
      wall &&
      state.grounded &&
      (choice === "continue" ||
        (choice === "pursue" && (!target || target.dx > 0)))
    ) {
      if (
        choice === "continue" &&
        target &&
        target.dx > 0 &&
        target.dx < 50 &&
        target.vx >= 0
      )
        return 0;
      crossing = true;
      jumpFrames = 21;
      onEvent("Jumping over the wall toward the supported landing.");
      return 131;
    }
    if (
      choice === "continue" &&
      !jumped &&
      state.grounded &&
      target &&
      (!crossWalls || target.vx <= 0) &&
      Math.abs(target.dx) <= 16 &&
      target.dy >= -36 &&
      target.dy <= -8 &&
      [3, 4].every((col) => ["#", "="].includes(state.terrain?.[4]?.[col]))
    ) {
      jumped = true;
      jumpFrames = 19;
      onEvent("Jumping right to bypass the nearby item over supported ground.");
      return 131;
    }
    return steer(choice, state, target);
  };
}

// Returning from a detour uses the route Mario came from. An edge on the
// onward route needs a traversal maneuver of its own.
export function createItemMotor(onAbandon = (_reason: string) => {}) {
  let returning = false;
  return (choice, state, target) => {
    if (choice !== "pursue") returning = false;
    if (state.phase !== "level-play") return 0;
    const mask = itemMask(choice, state, target);
    if (
      choice === "pursue" &&
      target &&
      state.grounded &&
      !returning &&
      mask === 66 &&
      state.vx < 0
    ) {
      const row = state.terrain?.[4];
      if (row && ["#", "="].includes(row[2])) {
        const within = (state.x + 8) % 16;
        for (let k = 1; k <= 2; k++) {
          if (row[2 - k] !== ".") continue;
          const distance = within + (k - 1) * 16;
          // Approximate stopping distance under opposite steering, plus two pixels.
          if (distance < 2 + state.vx ** 2 / 0.25) {
            returning = true;
            onAbandon("Braking at the edge of the supporting surface.");
          }
          break;
        }
      }
    }
    return returning ? 130 : mask;
  };
}
