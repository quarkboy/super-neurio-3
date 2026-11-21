import { batch, step } from "./batch.ts";
const inputs = [
  [0, 120],
  [8, 2],
  [0, 35],
  [8, 2],
  [0, 380],
  [128, 30],
  [0, 12],
  [16, 35],
  [0, 12],
  [1, 3],
  [0, 120],
  [128, 30],
  [0, 4],
];
const run = await batch([
  ...inputs.map(([m, f]) => step(m, f)),
  { op: "save", slot: "world1" },
]);
const state = run.at(-1);
if (
  state.mode !== "level" ||
  state.x !== 53 ||
  !state.nearby.some((a) => a.name === "Goomba")
)
  throw Error("The practice route did not reach the expected encounter.");
console.log("World 1-1 practice state ready at frame " + state.frame + ".");
