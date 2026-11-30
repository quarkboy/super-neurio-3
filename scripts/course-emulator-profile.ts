import { appendFileSync } from "node:fs";
import { join } from "node:path";

// Stream native trial timings separately so Gary's prompt and replay stay small.
export function courseEmulatorProfile(directory: string) {
  let turn = 0, phase = "setup", batch = 0, phaseStarted = performance.now();
  let phases: Record<string, number> = {};
  let buffer = "";
  function flush() {
    if (buffer) appendFileSync(join(directory, "emulator-trace.jsonl"), buffer);
    buffer = "";
  }
  function setPhase(next: string) {
    const now = performance.now();
    if (turn && phase !== "play") phases[phase] = (phases[phase] ?? 0) + now - phaseStarted;
    if (next === "room") {
      turn++;
      phases = {};
    }
    phase = next || "play";
    phaseStarted = now;
  }
  function instrument(host, name: string) {
    return {
      ...host,
      async next(command) {
        const {op} = command;
        const trace = op === "probe_course" || op === "step";
        const started = performance.now();
        const result = await host.next(trace ? {...command, trace_simulations: true} : command);
        const wallMs = performance.now() - started;
        const group = phase === "menu" && op === "probe_course"
          ? (command.moves.every(m => m.check_next) ? "continuations" : "candidates")
          : phase;
        const row = {turn, batch: ++batch, host: name, group, op, wallMs};
        if (op === "probe_course") {
          if (!result.simulations || !result.profile) throw Error("Rebuild nes-host for emulator profiling");
          Object.assign(row, {moves: command.moves, endpoints: command.endpoints ?? "off",
            share_prefixes: !!command.share_prefixes, profile: result.profile, simulations: result.simulations});
        } else if (op === "step") {
          if (!result.step_profile) throw Error("Missing native step timings");
          Object.assign(row, {mask: command.mask, ...result.step_profile});
        }
        buffer += JSON.stringify(row) + "\n";
        if (buffer.length >= 256 * 1024) flush();
        return result;
      },
    };
  }
  return {
    instrument, setPhase, flush,
    finishTurn() {
      flush();
      appendFileSync(join(directory, "phase-timings.jsonl"), JSON.stringify({turn, phases}) + "\n");
    },
  };
}
