import { randomUUID } from "node:crypto";
import { existsSync, mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { gunzipSync, gzipSync } from "node:zlib";
import { cart, RAM, ram } from "../smb3/memory.ts";
import { payloadHash } from "../smb3/smb3.ts";
import { position } from "../smb3/state.ts";
import {
  buildSectors,
  type Point,
  sectorVersion,
  tileMaterials,
  withPerches,
} from "./platform-sectors.ts";
import { fixedRoom } from "./room-state.ts";
import {
  type Atlas,
  directionalLifts,
  type Layout,
  muncherCells,
  pairVerticalPipes,
  selector,
  stationaryEnemies,
  withMunchers,
} from "./sector-extract.ts";
import { hasDoorFooting, stageTile } from "./stage-routes.ts";

const folder = () => resolve("run", "course-sectors", `v${sectorVersion}-${payloadHash}`);
const file = (stage: string) => join(folder(), `${stage}.json.gz`);

export function readSectors(stage: string): Atlas | null {
  if (!existsSync(file(stage))) return null;
  const data = JSON.parse(gunzipSync(readFileSync(file(stage))).toString());
  if (data.version !== sectorVersion || data.rom !== payloadHash || data.stage !== stage)
    throw Error("Mismatched sector cache");
  return data;
}

// Enumerate fixed layout pointers using the retail decoder, on a private
// entrance snapshot. Neither NPC positions nor the player's choices enter
// the cache. A junction is resolved at its own source screen.
export async function prepareSectors(stage: string, host, entrance): Promise<Atlas> {
  const existing = readSectors(stage);
  if (existing) return existing;
  const layouts: Layout[] = [];
  const pending = [];
  const ids = new Map<string, number>();
  function insert(p, path) {
    const room = fixedRoom(p);
    const r = ram(p);
    const c = cart(p);
    const cols = room.width / 16;
    const rows = room.verticalRows || 27;
    const vertical = !!room.verticalRows;
    const tiles = tileMaterials(c, cols, rows, vertical, r[RAM.TILESET], stationaryEnemies(c, cols));
    const portals = room.portals.map(({ dormant, ...t }) => ({
      ...t,
      usable: !t.hidden && hasDoorFooting(t, c, vertical),
    }));
    let pswitch: { x: number; y: number } | undefined;
    for (let col = 0; col < cols && !pswitch; col++)
      for (let row = 1; row < rows; row++)
        if (stageTile(c, col, row, vertical) === 0x70) {
          pswitch = { x: col * 16 + 8, y: row * 16 };
          break;
        }
    const qblocks = [];
    for (let col = 0; col < cols; col++)
      for (let row = 0; row < rows; row++) {
        const t = stageTile(c, col, row, vertical);
        // 0x63 is the ? block that holds a single coin.
        if (t !== undefined && t >= 0x60 && t <= 0x65 && t !== 0x63)
          qblocks.push({ x: col * 16 + 8, y: row * 16 });
      }
    for (let i = 0x1b41; i + 2 < 0x1bd0 && c[i] !== 255; i += 3)
      if (c[i] === 0x98 || c[i] === 0x9a)
        qblocks.push({ x: c[i + 1] * 16 + 16, y: (c[i + 2] & 31) * 16, giant: true });
    const carriers: Point[] = [];
    for (let i = 0x1b41; i + 2 < 0x1bd0 && c[i] !== 255; i += 3)
      if ([0x6c, 0x6d, 0x70].includes(c[i]))
        carriers.push({ x: c[i + 1] * 16 + 8, feet: (c[i + 2] & 31) * 16 + 16 });
    const boss = room.landmarks.find((t) => ["Boom Boom", "Koopaling", "Bowser"].includes(t.name));
    const key = JSON.stringify([
      room.key,
      tiles,
      portals,
      room.landmarks,
      c.subarray(0x1f54, 0x1f74).toString("hex"),
    ]);
    if (ids.has(key)) return ids.get(key);
    const id = layouts.length;
    ids.set(key, id);
    // Horizontal layouts encode straight transit pipes with the same mouth
    // tile at each end and a contiguous vertical pipe body between them.
    if (!vertical)
      for (const t of portals.filter((t) => t.name === "transit pipe")) {
        const col = (t.x >> 4) - 1;
        for (const direction of [-1, 1]) {
          let row = (t.y >> 4) + direction;
          while (
            row >= 0 &&
            row < rows &&
            stageTile(c, col, row) === 0xba &&
            stageTile(c, col + 1, row) === 0xbb
          )
            row += direction;
          const other = portals.find(
            (u) => u.name === t.name && u.x === t.x && u.y === row * 16,
          );
          if (other) {
            t.dest = id;
            t.arrival = {
              x: other.x,
              feet: other.y + (direction > 0 ? 32 : 0),
            };
            break;
          }
        }
      }
    if (vertical) pairVerticalPipes(c, cols, rows, portals, id, tiles);
    const card = room.landmarks.find((t) => t.name === "goal card");
    layouts.push({
      key: room.key,
      selector: selector(c),
      vertical,
      graph: withMunchers(
        buildSectors(
          cols,
          rows,
          vertical ? tiles : withPerches(tiles, cols, rows, portals),
          vertical,
          directionalLifts(c, cols, rows, vertical),
        ),
        muncherCells(c, cols, rows, vertical, r[RAM.TILESET]),
      ),
      portals,
      ...(card ? { card: { x: card.x, feet: card.y } } : {}),
      ...(boss ? { boss: { x: boss.x, feet: boss.y + 8 } } : {}),
      ...(pswitch ? { pswitch } : {}),
      ...(qblocks.length ? { qblocks } : {}),
      ...(carriers.length ? { carriers } : {}),
    });
    pending.push({ id, path, doorLinks: r[0x375] !== 0 });
    return id;
  }
  insert(entrance, []);
  for (let n = 0; n < pending.length; n++) {
    const { id, path, doorLinks } = pending[n];
    for (const portal of layouts[id].portals) {
      if (!portal.junction) continue;
      const nextPath = [...path, { x: portal.x, y: portal.y, junction: portal.junction }];
      let { rooms } = await host.next({
        op: "linked_layout",
        path: nextPath,
      });
      // The forced junction refuses some doors that open in play. Walk
      // through those the way the player does.
      let walked = false;
      if (!rooms.length && portal.name === "door") {
        nextPath[nextPath.length - 1] = { ...nextPath.at(-1)!, door: true };
        ({ rooms } = await host.next({ op: "linked_layout", path: nextPath }));
        walked = rooms.length > 0;
      }
      if (!rooms.length) continue;
      portal.dest = insert(rooms[0], nextPath);
      // A level with no junction table swaps to its other layout and leaves
      // Mario where he stood, at the foot of the door. The loader alone
      // reports a placeholder position for those.
      const { x, feet } =
        portal.name === "door" && !doorLinks && !walked
          ? { x: portal.x, feet: portal.y + 16 }
          : position(rooms[0]);
      portal.arrival = { x, feet };
    }
  }
  const data = { version: sectorVersion, rom: payloadHash, stage, layouts };
  mkdirSync(folder(), { recursive: true });
  const temp = `${file(stage)}.${randomUUID()}.tmp`;
  try {
    writeFileSync(temp, gzipSync(JSON.stringify(data)));
    renameSync(temp, file(stage));
  } finally {
    rmSync(temp, { force: true });
  }
  return data;
}
