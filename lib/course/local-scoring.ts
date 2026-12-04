import { position, roomKey } from "../planner/course-motor.ts";
import { stageCombat } from "../planner/stage-combat.ts";
import { stageDistances, stageTile } from "../planner/stage-routes.ts";
import { cart, RAM, ram } from "../smb3/memory.ts";

// Reuse the already-sampled local moves if the short search has no plan.
// Score only improvements from the present position on the same room map.
export function localRecommendation(p, room, target, entries, forecasts) {
  if (!target) return null;
  const distance = target.kind
    ? (x: number, feet: number, _held: boolean) => Math.hypot(x - target.x, feet - target.y)
    : stageDistances(cart(p), room.width / 16, target, room.verticalRows);
  const pose = position(p);
  const held = (q) => ram(q).subarray(RAM.OBJ_STATE, 0x666).includes(4);
  const before = distance(pose.x, pose.feet, held(p));
  // Bowser is beaten by his own weight: each time he comes down he breaks the
  // castle bricks under him, and once he has broken through he falls. What
  // counts as progress against him is bricks gone from the arena floor (the
  // screen Mario is on), and Bowser gone.
  const bowser = stageCombat(p)?.name === "Bowser";
  const first = Math.floor(pose.x / 256) * 16;
  // Only the columns with nothing but brick down to the bottom let him
  // through: the floor is thick in the middle and stone under its edges.
  // Bricks there count in full, the rest a little, and with no brick to be
  // had the place to stand is over those columns, where he aims his jump.
  const nowCart = cart(p);
  const pit: number[] = [];
  if (bowser)
    for (let col = first + 1; col < first + 15; col++)
      // Still the place to lure him once every brick there is gone: he has
      // yet to come down on the hole.
      if ([24, 25, 26].every((row) => stageTile(nowCart, col, row, false) !== 0xe4)) pit.push(col);
  const pitX = pit.length ? (pit[0] + pit.at(-1)! + 1) * 8 : pose.x;
  // Once the hole is open he has to come down on it, and he comes down where
  // Mario is when he leaps. Mario cannot stand on a hole, but he can be in
  // the air over it: so he keeps jumping across.
  const holeOpen =
    bowser &&
    pit.length > 0 &&
    pit.every((col) => [24, 25, 26].every((row) => stageTile(nowCart, col, row, false) !== 0x9c));
  const crosses = (f, end) =>
    holeOpen &&
    (f.path ?? []).some(([x]) => x >= pit[0] * 16 && x < (pit.at(-1)! + 1) * 16) &&
    (end.x < pit[0] * 16 - 4 || end.x > (pit.at(-1)! + 1) * 16 + 4);
  const bricks = (q) => {
    const c = cart(q);
    let n = 0;
    for (let row = 20; row < 27; row++)
      for (let col = first; col < first + 16; col++)
        if (stageTile(c, col, row, false) === 0x9c) n += pit.includes(col) ? 1 : 0.15;
    return n;
  };
  const standing = bowser ? bricks(p) : 0;
  if (bowser && process.env.COURSE_DEBUG) {
    const r = ram(p);
    const i = [0, 1, 2, 3, 4, 5, 6, 7].find(
      (k) => r[RAM.OBJ_ID + k] === 0x18 && r[RAM.OBJ_STATE + k] !== 0,
    );
    let floor = "";
    for (const row of [24, 25, 26]) {
      for (let col = first; col < first + 16; col++)
        floor +=
          stageTile(nowCart, col, row, false) === 0x9c
            ? "#"
            : stageTile(nowCart, col, row, false) === 0xe4
              ? "="
              : ".";
      floor += " ";
    }
    console.error(
      `BOWSERPOS mario ${pose.x},${pose.feet} bowser ${
        i === undefined
          ? "none"
          : `${r[RAM.OBJ_X_LO + i] + 256 * r[RAM.OBJ_X_HI + i]},${r[RAM.OBJ_Y_LO + i] + 256 * r.readInt8(RAM.OBJ_Y_HI + i)} vy ${r.readInt8(0xd0 + i)}`
      } floor ${floor}`,
    );
  }
  const bowserThere = (q) => {
    const r = ram(q);
    return [0, 1, 2, 3, 4, 5, 6, 7].some(
      (i) =>
        r[RAM.OBJ_ID + i] === 0x18 &&
        r[RAM.OBJ_STATE + i] !== 0 &&
        r[RAM.OBJ_Y_LO + i] + 256 * r.readInt8(RAM.OBJ_Y_HI + i) <= 432,
    );
  };
  const wantsShell = distance(pose.x, pose.feet, true) < distance(pose.x, pose.feet, false);
  let best = null;
  for (const [i, [id, move]] of entries.entries()) {
    const f = forecasts[i];
    const risk = f?.rng;
    if (f && (!risk.survived || roomKey(f) !== room.key)) continue;
    const end = move.estimate?.end ?? position(f);
    const cost = distance(end.x, end.feet, f ? held(f) : held(p));
    const progress = Number.isFinite(before) && Number.isFinite(cost) ? before - cost : 0;
    const prerequisite =
      wantsShell && (move.brokeBrick || move.pickedUpShell || move.stunnedNewShell);
    const gain =
      // Against Bowser, where Mario stands matters less than staying alive
      // near him: closing the distance is worth little.
      (bowser
        ? Math.max(-30, Math.min(30, Math.abs(pose.x - pitX) - Math.abs(end.x - pitX)))
        : progress) +
      (prerequisite ? 100 : 0) +
      (risk?.boss_hits ?? 0) * 40 +
      (risk?.objectives ?? 0) * 100 +
      (bowser && f
        ? 120 * (standing - bricks(f)) + (bowserThere(f) ? 0 : 1000) + (crosses(f, end) ? 60 : 0)
        : 0);
    if (bowser && process.env.COURSE_DEBUG)
      console.error(
        `BOWSER ${id} ${move.kind} end ${end.x},${end.feet} gain ${Math.round(gain)} bricks ${standing}>${f ? bricks(f) : "?"} there ${f ? bowserThere(f) : "?"} pit ${pit.join(",")} surv ${risk?.survived}/${risk?.samples}`,
      );
    // Against Bowser, holding the spot over the bricks is itself the move
    // while nothing is breaking; the first item of the menu is not.
    if (gain <= 0 && !(bowser && gain > -6)) continue;
    const score = !risk
      ? gain
      : gain * (risk.survived / risk.samples) -
        (120 * (risk.samples - risk.survived + risk.damaged)) / risk.samples;
    if ((score > 0 || (bowser && score > -6)) && (!best || score > best.score))
      best = { id, score, end, prerequisite };
  }
  return best;
}
