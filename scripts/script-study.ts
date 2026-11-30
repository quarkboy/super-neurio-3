// Reproduce authored submissions with isolated native sessions. Only the
// selected format, objective and turn receipts are shown to the player.
import { readFileSync } from "node:fs";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { join } from "node:path";
import { openScriptSession } from "./script-session.ts";

const trials = JSON.parse(readFileSync(process.argv[2], "utf8"));
for (const trial of trials) {
  const { encounter, variant, format, turns, cadence, forgiving } = trial;
  const session = await openScriptSession({
    encounter,
    variant,
    format,
    cadence,
    forgiving,
  });
  try {
    let state = session.view();
    if (trial.expected) {
      const save = readFileSync(join(session.dir, "turn-0.state"));
      assert.equal(
        createHash("sha256").update(save).digest("hex"),
        trial.expected.start,
      );
    }
    for (const action of turns) {
      if (Object.hasOwn(action, "rewind"))
        state = await session.rewind(action.rewind);
      else {
        if (state.terminal) throw Error("Script after terminal encounter");
        state = await session.submit(state.turn, action.source);
        if (!state.ok) throw Error(JSON.stringify(state));
      }
    }
    if (trial.expected) {
      const records = readFileSync(join(session.dir, "turns.jsonl"), "utf8")
        .trim()
        .split("\n")
        .map((line) => JSON.parse(line));
      assert.deepEqual(
        records.filter((r) => r.event === "script").map((r) => r.hash),
        trial.expected.endpoints,
      );
    }
    console.log(
      JSON.stringify({
        encounter,
        variant,
        format,
        cadence: cadence ?? "variable",
        dir: session.dir,
        ...state,
      }),
    );
  } finally {
    session.close();
  }
}
