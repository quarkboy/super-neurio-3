import assert from "node:assert/strict";
import {
  mkdirSync,
  mkdtempSync,
  readFileSync,
  writeFileSync,
  linkSync,
  renameSync,
} from "node:fs";
import { join } from "node:path";
import { development } from "./goomba-starts.ts";
import { terrainStarts } from "./goomba-terrain-starts.ts";
import { openGoombaDemo } from "./directed-goomba.ts";
import { goombaOrders } from "../service/goomba-motor.ts";

const withGary = process.argv.includes("--gary"),
  runs = [];
const terrainName = process.argv
  .find((arg) => arg.startsWith("--terrain="))
  ?.slice(10);
if (terrainName !== undefined && !["ledge", "hillside"].includes(terrainName))
  throw Error("Choose --terrain=ledge or --terrain=hillside");
const start = terrainName ? terrainStarts[terrainName] : development;
const root = join("run/watch-1-1/directed-goomba", terrainName ?? "");
mkdirSync(root, { recursive: true });
const archive = mkdtempSync(join(root, "session-"));
for (const [title, aim, requested] of [
  [
    "Stomp G1",
    "Flatten the approaching Goomba and get to the other side.",
    "stomp",
  ],
  [
    "Spare G1",
    "Leave the approaching Goomba alive for a photo and get to the other side.",
    "spare",
  ],
]) {
  const demo = await openGoombaDemo(start, true);
  try {
    const view = demo.view();
    let decision;
    const take = async (order, view, meta) => {
      decision = meta;
      return demo.execute(order);
    };
    if (withGary) {
      const { directWithGary } = await import("./directed-pipe-gary.ts");
      await directWithGary(demo, take, { aim, orders: goombaOrders });
    } else await take(requested, view, null);
    const move = demo.history[0];
    const result =
      move.outcome === "stomp"
        ? "G1 squashed · Mario landed safely beyond it"
        : move.outcome === "spare"
          ? "G1 still walking · Mario landed safely beyond it"
          : move.outcome;
    runs.push({
      title,
      aim,
      source: withGary ? "Gary" : "Operator",
      thinkMs: decision?.elapsedMs,
      scene: view.scene,
      order: move.order,
      hit: move.contactFrame,
      result,
      initial: demo.initial,
      decision,
      move,
      film: demo.film,
    });
    console.log(title, move.order, move.outcome, decision?.elapsedMs);
  } finally {
    demo.close();
  }
}
assert.equal(runs[0].initial.digest, runs[1].initial.digest);
assert.equal(runs[0].film[0].image, runs[1].film[0].image);
writeFileSync(
  join(archive, "decisions.json"),
  JSON.stringify(
    runs.map(({ film, ...rest }) => rest),
    null,
    2,
  ),
);
const template = readFileSync(
  new URL("../web/directed-goomba.html", import.meta.url),
  "utf8",
)
  .replace(
    "Stomp or spare · World 1-1",
    "Stomp or spare · " +
      (terrainName === "hillside" ? "World 1-2" : "World 1-1"),
  )
  .replace(
    "Give Mario an order",
    terrainName ? "Try the 1-1 entrance controls" : "Give Mario an order",
  );
writeFileSync(
  join(archive, "index.html"),
  template.replace("/*RUNS*/", () =>
    JSON.stringify(runs).replaceAll("<", "\\u003c"),
  ),
);
linkSync(join(archive, "index.html"), join(archive, "latest.tmp"));
renameSync(join(archive, "latest.tmp"), join(root, "index.html"));
console.log(archive);
