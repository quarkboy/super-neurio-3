import assert from "node:assert/strict";
import {
  appendFileSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  renameSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { createHash } from "node:crypto";
import { openEncounterHost } from "./encounter-host.ts";
import {
  enterWorld1Course,
  isolatedWorld1Courses as world1Courses,
  world1Result,
} from "./world1-courses.ts";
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
import { observe } from "../service/smb3.ts";
import { buttonNames } from "../service/button-script.ts";
import { directWithGary } from "./directed-pipe-gary.ts";
import { garyTool } from "./gary-mcp.ts";
import { openVideoRecorder } from "../service/video-recorder.ts";

const root = "run/watch-1-1/world1-motor";
mkdirSync(root, { recursive: true });
const suite = process.argv[2] ?? mkdtempSync(join(root, "trial-"));
mkdirSync(suite, { recursive: true });
const scrollWindows = process.argv.includes("--scroll-windows");
const seenOnly = process.argv.includes("--seen-only");
const unlimitedLives = process.argv.includes("--unlimited-lives");
const maxTurns = unlimitedLives ? 500 : 320;
const continuation = process.argv
  .slice(3)
  .find((a) => a.startsWith("--continue-from="))
  ?.slice("--continue-from=".length);
const selected = process.argv
  .slice(3)
  .filter(
    (arg) =>
      arg !== "--scroll-windows" &&
      arg !== "--seen-only" &&
      arg !== "--unlimited-lives" &&
      !arg.startsWith("--continue-from="),
  );
const courses = selected.length
  ? selected
  : Object.keys(world1Courses).map((k) => k.slice(7));
const digest = (p) =>
  createHash("sha256").update(p.ram).update(p.cart).digest("hex");
const resultsPath = join(suite, "results.json");
const results = existsSync(resultsPath)
  ? JSON.parse(readFileSync(resultsPath, "utf8"))
  : [];
const html = readFileSync(
  new URL("../web/directed-landings.html", import.meta.url),
  "utf8",
);
function index() {
  writeFileSync(resultsPath + ".tmp", JSON.stringify(results, null, 2));
  renameSync(resultsPath + ".tmp", resultsPath);
  writeFileSync(
    join(suite, "index.html"),
    "<!doctype html><meta charset=utf-8><title>Gary plays World 1</title><style>body{background:#101721;color:#eee;font:18px system-ui;max-width:58rem;margin:3rem auto}a{color:#99ddff}li{margin:.8rem}</style><h1>Gary plays World 1</h1><p>Independent entrances · one life per encounter · game paused for each decision</p><ul>" +
      results
        .map(
          (r) =>
            '<li><a href="./' +
            r.course +
            '/">' +
            r.course +
            "</a> · " +
            r.outcome +
            " · " +
            r.turns +
            " decisions</li>",
        )
        .join("") +
      "</ul>",
  );
}
for (const course of courses) {
  if (results.some((r) => r.course === course)) continue;
  const encounter = "course-" + course,
    spec = world1Courses[encounter];
  assert.ok(spec);
  const published = join(suite, course, "result.json");
  if (existsSync(published)) {
    results.push(JSON.parse(readFileSync(published, "utf8")));
    index();
    continue;
  }
  const dir = mkdtempSync(join(tmpdir(), "mario-course-")),
    host = await openEncounterHost(dir);
  const out = mkdtempSync(join(suite, course + "-recording-"));
  const filmPath = join(out, "film.json"),
    video = openVideoRecorder(join(out, "film.mp4"), { fps: 60 }),
    history = [];
  let outcome = "",
    win = "",
    maxX = 0,
    frame = 0,
    plateau = 0,
    progress = 0;
  let packet, entrance, atlas, model;
  const aim =
    spec.goal ??
    "Clear World " +
      course +
      " by collecting the goal card. Move towards the level exit, usually to the right.";
  try {
    packet = await enterWorld1Course(host, encounter);
    entrance = evidence(packet);
    const startHash = digest(packet);
    atlas = new CourseAtlas([
      packet,
      ...(await host.next({ op: "course_atlas" })).rooms,
    ]);
    const initialAtlas = atlas.stats();
    console.log(
      course,
      "preloaded",
      initialAtlas.map((r) => [r.width, r.edges]),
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
    if (continuation) {
      const prior = JSON.parse(
        readFileSync(join(continuation, "decisions.json"), "utf8"),
      );
      assert.equal(prior.course, course);
      assert.match(prior.outcome, /^Stalled/);
      for (const h of prior.history) {
        assert.equal(h.hash, digest(packet));
        assert.equal(h.start, frame);
        const images = [];
        for (const mask of h.inputs) {
          packet = await host.next({
            op: "step",
            mask,
            frames: 1,
            preview: true,
          });
          frame++;
          images.push(await picture(packet, mask));
          if (evidence(packet).tileset)
            maxX = Math.max(maxX, position(packet).x);
        }
        assert.equal(h.endHash, digest(packet));
        history.push(h);
        appendFileSync(filmPath, "," + images.join(","));
        appendFileSync(join(out, "turns.jsonl"), JSON.stringify(h) + "\n");
      }
      assert.equal(prior.endHash, digest(packet));
      progress = position(packet).x;
    }
    let bossProgress = bossObjective(packet)?.progress ?? 0;
    let witness;
    let deaths = 0;
    let attempts = 1;
    const seen = seenOnly ? new SeenMemory() : null;
    if (seen) seen.observe(packet);
    const demo = {
      history,
      get finished() {
        return !!outcome;
      },
      async view() {
        const room = atlas.room(packet);
        const v = await menu(host, packet, room, witness, scrollWindows, seen);
        const alert = [...v.byId.values()].some(
          (o) => o.p.deck && o.p.onward == null,
        )
          ? "Some deck landings have no verified next jump to stationary ground."
          : null;
        const baseAim =
          aim +
          " If you reach the rightmost edge of the room without seeing an exit or goal card, take a pipe or door that leads to another screen.";
        const turnAim = v.autoscroll
          ? baseAim +
            " This section is autoscrolling right: keep Mario toward the left or middle of the screen and wait for the level to scroll right instead of jumping blindly into unseen territory."
          : baseAim +
            " When there is no clear safe landing to the right yet — especially near gaps or on moving platforms — wait for a moving platform to carry you or approach instead of jumping blindly into unknown off-screen space.";
        return {
          ...v,
          aim: turnAim,
          turn: history.length,
          hash: digest(packet),
          scene: v.scene,
          alert,
        };
      },
    };
    const cursor = (await garyTool("list_engines")).cursor;
    let infraRetries = 0;
    while (!outcome)
      try {
        await directWithGary(
          demo,
          async (order, v, meta) => {
            const choice = v.byId.get(order);
            assert.equal(v.hash, digest(packet));
            const h = {
              start: frame,
              from: position(packet),
              room: roomKey(packet),
              order,
              orders: v.orders,
              considered: v.considered,
              aim,
              scene: v.scene,
              alert: v.alert,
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
              if (evidence(packet).tileset) {
                maxX = Math.max(maxX, position(packet).x);
                if (seen) seen.observe(packet);
              }
            };
            for (const mask of choice.masks) await step(mask);
            assert.equal(
              digest(packet),
              digest(choice.p),
              "Live NES diverged from forecast",
            );
            witness = choice.follow?.masks;
            // Finish only game-controlled animations. No unrequested jump, walk or attack.
            let raw = evidence(packet);
            for (let n = 0; n < 960; n++) {
              win = world1Result(encounter, raw, entrance);
              if (win || raw.dying || raw.lives < entrance.lives) break;
              if (!inCourseAnimation(packet)) break;
              await step(0);
              raw = evidence(packet);
            }
            let diedThisTurn = false;
            if (win) outcome = win;
            else if (raw.dying || raw.lives < entrance.lives) {
              const reason = "Mario died (" + (observe(packet).death ?? "life lost") + ")";
              if (unlimitedLives) {
                deaths++;
                attempts++;
                diedThisTurn = true;
                console.log(
                  course,
                  reason,
                  "— respawning (attempt " + attempts + ", seen memory kept)",
                );
              } else {
                outcome = reason;
              }
            } else if (!raw.tileset)
              outcome = "Returned to map without verified completion";
            if (h.inputs.length !== choice.masks.length) witness = null;
            const to = position(packet),
              newRoom = roomKey(packet) !== h.room;
            if (newRoom) {
              progress = 0;
              plateau = 0;
            }
            const frontier = Math.max(to.x, to.camera);
            const combat = bossObjective(packet)?.progress ?? 0;
            if (frontier >= progress + 12 || combat > bossProgress) {
              progress = Math.max(progress, frontier);
              bossProgress = Math.max(combat, bossProgress);
              plateau = 0;
            } else plateau += h.inputs.length;
            if (!outcome && !diedThisTurn && plateau >= 780) {
              if (unlimitedLives) {
                deaths++;
                attempts++;
                diedThisTurn = true;
                console.log(
                  course,
                  "Stalled for 780 frames — respawning (attempt " + attempts + ")",
                );
              } else {
                outcome = "Stalled for 780 game frames without advancing";
              }
            }
            if (!outcome && history.length + 1 >= maxTurns)
              outcome = maxTurns + "-order budget exhausted";
            if (diedThisTurn && !outcome) {
              packet = await host.next({ op: "load", slot: "world1" });
              packet = await host.next({ op: "step", mask: 0, frames: 0, preview: true });
              witness = null;
              progress = 0;
              plateau = 0;
              bossProgress = bossObjective(packet)?.progress ?? 0;
            }
            Object.assign(h, {
              to,
              frames: h.inputs.length,
              endHash: digest(packet),
              respawned: diedThisTurn,
              attempt: attempts,
              outcome:
                outcome ||
                (diedThisTurn
                  ? "Mario died — respawned at entrance (remembering explored level)"
                  : choice.text),
            });
            history.push(h);
            appendFileSync(filmPath, "," + images.join(","));
            appendFileSync(join(out, "turns.jsonl"), JSON.stringify(h) + "\n");
            console.log(
              course,
              history.length,
              frame,
              to.x,
              to.feet,
              order,
              h.outcome,
            );
            return h;
          },
          { aim, maxTurns: maxTurns - history.length },
        );
      } catch (e) {
        if (
          !/Gary (response timed out|disconnected|SDK connection failed)/.test(
            e.message,
          ) ||
          ++infraRetries > 3
        )
          throw e;
        // No gameplay occurs while the SDK request is pending.
        console.log(course, "reconnecting", e.message);
        await new Promise((r) => setTimeout(r, 1500));
      }
    const events = await garyTool("read_events", {
      after: cursor,
      keys: ["api/actor/generated"],
    });
    model = [
      ...new Set(
        events.events
          .map((e) => e.data?.metadata?.response?.model)
          .filter(Boolean),
      ),
    ];
    const record = {
      label: "World " + course,
      course,
      video: "film.mp4",
      fps: 60,
      crop: [8, 8, 240, 224],
      aim,
      history,
      outcome,
      startHash,
      endHash: digest(packet),
      entrance,
      final: evidence(packet),
      initialAtlas,
      scrollWindows,
      seenOnly,
      unlimitedLives,
      deaths,
      attempts,
      seenRooms: seen ? Object.fromEntries(seen.rooms) : null,
      continuation,
      atlas: atlas.stats(),
      model,
    };
    writeFileSync(join(out, "decisions.json"), JSON.stringify(record, null, 2));
    appendFileSync(filmPath, "]");
    await video.close();
    writeFileSync(
      join(out, "index.html"),
      html
        .replace("<script>", '<script type="module">')
        .replace(
          "/*RUNS*/",
          '[{...await (await fetch("decisions.json")).json(), film:await (await fetch("film.json")).json()}]',
        ),
    );
    const result = {
      course,
      won: !!win,
      outcome,
      maxX,
      frames: frame,
      turns: history.length,
      deaths,
      attempts,
      seenOnly,
      unlimitedLives,
      model,
    };
    writeFileSync(join(out, "result.json"), JSON.stringify(result, null, 2));
    renameSync(out, join(suite, course));
    results.push(result);
    index();
  } finally {
    host.close();
    rmSync(dir, { recursive: true, force: true });
  }
}
console.log(suite);
