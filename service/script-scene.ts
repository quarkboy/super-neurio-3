import { observe, terrainCell, tileAt } from "./smb3.ts";
import { buttonNames } from "./button-script.ts";

// The status bar occupies the bottom of the video.
export function scriptScene(
  packet,
  lastMask,
  format = "map",
  stage = "1-1",
  features = [],
) {
  const s = observe(packet);
  if (s.mode !== "level") return s.phase;
  const r = Buffer.from(packet.ram, "base64"),
    cart = Buffer.from(packet.cart, "base64");
  const left = r[0xfd] + 256 * r[0x12] - r.readInt8(0x780),
    top = r[0xfc];
  const col = Math.floor(left / 16),
    row = Math.floor(top / 16);
  const rows = Array.from(
    { length: Math.ceil(((top % 16) + 192) / 16) },
    (_, dy) =>
      Array.from({ length: Math.ceil(((left % 16) + 256) / 16) }, (_, dx) =>
        terrainCell(cart, col + dx, row + dy),
      ),
  );
  // Read exposed tops before plotting sprites. Intervals use world pixels,
  // clipped to the visible rectangle, with a half-open horizontal extent.
  const center = s.x + 8,
    feet = s.y + 32;
  const surfaces = [];
  const spans = [];
  for (let dy = 0; dy < rows.length; dy++) {
    const y = (row + dy) * 16;
    if (y < top || y >= top + 192) continue;
    const surface = (dx) => {
      const cell = rows[dy][dx];
      if (cell !== "#" && cell !== "=") return null;
      const above = terrainCell(cart, col + dx, row + dy - 1);
      return cell === "#" && above === "#" ? null : cell;
    };
    for (let dx = 0; dx < rows[dy].length; ) {
      const start = dx++,
        type = surface(start);
      if (!type) continue;
      while (dx < rows[dy].length && surface(dx) === type) dx++;
      const from = Math.max(left, (col + start) * 16) - center;
      const to = Math.min(left + 256, (col + dx) * 16) - center;
      if (features.includes("platforms"))
        spans.push({ from, to, dy: y - feet });
      surfaces.push(
        `${type === "#" ? "solid" : "one-way"} [${from},${to}) at ${y - feet}`,
      );
    }
  }
  const annotatedMap = features.includes("map");
  if (annotatedMap && r[0x70a] === 4) {
    for (let dy = 0; dy < rows.length; dy++) {
      for (let dx = 0; dx < rows[dy].length; dx++) {
        const tile = tileAt(cart, col + dx, row + dy);
        if (tile === 0x5b) rows[dy][dx] = "D";
        else if (tile === 0x66) rows[dy][dx] = "!";
        else if (tile >= 0x60 && tile <= 0x65) rows[dy][dx] = "B";
        else if (tile === 0x40) rows[dy][dx] = "o";
      }
    }
  }
  const mark = (x, y, c) => {
    if (x < left || x >= left + 256 || y < top || y >= top + 192) return false;
    rows[Math.floor(y / 16) - row][Math.floor(x / 16) - col] = c;
    return true;
  };
  const actors = [];
  const movingDecks = [];
  if (features.includes("decks")) {
    // PRG002 ObjNorm_WoodenPlatform draws a 48x16 sprite at the object origin.
    // Test the whole width, so a deck remains visible while its origin is offscreen.
    for (let slot = 0; slot < 5; slot++) {
      if (r[0x661 + slot] !== 2 || r[0x671 + slot] !== 0x36) continue;
      const x = r[0x91 + slot] + 256 * r[0x76 + slot];
      const y = r[0xa3 + slot] + 256 * r[0x88 + slot];
      const from = Math.max(x, left), to = Math.min(x + 48, left + 256);
      if (from >= to || y < top || y >= top + 192) continue;
      for (let cell = Math.floor(from / 16); cell < Math.ceil(to / 16); cell++)
        mark(Math.max(from, cell * 16), y, "p");
      // Player_StandOnPlatform sets sprite y = deck y - 31; our foot coordinate is sprite y + 32.
      const riding = s.grounded && !s.wallClip && feet === y + 1 && center >= x && center < x + 48;
      const contact = riding ? " Mario's grounded feet are on this moving deck." : "";
      movingDecks.push(`Moving wooden platform ${slot + 1}: visible deck x=[${from},${to}), top y=${y}; relative to feet dx=[${from - center},${to - center}), dy=${y - feet}; vx=${r.readInt8(0xbe + slot)/16}, vy=${r.readInt8(0xd0 + slot)/16} px/frame. It descends after Mario lands on it.${contact}`);
    }
  }
  for (const a of s.nearby) {
    const x = s.x + a.dx + 8,
      y = s.y + a.dy + 8;
    const glyph = annotatedMap ? String(a.slot + 1) : a.id === 114 ? "g" : "*";
    if (mark(x, y, glyph))
      actors.push(
        (annotatedMap ? glyph + " " : "") +
          a.name +
          " dx=" +
          a.dx +
          " dy=" +
          a.dy +
          " vx=" +
          a.vx +
          (annotatedMap ? " vy=" + r.readInt8(0xd0 + a.slot) / 16 : "") +
          (a.state === 7 ? " (flattened)" : ""),
      );
  }
  const special = {
    1: "hammer",
    2: "boomerang",
    5: "fireball",
    8: "wand blast",
    10: "wrench",
    11: "cannonball",
    16: "royal wand",
  };
  for (let i = 0; i < 8; i++) {
    const name = special[cart[0x1fc6 + i]];
    if (!name) continue;
    const x = left + ((r[0x5c9 + i] - left) & 255);
    const y = r[0x5bf + i] + 256 * cart[0x1fd5 + i];
    const glyph = annotatedMap ? "abcdefgh"[i] : "*";
    if (mark(x, y, glyph))
      actors.push(
        (annotatedMap ? glyph + " " : "") +
          name +
          " dx=" +
          (x - s.x) +
          " dy=" +
          (y - s.y) +
          " vx=" +
          r.readInt8(0x5dd + i) / 16 +
          " vy=" +
          r.readInt8(0x5d3 + i) / 16,
      );
  }
  mark(s.x + 8, s.y + 24, "M");
  const edge = (dx) => center + dx >= left && center + dx < left + 256;
  const heightVisible = (y) => y >= top && y < top + 192;
  const geometry = [];
  const tileset = r[0x70a];
  for (let dy = 0; dy < rows.length; dy++)
    for (let dx = 0; dx < rows[dy].length; dx++) {
      const x = (col + dx) * 16,
        y = (row + dy) * 16,
        tile = tileAt(cart, col + dx, row + dy);
      if (x + 16 <= left || y + 16 <= top) continue;
      let label;
      if (tile === 0x43 || (tile === 0x42 && tileset === 2)) label = "Door";
      if (
        [0xad, 0xaf, 0xb3].includes(tile) ||
        (tile === 0xbd && [3, 8, 11, 13, 14].includes(tileset))
      )
        label = "Pipe mouth";
      if (label)
        geometry.push(
          label + " at dx=" + (x + 8 - center) + ", dy=" + (y + 16 - feet),
        );
      if (rows[dy][dx] === "M" || rows[dy][dx] === "*" || rows[dy][dx] === "g")
        continue;
      if (tileset === 2 && (tile === 0x94 || tile === 0x95)) rows[dy][dx] = "~";
      if (tileset === 2 && (tile === 0xe2 || tile === 0xe3)) rows[dy][dx] = "!";
    }
  for (const pipe of s.pipes ?? []) {
    if (!heightVisible(pipe.top) || !(edge(pipe.leftDx) || edge(pipe.rightDx)))
      continue;
    geometry.push(
      `Pipe edges dx=${edge(pipe.leftDx) ? pipe.leftDx : "offscreen"}..${edge(pipe.rightDx) ? pipe.rightDx : "offscreen"}, lip dy=${pipe.top - feet}` +
        (pipe.plantAbove !== null && heightVisible(pipe.top - pipe.plantAbove)
          ? `, plant protrusion=${pipe.plantAbove} px`
          : "") +
        (pipe.atFace
          ? ", touching left wall"
          : pipe.onTop && !s.wallClip
            ? ", standing on top"
            : ""),
    );
  }
  for (const gap of [s.floorGap, s.nextGap]) {
    if (!gap) continue;
    const bank = (dx, y) =>
      edge(dx) && heightVisible(y) ? `dx=${dx} dy=${y - feet}` : "offscreen";
    const near = bank(gap.leftDx, gap.leftY),
      far = bank(gap.rightDx, gap.rightY);
    if (near !== "offscreen" || far !== "offscreen")
      geometry.push(`Floor opening, left bank ${near}, right bank ${far}`);
  }
  const numeric = [
    "World " +
      stage +
      " | " +
      s.phase +
      " | " +
      s.form +
      " Mario at (" +
      s.x +
      "," +
      s.y +
      "), " +
      (s.wallClip
        ? "wall clip, no footing"
        : s.grounded
          ? "grounded"
          : s.vy < 0
            ? "rising"
            : "falling") +
      ", facing " +
      (r[0xef] & 64 ? "right" : "left") +
      ", vx=" +
      s.vx +
      " vy=" +
      s.vy +
      " px/frame | last buttons: " +
      buttonNames(lastMask),
    "Visible actors relative to Mario's sprite origin (px, right/down positive): " +
      (actors.join("; ") || "none"),
    "Terrain offsets from center of feet (px, right/down positive): " +
      (geometry.join("; ") ||
        (tileset !== 1
          ? "use the visible surface spans below; pipe and gap labels are unavailable in this tileset"
          : "no pipe or floor opening identified here")),
    "Visible surface tops, [left dx,right dx) at dy: " +
      (surfaces.join("; ") || "none"),
  ];
  numeric.push(...movingDecks);
  if (movingDecks.length && format !== "numeric" && !features.includes("numeric"))
    numeric.push("p shows the visible width of a moving wooden platform in the map.");
  if (s.rightScrollRoom !== undefined) {
    const limit =
      s.rightScrollRoom === 0
        ? "Mario is at the right screen limit. The camera limits his rightward speed here."
        : `Mario has ${s.rightScrollRoom} px before the right screen limit.`;
    numeric.push(
      `Automatic scrolling is active. Camera left edge x=${left}, vx=${s.cameraVx} px/frame. Mario is ${s.x - left} px from the left edge. ${limit}`,
    );
  }
  if (format === "numeric") return numeric.join("\n");
  if (features.includes("platforms")) {
    numeric.push(
      "Visible platform edges (world pixels, clipped to the viewport). Mario’s foot center is x=" +
        center +
        ", y=" +
        feet +
        ".",
    );
    for (const span of spans)
      numeric.push(
        `x=[${center + span.from},${center + span.to}), top y=${feet + span.dy}, visible width=${span.to - span.from} px`,
      );
  }
  if (features.includes("numeric")) return numeric.join("\n");
  if (features.includes("map")) {
    const columns = "ABCDEFGHIJKLMNOPQ".slice(0, rows[0].length);
    numeric.push(
      `Map, 16 px/cell. Column A starts at world x=${col * 16}. Row labels are world y. M Mario, 1–8 actors and a–h projectiles (see actor list), # solid, = one-way, D donut lift that falls after contact, B item block, o coin, ! hazard, . open, ? unknown.`,
      " y  |" + columns,
      ...rows.map(
        (line, i) => String((row + i) * 16).padStart(4) + "|" + line.join(""),
      ),
    );
    return numeric.join("\n");
  }
  return [
    ...numeric,
    "16 px/cell | M Mario, g Goomba, * actor, # solid, = top-only, . open, ? unknown",
    ...(tileset === 2 ? ["~ lava, ! spikes"] : []),
    ...rows.map((row) => row.join("")),
  ].join("\n");
}
