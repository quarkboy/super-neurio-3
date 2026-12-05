// A buffered stream window. The game runs headless as fast as it can and
// still stops for each decision; every frame it produces goes into a queue.
// The window plays the queue back on its own clock at `speed` times real
// time. When the queue runs low the playback slows down, and when it is
// empty the playback waits for it to fill up again.
//
// Takes the place of openCourseWatch(): same update(), wrap(),
// waitForViewer() and close(), plus finish() to play out what is left.

import { EventEmitter, once } from "node:events";
import { appendFileSync, readFileSync } from "node:fs";
import { createServer } from "node:http";
import { setTimeout as delay } from "node:timers/promises";
import { WebSocketServer } from "ws";
import { goalFrame } from "./goal-frame.ts";
import { TimeStretch } from "./time-stretch.ts";

const frameMs = 1000 / 60.0988,
  sampleRate = 44100;

export type StreamOptions = {
  port?: number;
  /** Playback speed when the buffer is healthy; 1 is real time. */
  speed?: number;
  /** Slowest playback, as a share of `speed`, reached as the buffer empties. */
  floor?: number;
  /** Playback seconds in the buffer below which playback starts to slow. */
  lowS?: number;
  /** Playback seconds needed before playback starts again after it ran dry. */
  resumeS?: number;
  /** The game waits once this many playback seconds are buffered. */
  maxS?: number;
  /** Still picture shown before each life, to fill the buffer. */
  holdMs?: number;
  /** How fast playback speed may change, as a share of `speed` per second. */
  slewPerS?: number;
  /** A file that receives one line per half second and one per stall. */
  log?: string;
};

/** Playback speed for a buffer level: full speed above `lowS`, falling in a line to the floor at empty. */
export function targetSpeed(bufferedS: number, speed: number, floor: number, lowS: number) {
  return speed * (floor + (1 - floor) * Math.min(1, Math.max(0, bufferedS / lowS)));
}

