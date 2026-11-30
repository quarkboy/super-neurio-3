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
import { describeMapNode, mapMenu, mapState } from "../service/map-motor.ts";
import { observe } from "../service/smb3.ts";
import { buttonNames } from "../service/button-script.ts";
import { directWithGary } from "./directed-pipe-gary.ts";
import { garyTool } from "./gary-mcp.ts";
import { openVideoRecorder } from "../service/video-recorder.ts";

const root = "run/watch-1-1/world1-campaign";
mkdirSync(root, { recursive: true });
const outDir = process.argv[2] ?? mkdtempSync(join(root, "run-"));
const allEncounters = !process.argv.includes("--any-route");
const maxTurns = Number(
  process.argv.find((a) => a.startsWith("--max-turns="))?.split("=")[1] ?? 700,
);
const maxContinues = Number(
  process.argv.find((a) => a.startsWith("--max-continues="))?.split("=")[1] ?? 3,
);
const seenOnly = process.argv.includes("--seen-only");
const rngSamples = Number(
  process.argv.find((a) => a.startsWith("--rng-samples="))?.split("=")[1] ?? 0,
);
const noLookahead = process.argv.includes("--no-lookahead");
const seen = seenOnly ? new SeenMemory() : null;
const digest = (p) =>
  createHash("sha256").update(p.ram).update(p.cart).digest("hex");

function inPlayableWorld2(raw) {
  return (
    raw.world === 2 &&
    raw.tileset === 0 &&
    raw.renderer === 0xc0 &&
    raw.mapOperation === 13 &&
    raw.mapTravel === 0
  );
}

function inPlayableCourse(p, raw) {
  if (!raw.tileset || raw.dying || raw.halt || inCourseAnimation(p)) return false;
  return (
    raw.renderer === 0xc0 || (raw.renderer === 0xa0 && raw.tileset === 2)
  );
}

const work = mkdtempSync(join(root, "recording-"));
const dir = mkdtempSync(join(tmpdir(), "mario-campaign-"));
const host = await openEncounterHost(dir);
const filmPath = join(work, "film.json");
const videoPath = join(work, "film.mp4");
const video = openVideoRecorder(videoPath, {
  fps: 60,
  crop: [8, 8, 240, 224],
});
const html = readFileSync(
  new URL("../web/directed-landings.html", import.meta.url),
  "utf8",
);

