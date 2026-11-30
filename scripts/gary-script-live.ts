import { createServer } from "node:http";
import {
  appendFileSync,
  createReadStream,
  existsSync,
  readFileSync,
} from "node:fs";
import { join } from "node:path";
import { once } from "node:events";
import { execFile } from "node:child_process";
import { fileURLToPath } from "node:url";
import { setTimeout as delay } from "node:timers/promises";
import { garyTool, garyUrl } from "./gary-mcp.ts";
import { retryWindow } from "./gary-turn-timeout.ts";
import { studyPacket, variants } from "../service/autoscroll-study.ts";
import { openScriptSession } from "./script-session.ts";
import { ViewerTimeline } from "./viewer-timeline.ts";
import { buttonNames, languageCard } from "../service/button-script.ts";

const wsUrl = garyUrl.href,
  game = "SMB3 Script Workbench";
const port = Number(process.env.SCRIPT_LIVE_PORT || 8792);
const expectedEngine = process.env.SCRIPT_GARY_ENGINE || "openRouter";
const encounter = process.env.SCRIPT_ENCOUNTER || "course";
const variant = process.env.SCRIPT_OBSERVATION_VARIANT;
if (
  variant &&
  (encounter !== "course-1-4" || !Object.hasOwn(variants, variant))
)
  throw Error("Unknown observation variant or trial outside 1-4");
const features = variant ? [...variants[variant]] : [];
if (variant && process.env.SCRIPT_OBSERVATION_FOOTING === "1")
  features.push("footing");
if (variant && process.env.SCRIPT_OBSERVATION_DECKS === "1")
  features.push("decks");
const stage =
  encounter === "course" ? "1-1" : encounter.replace(/^course-/, "");
const scriptLimit = Number(process.env.SCRIPT_LIMIT ?? 40);
const decisionLimit = Number(process.env.SCRIPT_DECISION_LIMIT ?? 65);
if (
  ![scriptLimit, decisionLimit].every((n) => Number.isSafeInteger(n) && n > 0)
)
  throw Error("Script and decision limits must be positive integers.");
const rewindLimit = Number(process.env.SCRIPT_REWIND_LIMIT ?? 25);
if (!Number.isSafeInteger(rewindLimit) || rewindLimit < 0)
  throw Error("SCRIPT_REWIND_LIMIT must be a nonnegative integer.");
const clients = new Set();
const live = {
  phase: "Opening entrance",
  history: [],
  source: "",
  line: null,
  frame: 0,
  image: "",
  buttons: "released",
  scene: "",
  checkpoint: 0,
  thinking: false,
};
let recordingDir;
function publish(delta) {
  Object.assign(live, delta);
  const data = "data: " + JSON.stringify(delta) + "\n\n";
  for (const client of clients) {
    if (client.writableLength > 1024 * 1024) client.destroy();
    else client.write(data);
  }
}
const screen = new ViewerTimeline(publish);
const s = await openScriptSession({
  encounter,
  forgiving: true,
  deferReplay: true,
  sceneFeatures: features,
  studyStart: variant ? process.env.SCRIPT_STUDY_START : undefined,
});
const server = createServer((req, res) => {
  const path = req.url?.split("?")[0];
  if (path === "/events") {
    res.writeHead(200, {
      "Content-Type": "text/event-stream",
      "Cache-Control": "no-store",
    });
    res.write("data: " + JSON.stringify(live) + "\n\n");
    clients.add(res);
    res.on("close", () => clients.delete(res));
  } else if (path === "/") {
    res.setHeader("Content-Type", "text/html; charset=utf-8");
    res.end(
      readFileSync(
        new URL("../web/gary-script-live.html", import.meta.url),
        "utf8",
      ).replaceAll("World 1-1", "World " + stage),
    );
  } else if (
    recordingDir &&
    (path === "/recording/" || path === "/recording/branches.html")
  ) {
    res.setHeader("Content-Type", "text/html; charset=utf-8");
    createReadStream(
      join(
        recordingDir,
        path.endsWith("branches.html") ? "branches.html" : "index.html",
      ),
    ).pipe(res);
  } else if (path === "/attempts") {
    s.writeViewer();
    if (!existsSync(join(s.dir, "replay.html"))) {
      res.writeHead(404);
      res.end("No completed scripts yet.");
      return;
    }
    res.setHeader("Content-Type", "text/html; charset=utf-8");
    createReadStream(join(s.dir, "replay.html")).pipe(res);
  } else {
    res.writeHead(404);
    res.end();
  }
});
server.listen(port, "127.0.0.1");
await once(server, "listening");
console.log(
  "Live viewer http://127.0.0.1:" +
    server.address().port +
    "/ | session " +
    s.dir,
);
const actions = [
  {
    name: "submit_script",
    description: "Run your own timed NES button script from the paused turn.",
    schema: {
      type: "object",
      additionalProperties: false,
      properties: {
        source: {
          type: "string",
          description: "One hold or wait call per line.",
        },
      },
      required: ["source"],
    },
  },
  {
    name: "rewind",
    description:
      "Restore an earlier playable checkpoint to revise your approach.",
    schema: {
      type: "object",
      additionalProperties: false,
      properties: { checkpoint: { type: "integer" } },
      required: ["checkpoint"],
    },
  },
];
let accepted = 0,
  rewinds = 0,
  decisions = 0,
  asked = 0,
  waiting = false,
  finished = false,
  timer,
  ws;
