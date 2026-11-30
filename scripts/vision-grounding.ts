import { mkdirSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { openEncounterHost, enterSecondCourse } from "./encounter-host.ts";
import { fixtures } from "./fixtures.ts";
import { jevRequest } from "../service/bridges.ts";
import { screenJpeg } from "./vision-frame.ts";

const dir = resolve(process.argv[2] ?? "run/vision-gap-v1");
mkdirSync(dir, { recursive: true });
const frames = [];
const host = await openEncounterHost(mkdtempSync(join(dir, "inspect-")));
try {
  await host.next({ op: "save", slot: "world1" });
  let pkt;
  for (const [mask, frames] of fixtures["entrance-goomba"].prefix)
    pkt = await host.next({ op: "step", mask, frames });
  frames.push({ stage: "1-1", lead: "entrance", gap: false, image: pkt.image });
  await host.next({ op: "load", slot: "world1" });
  pkt = await enterSecondCourse(host);
  frames.push({ stage: "1-2", lead: "entrance", gap: false, image: pkt.image });
} finally {
  host.close();
}
for (const [stage, leads] of [
  ["1-1", [-8, 0, 8]],
  ["1-2", [234, 246, 254]],
]) {
  for (const lead of leads) {
    const film = JSON.parse(
      readFileSync(
        join(dir, [stage, lead, "right_hold_0.film.json"].join("_")),
        "utf8",
      ),
    );
    frames.push({ stage, lead, gap: true, image: film[0].image });
  }
}
const questions = {
  direction: {
    type: "choice",
    instructions:
      "Where is the nearest visible break in the walkable ground relative to Mario? Use screen directions.",
    criteria: {
      left: "On the screen to Mario's left",
      right: "On the screen to Mario's right",
      none: "No ground break is visible",
    },
  },
};
const results = [];
for (const [i, { stage, lead, gap, image }] of frames.entries()) {
  for (const mirror of i % 2 ? [true, false] : [false, true]) {
    const body = await jevRequest(
      {},
      questions,
      AbortSignal.timeout(30000),
      screenJpeg(image, mirror),
    );
    const expected = gap ? (mirror ? "left" : "right") : "none";
    const selected = body.answers.direction.choice;
    results.push({
      stage,
      lead,
      mirror,
      expected,
      selected,
      pass: selected === expected,
      model: body.model,
    });
    writeFileSync(
      join(dir, "grounding.json"),
      JSON.stringify(results, null, 2),
    );
    console.log(stage, lead, mirror, expected, selected);
  }
}