try {
  let packet = await host.next({ op: "step", mask: 0, frames: 0, preview: true });
  const powerOnHash = digest(packet);
  let frame = 0;
  const metaFrame = (p, mask) => {
    const pos = position(p);
    return JSON.stringify({
      buttons: buttonNames(mask),
      camX: evidence(p).tileset ? pos.camera : 0,
      camY: evidence(p).tileset ? pos.cameraY : 0,
    });
  };
  await video.writeBase64(packet.image);
  writeFileSync(filmPath, "[" + metaFrame(packet, 0));

  const bootInputs = [];
  const stepOne = async (mask, bucket) => {
    packet = await host.next({
      op: "step",
      mask,
      frames: 1,
      preview: true,
    });
    frame++;
    bucket.push(mask);
    await video.writeBase64(packet.image);
    appendFileSync(filmPath, "," + metaFrame(packet, mask));
    return packet;
  };

  // Boot from power-on through the title screen to playable World 1 map.
  for (const [mask, count] of [
    [0, 120],
    [8, 2],
    [0, 35],
    [8, 2],
  ]) {
    for (let i = 0; i < count; i++) await stepOne(mask, bootInputs);
  }
  for (let i = 0; i < 600 && !mapState(packet).ready; i++) {
    await stepOne(0, bootInputs);
  }
  assert.ok(mapState(packet).ready, "Failed to reach playable World 1 map from power-on");
  // Capture an exact image at the first playable map frame
  packet = await host.next({ op: "step", mask: 0, frames: 0, preview: true });
  const mapStartHash = digest(packet);
  console.log("Booted to World 1 map at frame", frame, "pos:", mapState(packet).x, mapState(packet).y);

  const history = [];
  const encountered = new Set();
  let atlas = null;
  let witness = null;
  let deaths = 0;
  let continues = 0;
  let prevLives = evidence(packet).lives;
  let outcome = "";
  let won = false;
  let airshipEnding = false;
  let toadHouseClaimed = false;
  let stallRoom = "";
  let stallBestX = 0;
  let turnsSinceProgress = 0;

  async function advanceUntilControl(bucket) {
    let waitTicks = 0;
    let gameOverTicks = 0;
    for (let n = 0; n < 2400; n++) {
      const raw = evidence(packet);
      if (inPlayableWorld2(raw)) {
        won = true;
        outcome = "Cleared World 1 and reached playable World 2";
        return;
      }
      if (raw.lives < prevLives) {
        deaths += prevLives - raw.lives;
        prevLives = raw.lives;
        atlas = null;
        witness = null;
      } else if (raw.lives > prevLives) {
        prevLives = raw.lives;
      }
      if (raw.tileset === 10 && raw.wandState >= 3 && raw.koopalingActive) {
        airshipEnding = true;
      }
      if (mapState(packet).ready && !airshipEnding) {
        atlas = null;
        witness = null;
        toadHouseClaimed = false;
        return;
      }
      if (inPlayableCourse(packet, raw) && !airshipEnding && !toadHouseClaimed) {
        return;
      }
      // Advance game-controlled transitions, cutscenes, dialogues, and continues.
      let mask = 0;
      if (airshipEnding) {
        // Dismiss King restoration & Princess letter after airship wand pickup
        if (raw.tileset !== 10 && n % 36 === 0) mask = 1;
      } else if (raw.tileset === 0 && (raw.lives === 0 || raw.lives === 255)) {
        // Game Over -> press Start (and A) on CONTINUE
        gameOverTicks++;
        if (gameOverTicks > 60 && gameOverTicks % 40 === 0) {
          mask = gameOverTicks % 80 === 0 ? 8 : 1;
          if (gameOverTicks === 100) {
            continues++;
            console.log("Game Over — pressing Continue (" + continues + "/" + maxContinues + ")");
            if (continues > maxContinues) {
              outcome = "Continue budget exhausted (" + continues + ")";
              return;
            }
          }
        }
      } else if (raw.tileset === 0 && raw.mapOperation !== 13) {
        // King's dialogue before Airship, Spade Panel minigame, or map cutscene
        waitTicks++;
        if (waitTicks > 120 && waitTicks % 45 === 0) mask = 1;
      } else if (raw.tileset === 10 && raw.renderer === 0xa0) {
        // Airship boarding cutscene
        mask = 0;
      } else if (raw.tileset !== 0 && raw.renderer !== 0xc0 && !(raw.renderer === 0xa0 && raw.tileset === 2)) {
        waitTicks++;
        if (waitTicks > 180 && waitTicks % 45 === 0) mask = 1;
      }
      await stepOne(mask, bucket);
    }
    outcome = "Timed out waiting for playable control after transition";
  }

  const cursor = (await garyTool("list_engines")).cursor;
  const demo = {
    history,
    get finished() {
      return !!outcome;
    },
    async view() {
      const raw = evidence(packet);
      if (mapState(packet).ready) {
        const ms = mapState(packet);
        const v = await mapMenu(host, packet, { allEncounters });
        const aim =
          allEncounters && ms.remaining.length > 1
            ? "Choose which reachable World 1 destination to travel to and enter (the map motor walks Mario there automatically). Clear all remaining World 1 encounters (" +
              ms.remaining.map((e) => e.id).join(", ") +
              "), then enter the Castle to defeat Larry and reach World 2."
            : "Choose the Castle / Airship destination to travel to and enter automatically, defeat Larry and reach World 2.";
        return {
          ...v,
          mode: "map",
          aim,
          turn: history.length,
          hash: digest(packet),
          alert: null,
        };
      }
      if (!atlas) {
        atlas = new CourseAtlas([
          packet,
          ...(await host.next({ op: "course_atlas" })).rooms,
        ]);
      }
      const room = atlas.room(packet);
      const v = await menu(
        host,
        packet,
        room,
        witness,
        true,
        seen,
        rngSamples,
        noLookahead,
      );
      const deckAlert = [...v.byId.values()].some(
        (o) => o.p.deck && o.p.onward == null,
      )
        ? "Some moving-platform landings have no verified next jump to stationary ground."
        : null;
      const stallAlert =
        turnsSinceProgress >= 12
          ? "STUCK (" +
            turnsSinceProgress +
            " turns without forward progress): stop repeating waits or small jumps here! Backtrack left to an earlier ledge or upper route, look for a door/pipe, or grab a shell to break blocking bricks."
          : turnsSinceProgress >= 6
            ? "No forward progress for " +
              turnsSinceProgress +
              " turns. If blocked to the right, try backtracking left, climbing higher, taking a pipe/door, or using a shell to break blocking bricks."
            : null;
      const alert = [stallAlert, deckAlert].filter(Boolean).join(" ") || null;
      const bonusType = Buffer.from(packet.ram, "base64")[0x442];
      const baseAim =
        raw.tileset === 16
          ? bonusType === 2
            ? "Play the N-Spade memory card-matching game: move the cursor with left/right/up/down and press flip (A) to turn over two cards at a time and match pairs. Don't just wait — actively flip cards!"
            : "Play the Spade picture-matching bonus game: press A (press_a_now / press_a_10 / press_a_20 / press_a_30) to stop each of the three sliding rows and try to line up a Mushroom, Flower, or Star. Don't just wait — press A to stop the rows!"
          : (raw.tileset === 15
              ? "Walk right to enter the bonus matching game."
              : raw.tileset === 10
                ? "Cross the airship, stomp Larry 3 times, and collect the royal wand."
                : raw.tileset === 2
                  ? "Navigate the fortress, defeat Boom Boom, and collect the fortress orb."
                  : raw.tileset === 7
                    ? "Walk right and open a treasure chest in the Toad House."
                    : "Clear this World 1 encounter (collect the goal card or defeat the Hammer Bro and open the chest).") +
            " If you reach the rightmost edge of a room without seeing an exit or goal card, take a pipe or door that leads to another screen.";
      const aim = v.autoscroll
        ? baseAim +
          " This section is autoscrolling right: keep Mario toward the left or middle of the screen and wait for the level to scroll right instead of jumping blindly into unseen territory."
        : raw.tileset === 16 || raw.tileset === 15
          ? baseAim
          : baseAim +
            " When there is no clear safe landing to the right yet — especially near gaps or on moving platforms — wait for a moving platform to carry you or approach instead of jumping blindly into unknown off-screen space.";
      return {
        ...v,
        mode: "course",
        aim,
        from: position(packet),
        turn: history.length,
        hash: digest(packet),
        alert,
      };
    },
  };

  let infraRetries = 0;
  while (!outcome) {
    try {
      await directWithGary(
        demo,
        async (order, v, meta) => {
          const choice = v.byId.get(order);
          assert.equal(v.hash, digest(packet));
          const startFrame = frame;
          const h = {
            start: startFrame,
            mode: v.mode,
            from: v.from ?? position(packet),
            room: v.mode === "map" ? "world1-map" : roomKey(packet),
            order,
            orders: v.orders,
            considered: v.considered,
            aim: v.aim,
            scene: v.scene,
            alert: v.alert,
            planMs: v.planMs,
            probes: v.probes,
            ...meta,
            inputs: [],
            hash: v.hash,
          };
          const beforeInv = evidence(packet).inventoryCount;
          for (let i = 0; i < choice.masks.length; i++) {
            await stepOne(choice.masks[i], h.inputs);
            if (seen && evidence(packet).tileset) seen.observe(packet);
          }
          if (evidence(packet).tileset === 7 && evidence(packet).inventoryCount > beforeInv) {
            toadHouseClaimed = true;
          }
          if (!rngSamples) {
            assert.equal(
              digest(packet),
              digest(choice.p),
              "Live NES diverged from forecast at turn " + (history.length + 1),
            );
          }
          witness = choice.follow?.masks ?? null;
          if (v.mode === "map" && evidence(packet).tileset) {
            const ms = mapState(packet);
            encountered.add(describeMapNode(ms.x, ms.y, ms.cell, ms.hammerBro));
          }
          const beforeTransition = h.inputs.length;
          await advanceUntilControl(h.inputs);
          if (h.inputs.length !== beforeTransition) {
            witness = null;
            // Ensure decision boundary has a fresh preview frame
            packet = await host.next({ op: "step", mask: 0, frames: 0, preview: true });
          }
          if (!outcome && history.length + 1 >= maxTurns) {
            outcome = maxTurns + "-decision budget exhausted";
          }
          const raw = evidence(packet);
          if (raw.tileset) {
            const rk = roomKey(packet);
            const px = position(packet).x;
            if (rk !== stallRoom) {
              stallRoom = rk;
              stallBestX = px;
              turnsSinceProgress = 0;
            } else if (px > stallBestX + 24 || choice.brokeBrick || choice.pickedUpShell) {
              stallBestX = Math.max(stallBestX, px);
              turnsSinceProgress = 0;
            } else {
              turnsSinceProgress++;
            }
          } else {
            stallRoom = "";
            turnsSinceProgress = 0;
          }
          Object.assign(h, {
            to: raw.tileset ? position(packet) : mapState(packet),
            frames: h.inputs.length,
            endHash: digest(packet),
            lives: raw.lives,
            outcome: outcome || choice.text,
          });
          history.push(h);
          appendFileSync(join(work, "turns.jsonl"), JSON.stringify(h) + "\n");
          const tag = v.mode === "map" ? "MAP" : "T" + raw.tileset;
          console.log(
            `#${history.length} [${tag}] f=${frame} lives=${raw.lives} ${order} -> ${h.outcome.slice(0, 120)}`,
          );
          return h;
        },
        {
          aim: "Play through all of World 1 from the map to World 2.",
          maxTurns: maxTurns - history.length,
        },
      );
    } catch (e) {
      if (
        !/Gary (response timed out|disconnected|SDK connection failed)/.test(
          e.message,
        ) ||
        ++infraRetries > 5
      )
        throw e;
      console.log("Campaign reconnecting:", e.message);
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
  const finalMap = mapState(packet);
  const record = {
    label: "World 1 Campaign (Power-on to World 2)",
    course: "world1-campaign",
    video: "film.mp4",
    fps: 60,
    crop: [8, 8, 240, 224],
    aim: "Clear World 1 from power-on and reach playable World 2.",
    seenOnly,
    rngSamples,
    noLookahead,
    allEncounters,
    bootInputs,
    powerOnHash,
    mapStartHash,
    endHash: digest(packet),
    history,
    outcome,
    won,
    deaths,
    continues,
    cleared: [...finalMap.cleared],
    remaining: finalMap.remaining.map((e) => e.id),
    encountered: [...encountered],
    final: evidence(packet),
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
    won,
    outcome,
    turns: history.length,
    frames: frame,
    deaths,
    continues,
    cleared: [...finalMap.cleared],
    remaining: finalMap.remaining.map((e) => e.id),
    world: evidence(packet).world,
    model,
  };
  writeFileSync(join(work, "result.json"), JSON.stringify(result, null, 2));
  rmSync(outDir, { recursive: true, force: true });
  renameSync(work, outDir);
  console.log("Campaign finished:", JSON.stringify(result, null, 2));
  console.log("Archive:", outDir);
} finally {
  host.close();
  rmSync(dir, { recursive: true, force: true });
}
