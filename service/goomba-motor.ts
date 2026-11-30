import { observe, terrainCell } from "./smb3.ts";

export const goombaOrders = {
  stomp: "Stomp G1 and land beyond it.",
  spare: "Jump past G1 and leave it walking.",
};

export function bindGoomba(state) {
  const actor = state.nearby.find(
    (a) => a.id === 0x72 && a.state === 2 && a.dx > 0,
  );
  if (!actor) throw Error("No approaching live Goomba ahead");
  return { slot: actor.slot, id: actor.id };
}

function targetAt(state, target) {
  return state.nearby.find((a) => a.slot === target.slot && a.id === target.id);
}

export function goombaTerrain(packet, state, target) {
  const actor = targetAt(state, target),
    cart = Buffer.from(packet.cart, "base64");
  const feet = state.y + 32,
    enemyFeet = state.y + actor.dy + 16;
  const center = state.x + 8,
    end = state.x + actor.dx + 8;
  const lastCol = Math.floor(end / 16);
  const gaps = [];
  let gap;
  // Look down to the bottom of the horizontal room, so a lower floor is
  // distinguishable from an open pit. Bind any intervening far bank now.
  for (
    let col = Math.floor(center / 16);
    col <= Math.min(239, lastCol + 12);
    col++
  ) {
    if (col > lastCol && !gap) break;
    let empty = true;
    for (
      let row = Math.floor(Math.min(feet, enemyFeet) / 16);
      row < 27;
      row++
    ) {
      if (terrainCell(cart, col, row) !== ".") {
        empty = false;
        break;
      }
    }
    if (empty && !gap) {
      gap = { left: col * 16, right: null };
      gaps.push(gap);
    }
    if (!empty && gap) {
      gap.right = col * 16;
      gap = null;
    }
  }
  return { feet, enemyFeet, gaps };
}

// Follow the native grounded approach on the private fork. Sample actual
// takeoff frames on this support, stopping at contact or the first drop.
export async function measureRunway(host, packet, target) {
  const poses = [];
  for (let frames = 0; frames < 120; frames++) {
    const s = observe(packet),
      actor = targetAt(s, target);
    if (
      s.phase !== "level-play" ||
      !s.grounded ||
      s.wallClip ||
      !actor ||
      actor.state !== 2 ||
      actor.dx < 8
    )
      break;
    poses.push({
      frames,
      dx: actor.dx,
      dy: actor.dy - 16,
      closing: s.vx - actor.vx,
    });
    packet = await host.next({
      op: "step",
      mask: 130,
      frames: 1,
      preview: false,
    });
  }
  return poses;
}

export function* arcs(order, poses, terrain) {
  if (!poses.length) return;
  const lower = terrain.enemyFeet > terrain.feet + 8;
  if (lower && !terrain.gaps.length)
    yield { runup: 0, hold: 0, steering: "run" };
  // Rank actual launch poses by rough time to intercept. These estimates
  // only order probes. Native collision, enemy motion and footing decide.
  const holds = order === "stomp" ? [5, 2, 12, 22] : [22, 12, 5, 2];
  for (const steering of ["run", "brake"]) {
    for (const hold of holds) {
      const ranked = poses
        .map((p) => {
          const levelTime = order === "stomp" ? 13 + Math.min(hold, 18) : 9;
          const flight =
            (levelTime +
              Math.sqrt(Math.max(0, levelTime ** 2 + (8 * p.dy) / 0.3))) /
            2;
          return {
            runup: p.frames,
            error: Math.abs(p.dx - flight * Math.max(1, p.closing)),
          };
        })
        .sort((a, b) => a.error - b.error);
      // Include the lip and immediate launch even when timing estimates are poor.
      const choices = [ranked[0].runup, poses.at(-1).frames, 0];
      for (const p of ranked) {
        if (choices.every((t) => Math.abs(t - p.runup) >= 5))
          choices.push(p.runup);
        if (choices.length >= 12) break;
      }
      for (const runup of new Set(choices)) yield { runup, hold, steering };
    }
  }
}

export const frameLimit = 150;
export async function rollGoomba(
  host,
  packet,
  target,
  arc,
  onFrame,
  images = false,
  terrain = goombaTerrain(packet, observe(packet), target),
) {
  const start = observe(packet);
  let state = start,
    tookOff = false,
    supported = 0,
    stampedX = null,
    impact = false,
    settle = 0;
  for (let t = 1; t <= frameLimit; t++) {
    const actor = targetAt(state, target);
    let mask = 130;
    if (arc === "hopping") {
      // Fixed controller: keep running, press and hold jump once per landing.
      if (state.grounded && !(packet.mask & 1)) mask = 131;
      if (!state.grounded && packet.mask & 1) mask = 131;
    } else {
      const jumpFrame = t - arc.runup;
      if (jumpFrame > 0 && jumpFrame <= arc.hold) mask |= 1;
      // Reduce horizontal speed before a descending contact. Resume running
      // on the stomp bounce so Mario can reach a support beyond the enemy.
      if (
        arc.steering === "brake" &&
        tookOff &&
        stampedX === null &&
        actor?.dx <= 28 &&
        state.vx > 0
      )
        mask = (mask & 1) | 64;
    }
    if (settle) mask = 0;
    const prev = state;
    packet = await host.next({ op: "step", frames: 1, mask, preview: images });
    state = observe(packet);
    onFrame?.(packet, t, mask);
    const result = (outcome) => ({ outcome, packet, frames: t });
    if (state.phase === "dying" || state.lives < start.lives)
      return result("died");
    if (state.phase !== "level-play") return result("interrupted");
    const now = targetAt(state, target);
    if (stampedX === null) {
      if (!now || ![2, 3, 7].includes(now.state)) return result("target lost");
      if (!impact && now.state !== 2) {
        if (prev.vy <= 0 || Math.abs(32 - now.dy) > 16)
          return result("other contact");
        impact = true;
      }
      if (impact && now.state === 2) return result("other contact");
      if (now.state === 7) stampedX = state.x + now.dx;
    }
    tookOff ||= !state.grounded;
    const solid =
      state.grounded &&
      !state.wallClip &&
      [4, 11].some((offset) =>
        ["#", "="].includes(
          terrainCell(
            Buffer.from(packet.cart, "base64"),
            Math.floor((state.x + offset) / 16),
            Math.floor((state.y + 32) / 16),
          ),
        ),
      );
    supported = tookOff && solid ? supported + 1 : 0;
    const pastEnemy =
      stampedX !== null
        ? state.x >= stampedX + 24
        : now.state === 2 && now.dx <= -24;
    const beyond =
      pastEnemy &&
      terrain.gaps.every(
        (gap) => gap.right !== null && state.x + 4 >= gap.right,
      );
    if (settle) {
      if (!solid || !beyond) return result("unstable finish");
      if (++settle === 13) {
        if (stampedX !== null) return result("stomp");
        const cart = Buffer.from(packet.cart, "base64"),
          tx = state.x + now.dx,
          foot = state.y + now.dy + 16;
        const walkingOnTile = [3, 12].some((offset) =>
          ["#", "="].includes(
            terrainCell(
              cart,
              Math.floor((tx + offset) / 16),
              Math.floor(foot / 16),
            ),
          ),
        );
        return result(walkingOnTile ? "spare" : "Goomba lacks footing");
      }
    } else if (supported >= (arc === "hopping" ? 1 : 3)) {
      if (beyond) settle = 1;
      else if (arc !== "hopping") return result("landed short");
    }
  }
  return { outcome: "timed out", packet, frames: frameLimit };
}
