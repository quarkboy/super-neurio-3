// Assembles a release download: the prebuilt game host, a Node.js runtime,
// the scripts and the page, a launcher and the licence notices. No ROM.
//
//   node scripts/package-release.ts --platform=linux-x64|win-x64 --host=PATH [--out=dist] [--node=VERSION]
//
// --host is the nes-host program built for that platform without the window
// feature. The Node.js runtime is downloaded from nodejs.org for the platform
// and checked against the published SHA-256 list; --node picks its version
// (default: the version running this script).
import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { chmodSync, cpSync, existsSync, mkdirSync, readFileSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { basename, join, resolve } from "node:path";

const root = resolve(import.meta.dirname, "..");
const option = (name: string) => process.argv.find((a) => a.startsWith("--" + name + "="))?.split("=").slice(1).join("=");
const platform = option("platform");
if (platform !== "linux-x64" && platform !== "win-x64") throw Error("Give --platform=linux-x64 or --platform=win-x64");
const windows = platform === "win-x64";
const host = resolve(option("host") ?? "");
if (!option("host") || !existsSync(host)) throw Error("Give --host=PATH to the built nes-host program");
const version: string = JSON.parse(readFileSync(join(root, "package.json"), "utf8")).version;
const nodeVersion = (option("node") ?? process.versions.node).replace(/^v/, "");
const outDir = resolve(option("out") ?? join(root, "dist"));
const name = `super-neurio-3-v${version}-${platform}`;
const stage = join(outDir, name);
const run = (command: string, args: string[], cwd = root) => {
  const done = spawnSync(command, args, { cwd, encoding: "utf8", maxBuffer: 1 << 28 });
  if (done.status !== 0) throw Error(`${command} ${args.join(" ")} failed: ${done.stderr || done.error}`);
  return done.stdout;
};

rmSync(stage, { recursive: true, force: true });
mkdirSync(join(stage, "bin"), { recursive: true });
mkdirSync(join(stage, "runtime"));
mkdirSync(join(stage, "roms"));

// The program itself: everything the launcher runs, and nothing that only matters for building.
for (const dir of ["scripts", "service", "web"])
  cpSync(join(root, dir), join(stage, dir), { recursive: true,
    filter: (source) => !/__pycache__|\.patch$|\.py$|setup\.sh$|package-release\.ts$/.test(source) });
for (const file of ["package.json", "README.md", "LICENSE", ".env.example"]) cpSync(join(root, file), join(stage, file));
const libraries = Object.keys(JSON.parse(readFileSync(join(root, "package.json"), "utf8")).dependencies);
for (const library of libraries) cpSync(join(root, "node_modules", library), join(stage, "node_modules", library), { recursive: true });
cpSync(host, join(stage, "bin", windows ? "nes-host.exe" : "nes-host"));
writeFileSync(join(stage, "roms", "PUT-YOUR-ROM-HERE.txt"),
  "Put your own copy of Super Mario Bros. 3 here as a .nes file.\n" +
  "It must be the US release, revision PRG1 (\"Rev A\"), in iNES format. No game is included with this download.\n");

// The Node.js runtime for the target platform, checked against nodejs.org's own list of hashes.
const dist = `https://nodejs.org/dist/v${nodeVersion}`;
const archive = windows ? `node-v${nodeVersion}-win-x64.zip` : `node-v${nodeVersion}-linux-x64.tar.gz`;
const fetched = async (url: string) => {
  const reply = await fetch(url);
  if (!reply.ok) throw Error(`${url}: ${reply.status}`);
  return Buffer.from(await reply.arrayBuffer());
};
const sums = (await fetched(`${dist}/SHASUMS256.txt`)).toString();
const expected = sums.split("\n").find((line) => line.endsWith("  " + archive))?.split(" ")[0];
if (!expected) throw Error(`${archive} is not listed for Node.js ${nodeVersion}`);
const bytes = await fetched(`${dist}/${archive}`);
if (createHash("sha256").update(bytes).digest("hex") !== expected) throw Error("The Node.js download does not match its published hash");
const unpack = join(outDir, "node-" + platform);
rmSync(unpack, { recursive: true, force: true });
mkdirSync(unpack, { recursive: true });
writeFileSync(join(unpack, archive), bytes);
// tar reads both kinds: GNU tar the .tar.gz, and the bsdtar on Windows and macOS the .zip too.
if (windows && process.platform !== "win32") run("unzip", ["-q", archive], unpack);
else run("tar", ["-xf", archive], unpack);
const nodeDir = join(unpack, archive.replace(/\.zip$|\.tar\.gz$/, ""));
cpSync(join(nodeDir, windows ? "node.exe" : "bin/node"), join(stage, "runtime", windows ? "node.exe" : "node"));
cpSync(join(nodeDir, "LICENSE"), join(stage, "runtime", "NODE-LICENSE.txt"));
rmSync(unpack, { recursive: true, force: true });

// Launchers. The working folder is the download's own, so roms/, run/ and .env sit beside them.
writeFileSync(join(stage, "super-neurio-3"),
  '#!/bin/sh\ncd "$(dirname "$0")" || exit 1\nexec ./runtime/node --env-file-if-exists=.env scripts/start.ts "$@"\n');
writeFileSync(join(stage, "super-neurio-3.cmd"),
  '@echo off\r\ncd /d "%~dp0"\r\nruntime\\node.exe --env-file-if-exists=.env scripts\\start.ts %*\r\nif errorlevel 1 pause\r\n');
if (!windows) {
  rmSync(join(stage, "super-neurio-3.cmd"));
  chmodSync(join(stage, "super-neurio-3"), 0o755);
  chmodSync(join(stage, "bin", "nes-host"), 0o755);
  chmodSync(join(stage, "runtime", "node"), 0o755);
} else rmSync(join(stage, "super-neurio-3"));

// Licences of everything compiled into the host or shipped beside it.
const target = windows ? "x86_64-pc-windows-gnu" : "x86_64-unknown-linux-gnu";
const used = new Set(run("cargo", ["tree", "--locked", "--no-default-features", "--edges", "normal,build", "--target", target,
  "--prefix", "none", "--format", "{p}"]).split("\n").map((line) => line.split(" ").slice(0, 2).join(" ")).filter(Boolean));
const metadata = JSON.parse(run("cargo", ["metadata", "--locked", "--format-version", "1"]));
const notices: string[] = [
  "Third-party software in this download",
  "=====================================",
  "",
  "Node.js runtime: see runtime/NODE-LICENSE.txt.",
  "",
];
const licenceText = (dir: string) => readdirSync(dir).filter((file) => /^(licen[cs]e|copying|notice)/i.test(file)).sort()
  .map((file) => `--- ${file} ---\n${readFileSync(join(dir, file), "utf8").trim()}\n`).join("\n");
for (const crate of metadata.packages.sort((a, b) => a.name.localeCompare(b.name))) {
  if (crate.name === "nes-host" || !used.has(`${crate.name} v${crate.version}`)) continue;
  const dir = resolve(crate.manifest_path, "..");
  // A crate inside a larger repository keeps its licence files at that repository's top.
  const text = licenceText(dir) || (existsSync(join(dir, "..", "Cargo.toml")) ? licenceText(join(dir, "..")) : "");
  notices.push(`${crate.name} ${crate.version} (Rust) — ${crate.license ?? "see below"}`, crate.repository ?? "", "",
    text || "(No licence file is packaged with this crate; the licence named above applies.)\n", "");
}
for (const library of libraries) {
  const dir = join(root, "node_modules", library);
  const info = JSON.parse(readFileSync(join(dir, "package.json"), "utf8"));
  notices.push(`${info.name} ${info.version} (JavaScript) — ${info.license}`, "", licenceText(dir), "");
}
writeFileSync(join(stage, "THIRD-PARTY-LICENSES.txt"), notices.join("\n"));

// One archive and its hash.
const packed = windows ? name + ".zip" : name + ".tar.gz";
rmSync(join(outDir, packed), { force: true });
if (!windows) run("tar", ["-czf", packed, name], outDir);
else if (process.platform === "win32") run("tar", ["-a", "-cf", packed, name], outDir);
else run("zip", ["-qr", packed, name], outDir);
const hash = createHash("sha256").update(readFileSync(join(outDir, packed))).digest("hex");
writeFileSync(join(outDir, packed + ".sha256"), `${hash}  ${basename(packed)}\n`);
console.log(`${join(outDir, packed)}\n${hash}`);
