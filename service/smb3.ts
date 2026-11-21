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
  0x41: "goal card",
  11: "1-Up mushroom",
  13: "Super Mushroom",
  108: "green Koopa",
  109: "red Koopa",
  114: "Goomba",
  115: "Paragoomba",
  116: "Paragoomba",
};
const signed = (n) => (n < 128 ? n : n - 256);

// In horizontal rooms each 256px screen is a 16 by 27 metatile page.
function tileAt(cart, col, row) {
  if (col < 0 || col >= 240 || row < 0 || row >= 27) return undefined;
  return cart[Math.floor(col / 16) * 432 + row * 16 + (col % 16)];
}

// Only report openings through the base floor of horizontal plains rooms.
// Requiring sky ($80) between both banks avoids calling water or a lower shelf a pit.
function nearbyFloorGap(cart, center) {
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
    if (distance < best) {
      best = distance;
      nearest = { widthTiles: right - left, leftDx, rightDx, leftY, rightY };
    }
    left = right - 1;
  }
  return nearest;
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

export function observe(packet) {
  const r = Buffer.from(packet.ram, "base64"),
    cart = Buffer.from(packet.cart, "base64");
  const coord = (lo, hi) => r[lo] + 256 * r[hi];
  const mode =
    r[0x100] === 0x20
      ? "title"
      : ![0xc0, 0x80].includes(r[0x100])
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
        name: actors[id] ?? "actor " + id,
        state,
        dx,
        dy,
        vx: signed(r[0xbe + i]) / 16,
      });
  }
  nearby.sort((a, b) => Math.abs(a.dx) - Math.abs(b.dx));
  // Horizontal stages store 16 x 27 metatiles per screen. A vertical stage has a different layout.
  const terrain = [];
  if (!r[0x3ef]) {
    for (let row = -2; row <= 4; row++) {
      let line = "";
      for (let col = -2; col <= 7; col++) {
        const tx = Math.floor((x + 8) / 16) + col,
          ty = Math.floor(y / 16) + row;
        const tile = tileAt(cart, tx, ty);
        if (tile === undefined) {
          line += "?";
          continue;
        }
        const q = tile >> 6;
        line +=
          tile >= cart[0x1e98 + q] ? "#" : tile >= cart[0x1e94 + q] ? "=" : ".";
      }
      terrain.push(line);
    }
  }
  return {
    ...base,
    ...(in11 ? { stage: "1-1" } : {}),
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
    form: forms[r[0xed]] ?? "unknown",
    halted: !!r[0xce],
    nearby,
    terrain,
    ...(r[0x70a] === 1 && !r[0x3ef]
      ? { floorGap: nearbyFloorGap(cart, x + 8) }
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
    describeGap(s.floorGap)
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
export function canDecide(s) {
  return ["title", "map-ready", "inventory", "level-play"].includes(s.phase);
}
export function awaitingGoalPanel(order, origin) {
  return (
    origin?.stage === "1-1" &&
    /^collect the goal card and return to the map[.!]?$/i.test(order)
  );
}
export function moves(s) {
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
      if (name === "enter" && s.clearedPanel) continue;
      list[name] = ["Map " + name, [hold(mask, 3), hold(0, 14)]];
    }
  }
  if (s.mode === "level" && !s.halted) {
    for (const [name, dir] of [
      ["left", 64],
      ["right", 128],
    ]) {
      list["run_" + name] = ["Hold B and run " + name, [hold(dir | 2, 30)]];
      if (s.grounded)
        list["jump_" + name] = [
          "Running jump " + name,
          [hold(dir | 2, 1), hold(dir | 3, 18), hold(dir | 2, 9)],
        ];
    }
    const card = s.nearby.find((a) => a.id === 0x41 && a.state === 2);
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
    if (s.grounded && enemy) {
      const holdA =
        enemy.dx > 125 ? 18 : enemy.dx > 100 ? 9 : enemy.dx > 72 ? 4 : 1;
      list.stomp_right = [
        "Aim a running hop to land on the approaching Goomba",
        [hold(130, 1), hold(131, holdA), hold(130, 28)],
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
    list.duck = ["Hold down", [hold(32, 24)]];
    if (s.grounded)
      list.jump_up = [
        "Jump straight up",
        [hold(0, 1), hold(1, 18), hold(0, 9)],
      ];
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
