import { spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync } from "node:fs";
import { basename, join } from "node:path";

function execute(args) {
  const r = spawnSync(process.execPath, args, { stdio: "inherit" });
  if (r.error) throw r.error;
  if (r.status !== 0) throw Error("Mushroom demonstration failed");
}
mkdirSync("run", { recursive: true });
const run = mkdtempSync("run/mush-demo-"),
  group = basename(run);
const wood = process.argv.includes("--wood");
execute([
  "--env-file-if-exists=.env",
  "scripts/mushroom-bench.ts",
  run,
  "--demo",
  "--cross-walls",
  ...(wood ? ["--wood", "--on-emergence", "--moving-starts"] : []),
]);
const scores = JSON.parse(readFileSync(join(run, "scores.json"), "utf8"));
for (const r of scores.filter((r) => r.policy === "jev"))
  console.log(
    r.order,
    "=>",
    r.choice,
    "=>",
    r.outcome,
    r.pass ? "PASS" : "MISS",
  );
const viewer = join("run/watch-1-1", group);
execute(["scripts/publish-encounters.ts", viewer, run]);
const demo = scores.filter((row) => row.policy === "jev");
const query =
  "?" +
  new URLSearchParams({
    group,
    a: demo.find((row) => row.job === "collect").key,
    b: demo.find((row) => row.job === "skip").key,
  });
const url = "http://localhost:8791/" + group + "/" + query;
try {
  const resp = await fetch("http://localhost:8791/" + group + "/index.json", {
    signal: AbortSignal.timeout(1200),
  });
  if (!resp.ok || !(group in (await resp.json())))
    throw Error("No compatible local viewer");
  console.log(url);
} catch {
  console.log("Serving this replay on loopback. Ctrl-C closes the viewer.");
  console.log("http://localhost:8792/" + query);
  const r = spawnSync(
    "python3",
    ["-m", "http.server", "8792", "--bind", "127.0.0.1", "--directory", viewer],
    { stdio: "inherit" },
  );
  if (r.error) throw r.error;
  if (r.status) process.exitCode = r.status;
}
