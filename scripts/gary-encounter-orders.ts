import { readFileSync, writeFileSync } from "node:fs";
import { pathToFileURL } from "node:url";
import { neuroBridge } from "../service/bridges.ts";

import { garyTool as tool, garyUrl as url } from "./gary-mcp.ts";
export async function requestGaryOrder(brief, scene, location="World 1-2") {
  const engine = await tool("list_engines"),
    games = await tool("list_games");
  if (
    games.games.length ||
    engine.busy ||
    engine.autoAct ||
    engine.active !== "openRouter"
  )
    throw Error(
      "Gary needs an idle dedicated OpenRouter session with auto-act off",
    );
  let accept, connected;
  const received = new Promise((resolve) => (accept = resolve));
  const ready = new Promise((resolve) => (connected = resolve));
  const context =
    location+" streamer challenge. " +
    brief +
    " You direct Mario using give_order. Jev operates the controller. Give your own short in-character order. Scene: " +
    JSON.stringify(scene);
  const bridge = neuroBridge(
    url.href,
    (instruction, source) => accept({ instruction, source }),
    () => context,
    (s) => {
      if (s === "Connected") connected();
    },
  );
  let timer;
  try {
    bridge.start();
    const timeout = new Promise(
      (_, reject) =>
        (timer = setTimeout(
          () => reject(Error("No Gary order received")),
          90000,
        )),
    );
    await Promise.race([ready, timeout]);
    for (let i = 0; i < 50; i++) {
      const games = await tool("list_games");
      if (JSON.stringify(games.games).includes("give_order")) break;
      await new Promise((r) => setTimeout(r, 150));
    }
    // Some Gary versions start an act on registration or non-silent context.
    let receipt = await Promise.race([
      received,
      new Promise((r) => setTimeout(() => r(null), 8000)),
    ]);
    if (!receipt) {
      const status = await tool("list_engines");
      if (!status.busy) await tool("act", { force: true });
      receipt = await Promise.race([received, timeout]);
    }
    await new Promise((r) => setTimeout(r, 350));
    return { brief, engine: engine.active, ...receipt };
  } finally {
    clearTimeout(timer);
    bridge.stop();
  }
}
if (import.meta.url === pathToFileURL(process.argv[1]).href) {
  const [source, destination, mode] = process.argv.slice(2);
  const turns = JSON.parse(readFileSync(source, "utf8")).turns;
  const recovery = mode === "--recovery";
  const scene = recovery
    ? turns.at(-1).observation.current
    : turns[0].observation.current;
  const briefs = recovery
    ? {
        recovery:
          "You are directing the same scouting segment. Decide for yourself what order to issue next in light of the observed play. Original wish: " +
          turns[0].observation.order +
          ". Recent decisions and measured results: " +
          JSON.stringify(
            turns
              .slice(-4)
              .map((t) => ({
                x: t.observation.current.x,
                y: t.observation.current.y,
                previous: t.observation.previous,
              })),
          ),
      }
    : {
        scout:
          "The audience wants to see what lies beyond this hill. The scouting segment counts once Mario reaches X=425 alive.",
        meet: "A guest will meet Mario at X=300 for a photo. The camera needs him alive and within 16 pixels of that spot throughout the final 24 frames.",
      };
  const orders = {},
    receipts = [];
  for (const [job, brief] of Object.entries(briefs)) {
    const receipt = await requestGaryOrder(brief, scene);
    orders[job] = receipt.instruction;
    receipts.push({ job, ...receipt });
    console.log(job, receipt.instruction);
    writeFileSync(
      destination + ".receipts.json",
      JSON.stringify(receipts, null, 2),
    );
    await new Promise((r) => setTimeout(r, 400));
  }
  writeFileSync(destination, JSON.stringify(orders, null, 2));
}
