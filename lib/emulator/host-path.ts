// Where the game host program is, and whether it matches these scripts.
// A release download carries it in bin/; a source checkout builds it into target/.
import { spawnSync } from "node:child_process";
import { existsSync, readFileSync } from "node:fs";
import { join, resolve } from "node:path";

const root = resolve(import.meta.dirname, "../..");
const name = process.platform === "win32" ? "nes-host.exe" : "nes-host";
let checked: string | undefined;

/** The version the scripts and the host must share. */
export const version: string = JSON.parse(readFileSync(join(root, "package.json"), "utf8")).version;

export function hostPath() {
  if (checked) return checked;
  const places = [process.env.NES_HOST, join(root, "bin", name), join(root, "target", "debug", name)].filter(Boolean) as string[];
  const found = places.find((place) => existsSync(place));
  if (!found)
    throw Error("The game host program was not found. From a source checkout, run: bash scripts/setup.sh. " +
      "From a release download, keep the bin folder beside the scripts.");
  const reply = spawnSync(found, ["--version"], { encoding: "utf8" });
  const built = /^nes-host (\S+)/.exec(reply.stdout ?? "")?.[1];
  if (built !== version)
    throw Error(`The game host at ${found} is version ${built ?? "unknown"}, but these scripts are version ${version}. ` +
      "Rebuild it (bash scripts/setup.sh) or use the host that came with this download.");
  checked = resolve(found);
  return checked;
}