export async function openStreamWatch(options: StreamOptions = {}) {
  const { port = 4183, log } = options;
  // These can be changed while the stream runs (see configure).
  let { speed = 0.5, floor = 0.5, lowS = 4, resumeS = 2, maxS = 20, holdMs = 2500, slewPerS = 0.15 } = options;
  // Everything is sent this long before it is due, so the page can schedule it
  // exactly. It must outlast the longest stretch in which this process is too
  // busy preparing a decision to send anything: that reached 750 ms on Windows,
  // and sound sent late plays on top of the sound before it.
  const leadMs = 1500;
  const html = readFileSync(new URL("../../web/stream-watch.html", import.meta.url), "utf8")
    .replace("/*GOAL_ARROW*/", () => readFileSync(new URL("../../web/course-goal-arrow.js", import.meta.url), "utf8"));
  const server = createServer((req, res) => {
    if (req.url?.split("?")[0] !== "/") return void res.writeHead(404).end();
    res.writeHead(200, { "Content-Type": "text/html; charset=utf-8", "Cache-Control": "no-store" }).end(html);
  });
  const sockets = new WebSocketServer({ server, maxPayload: 1024 });
  const visibleClients = new Set();
  const viewerEvents = new EventEmitter();
  const broadcast = (msg) => {
    const data = JSON.stringify({ ...msg, now: performance.now() });
    for (const client of sockets.clients)
      if (client.readyState === 1) {
        if (client.bufferedAmount > 4_000_000) client.close(1013, "Spectator lagged");
        else client.send(data);
      }
  };

  // What the game has produced (ahead of the viewer).
  let made: Record<string, unknown> = { phase: "Waiting for a course" },
    packet: any,
    goal: any;
  // What the viewer has been sent.
  let shown: Record<string, unknown> = made,
    shownImage: string | undefined,
    shownGoal: any;
  type Entry =
    | { kind: "frame"; image: string; pcm?: string; goal: unknown }
    | { kind: "status"; status: Record<string, unknown>; goal: unknown }
    | { kind: "hold"; ms: number };
  const queue: Entry[] = [];
  let queuedFrames = 0,
    queuedHoldMs = 0;
  // Playback seconds waiting in the queue, counted at the full speed.
  // Includes what is already on its way to the page: the rest of a hold, for one.
  const bufferedS = () => (queuedFrames * frameMs) / speed / 1000 + queuedHoldMs / 1000 +
    (state === "playing" ? Math.max(0, cursor - clock() - leadMs) / 1000 : 0);
  // The Pause button on the page: playback stops where it is and the game takes no more
  // steps. While it is on, the playback clock stands still; when it comes off, everything
  // that was scheduled moves later by as long as the pause lasted.
  let pausedAt: number | null = null;
  const clock = () => pausedAt ?? performance.now();
  function setPaused(on: boolean) {
    if (on === (pausedAt !== null)) return;
    if (on) {
      pausedAt = performance.now();
      note({ paused: true });
      broadcast({ paused: true });
    } else {
      const shift = performance.now() - pausedAt!;
      pausedAt = null;
      cursor += shift;
      stallAt += shift;
      if (audioClock !== null) audioClock += shift;
      for (const mark of marks) mark.pts += shift;
      note({ paused: false, ms: Math.round(shift) });
      broadcast({ paused: false, shift });
    }
    panel = { ...panel, paused: on };
    broadcast({ controls: panel });
  }

  let cursor = 0, // playback clock time of the next thing to send
    state: "idle" | "playing" | "buffering" = "idle";
  const stretch = new TimeStretch();
  // Each frame's place in the sound and on the playback clock, to keep the two together.
  let marks: { sample: number; pts: number; ms: number; samples: number }[] = [];
  let audioClock: number | null = null,
    audioFresh = true;
  function sendAudio(out: Float32Array | null) {
    if (!out || audioClock === null) return;
    broadcast({ pcm: Buffer.from(out.buffer, out.byteOffset, out.byteLength).toString("base64"),
      apts: audioClock, fresh: audioFresh });
    audioFresh = false;
    audioClock += (out.length / sampleRate) * 1000;
  }
  function endSound() {
    sendAudio(stretch.flush());
    marks = [];
    audioClock = null;
    audioFresh = true;
  }
  function playSound(pcm: string | undefined, pts: number, ms: number, rate: number) {
    if (!pcm) return;
    const bytes = Buffer.from(pcm, "base64");
    const samples = new Float32Array(bytes.buffer, bytes.byteOffset, bytes.length >> 2).slice();
    if (!samples.length) return;
    marks.push({ sample: stretch.received, pts, ms, samples: samples.length });
    stretch.push(samples);
    for (;;) {
      while (marks.length > 1 && marks[1].sample <= stretch.cursor) marks.shift();
      const mark = marks[0];
      const due = mark.pts + ((stretch.cursor - mark.sample) / mark.samples) * mark.ms;
      audioClock ??= due;
      // Nudge the sound toward the picture so the two never drift apart.
      const late = Math.max(-0.1, Math.min(0.1, (audioClock - due) / 400));
      const out = stretch.pull(rate * (1 + late));
      if (!out) break;
      sendAudio(out);
    }
  }

  const started = performance.now();
  let current = speed,
    ended = false,
    stallAt = 0,
    lastTurn: unknown = null;
  const totals = { framesPlayed: 0, playMs: 0, slowMs: 0, stalls: 0, stallMs: 0, longestStallMs: 0,
    minBufferS: Infinity, heldMs: 0, waitedForViewerMs: 0, gameWaitMs: 0, startWaits: 0, startWaitMs: 0 };
  const stalls: { atS: number; ms: number; turn: unknown }[] = [];
  // From a life's first picture until its first move, an empty queue is the
  // wait before play begins, counted apart from stalls in the middle of play.
  let starting = true,
    stallStarting = false,
    framesSinceLoad = 0,
    loaded = false;
  function showStatus(entry, pts) {
    shown = entry.status;
    shownGoal = entry.goal;
    if (entry.status.turn != null) lastTurn = entry.status.turn;
    broadcast({ status: shown, frame: shownGoal, pts });
  }
  const note = (row) => log && appendFileSync(log, JSON.stringify({ t: Math.round(performance.now() - started), ...row }) + "\n");
  const idle = () => queue.length === 0;

  function pump() {
    if (pausedAt !== null) return;
    const now = performance.now();
    if (state !== "playing") {
      // A menu that arrives while playback waits is shown at once.
      // Not before the frames already sent have played.
      while (queue[0]?.kind === "status") showStatus(queue.shift(), Math.max(now, cursor));
      if (idle() || (state === "buffering" && !ended && bufferedS() < resumeS && !waiting)) return;
      if (state === "buffering") {
        const ms = Math.max(0, now + leadMs - stallAt);
        if (stallStarting) {
          totals.startWaits++;
          totals.startWaitMs += ms;
          note({ startWait: Math.round(ms) });
        } else {
          totals.stalls++;
          totals.stallMs += ms;
          totals.longestStallMs = Math.max(totals.longestStallMs, ms);
          stalls.push({ atS: Math.round(stallAt - started) / 1000, ms: Math.round(ms), turn: lastTurn });
          note({ stall: Math.round(ms), turn: lastTurn });
        }
      }
      state = "playing";
      cursor = Math.max(cursor, now + leadMs);
      broadcast({ buffering: false, pts: cursor });
    }
    while (cursor < now + leadMs) {
      const entry = queue.shift();
      if (!entry) {
        endSound();
        if (ended || resting) state = "idle";
        else {
          state = "buffering";
          stallAt = cursor;
          stallStarting = starting;
          broadcast({ buffering: true, starting, pts: cursor });
        }
        return;
      }
      if (entry.kind === "status") showStatus(entry, cursor);
      else if (entry.kind === "hold") {
        endSound();
        queuedHoldMs -= entry.ms;
        totals.heldMs += entry.ms;
        cursor += entry.ms;
      } else {
        queuedFrames--;
        const level = bufferedS();
        // Nothing more is coming once the run has ended, so there is nothing to wait for.
        if (!ended) totals.minBufferS = Math.min(totals.minBufferS, level);
        const want = ended ? speed : targetSpeed(level, speed, floor, lowS);
        const step = (speed * slewPerS * frameMs) / current / 1000;
        current += Math.max(-step, Math.min(step, want - current));
        const ms = frameMs / current;
        shownImage = entry.image;
        shownGoal = entry.goal;
        broadcast({ image: entry.image, frame: entry.goal, pts: cursor });
        playSound(entry.pcm, cursor, ms, current);
        cursor += ms;
        totals.framesPlayed++;
        totals.playMs += ms;
        if (current < speed * 0.98) totals.slowMs += ms;
      }
    }
  }
  const pumpTimer = setInterval(pump, 4);
  const meterTimer = setInterval(() => {
    const meter = { bufferS: Number(bufferedS().toFixed(2)), speed: Number(current.toFixed(3)), state: pausedAt !== null ? "paused" : state,
      base: speed, maxS, lowS, stalls: totals.stalls };
    broadcast({ meter });
    if (state !== "idle") note(meter);
  }, 500);

  // The page's control panel: what it shows, and who hears its buttons.
  let panel: Record<string, unknown> | null = null,
    controlHandler: (message: Record<string, unknown>) => void = () => {};
  // Set while nothing is expected from the game (it waits at the title screen):
  // an empty queue then is a rest, not a stall.
  let resting = false;

  // The game is held while the buffer is full.
  let waiting = false;
  async function room() {
    if (bufferedS() <= maxS) return;
    const from = performance.now();
    waiting = true;
    while (bufferedS() > maxS - 1 && !closed) await delay(20);
    waiting = false;
    totals.gameWaitMs += performance.now() - from;
  }
  let closed = false;

  sockets.on("connection", (client) => {
    client.on("error", () => {});
    client.on("message", (data) => {
      const text = data.toString();
      if (text === "visible") {
        visibleClients.add(client);
        viewerEvents.emit("visible");
      } else if (text === "hidden") visibleClients.delete(client);
      else if (text.startsWith("{")) {
        // A button on the page: {"control":"start", ...} or {"control":"reset"}.
        try {
          const message = JSON.parse(text);
          // Pausing is the stream's own business. Any other button ends a pause first,
          // so a reset or a start is not left waiting behind it.
          if (message.control === "pause") setPaused(Boolean(message.on));
          else if (typeof message.control === "string") {
            if (message.control !== "timing") setPaused(false);
            controlHandler(message);
          }
        } catch {}
      }
    });
    client.on("close", () => visibleClients.delete(client));
    client.send(JSON.stringify({ status: shown, frame: shownGoal, image: shownImage, controls: panel,
      buffering: state === "buffering", now: performance.now() }));
  });
  server.listen(port, "127.0.0.1");
  await once(server, "listening");
  const addr = server.address();
  const url = typeof addr === "string" || !addr ? "" : `http://127.0.0.1:${addr.port}`;
  console.log(`Stream window ${url} · ${Math.round(speed * 100)}% speed, slows to ${Math.round(speed * floor * 100)}% as the buffer empties`);

  function summary() {
    const wallS = (performance.now() - started - totals.waitedForViewerMs) / 1000;
    const gameS = (totals.framesPlayed * frameMs) / 1000;
    return {
      speed, floor, lowS, resumeS, maxS, holdMs, slewPerS,
      gameSeconds: Number(gameS.toFixed(1)),
      playbackSeconds: Number((totals.playMs / 1000).toFixed(1)),
      heldSeconds: Number((totals.heldMs / 1000).toFixed(1)),
      meanSpeed: totals.playMs ? Number((gameS / (totals.playMs / 1000)).toFixed(3)) : null,
      slowedShare: totals.playMs ? Number((totals.slowMs / totals.playMs).toFixed(3)) : 0,
      startWaits: totals.startWaits,
      startWaitSeconds: Number((totals.startWaitMs / 1000).toFixed(1)),
      stalls: totals.stalls,
      stalledSeconds: Number((totals.stallMs / 1000).toFixed(1)),
      longestStallSeconds: Number((totals.longestStallMs / 1000).toFixed(1)),
      minBufferSeconds: Number.isFinite(totals.minBufferS) ? Number(totals.minBufferS.toFixed(2)) : null,
      gameWaitedSeconds: Number((totals.gameWaitMs / 1000).toFixed(1)),
      // Game seconds produced per second the run took: the fastest speed that could never stall.
      producedSpeed: Number((gameS / Math.max(0.001, wallS - totals.gameWaitMs / 1000)).toFixed(3)),
      stallList: stalls,
    };
  }

  return {
    url,
    get bufferedSeconds() {
      return bufferedS();
    },
    async waitForViewer() {
      if (visibleClients.size) return;
      const from = performance.now();
      console.log("Waiting for the stream window to open");
      await once(viewerEvents, "visible");
      totals.waitedForViewerMs += performance.now() - from;
    },
    update(change) {
      made = { ...made, ...change };
      if (packet && Buffer.from(packet.ram, "base64")[0x70a] !== 0 && ("shortGoal" in change || ["Finished", "Cleared"].includes(change.phase)))
        goal = goalFrame(packet, made.goalRoom, change.shortGoal?.target);
      queue.push({ kind: "status", status: made, goal });
    },
    wrap(host) {
      return {
        ...host,
        async next(cmd) {
          const single = cmd.op === "step" && cmd.frames === 1;
          // A paused game takes no steps.
          if (cmd.op === "step") while (pausedAt !== null && !closed) await delay(20);
          if (single) {
            await room();
            cmd = { ...cmd, preview: true, audio: true, png: true };
          }
          const p = await host.next(cmd);
          if (!p.image || !(single || cmd.op === "load")) return p;
          if (cmd.op === "load") {
            made = { ...made, goalRoom: null };
            packet = p;
            starting = true;
            // Setup loads the entrance more than once; show it once.
            if (loaded && !framesSinceLoad) return p;
            loaded = true;
            framesSinceLoad = 0;
          } else {
            starting = false;
            framesSinceLoad++;
          }
          packet = p;
          // The world map has no rooms; paths on it are in map pixels and follow its sideways scroll.
          const memory = Buffer.from(p.ram, "base64");
          goal = memory[0x70a] === 0 ? { room: "map", camX: memory[0xfd] + 256 * memory[0x12], camY: 0 }
            : goalFrame(p, made.goalRoom, (made.shortGoal as any)?.target, (goal as any)?.marker);
          resting = false;
          queue.push({ kind: "frame", image: p.image, pcm: p.pcm, goal });
          queuedFrames++;
          if (cmd.op === "load" && holdMs > 0) {
            queue.push({ kind: "hold", ms: holdMs });
            queuedHoldMs += holdMs;
          }
          return p;
        },
      };
    },
    /** The timing settings now in force. `minSpeed` is the slowest playback as a speed, not a share. */
    get timing() {
      return { speed, minSpeed: Number((speed * floor).toFixed(4)), lowS, resumeS, maxS, holdMs, slewPerS };
    },
    /** Changes timing settings while the stream runs. Give `minSpeed` as a speed; it is kept at or below `speed`. */
    configure(change: Partial<{ speed: number; minSpeed: number; lowS: number; resumeS: number; maxS: number; holdMs: number; slewPerS: number }>) {
      const minSpeed = Math.min(change.speed ?? speed, change.minSpeed ?? speed * floor);
      speed = change.speed ?? speed;
      floor = minSpeed / speed;
      lowS = change.lowS ?? lowS;
      resumeS = change.resumeS ?? resumeS;
      maxS = change.maxS ?? maxS;
      holdMs = change.holdMs ?? holdMs;
      slewPerS = change.slewPerS ?? slewPerS;
      current = Math.min(speed, Math.max(speed * floor, current));
      note({ timing: this.timing });
    },
    /**
     * Resolves true when playback is about to run out of frames (at most
     * `seconds` of it left, or already stalled), so the caller can stop
     * waiting and act. cancel() stops watching.
     */
    whenLow(seconds: number) {
      let timer: ReturnType<typeof setInterval>;
      const promise = new Promise<boolean>((resolve) => {
        timer = setInterval(() => {
          if (closed) return void clearInterval(timer);
          if (resting || state === "idle" || pausedAt !== null) return;
          if (state === "buffering" || bufferedS() <= seconds) {
            clearInterval(timer);
            resolve(true);
          }
        }, 40);
      });
      return { promise, cancel: () => clearInterval(timer) };
    },
    /** Shows these settings and state in the page's control panel. */
    controls(change: Record<string, unknown>) {
      panel = { ...panel, ...change };
      broadcast({ controls: panel });
    },
    /** Calls `handler` with each button press from the page. */
    onControl(handler: (message: Record<string, unknown>) => void) {
      controlHandler = handler;
    },
    /** Nothing more is coming until someone presses a button; running out of frames is not a stall. */
    rest() {
      resting = true;
    },
    /** Drops everything buffered and starts over, for a full reset of the game. */
    reset() {
      queue.length = 0;
      queuedFrames = queuedHoldMs = 0;
      endSound();
      state = "idle";
      cursor = 0;
      ended = resting = false;
      starting = true;
      framesSinceLoad = 0;
      loaded = false;
      packet = goal = undefined;
      made = shown = { phase: "Resetting" };
      shownGoal = undefined;
      broadcast({ reset: true, status: shown, buffering: false });
    },
    /** Plays out everything still buffered and reports how the stream went. */
    async finish() {
      ended = true;
      while (!closed && (!idle() || performance.now() < cursor)) await delay(50);
      const result = summary();
      note({ summary: result });
      return result;
    },
    summary,
    close() {
      closed = true;
      clearInterval(pumpTimer);
      clearInterval(meterTimer);
      for (const client of sockets.clients) client.terminate();
      sockets.close();
      server.close();
    },
  };
}

