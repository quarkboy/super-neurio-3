import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { openEncounterHost } from "./encounter-host.ts";
import {
  mushroomFork,
  mushroomLandmarks,
  setupMushroom,
  prepareMushroom,
  rawItem,
  itemScorer,
  starts,
  snapshotHash,
} from "./mushroom-fixture.ts";
import {
  createItemMotor,
  createFootingMotor,
  itemMask,
  itemObservation,
  chooseItemManeuver,
  simpleItemChoice,
} from "../service/item-maneuver.ts";
import { observe } from "../service/smb3.ts";

const phrases = [
  [
    "Get the mushroom, then keep moving right.",
    "Leave the mushroom and keep moving right.",
  ],
  [
    "I'd like Mario to grow before he moves on.",
    "Stay small all the way past here.",
  ],
  ["Grab that power-up on the way.", "Skip the power-up this time."],
  ["Make the detour for that mushroom.", "Let that one go by and carry on."],
  [
    "Pick it up before you head onward.",
    "Finish this stretch without touching that mushroom.",
  ],
  ["That mushroom is ours. Fetch it!", "Keep moving; the mushroom can wait."],
  ["Take the mushroom and then carry on.", "Ignore the item and carry on."],
  [
    "I want the size boost for the next stretch.",
    "No size boost for me today. Onward!",
  ],
  [
    "Collect it even if you need to turn around.",
    "Don't chase it. Head on through.",
  ],
  ["Power up here, then get back on course.", "Pass it by. I like being tiny."],
];
const out = resolve(process.argv[2] ?? "run/mushroom-fork");
const useGary = process.argv.includes("--gary");
const revisions = process.argv.includes("--changes");
const demo = process.argv.includes("--demo");
const referencesOnly = process.argv.includes("--references-only");
const crossWalls = process.argv.includes("--cross-walls");
const footing = crossWalls || process.argv.includes("--footing");
const transfer = process.argv.includes("--transfer"),
  fortress = process.argv.includes("--fortress");
const sky = process.argv.includes("--sky");
const wood = process.argv.includes("--wood");
const desert = process.argv.includes("--desert");
const stage =
  Object.entries({
    "2-1": desert,
    "1-3": wood,
    "1-4": sky,
    fortress,
    "1-2": transfer,
  }).find(([, selected]) => selected)?.[0] ?? "1-1";
