import { observe, terrainCell } from "./smb3.ts";

export const pipeOrders = {
  cross_pipe: "Jump across the pipe now, using the ordinary crossing.",
  avoid_plant: "Jump across now while avoiding the Piranha Plant.",
  land_on_pipe: "Jump onto the pipe lip.",
  wait_retraction:
    "Release the buttons until the plant retracts, up to 120 frames.",
};

// Each candidate is a single running jump. The only variable in this first
// library is how long A is held. Release A before the next decision.
export const jumpHolds = [8, 12, 16, 20, 24, 28, 36, 48];

export function bindPipe(state) {
  const pipe = state.pipe;
  if (!pipe || pipe.plantAbove == null)
    throw Error("Expected a pipe with a live plant");
  const left = state.x + 8 + pipe.leftDx;
  const plant = state.nearby.find(
    (a) =>
      a.state === 2 &&
      [0xa0, 0xa4, 0xa6].includes(a.id) &&
      state.x + a.dx === left + 8,
  );
  if (!plant) throw Error("Plant binding failed");
  return {
    left,
    right: left + pipe.rightDx - pipe.leftDx,
    top: pipe.top,
    slot: plant.slot,
    actor: plant.id,
  };
}

export function plantAt(state, target) {
  const actor = state.nearby?.find(
    (a) =>
      a.slot === target.slot &&
      a.id === target.actor &&
      a.state === 2 &&
      state.x + a.dx === target.left + 8,
  );
  return actor
    ? {
        above: Math.max(0, target.top - 1 - state.y - actor.dy),
        dx: actor.dx,
        dy: actor.dy,
      }
    : null;
}

export async function runPipeMove(host, packet, target, hold, capture) {
  const waiting = hold === null;
  const limit = waiting ? 120 : 100;
  let supported = 0,
    airborne = false;
  const start = observe(packet);
  const initialPlant = plantAt(start, target);
  if (waiting && (!initialPlant || initialPlant.above === 0))
    return {
      packet,
      outcome: initialPlant ? "retracted" : "target lost",
      frames: 0,
    };
  for (let frame = 1; frame <= limit; frame++) {
    const mask = waiting || supported ? 0 : frame <= hold ? 131 : 130;
    packet = await host.next({
      op: "step",
      mask,
      frames: 1,
      preview: Boolean(capture),
    });
    const state = observe(packet);
    capture?.(packet, frame, mask);
    const result = (outcome) => ({ packet, outcome, frames: frame });
    if (state.phase === "dying" || state.lives < start.lives)
      return result("died");
    if (state.phase !== "level-play") return result("interrupted");
    if (waiting) {
      const plant = plantAt(state, target);
      if (!plant) return result("target lost");
      if (!plant.above) return result("retracted");
      continue;
    }
    if (!state.grounded) airborne = true;
    supported =
      airborne && state.grounded && !state.wallClip ? supported + 1 : 0;
    if (supported < 3) continue;
    const cart = Buffer.from(packet.cart, "base64"),
      feet = state.y + 32;
    const onTile = [4, 11].some((offset) =>
      ["#", "="].includes(
        terrainCell(
          cart,
          Math.floor((state.x + offset) / 16),
          Math.floor(feet / 16),
        ),
      ),
    );
    if (!onTile) return result("other support");
    if (state.x + 4 >= target.right) return result("across");
    if (
      feet === target.top &&
      state.x + 11 >= target.left &&
      state.x + 4 < target.right
    )
      return result("pipe lip");
    return result("short");
  }
  return { packet, outcome: "timed out", frames: limit };
}
