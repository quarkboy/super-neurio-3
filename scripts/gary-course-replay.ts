import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import {
  appendFileSync,
  copyFileSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  renameSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { position, roomKey } from "../service/course-motor.ts";
import { goalFrame } from "./course-goal-frame.ts";
import { movingCeiling } from "../service/smb3.ts";
import { buttonNames } from "../service/button-script.ts";
import { decisionTimings } from "../service/decision-timing.ts";
import { openVideoRecorder } from "../service/video-recorder.ts";
import { openEncounterHost } from "./encounter-host.ts";
import { prepareEntrances } from "./campaign-entrances.ts";
import { CampaignWitness } from "./campaign-trial.ts";
import { stages } from "./campaign-stages.ts";
import { summarizeEmulatorProfile } from "./summarize-emulator-profile.ts";

const digest = (p) =>
  createHash("sha256").update(p.ram).update(p.cart).digest("hex");
const fps = 60.0988;

export async function renderGaryCourse(out: string, entrance?: string) {
  const final = existsSync(join(out, "result.json"));
  const record = JSON.parse(
    readFileSync(join(out, final ? "result.json" : "session.json"), "utf8"),
  );
  const definition = stages.find((s) => s.id === record.stage);
  assert.ok(definition, "Unrecognized stage in the replay archive");
  const stage = {...definition, ...record.mapPanel};
  const log = join(out, "turns.jsonl");
  const lines = existsSync(log) ? readFileSync(log, "utf8").split("\n") : [];
  if (!final) lines.pop(); // A running writer may be partway through its final line.
  const history = lines.filter(Boolean).map((s) => JSON.parse(s));
  assert.ok(history.length, "The run has no completed decisions to watch yet");
  if (existsSync(join(out, "emulator-trace.jsonl"))) {
    const profile = await summarizeEmulatorProfile(out, history.length);
    for (const [i, h] of history.entries()) h.emulation = profile.decisions[i];
    if (final) writeFileSync(join(out, "emulator-summary.json"), JSON.stringify(profile, null, 2));
  }
  const name = final ? "replay.html" : "preview.html";
  const dir = mkdtempSync(join(tmpdir(), "gary-replay-"));
  const build = mkdtempSync(join(out, "render-"));
  let host, video;
  try {
    if (!entrance && existsSync(join(out, "entrance.state")))
      entrance = join(out, "entrance.state");
    if (!entrance) {
      const failures = await prepareEntrances(dir, [stage]);
      if (failures.size) throw Error(failures.get(stage.id));
      entrance = join(dir, "entrances", stage.id + ".state");
    }
    mkdirSync(join(dir, "run"), { recursive: true });
    copyFileSync(entrance, join(dir, "run/world1.state"));
    host = await openEncounterHost(dir);
    let p = await host.next({ op: "load", slot: "world1" });
    let witness = new CampaignWitness(stage, p);
    const film = [],
      pcm = join(build, "game.f32le"),
      silent = join(build, "picture.mp4");
    video = openVideoRecorder(silent, { fps, crop: null });
    let active, lastSighting;
    function shellMarker() {
      if (!active?.shortGoal?.target?.actor) return {};
      lastSighting = goalFrame(p,active.room,active.shortGoal.target,lastSighting).marker;
      return {shellMarker:lastSighting};
    }
    async function picture(mask: number, audio: boolean) {
      const pos = position(p),
        r = Buffer.from(p.ram, "base64");
      const spike = movingCeiling(r, Buffer.from(p.cart, "base64"));
      film.push({
        buttons: buttonNames(mask),
        room: roomKey(p),
        x: pos.x,
        feet: pos.feet + (spike ? 239 - r[0xfc] : 0),
        camX: pos.camera,
        camY: pos.cameraY,
        ...shellMarker(),
      });
      await video.writeBase64(p.image);
      if (audio)
        assert.ok(
          p.pcm?.length,
          "Rebuild the native host to capture game audio",
        );
      appendFileSync(
        pcm,
        audio
          ? Buffer.from(p.pcm, "base64")
          : Buffer.alloc(Math.round(44100 / fps) * 4),
      );
    }
    await picture(0, false);
    let award = "",
      gameFrame = 0;
    for (const h of history) {
      active = h;
      lastSighting = undefined;
      delete film.at(-1).shellMarker;
      Object.assign(film.at(-1),shellMarker());
      assert.deepEqual(
        Object.keys(h.considered).sort(),
        Object.keys(h.orders).sort(),
        "Missing candidate path",
      );
      assert.equal(h.start, gameFrame);
      assert.equal(h.startHash, digest(p));
      h.start = film.length - 1;
      assert.equal(h.inputs.length, h.frames);
      for (const mask of h.inputs) {
        p = await host.next({
          op: "step",
          mask,
          frames: 1,
          preview: true,
          audio: true,
        });
        award = witness.observe(p);
        await picture(mask, true);
      }
      gameFrame += h.inputs.length;
      assert.equal(h.endHash, digest(p));
      if (h.respawned) {
        active = null;
        assert.ok(witness.dead, "Unwitnessed life loss");
        p = await host.next({ op: "load", slot: "world1" });
        witness = new CampaignWitness(stage, p);
        await picture(0, false);
        h.frames++;
      }
      assert.equal(h.nextHash, digest(p));
    }
    if (final)
      assert.equal(
        Boolean(award),
        record.won,
        "Clear evidence diverged during replay",
      );
    assert.equal(await video.close(), film.length);
    video = null;
    const mp4 = join(build, "game.mp4");
    execFileSync("ffmpeg", [
      "-nostdin",
      "-loglevel",
      "error",
      "-i",
      silent,
      "-f",
      "f32le",
      "-ar",
      "44100",
      "-ac",
      "1",
      "-i",
      pcm,
      "-map",
      "0:v",
      "-map",
      "1:a",
      "-c:v",
      "copy",
      "-c:a",
      "aac",
      "-b:a",
      "128k",
      "-movflags",
      "+faststart",
      mp4,
    ]);
    const { streams } = JSON.parse(
      execFileSync(
        "ffprobe",
        ["-v", "error", "-show_streams", "-of", "json", mp4],
        { encoding: "utf8" },
      ),
    );
    const pictureStream = streams.find((s) => s.codec_type === "video"),
      soundStream = streams.find((s) => s.codec_type === "audio");
    assert.equal(
      Number(pictureStream?.nb_frames),
      film.length,
      "Incomplete video",
    );
    assert.ok(
      Math.abs(Number(soundStream?.duration) - Number(pictureStream.duration)) <
        0.15,
      "Game audio drifted from the picture",
    );
    const outcome = final
      ? record.outcome
      : "Through decision " + history.length + ". " + history.at(-1).outcome;
    const data = {
      directedCourse: true,
      label: "Gary · " + stage.id + (record.deferredPpu ? " · deferred PPU predictions" : record.eventPpu ? " · VBlank + fast PPU predictions" :
        record.skipVblankWait ? " · VBlank predictions" : ""),
      aim: "Clear " + stage.id,
      outcome,
      timings: decisionTimings(history),
      history: history.map(h => h.numberedOrders ? {
        ...h, order: String(h.selectedNumber), orders: h.numberedOrders,
        considered: Object.fromEntries(h.menuIds.map((id, i) => [i + 1, h.considered[id]])),
        risks: Object.fromEntries(h.menuIds.map((id, i) => [i + 1, h.risks?.[id]])),
        courseContext: [h.roomGoal && "Room goal: " + h.roomGoal,
          h.shortGoal ? "Short-term goal: " + h.shortGoal.text : h.goalContext,
          !h.loopGuidance && h.numberedHint,
          h.suggestedNumber && "Explorer suggests " + h.suggestedNumber].filter(Boolean).join("\n"),
        loopGuidance: h.loopGuidance && {...h.loopGuidance, hint: h.numberedHint},
      } : h),
      film,
      fps,
      audio: true,
      video: "data:video/mp4;base64," + readFileSync(mp4).toString("base64"),
    };
    const template = readFileSync(
      new URL("../web/directed-landings.html", import.meta.url),
      "utf8",
    );
    const html = template
      .replace("/*GOAL_ARROW*/", () => readFileSync(new URL("../web/course-goal-arrow.js", import.meta.url),"utf8"))
      .replace("Mario chooses a landing", "Gary plays " + stage.id)
      .replace("/*RUNS*/", () =>
        JSON.stringify([data]).replaceAll("<", "\\u003c"),
      );
    writeFileSync(join(build, "replay.html"), html);
    renameSync(join(build, "replay.html"), join(out, name));
    console.log(
      "Verified " + gameFrame + " game frames. Watch " + join(out, name),
    );
  } finally {
    host?.close();
    if (video) await video.close().catch(() => {});
    rmSync(build, { recursive: true, force: true });
    rmSync(dir, { recursive: true, force: true });
  }
}

if (
  process.argv[1] &&
  pathToFileURL(resolve(process.argv[1])).href === import.meta.url
)
  await renderGaryCourse(resolve(process.argv[2]));