const receipts = new Map(),
  playable = new Map([[0, 0]]);
const poses = new Map(features.includes("footing") ? [[0, s.view().pose]] : []);
const history = [];
let registeredTurn = 0;
const registered = new Map<string, string>();
let firstAsk;
let executing = false,
  pendingFinish;
function event(entry) {
  history.push(entry);
  screen.post({ history: [...history] });
  appendFileSync(join(s.dir, "gary.jsonl"), JSON.stringify(entry) + "\n");
}
function send(command, data) {
  ws.send(JSON.stringify({ command, game, ...(data ? { data } : {}) }));
}
function finish(message) {
  if (finished) return;
  if (executing) {
    pendingFinish ??= message;
    return;
  }
  finished = true;
  const pending = waiting
    ? { askedMs: asked - firstAsk, receivedMs: performance.now() - firstAsk }
    : {};
  publish({ thinking: false });
  waiting = false;
  clearTimeout(timer);
  const final = s.view();
  const displayed = screen.post({
    phase: message,
    image: s.image(),
    line: null,
    frame: final.elapsed,
    checkpoint: final.checkpoint,
    scene: final.scene,
  });
  event({
    kind: "end",
    message,
    accepted,
    rewinds,
    rewindLimit,
    scriptLimit,
    decisionLimit,
    stage,
    ...(variant ? { variant } : {}),
    decisions,
    elapsedMs: firstAsk === undefined ? null : performance.now() - firstAsk,
    ...pending,
    viewerStartMs: displayed - (firstAsk ?? displayed),
  });
  console.log(message);
  if (ws?.readyState === WebSocket.OPEN) ws.close();
  s.close();
  s.writeViewer();
  execFile(
    process.execPath,
    [
      fileURLToPath(new URL("./script-gary-recording.ts", import.meta.url)),
      s.dir,
    ],
    (error, stdout) => {
      if (error)
        return console.error(
          "Could not export session recording:",
          error.message,
        );
      recordingDir = stdout.trim();
      screen.post({ recordingReady: true });
      console.log("Recording saved to " + recordingDir);
    },
  );
}
function ask() {
  if (finished) return;
  const state = s.view(),
    won = state.previous.includes("Goal card retained") || state.won;
  if (
    won ||
    accepted >= scriptLimit ||
    (state.terminal && rewinds >= rewindLimit) ||
    decisions >= decisionLimit
  )
    return finish(won ? "Cleared World " + stage : "Attempt budget reached");
  if (registeredTurn !== state.turn) {
    if (registered.size)
      send("actions/unregister", { action_names: [...registered.keys()] });
    registered.clear();
    const available = actions
      .filter((a) =>
        a.name === "rewind" ? rewinds < rewindLimit : !state.terminal,
      )
      .map((action) => {
        const name = action.name + "_t" + state.turn;
        registered.set(name, action.name);
        return { ...action, name };
      });
    send("actions/register", { actions: available });
    registeredTurn = state.turn;
  }
  const legal = [...registered.keys()];
  const checkpoints = [...playable]
    .map(([id, frame]) => id + "@" + frame + (poses.has(id) ? " (" + poses.get(id) + ")" : ""))
    .join(", ");
  const recent = history
    .filter((e) => e.kind !== "end")
    .slice(-5)
    .map((e) => ({
      action: e.kind,
      input: e.source ?? e.checkpoint,
      result: e.result,
    }));
  const standard =
    languageCard +
    "\nOne complete button state per hold. Positive x is right; positive y is down. You are the player. Write scripts and rewind yourself. Goal: " +
    state.objective +
    "\nPaused turn " +
    state.turn +
    " at checkpoint " +
    state.checkpoint +
    ", game frame " +
    state.elapsed +
    ". " +
    (state.terminal ? "This branch ended; rewind to try again." : "") +
    "\nAvailable checkpoints (id@frame): " +
    checkpoints +
    "\n" +
    state.scene +
    "\nLast outcome: " +
    state.previous +
    "\nRecent actions and results: " +
    JSON.stringify(recent) +
    "\nRemaining: " +
    (scriptLimit - accepted) +
    " scripts and " +
    (rewindLimit - rewinds) +
    " rewinds.";
  const packet = studyPacket(features, standard, {
    state,
    recent,
    checkpoints,
    language: languageCard,
    remaining: {
      scripts: scriptLimit - accepted,
      rewinds: rewindLimit - rewinds,
    },
    history,
  });
  if (variant)
    appendFileSync(
      join(s.dir, "prompts.jsonl"),
      JSON.stringify({
        turn: state.turn,
        checkpoint: state.checkpoint,
        packet,
      }) + "\n",
    );
  screen.post({
    phase: "Waiting for the next move",
    frame: state.elapsed,
    image: s.image(),
    scene: variant ? packet : state.scene,
    checkpoint: state.checkpoint,
    line: null,
    buttons: buttonNames(s.film(state.checkpoint).at(-1).mask),
    askedAt: Date.now(),
  });
  asked = performance.now();
  firstAsk ??= asked;
  waiting = true;
  publish({ thinking: true });
  send("actions/force", {
    query: "Choose the next script or rewind for this paused turn.",
    state: packet,
    action_names: legal,
    ephemeral_context: true,
    priority: "high",
  });
  const request = asked;
  const requestedAt = Date.now();
  timer = setTimeout(async () => {
    const timeout = "Gary did not return an action within 120 seconds";
    // A slow diagnostic or a late SDK response must never end the next turn.
    const outstanding = () => waiting && !finished && asked === request;
    if (!outstanding()) return;
    try {
      const result = await Promise.race([
        garyTool("read_events", {
          keys: ["app/scheduler/act/error"],
          limit: 10,
        }),
        delay(3000, null, { ref: false }),
      ]);
      if (!outstanding()) return;
      const status = retryWindow(result?.events ?? [], requestedAt);
      if (status.extend) {
        timer = setTimeout(
          () => {
            if (outstanding())
              finish(
                "Gary did not return an action within 240 seconds after a recoverable error",
              );
          },
          Math.max(0, 240000 - (performance.now() - request)),
        );
      } else {
        finish(
          status.message ? timeout + " (" + status.message + ")" : timeout,
        );
      }
    } catch {
      if (outstanding()) finish(timeout);
    }
  }, 120000);
}
async function act(msg) {
  const { id, name: tool, data } = msg.data ?? {};
  const name = registered.get(tool);
  if (typeof id !== "string") return;
  if (receipts.has(id)) {
    send("action/result", receipts.get(id));
    return;
  }
  if (!waiting) {
    send("action/result", {
      id,
      success: false,
      message: "Wait for the next paused turn.",
    });
    return;
  }
  waiting = false;
  clearTimeout(timer);
  decisions++;
  executing = true;
  const received = performance.now();
  publish({ thinking: false });
  const ms = Math.round(received - asked),
    before = s.view();
  let result, entry;
  try {
    const a = JSON.parse(data);
    if (!name || registeredTurn !== before.turn)
      throw Error("E_STALE: choose an action from the current observation.");
    if (
      name === "submit_script" &&
      !before.terminal &&
      typeof a.source === "string"
    ) {
      const started = performance.now();
      const r = await s.submit(before.turn, a.source);
      if (!r.ok) throw Error(r.code + " · " + r.message);
      const simMs = performance.now() - started;
      const play = screen.play(a.source, before.elapsed, s.film(r.checkpoint));
      accepted++;
      if (!r.terminal) playable.set(r.checkpoint, r.elapsed);
      if (!r.terminal && r.pose) poses.set(r.checkpoint, r.pose);
      result = {
        id,
        success: true,
        message:
          r.previous + (r.repairs.length ? " Repaired to " + r.canonical : ""),
      };
      entry = {
        kind: "script",
        origin: before.checkpoint,
        ...(features.includes("footing") ? { lastFooting: r.lastFooting } : {}),
        ...(r.trail ? { trail: r.trail } : {}),
        source: a.source,
        checkpoint: r.checkpoint,
        frame: r.elapsed,
        simMs,
        viewerStartMs: play.start - firstAsk,
        viewerEndMs: play.end - firstAsk,
      };
    } else if (
      name === "rewind" &&
      rewinds < rewindLimit &&
      playable.has(a.checkpoint)
    ) {
      const started = screen.post({
        phase: "Rewinding to checkpoint " + a.checkpoint,
      });
      const r = await s.rewind(a.checkpoint);
      rewinds++;
      result = {
        id,
        success: true,
        message:
          "Restored checkpoint " + a.checkpoint + " at frame " + r.elapsed,
      };
      const restored = screen.post({
        image: s.image(),
        frame: r.elapsed,
        checkpoint: r.checkpoint,
        scene: r.scene,
        line: null,
        buttons: buttonNames(s.film(r.checkpoint).at(-1).mask),
      });
      entry = {
        kind: "rewind",
        checkpoint: a.checkpoint,
        frame: r.elapsed,
        viewerStartMs: started - firstAsk,
        viewerEndMs: restored - firstAsk,
      };
    } else
      throw Error(
        "Action unavailable; choose a playable checkpoint or legal script.",
      );
  } catch (e) {
    result = { id, success: false, message: e.message };
    entry = {
      kind: "rejected",
      source: typeof data === "string" ? data.slice(0, 600) : "",
      frame: before.elapsed,
      viewerStartMs: screen.post({ phase: "Script rejected" }) - firstAsk,
    };
  }
  receipts.set(id, result);
  event({
    ...entry,
    turn: before.turn,
    ms,
    askedMs: asked - firstAsk,
    receivedMs: received - firstAsk,
    result: result.message,
  });
  executing = false;
  if (pendingFinish || ws.readyState !== WebSocket.OPEN)
    return finish(pendingFinish ?? "Gary disconnected");
  send("action/result", result);
  ask();
}
try {
  const engine = await garyTool("list_engines"),
    games = await garyTool("list_games");
  if (
    games.games.length ||
    engine.active !== expectedEngine ||
    engine.muted ||
    engine.autoAct ||
    engine.busy
  )
    throw Error(
      `Dedicated Gary must be idle on ${expectedEngine} with auto-act off`,
    );
  ws = new WebSocket(wsUrl);
  await new Promise((resolve, reject) => {
    ws.onopen = resolve;
    ws.onerror = () => reject(Error("Gary connection failed"));
  });
  ws.onclose = () => finish("Gary disconnected");
  ws.onmessage = (e) => {
    try {
      const msg = JSON.parse(e.data);
      if (msg.command === "action")
        act(msg).catch((e) => {
          executing = false;
          finish(e.message);
        });
    } catch (e) {
      finish(e.message);
    }
  };
  send("startup");
  await delay(400);
  ask();
} catch (e) {
  finish(e.message);
}
