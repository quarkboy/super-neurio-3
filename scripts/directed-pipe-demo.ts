import {
  mkdirSync,
  mkdtempSync,
  readFileSync,
  writeFileSync,
  renameSync,
  linkSync,
} from "node:fs";
import { resolve, join } from "node:path";
import { stdin, stdout } from "node:process";
import { createInterface } from "node:readline/promises";
import { openPipeDemo } from "./directed-pipe.ts";
import { pipeOrders } from "../service/pipe-motor.ts";
import { buttonNames } from "../service/button-script.ts";

const flags = process.argv.slice(2);
if (flags.some((f) => !["--gary", "--interactive"].includes(f)))
  throw Error("Use --gary or --interactive");
const output = resolve("run/watch-1-1/directed-pipe");
mkdirSync(output, { recursive: true });
const archive = mkdtempSync(join(output, "session-"));
const runs = [];
async function record(label, play) {
  const demo = await openPipeDemo();
  async function take(order, view, extra = {}) {
    const entry = await demo.execute(order, view.turn);
    Object.assign(entry, { alert: view.alert, ...extra });
    console.log(label, order, entry.outcome, entry.frames + " frames");
    return entry;
  }
  try {
    await play(demo, take);
    runs.push({
      label,
      history: demo.history,
      film: demo.film.map((f) => ({
        t: f.t,
        image: f.image,
        buttons: buttonNames(f.mask),
      })),
    });
    const json = JSON.stringify(runs).replaceAll("<", "\\u003c");
    const html = readFileSync(
      new URL("../web/directed-pipe.html", import.meta.url),
      "utf8",
    ).replace("/*RUNS*/", () => json);
    writeFileSync(join(archive, "index.tmp"), html);
    renameSync(join(archive, "index.tmp"), join(archive, "index.html"));
  } finally {
    demo.close();
  }
}
for (const [label, orders] of [
  ["Jump across now", ["cross_pipe"]],
  ["Jump while avoiding the plant", ["avoid_plant"]],
  [
    "Wait, land on the lip, then cross",
    ["wait_retraction", "land_on_pipe", "avoid_plant"],
  ],
]) {
  await record(label, async (demo, take) => {
    for (const order of orders) await take(order, await demo.view());
  });
}
if (flags.includes("--gary")) {
  const { directWithGary } = await import("./directed-pipe-gary.ts");
  await record("Gary's decisions", directWithGary);
}
if (flags.includes("--interactive")) {
  const rl = createInterface({ input: stdin, output: stdout });
  try {
    await record("Your decisions", async (demo, take) => {
      while (!demo.finished) {
        const view = await demo.view();
        console.log(view.scene, view.alert ?? "");
        const choice = await rl.question(
          Object.keys(pipeOrders).join(" | ") + " | stop > ",
        );
        if (choice === "stop") break;
        if (Object.hasOwn(pipeOrders, choice)) await take(choice, view);
      }
    });
  } finally {
    rl.close();
  }
}
linkSync(join(archive, "index.html"), join(archive, "latest.tmp"));
renameSync(join(archive, "latest.tmp"), join(output, "index.html"));
console.log(join(archive, "index.html"));