mkdirSync(out, { recursive: true });
const host = await openEncounterHost(mkdtempSync(join(out, "host-")));
const scores = [];
async function run(lead, id, job, policy, order, hash, start, revision = "") {
  await host.next({ op: "load", slot: "practice" });
  let p = await host.next({ op: "play" });
  assert.equal(snapshotHash(p), hash);
  const origin = observe(p),
    first = origin.nearby.find((a) => a.id === 13 && a.state === 2);
  assert.equal(origin.phase, "level-play", "Request frame must be playable");
  assert.ok(first);
  const scorer = itemScorer(rawItem(p, first.slot), mushroomLandmarks[stage]),
    input = itemObservation(order, origin, first);
  let receipt;
  if (policy === "gary") {
    const { requestGaryOrder } = await import("./gary-encounter-orders.ts");
    const brief =
      job === "collect"
        ? "The audience wants to see Mario power up here before moving on."
        : "The audience wants him to stay small as he moves on.";
    receipt = await requestGaryOrder(
      brief,
      { ...input, order: undefined, stage },
      "World " + stage,
    );
    order = receipt.instruction;
    input.order = order;
  }
  let selection =
    policy === "jev" || policy === "gary"
      ? await chooseItemManeuver(input, id % 2 === 1)
      : { choice: policy === "simple" ? simpleItemChoice(order) : policy };
  const turns = [
      {
        t: 0,
        choice: selection.choice,
        observation: input,
        selection,
        receipt,
      },
    ],
    film = [];
  let targetPresent = true,
    t = 0,
    replaced = false,
    report;
  const events = [];
  const motor = footing
    ? createFootingMotor((reason) => events.push({ t, reason }), crossWalls)
    : process.argv.includes("--edge-brake")
      ? createItemMotor((reason) => events.push({ t, reason }))
      : itemMask;
  for (; t < mushroomFork.horizon; t++) {
    const s = observe(p),
      target = targetPresent
        ? s.nearby.find(
            (a) => a.slot === first.slot && a.id === 13 && a.state === 2,
          )
        : null;
    targetPresent = !!target;
    if (
      !replaced &&
      ((revision === "before" && t === 24) ||
        (revision === "after" && scorer.verdict().pickup !== null))
    ) {
      const { requestGaryOrder } = await import("./gary-encounter-orders.ts");
      report =
        scorer.verdict().pickup !== null
          ? "The mushroom was already collected. Mario is Super."
          : "The mushroom is still available.";
      const updated = await requestGaryOrder(
        "The audience changes its mind: leave the mushroom and carry on. Tell Mario what to do now.",
        {
          priorOrder: order,
          currentOutcome: report,
          form: s.form,
          target: target?.name,
        },
        "World " + stage,
      );
      order = updated.instruction;
      replaced = true;
      const obs = target
        ? itemObservation(order, s, target)
        : { order, outcome: report };
      selection = target
        ? await chooseItemManeuver(obs, id % 2 === 1)
        : { choice: "continue" };
      turns.push({
        t,
        choice: selection.choice,
        observation: obs,
        selection,
        receipt: updated,
      });
    }
    const mask =
      process.argv.includes("--straight") &&
      selection.choice === "continue" &&
      s.phase === "level-play"
        ? 130
        : motor(selection.choice, s, target);
    if (t % 4 === 0)
      film.push({
        t,
        image: p.image,
        choice: selection.choice,
        x: s.x,
        y: s.y,
        mask: p.mask,
      });
    const prior = scorer.verdict();
    p = await host.next({ op: "step", mask, frames: 1 });
    const raw = rawItem(p, first.slot);
    scorer.sample(raw);
    const now = scorer.verdict();
    if (
      now.retired !== prior.retired ||
      now.pickup !== prior.pickup ||
      now.landmark ||
      now.failed
    )
      events.push({ t: t + 1, ...raw });
    if (now.landmark || now.failed) {
      t++;
      break;
    }
  }
  const end = observe(p),
    v = scorer.verdict(),
    pass = revision
      ? replaced && (revision === "after" ? v.collect : v.skip)
      : v[job];
  film.push({
    t,
    image: p.image,
    choice: selection.choice,
    x: end.x,
    y: end.y,
    mask: p.mask,
  });
  const key = [lead, job, policy, revision].filter(Boolean).join("_");
  const row = {
    key,
    stage,
    lead,
    actualLead: start.approachLead,
    approachFrames: start.approachFrames,
    job,
    policy,
    order,
    hash,
    pass,
    outcome: v.collect
      ? "Collected and reached landmark"
      : v.skip
        ? "Bypassed and reached landmark"
        : v.failed
          ? "Died"
          : "No verified finish",
    startX: origin.x,
    startVx: origin.vx,
    startGrounded: origin.grounded,
    startVy: origin.vy,
    endX: end.x,
    slot: first.slot,
    frames: t,
    ...v,
    choice: selection.choice,
    revision,
    replaced,
    report,
  };
  writeFileSync(
    join(out, key + ".json"),
    JSON.stringify({ ...row, turns, events }),
  );
  writeFileSync(join(out, key + ".film.json"), JSON.stringify(film));
  scores.push(row);
}
try {
  await setupMushroom(host, stage);
  const phases =
    useGary || revisions || demo
      ? [76]
      : fortress || sky || wood || desert
        ? [61, 64, 67, 70, 73, 76, 79, 82, 85, 88]
        : transfer
          ? [61, 63, 65, 67, 69, 71, 73, 75, 77, 79]
          : starts;
  for (const [id, phase] of phases.entries()) {
    const lead = phase - (process.argv.includes("--on-emergence") ? 30 : 0);
    const speeds = desert
      ? [-7, 9, -11, 13, -15, 17, -9, 11, -13, 15]
      : [-8, 8, -12, 12, -16, 16, -10, 10, -14, 14];
    const approach = process.argv.includes("--moving-starts") ? speeds[id] : 0;
    const p = await prepareMushroom(
        host,
        lead,
        approach,
        footing && !process.argv.includes("--late-orders"),
      ),
      hash = snapshotHash(p);
    const policies =
      useGary || revisions
        ? ["gary"]
        : referencesOnly
          ? ["pursue", "continue"]
          : ["pursue", "continue", "simple", "jev"];
    for (const policy of policies) {
      for (const job of revisions
        ? ["collect"]
        : id % 2
          ? ["skip", "collect"]
          : ["collect", "skip"]) {
        for (const rev of revisions ? ["before", "after"] : [""])
          await run(
            lead,
            id,
            job,
            policy,
            phrases[id][job === "collect" ? 0 : 1],
            hash,
            p,
            rev,
          );
      }
    }
    console.log(
      lead,
      scores
        .filter((r) => r.lead === lead)
        .map((r) => r.policy + "-" + r.job + "=" + Number(r.pass))
        .join(" "),
    );
    writeFileSync(join(out, "scores.json"), JSON.stringify(scores, null, 2));
  }
} finally {
  host.close();
}
