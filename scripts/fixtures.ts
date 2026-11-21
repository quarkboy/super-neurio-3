import { toWorld1Panel } from "./routes.ts";

const gapApproach = [
  [130, 37],
  [131, 5],
  [130, 31],
  [131, 17],
  [130, 1],
  [131, 17],
  [130, 1],
  [131, 5],
  [130, 85],
  [131, 17],
  [130, 55],
  [131, 17],
  [130, 1],
  [131, 17],
  [130, 19],
  [131, 17],
  [130, 54],
];

// These checks read PRG1 RAM independently of the decoder, Jev and outcome narration.
export function evidence(packet) {
  const ram = Buffer.from(packet.ram, "base64");
  return {
    tileset: ram[0x70a],
    world: ram[0x727] + 1,
    lives: ram[0x736],
    x: ram[0x90] + 256 * ram[0x75],
    y: ram[0xa2] + 256 * ram[0x87],
    mapX: ram[0x79],
    mapY: ram[0x75],
    air: !!ram[0xd8],
    actorId: ram[0x675],
    actorState: ram[0x665],
    halt: !!ram[0xce],
  };
}
export const fixtures = {
  "first-goomba": {
    slot: "world1",
    prefix: [],
    order: "Stomp the Goomba",
    limit: 140,
    start: (s) =>
      s.tileset === 1 &&
      s.x === 53 &&
      s.y === 384 &&
      s.actorId === 114 &&
      s.actorState === 2,
    success: (s, history) =>
      s.actorId === 114 && s.actorState === 7 && history.some((f) => f.air),
    goal: "Slot 4 changes from a live Goomba to squashed after an airborne approach.",
  },
  "cross-gap": {
    slot: "world1",
    prefix: gapApproach,
    order: "Jump across the pit",
    limit: 130,
    start: (s) => s.tileset === 1 && s.x === 1031 && s.y === 368 && !s.air,
    success: (s, history) =>
      s.tileset === 1 &&
      !s.air &&
      s.y === 384 &&
      s.x >= 1152 &&
      history.some((f) => f.air && f.x >= 1088 && f.x < 1152),
    goal: "Cross the four missing floor tiles at X=1088..1151 airborne and land beyond.",
  },
  "map-to-level": {
    slot: null,
    prefix: toWorld1Panel,
    order: "Enter the stage on this panel",
    limit: 170,
    start: (s) =>
      s.tileset === 0 && s.world === 1 && s.mapX === 64 && s.mapY === 32,
    success: (s) =>
      s.tileset === 1 &&
      s.x === 24 &&
      s.y === 384 &&
      !s.halt &&
      s.actorId === 114 &&
      s.actorState === 2,
    goal: "Enter 1-1 from its World 1 panel and reach the playable entrance with the first Goomba active.",
  },
};
