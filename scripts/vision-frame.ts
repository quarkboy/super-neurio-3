import assert from "node:assert/strict";
import jpeg from "jpeg-js";

// Enlarge 256x240 to 512x480 without adding scene information. Mirroring is
// reserved for the separate visual-grounding check.
export function screenJpeg(base64, mirror = false) {
  const { width, height, data } = jpeg.decode(Buffer.from(base64, "base64"), {
    useTArray: true,
  });
  assert.equal(width, 256);
  assert.equal(height, 240);
  const rgba = Buffer.alloc(width * height * 16);
  for (let y = 0; y < 2 * height; y++)
    for (let x = 0; x < 2 * width; x++) {
      const sx = mirror ? width - 1 - (x >> 1) : x >> 1;
      const src = ((y >> 1) * width + sx) * 4;
      rgba.set(data.subarray(src, src + 4), (y * 2 * width + x) * 4);
    }
  return jpeg.encode({ width: width * 2, height: height * 2, data: rgba }, 90)
    .data;
}
