import { readFileSync, readdirSync } from "node:fs";
import { createHash } from "node:crypto";
import { join } from "node:path";
import { payloadHash } from "./smb3.ts";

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
      return path;
  }
  throw Error(
    "Place the US PRG1 SMB3 iNES ROM in roms/ or configure ROM_PATH.",
  );
}
