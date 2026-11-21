import { batch, step } from "./batch.ts";
import { toWorld1Encounter as inputs } from "./routes.ts";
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
