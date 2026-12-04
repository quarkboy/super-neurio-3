import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { copyFileSync, mkdirSync } from "node:fs";
import { resolve } from "node:path";
import { createInterface } from "node:readline";
import { hostPath } from "./host-path.ts";
import { findRom } from "./rom.ts";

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

export async function openEncounterHost(directory, skipVblankWait = false, eventPpu: boolean | "deferred" = false, executable = hostPath(), logicSteps = false) {
  const proc = spawn(
    resolve(executable),
    [
      resolve(findRom()),
      "--batch",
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
      if (pkt.ram || pkt.forecasts || pkt.rooms || pkt.routes)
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
