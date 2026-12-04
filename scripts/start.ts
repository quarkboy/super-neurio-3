// The front door: checks that everything needed is in place, says plainly
// what is missing, and then starts the game and its stream window.
//
//   node scripts/start.ts [options for gary-campaign.ts]
//   node scripts/start.ts --check        only run the checks
import { existsSync, mkdirSync, readdirSync } from "node:fs";
import { resolve } from "node:path";

const root = resolve(import.meta.dirname, "..");
process.chdir(root);
const problems: string[] = [];

const [major, minor] = process.versions.node.split(".").map(Number);
if (major < 22 || (major === 22 && minor < 18))
  problems.push(`Node.js ${process.versions.node} is too old. This needs 22.18 or newer.`);

let host = "";
try {
  host = (await import("../service/host-path.ts")).hostPath();
} catch (error) {
  problems.push(error.message);
}

let rom = "";
if (!process.env.ROM_PATH) mkdirSync("roms", { recursive: true });
// --patch=a.ips,b.ips: IPS patches applied to a copy of the ROM. Checked here so a mistyped name is said plainly.
const patch = process.argv.find((arg) => arg.startsWith("--patch="))?.slice(8);
if (patch) process.env.ROM_PATCHES = patch;
const patches = (process.env.ROM_PATCHES ?? "").split(",").map((name) => name.trim()).filter(Boolean);
for (const name of patches)
  if (!existsSync(name)) problems.push(`The ROM patch ${resolve(name)} does not exist.`);
try {
  rom = (await import("../service/rom.ts")).findRom();
} catch (error) {
  if (patches.every((name) => existsSync(name)) && /IPS/.test(error.message))
    problems.push(`A ROM patch could not be applied: ${error.message}.`);
  else if (patches.some((name) => !existsSync(name))) { /* already reported above */ }
  else {
    const given = process.env.ROM_PATH;
    const present = given ? [] : readdirSync("roms").filter((name) => name.toLowerCase().endsWith(".nes"));
    problems.push(given && !existsSync(given)
      ? `ROM_PATH points at ${given}, which does not exist.`
      : given || present.length
        ? `${given ?? "The .nes file in " + resolve("roms")} is not the version this needs: Super Mario Bros. 3, US release, revision PRG1 ("Rev A"), in iNES format.`
        : `No game ROM found. Put your own copy of Super Mario Bros. 3 (US, revision PRG1) as a .nes file in ${resolve("roms")}, or set ROM_PATH in .env.`);
  }
}

if (problems.length) {
  console.error("Not ready to start:\n" + problems.map((problem) => "  - " + problem).join("\n"));
  process.exit(1);
}
const check = process.argv.includes("--check");
console.log(`Game host: ${host}\nROM: ${resolve(rom)}`);
if (check) {
  console.log("Everything needed is in place.");
  process.exit(0);
}
await import("./gary-campaign.ts");
