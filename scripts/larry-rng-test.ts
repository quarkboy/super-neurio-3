import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import {
  appendFileSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  renameSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { openEncounterHost } from "./encounter-host.ts";
import { enterWorld1Course, world1Result } from "./world1-courses.ts";
import { evidence } from "./fixtures.ts";
import {
  CourseAtlas,
  SeenMemory,
  bossObjective,
  inCourseAnimation,
  menu,
  position,
  roomKey,
} from "../service/course-motor.ts";
import { buttonNames } from "../service/button-script.ts";
import { directWithGary } from "./directed-pipe-gary.ts";
import { garyTool } from "./gary-mcp.ts";
import { openVideoRecorder } from "../service/video-recorder.ts";

const root = "run/watch-1-1/larry-rng";
mkdirSync(root, { recursive: true });
const outDir = process.argv[2] ?? join(root, "trial-1");
const rngSamples = Number(
  process.argv.find((a) => a.startsWith("--rng-samples="))?.split("=")[1] ?? 8,
);
const maxAttempts = Number(
  process.argv.find((a) => a.startsWith("--max-attempts="))?.split("=")[1] ?? 5,
);
const seenOnly = !process.argv.includes("--full-map");
const digest = (p) =>
  createHash("sha256").update(p.ram).update(p.cart).digest("hex");

// Replay the verified 1-airship approach right into Larry's boss room (turn 34, x=112, feet=60).
const prior = JSON.parse(
  readFileSync(
    "run/watch-1-1/world1-motor/airship-wand/1-airship/decisions.json",
    "utf8",
  ),
);
const firstLarry = prior.history.findIndex((h) => h.room === "10/0/0/0/0");
assert.ok(firstLarry > 0, "Could not locate Larry room entry in prior archive");

const work = mkdtempSync(join(root, "recording-"));
const dir = mkdtempSync(join(tmpdir(), "larry-rng-"));
const host = await openEncounterHost(dir);
const filmPath = join(work, "film.json");
const video = openVideoRecorder(join(work, "film.mp4"), {
  fps: 60,
  crop: [8, 8, 240, 224],
});
const html = readFileSync(
  new URL("../web/directed-landings.html", import.meta.url),
  "utf8",
);

try {
  let packet = await enterWorld1Course(host, "course-1-airship");
  const entrance = evidence(packet);
  for (let i = 0; i < firstLarry; i++) {
    const h = prior.history[i];
    for (let j = 0; j < h.inputs.length; ) {
      const m = h.inputs[j];
      let n = 1;
      while (h.inputs[j + n] === m) n++;
      packet = await host.next({
        op: "step",
        mask: m,
        frames: n,
        preview: false,
      });
      j += n;
    }
  }
  await host.next({ op: "save", slot: "practice" });
  packet = await host.next({ op: "step", mask: 0, frames: 0, preview: true });
  const startHash = digest(packet);
  const atlas = new CourseAtlas([packet]);
  const seen = seenOnly ? new SeenMemory() : null;
  if (seen) seen.observe(packet);

  console.log(
    "Larry boss room fixture ready at",
    position(packet),
    "boss=",
    bossObjective(packet),
    "rngSamples=" + rngSamples,
    "seenOnly=" + seenOnly,
  );

  const picture = async (p, mask) => {
    const pos = position(p);
    await video.writeBase64(p.image);
    return JSON.stringify({
      buttons: buttonNames(mask),
      markers: [],
      camX: pos.camera,
      camY: pos.cameraY,
    });
  };
  writeFileSync(filmPath, "[" + (await picture(packet, 0)));

  const history = [];
  let frame = 0;
  let attempts = 1;
  let deaths = 0;
  let outcome = "";
  let win = "";
  const aim =
    "Defeat Larry Koopa (3 stomps) and recover the dropped royal wand. Larry's wand blasts and jumps are RNG-driven — menu options show estimated hit and survival probabilities across " +
    rngSamples +
    " sampled RNG seeds, not guarantees.";

  const demo = {
    history,
    get finished() {
      return !!outcome;
    },
    async view() {
      const room = atlas.room(packet);
      const v = await menu(host, packet, room, null, true, seen, rngSamples);
      return {
        ...v,
        aim,
        turn: history.length,
        hash: digest(packet),
        alert: null,
      };
    },
  };

  const cursor = (await garyTool("list_engines")).cursor;
  let infraRetries = 0;
  while (!outcome) {
    try {
      await directWithGary(
        demo,
        async (order, v, meta) => {
          const choice = v.byId.get(order);
          assert.equal(v.hash, digest(packet));
          const beforeBoss = bossObjective(packet);
          const h = {
            start: frame,
            from: position(packet),
            room: roomKey(packet),
            order,
            orders: v.orders,
            considered: v.considered,
            rngForecast: choice.p.rng ?? null,
            aim,
            scene: v.scene,
            planMs: v.planMs,
            probes: v.probes,
            ...meta,
            inputs: [],
            hash: v.hash,
          };
          const images = [];
          const step = async (mask) => {
            packet = await host.next({
              op: "step",
              frames: 1,
              mask,
              preview: true,
            });
            frame++;
            h.inputs.push(mask);
            images.push(await picture(packet, mask));
            if (seen && evidence(packet).tileset) seen.observe(packet);
          };
          for (const mask of choice.masks) await step(mask);
          let raw = evidence(packet);
          for (let n = 0; n < 960; n++) {
            win = world1Result("course-1-airship", raw, entrance);
            if (win || raw.dying || raw.lives < entrance.lives) break;
            if (!inCourseAnimation(packet)) break;
            await step(0);
            raw = evidence(packet);
          }
          const afterBoss = bossObjective(packet);
          const liveHit =
            beforeBoss && afterBoss && afterBoss.hits > beforeBoss.hits;
          let respawned = false;
          if (win) outcome = win;
          else if (raw.dying || raw.lives < entrance.lives) {
            deaths++;
            if (attempts >= maxAttempts) {
              outcome =
                "Died on final attempt (" + attempts + "/" + maxAttempts + ")";
            } else {
              attempts++;
              respawned = true;
              packet = await host.next({ op: "load", slot: "practice" });
              packet = await host.next({
                op: "step",
                mask: 0,
                frames: 0,
                preview: true,
              });
            }
          }
          if (!outcome && history.length + 1 >= 120) {
            outcome = "120-decision budget exhausted";
          }
          Object.assign(h, {
            to: position(packet),
            frames: h.inputs.length,
            endHash: digest(packet),
            liveHit: Boolean(liveHit),
            respawned,
            attempt: attempts,
            outcome:
              outcome ||
              (respawned
                ? "Mario died on real RNG — respawning in Larry's room (attempt " +
                  attempts +
                  ")"
                : (liveHit ? "[LIVE HIT " + afterBoss.hits + "/3] " : "") +
                  choice.text),
          });
          history.push(h);
          appendFileSync(filmPath, "," + images.join(","));
          appendFileSync(join(work, "turns.jsonl"), JSON.stringify(h) + "\n");
          console.log(
            `#${history.length} (att ${attempts}) f=${frame} ${order} -> ${h.outcome.slice(0, 145)}`,
          );
          return h;
        },
        { aim, maxTurns: 120 - history.length },
      );
    } catch (e) {
      if (
        !/Gary (response timed out|disconnected|SDK connection failed)/.test(
          e.message,
        ) ||
        ++infraRetries > 3
      )
        throw e;
      await new Promise((r) => setTimeout(r, 1500));
    }
  }

  const events = await garyTool("read_events", {
    after: cursor,
    keys: ["api/actor/generated"],
  });
  const model = [
    ...new Set(
      events.events
        .map((e) => e.data?.metadata?.response?.model)
        .filter(Boolean),
    ),
  ];
  const record = {
    label: "Larry Koopa RNG Probability Test (" + rngSamples + " seeds)",
    course: "1-airship-larry",
    video: "film.mp4",
    fps: 60,
    crop: [8, 8, 240, 224],
    rngSamples,
    seenOnly,
    aim,
    history,
    outcome,
    won: Boolean(win),
    deaths,
    attempts,
    startHash,
    endHash: digest(packet),
    model,
  };
  writeFileSync(join(work, "decisions.json"), JSON.stringify(record, null, 2));
  appendFileSync(filmPath, "]");
  await video.close();
  writeFileSync(
    join(work, "index.html"),
    html
      .replace("<script>", '<script type="module">')
      .replace(
        "/*RUNS*/",
        '[{...await (await fetch("decisions.json")).json(), film:await (await fetch("film.json")).json()}]',
      ),
  );
  const result = {
    won: Boolean(win),
    outcome,
    turns: history.length,
    frames: frame,
    deaths,
    attempts,
    rngSamples,
    model,
  };
  writeFileSync(join(work, "result.json"), JSON.stringify(result, null, 2));
  rmSync(outDir, { recursive: true, force: true });
  renameSync(work, outDir);
  console.log("Done:", JSON.stringify(result, null, 2));
  console.log("Archive:", outDir);
} finally {
  host.close();
  rmSync(dir, { recursive: true, force: true });
}
