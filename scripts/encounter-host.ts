import { hostPath } from "../service/host-path.ts";
import { spawn } from "node:child_process";
import { copyFileSync, mkdirSync } from "node:fs";
import assert from "node:assert/strict";
import { resolve } from "node:path";
import { createInterface } from "node:readline";
import { findRom } from "../service/rom.ts";
import { moves, observe } from "../service/smb3.ts";
import { evidence, fixtures } from "./fixtures.ts";

export async function saveFork(host, probe, packet) {
  await host.next({ op: "save", slot: "practice" });
  mkdirSync(resolve(probe.dir, "run"), { recursive: true });
  copyFileSync(
    resolve(host.dir, "run/practice.state"),
    resolve(probe.dir, "run/practice.state"),
  );
  const restored = await probe.next({ op: "load", slot: "practice" });
  assert.ok(
    packet.ram === restored.ram && packet.cart === restored.cart,
    "Fork diverged from live state",
  );
}

export async function openEncounterHost(directory, recordPath = null, skipVblankWait = false, eventPpu: boolean | "deferred" = false, executable = hostPath(), logicSteps = false) {
  const proc = spawn(
    resolve(executable),
    [
      resolve(findRom()),
      "--batch",
      ...(recordPath ? ["--record", recordPath] : []),
    ],
    {
      cwd: directory,
      env: { ...process.env, NES_PREDICTION_VBLANK_SKIP: skipVblankWait || eventPpu ? "1" : "0",
        NES_PREDICTION_EVENT_PPU: eventPpu === "deferred" ? "deferred" : eventPpu ? "1" : "0",
        // Forecasts use the logic-only core wherever the fastest prediction clock was
        // already chosen. Set it to 0 for the exact emulator, or to verify to run both
        // and report differing forecasts on stderr.
        NES_PREDICTION_LOGIC_CORE: process.env.NES_PREDICTION_LOGIC_CORE ?? (eventPpu === "deferred" ? "1" : "0"),
        // An explorer host may also keep its own rehearsed state on the logic core. Such a
        // host answers only step, probe_course, scroll_route, save and load until it loads
        // an exact checkpoint again. Never set this for the host that plays the real game.
        NES_HOST_LOGIC_STEPS: process.env.NES_HOST_LOGIC_STEPS ?? (logicSteps && eventPpu === "deferred" ? "1" : "0") },
      stdio: ["pipe", "pipe", "inherit"],
    },
  );
  // A host stopped while a command is on its way is not an error of its own: the read that follows reports it.
  proc.stdin.on("error", () => {});
  const lines = createInterface({ input: proc.stdout })[Symbol.asyncIterator]();
  async function read() {
    for (;;) {
      const line = await lines.next();
      if (line.done) throw Error("Emulator exited before returning a snapshot");
      const pkt = JSON.parse(line.value);
      if (pkt.error || pkt.event === "rejected")
        throw Error(pkt.error ?? pkt.reason);
      if (pkt.ram || pkt.landings || pkt.forecasts || pkt.rooms || pkt.routes)
        return pkt;
    }
  }
  const send = (command) => proc.stdin.write(JSON.stringify(command) + "\n");
  const next = async (command) => {
    send(command);
    return await read();
  };
  await read();
  return { dir: directory, pid: proc.pid, next, send, close: () => proc.stdin.end(),
    terminate: () => proc.kill() };
}

// Preparation uses ordinary controller input. The setup policy never runs during scoring.
export async function clearedMap(host) {
  const goal = fixtures["goal-card"];
  let pkt;
  for (const [mask, frames] of goal.prefix)
    pkt = await host.next({ op: "step", mask, frames });
  if (!goal.start(evidence(pkt))) throw Error("Goal approach diverged");
  const history = [evidence(pkt)];
  await host.next({ op: "play" });
  host.send({ op: "input", steps: moves(observe(pkt)).jump_to_card[1] });
  for (let t = 0; t < goal.limit; t += 4) {
    pkt = await host.next({ op: "step", frames: 4 });
    history.push(evidence(pkt));
    if (goal.success(history.at(-1), history)) return pkt;
  }
  throw Error("Setup failed to collect the goal card");
}

export async function enterSecondCourse(host) {
  await clearedMap(host);
  let pkt;
  for (const [mask, frames] of [
    [0, 12],
    [128, 32],
    [0, 12],
    [128, 32],
    [0, 12],
    [1, 3],
    [0, 100],
  ])
    pkt = await host.next({ op: "step", mask, frames });
  const cart = Buffer.from(pkt.cart, "base64"),
    s = evidence(pkt);
  if (
    s.tileset !== 3 ||
    s.world !== 1 ||
    cart[0x1978] !== 0 ||
    cart[0x197a] !== 128 ||
    cart[0x1976] !== 32
  )
    throw Error("Expected World 1-2 from the numbered map panel at (128,32)");
  return pkt;
}
