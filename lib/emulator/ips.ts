// IPS, the usual format for ROM patches: "PATCH", then records of a 3-byte
// offset, a 2-byte length and that many bytes (length 0: a 2-byte run length
// and one byte to repeat), then "EOF". Offsets count from the start of the
// ROM file, header included.

export function applyIps(rom: Buffer, patch: Buffer) {
  if (patch.toString("latin1", 0, 5) !== "PATCH") throw Error("Not an IPS patch");
  let out = Buffer.from(rom), at = 5;
  const room = (end: number) => { if (end > out.length) out = Buffer.concat([out, Buffer.alloc(end - out.length)]); };
  for (;;) {
    if (at + 3 > patch.length) throw Error("IPS patch ends without EOF");
    if (patch.toString("latin1", at, at + 3) === "EOF") return out;
    const offset = patch.readUIntBE(at, 3), length = patch.readUInt16BE(at + 3);
    at += 5;
    if (length) {
      room(offset + length);
      patch.copy(out, offset, at, at + length);
      at += length;
    } else {
      const run = patch.readUInt16BE(at);
      room(offset + run);
      out.fill(patch[at + 2], offset, offset + run);
      at += 3;
    }
  }
}

/** The records of a patch, in order, with runs written out. */
export function readIps(patch: Buffer) {
  if (patch.toString("latin1", 0, 5) !== "PATCH") throw Error("Not an IPS patch");
  const records: { offset: number; data: Buffer }[] = [];
  for (let at = 5; ; ) {
    if (at + 3 > patch.length) throw Error("IPS patch ends without EOF");
    if (patch.toString("latin1", at, at + 3) === "EOF") return records;
    const offset = patch.readUIntBE(at, 3), length = patch.readUInt16BE(at + 3);
    at += 5;
    if (length) {
      records.push({ offset, data: Buffer.from(patch.subarray(at, at + length)) });
      at += length;
    } else {
      records.push({ offset, data: Buffer.alloc(patch.readUInt16BE(at), patch[at + 2]) });
      at += 3;
    }
  }
}

/** A patch that writes each piece of data at its offset in the ROM file. */
export function makeIps(records: { offset: number; data: Buffer }[]) {
  const parts: Buffer[] = [Buffer.from("PATCH", "latin1")];
  for (const { offset, data } of records) {
    // An offset that spells "EOF" would end the patch early, and a record holds at most 65535 bytes.
    if (offset === 0x454f46 || data.length === 0 || data.length > 0xffff || offset + data.length > 0xffffff)
      throw Error("Record cannot be written as IPS");
    const head = Buffer.alloc(5);
    head.writeUIntBE(offset, 0, 3); head.writeUInt16BE(data.length, 3);
    parts.push(head, data);
  }
  parts.push(Buffer.from("EOF", "latin1"));
  return Buffer.concat(parts as Uint8Array[]);
}
