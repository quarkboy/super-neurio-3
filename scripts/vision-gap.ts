import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import {
  mkdirSync,
  mkdtempSync,
  readFileSync,
  writeFileSync,
  existsSync,
} from "node:fs";
import { join, resolve } from "node:path";
import { screenJpeg } from "./vision-frame.ts";
import { jevChoice } from "../service/bridges.ts";
import { playerView } from "../service/policy.ts";
import { heldMoves, observe } from "../service/smb3.ts";
import { enterSecondCourse, openEncounterHost } from "./encounter-host.ts";
import { evidence, fixtures } from "./fixtures.ts";
import { toWorld1Encounter } from "./routes.ts";

const out = resolve(process.argv[2] ?? "run/vision-gap");
const mode = process.argv[3] ?? "all";
assert.ok(["all", "baseline", "text", "vision"].includes(mode));
mkdirSync(out, { recursive: true });
const host = await openEncounterHost(mkdtempSync(join(out, "host-")));
const turn = 18,
  horizon = 144;
const suites = {
  primary: [["1-2", [234, 246, 254]], ["1-1", [-8, 0, 8]]],
  "--early": [["1-1", [-30, -24, -18]]],
  "--timing": [["1-1", [-52, -48, -44, -40, -36, -32]]],
  "--reversal": [["1-1", [44]]],
};
const suite = process.argv[4] ?? "primary";
assert.ok(Object.hasOwn(suites, suite));
const reversal = suite === "--reversal";
const order =
  suite === "--timing" || reversal
    ? "Explore the level to the right and stay alive."
    : "Get across the next gap to the right and land safely on the other side.";
const hash = (...parts) =>
  parts.reduce((h, p) => h.update(p), createHash("sha256")).digest("hex");
const grouped = new Map();

async function prepare(stage, lead) {
  let pkt;
  if (stage === "1-1") {
    const route = [
      ...toWorld1Encounter,
      ...fixtures["cross-gap"].prefix.map((p) => [...p]),
    ];
    if (reversal) route.push([66, lead]);
    else route.at(-1)[1] += lead;
    for (const [mask, frames] of route)
      pkt = await host.next({ op: "step", mask, frames });
  } else {
    pkt = await enterSecondCourse(host);
    pkt = await host.next({ op: "play" });
    for (let t = 0; t < lead; t += 36) {
      const s = observe(pkt),
        choice = t < 180 ? "right_hold" : "right_release";
      host.send({ op: "input", steps: heldMoves(s, 36)[choice][1] });
      pkt = await host.next({ op: "step", frames: Math.min(36, lead - t) });
    }
  }
  const raw = evidence(pkt);
  assert.ok(raw.x < (stage === "1-1" ? 1088 : 624) && !raw.dying);
  await host.next({ op: "save", slot: "practice" });
}

async function trial(stage, lead, policy, rep) {
  const key = [stage, lead, policy, rep].join("_");
  await host.next({ op: "load", slot: "practice" });
  let pkt = await host.next({ op: "play" });
  const fingerprint = hash(pkt.ram, pkt.cart, pkt.image);
  const group = stage + "_" + lead;
  if (grouped.has(group)) assert.equal(grouped.get(group), fingerprint);
  grouped.set(group, fingerprint);
  // Resume only completed episodes from this experiment directory.
  const file = join(out, key + ".json");
  if (existsSync(file)) {
    const saved = JSON.parse(readFileSync(file, "utf8"));
    assert.equal(saved.hash, fingerprint);
    assert.equal(saved.order, order);
    return saved;
  }
  const before = evidence(pkt),
    turns = [],
    film = [];
  let sample,
    previousChoice,
    overGap = false,
    pass = false,
    dead = false;
  const left = stage === "1-1" ? 1088 : 624,
    right = stage === "1-1" ? 1152 : 640;
  const floor = stage === "1-1" ? 384 : 368;
  for (let t = 0; t < horizon && !dead && !pass; t += turn) {
    const s = observe(pkt),
      controls = heldMoves(s, turn);
    const options = Object.fromEntries(
      Object.entries(controls).map(([name, [desc]]) => [name, desc]),
    );
    const observation = {
      order,
      turnFrames: turn,
      previousChoice,
      ...(policy !== "image" && { current: playerView(s, sample, pkt.frame) }),
    };
    const start = performance.now();
    const image =
      policy === "image" || policy === "both"
        ? screenJpeg(pkt.image)
        : undefined;
    const sent = performance.now();
    let response;
    const choice = policy.startsWith("right_")
      ? policy
      : await jevChoice(
          observation,
          options,
          AbortSignal.timeout(30000),
          (v) => (response = v),
          undefined,
          image,
        );
    const got = performance.now();
    turns.push({
      t,
      choice,
      observation,
      response,
      ...(response && { apiMs: got - sent, decisionMs: got - start }),
      ...(image && { screenSha256: hash(image) }),
    });
    previousChoice = choice;
    sample = { state: s, frame: pkt.frame };
    host.send({ op: "input", steps: controls[choice][1] });
    for (let dt = 0; dt < turn; dt++) {
      if (dt % 3 === 0)
        film.push({
          t: t + dt,
          choice,
          image: pkt.image,
          x: observe(pkt).x,
          y: observe(pkt).y,
        });
      pkt = await host.next({ op: "step", frames: 1 });
      const r = evidence(pkt);
      if (r.air && r.x >= left && r.x < right) overGap = true;
      dead = !!r.dying || r.lives !== before.lives;
      pass =
        overGap &&
        !dead &&
        !r.air &&
        r.x >= right &&
        r.y <= floor &&
        observe(pkt).phase === "level-play";
      if (pass || dead || t + dt + 1 === horizon) {
        film.push({ t: t + dt + 1, choice, image: pkt.image, x: r.x, y: r.y });
        break;
      }
    }
  }
  const result = {
    key,
    stage,
    lead,
    job: "cross gap",
    policy,
    branch: "sample " + rep,
    order,
    hash: fingerprint,
    startX: before.x,
    endX: evidence(pkt).x,
    pass,
    dead,
    outcome: pass ? "Landed beyond gap" : dead ? "Died" : "Timed out",
    turns,
  };
  writeFileSync(join(out, key + ".film.json"), JSON.stringify(film));
  writeFileSync(file, JSON.stringify(result));
  console.log(key, result.outcome, before.x, result.endX, turns.length);
  return result;
}

try {
  await host.next({ op: "save", slot: "world1" });
  const baselines = suite === "primary"
    ? ["right_release", "right_hold"]
    : ["right_release", "right_hold", "right_delay", "right_tap"];
  for (const [stage, leads] of suites[suite]) {
    for (const [i, lead] of leads.entries()) {
      await host.next({ op: "load", slot: "world1" });
      await prepare(stage, lead);
      if (mode === "all" || mode === "baseline") {
        for (const policy of baselines) await trial(stage, lead, policy, 0);
      }
      for (let rep = 1; rep <= (reversal ? 5 : 2); rep++) {
        const arms = ["text", "image", "both"];
        for (let k = 0; k < 3; k++) {
          const p = arms[(k + i + rep - 1) % 3];
          if (
            mode === "all" ||
            (mode === "text" && p === "text") ||
            (mode === "vision" && p !== "text")
          )
            await trial(stage, lead, p, rep);
        }
      }
    }
  }
} finally {
  host.close();
}
