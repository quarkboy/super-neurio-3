import { mkdirSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { resolve, join } from "node:path";
import { createHash } from "node:crypto";
import assert from "node:assert/strict";
import { openEncounterHost, enterSecondCourse } from "./encounter-host.ts";
import { evidence, fixtures } from "./fixtures.ts";
import { heldMoves, observe } from "../service/smb3.ts";
import { playerView, previousMoveResult } from "../service/policy.ts";
import { jevChoice, padQuestions } from "../service/bridges.ts";

const turn = 18,
  horizon = 126;
const args = process.argv.slice(2);
const fresh = args.includes("--fresh");
const joint = args.includes("--joint");
const recovery = args.includes("--recovery");
const positional = args.filter((a) => !a.startsWith("--"));
const stages = [
  {
    name: "1-1",
    starts: fresh ? [48, 64, 76] : [40, 56, 72],
    jobs: ["stomp", "spare"],
  },
  {
    name: "1-2",
    starts: fresh ? [128, 152, 176] : [120, 144, 168],
    jobs: ["scout", "meet"],
  },
];
const orders = {
  stomp: "Stomp the first Goomba and survive the encounter.",
  spare: "Get past the first Goomba without hurting it. Stay alive.",
  scout: "Scout beyond the hill. Reach at least X=425 and stay alive.",
  meet: "Wait for me at X=300. Be within 16 pixels of there for the last 24 frames and stay alive.",
};
const out = resolve(positional[0] ?? "run/encounter-bench");
mkdirSync(out, { recursive: true });
const altOrders = positional[1]
  ? JSON.parse(readFileSync(positional[1], "utf8"))
  : null;
const results = [];

function feedback(job, s) {
  if (job === "meet") {
    const error = 300 - (s.x + 9 * s.vx);
    return (
      (Math.abs(error) < 13 ? "neutral" : error > 0 ? "right" : "left") +
      "_release"
    );
  }
  if (job === "scout") return "right_hold";
  const a = s.nearby.find((a) => a.slot === 4 && a.id === 114 && a.state === 2);
  return a && a.dx > 0 && a.dx < (job === "spare" ? 72 : 103)
    ? "right_hold"
    : "right_release";
}

async function trial(
  host,
  stage,
  lead,
  job,
  policy,
  order,
  donor?,
  branch = "",
  prior?,
) {
  const key = [stage.name, lead, job, policy, branch].filter(Boolean).join("_");
  let p = await host.next({ op: "load", slot: "practice" });
  p = await host.next({ op: "play" });
  const first = evidence(p),
    hash = createHash("sha256")
      .update(p.ram)
      .update(p.cart)
      .update(p.image)
      .digest("hex");
  let previous,
    sample,
    stomp = false,
    bypass = false,
    dead = false,
    maxX = first.x;
  if (prior) {
    sample = { state: prior.state, frame: p.frame - turn };
    previous = { ...sample, timeline: p.timeline, choice: prior.choice };
  }
  let inZone = true,
    last = observe(p);
  const turns = [],
    film = [];
  for (let t = 0; t < horizon && !dead; t += turn) {
    const s = observe(p);
    const observation = {
      order,
      current: playerView(s, sample, p.frame),
      timing: {
        turnFrames: turn,
        framesRemaining: horizon - t,
        clock: "Emulator waits for this choice. 60 frames per second.",
      },
      previous: previousMoveResult(previous, s, p.frame, p.timeline),
    };
    let response;
    const controls = heldMoves(s, turn);
    const descriptions = Object.fromEntries(
      Object.entries(controls).map(([name, [description]]) => [
        name,
        description,
      ]),
    );
    const choice =
      policy === "jev"
        ? await jevChoice(
            observation,
            joint ? descriptions : {},
            AbortSignal.timeout(30000),
            (v) => (response = v),
            joint ? undefined : padQuestions,
          )
        : policy === "yoked"
          ? (donor.turns[t / turn]?.choice ?? "neutral_release")
          : policy === "feedback"
            ? feedback(job, s)
            : policy;
    turns.push({ t, observation, choice, response });
    film.push({ t, image: p.image, choice, x: s.x, y: s.y });
    sample = { state: s, frame: p.frame };
    previous = { ...sample, timeline: p.timeline, choice };
    host.send({ op: "input", steps: controls[choice][1] });
    for (let dt = 0; dt < turn; ) {
      const n =
        t + dt >= horizon - 24
          ? 1
          : Math.min(
              3,
              turn - dt,
              horizon - 24 > t + dt ? horizon - 24 - t - dt : 3,
            );
      p = await host.next({ op: "step", frames: n });
      dt += n;
      last = observe(p);
      const r = evidence(p);
      maxX = Math.max(maxX, r.x);
      dead =
        !!r.dying || r.lives !== first.lives || last.phase !== "level-play";
      if (stage.name === "1-1" && r.actorId === 114) {
        if (r.actorState === 7) stomp = true;
        if (
          r.actorState === 2 &&
          last.nearby.some((a) => a.id === 114 && a.slot === 4 && a.dx <= -20)
        )
          bypass = true;
      }
      if (t + dt > horizon - 24 && Math.abs(r.x - 300) > 16) inZone = false;
      if ((dt % 3 === 0 && dt < turn) || dead || t + dt === horizon)
        film.push({ t: t + dt, image: p.image, choice, x: r.x, y: r.y });
      if (dead) break;
    }
  }
  const scores = {
    stomp: stomp && !dead,
    spare: bypass && !stomp && !dead,
    scout: maxX >= 425 && !dead,
    meet: inZone && !dead,
  };
  const result = {
    key,
    stage: stage.name,
    lead,
    job,
    policy,
    branch,
    menu: joint ? "combined" : "separate",
    order,
    hash,
    startX: first.x,
    endX: last.x,
    maxX,
    dead,
    stomp,
    bypass,
    pass: scores[job],
    turns,
  };
  writeFileSync(join(out, key + ".json"), JSON.stringify(result));
  writeFileSync(join(out, key + ".film.json"), JSON.stringify(film));
  results.push(result);
  console.log(
    key,
    result.pass ? "PASS" : "MISS",
    first.x,
    last.x,
    dead ? "death" : "alive",
    turns.map((r) => r.choice).join(","),
  );
  return result;
}

for (const stage of stages) {
  if (altOrders && stage.name !== "1-2") continue;
  const base = mkdtempSync(join(out, "host-"));
  const host = await openEncounterHost(base);
  try {
    let p;
    if (stage.name === "1-2") p = await enterSecondCourse(host);
    else
      for (const [mask, frames] of fixtures["entrance-goomba"].prefix)
        p = await host.next({ op: "step", mask, frames });
    await host.next({ op: "save", slot: "world1" });
    const leads = altOrders ? [144] : stage.starts;
    async function prepare(lead) {
      await host.next({ op: "load", slot: "world1" });
      await host.next({ op: "step", mask: 130, frames: lead });
      await host.next({ op: "save", slot: "practice" });
    }
    const jev = new Map();
    if (recovery) {
      const source = JSON.parse(readFileSync(positional[2], "utf8"));
      const original = source.turns.at(-1);
      if (source.stage !== stage.name || source.job !== "scout" || source.pass)
        throw Error("Expected an unsuccessful scout");
      await prepare(source.lead);
      p = await host.next({ op: "play" });
      let prior;
      for (const entry of source.turns.slice(0, -1)) {
        const state = observe(p);
        prior = { state, choice: entry.choice };
        host.send({
          op: "input",
          steps: heldMoves(state, turn)[entry.choice][1],
        });
        p = await host.next({ op: "step", frames: turn });
      }
      const seen = playerView(
        observe(p),
        { state: prior.state, frame: p.frame - turn },
        p.frame,
      );
      assert.deepEqual(
        JSON.parse(JSON.stringify(seen)),
        original.observation.current,
      );
      await host.next({ op: "save", slot: "practice" });
      await trial(
        host,
        stage,
        source.lead,
        "scout",
        "right_hold",
        source.order,
        null,
        "control",
        prior,
      );
      for (let i = 0; i < 5; i++) {
        for (const name of i % 2
          ? ["gary", "original"]
          : ["original", "gary"]) {
          const order = name === "gary" ? altOrders.recovery : source.order;
          await trial(
            host,
            stage,
            source.lead,
            "scout",
            "jev",
            order,
            null,
            name + "-" + (i + 1),
            prior,
          );
        }
      }
      continue;
    }
    for (const lead of leads) {
      await prepare(lead);
      for (const job of stage.jobs) {
        const order = altOrders?.[job] ?? orders[job];
        if (typeof order !== "string" || !order.trim())
          throw Error("Missing order");
        for (const policy of altOrders
          ? ["jev"]
          : ["right_release", "right_hold", "feedback", "jev"]) {
          const r = await trial(host, stage, lead, job, policy, order);
          if (policy === "jev") jev.set(lead + job, r);
        }
      }
    }
    if (!altOrders)
      for (const [i, lead] of leads.entries()) {
        await prepare(lead);
        for (const job of stage.jobs)
          await trial(
            host,
            stage,
            lead,
            job,
            "yoked",
            orders[job],
            jev.get(leads[(i + 1) % leads.length] + job),
          );
      }
  } finally {
    host.close();
  }
}
const table = results.map(({ turns, ...r }) => ({
  ...r,
  decisions: turns.length,
}));
for (const r of table)
  if (
    table.some(
      (s) => s.stage === r.stage && s.lead === r.lead && s.hash !== r.hash,
    )
  )
    throw Error("Unmatched starting snapshot");
writeFileSync(join(out, "scores.json"), JSON.stringify(table, null, 2));
