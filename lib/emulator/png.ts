// A small PNG reader and writer for sprite sheets: 8-bit RGB, RGBA or
// palette images, no interlacing.
import { crc32, deflateSync, inflateSync } from "node:zlib";

export function decodePng(file: Buffer) {
  let at = 8, width = 0, height = 0, type = 0, palette: Buffer | undefined, alpha: Buffer | undefined;
  const parts: Buffer[] = [];
  while (at < file.length) {
    const length = file.readUInt32BE(at), name = file.toString("latin1", at + 4, at + 8), body = file.subarray(at + 8, at + 8 + length);
    if (name === "IHDR") {
      width = body.readUInt32BE(0); height = body.readUInt32BE(4); type = body[9];
      if (body[8] !== 8 || body[12] || ![2, 3, 6].includes(type)) throw Error("Use an 8-bit RGB, RGBA or palette PNG without interlacing");
    }
    if (name === "PLTE") palette = body;
    if (name === "tRNS") alpha = body;
    if (name === "IDAT") parts.push(body);
    at += 12 + length;
  }
  const size = type === 6 ? 4 : type === 2 ? 3 : 1, stride = width * size;
  const raw = inflateSync(Buffer.concat(parts)), px = Buffer.alloc(height * stride);
  for (let y = 0; y < height; y++) {
    const filter = raw[y * (stride + 1)];
    for (let x = 0; x < stride; x++) {
      const a = x >= size ? px[y * stride + x - size] : 0, b = y ? px[(y - 1) * stride + x] : 0,
        c = x >= size && y ? px[(y - 1) * stride + x - size] : 0;
      const p = a + b - c, pa = Math.abs(p - a), pb = Math.abs(p - b), pc = Math.abs(p - c);
      px[y * stride + x] = (raw[y * (stride + 1) + 1 + x] +
        [0, a, b, (a + b) >> 1, pa <= pb && pa <= pc ? a : pb <= pc ? b : c][filter]) & 255;
    }
  }
  const data = Buffer.alloc(width * height * 4);
  for (let i = 0; i < width * height; i++) {
    if (type === 6) px.copy(data, i * 4, i * 4, i * 4 + 4);
    else if (type === 2) { px.copy(data, i * 4, i * 3, i * 3 + 3); data[i * 4 + 3] = 255; }
    else { palette!.copy(data, i * 4, px[i] * 3, px[i] * 3 + 3); data[i * 4 + 3] = alpha && px[i] < alpha.length ? alpha[px[i]] : 255; }
  }
  return { width, height, data };
}

export function encodePng(width: number, height: number, rgba: Buffer) {
  const raw = Buffer.alloc(height * (width * 4 + 1));
  for (let y = 0; y < height; y++) rgba.copy(raw, y * (width * 4 + 1) + 1, y * width * 4, (y + 1) * width * 4);
  const chunk = (name: string, body: Buffer) => {
    const out = Buffer.alloc(12 + body.length);
    out.writeUInt32BE(body.length, 0); out.write(name, 4, "latin1"); body.copy(out, 8);
    out.writeUInt32BE(crc32(out.subarray(4, 8 + body.length)) >>> 0, 8 + body.length);
    return out;
  };
  const header = Buffer.alloc(13);
  header.writeUInt32BE(width, 0); header.writeUInt32BE(height, 4); header[8] = 8; header[9] = 6;
  return Buffer.concat([Buffer.from("89504e470d0a1a0a", "hex"), chunk("IHDR", header), chunk("IDAT", deflateSync(raw)), chunk("IEND", Buffer.alloc(0))]);
}
