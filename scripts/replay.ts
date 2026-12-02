import { hostPath } from "../service/host-path.ts";
import { spawnSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { findRom } from "../service/rom.ts";

const [path] = process.argv.slice(2);
if (!path || process.argv.length !== 3) {
  console.error("Usage: npm run replay -- TRACE.jsonl or FAILURE.json");
  process.exit(2);
}
let args;
if (path.endsWith(".json")) {
  const fault = JSON.parse(readFileSync(path, "utf8"));
  if (
    typeof fault.replay !== "string" ||
    !Number.isSafeInteger(fault.frame) ||
    !Number.isSafeInteger(fault.timeline)
  )
    throw Error("Invalid failure report");
  console.log(
    JSON.stringify({
      reason: fault.reason,
      frame: fault.frame,
      timeline: fault.timeline,
      decision:
        fault.id ?? fault.events?.findLast((e) => e.type === "request")?.id,
    }),
  );
  args = [
    "--replay",
    fault.replay,
    "--through",
    fault.timeline + ":" + fault.frame,
  ];
} else args = ["--replay", path];
const result = spawnSync(hostPath(), [findRom(), ...args], {
  stdio: "inherit",
});
if (result.error) console.error(result.error.message);
process.exitCode = result.status ?? 1;
