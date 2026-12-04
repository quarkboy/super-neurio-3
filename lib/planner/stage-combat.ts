import { CART, cart, RAM, ram } from "../smb3/memory.ts";
import { bossObjective } from "./course-motor.ts";

export function stageCombat(p) {
  const r = ram(p);
  const boss = bossObjective(p);
  if (boss?.kind === "koopaling" || boss?.kind === "boom") {
    const i = boss.slot;
    const x = r[RAM.OBJ_X_LO + i] + 256 * r[RAM.OBJ_X_HI + i] + 8;
    const y = r[RAM.OBJ_Y_LO + i] + 256 * r.readInt8(RAM.OBJ_Y_HI + i) + 8;
    const prize = boss.wand ?? boss.orb;
    return { name: boss.name, x: prize?.x ?? x, y: prize?.y ?? y,
      stompable: !prize && boss.hits < 3,
      phase: boss.kind === "koopaling" ? (boss.state ? 3 + Math.min(3, boss.state) : Math.min(3, boss.hits)) :
        (boss.orbCollected ? 5 : boss.orb ? 4 : boss.hits),
      objective: boss.orb ? "Collect the fortress orb" : boss.wand ? "Collect the royal wand" :
        boss.hits >= 3 ? "Follow the boss reward" : "Stomp " + boss.name,
      actorKey: [x >> 3, y >> 3, r[0x511 + i], r[RAM.KOOPALING_VAR + i], r[RAM.OBJ_VAR5 + i]].join("/"),
      supported: true };
  }
  // The treasure-box event marks an encounter arena. Regular course enemies
  // sharing these actor IDs do not create a compulsory combat objective.
  const c = cart(p);
  let arena = false;
  for (let i = CART.OBJ_SPAWN_TABLE + 1; i + 2 < 0x1bd0 && c[i] !== 255; i += 3) {
    if (c[i] === 0xba) { arena = true; break; }
  }
  if (arena && r[RAM.TILESET]) {
    const names = {0x81:"Hammer Bro",0x82:"Boomerang Bro",0x86:"Heavy Bro",0x87:"Fire Bro"};
    const slots = [0,1,2,3,4];
    const living = slots.filter(i => names[r[RAM.OBJ_ID + i]] && [1,2].includes(r[RAM.OBJ_STATE + i]));
    const chest = slots.find(i => r[RAM.OBJ_ID + i] === 0x52 && r[RAM.OBJ_STATE + i] !== 0);
    const i = chest ?? living[0] ?? slots.find(i => names[r[RAM.OBJ_ID + i]]);
    if (i !== undefined) {
      const x = r[RAM.OBJ_X_LO + i] + 256 * r[RAM.OBJ_X_HI + i] + 8;
      const y = r[RAM.OBJ_Y_LO + i] + 256 * r.readInt8(RAM.OBJ_Y_HI + i) + 16;
      const opening = chest !== undefined && r[RAM.KOOPALING_VAR + i] !== 0;
      return { name:"Treasure encounter", objective: opening ? "Wait for the treasure item" : chest !== undefined ? "Collect the treasure chest" :
        living.length ? "Defeat the " + names[r[RAM.OBJ_ID + i]] : "Wait for the treasure chest",
        phase: opening ? 9 : chest !== undefined ? 8 : 5-living.length, x, y, supported:true,
        actorKey: [i, x >> 3, y >> 3, r[RAM.OBJ_STATE + i]].join("/") };
    }
  }
  if (r[RAM.WORLD_NUM] !== 7 || r[RAM.TILESET] !== 2) return null;
  const i = r.subarray(RAM.OBJ_ID, RAM.OBJ_ID + 5).findIndex((id, slot) => id === 0x18 && r[RAM.OBJ_STATE + slot] !== 0);
  if (i < 0) return null;
  // Fallen through the floor he broke: beaten, though the object lingers.
  if (r[RAM.OBJ_Y_LO + i] + 256 * r.readInt8(RAM.OBJ_Y_HI + i) > 432) return null;
  return { name: "Bowser", objective: "Defeat Bowser", supported: false, phase: 0, actorKey: "",
    x: r[RAM.OBJ_X_LO + i] + 256 * r[RAM.OBJ_X_HI + i] + 16, y: r[RAM.OBJ_Y_LO + i] + 256 * r.readInt8(RAM.OBJ_Y_HI + i) };
}