/** Where each numbered move is forecast to take Mario, in room pixels, for the picture overlay. */
export function menuPaths(view, menu) {
  const paths = {};
  menu?.ids?.forEach((id, i) => {
    const candidate = view.considered?.[id];
    // A compound option shows the whole of its path.
    const path = view.compound?.get(id)?.path ?? candidate?.path;
    if (!path?.length) return;
    const points = path
      .filter((_, k, all) => k % 3 === 0 || k === all.length - 1)
      .map(([x, feet]) => [Math.round(x) + 8, Math.round(feet)]);
    paths[i + 1] = { points, category: candidate?.category };
  });
  return paths;
}

export function describeStream(s) {
  const pct = (v) => Math.round(v * 100) + "%";
  return `Stream: ${s.gameSeconds} s of game shown in ${s.playbackSeconds} s (mean ${pct(s.meanSpeed ?? 0)} speed, ` +
    `set to ${pct(s.speed)}). Slowed for ${pct(s.slowedShare)} of playback. ` +
    `${s.stalls} stall${s.stalls === 1 ? "" : "s"} totalling ${s.stalledSeconds} s (longest ${s.longestStallSeconds} s). ` +
    `${s.startWaits} wait${s.startWaits === 1 ? "" : "s"} before a life's first move totalling ${s.startWaitSeconds} s. ` +
    `Lowest buffer ${s.minBufferSeconds} s. The game produced ${pct(s.producedSpeed)} of real time.`;
}
