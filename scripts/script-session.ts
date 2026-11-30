import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import {
  appendFileSync,
  copyFileSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  writeFileSync,
} from "node:fs";
import { join, resolve } from "node:path";
import { compileScript } from "../service/button-script.ts";
import { scriptScene } from "../service/script-scene.ts";
import { observe } from "../service/smb3.ts";
import { openEncounterHost } from "./encounter-host.ts";
import { evidence } from "./fixtures.ts";
import { world1Courses, world1Result } from "./world1-courses.ts";
import {
  courseCleared,
  prepareScriptStart,
  scriptObjectives,
} from "./script-starts.ts";

const fingerprint = (p) =>
  createHash("sha256")
    .update(p.ram)
    .update(p.cart)
    .update(p.image)
    .digest("hex");

export async function openScriptSession({
  forgiving = false,
  encounter = "goomba",
  variant = "A",
  format = "map",
  cadence = "variable",
  deferReplay = false,
  sceneFeatures = [],
  studyStart = null,
  onFrame = null,
} = {}) {
  if (!["variable", "fixed60"].includes(cadence))
    throw Error("Choose cadence variable or fixed60.");
  if (
    !Object.hasOwn(scriptObjectives, encounter) ||
    !["A", "B"].includes(variant) ||
    !["numeric", "map"].includes(format)
  )
    throw Error(
      "Choose encounter course|course-1-2|goomba|pipe|gap, variant A|B and format numeric|map.",
    );
  mkdirSync("run", { recursive: true });
  const dir = mkdtempSync(resolve("run/script-play-"));
  if (studyStart) {
    if (encounter !== "course-1-4") throw Error("Moving-deck study starts require World 1-4.");
    const fixtureDir = join(dir, "entrance", "run");
    mkdirSync(fixtureDir, { recursive: true });
    copyFileSync(studyStart, join(fixtureDir, "practice.state"));
  }
  const second = encounter === "course-1-2";
  const extra = Object.hasOwn(world1Courses, encounter);
  const stage = encounter.startsWith("course-") ? encounter.slice(7) : "1-1";
  const course = encounter === "course" || second || extra;
  let recording = 0;
  const tracePath = () =>
    recording ? `session-${recording}.trace.jsonl` : "session.trace.jsonl";
  let host = await openEncounterHost(dir, course ? tracePath() : null);
  const nodes = [],
    receipts = new Map(),
    errorsByTurn = new Map();
  let packet,
    entrance,
    farX,
    floorY,
    current = 0,
    turn = 1,
    objective = scriptObjectives[encounter];
  const journal = (record) =>
    appendFileSync(join(dir, "turns.jsonl"), JSON.stringify(record) + "\n");
  const nativeSlot = join(dir, "run/practice.state");
  const checkpoint = (id) => join(dir, "turn-" + id + ".state");
  const view = () => ({
    turn,
    checkpoint: current,
    elapsed: nodes[current].elapsed,
    objective,
    terminal: nodes[current].terminal,
    won: !!nodes[current].won,
    ...(sceneFeatures.includes("footing") ? { pose: checkpointPose(packet) } : {}),
    scene: scriptScene(
      packet,
      nodes[current].mask,
      format,
      stage,
      sceneFeatures,
    ),
    previous: nodes[current].summary,
    rewind: nodes.map((n) => n.id),
  });
  function checkpointPose(packet) {
    const player = observe(packet);
    if (player.mode !== "level") return player.phase;
    const stance = player.wallClip ? "wall clip" : player.grounded ? "grounded"
      : player.vy < 0 ? "rising" : player.vy > 0 ? "falling" : "airborne";
    return `${stance}, feet (${player.x + 8},${player.y + 32})`;
  }
  async function save(id) {
    await host.next({ op: "save", slot: "practice" });
    copyFileSync(nativeSlot, checkpoint(id));
  }
  async function restore(id) {
    if (course) {
      // A native save/load discards input latch state and keeps session audio
      // settings. Reconstruct the exact machine timeline for the performance.
      recording++;
      const fresh = await openEncounterHost(dir, tracePath());
      try {
        let { packet: restored } = await prepareScriptStart(
          fresh,
          encounter,
          variant,
        );
        const branch = [];
        for (let n = nodes[id]; n.parent !== null; n = nodes[n.parent])
          branch.unshift(n);
        for (const n of branch) {
          for (let i = 0; i < n.masks.length; ) {
            const first = i++,
              mask = n.masks[first];
            while (i < n.masks.length && n.masks[i] === mask) i++;
            restored = await fresh.next({
              op: "step",
              mask,
              frames: i - first,
            });
          }
        }
        assert.equal(fingerprint(restored), nodes[id].hash);
        host.close();
        host = fresh;
        packet = restored;
      } catch (error) {
        fresh.close();
        recording--;
        throw error;
      }
    } else {
      copyFileSync(checkpoint(id), nativeSlot);
      packet = await host.next({ op: "load", slot: "practice" });
    }
    assert.equal(fingerprint(packet), nodes[id].hash);
  }
  let renderedNodes = 0;
  const writeViewer = () => {
    if (renderedNodes === nodes.length) return;
    const template = readFileSync(
      new URL("../web/script-replay.html", import.meta.url),
      "utf8",
    );
    const data = JSON.stringify(nodes).replaceAll("<", "\\u003c");
    writeFileSync(
      join(dir, "replay.html"),
      template.replace("/*SESSION*/", () => data),
    );
    renderedNodes = nodes.length;
  };
  try {
    ({ packet, farX, floorY } = await prepareScriptStart(
      host,
      encounter,
      variant,
    ));
    await save(0);
    entrance = evidence(packet);
    nodes.push({
      id: 0,
      parent: null,
      elapsed: 0,
      mask: packet.mask,
      hash: fingerprint(packet),
      summary: encounter + " start " + variant,
      stompX: null,
      lost: false,
      terminal: false,
      film: [{ t: 0, image: packet.image, mask: packet.mask, line: null }],
    });
    journal({
      event: "start",
      encounter,
      variant,
      format,
      cadence,
      forgiving,
      nativeFrame: packet.frame,
      ...(studyStart ? { movingDeckProbe: true } : {}),
      entrance,
      hash: nodes[0].hash,
      ...view(),
    });
  } catch (e) {
    host.close();
    throw e;
  }
  return {
    dir,
    view,
    film: (checkpoint) => nodes[checkpoint].film,
    writeViewer,
    image: () => packet.image,
    close: () => host.close(),
    goal(text) {
      if (!text.trim()) throw Error("Supply an objective.");
      objective = text.trim();
      turn++;
      journal({ event: "goal", ...view() });
      return view();
    },
    async rewind(id) {
      if (!Number.isInteger(id) || !nodes[id])
        throw Error("Unknown checkpoint.");
      await restore(id);
      current = id;
      turn++;
      journal({ event: "rewind", ...view() });
      return view();
    },
    async submit(id, source) {
      const key = JSON.stringify([id, source]);
      if (receipts.has(key)) return receipts.get(key);
      if (id !== turn)
        return {
          ok: false,
          code: "E_STALE",
          message: "Use the current paused turn.",
          executed: 0,
        };
      if (nodes[current].terminal)
        return {
          ok: false,
          code: "E_FINISHED",
          message: "Rewind to a playable checkpoint.",
          executed: 0,
        };
      let script = compileScript(source, forgiving);
      if (script.ok && cadence === "fixed60" && script.frames !== 60)
        script = {
          ok: false,
          code: "E_TURN_LENGTH",
          executed: 0,
          message: `This turn requests ${script.frames} frames. Use exactly 60.`,
        };
      if (!script.ok) {
        const error = { event: "error", turn, source, ...script };
        const errors = errorsByTurn.get(turn) ?? [];
        errors.push(error);
        errorsByTurn.set(turn, errors);
        journal(error);
        return script;
      }
      const parent = nodes[current],
        start = observe(packet),
        events = [],
        film = [],
        masks = [],
        trace = [];
      const nodeCount = nodes.length;
      let stompX = parent.stompX,
        lost = parent.lost,
        terminal = false,
        outcome = "",
        t = 0,
        previous = start;
      const beforeFrame = packet.frame;
      const timeline = packet.timeline;
      const steps = [...script.steps];
      let playerFrames = null;
      let awarded = null;
      let won = false;
      let framesHoldingRightAtLimit = 0;
      const reportFooting = sceneFeatures.includes("footing");
      let lastFooting = start.mode === "level" && start.grounded && !start.wallClip
        ? { frame: 0, x: start.x + 8, y: start.y + 32 }
        : null;
      try {
        execute: for (const [index, step] of steps.entries())
          for (let i = 0; i < step.frames; i++) {
            const capture =
              i === 0 || (t + 1) % 3 === 0 || t + 1 === script.frames;
            packet = await host.next({
              op: "step",
              mask: step.mask,
              frames: 1,
              preview: capture || !!onFrame,
            });
            t++;
            assert.equal(packet.frame, beforeFrame + t);
            assert.equal(packet.mask, step.mask);
            masks.push(packet.mask);
            if (onFrame)
              await onFrame({
                image: packet.image,
                frame: parent.elapsed + t,
                mask: step.mask,
                line: step.line,
              });
            const state = observe(packet),
              raw = evidence(packet),
              r = Buffer.from(packet.ram, "base64");
            // The fixture independently binds slot 4 to the entrance Goomba at reset.
            const actorX = r[0x95] + 256 * r[0x7a];
            if (
              encounter === "goomba" &&
              !lost &&
              raw.actorId === 114 &&
              raw.actorState === 7 &&
              stompX === null
            ) {
              stompX = actorX;
              events.push("+" + t + "f Goomba flattened");
            }
            if (
              encounter === "goomba" &&
              (raw.actorId !== 114 || raw.actorState === 0)
            )
              lost = true;
            trace.push({
              x: raw.x,
              y: raw.y,
              air: raw.air,
              dying: raw.dying,
              ...(extra
                ? {
                    mode: state.mode,
                    tileset: raw.tileset,
                    visibleBoss: state.nearby?.find(
                      (a) =>
                        [0x4b, 0x4c, 0x0e, 0x81].includes(a.id) &&
                        Math.abs(a.dx) < 160 &&
                        Math.abs(a.dy) < 128,
                    )?.name,
                    wandState:
                      encounter === "course-1-airship"
                        ? raw.wandState
                        : undefined,
                  }
                : {}),
              lives: raw.lives,
              ...(course
                ? {
                    card: raw.firstCard,
                    clearFlag: raw.endCardFlag,
                    panel: raw.panelColumn,
                  }
                : {}),
              ...(encounter === "goomba"
                ? { actorX, actorId: raw.actorId, actorState: raw.actorState }
                : {}),
            });
            const supported = state.grounded && !state.wallClip;
            if (reportFooting && state.mode === "level" && supported && !raw.dying)
              lastFooting = { frame: t, x: raw.x + 8, y: raw.y + 32 };
            if (state.rightScrollRoom === 0) {
              if (previous.rightScrollRoom !== 0)
                events.push(`+${t}f Mario reached the right screen limit`);
              if (step.mask & 128) framesHoldingRightAtLimit++;
            }
            if (previous.mode === "level" && state.mode === "level") {
              const wasSupported = previous.grounded && !previous.wallClip;
              const feet = `feet at (${raw.x + 8},${raw.y + 32})`;
              if (state.wallClip && !previous.wallClip)
                events.push(`+${t}f wall clip, no footing, ${feet}`);
              else if (supported && !wasSupported)
                events.push(`+${t}f landed, ${feet}`);
              else if (!supported && wasSupported) {
                let motion = "Mario became airborne with zero vertical speed";
                if (state.vy > 0)
                  motion = "Mario became airborne and is falling";
                if (state.vy < 0) motion = "took off";
                events.push(`+${t}f ${motion}`);
              }
            }
            if (extra) {
              outcome = world1Result(encounter, raw, entrance);
              won = !!outcome;
              if (won) awarded = raw;
              else if (
                (state.mode === "level" && raw.dying) ||
                raw.lives < entrance.lives
              )
                outcome = "Mario died";
              else if (
                state.mode === "map" &&
                raw.mapOperation === 13 &&
                raw.mapTravel === 0
              )
                outcome =
                  "Returned to the map without completing the objective";
            } else if (course && playerFrames !== null) {
              if (
                !(second ? awarded?.secondCard : awarded?.firstCard) &&
                raw.tileset === (second ? 3 : 1) &&
                raw.endCardFlag & 128 &&
                (second ? raw.secondCard : raw.firstCard)
              )
                awarded = raw;
              if (awarded && courseCleared(encounter, raw, entrance, awarded))
                outcome =
                  "Goal card retained on cleared " + stage + " map panel";
              else if (i === step.frames - 1)
                throw Error("Timed out waiting for the cleared map panel");
            } else if (raw.dying || raw.lives < entrance.lives)
              outcome = "Mario died";
            else if (course && raw.endCardFlag & 128) {
              playerFrames = t;
              awarded = raw;
              events.push("+" + t + "f goal card touched");
              steps.splice(index + 1, steps.length, {
                mask: 0,
                frames: 900,
                line: null,
              });
            } else if (raw.endCardFlag & 128) outcome = "Course clear";
            else if (
              encounter === "goomba" &&
              supported &&
              raw.x >= (stompX ?? actorX) + 24 &&
              (stompX !== null || (!lost && raw.actorState === 2))
            )
              outcome =
                stompX !== null
                  ? "Stomped and landed past the Goomba"
                  : "Passed the live Goomba and landed";
            else if (
              farX !== null &&
              raw.x >= farX &&
              supported &&
              raw.y + 32 === floorY
            )
              outcome =
                encounter === "gap"
                  ? "Landed beyond the gap"
                  : "Landed beyond the pipe";
            terminal = !!outcome;
            if (capture || terminal) {
              if (!packet.image)
                packet = await host.next({ op: "step", frames: 0 });
              film.push({
                t: parent.elapsed + t,
                image: packet.image,
                mask: packet.mask,
                line: step.line,
              });
            }
            previous = state;
            if (terminal) break execute;
            if (t === playerFrames) break;
          }
        if (framesHoldingRightAtLimit)
          events.push(
            `RIGHT held at the right screen limit for ${framesHoldingRightAtLimit} of ${t} frames`,
          );
        const next = nodes.length,
          summary =
            (playerFrames ?? t) +
            "/" +
            script.frames +
            (playerFrames !== null
              ? " scripted frames + " + (t - playerFrames) + " neutral frames"
              : " frames, dx=" +
                (previous.x - start.x) +
                " dy=" +
                (previous.y - start.y)) +
            (events.length ? " | " + events.join(", ") : "") +
            (outcome ? " | " + outcome : "");
        await save(next);
        const node = {
          id: next,
          parent: current,
          objective,
          elapsed: parent.elapsed + t,
          hash: fingerprint(packet),
          source,
          canonical: script.canonical,
          repairs: script.repairs,
          errors: errorsByTurn.get(id) ?? [],
          mask: packet.mask,
          masks,
          film,
          summary,
          stompX,
          lost,
          terminal,
          won,
          outcome,
        };
        nodes.push(node);
        current = next;
        turn++;
        if (!deferReplay) writeViewer();
        const result = {
          ok: true,
          executed: playerFrames ?? t,
          ...(reportFooting ? { lastFooting } : {}),
          ...(sceneFeatures.includes("trajectory")
            ? {
                trail: trace
                  .flatMap((f, i) =>
                    (i + 1) % 15 === 0 || i === trace.length - 1
                      ? [`+${i + 1}:${f.x},${f.y}`]
                      : [],
                  )
                  .join(" "),
              }
            : {}),
          ...(playerFrames !== null ? { neutralFrames: t - playerFrames } : {}),
          canonical: script.canonical,
          repairs: script.repairs,
          ...view(),
        };
        journal({
          event: "script",
          beforeFrame,
          timeline,
          playerFrames: playerFrames ?? t,
          ...(course ? { recording } : {}),
          ...(awarded ? { awarded, finalEvidence: evidence(packet) } : {}),
          id,
          parent: node.parent,
          source,
          hash: node.hash,
          masks,
          ...result,
          outcome,
          trace,
        });
        receipts.set(key, result);
        return result;
      } catch (error) {
        // Roll the emulated state back before accepting another submission.
        nodes.length = nodeCount;
        current = parent.id;
        turn = id;
        await restore(current);
        throw error;
      }
    },
  };
}
