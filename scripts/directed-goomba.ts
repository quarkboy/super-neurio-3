import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { mkdirSync, mkdtempSync, rmSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { openEncounterHost, saveFork } from "./encounter-host.ts";
import { prepareScriptStart } from "./script-starts.ts";
import {
  arcs,
  bindGoomba,
  goombaTerrain,
  goombaOrders,
  measureRunway,
  rollGoomba,
} from "../service/goomba-motor.ts";
import { observe } from "../service/smb3.ts";
import { evidence } from "./fixtures.ts";
import { buttonNames } from "../service/button-script.ts";

// Score the bound slot using native actor bytes and tile collision thresholds.
function sample(p, target, startLives) {
  const s = evidence(p),
    r = Buffer.from(p.ram, "base64"),
    cart = Buffer.from(p.cart, "base64");
  const tileSupports = (x, y) => {
    const col = Math.floor(x / 16),
      row = Math.floor(y / 16);
    if (col < 0 || col >= 240 || row < 0 || row >= 27) return false;
    const tile = cart[Math.floor(col / 16) * 432 + row * 16 + (col % 16)];
    return (
      tile >= cart[0x1e94 + (tile >> 6)] || tile >= cart[0x1e98 + (tile >> 6)]
    );
  };
  const targetX = r[0x91 + target.slot] + 256 * r[0x76 + target.slot];
  const targetY = r[0xa3 + target.slot] + 256 * r[0x88 + target.slot];
  return {
    x: s.x,
    y: s.y,
    air: s.air,
    supported: [4, 11].some((dx) => tileSupports(s.x + dx, s.y + 32)),
    targetSupported: [3, 12].some((dx) =>
      tileSupports(targetX + dx, targetY + 16),
    ),
    live: s.lives === startLives && !s.dying && s.tileset !== 0,
    id: r[0x671 + target.slot],
    state: r[0x661 + target.slot],
    targetX,
    targetY,
    vy: r.readInt8(0xcf),
  };
}
export function scoreGoomba(trace, farBank = null) {
  if (trace.some((f) => !f.live)) return "died or interrupted";
  const hit = trace.findIndex((f) => f.id === 114 && f.state === 7);
  const walking = (f) => f.id === 114 && f.state === 2;
  const reacting = (f) => f.id === 114 && f.state === 3;
  const before = hit < 0 ? trace : trace.slice(0, hit);
  const impact = before.findIndex((f) => !walking(f));
  const contact = impact >= 0 ? impact : hit;
  if (
    !walking(trace[0]) ||
    (impact >= 0 && (hit < 0 || !before.slice(impact).every(reacting)))
  )
    return "lost original Goomba";
  if (
    hit >= 0 &&
    (!hit ||
      !trace.slice(0, hit).some((f) => f.air) ||
      Math.abs(trace[hit].x - trace[hit].targetX) > 24 ||
      Math.abs(trace[contact].y + 32 - trace[contact].targetY) > 16 ||
      trace[contact - 1].vy <= 0)
  )
    return "unverified hit";
  // Require 12 downstream grounded frames. Mario's Y can change on a slope.
  const tail = trace.slice(-12);
  if (
    tail.length !== 12 ||
    !trace.some((f) => f.air) ||
    !tail.every(
      (f) =>
        !f.air &&
        f.supported &&
        f.x >= (hit < 0 ? f.targetX : trace[hit].targetX) + 24 &&
        (farBank === null || f.x + 4 >= farBank),
    )
  )
    return "no safe finish";
  if (hit < 0 && !tail.at(-1).targetSupported) return "Goomba lacks footing";
  return hit < 0 ? "spare" : "stomp";
}

export async function openGoombaDemo(start, record = false) {
  const dir = mkdtempSync(join(tmpdir(), "mario-goomba-"));
  let host, probe;
  const close = () => {
    host?.close();
    probe?.close();
    rmSync(dir, { recursive: true, force: true });
  };
  try {
    host = await openEncounterHost(dir);
    mkdirSync(join(dir, "probe"));
    probe = await openEncounterHost(join(dir, "probe"));
    let packet = start.prepare
      ? await start.prepare(host)
      : (await prepareScriptStart(host, "goomba", "A")).packet;
    for (const [mask, frames] of start.inputs)
      packet = await host.next({ op: "step", mask, frames });
    const state = observe(packet),
      target = bindGoomba(state);
    if (Buffer.from(packet.ram, "base64")[0x3ef])
      throw Error("Goomba terrain search supports horizontal rooms");
    assert.ok(state.grounded && !state.wallClip);
    const g = state.nearby.find((a) => a.slot === target.slot);
    const facing =
      Buffer.from(packet.ram, "base64")[0xef] & 64 ? "right" : "left";
    const terrain = goombaTerrain(packet, state, target);
    const initial = {
      id: start.id,
      frame: packet.frame,
      digest: createHash("sha256")
        .update(packet.ram)
        .update(packet.cart)
        .digest("hex"),
      x: state.x,
      y: state.y,
      vx: state.vx,
      facing,
      goombaDx: g.dx,
      goombaVx: g.vx,
      goombaFootDy: terrain.enemyFeet - terrain.feet,
      gaps: terrain.gaps,
      target,
    };
    const dy = initial.goombaFootDy;
    const scene =
      `Mario is grounded at x=${state.x}, feet y=${terrain.feet}, facing ${facing}, moving ${state.vx} px/frame horizontally. Goomba G1 is ${g.dx} pixels right, moving ${g.vx} px/frame. Its feet are ${dy ? Math.abs(dy) + " px " + (dy < 0 ? "higher" : "lower") : "level with Mario's"}.` +
      terrain.gaps
        .map(
          (gap) =>
            ` An opening starts ${gap.left - state.x - 8} px from Mario's center. ${gap.right === null ? "Far bank unconfirmed." : "Far bank at x=" + gap.right + "."}`,
        )
        .join("");
    await saveFork(host, probe, packet);
    let runway;
    const history = [],
      film = record
        ? [{ image: packet.image, buttons: buttonNames(packet.mask) }]
        : [];
    async function execute(order) {
      if (!Object.hasOwn(goombaOrders, order) && order !== "hopping")
        throw Error("Unknown maneuver");
      const begin = performance.now();
      let forecast,
        arc,
        attempts = 0;
      if (order !== "hopping" && !runway)
        runway = await measureRunway(
          probe,
          await probe.next({ op: "load", slot: "practice" }),
          target,
        );
      for (arc of order === "hopping"
        ? ["hopping"]
        : arcs(order, runway, terrain)) {
        const p = await probe.next({ op: "load", slot: "practice" });
        forecast = await rollGoomba(
          probe,
          p,
          target,
          arc,
          undefined,
          false,
          terrain,
        );
        attempts++;
        if (order === "hopping" || forecast.outcome === order) break;
      }
      const planMs = Math.round(performance.now() - begin);
      const entry = {
        order,
        attempts,
        planMs,
        forecast: forecast?.outcome ?? "no grounded launch",
        arc,
        outcome: "no verified arc",
        frames: 0,
        inputs: [],
      };
      if (forecast?.outcome === order || order === "hopping") {
        const p = history.length
          ? await host.next({ op: "load", slot: "practice" })
          : packet;
        assert.ok(p.ram === packet.ram && p.cart === packet.cart);
        const trace = [sample(p, target, state.lives)];
        film.length = 0;
        if (record) film.push({ image: p.image, buttons: buttonNames(p.mask) });
        const actual = await rollGoomba(
          host,
          p,
          target,
          arc,
          (f, t, mask) => {
            trace.push(sample(f, target, state.lives));
            const last = entry.inputs.at(-1);
            if (last?.mask === mask) last.frames++;
            else entry.inputs.push({ mask, frames: 1 });
            if (record)
              film.push({ image: f.image, buttons: buttonNames(mask) });
          },
          record,
          terrain,
        );
        assert.ok(
          actual.packet.ram === forecast.packet.ram &&
            actual.packet.cart === forecast.packet.cart &&
            actual.frames === forecast.frames,
        );
        entry.outcome = scoreGoomba(
          trace,
          terrain.gaps.length ? (terrain.gaps.at(-1).right ?? Infinity) : null,
        );
        entry.frames = actual.frames;
        entry.contactFrame = trace.findIndex(
          (f) => f.id === 114 && f.state === 7,
        );
        entry.finish = trace.at(-1);
        if (["stomp", "spare"].includes(forecast.outcome))
          assert.equal(entry.outcome, forecast.outcome);
      }
      entry.elapsedMs = Math.round(performance.now() - begin);
      history.push(entry);
      return entry;
    }
    return {
      initial,
      history,
      film,
      view: () => ({ turn: 0, scene, alert: null }),
      execute,
      inspect: () => host.next({ op: "step", frames: 0, preview: false }),
      close,
      get finished() {
        return history.length > 0;
      },
    };
  } catch (e) {
    close();
    throw e;
  }
}
