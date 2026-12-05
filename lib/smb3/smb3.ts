// RAM symbols for the US PRG1 revision, named in Captain Southbird's disassembly.
export const payloadHash =
  "959fdd32c71735d6fb2bd16a646d39f4ee65623273dd035e6a968e991bd13ef8";
const forms = [
  "Small",
  "Super",
  "Fire",
  "Raccoon",
  "Frog",
  "Tanooki",
  "Hammer",
];
const actors = {
  0x0e: "Koopaling",
  0x26: "riding log platform",
  0x2c: "cloud lift",
  0x2f: "Boo",
  0x27: "horizontally moving platform",
  0x28: "vertically moving platform",
  0x36: "wooden platform",
  0x37: "oscillating log platform",
  0x38: "vertically oscillating platform",
  0x3a: "falling platform",
  0x3c: "track log platform",
  0x3e: "floating wooden platform",
  0x3f: "Dry Bones",
  0x44: "track log platform",
  0x4a: "fortress orb",
  0x4b: "Boom Boom",
  0x4c: "flying Boom Boom",
  0x52: "treasure chest",
  0x54: "falling donut lift",
  0x55: "Bob-omb",
  0x5a: "rotating fire disc",
  0x5b: "rotating fire disc",
  0x81: "Hammer Bro",
  0x82: "Boomerang Bro",
  0x8a: "Thwomp",
  0x9e: "lava fireball",
  0xad: "Rocky Wrench",
  0x41: "goal card",
  0xa6: "Venus Fire Trap",
  0xa0: "green Piranha Plant",
  0xa1: "upside-down green Piranha Plant",
  0xa2: "red Piranha Plant",
  0xa3: "upside-down red Piranha Plant",
  0xa4: "green fire Piranha Plant",
  0xa5: "upside-down green fire Piranha Plant",
  110: "hopping green Paratroopa",
  111: "red Paratroopa",
  11: "1-Up mushroom",
  12: "Starman",
  13: "Super Mushroom",
  0x19: "Fire Flower",
  0x1e: "Super Leaf",
  108: "green Koopa",
  109: "red Koopa",
  0x70: "Buzzy Beetle",
  114: "Goomba",
  115: "Paragoomba",
  116: "Paragoomba",
};
const signed = (n) => (n < 128 ? n : n - 256);
const walkerIds = [108, 109, 110, 114, 115, 116];
export const actorName = (id: number) => actors[id] ?? "actor " + id;

// In horizontal rooms each 256px screen is a 16 by 27 metatile page.
export function tileAt(cart, col, row) {
  if (col < 0 || col >= 240 || row < 0 || row >= 27) return undefined;
  return cart[Math.floor(col / 16) * 432 + row * 16 + (col % 16)];
}

export function terrainCell(cart, col, row) {
  const tile = tileAt(cart, col, row);
  if (tile === undefined) return "?";
  const q = tile >> 6;
  return tile >= cart[0x1e98 + q] ? "#" : tile >= cart[0x1e94 + q] ? "=" : ".";
}

// PRG008 Player_DetectSolids samples both feet before correcting X by one
// pixel at a wall. Player_InAir can then be cleared using the old foot tile.
// Use the resolved X (after fractional movement and push-out) to check which
// tiles the same two probes actually stand on. Slopes use different probes.
export function pushedOffWall(r, cart, x, y) {
  if (r[0xd8] || r[0x563] || r[0x3ef]) return false;
  const wallSolid = (tile) => tile >= cart[0x1e98 + (tile >> 6)];
  if (!wallSolid(r[0x605]) && !wallSolid(r[0x606])) return false;
  const row = Math.floor((y + 32) / 16);
  const left = x + 4, right = x + 11;
  const cell = (px) => terrainCell(cart, Math.floor(px / 16), row);
  if (cell(left) !== "." || cell(right) !== ".") return false;
  // Only the outside foot could have crossed this boundary in the correction.
  return (
    (wallSolid(r[0x603]) && tileAt(cart, Math.floor((left - 1) / 16), row) === r[0x603]) ||
    (wallSolid(r[0x604]) && tileAt(cart, Math.floor((right + 1) / 16), row) === r[0x604])
  );
}

