import { position, roomKey } from "../planner/course-motor.ts";

// The live and replay renderers use identical camera and actor observations.
export function goalFrame(
  packet,
  room,
  target,
  lastSighting?,
): { room: string; camX: number; camY: number; marker?: any } {
  const {camera: camX, cameraY: camY} = position(packet);
  const frame = {room: roomKey(packet), camX, camY};
  if (!target || room !== frame.room) return frame;
  const actor = target.actor;
  if (!actor) return {...frame, marker: target};
  const r = Buffer.from(packet.ram, "base64"), i = actor.slot;
  const x = r[0x91+i] + 256*r[0x76+i] + 8;
  const y = r[0xa3+i] + 256*r.readInt8(0x88+i) + 8;
  if (r[0x671+i] === actor.id && r[0x659+i] === actor.spawn &&
      [2,3].includes(r[0x661+i]) && x >= camX && x < camX+256 && y >= camY && y < camY+240)
    return {...frame, marker: {...target, x, y, remembered:false}};
  return {...frame, marker: {...(lastSighting ?? target), remembered:true}};
}
