import { observe, terrainCell } from "../smb3/smb3.ts";
import { deckWidth } from "../smb3/state.ts";

function exposed(cart, col, row) {
  const t = terrainCell(cart, col, row);
  if (t !== "#" && t !== "=") return null;
  if (terrainCell(cart, col, row - 1) === "#") return null;
  return t;
}

const deckIds = new Set([
  0x26, 0x27, 0x28, 0x2c, 0x36, 0x37, 0x38, 0x3a, 0x3c, 0x3e, 0x44,
]);
export function deckAt(r, slot) {
  if (!deckIds.has(r[0x671 + slot]) || r[0x661 + slot] !== 2) return null;
  const left = r[0x91 + slot] + 256 * r[0x76 + slot],
    top = r[0xa3 + slot] + 256 * r[0x88 + slot];
  return {
    key: "deck/" + slot + "/" + r[0x659 + slot],
    kind: "deck",
    id: r[0x671 + slot],
    spawn: r[0x659 + slot],
    slot,
    left,
    right: left + deckWidth(r[0x671 + slot]),
    top,
    vy: r.readInt8(0xd0 + slot) / 16,
    vx: r.readInt8(0xbe + slot) / 16,
  };
}

export function landingMarkers(packet, targets) {
  const r = Buffer.from(packet.ram, "base64");
  const x = r[0xfd] + 256 * r[0x12] - r.readInt8(0x780),
    y = r[0xfc];
  return targets.flatMap(({ id, surface }) => {
    const d = surface.kind === "deck" ? deckAt(r, surface.slot) : surface;
    if (
      d?.key !== surface.key ||
      d.left >= x + 256 ||
      d.right <= x ||
      d.top < y ||
      d.top >= y + 192
    )
      return [];
    return [
      {
        id,
        left: Math.max(0, d.left - x),
        right: Math.min(256, d.right - x),
        y: d.top - y,
      },
    ];
  });
}

// Preserve the complete world-coordinate interval across camera boundaries.
export function staticLandingRow(cart, row, cols = 240) {
  const surfaces = [];
  for (let col = 0; col < cols; ) {
    const kind = exposed(cart, col, row);
    if (!kind) {
      col++;
      continue;
    }
    const left = col++;
    while (col < cols && exposed(cart, col, row) === kind) col++;
    surfaces.push({
      key: [kind, left, col, row].join("/"),
      kind,
      left: left * 16,
      right: col * 16,
      top: row * 16,
    });
  }
  return surfaces;
}

export function landingSurfaces(packet, staticSurfaces?: any[]) {
  const r = Buffer.from(packet.ram, "base64"),
    cart = Buffer.from(packet.cart, "base64");
  if (r[0x3ef]) throw Error("Landing search requires a horizontal room");
  const x = r[0xfd] + 256 * r[0x12] - r.readInt8(0x780),
    y = r[0xfc];
  const list = staticSurfaces
    ? staticSurfaces.filter(
        (d) => d.right > x && d.left < x + 256 && d.top >= y && d.top < y + 192,
      )
    : [];
  if (!staticSurfaces)
    for (
      let row = Math.max(0, Math.ceil(y / 16));
      row < 27 && row * 16 < y + 192;
      row++
    ) {
      for (
        let col = Math.max(0, Math.floor(x / 16));
        col < 240 && col * 16 < x + 256;

      ) {
        const kind = exposed(cart, col, row);
        if (!kind) {
          col++;
          continue;
        }
        let left = col;
        while (left > 0 && exposed(cart, left - 1, row) === kind) left--;
        while (col < 240 && exposed(cart, col, row) === kind) col++;
        list.push({
          key: [kind, left, col, row].join("/"),
          kind,
          left: left * 16,
          right: col * 16,
          top: row * 16,
        });
      }
    }
  for (let slot = 0; slot < 5; slot++) {
    const d = deckAt(r, slot);
    if (d && d.left < x + 256 && d.right > x && d.top >= y && d.top < y + 192)
      list.push(d);
  }
  return list;
}

export function supportUnderMario(packet, surfaces, s = observe(packet)) {
  if (s.phase !== "level-play" || !s.grounded || s.wallClip) return null;
  const r = Buffer.from(packet.ram, "base64"),
    cart = Buffer.from(packet.cart, "base64");
  const feet = s.y + 32;
  for (const d of surfaces) {
    if (d.kind !== "deck") continue;
    const now = deckAt(r, d.slot);
    if (
      now?.key === d.key &&
      Math.abs(feet - (now.top + 1)) <= 2 &&
      s.x + 8 >= now.left - 4 &&
      s.x + 8 < now.right + 4
    )
      return now;
  }
  for (const offset of [8, 4, 11]) {
    const foot = s.x + offset;
    const d = surfaces.find(
      (d) =>
        d.kind !== "deck" && d.top === feet && foot >= d.left && foot < d.right,
    );
    if (d && exposed(cart, Math.floor(foot / 16), feet / 16) === d.kind)
      return d;
  }
  return null;
}

// Each recipe performs at most one jump. Steering duration controls both
// distance and braking; no fixture coordinates enter the candidate library.
export function* landingRecipes() {
  for (const hold of [3, 22]) yield { direction: 0, runup: 1, hold, drive: 0 };
  for (const direction of [128, 64]) {
    for (const [runup, hold, drive] of [
      [1, 20, 80],
      [1, 6, 80],
      [1, 36, 80],
      [1, 12, 14],
      [1, 24, 24],
      [1, 36, 10],
      [7, 30, 80],
      [14, 28, 80],
      [8, 8, 80],
      [18, 10, 80],
      [12, 24, 15],
      [5, 38, 24],
      [1, 3, 10],
      [6, 16, 32],
      [22, 36, 80],
      [1, 32, 36],
    ])
      yield { direction, runup, hold, drive };
    // Also release horizontal input early after a running takeoff. This can
    // reach a lower ledge between the short hop and full-speed trajectories.
    for (const runup of [9, 17])
      for (const hold of [6, 10]) yield { direction, runup, hold, drive: 9 };
  }
}

export async function probeLanding(host, packet, surfaces, origin, recipe) {
  let airborne = false,
    first = null,
    settled = 0;
  const masks = [],
    decks = surfaces.filter((d) => d.kind === "deck"),
    retired = new Set();
  for (let f = 1; f <= 105; f++) {
    const j = f - recipe.runup;
    let mask = j <= recipe.drive ? recipe.direction | 2 : 0;
    if (j > 0 && j <= recipe.hold) mask |= 1;
    if (settled) mask = 0;
    masks.push(mask);
    packet = await host.next({ op: "step", mask, frames: 1, preview: false });
    const s = observe(packet);
    if (s.phase !== "level-play") return null;
    if (decks.length) {
      const r = Buffer.from(packet.ram, "base64");
      for (const d of decks)
        if (deckAt(r, d.slot)?.key !== d.key) retired.add(d.key);
    }
    if (s.wallClip) return null;
    if (!s.grounded) {
      if (first || j <= 0 || (!airborne && (!(mask & 1) || s.vy >= 0)))
        return null;
      airborne = true;
      continue;
    }
    if (!airborne) {
      if (supportUnderMario(packet, surfaces, s)?.key !== origin.key || j > 4)
        return null;
      continue;
    }
    const surface = supportUnderMario(packet, surfaces, s);
    if (
      !surface ||
      retired.has(surface.key) ||
      (first && first !== surface.key)
    )
      return null;
    first = surface.key;
    if (++settled === 3) return { surface, masks, packet, recipe };
  }
  return null;
}
