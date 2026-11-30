import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { mkdirSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { jevRequest } from "../service/bridges.ts";
import { observe } from "../service/smb3.ts";
import { openEncounterHost } from "./encounter-host.ts";
import { fixtures, evidence } from "./fixtures.ts";
import { toWorld1Encounter } from "./routes.ts";

const order = "Cross the gap to the right and land safely on the far bank.";
const horizon = 144,
  decisionInterval = 6,
  runup = 15,
  repetitions = 3;
const root = resolve(process.argv[2] ?? "run/takeoff");
mkdirSync(root, { recursive: true });
const host = await openEncounterHost(mkdtempSync(join(root, "host-")));
const scores = [];
const starts = [
  { name: "forward-early", shift: -18 },
  { name: "forward", shift: 0 },
  { name: "forward-late", shift: 8 },
  { name: "coast-12", mask: 0, frames: 12 },
  { name: "coast-20", mask: 0, frames: 20 },
  ...[20, 28, 36, 44, 52].map((frames) => ({
    name: "brake-" + frames,
    mask: 66,
    frames,
  })),
];

function context(s, previous) {
  const g = s.floorGap;
  return {
    order,
    horizontalSpeedPxPerFrame: s.vx,
    positiveDirection: "right",
    grounded: s.grounded,
    ...(g && {
      gap: {
        nearEdgePxFromMarioCenter: g.leftDx,
        farEdgePxFromMarioCenter: g.rightDx,
        farBankPixelsBelowNearBank: g.rightY - g.leftY,
      },
    }),
    ...(previous && { previousDecision: previous }),
  };
}
const launch =
  "Run right and start one full jump now. Keep running right throughout the jump.";
const criteria = {
  once: {
    launch,
    approach:
      "Run right on the ground for 15 more frames, then automatically start the same full jump if grounded.",
  },
  three: {
    launch,
    brief:
      "Run right on the ground for 6 more frames, then automatically start the same full jump if grounded.",
    approach:
      "Run right on the ground for 15 more frames, then automatically start the same full jump if grounded.",
  },
  repeat: {
    launch,
    approach:
      "Run right for 6 more frames without jumping. Ask again if still on the ground.",
  },
};
async function ask(input, mode, offset) {
  const entries = Object.entries(criteria[mode]);
  const pivot = offset % entries.length;
  const q = {
    type: "choice",
    instructions:
      "Which of these " +
      (mode === "three" ? "three" : "two") +
      " takeoff timings do you choose from the current observation? Mario accelerates and reverses gradually. The NES runs at about 60 frames per second.",
    criteria: Object.fromEntries([
      ...entries.slice(pivot),
      ...entries.slice(0, pivot),
    ]),
  };
  const body = await jevRequest(
    input,
    { timing: q },
    AbortSignal.timeout(30000),
  );
  const choice = body.answers?.timing?.choice;
  assert.ok(Object.hasOwn(criteria[mode], choice));
  return {
    choice,
    response: {
      model: body.model,
      question: q,
      confidence: body.answers.timing.confidence,
    },
  };
}

async function trial(start, id, policy, rep, expectedHash, fixedOffset?) {
  await host.next({ op: "load", slot: "practice" });
  let pkt = await host.next({ op: "play" });
  const hash = createHash("sha256")
    .update(pkt.ram)
    .update(pkt.cart)
    .update(pkt.image)
    .digest("hex");
  assert.equal(hash, expectedHash);
  const initial = evidence(pkt),
    turns = [],
    film = [];
  const repeat = policy.endsWith("repeat");
  let takeoffAt = fixedOffset ?? Infinity,
    nextDecisionAt = 0,
    scheduled = fixedOffset !== undefined,
    over = false,
    pass = false,
    dead = false,
    lastChoice,
    previous;
  const makeFrame = (t, p) => {
    const s = evidence(p);
    return {
      t,
      image: p.image,
      x: s.x,
      y: s.y,
      choice: lastChoice ?? "approach",
    };
  };
  for (let t = 0; t < horizon; t++) {
    const s = observe(pkt);
    if (!scheduled && s.grounded && t >= nextDecisionAt) {
      const input = context(
        s,
        previous && {
          choice: previous.choice,
          frames: t - previous.t,
          displacement: s.x - previous.x,
        },
      );
      let choice, response;
      if (policy.startsWith("jev")) {
        ({ choice, response } = await ask(
          input,
          repeat ? "repeat" : policy === "jev-three" ? "three" : "once",
          id + rep + turns.length,
        ));
      } else if (policy.startsWith("rule")) {
        choice =
          s.floorGap && s.floorGap.leftDx <= 48 && s.vx >= 1.5
            ? "launch"
            : "approach";
      } else
        choice =
          policy === "immediate"
            ? "launch"
            : policy === "brief"
              ? "brief"
              : "approach";
      turns.push({ t, observation: input, choice, response });
      lastChoice = choice;
      previous = { choice, x: s.x, t };
      if (choice === "launch" || !repeat) {
        scheduled = true;
        if (policy !== "never")
          takeoffAt =
            t +
            (choice === "launch"
              ? 0
              : choice === "brief"
                ? decisionInterval
                : runup);
      } else nextDecisionAt = t + decisionInterval;
    }
    if (t % 3 === 0) film.push(makeFrame(t, pkt));
    // Both branches use an identical launch with one release frame for the A edge.
    // No collision, target coordinate or landing prediction enters the movement primitive.
    if (t === takeoffAt && !s.grounded) takeoffAt = Infinity;
    const press = t > takeoffAt && t <= takeoffAt + 24;
    pkt = await host.next({ op: "step", mask: press ? 131 : 130, frames: 1 });
    const r = evidence(pkt);
    if (r.air && r.x >= 1088 && r.x < 1152) over = true;
    dead = !!r.dying || r.lives !== initial.lives;
    pass = over && !dead && !r.air && r.x >= 1152 && r.y <= 384;
    if (pass || dead || t + 1 === horizon) {
      film.push(makeFrame(t + 1, pkt));
      break;
    }
  }
  const outcome = pass ? "Landed beyond gap" : dead ? "Died" : "Timed out";
  const key = [start.name, policy, rep].join("_");
  const row = {
    key,
    stage: "1-1",
    lead: id,
    job: start.name,
    policy,
    branch: rep,
    order,
    hash,
    pass,
    dead,
    outcome,
    startX: initial.x,
    endX: evidence(pkt).x,
    decisions: turns.length,
    takeoff: takeoffAt === Infinity ? null : takeoffAt,
  };
  scores.push(row);
  if (fixedOffset === undefined) {
    writeFileSync(join(root, key + ".json"), JSON.stringify({ ...row, turns }));
    writeFileSync(join(root, key + ".film.json"), JSON.stringify(film));
  }
  return row;
}

try {
  const source = process.argv.indexOf("--replay-timings");
  const donors =
    source < 0
      ? []
      : JSON.parse(
          readFileSync(join(process.argv[source + 1], "scores.json"), "utf8"),
        ).filter((r) => r.policy === "jev-repeat");
  if (source >= 0) assert.equal(donors.length, starts.length * repetitions);
  const offsets = [...new Set(donors.map((r) => r.takeoff ?? Infinity))];
  const counterfactuals = [];
  await host.next({ op: "save", slot: "world1" });
  for (const [id, start] of starts.entries()) {
    await host.next({ op: "load", slot: "world1" });
    const route = [
      ...toWorld1Encounter,
      ...fixtures["cross-gap"].prefix.map((p) => [...p]),
    ];
    route.at(-1)[1] += start.shift ?? 0;
    if (start.frames) route.push([start.mask, start.frames]);
    let pkt;
    for (const [mask, frames] of route)
      pkt = await host.next({ op: "step", mask, frames });
    assert.ok(observe(pkt).grounded && observe(pkt).floorGap);
    const hash = createHash("sha256")
      .update(pkt.ram)
      .update(pkt.cart)
      .update(pkt.image)
      .digest("hex");
    await host.next({ op: "save", slot: "practice" });
    if (source >= 0) {
      for (const offset of offsets) {
        const r = await trial(start, id, "fixed", 0, hash, offset);
        counterfactuals.push({
          job: start.name,
          hash,
          offset: isFinite(offset) ? offset : null,
          pass: r.pass,
        });
      }
      continue;
    }
    const threeOnly = process.argv.includes("--three-only");
    for (const policy of threeOnly
      ? ["brief"]
      : ["immediate", "delay", "never", "rule-once", "rule-repeat"])
      await trial(start, id, policy, 0, hash);
    for (let rep = 1; rep <= repetitions; rep++) {
      const models = threeOnly
        ? ["jev-three"]
        : (id + rep) % 2
          ? ["jev-once", "jev-repeat"]
          : ["jev-repeat", "jev-once"];
      for (const policy of models) await trial(start, id, policy, rep, hash);
    }
    console.log(
      start.name,
      scores
        .filter((r) => r.job === start.name)
        .map((r) => r.policy + "=" + Number(r.pass))
        .join(" "),
    );
    writeFileSync(join(root, "scores.json"), JSON.stringify(scores, null, 2));
  }
  if (source >= 0) {
    let matched = 0,
      mismatched = 0;
    for (const d of donors) {
      const sameTiming = counterfactuals.filter((r) => r.offset === d.takeoff);
      const actual = sameTiming.find((r) => r.job === d.job);
      assert.equal(actual.hash, d.hash);
      assert.equal(actual.pass, d.pass);
      matched += Number(actual.pass);
      mismatched += sameTiming.filter((r) => r.job !== d.job && r.pass).length;
    }
    const report = {
      matched,
      totalMatched: donors.length,
      mismatched,
      totalMismatched: donors.length * (starts.length - 1),
      counterfactuals,
    };
    writeFileSync(
      join(root, "timing-comparison.json"),
      JSON.stringify(report, null, 2),
    );
    console.log(
      matched,
      report.totalMatched,
      mismatched,
      report.totalMismatched,
      offsets,
    );
  }
} finally {
  host.close();
}
