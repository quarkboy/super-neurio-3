// Matched controls for step 4. Run from the project root with the native host built.
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { compileScript } from "../service/button-script.ts";
import { openScriptSession } from "./script-session.ts";

function journal(s) {
  return readFileSync(join(s.dir, "turns.jsonl"), "utf8")
    .trim()
    .split("\n")
    .map((line) => JSON.parse(line));
}
function root(s) {
  return createHash("sha256")
    .update(readFileSync(join(s.dir, "turn-0.state")))
    .digest("hex");
}
// Keep the 19-frame cycle continuous across 60-frame polling boundaries.
function blindJump(offset) {
  const lines = [];
  for (let i = 0; i < 60; ) {
    const phase = (offset + i) % 19;
    const count = Math.min(60 - i, phase === 0 ? 1 : 19 - phase);
    lines.push(
      'hold("' + (phase === 0 ? "RIGHT+B" : "RIGHT+B+A") + '", ' + count + ")",
    );
    i += count;
  }
  return lines.join("\n");
}

async function baseline(encounter, variant) {
  const session = await openScriptSession({
    encounter,
    variant,
    cadence: "fixed60",
  });
  try {
    const start = performance.now();
    for (
      let offset = 0;
      offset < 300 && !session.view().terminal;
      offset += 60
    ) {
      const result = await session.submit(
        session.view().turn,
        blindJump(offset),
      );
      assert.equal(result.ok, true);
    }
    const ms = performance.now() - start;
    const actions = journal(session).filter((r) => r.event === "script");
    const masks = actions.flatMap((r) => r.masks);
    assert.deepEqual(
      masks,
      Array.from({ length: masks.length }, (_, i) =>
        i % 19 === 0 ? 130 : 131,
      ),
    );
    console.log(
      JSON.stringify({
        arm: "baseline",
        encounter,
        variant,
        start: root(session),
        dir: session.dir,
        ms,
        submissions: actions.length,
        frames: masks.length,
        outcome: actions.at(-1).outcome || "budget",
      }),
    );
  } finally {
    session.close();
  }
}

// Preserve the same intended move in each case. Deliberately ambiguous input
// must receive explicit new source even if the parser can repair typography.
const clean = 'hold("RIGHT+B", 12)\nhold("RIGHT+B+A", 33)\nhold("RIGHT+B", 40)';
const cases = [
  ["clean", clean, null, null],
  ["fenced", "\x60\x60\x60lua\n" + clean + "\n\x60\x60\x60", null, null],
  ["quotes", clean.replace('"RIGHT+B"', "“RIGHT+B”"), "E_SYNTAX", null],
  ["case", clean.replace("RIGHT+B", "right+b"), "E_BUTTON_UNKNOWN", null],
  ["missing-close", clean.slice(0, -1), "E_SYNTAX", null],
  [
    "missing-duration",
    clean.replace(", 40", ""),
    "E_DURATION_MISSING",
    "E_DURATION_MISSING",
  ],
  [
    "unknown-button",
    clean.replace("RIGHT+B+A", "RIGHT+B+JUMP"),
    "E_BUTTON_UNKNOWN",
    "E_BUTTON_UNKNOWN",
  ],
  [
    "conflicting-direction",
    clean.replace("RIGHT+B+A", "LEFT+RIGHT+B+A"),
    "E_DIRECTION",
    "E_DIRECTION",
  ],
];
async function repairs() {
  const intended = compileScript(clean);
  const expectedMasks = intended.steps.flatMap((step) =>
    Array(step.frames).fill(step.mask),
  );
  let reference;
  for (const [name, source, strictError, forgivingError] of cases)
    for (const forgiving of [false, true]) {
      const s = await openScriptSession({
        encounter: "gap",
        variant: "A",
        forgiving,
      });
      try {
        const before = s.view(),
          start = performance.now();
        const expectedError = forgiving ? forgivingError : strictError;
        let result = await s.submit(before.turn, source);
        if (expectedError) {
          assert.equal(result.code, expectedError);
          assert.equal(result.executed, 0);
          assert.deepEqual(s.view(), before);
          result = await s.submit(before.turn, clean);
        }
        const ms = performance.now() - start;
        assert.equal(result.ok, true);
        assert.equal(result.canonical, intended.canonical);
        const rows = journal(s),
          action = rows.at(-1);
        assert.equal(action.outcome, "Landed beyond the gap");
        assert.deepEqual(action.masks, expectedMasks.slice(0, action.executed));
        const identity = [root(s), action.hash, action.executed];
        reference ??= identity;
        assert.deepEqual(identity, reference);
        assert.equal(
          action.repairs.length,
          forgiving && strictError && !forgivingError ? 1 : 0,
        );
        console.log(
          JSON.stringify({
            arm: "repair",
            name,
            forgiving,
            error: expectedError,
            repaired: action.repairs.length,
            frames: action.executed,
            start: identity[0],
            end: action.hash,
            dir: s.dir,
            ms,
          }),
        );
      } finally {
        s.close();
      }
    }
}
if (process.argv[2] === "repair") await repairs();
else if (process.argv[2] === "baseline")
  for (const encounter of ["goomba", "pipe", "gap"])
    for (const variant of ["A", "B"]) await baseline(encounter, variant);
else throw Error("Choose baseline or repair.");
