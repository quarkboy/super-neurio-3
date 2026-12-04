import { createHash } from "node:crypto";

export function sha256Hex(...parts: Array<string | Uint8Array>): string {
  const h = createHash("sha256");
  for (const part of parts) h.update(part);
  return h.digest("hex");
}

export function stateDigest(packet: { ram: string; cart: string }): string {
  return sha256Hex(packet.ram, packet.cart);
}
