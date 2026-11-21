import assert from "node:assert/strict";
import test from "node:test";
import jpeg from "jpeg-js";
import { batch, step } from "../scripts/batch.ts";
import { fixtures } from "../scripts/fixtures.ts";
import { describe, gapOnFrame, observe } from "../service/smb3.ts";

// Labels from the 1-1 recording. The banks start at world Y=400 and 416.
// At screen rows 179..190 both banks are textured and the pit shows bright sky.
// This oracle reads only the JPEG. It does not use the decoder or scroll registers.
function visibleBanks(image) {
  const { data, width } = jpeg.decode(Buffer.from(image, "base64"));
  let start = 0,
    longest = 0,
    banks;
  for (let x = 8; x <= width; x++) {
    let brightness = 0;
    if (x < width) {
      for (let y = 179; y <= 190; y++) {
        const i = 4 * (y * width + x);
        brightness += data[i] + data[i + 1] + data[i + 2];
      }
    }
    if (brightness > 12 * 505) {
      if (!start) start = x;
    } else if (start) {
      if (x - start > longest) {
        longest = x - start;
        banks = { left: start - 1, right: x };
      }
      start = 0;
    }
  }
  return banks;
}

test("1-1 gap description and both overlay markers match the scrolling replay", async () => {
  const approach = fixtures["cross-gap"].prefix.map(([mask, n]) =>
    step(mask, n),
  );
  // Frozen applied inputs from the successful replay, independent of future policy choices.
  const masks = [
    [130, 13],
    [131, 18],
    [130, 10],
    [0, 28],
  ];
  const commands = [
    { op: "load", slot: "world1" },
    ...approach,
    ...masks.flatMap(([mask, n]) =>
      Array.from({ length: n }, () => step(mask, 1)),
    ),
    { op: "quit" },
  ];
  let checked = 0;
  await batch(commands, (packet, state) => {
    if (packet.frame < 396) return;
    const label = "timeline " + packet.timeline + ", frame " + packet.frame;
    assert.equal(packet.frame, 396 + checked++, label);
    const ram = Buffer.from(packet.ram, "base64");
    const center = ram[0x90] + 256 * ram[0x75] + 8;
    const leftDx = 1088 - center,
      rightDx = 1152 - center;
    assert.deepEqual(
      state.floorGap,
      { widthTiles: 4, leftDx, rightDx, leftY: 400, rightY: 416 },
      label,
    );
    const direction = (dx) =>
      dx === 0
        ? "at Mario's center"
        : Math.abs(dx) +
          " px " +
          (dx < 0 ? "left" : "right") +
          " of Mario's center";
    const expected = `Floor gap 4 tiles wide. Its left edge is ${direction(leftDx)}. Its right edge is ${direction(rightDx)}, 16 px lower than the left bank.`;
    assert.ok(
      describe(state).includes(expected),
      label + ": " + describe(state),
    );
    const edges = gapOnFrame(packet, state);
    const pixels = visibleBanks(packet.image);
    assert.ok(pixels, label + ": missing pit in image");
    for (const side of ["left", "right"])
      assert.ok(
        Math.abs(edges[side] - pixels[side]) <= 1,
        `${label}: ${side} marker ${edges[side]}, pixel label ${pixels[side]}`,
      );
    assert.deepEqual([edges.leftY, edges.rightY], [161, 177], label);
    if (packet.frame === 396) {
      // Fill one of the four empty columns with the adjoining landing bank.
      // The reported opening must narrow on the very same frame.
      const cart = Buffer.from(packet.cart, "base64");
      const bottom = 4 * 432 + 26 * 16;
      cart[bottom + 7] = cart[bottom + 8];
      const narrower = observe({ ...packet, cart: cart.toString("base64") });
      assert.deepEqual(narrower.floorGap, {
        ...state.floorGap,
        widthTiles: 3,
        rightDx: rightDx - 16,
      });
      // Unsupported layouts must not inherit the plains interpretation.
      ram[0x3ef] = 1;
      assert.equal(
        observe({ ...packet, ram: ram.toString("base64") }).floorGap,
        undefined,
      );
    }
  });
  assert.equal(checked, 70);
});
