import {
  linkSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  renameSync,
  writeFileSync,
} from "node:fs";
import { join } from "node:path";
import { openLandingDemo } from "./directed-landings.ts";
import { movingStarts, staticStarts } from "./landing-starts.ts";
import { directWithGary } from "./directed-pipe-gary.ts";

const boarding = process.argv.includes("--boarding");
const crossover = process.argv.includes("--crossover");
const courseRun = process.argv.includes("--course-1-4");
const root = join(
  "run/watch-1-1/directed-landings",
  courseRun ? "course-1-4" : boarding ? "boarding" : crossover ? "crossover" : "",
);
mkdirSync(root, { recursive: true });
const archive = mkdtempSync(join(root, "gary-")),
  runs = [];
const cases = [
  {
    label: "1-4 · Board a falling deck, then choose an exit",
    spec: movingStarts[0],
    turns: 2,
    aim: "Board a wooden platform. Once aboard, pick a different stationary ledge you would like to land on.",
  },
  {
    label: "1-4 · Free choice from the sinking deck",
    spec: movingStarts[5],
    aim: "You are on a sinking deck. Choose for yourself which other platform to land on.",
  },
  {
    label: "1-1 · Gain height",
    spec: staticStarts[0],
    aim: "Choose the highest place Mario can land.",
  },
  {
    label: "1-1 · Go left",
    spec: staticStarts[0],
    swap: true,
    aim: "Choose the landing furthest to Mario’s left.",
  },
  {
    label: "1-1 · Free choice",
    spec: staticStarts[0],
    aim: "Pick a different platform you would like Mario to land on.",
  },
];
const trials = courseRun
  ? [{
      label: "World 1-4 from the entrance",
      spec: { course: "1-4", advance: 0 },
      turns: 400,
      aim: "Clear World 1-4 and survive. Choose each jump or wait as the level scrolls.",
    }]
  : crossover
  ? cases.slice(2, 4).map((c) => ({ ...c, swap: !c.swap }))
  : boarding
    ? cases.slice(0, 1)
    : cases;
for (const c of trials) {
  const d = await openLandingDemo(c.spec, {
    record: true,
    turnLimit: c.turns ?? 1,
    waitFrames: courseRun ? 30 : 15,
  });
  try {
    await d.view();
    if (c.swap) await d.reset(true, true);
    const player = boarding
      ? {
          get finished() {
            return d.finished;
          },
          history: d.history,
          async view() {
            const v = await d.view();
            return {
              ...v,
              aim:
                v.origin.kind === "deck"
                  ? "Choose a stationary platform for Mario to land on next."
                  : "Choose a wooden platform for Mario to ride.",
            };
          },
        }
      : d;
    await directWithGary(
      player,
      async (order, v, meta) => {
        const e = await d.execute(order, v);
        Object.assign(e, meta, {
          aim: v.aim ?? c.aim,
          orders: v.orders,
          scene: v.scene,
          unresolved: v.unresolved,
          planMs: v.planMs,
          probes: v.attempts,
          graph: v.graph,
          hash: v.hash,
        });
        console.log(c.label, order, e.outcome, meta.elapsedMs + " ms");
        return e;
      },
      { aim: c.aim, maxTurns: c.turns ?? 1 },
    );
    runs.push({
      label: c.label,
      aim: c.aim,
      spec: c.spec,
      history: d.history,
      film: d.film,
    });
    writeFileSync(
      join(archive, "decisions.json"),
      JSON.stringify(
        runs.map(({ film, ...r }) => r),
        null,
        2,
      ),
    );
    const html = readFileSync(
      new URL("../web/directed-landings.html", import.meta.url),
      "utf8",
    ).replace("/*RUNS*/", () =>
      JSON.stringify(runs).replaceAll("<", "\\u003c"),
    );
    writeFileSync(join(archive, "index.tmp"), html);
    renameSync(join(archive, "index.tmp"), join(archive, "index.html"));
  } finally {
    d.close();
  }
}
linkSync(join(archive, "index.html"), join(archive, "latest.tmp"));
renameSync(join(archive, "latest.tmp"), join(root, "index.html"));
console.log(archive);
