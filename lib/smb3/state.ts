import { CART, cart, type Packet, RAM, ram } from "./memory.ts";
import { actorName, movingCeiling, tileAt } from "./smb3.ts";

// Read PRG1 RAM/cart state fields directly.
export function evidence(packet: Packet) {
  const r = ram(packet);
  const c = cart(packet);
  return {
    endCardFlag: c[CART.END_CARD_FLAG],
    completionColumn:
      c[CART.MAP_COMPLETIONS + ((r[RAM.TILESET] ? c[CART.ENTERED_X_LO] : r[RAM.MAP_X]) >> 4)],
    hammerBro: c[0x1f17],
    inventoryCount: c.subarray(CART.INVENTORY_START, CART.INVENTORY_END).filter(Boolean).length,
    wandState: r[RAM.WAND_STATE],
    koopalingActive: r
      .subarray(RAM.OBJ_ID, 0x679)
      .some((id, i) => id === 14 && r[RAM.OBJ_STATE + i] !== 0),
    firstCard: c[CART.CARDS_START],
    secondCard: c[CART.CARDS_START + 1],
    secondPanelColumn: c[0x1d08],
    panelColumn: c[0x1d04], // Mario's Map_Completions entry for X=$40
    mapTile: r[RAM.MAP_TILE],
    mapCell: c[0x100 + r[RAM.MAP_Y] - 16 + (r[RAM.MAP_X] >> 4)],
    entered11:
      c[CART.ENTERED_Y] === 32 && c[CART.ENTERED_X_HI] === 0 && c[CART.ENTERED_X_LO] === 64,
    entered12:
      c[CART.ENTERED_Y] === 32 && c[CART.ENTERED_X_HI] === 0 && c[CART.ENTERED_X_LO] === 128,
    renderer: r[RAM.RENDERER_OP],
    mapOperation: r[RAM.MAP_OP],
    mapTravel: r[RAM.MAP_TRAVEL],
    dying: r[RAM.PLAYER_DYING],
    tileset: r[RAM.TILESET],
    world: r[RAM.WORLD_NUM] + 1,
    lives: r[RAM.LIVES],
    x: r[RAM.PLAYER_X_LO] + 256 * r[RAM.PLAYER_X_HI],
    y: r[RAM.PLAYER_Y_LO] + 256 * r[RAM.PLAYER_Y_HI],
    mapX: r[RAM.MAP_X],
    mapY: r[RAM.MAP_Y],
    air: !!r[RAM.PLAYER_IN_AIR],
    actorId: r[RAM.OBJ_ID + 4],
    actorState: r[RAM.OBJ_STATE + 4],
    halt: !!r[RAM.PLAYER_HALT],
  };
}

