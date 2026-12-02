import { hostPath } from "../service/host-path.ts";
import { spawn } from "node:child_process";
import { createInterface } from "node:readline";
import { findRom } from "../service/rom.ts";
import { observe } from "../service/smb3.ts";

// Same core and input mask as live play, with the wall clock removed.
export async function batch(commands, onSnapshot?) {
  const p = spawn(hostPath(), [findRom(), "--batch"], {
    stdio: ["pipe", "pipe", "inherit"],
  });
  const finished = new Promise((resolve, reject) => {
    p.on("error", reject);
    p.on("close", resolve);
  });
  const lines = createInterface({ input: p.stdout });
  const states = [];
  p.stdin.end(commands.map((c) => JSON.stringify(c)).join("\n") + "\n");
  for await (const line of lines) {
    const pkt = JSON.parse(line);
    if (pkt.error) throw Error(pkt.error);
    if (pkt.ram) {
      const state = { frame: pkt.frame, ...observe(pkt) };
      states.push(state);
      onSnapshot?.(pkt, state);
    }
  }
  if ((await finished) !== 0) throw Error("Batch host failed.");
  return states;
}
export const step = (mask, frames) => ({ op: "step", mask, frames });
