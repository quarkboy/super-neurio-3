import { CART, cart, type Packet, RAM, ram } from "../smb3/memory.ts";
import { movingCeiling } from "../smb3/smb3.ts";
import { position, roomKey } from "../smb3/state.ts";
import { deckAt } from "./landing-motor.ts";
import { hasDoorFooting, stageTile } from "./stage-routes.ts";

// The object list is loaded for the whole room, including off-camera actors.
// Static route distances are estimates. Native forecasts are authoritative.
export function portalAt(
  c: Buffer,
  tileset: number,
  col: number,
  row: number,
  vertical = false,
) {
  const t = stageTile(c, col, row, vertical);
  const doorTile = (tile: number | undefined) => tile === 0x43 || (tile === 0x42 && tileset === 2);
  if (doorTile(t)) {
    // A tall doorway can repeat its metatile on two rows. Both contacts
    // refer to one entrance, anchored at its top tile.
    if (doorTile(stageTile(c, col, row - 1, vertical))) return null;
    return { name: "door", junction: 3, x: col * 16 + 8, y: row * 16 + 16 };
  }
  // The great door at the far side of each of Bowser's rooms, two tiles each way ($97 $98 over
  // $99 $9A). It is the way out once he has fallen through the floor, but it only opens about
  // fifteen seconds after that (measured: 900 frames): `late` says that standing at it with
  // nothing happening is waiting, not being stuck.
  if (tileset === 2 && t === 0x97 && stageTile(c, col + 1, row, vertical) === 0x98 &&
      stageTile(c, col, row + 1, vertical) === 0x99 && stageTile(c, col + 1, row + 1, vertical) === 0x9a)
    return { name: "door", junction: 3, x: (col + 1) * 16, y: row * 16 + 16, late: true };
  if ([0xad, 0xaf, 0xbd].includes(t) && stageTile(c, col + 1, row, vertical) === t + 1)
    return {
      name: t === 0xbd ? "exit pipe" : "pipe",
      junction: t === 0xbd ? 4 : t === 0xad ? 3 : 2,
      x: (col + 1) * 16,
      y: row * 16,
    };
  if ((t === 0xb3 || (vertical && t === 0x91)) && stageTile(c, col + 1, row, vertical) === t + 1)
    return { name: "transit pipe", x: (col + 1) * 16, y: row * 16 };
  // Giant Land draws its sideways exit with its own tiles; $BF is the lower mouth tile.
  if (t === 0xb5 || (vertical && t === 0x9e) || (tileset === 11 && !vertical && t === 0xbf))
    return { name: "side pipe", x: col * 16 + 8, y: (row + 1) * 16 };
  return null;
}

export function traversalMouth(packet: Packet, r: Buffer, at: { x: number; feet: number }) {
  const c = cart(packet);
  const col = Math.floor(at.x / 16);
  const row = Math.floor(at.feet / 16);
  let nearest = null;
  let distance = Number.POSITIVE_INFINITY;
  for (let x = Math.max(0, col - 2); x <= col + 1; x++) {
    for (
      let y = Math.max(0, row - 4);
      y <= Math.min(r[RAM.LEVEL_VERT_FLAG] ? 239 : 26, row + 1);
      y++
    ) {
      const portal = portalAt(c, r[RAM.TILESET], x, y, !!r[RAM.LEVEL_VERT_FLAG]);
      if (!portal || Math.abs(portal.x - at.x) > 20) continue;
      const d = Math.hypot(portal.x - at.x, portal.y - at.feet);
      if (d < distance) {
        nearest = portal;
        distance = d;
      } else if (d === distance) nearest = null;
    }
  }
  return nearest;
}

// A freshly loaded doorway can accept Up for one frame before the game
// marks Mario airborne. Check the actual door and support at his position.
export function atSuspendedDoor(packet: Packet, checkContact = false) {
  const r = ram(packet);
  const c = cart(packet);
  const { x, feet } = position(packet);
  const vertical = Boolean(r[RAM.LEVEL_VERT_FLAG]);
  for (let row = Math.floor((feet - 32) / 16); row <= Math.floor(feet / 16); row++) {
    if (row < 0) continue;
    const door = portalAt(c, r[RAM.TILESET], x >> 4, row, vertical);
    if (door?.name !== "door") continue;
    if (checkContact) {
      const groundY = feet + (movingCeiling(r, c) ? 239 - r[RAM.CAM_Y_LO] : 0);
      const floor = [x - 4, x, x + 3].some((px) => {
        const tile = stageTile(c, px >> 4, (groundY + 1) >> 4, vertical);
        return tile !== undefined && tile >= c[CART.TILE_ATTR_PLATFORM + (tile >> 6)];
      });
      if (floor) return false;
    } else if (hasDoorFooting(door, c, vertical)) continue;
    for (let slot = 0; slot < 5; slot++) {
      const deck = deckAt(r, slot);
      if (deck && Math.abs(feet - deck.top - 1) <= 2 && x >= deck.left - 4 && x < deck.right + 4)
        return false;
    }
    return true;
  }
  return false;
}

