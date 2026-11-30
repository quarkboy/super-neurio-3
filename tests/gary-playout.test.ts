import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { once } from "node:events";
import { createServer, get } from "node:http";
import { createInterface } from "node:readline";
import test from "node:test";
import { WebSocketServer } from "ws";

test("the SDK receives the next paused state while spectators finish prior turns in order", {
  timeout: 30000,
}, async (t) => {
  // Use the real course, SDK client and SSE viewer with an immediate local actor.
  const sdk = createServer(async (req, res) => {
    let body = "";
    for await (const part of req) body += part;
    const name = JSON.parse(body).params.name;
    const data =
      name === "list_games" ? { games: [] } : { active: "local-test" };
    res.end(
      JSON.stringify({ result: { content: [{ text: JSON.stringify(data) }] } }),
    );
  });
  const sockets = new WebSocketServer({ server: sdk });
  sdk.listen(0, "127.0.0.1");
  await once(sdk, "listening");
  const connection = once(sockets, "connection");
  const app = spawn(process.execPath, ["scripts/gary-script-live.ts"], {
    env: {
      ...process.env,
      SCRIPT_LIVE_PORT: "0",
      SCRIPT_GARY_ENGINE: "local-test",
      SCRIPT_REWIND_LIMIT: "1",
      NEURO_SDK_WS_URL: "ws://127.0.0.1:" + sdk.address().port,
    },
    stdio: ["ignore", "pipe", "inherit"],
  });
  t.after(() => {
    app.kill();
    for (const s of sockets.clients) s.terminate();
    sockets.close();
    sdk.close();
  });
  let visibleFrame = 0;
  const [socket] = await connection;
  const requests = [],
    results = [];
  let ready;
  const attached = new Promise((resolve) => (ready = resolve));
  const actions = [
    { source: "wait(180)" },
    { source: "wait(24)" },
    { checkpoint: 0 },
    { source: "wait(24)" }, // Delayed call from the turn before the rewind.
  ];
  socket.on("message", async (data) => {
    const msg = JSON.parse(data.toString());
    if (msg.command === "action/result") results.push(msg.data);
    if (msg.command !== "actions/force") return;
    await attached;
    const i = requests.length;
    requests.push({
      state: msg.data.state,
      actions: msg.data.action_names,
      visibleFrame,
      at: performance.now(),
    });
    if (i === actions.length) {
      socket.close();
      return;
    }
    socket.send(
      JSON.stringify({
        command: "action",
        data: {
          id: "act-" + i,
          name: i === 3 ? "submit_script_t2" : msg.data.action_names.find(n => n.startsWith(i === 2 ? "rewind_" : "submit_script_")),
          data: JSON.stringify(actions[i]),
        },
      }),
    );
  });
  const output = createInterface({ input: app.stdout })[Symbol.asyncIterator]();
  const announcement = (await output.next()).value;
  const url = announcement.match(/http:\/\/[^ ]+/)[0];
  const [response] = await once(get(url + "events"), "response");
  t.after(() => response.destroy());
  const lines = createInterface({ input: response });
  const shown = [],
    historyLengths = [],
    modelStates = [];
  for await (const line of lines) {
    if (!line.startsWith("data: ")) continue;
    const delta = JSON.parse(line.slice(6));
    if (delta.frame !== undefined) {
      visibleFrame = delta.frame;
      shown.push([visibleFrame, performance.now()]);
    }
    if (delta.history)
      historyLengths.push([delta.history.length, visibleFrame]);
    if (delta.thinking !== undefined)
      modelStates.push([delta.thinking, visibleFrame]);
    ready();
    if (delta.recordingReady) break;
  }
  assert.equal(requests.length, 5);
  assert.deepEqual(
    results.map((r) => r.success),
    [true, true, true, false],
  );
  assert.match(requests[1].state, /checkpoint 1, game frame 180/);
  assert.ok(requests[1].visibleFrame < 180);
  assert.match(requests[2].state, /checkpoint 2, game frame 204/);
  assert.match(requests[3].state, /checkpoint 0, game frame 0/);
  assert.match(requests[0].state, /40 scripts and 1 rewind/);
  assert.ok(requests[0].actions.includes("rewind_t1"));
  assert.match(requests[3].state, /38 scripts and 0 rewinds/);
  assert.deepEqual(requests[3].actions, ["submit_script_t4"]);
  assert.match(requests[4].state, /E_STALE/);
  const first = shown.find(([f]) => f === 1),
    last = shown.find(([f]) => f === 180);
  assert.ok(
    last[1] - first[1] > 2700,
    "180 displayed frames must occupy about three seconds",
  );
  assert.ok(
    requests[1].at < last[1],
    "the next force request must precede the displayed outcome",
  );
  assert.deepEqual(historyLengths, [
    [0, 0],
    [1, 180],
    [2, 204],
    [3, 0],
    [4, 0],
    [5, 0],
  ]);
  assert.ok(
    modelStates.filter(([thinking, frame]) => thinking && frame < 180).length >=
      2,
  );
  const archive = await (await fetch(url + "recording/")).text();
  const recording = JSON.parse(
    archive.match(/const recording=(\{.*\});\nif\(!recording\)/s)[1],
  );
  assert.equal(recording.events.length, 5);
  assert.equal(recording.events.at(-1).rewindLimit, 1);
  const [a, b] = recording.events;
  assert.ok(a.askedMs <= a.receivedMs && a.receivedMs <= a.viewerStartMs);
  assert.ok(b.askedMs < a.viewerEndMs && b.receivedMs < a.viewerEndMs);
  assert.equal(b.viewerStartMs, a.viewerEndMs);
  assert.equal((await fetch(url + "recording/branches.html")).status, 200);
});
