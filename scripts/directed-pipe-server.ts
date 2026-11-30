import { createServer } from "node:http";
import { randomUUID } from "node:crypto";
import { readFileSync } from "node:fs";
import { openPipeDemo } from "./directed-pipe.ts";
import { pipeOrders } from "../service/pipe-motor.ts";
import { openGoombaDemo } from "./directed-goomba.ts";
import { goombaOrders } from "../service/goomba-motor.ts";
import { development } from "./goomba-starts.ts";

const goomba = process.argv.includes("--goomba");
const openDemo = goomba
  ? () => openGoombaDemo(development, true)
  : openPipeDemo;
const orders = goomba ? goombaOrders : pipeOrders;
const template = readFileSync(
  new URL("../web/directed-pipe-controls.html", import.meta.url),
  "utf8",
);
const page = goomba
  ? template
      .replace("at the first pipe", "near the first Goomba")
      .replace("/directed-pipe/", "/directed-goomba/")
  : template;
const port = Number(
  goomba
    ? (process.env.GOOMBA_DEMO_PORT ?? 8799)
    : (process.env.PIPE_DEMO_PORT ?? 8798),
);
let demo = await openDemo(),
  epoch = randomUUID(),
  view = await demo.view(),
  busy = false;
function snapshot() {
  return {
    epoch,
    view,
    finished: demo.finished,
    history: demo.history,
    image: demo.film.at(-1).image,
    orders,
  };
}
const server = createServer(async (req, res) => {
  const json = (status, body) => {
    res.writeHead(status, {
      "Content-Type": "application/json",
      "Cache-Control": "no-store",
    });
    res.end(JSON.stringify(body));
  };
  if (req.method === "GET" && req.url === "/") {
    res.writeHead(200, { "Content-Type": "text/html; charset=utf-8" });
    res.end(page);
    return;
  }
  if (req.method === "GET" && req.url === "/state") {
    json(200, snapshot());
    return;
  }
  if (req.method !== "POST" || !["/move", "/restart"].includes(req.url)) {
    json(404, {});
    return;
  }
  if (
    req.headers.origin !== `http://${req.headers.host}` ||
    !req.headers["content-type"]?.startsWith("application/json")
  ) {
    json(403, { error: "Open this demo directly to issue moves." });
    return;
  }
  let input;
  try {
    let raw = "";
    for await (const chunk of req) {
      raw += chunk;
      if (raw.length > 2048) throw Error();
    }
    input = JSON.parse(raw);
  } catch {
    json(400, { error: "Invalid request" });
    return;
  }
  if (busy || input?.epoch !== epoch || input?.turn !== view.turn) {
    json(409, { error: "The encounter has advanced. Refresh to see Mario." });
    return;
  }
  if (
    req.url === "/move" &&
    (demo.finished || !Object.hasOwn(orders, input.order))
  ) {
    json(400, { error: "Choose an available move or restart the encounter." });
    return;
  }
  busy = true;
  try {
    if (req.url === "/restart") {
      const fresh = await openDemo();
      let next;
      try {
        next = await fresh.view();
      } catch (e) {
        fresh.close();
        throw e;
      }
      demo.close();
      demo = fresh;
      epoch = randomUUID();
      view = next;
      json(200, snapshot());
      return;
    }
    const first = demo.film.length;
    const result = await demo.execute(input.order, input.turn);
    view = demo.finished
      ? {
          turn: input.turn + 1,
          scene:
            result.outcome === "across"
              ? "Mario landed beyond the pipe."
              : "This encounter ended.",
          alert: null,
        }
      : await demo.view();
    json(200, {
      ...snapshot(),
      frames: demo.film.slice(first).map((f) => f.image),
    });
  } catch (e) {
    json(500, { error: e.message });
  } finally {
    busy = false;
  }
});
server.listen(port, "127.0.0.1", () =>
  console.log("Mario controls at http://127.0.0.1:" + port + "/"),
);
for (const signal of ["SIGINT", "SIGTERM"])
  process.once(signal, () => {
    demo.close();
    server.close();
  });
