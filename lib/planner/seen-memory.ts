import { cart, type Packet, RAM, ram } from "../smb3/memory.ts";
import { actorName } from "../smb3/smb3.ts";
import { position, roomKey } from "../smb3/state.ts";
import { traversalMouth } from "./room-state.ts";
import { EntranceMemory, type StageTarget, stageTile } from "./stage-routes.ts";

type ActorSighting = {
  slot?: number;
  id?: number;
  spawn?: number;
  name: string;
  shellSource: boolean;
  firstX: number;
  firstFeet: number;
  x: number;
  feet: number;
  visible: boolean;
  stunned: boolean;
  available: boolean;
  checkingOrigin: boolean;
  searchedOrigin: boolean;
};

const insideView = (x: number, feet: number, pos, margin: number) =>
  x >= pos.camera + margin &&
  x < pos.camera + 256 - margin &&
  feet >= pos.cameraY + margin &&
  feet < pos.cameraY + 240;

export class SeenMemory {
  roomFacts = new Map<string, Set<string>>();
  roomEntry = 0;
  entrances = new EntranceMemory();
  private actorRooms = new Map<string, Map<string, ActorSighting>>();
  private activeActorRoom: string | null = null;
  private leaveActorRoom() {
    if (this.activeActorRoom === null) return;
    // Keep the actual last sighting. After a reload the first encounter
    // area is a better place to search than the end of the old patrol.
    for (const actor of this.knownActors(this.activeActorRoom)) {
      actor.visible = false;
      actor.stunned = false;
      actor.available = false;
      actor.checkingOrigin = false;
      actor.searchedOrigin = false;
    }
    this.activeActorRoom = null;
  }
  beginLife() {
    this.leaveActorRoom();
    this.resetTraversal();
    this.entrances.beginLife();
  }
  knownActors(key: string) {
    return [...(this.actorRooms.get(key)?.values() ?? [])];
  }
  private observeActors(key: string, r: Buffer, pos) {
    if (!r[RAM.TILESET] || r[RAM.PLAYER_DYING] || r[RAM.LEVEL_JUNCTION] || r[RAM.PIPE_STATE])
      return;
    if (this.activeActorRoom !== key) this.leaveActorRoom();
    let room = this.actorRooms.get(key);
    if (!room) {
      room = new Map();
      this.actorRooms.set(key, room);
    }
    for (const actor of room.values()) {
      actor.visible = false;
      actor.stunned = false;
    }
    this.activeActorRoom = key;
    for (let i = 0; i < 8; i++) {
      const state = r[RAM.OBJ_STATE + i];
      if (state < 2) continue;
      const x = r[RAM.OBJ_X_LO + i] + 256 * r[RAM.OBJ_X_HI + i] + 8;
      const feet = r[RAM.OBJ_Y_LO + i] + 256 * r.readInt8(RAM.OBJ_Y_HI + i) + 16;
      if (
        x < pos.camera ||
        x >= pos.camera + 256 ||
        feet <= pos.cameraY ||
        feet - 16 >= pos.cameraY + 240
      )
        continue;
      const id = r[RAM.OBJ_ID + i];
      const spawn = r[RAM.OBJ_SPAWN + i];
      // Generated actors lack a level-object index. Keep their sightings local.
      const identity =
        spawn === 0xff ? [id, spawn, i, x >> 7, feet >> 6].join("/") : `${id}/${spawn}`;
      let actor = room.get(identity);
      if (state !== 2 && state !== 3) {
        if (actor) actor.available = false;
        continue;
      }
      if (!actor) {
        actor = {
          name: actorName(id),
          shellSource: i < 5 && [0x6c, 0x6d, 0x70].includes(id),
          firstX: x,
          firstFeet: feet,
          x,
          feet,
          visible: true,
          stunned: false,
          available: true,
          checkingOrigin: false,
          searchedOrigin: false,
        };
        room.set(identity, actor);
      }
      Object.assign(actor, {
        slot: i,
        id,
        spawn,
        x,
        feet,
        visible: true,
        stunned: state === 3,
        available: true,
        checkingOrigin: false,
        searchedOrigin: false,
      });
    }
    for (const actor of room.values()) {
      if (!actor.visible && insideView(actor.x, actor.feet, pos, 16)) actor.available = false;
      if (actor.checkingOrigin && insideView(actor.firstX, actor.firstFeet, pos, 16)) {
        actor.checkingOrigin = false;
        actor.searchedOrigin = true;
      }
    }
  }
  shellSources(key: string, pos) {
    return this.knownActors(key)
      .filter((a) => a.shellSource)
      .flatMap((actor) => {
        if (actor.available) return [{ ...actor, sighting: actor, atOrigin: false }];
        // A walking enemy can leave the last spot. Check the area where it was
        // first encountered once before ruling that source out for this visit.
        if (actor.searchedOrigin || insideView(actor.firstX, actor.firstFeet, pos, 16)) return [];
        return [{ ...actor, x: actor.firstX, feet: actor.firstFeet, sighting: actor, atOrigin: true }];
      });
  }
  private previousPacket: Packet | null = null;
  private departure: { room: string; entrance: StageTarget } | null = null;
  resetTraversal() {
    this.previousPacket = null;
    this.departure = null;
    this.entrances.clearArrival();
  }
  private observeTraversal(packet: Packet, r: Buffer, key: string, pos) {
    if (!r[RAM.TILESET] || r[RAM.PLAYER_DYING]) {
      this.resetTraversal();
      return;
    }
    if (this.previousPacket === packet) return;
    const previous = this.previousPacket;
    this.previousPacket = packet;
    if (!previous) return;
    const moving = r[RAM.LEVEL_JUNCTION] || r[RAM.PIPE_STATE];
    if (this.departure) {
      if (moving) return;
      // Through a door into a vertical room, the game clears the junction
      // about twenty frames before it stands Mario at the door. Until then his
      // coordinates are left over from the room before, and the arrival would
      // be recorded where no door is. A vertical room is one screen wide, so
      // a screen number other than zero is the sign of it.
      if (r[RAM.LEVEL_VERT_FLAG] && r[RAM.PLAYER_X_HI]) return;
      const { room, entrance } = this.departure;
      if (
        key !== room ||
        Math.abs(pos.x - entrance.x) > 24 ||
        Math.abs(pos.feet - entrance.y) > 48
      ) {
        this.roomEntry++;
        this.entrances.record(
          room,
          entrance,
          { room: key, x: pos.x, feet: pos.feet },
          traversalMouth(packet, r, pos),
        );
      }
      this.departure = null;
      return;
    }
    if (!moving) return;
    const before = ram(previous);
    if (before[RAM.LEVEL_JUNCTION] || before[RAM.PIPE_STATE]) return;
    const nearest = traversalMouth(previous, before, position(previous));
    this.entrances.clearArrival();
    if (nearest) this.departure = { room: roomKey(previous), entrance: nearest };
  }
  rooms = new Map();
  landmarks = new Map();
  deadEnds = new Map();
  observe(packet: Packet) {
    const key = roomKey(packet);
    const pos = position(packet);
    const r = ram(packet);
    this.observeTraversal(packet, r, key, pos);
    // $0575: Mario is in water.
    if (r[RAM.TILESET] && !r[RAM.PLAYER_DYING] && !r[RAM.PIPE_STATE] && !r[RAM.LEVEL_JUNCTION] && pos.feet >= 8)
      this.entrances.markWater(key, pos.x, pos.feet,
        stageTile(cart(packet), pos.x >> 4, (pos.feet - 8) >> 4, !!r[RAM.LEVEL_VERT_FLAG]), !!r[0x575]);
    this.observeActors(key, r, pos);
    const left = Math.max(0, pos.camera);
    const right = pos.camera + 256;
    const prev = this.rooms.get(key);
    if (!prev) {
      this.rooms.set(key, { minX: left, maxX: right });
    } else {
      prev.minX = Math.min(prev.minX, left);
      prev.maxX = Math.max(prev.maxX, right);
    }
    return this.rooms.get(key);
  }
  recordDeadEnd(key: string, x: number, y: number) {
    let de = this.deadEnds.get(key);
    if (!de) {
      de = new Map();
      this.deadEnds.set(key, de);
    }
    const bx = Math.round(x / 32) * 32;
    const by = Math.round(y / 32) * 32;
    de.set(`${bx},${by}`, { x: bx, y: by });
  }
  knownDeadEnds(key: string) {
    const de = this.deadEnds.get(key);
    return de ? [...de.values()].sort((a, b) => a.x - b.x || a.y - b.y) : [];
  }
  recordWall(key: string, x: number, y: number) {
    let lm = this.landmarks.get(key);
    if (!lm) {
      lm = new Map();
      this.landmarks.set(key, lm);
    }
    const bx = Math.round(x / 16) * 16;
    const by = Math.round(y / 32) * 32;
    lm.set(`brick wall@${bx},${by}`, {
      name: "breakable brick wall",
      x: bx,
      y: by,
    });
  }
  pruneWallsInView(key: string, camera: number, currentWalls) {
    const lm = this.landmarks.get(key);
    if (!lm) return;
    for (const [k, item] of lm) {
      if (item.name !== "breakable brick wall") continue;
      if (item.x < camera + 16 || item.x > camera + 240) continue;
      const stillThere = currentWalls.some(
        (w) => Math.abs(w.x - item.x) <= 16 && Math.abs(w.y - item.y) <= 32,
      );
      if (!stillThere) lm.delete(k);
    }
  }
  recordQBlock(key: string, x: number, y: number) {
    let lm = this.landmarks.get(key);
    if (!lm) {
      lm = new Map();
      this.landmarks.set(key, lm);
    }
    const bx = Math.round(x / 16) * 16;
    const by = Math.round(y / 16) * 16;
    lm.set(`qblock@${bx},${by}`, {
      name: "unhit ? block",
      x: bx,
      y: by,
    });
  }
  pruneQBlocksInView(key: string, camera: number, currentQBlocks) {
    const lm = this.landmarks.get(key);
    if (!lm) return;
    for (const [k, item] of lm) {
      if (item.name !== "unhit ? block") continue;
      if (item.x < camera + 16 || item.x > camera + 240) continue;
      const stillThere = currentQBlocks.some(
        (q) => Math.abs(q.x - item.x) <= 16 && Math.abs(q.y - item.y) <= 16,
      );
      if (!stillThere) lm.delete(k);
    }
  }
  offscreenLandmarks(key: string, camera: number) {
    const statics = [...(this.landmarks.get(key)?.values() ?? [])]
      .filter((item) => item.x < camera - 16 || item.x > camera + 272)
      .sort((a, b) => a.x - b.x || (a.y ?? 0) - (b.y ?? 0));
    const enemies = this.knownActors(key)
      .filter((a) => !a.visible && (a.available || a.x < camera || a.x >= camera + 256))
      .sort(
        (a, b) =>
          Number(b.shellSource) - Number(a.shellSource) ||
          Math.abs(a.x - camera - 128) - Math.abs(b.x - camera - 128),
      )
      .map((a) => ({ name: a.name, x: a.x, y: a.feet }));
    return [...statics.slice(0, 5), ...enemies.slice(0, 3)].sort(
      (a, b) => a.x - b.x || (a.y ?? 0) - (b.y ?? 0),
    );
  }
  bounds(key: string) {
    return this.rooms.get(key) ?? null;
  }
  hasVisited(key: string) {
    return this.rooms.has(key);
  }
  knowsX(key: string, x: number) {
    const b = this.rooms.get(key);
    return b ? x >= b.minX && x <= b.maxX : false;
  }
  unseenDirection(key: string, path, end, pose) {
    const b = this.rooms.get(key);
    if (!b) return null;
    for (const [x] of path) {
      if (x > b.maxX) return "to the right";
      if (x < b.minX) return "to the left";
    }
    if (end.x > b.maxX) return "to the right";
    if (end.x < b.minX) return "to the left";
    if (end.feet < pose.cameraY - 16) return "above the screen";
    return null;
  }
  clipPath(key: string, path) {
    const b = this.rooms.get(key);
    if (!b || !path?.length) return path;
    const out = [path[0]];
    for (let i = 1; i < path.length; i++) {
      const [x, feet] = path[i];
      if (x > b.maxX || x < b.minX) {
        const [px, py] = path[i - 1];
        const edge = x > b.maxX ? b.maxX : b.minX;
        const frac = x === px ? 1 : (edge - px) / (x - px);
        out.push([edge, Math.round(py + (feet - py) * frac)]);
        break;
      }
      out.push(path[i]);
    }
    return out;
  }
}
