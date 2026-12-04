import assert from "node:assert/strict";
import test from "node:test";
import { TimeStretch } from "../lib/stream/time-stretch.ts";
import { openStreamWatch, targetSpeed } from "../lib/stream/watch.ts";

function stretched(rate: number, hz: number) {
  const stretch = new TimeStretch(), hops: Float32Array[] = [];
  let n = 0;
  for (let frame = 0; frame < 120; frame++) {
    const chunk = new Float32Array(734);
    for (let i = 0; i < chunk.length; i++, n++) chunk[i] = Math.sin((2 * Math.PI * hz * n) / 44100) > 0 ? 0.3 : -0.3;
    stretch.push(chunk);
    for (;;) {
      const hop = stretch.pull(rate);
      if (!hop) break;
      hops.push(hop);
    }
  }
  const out = new Float32Array(hops.length * 512);
  hops.forEach((hop, i) => {
    out.set(hop, i * 512);
  });
  return { out, fed: n };
}
const pitch = (x: Float32Array) => {
  let crossings = 0;
  const from = x.length >> 2, to = (x.length * 3) >> 2;
  for (let i = from + 1; i < to; i++) if (x[i - 1] <= 0 && x[i] > 0) crossings++;
  return crossings / ((to - from) / 44100);
};

test("half-speed sound lasts twice as long at the same pitch", () => {
  for (const hz of [55, 220, 1760]) {
    const { out, fed } = stretched(0.5, hz);
    assert.ok(Math.abs(out.length / fed - 2) < 0.05);
    assert.ok(Math.abs(pitch(out) / hz - 1) < 0.01);
  }
});

test("full-speed sound passes through unchanged", () => {
  const { out } = stretched(1, 220);
  for (let i = 2000; i < out.length; i++) assert.ok(Math.abs(Math.abs(out[i]) - 0.3) < 1e-4);
});

test("playback slows in a line from the full speed to the floor as the buffer empties", () => {
  assert.equal(targetSpeed(10, 0.5, 0.5, 4), 0.5);
  assert.equal(targetSpeed(4, 0.5, 0.5, 4), 0.5);
  assert.equal(targetSpeed(2, 0.5, 0.5, 4), 0.375);
  assert.equal(targetSpeed(0, 0.5, 0.5, 4), 0.25);
});

test("a buffered stream plays every frame in order, slows down, and reports a stall", async () => {
  const watch = await openStreamWatch({ port: 0, speed: 4, holdMs: 200, lowS: 0.5, resumeS: 0.1, maxS: 5 });
  try {
    let frame = 0;
    const ram = Buffer.alloc(0x800).toString("base64"), cart = Buffer.alloc(0x2000).toString("base64");
    const host = watch.wrap({ next: async (cmd) => ({ image: "frame" + (cmd.op === "load" ? "L" : ++frame), ram, cart }) });
    const messages: any[] = [];
    const ws = new WebSocket(watch.url.replace("http", "ws"));
    ws.onmessage = (e) => messages.push(JSON.parse(String(e.data)));
    await new Promise((resolve) => (ws.onopen = resolve));
    await host.next({ op: "load", slot: "world1" });
    for (let i = 0; i < 60; i++) await host.next({ op: "step", mask: 0, frames: 1 });
    watch.update({ phase: "Gary is deciding", turn: 2 });
    await new Promise((resolve) => setTimeout(resolve, 1200)); // far longer than the buffer lasts
    for (let i = 0; i < 30; i++) await host.next({ op: "step", mask: 0, frames: 1 });
    const result = await watch.finish();
    ws.close();
    const frames = messages.filter((m) => m.image && m.pts != null);
    assert.deepEqual(frames.map((m) => m.image), ["frameL", ...Array.from({ length: 90 }, (_, i) => "frame" + (i + 1))]);
    assert.ok(frames.every((m, i) => i === 0 || m.pts > frames[i - 1].pts));
    assert.ok(frames[1].pts - frames[0].pts >= 200, "the first picture is held");
    assert.equal(result.stalls, 1);
    assert.ok(result.stalledSeconds > 0.5);
    assert.ok(result.slowedShare > 0);
    assert.ok(messages.some((m) => m.buffering === true) && messages.some((m) => m.status?.turn === 2));
  } finally {
    watch.close();
  }
});
