import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { type Chain, compoundText, shortLabel } from "../lib/course/compound-text.ts";
import { hostPath } from "../lib/emulator/host-path.ts";
import { findRom } from "../lib/emulator/rom.ts";

const game = (() => {
  try {
    return Boolean(findRom() && hostPath());
  } catch {
    return false;
  }
})();
const needsGame = { skip: game ? false : "needs your ROM and the built game host" };

test("a compound option reads as its first move, what follows, and where it all ends", () => {
  assert.equal(shortLabel("Jump right → (287,368), 55f · safe · goal progress: 138px closer"), "jump right");
  assert.equal(shortLabel("Wait, 30f · unknown · goal progress: unknown"), "wait");
  assert.equal(shortLabel("Press A at (120,400), 31f · unknown"), "press A");
  const step = (label: string) => ({ id: label, label, masks: [], startHash: "", frames: 40 });
  const chain: Chain = { steps: [step(""), step("run right"), step("run right"), step("jump right")], frames: 160,
    end: { x: 520, feet: 368 }, path: [] };
  assert.equal(compoundText("Jump right → (287,368), 55f · safe", chain),
    "Jump right → (287,368), 55f · safe · then run right ×2, jump right → ends at (520,368) after 160f in all");
  assert.equal(compoundText("Run right → (2571,416), 36f", { ...chain, steps: chain.steps.slice(0, 2), cleared: true }),
    "Run right → (2571,416), 36f · then run right → clears the stage");
});

test("compound moves play out exactly as offered, and halve the decisions of World 1-1", needsGame, async () => {
  const { playCampaign } = await import("../lib/campaign/play.ts");
  const { openCompoundCourse } = await import("../lib/course/compound-course.ts");
  const { numberedCourseMenu } = await import("../lib/course/course-menu.ts");
  const work = mkdtempSync(join(tmpdir(), "compound-"));
  let decisions = 0, moves = 0, compound = 0, frames = 0;
  try {
    const played = await playCampaign({
      work, world: 1, maxVisits: 1,
      chooseMap: async (turn) => turn.view.options[0].id,
      async playStage({ stage, live, probe, topology, dir }) {
        mkdirSync(dir, { recursive: true });
        const session = await openCompoundCourse(live, probe, stage, { attempts: 1, samples: 8, budget: 24, searchMs: 1000, topology },
          { work: dir, targetFrames: 120, chains: 2 });
        try {
          while (!session.finished && decisions < 60) {
            const view = await session.view();
            const menu = numberedCourseMenu(view, 1);
            const id = menu.ids[(menu.suggested ?? 1) - 1], chain: Chain | undefined = view.compound.get(id);
            // Only the first two options are played ahead.
            assert.ok(view.compound.size <= 2);
            if (chain) assert.match(menu.orders[menu.ids.indexOf(id) + 1], / · then .+ → (ends at|clears the stage)/);
            const row = await session.takeTurn(id, view, { selectedNumber: menu.ids.indexOf(id) + 1 });
            decisions++;
            frames += row.frames;
            if (chain) {
              compound++;
              assert.equal(row.chained, chain.steps.length, "every move of the chain was played");
              assert.equal(row.frames, chain.frames);
              if (!chain.cleared) assert.deepEqual([row.to.x, row.to.feet], [chain.end.x, chain.end.feet]);
            }
          }
          moves = session.history.length;
          assert.equal(session.decisions(), decisions);
          return { won: session.won, outcome: session.outcome, decisions };
        } finally {
          session.close?.();
        }
      },
    });
    assert.deepEqual(played.visits.map((visit) => [visit.stage.id, visit.won]), [["1-1", true]]);
    assert.ok(compound >= decisions / 2, `${compound} of ${decisions} decisions were compound`);
    assert.ok(moves >= decisions * 2, `${moves} moves in ${decisions} decisions`);
    // At least two seconds of play per decision on average.
    assert.ok(frames / decisions >= 120, `${Math.round(frames / decisions)} frames per decision`);
  } finally {
    rmSync(work, { recursive: true, force: true });
  }
});
