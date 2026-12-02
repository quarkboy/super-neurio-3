import { createServer } from "node:http";
import { readFileSync } from "node:fs";
import { EventEmitter, once } from "node:events";
import { setTimeout as delay } from "node:timers/promises";
import { WebSocketServer } from "ws";
import { goalFrame } from "./course-goal-frame.ts";
import { menuPaths } from "./stream-watch.ts";

export function showCourseDecisions(session, watch) {
  session.sent = (v, menuWallMs) => watch.update({
    phase:"Gary is deciding", turn:v.turn, goal:v.screenGoal, goalRoom:v.roomKey,
    shortGoal:v.shortGoal, levelGoal:v.aim, roomGoal:v.roomGoal, menuWallMs,
    hint:v.garyMenu?.hint ?? v.loopGuidance?.hint ?? null,
    suggested:v.noSuggestion ? null : v.garyMenu?.suggested ?? v.recommended,
    orders:v.garyMenu?.orders ?? v.orders, paths:menuPaths(v, v.garyMenu), choice:null,
  });
  const play = session.takeTurn;
  session.takeTurn = (id, v, meta) => {
    const number = meta?.selectedNumber ?? id;
    watch.update({phase:"Playing", choice:String(number),
      last:"Gary chose " + number + " · " + (v.garyMenu?.orders[number] ?? v.orders[id])});
    return play(id, v, meta);
  };
}

export async function openCourseWatch(port = 4183) {
  const html = readFileSync(
    new URL("../web/course-watch.html", import.meta.url),
    "utf8",
  ).replace("/*GOAL_ARROW*/", () => readFileSync(new URL("../web/course-goal-arrow.js", import.meta.url),"utf8"));
  const server = createServer((req, res) => {
    if (req.url !== "/") {
      res.writeHead(404).end();
      return;
    }
    res
      .writeHead(200, {
        "Content-Type": "text/html; charset=utf-8",
        "Cache-Control": "no-store",
      })
      .end(html);
  });
  const sockets = new WebSocketServer({ server, maxPayload: 1024 });
  const visibleClients = new Set();
  const viewerEvents = new EventEmitter();
  let status = { phase: "Waiting for a course" },
    image, packet, frame,
    nextFrame = 0;
  const broadcast = (msg) => {
    const data = JSON.stringify(msg);
    for (const client of sockets.clients)
      if (client.readyState === 1) {
        if (client.bufferedAmount > 512_000) {
          client.close(1013, "Spectator lagged");
          continue;
        }
        client.send(data);
      }
  };
  sockets.on("connection", (client) => {
    client.on("error", () => {});
    client.on("message", data => {
      if (data.toString() === "visible") {
        visibleClients.add(client);
        viewerEvents.emit("visible");
      } else if (data.toString() === "hidden") visibleClients.delete(client);
    });
    client.on("close", () => visibleClients.delete(client));
    client.send(JSON.stringify({ status }));
    if (image) client.send(JSON.stringify({ image, frame }));
  });
  server.listen(port, "127.0.0.1");
  await once(server, "listening");
  console.log("Live watch http://127.0.0.1:" + server.address().port);
  return {
    url: "http://127.0.0.1:" + server.address().port,
    async waitForViewer() {
      if (visibleClients.size) return;
      this.update({phase:"Waiting for a visible watch window"});
      await once(viewerEvents,"visible");
    },
    update(change) {
      status = { ...status, ...change };
      if ("shortGoal" in change || ["Finished","Cleared"].includes(change.phase)) {
        if (packet) frame = goalFrame(packet, status.goalRoom, change.shortGoal?.target);
      }
      broadcast({ status, frame });
    },
    wrap(host) {
      return {
        ...host,
        async next(cmd) {
          if (cmd.op === "step" && cmd.frames === 1 && sockets.clients.size) {
            nextFrame = Math.max(performance.now(), nextFrame);
            await delay(Math.max(0, nextFrame - performance.now()));
            nextFrame += 1000 / 60.1;
            cmd = { ...cmd, preview: true, audio: true };
          }
          const p = await host.next(cmd);
          if (p.image && ["load", "step", "save"].includes(cmd.op)) {
            image = p.image;
            if (cmd.op === "load") status = {...status, goalRoom:null};
            packet = p;
            frame = goalFrame(p,status.goalRoom,status.shortGoal?.target,frame?.marker);
            if (sockets.clients.size) broadcast({ image, frame, pcm: p.pcm });
          }
          return p;
        },
      };
    },
    close() {
      for (const client of sockets.clients) client.terminate();
      sockets.close();
      server.close();
    },
  };
}
