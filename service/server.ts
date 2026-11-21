import http from "node:http";
import { spawn } from "node:child_process";
import { createInterface } from "node:readline";
import { readFileSync, existsSync, mkdirSync } from "node:fs";
import { randomUUID } from "node:crypto";
import { observe, describe, moves, outcome, rehearsal } from "./smb3.ts";
import { findRom } from "./rom.ts";
import { neuroBridge, jevChoice } from "./bridges.ts";

const port = Number(process.env.PORT || 8787),
  clients = new Set<http.ServerResponse>();
const live = !!process.env.TYPESAFE_API_KEY;
const ui = {
  status: "Stopped",
  policy: "rehearsal",
  cadence: 250,
  liveAvailable: live,
  manual: false,
  neuro: process.env.NEURO_SDK_WS_URL ? "Disconnected" : "Unconfigured",
  order: "",
  source: "",
  move: "",
  event: "",
  frame: 0,
  timeline: 0,
  mask: 0,
  latency: null,
  scene: "Waiting for the emulator.",
  state: null,
  imageRevision: 0,
  world1: existsSync("run/world1.state"),
};
let decisionId = 0,
  applied = null;
let child,
  pending,
  epoch = 0,
  next = 0,
  origin,
  jpeg,
  latestAt = 0,
  lockFrame = 0,
  loading = false,
  lastContext = 0;
