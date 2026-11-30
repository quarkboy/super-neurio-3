import test from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, readdirSync, readFileSync, rmSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { once } from "node:events";
import { spawn } from "node:child_process";
import { setTimeout as sleep } from "node:timers/promises";
import { WebSocketServer } from "ws";
import { batch, step } from "../scripts/batch.ts";
import { heldMoves, moves } from "../service/smb3.ts";
import { jevChoice, padQuestions } from "../service/bridges.ts";
import { liveDecisionTiming } from "../service/policy.ts";

test("the live decision horizon accounts for cadence and a pending reply", () => {
  const estimate = (ms, frames) =>
    liveDecisionTiming(ms, frames).estimatedFramesFromNowToReplacementForInterruptibleMove;
  assert.equal(estimate(250, 9), 24);
  assert.equal(estimate(500, 9), 39);
  assert.equal(estimate(250, 20), 40);
  assert.equal(estimate(250, null), undefined);
});

test("the two Jev answers select a controller chord from the same menu in every playable scene", async (t) => {
  const state = { mode: "level", phase: "level-play", grounded: true };
  const choices = heldMoves(state, 45);
  assert.deepEqual(choices, heldMoves({ ...state, grounded: false, floorGap: {} }, 45));
  for (const direction of Object.keys(padQuestions.direction.criteria))
    for (const jump of Object.keys(padQuestions.jump.criteria))
      assert.ok(choices[direction + "_" + jump]);
  const answers = { direction: { choice: "right" }, jump: { choice: "hold" } };
  t.mock.method(globalThis, "fetch", async (_url, request) => {
    assert.deepEqual(JSON.parse(request.body).questions, padQuestions);
    return Response.json({ model: "test", answers });
  });
  let recorded;
  const pick = () => jevChoice(state, {}, AbortSignal.timeout(1000), meta => recorded = meta, padQuestions);
  assert.equal(await pick(), "right_hold");
  assert.deepEqual(recorded.answers, answers);
  answers.jump.choice = "unavailable";
  await assert.rejects(pick, /unknown jump/);
});

test("practice state reproduces three different controller outcomes", async () => {
  const load = { op: "load", slot: "world1" };
  const s = (await batch([load])).at(-1);
  assert.equal(s.x, 53);
  assert.equal(s.grounded, true);
  assert.equal(s.nearby[0].name, "Goomba");
  assert.equal(s.terrain[4], "##########");
  const m = moves(s).stomp_right[1],
    stomp = await batch([
      load,
      ...m.map((h) => step(h.mask, h.frames)),
      ...Array.from({ length: 8 }, () => step(130, 2)),
    ]);
  assert.ok(
    stomp.some((v) => v.nearby?.some((a) => a.state === 7)),
    "Goomba squashed",
  );
  const over = await batch([
    load,
    step(130, 30),
    ...moves(s).jump_right[1].map((h) => step(h.mask, h.frames)),
    step(130, 20),
  ]);
  assert.ok(
    over.at(-1).nearby.some((a) => a.dx < 0 && a.state === 2),
    "passed a live Goomba",
  );
  const back = await batch([load, step(66, 55), load]);
  assert.ok(back.at(-2).x < s.x);
  assert.equal(back.at(-1).x, s.x);
});

test("Jev sends a typed Choice and rejects an unoffered answer", async (t) => {
  const options = { wait: "Release buttons", run_right: "Run right" };
  let choice = "run_right";
  t.mock.method(globalThis, "fetch", async (url, opt) => {
    assert.equal(url, "https://api.typesafe.ai/v1/systemone");
    const req = JSON.parse(opt.body);
    assert.deepEqual(req.questions.move.criteria, options);
    assert.equal(req.state.order, "Try running");
    assert.equal(req.assets, undefined);
    assert.equal(opt.headers["TypeSafe-Danger-Zone-Images"], undefined);
    return Response.json({ answers: { move: { choice } } });
  });
  assert.equal(
    await jevChoice(
      { order: "Try running" },
      options,
      new AbortController().signal,
    ),
    "run_right",
  );
  choice = "teleport";
  await assert.rejects(
    jevChoice({ order: "Try running" }, options, new AbortController().signal),
  );
});

test("an image choice references one JPEG in the provider state", async (t) => {
  const image = Buffer.from([0xff, 0xd8, 0xff, 0xd9]);
  t.mock.method(globalThis, "fetch", async (_url, opt) => {
    const { state, assets } = JSON.parse(opt.body);
    assert.equal(opt.headers["TypeSafe-Danger-Zone-Images"], "true");
    assert.deepEqual(Object.keys(assets), [state.screen]);
    assert.deepEqual(assets[state.screen], {
      type: "image", format: "jpg", data_base64: image.toString("base64"),
    });
    return Response.json({ answers: { move: { choice: "wait" } } });
  });
  assert.equal(await jevChoice({}, { wait: "Wait" }, undefined, undefined, undefined, image), "wait");
});

