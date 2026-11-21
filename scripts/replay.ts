import { spawnSync } from "node:child_process";
import { findRom } from "../service/rom.ts";

const [trace] = process.argv.slice(2);
if (!trace || process.argv.length !== 3) {
  console.error("Usage: npm run replay -- PATH_TO_TRACE");
  process.exit(2);
}
const result = spawnSync(
  "target/debug/nes-host",
  [findRom(), "--replay", trace],
  { stdio: "inherit" },
);
if (result.error) console.error(result.error.message);
process.exitCode = result.status ?? 1;