const bridge = neuroBridge(
  process.env.NEURO_SDK_WS_URL,
  order,
  () => ui.scene,
  (v) => {
    ui.neuro = v;
    publish();
  },
);
function publish() {
  const data = "data: " + JSON.stringify(ui) + "\n\n";
  for (const res of clients) if (res.writableLength < 100000) res.write(data);
}
function command(op, data = {}) {
  if (child?.stdin.writable)
    child.stdin.write(JSON.stringify({ op, ...data }) + "\n");
}
function clearInputs() {
  epoch++;
  applied = null;
  pending?.abort();
  pending = null;
  next = 0;
  lockFrame = 0;
  ui.move = "";
  ui.mask = 0;
  command("input", { steps: [] });
}
function endOrder(message) {
  clearInputs();
  ui.order = "";
  origin = null;
  ui.event = message;
  bridge.context(message);
  publish();
}
function order(value, source) {
  if (!["Playing", "Paused"].includes(ui.status) || ui.manual || loading)
    throw Error("Start Mario and enable automatic control first.");
  if (typeof value !== "string" || !value.trim() || value.length > 800)
    throw Error("Use an instruction of 1–800 characters.");
  clearInputs();
  ui.order = value.trim();
  ui.source = source;
  origin = ui.state;
  ui.event = "Order received.";
  publish();
}
function stop() {
  clearInputs();
  const old = child;
  child = null;
  old?.stdin.end(JSON.stringify({ op: "quit" }) + "\n");
  bridge.stop();
  Object.assign(ui, {
    status: "Stopped",
    order: "",
    source: "",
    state: null,
    frame: 0,
    scene: "Waiting for the emulator.",
    manual: false,
    latency: null,
  });
  loading = false;
  jpeg = null;
  publish();
}
function start() {
  if (child) return;
  const rom = findRom();
  if (!existsSync("target/debug/nes-host"))
    throw Error("Run bash scripts/setup.sh first.");
  const args = [rom];
  if (process.env.HEADLESS === "1") args.push("--headless");
  if (process.env.NES_RECORD === "1") {
    mkdirSync("run/traces", { recursive: true });
    const path = "run/traces/" + randomUUID() + ".jsonl";
    args.push("--record", path);
    console.log("Recording controller trace to " + path);
  }
  const p = spawn("target/debug/nes-host", args, {
    stdio: ["pipe", "pipe", "pipe"],
  });
  child = p;
  ui.status = "Starting";
  ui.event = "";
  let error = "";
  p.stderr.on("data", (d) => {
    error = (error + d.toString()).slice(-800);
  });
  p.stdin.on("error", () => {});
  function closed(detail) {
    if (child === p) {
      stop();
      ui.event = detail;
      publish();
    }
  }
  p.on("error", (e) => closed(e.message));
  p.on("exit", (code) =>
    closed(error.trim() || "Emulator closed (" + code + ")."),
  );
  createInterface({ input: p.stdout }).on("line", (line) => {
    if (p !== child) return;
    const pkt = JSON.parse(line);
    if (pkt.error) {
      loading = false;
      ui.event = pkt.error;
      publish();
      return;
    }
    if (pkt.event === "applied") {
      if (applied?.id === pkt.id) {
        ui.latency = Math.round(performance.now() - applied.at);
        applied = null;
      }
      return;
    }
    if (pkt.event === "loaded") loading = false;
    if (pkt.event) {
      ui.event =
        pkt.event === "loaded"
          ? "Practice state loaded."
          : "Practice state saved.";
      publish();
      return;
    }
    if (loading) return;
    if (pkt.image) {
      jpeg = Buffer.from(pkt.image, "base64");
      ui.imageRevision++;
    }
    const prev = loading ? null : ui.state,
      state = observe(pkt),
      result = outcome(prev, state);
    const initial = ui.status === "Starting";
    Object.assign(ui, {
      frame: pkt.frame,
      timeline: pkt.timeline,
      mask: pkt.mask,
      state,
      scene: describe(state),
    });
    latestAt = performance.now();
    loading = false;
    if (initial) {
      ui.status = "Playing";
      bridge.start();
    }
    if (prev && prev.mode !== state.mode) {
      clearInputs();
      if (ui.order && prev.mode === "level")
        endOrder("The level scene ended. " + ui.scene);
    }
    const target = origin?.nearby?.find(
      (a) => a.state === 2 && a.dx >= 0 && a.name === "Goomba",
    );
    const now =
      target &&
      state.nearby?.find((a) => a.id === target.id && a.slot === target.slot);
    if (
      ui.order &&
      /^(jump over (it|the goomba)|clear the goomba)[.!]?$/i.test(ui.order) &&
      now &&
      now.dx < -16 &&
      state.grounded &&
      state.x > origin.x
    )
      endOrder("Mario jumped past the Goomba.");
    if (
      ui.order &&
      /^(turn around and run away|run away)[.!]?$/i.test(ui.order) &&
      now &&
      state.vx < 0 &&
      state.x <= origin.x - 24
    )
      endOrder("Mario turned around and ran left from the Goomba.");
    if (result) {
      ui.event = result;
      const done =
        ui.order &&
        (result === "Mario lost a life." ||
          (result.includes("stomped") &&
            /^(stomp|squash) (it|the goomba|that goomba)[.!]?$/i.test(
              ui.order,
            )) ||
          (result.includes("collected a coin") &&
            /^(get|collect|grab) (a|one|that) coin[.!]?$/i.test(ui.order)) ||
          (prev?.form === "Small" &&
            state.form === "Super" &&
            /^(get|grab|collect) (the |that |a )?(super )?mushroom[.!]?$/i.test(
              ui.order,
            )));
      if (done) endOrder(result);
      else bridge.context(result);
      lastContext = Date.now();
    } else if (Date.now() - lastContext > 5000 && ui.status === "Playing") {
      bridge.context(ui.scene, true);
      lastContext = Date.now();
    }
    publish();
    decide();
  });
  publish();
}
async function decide() {
  if (
    !ui.order ||
    pending ||
    loading ||
    ui.status !== "Playing" ||
    ui.manual ||
    performance.now() < next ||
    ui.frame < lockFrame ||
    !ui.state ||
    ui.state.mode === "transition"
  )
    return;
  const rev = epoch,
    frame = ui.frame,
    timeline = ui.timeline,
    at = latestAt,
    state = ui.state,
    actions = moves(state);
  const descriptions = Object.fromEntries(
    Object.entries(actions).map(([k, v]) => [k, v[0]]),
  );
  const abort = new AbortController();
  pending = abort;
  next = performance.now() + ui.cadence;
  try {
    let choice;
    if (ui.policy === "jev") {
      choice = await jevChoice(
        {
          order: ui.order,
          when_ordered: origin,
          current: state,
          last_event: ui.event,
          previous_move: ui.move,
          buttons: ui.mask,
          frame,
        },
        { ...descriptions, complete: "Observable goal has been achieved" },
        AbortSignal.any([abort.signal, AbortSignal.timeout(1500)]),
      );
    } else choice = rehearsal(ui.order, state, actions);
    if (rev !== epoch || ui.frame - frame > 30 || state.mode !== ui.state?.mode)
      return;
    if (choice === "complete") {
      endOrder("Order completed. " + ui.scene);
      return;
    }
    if (!Object.hasOwn(moves(ui.state), choice)) return;
    if (
      choice === "stomp_right" &&
      !ui.state.nearby.some(
        (a) => a.name === "Goomba" && a.state === 2 && a.dx >= 50,
      )
    )
      return;
    const steps = moves(ui.state)[choice][1];
    applied = { id: ++decisionId, at };
    command("input", {
      steps,
      until: frame + 30,
      decision: decisionId,
      timeline,
    });
    ui.move = choice;
    if (choice.startsWith("jump") || choice === "stomp_right")
      lockFrame = ui.frame + steps.reduce((n, h) => n + h.frames, 0);
  } catch (e) {
    if (rev === epoch) {
      ui.event = e.message;
      next = performance.now() + 1500;
    }
  } finally {
    if (pending === abort) pending = null;
  }
}
function control(b) {
  switch (b.op) {
    case "start":
      start();
      break;
    case "stop":
      stop();
      break;
    case "pause":
    case "resume":
      if (!child || !["Paused", "Playing"].includes(ui.status))
        throw Error("Start the emulator first.");
      clearInputs();
      ui.status = b.op === "pause" ? "Paused" : "Playing";
      command(b.op === "pause" ? "pause" : "play");
      break;
    case "order":
      order(b.text, "Operator");
      break;
    case "manual":
      if (!child) throw Error("Start the emulator first.");
      clearInputs();
      ui.manual = !!b.enabled;
      ui.order = "";
      break;
    case "pad":
      if (
        !ui.manual ||
        ui.status !== "Playing" ||
        !Number.isInteger(b.mask) ||
        b.mask < 0 ||
        b.mask > 255
      )
        throw Error("Manual input unavailable.");
      command("input", { steps: [{ mask: b.mask, frames: 20 }] });
      break;
    case "policy":
      if (b.value !== "rehearsal" && !(b.value === "jev" && live))
        throw Error("Configure TYPESAFE_API_KEY to enable Jev.");
      clearInputs();
      ui.policy = b.value;
      break;
    case "cadence":
      if (!Number.isInteger(b.value) || b.value < 100 || b.value > 2000)
        throw Error("Use 100–2000 ms.");
      ui.cadence = b.value;
      break;
    case "save":
    case "load":
      if (
        !["practice", "world1"].includes(b.slot) ||
        (b.op === "save" && b.slot !== "practice") ||
        !child
      )
        throw Error("Invalid save slot or emulator stopped.");
      if (b.op === "load") {
        if (!existsSync("run/" + b.slot + ".state"))
          throw Error("Save slot is empty.");
        clearInputs();
        ui.order = "";
        loading = true;
        ui.state = null;
      }
      command(b.op, { slot: b.slot });
      break;
    default:
      throw Error("Unknown operation.");
  }
  publish();
}
const types = { html: "text/html", css: "text/css", js: "text/javascript" };
const paths = {
  "/": "console.html",
  "/overlay": "overlay.html",
  "/ui.js": "ui.js",
  "/style.css": "style.css",
};
const server = http.createServer(async (req, res) => {
  const path = (req.url || "/").split("?")[0];
  try {
    const host = req.headers.host;
    if (!["localhost:" + port, "127.0.0.1:" + port].includes(host)) {
      res.writeHead(403).end();
      return;
    }
    if (req.method === "POST" && path === "/control") {
      if (
        (req.headers.origin && req.headers.origin !== "http://" + host) ||
        req.headers["content-type"] !== "application/json"
      ) {
        res.writeHead(403).end();
        return;
      }
      let body = "";
      for await (const part of req) {
        body += part;
        if (body.length > 4096) throw Error("Request too long.");
      }
      control(JSON.parse(body));
      res
        .writeHead(200, { "content-type": "application/json" })
        .end('{"ok":true}');
      return;
    }
    if (req.method !== "GET") {
      res.writeHead(405).end();
      return;
    }
    if (path === "/events") {
      res.writeHead(200, {
        "content-type": "text/event-stream",
        "cache-control": "no-store",
      });
      clients.add(res);
      publish();
      res.on("close", () => clients.delete(res));
      return;
    }
    if (path === "/state") {
      res
        .writeHead(200, { "content-type": "application/json" })
        .end(JSON.stringify(ui));
      return;
    }
    if (path === "/frame.jpg" && jpeg) {
      res
        .writeHead(200, {
          "content-type": "image/jpeg",
          "cache-control": "no-store",
        })
        .end(jpeg);
      return;
    }
    if (Object.hasOwn(paths, path)) {
      const file = paths[path];
      res
        .writeHead(200, {
          "content-type": types[file.split(".").pop()] + "; charset=utf-8",
        })
        .end(readFileSync("web/" + file));
      return;
    }
    res.writeHead(404).end();
  } catch (e) {
    res.writeHead(400, { "content-type": "text/plain" }).end(e.message);
  }
});
server.on("error", (e) => {
  console.error(e.message);
  process.exit(1);
});
server.listen(port, "127.0.0.1", () =>
  console.log("Mario console http://localhost:" + port),
);
for (const sig of ["SIGINT", "SIGTERM"])
  process.on(sig, () => {
    stop();
    process.exit();
  });
