import { bossObjective } from "./course-motor.ts";

export function stageCombat(p) {
  const r = Buffer.from(p.ram, "base64");
  const boss = bossObjective(p);
  if (boss?.kind === "koopaling" || boss?.kind === "boom") {
    const i = boss.slot;
    const x = r[0x91+i] + 256*r[0x76+i] + 8;
    const y = r[0xa3+i] + 256*r.readInt8(0x88+i) + 8;
    const prize = boss.wand ?? boss.orb;
    return { name: boss.name, x: prize?.x ?? x, y: prize?.y ?? y,
      stompable: !prize && boss.hits < 3,
      phase: boss.kind === "koopaling" ? (boss.state ? 3 + Math.min(3, boss.state) : Math.min(3, boss.hits)) :
        (boss.orbCollected ? 5 : boss.orb ? 4 : boss.hits),
      objective: boss.orb ? "Collect the fortress orb" : boss.wand ? "Collect the royal wand" :
        boss.hits >= 3 ? "Follow the boss reward" : "Stomp " + boss.name,
      actorKey: [x >> 3, y >> 3, r[0x511+i], r[0x7f+i], r[0x9a+i]].join("/"),
      supported: true };
  }
  // The treasure-box event marks an encounter arena. Regular course enemies
  // sharing these actor IDs do not create a compulsory combat objective.
  const c = Buffer.from(p.cart, "base64");
  let arena = false;
  for (let i=0x1b41; i+2<0x1bd0 && c[i] !== 255; i+=3) {
    if (c[i] === 0xba) { arena = true; break; }
  }
  if (arena && r[0x70a]) {
    const names = {0x81:"Hammer Bro",0x82:"Boomerang Bro",0x86:"Heavy Bro",0x87:"Fire Bro"};
    const slots = [0,1,2,3,4];
    const living = slots.filter(i => names[r[0x671+i]] && [1,2].includes(r[0x661+i]));
    const chest = slots.find(i => r[0x671+i] === 0x52 && r[0x661+i] !== 0);
    const i = chest ?? living[0] ?? slots.find(i => names[r[0x671+i]]);
    if (i !== undefined) {
      const x = r[0x91+i] + 256*r[0x76+i] + 8;
      const y = r[0xa3+i] + 256*r.readInt8(0x88+i) + 16;
      const opening = chest !== undefined && r[0x7f+i] !== 0;
      return { name:"Treasure encounter", objective: opening ? "Wait for the treasure item" : chest !== undefined ? "Collect the treasure chest" :
        living.length ? "Defeat the " + names[r[0x671+i]] : "Wait for the treasure chest",
        phase: opening ? 9 : chest !== undefined ? 8 : 5-living.length, x, y, supported:true,
        actorKey: [i,x>>3,y>>3,r[0x661+i]].join("/") };
    }
  }
  if (r[0x727] !== 7 || r[0x70a] !== 2) return null;
  const i = r.subarray(0x671, 0x676).findIndex((id, slot) => id === 0x18 && r[0x661+slot] !== 0);
  if (i < 0) return null;
  // Fallen through the floor he broke: beaten, though the object lingers.
  if (r[0xa3+i] + 256*r.readInt8(0x88+i) > 432) return null;
  return { name: "Bowser", objective: "Defeat Bowser", supported: false, phase: 0, actorKey: "",
    x: r[0x91+i] + 256*r[0x76+i] + 16, y: r[0xa3+i] + 256*r.readInt8(0x88+i) };
}