test("real host, console and Neuro protocol work together", async (t) => {
  const ws = new WebSocketServer({ port: 0, host: "127.0.0.1" });
  await once(ws, "listening");
  const messages = [];
  let peer;
  ws.on("connection", (s) => {
    peer = s;
    s.on("message", (data) => messages.push(JSON.parse(data)));
  });
  const port = 20000 + (process.pid % 18000),
    base = "http://127.0.0.1:" + port;
  const directory = mkdtempSync(join(tmpdir(), "mario-decisions-"));
  t.after(() => rmSync(directory, { force: true, recursive: true }));
  const p = spawn(
    process.execPath,
    ["--import", "./tests/mock-jev.mjs", "service/server.ts"],
    {
      env: {
        ...process.env,
        PORT: String(port),
        HEADLESS: "1",
        NES_TRACE_DIR: directory,
        NES_RECORD: "1",
        TYPESAFE_API_KEY: "test-only",
        NEURO_SDK_WS_URL: "ws://127.0.0.1:" + ws.address().port,
      },
      stdio: ["ignore", "pipe", "inherit"],
    },
  );
  t.after(async () => {
    const done = once(p, "exit");
    p.kill();
    await done;
    ws.close();
  });
  await once(p.stdout, "data");
  const ctrl = async (op, data = {}) => {
    const res = await fetch(base + "/control", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ op, ...data }),
    });
    assert.equal(res.status, 200, await res.text());
  };
  async function until(condition) {
    let s;
    for (let i = 0; i < 160; i++) {
      s = await (await fetch(base + "/state")).json();
      if (condition(s)) return s;
      await sleep(35);
    }
    assert.fail("Timed out: " + JSON.stringify(s));
  }
  assert.equal((await fetch(base + "/overlay")).status, 200);
  await ctrl("start");
  await until(() => messages.some((m) => m.command === "actions/register"));
  assert.equal(messages[0].command, "startup");
  await ctrl("pause");
  await ctrl("load", { slot: "world1" });
  await until((s) => s.status === "Paused" && s.state?.x === 53);
  assert.equal(
    (await (await fetch(base + "/frame.jpg")).arrayBuffer()).byteLength > 2000,
    true,
  );
  const annotated = await fetch(base + "/frame.svg");
  assert.equal(annotated.headers.get("content-type"), "image/svg+xml");
  assert.match(
    await annotated.text(),
    /<image [^>]*href="data:image\/jpeg;base64,/,
  );
  await ctrl("resume");
  const action = (id, instruction) =>
    peer.send(
      JSON.stringify({
        command: "action",
        data: { id, name: "give_order", data: JSON.stringify({ instruction }) },
      }),
    );
  action("a", "Run right");
  await until(
    (s) => s.source === "Neuro" && s.move === "run_right" && s.latency != null,
  );
  action("b", "Turn around and run away");
  await until((s) => s.move === "run_left");
  assert.ok(
    messages.some(
      (m) =>
        m.command === "action/result" && m.data.id === "b" && m.data.success,
    ),
  );
  await ctrl("manual", { enabled: true });
  await ctrl("pad", { mask: 65 });
  await until((s) => s.mask === 65);
  await until((s) => s.mask === 0);
  await ctrl("manual", { enabled: false });
  await ctrl("policy", { value: "jev" });
  const journalPath = join(
    directory,
    readdirSync(directory).find((n) => n.endsWith(".decisions.jsonl")),
  );
  const entries = () =>
    readFileSync(journalPath, "utf8")
      .trimEnd()
      .split("\n")
      .map((line) => JSON.parse(line));
  await ctrl("order", { text: "Delayed choice" });
  await until(() =>
    entries().some(
      (e) => e.type === "request" && e.observation.order === "Delayed choice",
    ),
  );
  await ctrl("order", { text: "Provider fault" });
  await until((s) => s.event === "Jev returned HTTP 503");
  await until(() =>
    entries().some(
      (e) => e.type === "discard" && e.reason === "order replaced",
    ),
  );
  const log = entries();
  const timed = log.find(e => e.type === "request" && e.observation.order === "Delayed choice");
  assert.equal(timed.observation.timing.minimumRequestIntervalMs, 250);
  assert.match(timed.options.run_right, /30 frames.*replaceable/);
  assert.ok(
    log.some(
      (e) =>
        e.type === "order" && e.source === "Neuro" && e.text === "Run right",
    ),
  );
  const applied = log.find((e) => e.type === "applied");
  const request = log.find((e) => e.type === "request" && e.id === applied.id);
  assert.ok(Object.hasOwn(request.options, "run_right"));
  assert.equal(request.observation.order, "Run right");
  assert.ok(log.some((e) => e.type === "dispatch" && e.id === applied.id));
  const fault = JSON.parse(
    readFileSync(
      join(
        directory,
        readdirSync(directory).find((n) => n.includes(".fault-")),
      ),
      "utf8",
    ),
  );
  assert.equal(fault.reason, "decision failed");
  assert.ok(fault.observations.some((o) => o.image));
  assert.ok(fault.observations.length <= 60);
  assert.ok(!JSON.stringify(fault).includes("test-only"));
  // In paced play the same SDK order must survive death, debit and map return.
  await ctrl("policy", { value: "rehearsal" });
  await ctrl("pause");
  await ctrl("load", { slot: "world1" });
  await until((s) => s.state?.x === 53 && s.status === "Paused");
  const returnOrder = "Keep running right. On the map, move right.";
  action("return", returnOrder);
  await until((s) => s.order === returnOrder);
  await ctrl("resume");
  await until((s) => s.state?.phase === "dying");
  await until((s) => s.state?.lives === 3);
  await until(
    (s) =>
      s.state?.phase === "map-ready" && s.state.x === 64 && s.state.y === 64,
  );
  const recovery = entries().filter(
    (e) => e.type === "request" && e.observation.order === returnOrder,
  );
  assert.ok(recovery.some((e) => e.observation.current.phase === "level-play"));
  assert.ok(recovery.some((e) => e.observation.current.phase === "map-ready"));
  assert.ok(
    recovery.every((e) =>
      ["level-play", "map-ready"].includes(e.observation.current.phase),
    ),
  );
  assert.ok(
    messages.some(
      (m) => m.command === "context" && m.data.message === "Mario lost a life.",
    ),
  );
  await ctrl("stop");
  await until((s) => s.status === "Stopped" && s.order === "");
});
