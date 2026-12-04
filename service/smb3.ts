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

export function observe(packet) {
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

export function describe(s) {
  if (!s) return "Waiting for the emulator.";
  switch (s.phase) {
    case "course-clear":
      return "Mario collected the goal card. The course-clear sequence is playing.";
    case "world-intro":
      return `World ${s.world} is opening. Map control will follow.`;
    case "map-return":
      return `Returning to the World ${s.world} map. Movement will resume when Mario stops.`;
    case "map-moving":
      return `Mario is moving between nodes on the World ${s.world} map.`;
    case "map-transition":
      return `World ${s.world} map transition (operation ${s.mapOp}).`;
    case "inventory":
      return `The World ${s.world} map inventory is open. Press B to close it.`;
    case "inventory-opening":
      return "The map inventory is opening.";
    case "inventory-closing":
      return "The map inventory is closing.";
    case "stage-entry":
      return "Entering the stage. Waiting for Mario to gain control.";
    case "dying":
      return s.death === "offscreen"
        ? "Mario fell offscreen and is losing a life."
        : s.death === "time-up"
          ? "Time ran out. Mario is losing a life."
          : "Mario is dying.";
    case "level-halted":
      return "Play is temporarily halted.";
  }
  if (s.clearedPanel === "1-1")
    return "The World 1-1 panel is cleared. Mario is back on the map.";
  if (s.mode === "map")
    return `World ${s.world} map. Mario is at (${s.x}, ${s.y}). Choose a direction or enter a stage.`;
  if (s.mode === "title")
    return "At the title. Press Start to begin a one-player game.";
  if (s.mode !== "level") return "The scene is changing.";
  const a = s.nearby.find((a) => a.state < 6);
  return (
    `${s.form} Mario is ${s.grounded ? "on the ground" : s.vy < 0 ? "rising" : "falling"}` +
    (a
      ? ` with a ${a.name} ${Math.abs(a.dx)} pixels to the ${a.dx < 0 ? "left" : "right"}`
      : " with no nearby active actors") +
    "." +
    (s.pipe ? " " + s.pipe.description : "") +
    (s.walker ? " " + s.walker.description : "") +
    (s.ledge ? " " + s.ledge.description : "") +
    describeGap(s.nextGap ?? s.floorGap) +
    (s.goalCard ? " " + s.goalCard : "")
  );
}

function describeGap(gap) {
  if (!gap) return "";
  const offset = (dx) =>
    dx === 0
      ? "at Mario's center"
      : Math.abs(dx) +
        " px " +
        (dx > 0 ? "right" : "left") +
        " of Mario's center";
  const drop = gap.rightY - gap.leftY;
  const height =
    drop === 0
      ? "level with the left bank"
      : Math.abs(drop) +
        " px " +
        (drop > 0 ? "lower" : "higher") +
        " than the left bank";
  return ` Floor gap ${gap.widthTiles} tiles wide. Its left edge is ${offset(gap.leftDx)}. Its right edge is ${offset(gap.rightDx)}, ${height}.`;
}

// The JPEG shows the scroll latched for the rendered frame. PRG1 RAM already
// holds the next horizontal scroll and its signed change ($0780).
export function gapOnFrame(packet, state) {
  if (!state.floorGap) return null;
  const r = Buffer.from(packet.ram, "base64");
  const cameraX = r[0xfd] + 256 * r[0x12] - signed(r[0x780]);
  const centerX = state.x + 8 - cameraX;
  const gap = state.floorGap;
  return {
    left: centerX + gap.leftDx,
    right: centerX + gap.rightDx,
    leftY: gap.leftY - r[0xfc],
    rightY: gap.rightY - r[0xfc],
  };
}
const hold = (mask, frames) => ({ mask, frames });

// A repeat button releases A on contact and presses it again one frame later.
// No object, position or terrain information is used by these controls.
function repeatJump(mask, press, duration, holdThroughFlight = false) {
  const steps = [{ ...hold(press === 24 ? mask | 1 : mask, 120), gate: { address: 0xd8, equals: 0 } }];
  for (let elapsed = 0; elapsed < duration; elapsed += press + 1)
    steps.push(hold(mask, 1), hold(mask | 1, press),
      { ...hold(holdThroughFlight ? mask | 1 : mask, 120), gate: { address: 0xd8, equals: 0 } });
  return steps;
}

// Direction and A are independent controls. Their Cartesian product is the
// same on the ground, in the air, and in front of every obstacle.
export function heldMoves(state, frames) {
  if (state.phase !== "level-play") return playerMoves(state, frames);
  const buttons = {};
  for (const [direction, mask] of [["left", 66], ["neutral", 0], ["right", 130]]) {
    const steer = direction === "neutral" ? "No horizontal input" : "Hold B and " + direction;
    buttons[direction + "_release"] = [steer + ", A released", [hold(mask, frames)]];
    buttons[direction + "_hold"] = [steer + ", full jumps", repeatJump(mask, 24, frames, true)];
    buttons[direction + "_tap"] = [steer + ", short jumps", repeatJump(mask, 6, frames)];
    buttons[direction + "_delay"] = [
      steer + ", 15 frames before starting full jumps",
      [hold(mask, 15), ...repeatJump(mask, 24, frames, true)],
    ];
  }
  return buttons;
}

export function canDecide(s) {
  return ["title", "map-ready", "inventory", "level-play"].includes(s.phase);
}
export function awaitingGoalPanel(order, origin) {
  return (
    origin?.stage === "1-1" &&
    /^(collect the goal card and return to the map|clear world 1-1)[.!]?$/i.test(
      order,
    )
  );
}
export function playerMoves(s, turnFrames = 0) {
  const list = { wait: ["Release the controller briefly", [hold(0, 15)]] };
  if (s.phase && !canDecide(s)) return list;
  if (s.phase === "inventory")
    return {
      ...list,
      close_inventory: [
        "Press B to close the map inventory",
        [hold(2, 2), hold(0, 12)],
      ],
    };
  if (s.mode === "title")
    list.start = ["Press Start once", [hold(8, 2), hold(0, 12)]];
  if (s.mode === "map") {
    for (const [name, mask] of [
      ["left", 64],
      ["right", 128],
      ["up", 16],
      ["down", 32],
      ["enter", 1],
    ]) {
      list[name] = ["Map " + name, [hold(mask, 3), hold(0, 14)]];
    }
  }
  if (s.mode === "level" && !s.halted) {
    const duration = Math.max(30, turnFrames);
    for (const [name, dir] of [
      ["left", 64],
      ["right", 128],
    ]) {
      const run = dir | 2;
      list["run_" + name] = ["Hold B and run " + name, [hold(run, duration)]];
      if (s.grounded) {
        list["jump_" + name] = [
          "Running jump " + name,
          [hold(dir | 2, 1), hold(dir | 3, 18), hold(dir | 2, 9)],
        ];
        list["jump_up_then_" + name] = [
          "Jump vertically for 8 frames then hold jump, run and " + name,
          [hold(0, 1), hold(1, 8), hold(run | 1, 16), hold(run, duration - 25)],
        ];
      } else {
        list["hold_jump_" + name] = [
          "Hold A and steer " + name + " with B held",
          [hold(run | 1, duration)],
        ];
      }
      // Ground contact is the only sensor for repeated jumps. Maintain A
      // while airborne, release it for a frame on landing, then press again.
      list["continuous_jumps_" + name] = [
        "Run " + name + " while repeatedly jumping at full height on each landing",
        repeatJump(run, 24, duration),
      ];
    }
    list.duck = ["Hold down", [hold(32, 24)]];
    if (s.grounded) {
      list.jump_up = ["Jump straight up", [hold(0, 1), hold(1, 18), hold(0, 9)]];
    } else {
      list.hold_jump = ["Hold A without horizontal steering", [hold(1, duration)]];
      for (const [name, mask] of [["left", 66], ["right", 130]]) {
        list[`jump_${name}_on_landing`] = [
          `Steer ${name} and jump on the first grounded frame (wait up to 60 frames).`,
          [hold(mask, 1), { ...hold(mask, 60), gate: { address: 0xd8, equals: 0 } },
            hold(mask | 1, 18), hold(mask, 9)],
        ];
      }
    }
  }
  return list;
}

// Assisted reference maneuvers for deterministic rehearsal and encounter fixtures.
export function moves(s) {
  const list = playerMoves(s);
  if (s.clearedPanel) delete list.enter;
  if (s.mode === "level" && !s.halted && (!s.phase || canDecide(s))) {
    if (s.pipe?.atFace && !s.pipe.plantAbove) {
      list.jump_across_pipe = [
        "Jump onto the clear pipe and keep running right through the landing.",
        [...list.jump_right[1], hold(130, 48)],
      ];
    }
    if (s.ledge && s.grounded && s.ledge.height <= 72 && s.ledge.dx <= 80) {
      list.jump_onto_ledge = [
        `Climb the ${s.ledge.height} px ledge blocking the way. Run to takeoff and hold right through the jump.`,
        [
          hold(130, 1),
          {
            ...hold(130, 55),
            gate: {
              lo: 0x90,
              hi: 0x75,
              at: Math.max(s.x, s.x + s.ledge.dx - 32),
            },
          },
          hold(131, 24),
          hold(130, 19),
        ],
      ];
    }
    const card = s.nearby.find((a) => a.id === 0x41 && a.state === 2);
    if (s.grounded && card?.dx <= -35 && card.dy === -48) {
      list.jump_back_to_card = [
        "Recover the missed goal card. Turn left, approach from the right, and jump into it to clear the course.",
        [
          hold(66, 1),
          {
            ...hold(66, 145),
            gate: { lo: 0x90, hi: 0x75, at_most: s.x + card.dx + 56 },
          },
          hold(67, 18),
          hold(66, 30),
        ],
      ];
    }
    if (
      s.grounded &&
      s.vx >= 0 &&
      card &&
      card.dx >= 42 &&
      card.dx <= 128 &&
      card.dy === -48
    ) {
      list.jump_to_card = [
        "Run right and jump into the goal card to collect it. The game then returns to the map automatically.",
        [
          hold(130, 1),
          {
            ...hold(130, 75),
            gate: { lo: 0x90, hi: 0x75, at: s.x + card.dx - 47 },
          },
          ...list.jump_right[1].slice(1),
        ],
      ];
    }
    const enemy = s.nearby.find(
      (a) =>
        a.name === "Goomba" &&
        a.state === 2 &&
        a.dx >= 50 &&
        a.dx <= 150 &&
        Math.abs(a.dy) <= 24,
    );
    const buildingSpeed = s.vx >= 0 && s.vx < 1.1 && s.walker?.dx > 96;
    if (buildingSpeed)
      list.run_right[0] =
        "Build running speed toward the distant walker. Reassess before takeoff.";
    if (
      !buildingSpeed &&
      s.grounded &&
      enemy &&
      (!s.walker || s.walker.dx >= enemy.dx)
    ) {
      const holdA =
        enemy.dx > 125 ? 18 : enemy.dx > 100 ? 9 : enemy.dx > 72 ? 4 : 1;
      list.stomp_right = [
        "Aim a running hop to land on the approaching Goomba",
        [hold(130, 1), hold(131, holdA), hold(130, 28)],
      ];
    }
    if (
      !buildingSpeed &&
      s.grounded &&
      s.vx >= 0 &&
      s.walker &&
      s.walker.dx <= 135 &&
      !list.stomp_right
    ) {
      // Initiate the jump within range even when the request arrives early.
      const takeoff = s.x + s.walker.dx - 56;
      list.jump_over_walker = [
        `Approach the ${s.walker.name}, then jump over it and keep running right. Avoids side contact.`,
        [
          hold(130, 1),
          ...(s.walker.dx > 56
            ? [
                {
                  ...hold(
                    130,
                    Math.ceil((s.walker.dx - 56) / Math.max(1, s.vx)) + 18,
                  ),
                  gate: { lo: 0x90, hi: 0x75, at: takeoff },
                },
              ]
            : []),
          hold(131, 18),
          hold(130, 21),
        ],
      ];
    }
    const landingThreat = s.nearby.find((a) => {
      if (
        !walkerIds.includes(a.id) ||
        a.state !== 2 ||
        a.dx < 8 ||
        a.dx > 140 ||
        a.dy < -16 ||
        a.dy > 96
      )
        return false;
      // Estimate descent to the enemy's elevation. Ignore a walker Mario
      // will already have passed by the time he can take off again.
      const fall = Math.max(0, a.dy - 16);
      const frames = s.grounded
        ? 0
        : (Math.sqrt(s.vy ** 2 + 0.8 * fall) - s.vy) / 0.4;
      const remaining = a.dx - (s.vx - a.vx) * frames;
      return remaining >= 12 && remaining <= 98;
    });
    const pit = s.nextGap ?? s.floorGap;
    if (
      list.jump_onto_ledge &&
      pit &&
      pit.leftDx > s.ledge.dx &&
      pit.leftDx - s.ledge.dx <= 90 &&
      pit.leftDx > 12 &&
      s.ledge.height <= 64 &&
      s.grounded
    ) {
      list.jump_ledge_then_gap = [
        "Climb the ledge, land on the steps and jump again at the bank to cross the pit immediately beyond.",
        [
          hold(130, 1),
          hold(131, 21),
          hold(130, 1),
          { ...hold(130, 65), gate: { address: 0xd8, equals: 0 } },
          {
            ...hold(130, 60),
            gate: { lo: 0x90, hi: 0x75, at: s.x + pit.leftDx - 18 },
          },
          hold(131, 24),
          hold(130, 24),
        ],
      ];
      delete list.jump_onto_ledge;
    }
    if (
      pit &&
      pit.leftDx >= -7 &&
      pit.leftDx <= (pit.rightY < pit.leftY ? 140 : 95) &&
      pit.rightDx > 0 &&
      s.vx >= 0 &&
      s.y + 32 <= pit.leftY + 1 &&
      (s.grounded ||
        ((s.vy >= 0 || pit.rightY < pit.leftY) &&
          s.y + 32 >= Math.min(pit.leftY, pit.rightY) - 80))
    ) {
      const elevated = pit.rightY < pit.leftY && s.y + 32 <= pit.rightY + 2;
      const takeoff = Math.max(s.x, s.x + pit.leftDx - (elevated ? 74 : 16));
      list.jump_across_gap = [
        `Clear the ${pit.widthTiles * 16} px floor gap. ` +
          (elevated
            ? "Jump from the elevated platform before running off it, keeping the arc low enough to pass under overhangs."
            : "Catch the landing if airborne, take off at the near bank, and steer across to the far bank."),
        [
          hold(130, 1),
          ...(!s.grounded
            ? [{ ...hold(130, 50), gate: { address: 0xd8, equals: 0 } }]
            : []),
          ...(takeoff > s.x
            ? [{ ...hold(130, 60), gate: { lo: 0x90, hi: 0x75, at: takeoff } }]
            : []),
          hold(131, elevated ? 12 : 24),
          hold(130, elevated ? 55 : 24),
        ],
      ];
      list.run_right[0] =
        "Keep running without preparing a jump. Mario can fall into the approaching pit.";
    }
    if (s.vx > 0 && landingThreat && (!s.grounded || landingThreat.dx <= 60)) {
      list.jump_on_landing = [
        `Keep running and jump as soon as Mario touches down to avoid the approaching ${landingThreat.name}. Can be queued in the air.`,
        [
          hold(130, 1),
          { ...hold(130, 45), gate: { address: 0xd8, equals: 0 } },
          hold(131, 18),
          hold(130, 12),
        ],
      ];
    }
    if (s.grounded && s.vx >= 0 && s.terrain.length) {
      const feet = s.terrain[4]; // Mario's origin is 32 px above his feet.
      const gap = feet.indexOf(".", 3);
      if (
        gap >= 3 &&
        feet[2] === "#" &&
        /^[#=]+$/.test(feet.slice(2, gap)) &&
        s.terrain[5][gap] !== "#"
      ) {
        const edge = (Math.floor((s.x + 8) / 16) + gap - 2) * 16;
        list.jump_at_edge = [
          "Run right and jump just before the approaching drop",
          [
            { ...hold(130, 55), gate: { lo: 0x90, hi: 0x75, at: edge - 24 } },
            hold(131, 18),
            hold(130, 10),
          ],
        ];
      }
    }
  }
  return list;
}

export function outcome(before, after) {
  if (!before) return "";
  if (after.lives < before.lives && before.mode !== "title")
    return "Mario lost a life.";
  if (before.mode !== after.mode) return describe(after);
  const phaseEvent =
    before.phase !== after.phase && after.phase !== "map-moving"
      ? describe(after)
      : "";
  if (after.mode !== "level" || after.phase === "dying") return phaseEvent;
  if (before.form !== after.form)
    return "Mario changed to " + after.form + " form.";
  if (before.coins !== after.coins) return "Mario collected a coin.";
  for (const a of after.nearby) {
    if (
      a.state === 7 &&
      before.nearby.some(
        (b) => b.slot === a.slot && b.id === a.id && b.state === 2,
      )
    )
      return "Mario stomped a " + a.name + ".";
  }
  return phaseEvent;
}

// This limited, local controller makes the integration testable without an API account.
export function rehearsal(order, s, options) {
  const t = order.toLowerCase();
  const first = (...names) =>
    names.find((n) => Object.hasOwn(options, n)) ?? "wait";
  if (s.mode === "title") return first("start");
  if (s.phase === "inventory")
    return /close|exit|back to (the )?map/.test(t)
      ? first("close_inventory")
      : "wait";
  if (s.mode === "map")
    return first(
      ...["enter", "up", "down", "left", "right"].filter((n) => t.includes(n)),
    );
  if (s.mode !== "level") return "wait";
  if (/(stop|wait|still)/.test(t)) return "wait";
  if (/(left|away|turn around|back)/.test(t)) return first("run_left");
  const a = s.nearby.find((a) => a.dx >= 0 && a.state === 2);
  if (t.includes("collect the goal card")) {
    return first("jump_to_card", "run_right");
  }
  if (/stomp|squash/.test(t) && options.stomp_right) return "stomp_right";
  if (/gap|pit/.test(t) && options.jump_at_edge) return "jump_at_edge";
  if (/(stomp|jump over)/.test(t) && a && a.dx > 12 && a.dx < 90)
    return first("jump_right", "run_right");
  if (/jump/.test(t) && !/over/.test(t))
    return first(/up|block/.test(t) ? "jump_up" : "jump_right", "run_right");
  if (/right|run|go|stomp|jump|forward/.test(t)) return first("run_right");
  return "wait";
}
