import {
  appendFileSync,
  copyFileSync,
  mkdirSync,
  mkdtempSync,
  renameSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { prepareEntrances } from "./campaign-entrances.ts";
import { stages } from "./campaign-stages.ts";
import { openDirectedCourse } from "./directed-course.ts";
import { openVerifiedCourse } from "./verified-course.ts";
import { directWithGary } from "./directed-pipe-gary.ts";
import { renderGaryCourse } from "./gary-course-replay.ts";
import { decisionTimings } from "../service/decision-timing.ts";
import { liveMotionPolicy } from "../service/motion-prediction.ts";
import { prepareSectors } from "./course-sectors.ts";
import { openEncounterHost } from "./encounter-host.ts";
import { courseEmulatorProfile } from "./course-emulator-profile.ts";
import { openCourseWatch, showCourseDecisions } from "./course-watch.ts";
import { fallbackBudgetMs, openDeadlineCourse } from "./deadline-course.ts";
import { courseMenuRevision } from "./course-decision-menu.ts";
import { readGaryEvents, matchGaryEvents } from "./gary-receipts.ts";
import { describeStream, openStreamWatch } from "./stream-watch.ts";

const args = process.argv.slice(2);
for (const arg of args) {
  if (
    ![
      "--profile-emulator",
      "--ground-speed-pauses",
      "--skip-vblank-wait",
      "--event-ppu",
      "--deferred-ppu",
      "--watch",
      "--wait-for-viewer",
      "--stream",
      "--legacy-menu",
      "--verified-menu",
      "--full-context",
    ].includes(arg) &&
    !/^--(stage|entrance|attempts|max-turns|samples|budget|search-ms|watch-port|stream|stream-hold-ms|stream-max|stream-low|stream-floor|stream-resume|stream-slew)=.+$/.test(
      arg,
    )
  )
    throw Error("Unknown course option " + arg);
}
const option = (name) =>
  args.find((a) => a.startsWith("--" + name + "="))?.split("=")[1];
const number = (name, fallback, min = 1, max = Number.MAX_SAFE_INTEGER) => {
  const value = Number(option(name) ?? fallback);
  if (!Number.isSafeInteger(value) || value < min || value > max)
    throw Error("Invalid --" + name);
  return value;
};
const id = option("stage") ?? "1-1",
  stage = stages.find((s) => s.id === id);
if (!stage) throw Error("Unknown play course " + id);
const attempts = option("attempts") === "unlimited" ? Infinity : number("attempts", 4),
  maxTurns = number("max-turns", 400);
const samples = number("samples", 8, 2, 16),
  budget = number("budget", 24),
  searchMs = number("search-ms", 1000);
mkdirSync("run", { recursive: true });
const out = mkdtempSync("run/gary-course-" + id + "-"),
  work = mkdtempSync(join(tmpdir(), "gary-course-"));
const expectedEngine = process.env.COURSE_GARY_ENGINE || "openRouter";
const verified = args.includes("--verified-menu");
if (verified && args.includes("--legacy-menu")) throw Error("Choose one menu preparation mode");
const bounded = !verified && !args.includes("--legacy-menu");
// --stream (or --stream=0.5) plays the game back from a buffer at that speed
// while the game itself runs ahead; --watch shows the game as it is played.
const streamSpeed = args.includes("--stream") ? 0.5 : option("stream") ? Number(option("stream")) : null;
if (streamSpeed !== null && !(streamSpeed >= 0.05 && streamSpeed <= 4)) throw Error("Invalid --stream");
const amount = (name, fallback) => {
  const value = Number(option(name) ?? fallback);
  if (!Number.isFinite(value) || value < 0) throw Error("Invalid --" + name);
  return value;
};
const stream = streamSpeed !== null
  ? await openStreamWatch({ speed: streamSpeed, port: number("watch-port", 4183, 1, 65535),
      holdMs: amount("stream-hold-ms", 2500), maxS: amount("stream-max", 20), lowS: amount("stream-low", 4),
      floor: amount("stream-floor", 0.5), resumeS: amount("stream-resume", 2), slewPerS: amount("stream-slew", 0.15), log: join(out, "stream.jsonl") })
  : null;
const watch = stream ?? (args.includes("--watch") || args.includes("--wait-for-viewer")
  ? await openCourseWatch(number("watch-port", 4183, 1, 65535))
  : null);
watch?.update({
  stage: id,
  phase: "Preparing entrance",
  choice: null,
  orders: {},
});
const profiler = args.includes("--profile-emulator")
  ? courseEmulatorProfile(out)
  : null;
const settings = {
  routeCacheVersion: 1,
  handoffRevision: 4,
  fallbackBudgetMs,
  stage: id,
  samples,
  budget,
  searchMs,
  attemptLimit: Number.isFinite(attempts) ? attempts : "unlimited",
  decisionLimit: maxTurns,
  engine: expectedEngine,
  predictMotion: true,
  motionPolicy: liveMotionPolicy,
  verifiedFollowups: verified,
  groundSpeedPauses: args.includes("--ground-speed-pauses"),
  skipVblankWait:
    bounded || verified ||
    args.includes("--skip-vblank-wait") ||
    args.includes("--event-ppu") ||
    args.includes("--deferred-ppu"),
  eventPpu:
    bounded || verified || args.includes("--event-ppu") || args.includes("--deferred-ppu"),
  deferredPpu: bounded || verified || args.includes("--deferred-ppu"),
  bounded,
  compact: (bounded || verified) && !args.includes("--full-context"),
  menuRevision: bounded || verified
    ? courseMenuRevision(id, !args.includes("--full-context"))
    : 0,
  ...(profiler && { profileEmulator: true }),
};
writeFileSync(
  join(out, "session.json"),
  JSON.stringify(settings, null, 2) + "\n",
);
let live, probe, session;
const startedAt = Date.now();
const receiptEvents = { forces: [], replies: [], registrations: [], incoming: [] };
let receiptRead = Promise.resolve();
function sampleReceipts(limit) {
  receiptRead = receiptRead
    .then(async () => {
      const events = await readGaryEvents(limit);
      receiptEvents.forces.push(...events.forces);
      receiptEvents.replies.push(...events.replies);
      receiptEvents.registrations.push(...events.registrations);
      receiptEvents.incoming.push(...events.incoming);
    })
    .catch((error) =>
      console.warn(
        "Gary receive-side measurements unavailable:",
        error.message,
      ),
    );
}
console.log("Gary decision log:", join(out, "turns.jsonl"));
try {
  const entrancePath = option("entrance") ?? join(work, "entrances", id + ".state");
  if (!option("entrance")) {
    const errors = await prepareEntrances(work, [stage]);
    if (errors.size) throw Error(errors.get(id));
  }
  mkdirSync(join(work, "run"), { recursive: true });
  mkdirSync(join(work, "probe"));
  copyFileSync(
    entrancePath,
    join(work, "run/world1.state"),
  );
  const clock = settings.deferredPpu ? "deferred" : settings.eventPpu;
  live = await openEncounterHost(work, null, settings.skipVblankWait, clock);
  if (watch) live = watch.wrap(live);
  probe = await openEncounterHost(
    join(work, "probe"),
    null,
    settings.skipVblankWait,
    clock,
    undefined,
    true,
  );
  if (profiler) {
    live = profiler.instrument(live, "live");
    probe = profiler.instrument(probe, "probe");
    copyFileSync(join(work, "run/world1.state"), join(out, "entrance.state"));
  }
  const entrance = await live.next({ op: "load", slot: "world1" });
  const topology = await prepareSectors(id, live, entrance);
  copyFileSync(join(work, "run/world1.state"), join(out, "entrance.state"));
  const options = {
    attempts,
    samples,
    budget,
    searchMs,
    topology,
    groundSpeedPauses: settings.groundSpeedPauses,
    onPreparationPhase: profiler?.setPhase,
    log(row) {
      profiler?.finishTurn();
      if (row.pickups?.length) watch?.update({last: row.outcome});
      appendFileSync(join(out, "turns.jsonl"), JSON.stringify(row) + "\n");
      console.log(
        `Turn ${row.turn}, attempt ${row.attempt}, Gary chose ${row.order}. ${row.outcome}`,
      );
    },
  };
  session = bounded
    ? await openDeadlineCourse(
        live,
        probe,
        stage,
        options,
        work,
        watch,
        settings.compact,
      )
    : verified
      ? await openVerifiedCourse(live, probe, stage, options, settings.compact)
      : await openDirectedCourse(live, probe, stage, options);
  if (bounded) {
    const sent = session.sent;
    const play = session.takeTurn;
    let telemetryTimer;
    session.sent = (v, ms) => {
      sent(v, ms);
      clearTimeout(telemetryTimer);
      if (v.turn % 16 === 0)
        telemetryTimer = setTimeout(() => sampleReceipts(24), 300);
    };
    session.takeTurn = (id, v, meta) => {
      clearTimeout(telemetryTimer);
      return play(id, v, meta);
    };
  }
  if (watch && !bounded) showCourseDecisions(session, watch);
  let disconnects = 0,
    failure;
  if (args.includes("--wait-for-viewer")) await watch.waitForViewer();
  while (!session.finished && session.history.length < maxTurns) {
    try {
      await directWithGary(session, session.takeTurn, {
        expectedEngine,
        attemptLimit: attempts,
        maxTurns: maxTurns - session.history.length,
      });
    } catch (err) {
      if (
        !/^Gary (response timed out|disconnected|SDK connection failed|connection timed out|connection failed)$/.test(
          err.message,
        ) ||
        ++disconnects > 3
      ) {
        failure = err;
        break;
      }
      console.log(
        "Gary connection interrupted. Game paused while reconnecting.",
      );
      await new Promise((resolve) => setTimeout(resolve, 1500));
    }
  }
  const result = {
    ...settings,
    won: session.won,
    turns: session.history.length,
    attempts: session.history.at(-1)?.attempt,
    timings: decisionTimings(session.history),
    outcome:
      session.outcome ||
      (failure ? "Interrupted: " + failure.message : "Decision limit reached."),
  };
  watch?.update({
    phase: session.won ? "Cleared" : "Finished",
    last: result.outcome,
  });
  if (stream) {
    result.stream = await stream.finish();
    console.log(describeStream(result.stream));
  }
  writeFileSync(
    join(out, "result.tmp"),
    JSON.stringify(result, null, 2) + "\n",
  );
  renameSync(join(out, "result.tmp"), join(out, "result.json"));
  console.log(result.outcome);
  if (bounded && session.history.length) {
    const endedAt = Date.now();
    try {
      sampleReceipts(Math.min(40, session.history.length + 8));
      await receiptRead;
      const measurements = matchGaryEvents(
        session.history,
        startedAt,
        endedAt,
        receiptEvents,
      );
      writeFileSync(
        join(out, "gary-telemetry.json"),
        JSON.stringify(measurements, null, 2) + "\n",
      );
    } catch (error) {
      console.warn(
        "Gary receive-side measurements unavailable:",
        error.message,
      );
    }
  }
  if (session.history.length)
    await renderGaryCourse(out, join(out, "entrance.state"));
  if (failure) throw failure;
} finally {
  session?.close?.();
  watch?.close();
  profiler?.flush();
  probe?.close();
  live?.close();
  rmSync(work, { recursive: true, force: true });
}
