// PRG1 WRAM and Cart SRAM offsets from Southbird's SMB3 disassembly.
export type Packet = { ram: string; cart: string };

export const RAM = {
  CAM_X_HI: 0x12,
  LEVEL_SCREENS: 0x22,
  PLAYER_X_HI: 0x75,
  OBJ_X_HI: 0x76, // + slot 0..4
  MAP_X_HI: 0x77,
  MAP_Y: 0x75,
  MAP_X: 0x79,
  MAP_TRAVEL: 0x7b,
  KOOPALING_VAR: 0x7f,
  KOOPALING_HITS: 0x80,
  PLAYER_Y_HI: 0x87,
  OBJ_Y_HI: 0x88, // + slot 0..4
  PLAYER_X_LO: 0x90,
  OBJ_X_LO: 0x91, // + slot 0..4
  OBJ_VAR5: 0x9a, // + slot 0..4 (e.g. Boom Boom hit counter)
  PLAYER_Y_LO: 0xa2,
  OBJ_Y_LO: 0xa3, // + slot 0..4
  PLAYER_VX: 0xbd,
  PLAYER_VY: 0xcf,
  PLAYER_IN_AIR: 0xd8,
  PLAYER_HALT: 0xce,
  MAP_TILE: 0xe5,
  PLAYER_SUIT: 0xed,
  PLAYER_DYING: 0xf1,
  CAM_Y_LO: 0xfc,
  CAM_X_LO: 0xfd,
  RENDERER_OP: 0x100,
  POW_RUN: 0x3dd,
  LEVEL_JUNCTION: 0x3de,
  LEVEL_VERT_FLAG: 0x3ef,
  BONUS_NSPADE_IDX: 0x428,
  BONUS_MISSES: 0x435,
  BONUS_TYPE: 0x442,
  PLAYER_FLASH_INV: 0x552,
  STAR_TIMER: 0x553,
  PLAYER_SUIT_LOST: 0x554,
  PLAYER_SLIDE: 0x563,
  PSWITCH_TIMER: 0x567,
  FLY_TIMER: 0x56e,
  PIPE_STATE: 0x571,
  IN_WATER: 0x575,
  QUEUED_SUIT: 0x578,
  SCROLL_ENABLE: 0x580,
  TIMER_HUNDREDS: 0x5ee,
  TIMER_TENS: 0x5ef,
  TIMER_ONES: 0x5f0,
  OBJ_SPAWN: 0x659, // + slot 0..4
  OBJ_STATE: 0x661, // + slot 0..4
  OBJ_ID: 0x671, // + slot 0..4
  TILESET: 0x70a,
  WORLD_NUM: 0x727, // 0-indexed
  MAP_OP: 0x729,
  LIVES: 0x736,
  CAM_X_DELTA: 0x780,
  WAND_STATE: 0x7bd,
} as const;

export const CART = {
  OBJ_SPAWN_TABLE: 0x1b40,
  MAP_COMPLETIONS: 0x1d00,
  INVENTORY_START: 0x1d80,
  INVENTORY_END: 0x1d9c,
  CARDS_START: 0x1d9c,
  END_CARD_FLAG: 0x1974,
  ENTERED_Y: 0x1976,
  ENTERED_X_HI: 0x1978,
  ENTERED_X_LO: 0x197a,
  TILE_ATTR_PLATFORM: 0x1e94,
  TILE_ATTR_SOLID: 0x1e98,
  SCROLL_MODE: 0x1a01,
  SCROLL_LOOP: 0x1a0e,
} as const;

export const SUIT_NAMES = [
  "Small",
  "Super",
  "Fire",
  "Raccoon",
  "Frog",
  "Tanooki",
  "Hammer",
] as const;

export function ram(packet: { ram: string }): Buffer {
  return Buffer.from(packet.ram, "base64");
}

export function cart(packet: { cart: string }): Buffer {
  return Buffer.from(packet.cart, "base64");
}