// A walker can be on a lower platform even when it is directly ahead in X.
// Compare vertical origins and allow for the 16 px offset of a small walker.
function approachingWalker(nearby, vx) {
  for (const a of nearby) {
    if (!walkerIds.includes(a.id) || a.state !== 2 || a.dx <= 0 || a.dx > 145)
      continue;
    if (a.dy < -20 || a.dy > 40) continue;
    const closing = vx - a.vx;
    const frames =
      closing > 0 ? Math.max(0, Math.floor((a.dx - 12) / closing)) : null;
    const group =
      nearby.filter(
        (b) =>
          b.state === 2 &&
          walkerIds.includes(b.id) &&
          b.dx > a.dx &&
          b.dx - a.dx <= 120 &&
          Math.abs(b.dy - a.dy) <= 24,
      ).length > 0;
    return {
      name: a.name,
      dx: a.dx,
      dy: a.dy,
      frames,
      group,
      description:
        `A ${a.name} is ${a.dx} px to the right.` +
        (group
          ? " Another enemy is close behind it."
          : "") +
        (frames === null
          ? ""
          : ` Estimated time to contact at current speeds is ${frames} frames.`),
    };
  }
  return null;
}

// Upright plains pipe: a paired cap above matching rows of shaft.
function nearbyPipes(cart, x, feet, grounded, actors) {
  const pipes = [];
  const center = x + 8;
  const col = Math.floor(center / 16);
  for (let left = Math.max(0, col - 1); left <= col + 8; left++) {
    for (let row = 0; row < 26; row++) {
      if (
        tileAt(cart, left, row) !== 0xb1 ||
        tileAt(cart, left + 1, row) !== 0xb2
      )
        continue;
      let bottom = row + 1;
      while (
        tileAt(cart, left, bottom) === 0xba &&
        tileAt(cart, left + 1, bottom) === 0xbb
      )
        bottom++;
      const top = row * 16,
        height = (bottom - row) * 16;
      const leftDx = left * 16 - center,
        rightDx = leftDx + 32;
      const plant = actors.find(
        (a) =>
          [0xa0, 0xa4, 0xa6].includes(a.id) &&
          a.state === 2 &&
          x + a.dx === left * 16 + 8,
      );
      // The fully lowered plant origin rests one pixel above the cap.
      const plantAbove = plant
        ? Math.max(0, top - 1 - (feet - 32 + plant.dy))
        : null;
      const atFace = grounded && feet > top && leftDx >= 0 && leftDx <= 6;
      const onTop = grounded && feet === top && leftDx <= 5 && rightDx >= -5;
      let description = `Upright pipe, 32 px wide and ${height} px high. From Mario's center its left and right edges are ${leftDx} and ${rightDx} px (positive is right).`;
      if (plant)
        description += plantAbove
          ? ` A ${plant.name} protrudes ${plantAbove} px above the opening.`
          : ` The ${plant.name} is retracted.`;
      if (onTop) description += " Mario is on the pipe.";
      else if (atFace)
        description += " Mario is against the left wall.";
      pipes.push({
        leftDx,
        rightDx,
        top,
        height,
        plantAbove,
        atFace,
        onTop,
        description,
      });
    }
  }
  return pipes;
}

// Only report openings through the base floor of horizontal plains rooms.
// Requiring sky ($80) between both banks avoids calling water or a lower shelf a pit.
function nearbyFloorGap(cart, center, aheadOnly = false) {
  const isSolid = (tile) =>
    tile !== undefined && tile >= cart[0x1e98 + (tile >> 6)];
  function bankY(col) {
    let row = 26;
    if (!isSolid(tileAt(cart, col, row))) return null;
    while (row > 0 && isSolid(tileAt(cart, col, row - 1))) row--;
    return row * 16;
  }
  const col = Math.floor(center / 16);
  let nearest = null,
    best = Infinity;
  for (let left = Math.max(1, col - 12); left <= col + 10; left++) {
    if (tileAt(cart, left, 26) !== 0x80) continue;
    const leftY = bankY(left - 1);
    if (leftY === null) continue;
    let right = left + 1;
    while (tileAt(cart, right, 26) === 0x80) right++;
    const rightY = bankY(right);
    if (rightY === null || right > col + 12) continue;
    let open = true;
    for (let x = left; x < right && open; x++) {
      for (let y = Math.min(leftY, rightY) / 16; y < 26; y++) {
        if (tileAt(cart, x, y) !== 0x80) {
          open = false;
          break;
        }
      }
    }
    if (!open) continue;
    const leftDx = left * 16 - center,
      rightDx = right * 16 - center;
    const distance = Math.max(leftDx, -rightDx, 0);
    if (distance < best && (!aheadOnly || leftDx >= -7)) {
      best = distance;
      nearest = { widthTiles: right - left, leftDx, rightDx, leftY, rightY };
    }
    left = right - 1;
  }
  return nearest;
}