export function bossObjective(p: Packet) {
  const r = ram(p);
  // World 8's tanks and ships end in a one-screen deck room with Boom Boom,
  // not a Koopaling, so an empty search here falls through to the checks below.
  const slot =
    r[RAM.TILESET] === 10 && r[RAM.LEVEL_SCREENS] === 0
      ? r.subarray(RAM.OBJ_ID, 0x676).findIndex((id, i) => id === 14 && r[RAM.OBJ_STATE + i] !== 0)
      : -1;
  if (slot >= 0) {
    const c = cart(p);
    const state = r[RAM.WAND_STATE];
    const hits = r[RAM.KOOPALING_VAR + slot];
    const i = c.subarray(0x1fc6, 0x1fce).indexOf(0x10);
    return {
      name:
        ["Larry", "Morton", "Wendy", "Iggy", "Roy", "Lemmy", "Ludwig"][r[RAM.WORLD_NUM]] ??
        "Koopaling",
      kind: "koopaling",
      slot,
      hits,
      state,
      progress: hits * 10 + state,
      wand:
        i < 0
          ? null
          : {
              x: r[0x5c9 + i],
              y: r[0x5bf + i] + 256 * c.readInt8(0x1fd5 + i),
            },
      orb: null,
      orbCollected: false,
    };
  }
  if (r[RAM.TILESET]) {
    const orbSlot = r
      .subarray(RAM.OBJ_ID, 0x676)
      .findIndex((id, i) => id === 0x4a && r[RAM.OBJ_STATE + i] !== 0);
    if (orbSlot >= 0) {
      const collected = r[RAM.OBJ_VAR5 + orbSlot] !== 0;
      return {
        name: "Boom Boom",
        kind: "boom",
        slot: orbSlot,
        hits: 3,
        state: collected ? 7 : 6,
        progress: collected ? 7 : 6,
        wand: null,
        orb: collected
          ? null
          : {
              x: r[RAM.OBJ_X_LO + orbSlot] + 256 * r[RAM.OBJ_X_HI + orbSlot] + 8,
              y: r[RAM.OBJ_Y_LO + orbSlot] + 256 * r[RAM.OBJ_Y_HI + orbSlot] + 16,
            },
        orbCollected: collected,
      };
    }
    const bbSlot = r
      .subarray(RAM.OBJ_ID, 0x676)
      .findIndex((id, i) => (id === 0x4b || id === 0x4c) && r[RAM.OBJ_STATE + i] !== 0);
    if (bbSlot >= 0) {
      const var5 = r[RAM.OBJ_VAR5 + bbSlot];
      const hits = Math.max(0, Math.min(3, var5 - 2));
      return {
        name: "Boom Boom",
        kind: "boom",
        slot: bbSlot,
        hits,
        state: var5,
        progress: var5,
        wand: null,
        orb: null,
        orbCollected: false,
      };
    }
  }
  if (r[RAM.TILESET] === 3) {
    const chestSlot = r
      .subarray(RAM.OBJ_ID, 0x676)
      .findIndex((id, i) => id === 0x52 && r[RAM.OBJ_STATE + i] !== 0);
    if (chestSlot >= 0) {
      return {
        name: "Hammer Bro",
        hits: 1,
        state: 2,
        progress: 2,
        wand: null,
        orb: {
          x: r[RAM.OBJ_X_LO + chestSlot] + 256 * r[RAM.OBJ_X_HI + chestSlot] + 8,
          y: r[RAM.OBJ_Y_LO + chestSlot] + 256 * r[RAM.OBJ_Y_HI + chestSlot] + 16,
        },
        orbCollected: false,
      };
    }
    const hbSlot = r
      .subarray(RAM.OBJ_ID, 0x676)
      .findIndex((id, i) => id === 0x81 && r[RAM.OBJ_STATE + i] !== 0);
    if (hbSlot >= 0) {
      const alive = r[RAM.OBJ_STATE + hbSlot] === 2;
      return {
        name: "Hammer Bro",
        hits: alive ? 0 : 1,
        state: alive ? 0 : 1,
        progress: alive ? 0 : 1,
        wand: null,
        orb: null,
        orbCollected: false,
      };
    }
  }
  return null;
}

export function inCourseAnimation(packet: Packet) {
  const r = ram(packet);
  const c = cart(packet);
  // The fortress spike room accepts controls under renderer $A0. Only
  // advance an actual native award, map return, junction, orb victory or pipe movement.
  return Boolean(
    c[CART.END_CARD_FLAG] & 128 ||
      !r[RAM.TILESET] ||
      r[RAM.LEVEL_JUNCTION] ||
      r[RAM.PIPE_STATE] ||
      bossObjective(packet)?.orbCollected,
  );
}

export function roomKey(p: Packet) {
  const r = ram(p);
  const c = cart(p);
  return [
    r[RAM.TILESET],
    r[RAM.LEVEL_SCREENS],
    r[RAM.LEVEL_VERT_FLAG],
    c.readUInt16LE(0x1dfe),
    c.readUInt16LE(0x1e00),
  ].join("/");
}

export function position(p: Packet) {
  const r = ram(p);
  const spikeRoom = r[RAM.RENDERER_OP] === 0xa0 && movingCeiling(r, cart(p));
  return {
    x: r[RAM.PLAYER_X_LO] + 256 * r[RAM.PLAYER_X_HI] + 8,
    feet: r[RAM.PLAYER_Y_LO] + 256 * r.readInt8(RAM.PLAYER_Y_HI) + 32,
    vx: r.readInt8(RAM.PLAYER_VX) / 16,
    camera: r[RAM.CAM_X_LO] + 256 * r[RAM.CAM_X_HI] - r.readInt8(RAM.CAM_X_DELTA),
    cameraY: r[RAM.LEVEL_VERT_FLAG]
      ? r[0x543] + 256 * r.readInt8(0x542)
      : spikeRoom
        ? 239
        : r[RAM.CAM_Y_LO],
  };
}

