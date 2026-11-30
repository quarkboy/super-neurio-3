import assert from "node:assert/strict";
import { copyFileSync, mkdirSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { prepareEntrances } from "../scripts/campaign-entrances.ts";
import { stages } from "../scripts/campaign-stages.ts";
import { openEncounterHost } from "../scripts/encounter-host.ts";
import { position } from "../service/course-motor.ts";

test("prediction clocks skip VBlank waits and PPU dots only on speculative forks", async () => {
  const dir = mkdtempSync(join(tmpdir(), "vblank-forks-"));
  const stage = stages.find((s) => s.id === "2-pyramid")!;
  const hosts = [];
  // This test measures the exact emulator's prediction clocks, not the logic core.
  const logicCore = process.env.NES_PREDICTION_LOGIC_CORE;
  process.env.NES_PREDICTION_LOGIC_CORE = "0";
  try {
    assert.equal((await prepareEntrances(dir, [stage])).size, 0);
    for (const mode of ["exact", "vblank", "event-ppu", "deferred"]) {
      const path = join(dir, mode);
      mkdirSync(join(path, "run"), { recursive: true });
      copyFileSync(
        join(dir, "entrances", stage.id + ".state"),
        join(path, "run/world1.state"),
      );
      const host = await openEncounterHost(
        path,
        null,
        mode !== "exact",
        mode === "deferred" ? "deferred" : mode === "event-ppu",
      );
      hosts.push(host);
      await host.next({ op: "load", slot: "world1" });
    }
    const command = {
      op: "probe_course",
      profile: true,
      share_prefixes: true,
      moves: [
        {
          masks: Array(12).fill(130),
          jump: false,
          rng_samples: 1,
          scroll_window: true,
        },
        {
          masks: [
            ...Array(8).fill(130),
            ...Array(24).fill(131),
            ...Array(60).fill(0),
          ],
          jump: true,
          rng_samples: 1,
          scroll_window: true,
        },
      ],
    };
    const [exact, fast, event, deferred] = await Promise.all(
      hosts.map((h) => h.next(command)),
    );
    assert.equal(exact.profile.skipped_scanlines, 0);
    assert.ok(fast.profile.skipped_scanlines > 0);
    assert.equal(exact.profile.skipped_ppu_dots, 0);
    assert.equal(fast.profile.skipped_ppu_dots, 0);
    assert.ok(event.profile.skipped_scanlines > 0);
    assert.ok(event.profile.skipped_ppu_dots > 0);
    assert.equal(deferred.profile.skipped_ppu_dots, event.profile.skipped_ppu_dots);
    assert.deepEqual(deferred.forecasts, event.forecasts);
    for (const [i, f] of exact.forecasts.entries()) {
      for (const forecast of [fast.forecasts[i], event.forecasts[i]]) {
        assert.deepEqual(position(forecast), position(f));
        assert.deepEqual(forecast.path, f.path);
        assert.equal(forecast.frames, f.frames);
        assert.equal(forecast.neutral_death, f.neutral_death);
        assert.equal(forecast.neutral_damage, f.neutral_damage);
      }
    }
    for (const op of [
      { op: "step", frames: 96, mask: 130, preview: false },
      { op: "load", slot: "world1" },
    ]) {
      const [a, ...forks] = await Promise.all(hosts.map((h) => h.next(op)));
      for (const b of forks) {
        assert.equal(b.ram, a.ram);
        assert.equal(b.cart, a.cart);
      }
    }
  } finally {
    if (logicCore === undefined) delete process.env.NES_PREDICTION_LOGIC_CORE;
    else process.env.NES_PREDICTION_LOGIC_CORE = logicCore;
    for (const h of hosts) h.close();
    rmSync(dir, { recursive: true, force: true });
  }
});