function raisedObstacle(cart, x, y) {
  const feet = y + 32;
  const row = Math.floor((feet - 1) / 16);
  const solid = (col, r) => {
    const tile = tileAt(cart, col, r);
    return tile !== undefined && tile >= cart[0x1e98 + (tile >> 6)];
  };
  const center = x + 8;
  const col = Math.floor(center / 16);
  for (let c = col + 1; c <= col + 6; c++) {
    if (!solid(c, row)) continue;
    let top = row;
    while (top > 0 && solid(c, top - 1)) top--;
    const height = feet - top * 16,
      dx = c * 16 - center;
    return {
      dx,
      height,
      description:
        `A solid ledge rises ${height} px, ${dx} px to the right.` +
        (dx <= 6 ? " Mario is pressed against it." : ""),
    };
  }
  return null;
}

function mapPhase(r, operation) {
  // The map renderer is active long before directional input is accepted.
  if (operation === 0x0d) {
    if (r[0x5f2]) return r[0x3e6] === 4 ? "inventory" : "inventory-opening";
    if (r[0x3e6]) return "inventory-closing";
    return r[0x7b] ? "map-moving" : "map-ready";
  }
  if (operation === 0) return "world-intro";
  if ([2, 0x0b, 0x0c].includes(operation)) return "map-return";
  return operation === 0x10 ? "stage-entry" : "map-transition";
}

export function movingCeiling(r: Buffer, cart: Buffer) {
  // Mode 3 lowers a spiked ceiling and mode 4 raises a Boo room. Both draw the
  // floor as a separate layer, offset from Mario's position by the scroll.
  return r[0x100] === 0xa0 && Boolean(r[0x70a]) && !r[0x3de] && [3, 4].includes(cart[0x1a01]);
}

// PRG009 shares its enable flag between forced travel, moving ceilings and
// floating water. Only forced camera travel calls for a survival objective.
export function forcedScroll(packet) {
  const r = Buffer.from(packet.ram, "base64");
  if (!r[0x70a] || !r[0x580] || r[0xf1] || r[0x3de]) return false;
  const c = Buffer.from(packet.cart, "base64");
  if (c[0x1974] & 128) return false;
  const mode = c[0x1a01];
  if (mode === 2) return c[0x1a04] < 5; // Up-right scroll completes its fifth section.
  // A Boo room rises to its upper door. The rise can stop a few pixels short
  // of the top (World 6 fortress 3 stops at 13), so the last tile counts as arrived.
  if (mode === 4) return r[0xfc] > 16;
  if (mode > 1) return false;
  // Horizontal programs zero HVel at the end. Ships can keep bobbing in
  // their idle loop afterwards. Zero velocity mid-program is ordinary.
  if (c[0x1a0e]) return true;
  if (c[0x1a05] === 255 && [3,4].includes(c[0x1a04])) return false;
  return Boolean(c[0x1a05] || c[0x1a08] || (!r[0xfd] && !r[0x12]));
}

export type Observation = {
  mode: string;
  world: number;
  lives: number;
  coins: number;
  phase: string;
  mapOp?: number;
  clearedPanel?: string;
  stage?: string;
  rightScrollRoom?: number;
  cameraVx?: number;
  death?: string;
  x?: number;
  y?: number;
  vx?: number;
  vy?: number;
  grounded?: boolean;
  wallClip?: boolean;
  form?: string;
  halted?: boolean;
  nearby?: any[];
  pipe?: any;
  pipes?: any[];
  walker?: any;
  goalCard?: string;
  ledge?: any;
  terrain?: string[];
  floorGap?: any;
  nextGap?: any;
  gapBehind?: string;
};

