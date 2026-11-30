import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import {
  appendFileSync,
  copyFileSync,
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
import { StageRouteAdvisor } from "./search-stage.ts";
import { evidence } from "./fixtures.ts";
import { pyramidPanelCleared, pyramidResult } from "./pyramid-result.ts";
import { PassageMemory, passagePercept } from "../service/passage-memory.ts";
import {
  CourseAtlas,
  SeenMemory,
  inCourseAnimation,
  menu,
  position,
  roomKey,
} from "../service/course-motor.ts";
import { buttonNames } from "../service/button-script.ts";
import { directWithGary } from "./directed-pipe-gary.ts";
import { garyTool } from "./gary-mcp.ts";
import { openVideoRecorder } from "../service/video-recorder.ts";

const root = "run/watch-1-1/world2-pyramid";
const routeSearch = process.argv.includes("--route-search");
mkdirSync(root, { recursive: true });
const outDir = process.argv.slice(2).find((arg) => !arg.startsWith("--")) ??
  join(root, routeSearch || process.argv.includes("--explorer") ? `explorer-${Date.now()}` : "trial-1");
const rngSamples = Number(
  process.argv.find((a) => a.startsWith("--rng-samples="))?.split("=")[1] ?? 8,
);
const maxAttempts = Number(
  process.argv.find((a) => a.startsWith("--max-attempts="))?.split("=")[1] ?? 3,
);
const maxTurns = Number(
  process.argv.find((a) => a.startsWith("--max-turns="))?.split("=")[1] ?? (routeSearch ? 250 : 50),
);
const seenOnly = !routeSearch && !process.argv.includes("--full-map");
const passages = routeSearch || process.argv.includes("--explorer") ? new PassageMemory() : null;
const digest = (p) =>
  createHash("sha256").update(p.ram).update(p.cart).digest("hex");

const work = mkdtempSync(join(root, "recording-"));
const dir = mkdtempSync(join(tmpdir(), "w2-pyramid-"));
const host = await openEncounterHost(dir);
const advisor = routeSearch ? new StageRouteAdvisor() : null;
const probeDir = join(dir, "rehearsal");
if (routeSearch) mkdirSync(probeDir);
const probe = routeSearch ? await openEncounterHost(probeDir) : null;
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
  mkdirSync(join(dir, "run"), { recursive: true });
  copyFileSync("states/world2-pyramid.state", join(dir, "run/practice.state"));
  let packet = await host.next({ op: "load", slot: "practice" });
  packet = await host.next({ op: "step", mask: 0, frames: 0, preview: true });
  const entrance = { ...evidence(packet), panelCleared: pyramidPanelCleared(packet) };
  const startHash = digest(packet);
  const atlas = new CourseAtlas([
    packet,
    ...(await host.next({ op: "course_atlas" })).rooms,
  ]);
  const observed = new SeenMemory();
  const seen = seenOnly ? observed : null;
  observed.observe(packet);
  passages?.observe(passagePercept(packet));

  console.log(
    "World 2 Pyramid fixture ready at",
    position(packet),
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
  let awardedCard = 0;
  let witness = null;
  let lastRoom = roomKey(packet);
  let bestX = position(packet).x;
  let turnsSinceProgress = 0;
  const baseAim = passages ? "Clear the level." :
    "Clear the World 2 Pyramid: enter the pyramid door/pipe, stomp Buzzy Beetles or Koopas and pick up/kick their shells to break blocking brick walls (or duck-slide / break bricks as needed), exit the pyramid, and collect the goal card. If you reach the rightmost edge of a room without seeing an exit or goal card, take a pipe or door that leads to another screen.";

  const demo = {
    history,
    get finished() {
      return !!outcome;
    },
    async view() {
      const room = atlas.room(packet);
      const v = await menu(host, packet, room, witness, true, seen, rngSamples);
      const alert =
        turnsSinceProgress >= 12
          ? "STUCK (" +
            turnsSinceProgress +
            " turns without forward progress): stop repeating waits or small jumps here! Backtrack left to an earlier ledge or upper route, look for a shell to carry back and break the brick wall, or find another path around the obstacle."
          : turnsSinceProgress >= 6
            ? "No forward progress for " +
              turnsSinceProgress +
              " turns. If a wall or dead end blocks you to the right, try backtracking left, climbing to a higher route, taking a door/pipe, or carrying a Koopa/Buzzy Beetle shell to break blocking bricks."
            : null;
      const passageAdvice = passages?.advise(v.considered);
      const suggestion = advisor && await advisor.suggest(host, probe, packet, room, observed.entrances);
      let routeAdvice = null;
      if (suggestion) {
        const { move, target } = suggestion;
        const text = move.name + " toward (" + move.end.x + ", " + move.end.feet + ") on the route to the " +
          target.name + " at (" + target.x + ", " + target.y + ").";
        v.byId.set("route", { masks: move.masks, text, end: move.end });
        v.orders.route = text;
        v.considered.route = { kind: move.name, category: "objective", end: move.end,
          path: [[move.x, move.feet], [move.end.x, move.end.feet]] };
        routeAdvice = "Screen goal: " + suggestion.screenGoal + " Suggested maneuver: route.";
      }
      return {
        ...v,
        aim: baseAim,
        turn: history.length,
        hash: digest(packet),
        passageAdvice,
        alert: routeAdvice ?? (passages ? passageAdvice?.text : alert),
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
          advisor?.selected(order === "route");
          passages?.startManeuver();
          const h = {
            start: frame,
            from: position(packet),
            room: roomKey(packet),
            order,
            orders: v.orders,
            considered: v.considered,
            aim: baseAim,
            scene: v.scene,
            planMs: v.planMs,
            probes: v.probes,
            ...(passages ? { passageAdvice: v.passageAdvice ?? null } : {}),
            ...meta,
            inputs: [],
            hash: v.hash,
          };
          const images = [];
          const passageEvents = [];
          const step = async (mask) => {
            packet = await host.next({
              op: "step",
              frames: 1,
              mask,
              preview: true,
            });
            frame++;
            for (const event of passages?.observe(passagePercept(packet)) ?? [])
              passageEvents.push({ frame, ...event });
            h.inputs.push(mask);
            images.push(await picture(packet, mask));
            const live = evidence(packet);
            if (live.tileset && (live.endCardFlag & 0x80) && live.firstCard)
              awardedCard = live.firstCard;
            if (seen || advisor) observed.observe(packet);
          };
          for (const mask of choice.masks) await step(mask);
          let raw = evidence(packet);
          for (let n = 0; n < 960; n++) {
            if (pyramidResult(packet, raw, entrance, awardedCard)) {
              win = "Cleared World 2 Pyramid";
              break;
            }
            if (raw.dying || raw.lives < entrance.lives) break;
            if (!raw.tileset && raw.renderer === 0xc0 && raw.mapOperation === 13 && raw.mapTravel === 0) {
              outcome = "Returned to the map without a verified pyramid clear";
              break;
            }
            if (!inCourseAnimation(packet)) break;
            await step(0);
            raw = evidence(packet);
          }
          witness = choice.follow?.masks ?? null;
          let respawned = false;
          if (win) outcome = win;
          else if (raw.dying || raw.lives < entrance.lives) {
            deaths++;
            awardedCard = 0;
            witness = null;
            if (attempts >= maxAttempts) {
              outcome =
                "Died on final attempt (" + attempts + "/" + maxAttempts + ")";
            } else {
              attempts++;
              respawned = true;
              h.beforeReloadHash = digest(packet);
              // The rehearsal fork uses the host's practice slot as a scratch snapshot.
              if (advisor) copyFileSync("states/world2-pyramid.state", join(dir, "run/practice.state"));
              observed.resetTraversal();
              packet = await host.next({ op: "load", slot: "practice" });
              packet = await host.next({
                op: "step",
                mask: 0,
                frames: 0,
                preview: true,
              });
              passages?.observe(null);
              passages?.observe(passagePercept(packet));
            }
          }
          if (!outcome && history.length + 1 >= maxTurns) {
            outcome = maxTurns + "-decision budget exhausted";
          }
          const curRoom = roomKey(packet);
          const curPos = position(packet);
          if (respawned || curRoom !== lastRoom) {
            lastRoom = curRoom;
            bestX = curPos.x;
            turnsSinceProgress = 0;
            demo.plan = "";
          } else if (
            curPos.x > bestX + 24 ||
            choice.brokeBrick ||
            choice.hitQBlock ||
            choice.powerupGain
          ) {
            bestX = Math.max(bestX, curPos.x);
            turnsSinceProgress = 0;
          } else {
            turnsSinceProgress++;
          }
          Object.assign(h, {
            ...(passages ? { passageEvents } : {}),
            to: position(packet),
            frames: h.inputs.length,
            endHash: digest(packet),
            respawned,
            attempt: attempts,
            outcome:
              outcome ||
              (respawned
                ? "Mario died — respawning at World 2 Pyramid entrance (attempt " +
                  attempts +
                  ", seen memory kept)"
                : choice.text),
          });
          history.push(h);
          appendFileSync(filmPath, "," + images.join(","));
          appendFileSync(join(work, "turns.jsonl"), JSON.stringify(h) + "\n");
          console.log(
            `#${history.length} (att ${attempts}) f=${frame} (${h.to.x},${h.to.feet}) ${order} -> ${h.outcome.slice(0, 125)}`,
          );
          return h;
        },
        { aim: baseAim, maxTurns: maxTurns - history.length },
      );
    } catch (e) {
      if (
        !/Gary (response timed out|disconnected|SDK connection failed)/.test(
          e.message,
        ) ||
        ++infraRetries > 8
      )
        throw e;
      console.log("Recovering from Gary error:", e.message, "(retry " + infraRetries + "/8)");
      await garyTool("set_paused", { paused: false }).catch(() => {});
      await new Promise((r) => setTimeout(r, 2000));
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
    label: "World 2 Pyramid Test (Shells, Bricks, Slides)",
    course: "2-pyramid",
    video: "film.mp4",
    fps: 60,
    crop: [8, 8, 240, 224],
    rngSamples,
    seenOnly,
    explorer: Boolean(passages),
    routeSearch,
    aim: baseAim,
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
  probe?.close();
  host.close();
  rmSync(dir, { recursive: true, force: true });
}
