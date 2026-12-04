import { mkdirSync, readFileSync, readdirSync, writeFileSync } from "node:fs";
import { createHash } from "node:crypto";
import { join } from "node:path";
import { applyIps } from "./ips.ts";
import { payloadHash } from "./smb3.ts";

// ROM_PATCHES names IPS patches, separated by commas, to apply to the ROM
// before the game starts: new drawings, for instance. The patched copy is
// written under run/patched/ and the original file is left as it is.
function patched(path: string) {
  const patches = (process.env.ROM_PATCHES ?? "").split(",").map((name) => name.trim()).filter(Boolean);
  if (!patches.length) return path;
  let rom = readFileSync(path);
  const original = rom, program = 16 + (rom[6] & 4 ? 512 : 0) + rom[4] * 0x4000;
  for (const name of patches) rom = applyIps(rom, readFileSync(name));
  // Drawings live after the program. A patch that reaches into the program changes how the game plays.
  if (rom.length !== original.length || !rom.subarray(0, program).equals(original.subarray(0, program)))
    console.warn("ROM patch: this changes the game's program, not only its drawings. What the planner knows about the game may no longer hold.");
  const out = join("run", "patched", createHash("sha256").update(rom).digest("hex").slice(0, 16) + ".nes");
  mkdirSync(join("run", "patched"), { recursive: true });
  writeFileSync(out, rom);
  return out;
}

export function findRom() {
  const files = process.env.ROM_PATH
    ? [process.env.ROM_PATH]
    : readdirSync("roms")
        .filter((n) => n.toLowerCase().endsWith(".nes"))
        .map((n) => join("roms", n));
  for (const path of files) {
    const rom = readFileSync(path);
    if (
      rom.subarray(0, 4).toString("hex") !== "4e45531a" ||
      ((rom[6] >> 4) | (rom[7] & 240)) !== 4
    )
      continue;
    const body = rom.subarray(16 + (rom[6] & 4 ? 512 : 0));
    if (createHash("sha256").update(body).digest("hex") === payloadHash)
      return patched(path);
  }
  throw Error(
    "Place the US PRG1 SMB3 iNES ROM in roms/ or configure ROM_PATH.",
  );
}