export function usedSuspendedDoor(before: Packet, after: Packet, mask: number) {
  if (!(mask & 16)) return false;
  const next = ram(after);
  if (!next[RAM.LEVEL_JUNCTION] || next[RAM.PIPE_STATE]) return false;
  const prev = ram(before);
  return !prev[RAM.LEVEL_JUNCTION] && !prev[RAM.PIPE_STATE] && atSuspendedDoor(before, true);
}

export type RoomState = {
  key: string;
  verticalRows: number;
  width: number;
  goal: any;
  portals: any[];
  landmarks: any[];
  autoscroll?: boolean;
  movingPlatforms?: boolean;
};

// Vertical screens store 15 consecutive rows of 16 tiles. The object
// table encodes the screen in the high nibble of its row byte (PRG005).
export function verticalStageRoom(p: Packet): RoomState {
  const r = ram(p);
  const c = cart(p);
  const verticalRows = Math.min(16, r[RAM.LEVEL_SCREENS] + 1) * 15;
  const portals = [];
  const landmarks = [];
  for (let row = 0; row < verticalRows; row++)
    for (let col = 0; col < 16; col++) {
      const target = portalAt(c, r[RAM.TILESET], col, row, true);
      if (target) portals.push(target);
    }
  for (let i = 0x1b41; i + 2 < 0x1bd0 && c[i] !== 255; i += 3) {
    if (c[i] === 65) {
      const row = c[i + 2];
      landmarks.push({
        name: "goal card",
        x: c[i + 1] * 16 + 8,
        y: (row >> 4) * 240 + (row & 15) * 16 + 8,
      });
    }
  }
  return {
    key: roomKey(p),
    verticalRows,
    width: 256,
    portals,
    landmarks,
    goal: landmarks[0] ?? portals.at(-1),
  };
}

export function fixedRoom(packet: Packet): RoomState {
  if (ram(packet)[RAM.LEVEL_VERT_FLAG]) return verticalStageRoom(packet);
  const width = Math.min(15, ram(packet)[RAM.LEVEL_SCREENS] + 1) * 256;
  const c = cart(packet);
  const r = ram(packet);
  const landmarks = [];
  let autoscroll = false;
  let movingPlatforms = false;
  for (let i = 0x1b41; i + 2 < 0x1bd0 && c[i] !== 255; i += 3) {
    if (c[i] === 0xd3) autoscroll = true;
    if ([0x36, 0x37, 0x38, 0x3a, 0x3c, 0x3e, 0x44].includes(c[i])) movingPlatforms = true;
    const name = {
      65: "goal card",
      75: "Boom Boom",
      76: "Boom Boom",
      24: "Bowser",
      14: "Koopaling",
      129: "Hammer Bro",
    }[c[i]];
    if (name && (name !== "Bowser" || (r[RAM.TILESET] === 2 && r[RAM.WORLD_NUM] === 7)))
      landmarks.push({
        name,
        x: c[i + 1] * 16 + 8,
        // The row is the low five bits; a boss entry can carry flags above them.
        // Boom Boom's upper nibble is which map lock the fortress opens (1 to 3),
        // and he always starts in rows 16 to 31: for the second fortress of a
        // world the low five bits alone would put him in the ceiling.
        y: (name === "Boom Boom" ? 16 + (c[i + 2] & 15) : c[i + 2] & 31) * 16 + 8,
      });
  }
  const portals = [];
  // A door that exists only while a P-switch is running is an object, not a
  // tile. It is listed with the other exits and marked dormant until then.
  for (let i = 0x1b41; i + 2 < 0x1bd0 && c[i] !== 255; i += 3)
    if (c[i] === 8)
      portals.push({
        name: "door",
        junction: 3,
        x: c[i + 1] * 16 + 8,
        y: (c[i + 2] & 31) * 16 + 16,
        hidden: true,
        dormant: r[RAM.PSWITCH_TIMER] === 0,
      });
  for (let col = 0; col < width / 16; col++)
    for (let row = 0; row < 27; row++) {
      const portal = portalAt(c, r[RAM.TILESET], col, row);
      if (portal) portals.push(portal);
    }
  const goal =
    landmarks.find((a) => a.name === "goal card") ?? landmarks.at(-1) ?? portals.at(-1);
  return {
    key: roomKey(packet),
    verticalRows: 0,
    width,
    goal,
    portals,
    landmarks,
    autoscroll,
    movingPlatforms,
  };
}
