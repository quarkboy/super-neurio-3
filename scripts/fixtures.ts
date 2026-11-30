import { toWorld1Encounter, toWorld1Panel } from "./routes.ts";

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

// Replay the approach using only NES inputs. The scored trial begins before
// contact, on the ground with the goal card 119 pixels to Mario's right.
const runningHops = (count) =>
  Array.from({ length: count }, () => [
    [130, 1],
    [131, 18],
  ]).flat();
const goalApproach = [
  ...toWorld1Encounter,
  ...gapApproach,
  [130, 13],
  [131, 18],
  [130, 117],
  ...runningHops(11),
  [130, 1],
  [131, 5],
  [130, 24],
  ...runningHops(9),
  [130, 10],
  ...runningHops(7),
  [130, 10],
];

// These checks read PRG1 RAM independently of the decoder, Jev and outcome narration.
export function evidence(packet) {
  const ram = Buffer.from(packet.ram, "base64");
  const cart = Buffer.from(packet.cart, "base64");
  return {
    endCardFlag: cart[0x1974],
    completionColumn: cart[0x1d00 + ((ram[0x70a] ? cart[0x197a] : ram[0x79]) >> 4)],
    hammerBro: cart[0x1f17],
    inventoryCount: cart.subarray(0x1d80, 0x1d9c).filter(Boolean).length,
    wandState: ram[0x7bd],
    koopalingActive: ram.subarray(0x671,0x679).some((id,i)=>id===14 && ram[0x661+i]!==0),
    firstCard: cart[0x1d9c],
    secondCard: cart[0x1d9d],
    secondPanelColumn: cart[0x1d08],
    panelColumn: cart[0x1d04], // Mario's Map_Completions entry for X=$40
    mapTile: ram[0xe5],
    mapCell: cart[0x100 + ram[0x75] - 16 + (ram[0x79] >> 4)],
    entered11: cart[0x1976] === 32 && cart[0x1978] === 0 && cart[0x197a] === 64,
    entered12: cart[0x1976] === 32 && cart[0x1978] === 0 && cart[0x197a] === 128,
    renderer: ram[0x100],
    mapOperation: ram[0x729],
    mapTravel: ram[0x7b],
    dying: ram[0xf1],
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
// Prove Mario accepted map input by reaching the junction to the right of
// Start after travelling there. A visible map or an unchanging X is insufficient.
function reachedFirstJunction(s, history) {
  return (
    s.world === 1 &&
    s.tileset === 0 &&
    s.mapOperation === 13 &&
    s.mapX === 64 &&
    s.mapY === 64 &&
    s.mapTravel === 0 &&
    history.some(
      (f) =>
        f.tileset === 0 &&
        f.mapY === 64 &&
        f.mapX > 32 &&
        f.mapX < 64 &&
        f.mapTravel > 0,
    )
  );
}
const encounters = {
  "entrance-goomba": {
    slot: null,
    prefix: [...toWorld1Panel, [1, 3], [0, 79]],
    order: "stomp on the goomba",
    limit: 600,
    start: (s) => s.entered11 && s.tileset === 1 && s.x === 24 && s.y === 384 &&
      !s.air && s.lives === 4 && s.actorId === 114 && s.actorState === 2,
    success: (s, history) => s.tileset === 1 && s.lives === 4 && !s.dying &&
      s.actorId === 114 && s.actorState === 7 && history.some(f => f.air),
    goal: "Stomp the first Goomba from the playable entrance of 1-1.",
  },
  "goal-card": {
    slot: null,
    prefix: goalApproach,
    order: "Collect the goal card and return to the map.",
    limit: 640,
    start: (s) =>
      s.world === 1 &&
      s.entered11 &&
      s.tileset === 1 &&
      s.x === 2569 &&
      s.y === 384 &&
      !s.air &&
      !s.dying &&
      s.endCardFlag === 0 &&
      s.firstCard === 0 &&
      !(s.panelColumn & 0x80),
    success: (s, history) =>
      s.world === 1 &&
      s.tileset === 0 &&
      s.renderer === 0xc0 &&
      s.mapOperation === 13 &&
      s.mapTravel === 0 &&
      s.mapX === 64 &&
      s.mapY === 32 &&
      s.mapTile === 0 &&
      !!(s.panelColumn & 0x80) &&
      s.lives === history[0].lives &&
      [1, 2, 3].includes(s.firstCard) &&
      history[0].firstCard === 0 &&
      !(history[0].panelColumn & 0x80) &&
      history.some(
        (f) =>
          f.tileset === 1 &&
          f.entered11 &&
          !!(f.endCardFlag & 0x80) &&
          f.firstCard === s.firstCard,
      ),
    goal: "Collect a new card in 1-1, retain it and regain map control on Mario's cleared 1-1 panel.",
  },
  "title-to-map": {
    slot: null,
    prefix: [[0, 120]],
    order: "Start a one-player game and move right to the first map junction.",
    limit: 480,
    start: (s) => s.renderer === 0x20 && s.lives === 4,
    success: reachedFirstJunction,
    goal: "From power-on, start a one-player game and move Mario from Start to the first World 1 junction.",
  },
  "death-to-map": {
    slot: "world1",
    prefix: [...gapApproach, [130, 45]],
    order: "When back on the map, move right to the first junction.",
    limit: 400,
    allowedLivesLost: 1,
    start: (s) =>
      s.tileset === 1 && s.dying === 2 && s.y === 432 && s.lives === 4,
    success: (s, history) =>
      s.lives === history[0].lives - 1 && reachedFirstJunction(s, history),
    goal: "Observe the pit death, lose exactly one life, then move from Start to the first World 1 junction.",
  },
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

export const fixtures = {
  ...encounters,
  "clear-1-1": {
    ...encounters["entrance-goomba"],
    order: "Clear World 1-1",
    limit: 5400,
    success: encounters["goal-card"].success,
    goal: encounters["goal-card"].goal,
  },
};
