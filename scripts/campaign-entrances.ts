import assert from "node:assert/strict";
import { copyFileSync, mkdirSync, mkdtempSync, rmSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { stages, type Stage } from "./campaign-stages.ts";
import { openEncounterHost } from "./encounter-host.ts";
import { evidence } from "./fixtures.ts";

export const step = (host, mask: number, frames: number) => host.next({ op: "step", mask, frames, preview: false });
// Castle dialogue can have the same renderer and tileset as a playable
// fortress. Wait for the actual airship boarding sequence and deck handoff.
export async function boardAirship(packet, advance, stride = 1) {
  let boarded = false;
  for (let n = 0; n <= 2400; n += stride) {
    const raw = evidence(packet);
    if (raw.tileset === 10 && raw.renderer === 0xa0) boarded = true;
    if (boarded && raw.tileset === 10 && raw.renderer === 0xc0) return packet;
    packet = await advance(!boarded && n % 40 === 0 ? 1 : 0, stride);
  }
  throw Error("Airship did not finish boarding");
}

// The deck renderer starts while Mario is still boarding. Compare physical
// responses on emulator forks before opening a menu on the live game.
export async function awaitAirshipControl(host, packet, advance) {
  for (let n=0; n<300; n+=2) {
    const raw = evidence(packet);
    if (raw.tileset===10 && raw.renderer===0xc0 && !raw.halt && !raw.dying) {
      const {forecasts} = await host.next({op:"probe_course", moves:[0,130,66].map(mask=>({
        masks:[mask,mask],rng_samples:1,jump:false,skip_onward:true,
      }))});
      const motion = f => {
        const r = Buffer.from(f.ram,"base64");
        return [r[0x75], r[0x90], r[0xbd]].join("/");
      };
      if (forecasts.slice(1).some(f=>motion(f)!==motion(forecasts[0]))) return packet;
    }
    packet=await advance();
    packet=await advance();
  }
  throw Error("Airship deck did not accept steering after boarding");
}
export async function prepareEntrances(out: string, selected: Stage[] = stages) {
  const dir = mkdtempSync(join(tmpdir(), "campaign-map-"));
  const host = await openEncounterHost(dir);
  const errors = new Map<string, string>();
  try {
    mkdirSync(join(out, "entrances"), { recursive: true });
    for (const [mask, frames] of [[0, 120], [8, 2], [0, 35], [8, 2], [0, 52]])
      await step(host, mask, frames);
    await host.next({ op: "save", slot: "practice" });
    for (const world of new Set(selected.map(s => s.world))) {
      await host.next({ op: "load", slot: "practice" });
      await host.next({ op: "title_world_fixture", world });
      const map = evidence(await step(host, 0, 380));
      assert.ok(map.world === world && !map.tileset && map.mapOperation === 13 && !map.mapTravel);
      await host.next({ op: "save", slot: "world1" });
      for (const s of selected.filter(s => s.world === world)) {
        try {
          await host.next({ op: "load", slot: "world1" });
          const x = (s.col % 16) * 16, page = s.col >> 4;
          const bonus = s.object && [9, 10, 11].includes(s.object) ? s.object : undefined;
          await host.next({ op: "campaign_map_fixture", x, x_hi: page, y: s.y, bonus,
            align_camera: s.slot !== undefined && page > 0 });
          let p = await step(host, 0, 4);
          const r = Buffer.from(p.ram, "base64"), cart = Buffer.from(p.cart, "base64");
          assert.deepEqual([r[0x79], r[0x77], r[0x75], r[0xe5]], [x, page, s.y, s.tile], "Map panel identity");
          if (s.slot !== undefined) {
            assert.deepEqual([cart[0x1f15+s.slot], cart[0x1ef9+s.slot], cart[0x1f07+s.slot], cart[0x1eeb+s.slot]],
              [s.object, x, page, s.y], "Map encounter identity");
          }
          await step(host, 1, 3);
          p = await step(host, 0, 80);
          // Placing Mario near a screen edge can start a native map pan.
          // The game ignores A until it finishes.
          for (let retry = 0; retry < 12 && !evidence(p).tileset && evidence(p).mapOperation === 13; retry++) {
            await step(host, 1, 3);
            p = await step(host, 0, 80);
          }
          for (let n = 0; n < 600 && !evidence(p).tileset && evidence(p).mapOperation !== 13; n += 4)
            p = await step(host, 0, 4);
          for (let n = 0; n < 120 && evidence(p).tileset && !evidence(p).renderer; n += 2)
            p = await step(host, 0, 2);
          if (s.tile === 0xc9) {
            p = await boardAirship(p, (mask, frames)=>step(host,mask,frames), 10);
          }
          const raw = evidence(p), c = Buffer.from(p.cart, "base64");
          const allowed = s.id.includes("spade") ? [15, 16] : [s.tile === 0xc9 ? 10 : s.tileset];
          assert.ok(allowed.includes(raw.tileset), "Expected tileset " + allowed + ", got " + raw.tileset);
          assert.deepEqual([raw.world, c[0x197a], c[0x1978], c[0x1976], raw.dying, raw.lives],
            [world, x, page, s.y, 0, map.lives], "Course entrance identity");
          // The title snapshot remains in practice. Save this entrance over the map
          // slot, export it, then restore the map slot for the next independent trial.
          copyFileSync(join(dir, "run/world1.state"), join(dir, "map.state"));
          try {
            await host.next({ op: "save", slot: "world1" });
            copyFileSync(join(dir, "run/world1.state"), join(out, "entrances", s.id + ".state"));
          } finally { copyFileSync(join(dir, "map.state"), join(dir, "run/world1.state")); }
        } catch (e) { errors.set(s.id, e.message); }
      }
    }
    return errors;
  } finally {
    host.close();
    rmSync(dir, { recursive: true, force: true });
  }
}