// Sample actors whose choices depend materially on the PRNG or enemy timing phase.
// Dry Bones walks and reassembles on a fixed schedule. A single forecast accepts
// the small timing uncertainty when it bumps another enemy.
const RNG_ACTORS = new Set([
  0x0e, // Koopalings (Larry, Morton, Wendy, Iggy, Roy, Lemmy, Ludwig)
  0x32, 0x33, 0x40, // Inverted Stretch, stationary Nipper, Buster Beetle
  0x4b, 0x4c, // Boom Boom (ground & flying)
  0x50, // Fire Snake
  0x57, // Lakitu
  0x81, 0x82, 0x83, 0x84, // Hammer / Boomerang / Sledge / Fire Bros
  0x89, // Angry Sun
  0x9e, 0x9f, // Podoboo, Fire Chomp
]);
// Rocky Wrench (0xad) is deliberately absent. Its only random read is the
// wrench's starting Y velocity, and the native host forecasts a lone
// trajectory beside one from the live RNG, so the single forecast is exact.

// Seeded trajectories per move beside any other RNG actor. Never the live seed.
const RNG_ACTOR_SAMPLES = 4;

/** How wide a moving platform is. The cloud lift of 6-2 is four tiles (measured: Mario stands from 1 px before its left edge to 64 px past it); the rest are three. */
export const deckWidth = (id: number) => (id === 0x2c ? 64 : 48);
export const DECK_ACTORS = new Set([
  0x26, 0x27, 0x28, 0x2c, 0x36, 0x37, 0x38, 0x3a, 0x3c, 0x3e, 0x44, 0x54,
]);

export function standingDeckLabel(packet: Packet) {
  const r = ram(packet);
  if (r[RAM.PLAYER_IN_AIR] !== 0) return null;
  const pose = position(packet);
  for (let i = 0; i < 5; i++) {
    if (r[RAM.OBJ_STATE + i] !== 2) continue;
    const id = r[RAM.OBJ_ID + i];
    if (!DECK_ACTORS.has(id)) continue;
    const ax = r[RAM.OBJ_X_LO + i] + 256 * r[RAM.OBJ_X_HI + i];
    const ay = r[RAM.OBJ_Y_LO + i] + 256 * r.readInt8(RAM.OBJ_Y_HI + i);
    if (
      pose.x >= ax - 4 &&
      pose.x < ax + deckWidth(id) + 4 &&
      Math.abs(pose.feet - (ay + 1)) <= 2
    ) {
      if (id === 0x54 || id === 0x3a) return "falling donut block";
      return id === 0x36 ? "sinking deck" : "moving platform";
    }
  }
  const c = cart(packet);
  if (tileAt(c, Math.floor(pose.x / 16), Math.floor(pose.feet / 16)) === 0x5b) {
    return "falling donut block";
  }
  return null;
}

export const POWERUP_ACTORS = new Set([0x0b, 0x0c, 0x0d, 0x19, 0x1e]);

// PRG001 removes the item and creates a score popup in the same frame.
// An item can also disappear when it scrolls off screen.
export function collectedPowerup(before: Buffer, after: Buffer) {
  for (let slot = 0; slot < 8; slot++) {
    if (before[RAM.OBJ_STATE + slot] !== 2 || after[RAM.OBJ_STATE + slot] !== 0) continue;
    const id = before[RAM.OBJ_ID + slot];
    if (!POWERUP_ACTORS.has(id)) continue;
    for (let i = 0; i < 5; i++) {
      const value = after[0x79e + i];
      const counter = after[0x7a3 + i];
      // PRG007 scrolls the popup after PRG001 copies the item's sprite X.
      const popupX = (after[0xac + slot] - (counter === 0x2f ? after[RAM.CAM_X_DELTA] : 0)) & 255;
      if (
        value !== (id === 11 ? 13 : 9) ||
        counter < 0x2f ||
        (value === before[0x79e + i] && counter <= before[0x7a3 + i]) ||
        after[0x7ad + i] !== popupX
      )
        continue;
      const item =
        id === 12
          ? ["Starman", "Tanooki Suit", "Frog Suit", "Hammer Suit"][before[0x669 + slot]]
          : actorName(id);
      if (item) return `Collected ${item}.`;
    }
  }
}

export function hasRngActor(packet: { ram: string }) {
  const r = ram(packet);
  for (let i = 0; i < 5; i++) {
    if (r[RAM.OBJ_STATE + i] !== 2) continue;
    if (RNG_ACTORS.has(r[RAM.OBJ_ID + i])) return true;
  }
  return false;
}

export function courseRngSamples(packet: { ram: string }, requested: number) {
  if (requested <= 1) return requested;
  return hasRngActor(packet) ? Math.min(requested, RNG_ACTOR_SAMPLES) : 1;
}