export function observe(packet): Observation {
  const r = Buffer.from(packet.ram, "base64"),
    cart = Buffer.from(packet.cart, "base64");
  const coord = (lo, hi) => r[lo] + 256 * r[hi];
  const mode =
    r[0x100] === 0x20
      ? "title"
      : ![0xc0, 0x80].includes(r[0x100]) &&
          !movingCeiling(r,cart)
        ? "transition"
        : r[0x70a] === 0
          ? "map"
          : "level";
  const base = {
    mode,
    world: r[0x727] + 1,
    lives: r[0x736],
    coins: cart[0x1da2],
  };
  const mapOp = r[0x729];
  if (mode === "map") {
    const phase = mapPhase(r, mapOp);
    const x = coord(0x79, 0x77),
      y = r[0x75];
    const cleared11 =
      phase === "map-ready" &&
      base.world === 1 &&
      x === 64 &&
      y === 32 &&
      r[0xe5] === 0 &&
      !!(cart[0x1d04] & 0x80);
    return {
      ...base,
      phase,
      mapOp,
      x,
      y,
      ...(cleared11 ? { clearedPanel: "1-1" } : {}),
    };
  }
  if (mode !== "level") return { ...base, phase: mode };
  const x = coord(0x90, 0x75),
    y = coord(0xa2, 0x87);
  const in11 =
    base.world === 1 &&
    r[0x70a] === 1 &&
    cart[0x1976] === 32 &&
    cart[0x1978] === 0 &&
    cart[0x197a] === 64;
  const nearby = [];
  for (let i = 0; i < 8; i++) {
    const state = r[0x661 + i],
      id = r[0x671 + i];
    const dx = coord(0x91 + i, 0x76 + i) - x,
      dy = coord(0xa3 + i, 0x88 + i) - y;
    if (state && Math.abs(dx) <= 240 && Math.abs(dy) <= 208)
      nearby.push({
        slot: i,
        id,
        name: actorName(id),
        state,
        dx,
        dy,
        vx: signed(r[0xbe + i]) / 16,
      });
  }
  nearby.sort((a, b) => Math.abs(a.dx) - Math.abs(b.dx));
  const pipes = in11 && !r[0x3ef] ? nearbyPipes(cart, x, y + 32, !r[0xd8], nearby) : [];
  const pipe = pipes[0];
  const walker = in11 && approachingWalker(nearby, signed(r[0xbd]) / 16);
  const goalCard = nearby.find((a) => a.id === 0x41 && a.state === 2);
  const ledge =
    in11 && !r[0x3ef] && !r[0xd8] && !pipe && raisedObstacle(cart, x, y);
  const plains = r[0x70a] === 1 && !r[0x3ef];
  const floorGap = plains && nearbyFloorGap(cart, x + 8);
  const nextGap =
    floorGap && floorGap.leftDx < -7 && nearbyFloorGap(cart, x + 8, true);
  // Horizontal stages store 16 x 27 metatiles per screen. A vertical stage has a different layout.
  const terrain = [];
  if (!r[0x3ef]) {
    for (let row = -2; row <= 4; row++) {
      let line = "";
      for (let col = -2; col <= 7; col++) {
        const tx = Math.floor((x + 8) / 16) + col,
          ty = Math.floor(y / 16) + row;
        line += terrainCell(cart, tx, ty);
      }
      terrain.push(line);
    }
  }
  return {
    ...base,
    ...(in11 ? { stage: "1-1" } : {}),
    // PRG009 AScroll_MovePlayer tests Player_SpriteX against 224 before
    // matching outward velocity to Level_AScrlHVel. Sprite X is a byte,
    // so exclude an offscreen-left player whose coordinate wrapped around.
    ...(r[0x580] && r[0x5fc] > 0 && r[0x5fc] < 128 && !r[0xf1] &&
      x >= coord(0xfd, 0x12) - r.readInt8(0x780) && !(cart[0x1974] & 128)
      ? { rightScrollRoom: Math.max(0, 224 - r[0xab]),
          cameraVx: cart.readInt8(0x1a0e) / 16 }
      : {}),
    phase:
      cart[0x1974] & 0x80
        ? "course-clear"
        : r[0xf1]
          ? "dying"
          : r[0xce]
            ? "level-halted"
            : // Player_XStart is zero during the verified 1-1 entrance initialization.
              in11 && !r[0xeb]
              ? "stage-entry"
              : "level-play",
    ...(r[0xf1]
      ? {
          death:
            { 1: "dying", 2: "offscreen", 3: "time-up" }[r[0xf1]] ?? "unknown",
        }
      : {}),
    x,
    y,
    vx: signed(r[0xbd]) / 16,
    vy: signed(r[0xcf]) / 16,
    grounded: !r[0xd8],
    wallClip: pushedOffWall(r, cart, x, y),
    form: forms[r[0xed]] ?? "unknown",
    halted: !!r[0xce],
    nearby,
    ...(pipe ? { pipe } : {}),
    ...(pipes.length ? { pipes } : {}),
    ...(walker ? { walker } : {}),
    ...(goalCard
      ? {
          goalCard: `The suspended goal card is ${Math.abs(goalCard.dx)} px to Mario's ${goalCard.dx < 0 ? "left" : "right"} and ${Math.abs(goalCard.dy)} px ${goalCard.dy < 0 ? "above" : "below"} his origin. Contact with the card ends the stage.`,
        }
      : {}),
    ...(ledge ? { ledge } : {}),
    terrain,
    ...(plains ? { floorGap } : {}),
    ...(nextGap ? { nextGap } : {}),
    ...(in11 && floorGap && floorGap.rightDx < 0 && !nextGap
      ? {
          gapBehind:
            "Mario has already crossed the reported floor gap. Both banks are behind him to the left.",
        }
      : {}),
  };
}
