import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { copyFileSync, mkdirSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import { openEncounterHost } from "./encounter-host.ts";
import { evidence } from "./fixtures.ts";
import { pyramidPanelCleared, pyramidResult } from "./pyramid-result.ts";
import { openVideoRecorder } from "../service/video-recorder.ts";

// The verifier only loads the entrance. All subsequent commands advance real
// frames, including the card animation and the return of map control.
export async function verifyPyramid(route, videoPath?: string) {
  const dir = mkdtempSync(join(tmpdir(), "verify-pyramid-"));
  const host = await openEncounterHost(dir);
  const video = videoPath ? openVideoRecorder(videoPath) : null;
  const hash = p => createHash("sha256").update(p.ram).update(p.cart).digest("hex");
  try {
    mkdirSync(join(dir, "run"), { recursive: true });
    copyFileSync("states/world2-pyramid.state", join(dir, "run/practice.state"));
    let packet = await host.next({ op: "load", slot: "practice" });
    assert.equal(hash(packet), route.startHash, "Pyramid entrance mismatch");
    const entrance = { ...evidence(packet), panelCleared: pyramidPanelCleared(packet) };
    assert.ok(entrance.world === 2 && !entrance.panelCleared && !entrance.firstCard);
    let frame = 0, awardedCard = 0, awardFrame = 0;
    const step = async (mask: number) => {
      packet = await host.next({ op: "step", mask, frames: 1, preview: Boolean(video) });
      frame++;
      const raw = evidence(packet);
      assert.ok(!raw.dying && raw.lives >= entrance.lives, `Death on frame ${frame}`);
      if (!awardFrame && raw.tileset && (raw.endCardFlag & 0x80) && [1, 2, 3].includes(raw.firstCard)) {
        awardFrame = frame;
        awardedCard = raw.firstCard;
      }
      if (video) await video.writeBase64(packet.image);
      return raw;
    };
    for (const [mask, frames] of route.steps) {
      assert.ok(Number.isInteger(mask) && mask >= 0 && mask <= 255);
      assert.ok(Number.isSafeInteger(frames) && frames > 0);
      for (let n = 0; n < frames; n++) await step(mask);
    }
    for (let n = 0; n < 1200; n++) {
      const raw = evidence(packet);
      if (pyramidResult(packet, raw, entrance, awardedCard)) {
        return { awardFrame, awardedCard, clearFrame: frame, lives: raw.lives, endHash: hash(packet) };
      }
      if (!raw.tileset && raw.renderer === 0xc0 && raw.mapOperation === 13 && !raw.mapTravel) {
        throw Error(`Unverified map return at ${frame}: ${JSON.stringify({raw, awardedCard, panel: pyramidPanelCleared(packet), mapPage: Buffer.from(packet.ram, "base64")[0x77]})}`);
      }
      await step(0);
    }
    throw Error(`No verified map return by frame ${frame}`);
  } finally {
    host.close();
    rmSync(dir, { recursive: true, force: true });
    if (video) await video.close();
  }
}

if (process.argv[1] && pathToFileURL(process.argv[1]).href === import.meta.url) {
  const route = JSON.parse(readFileSync(process.argv[2] ?? "tests/data/pyramid-clear.json", "utf8"));
  console.log(JSON.stringify(await verifyPyramid(route, process.argv[3]), null, 2));
}
