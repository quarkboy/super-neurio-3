// Player_SandSink in the US PRG1 game. The value retains the surface height
// during a sand jump. Testing just the sinking bit would miss those frames.
export function inQuicksand(r: Buffer) {
  return (r[0x70a] === 3 || r[0x70a] === 14) && r[0x58a] !== 0;
}

export function sandEscapes(r: Buffer) {
  if (!inQuicksand(r)) return [];
  const moves = [];
  for (const [dir, side] of [[128,"right"],[64,"left"]] as const) {
    for (const [period, duration] of [[4,96],[8,96],[8,144],[16,96]]) {
      const masks = Array.from({length:duration},(_,i) => dir | 2 | Number(i % period !== 0));
      masks.push(...Array(32).fill(dir | 2));
      const kind = "Tap jump and run " + side + " out of quicksand";
      moves.push({id:"sand"+dir+"x"+period+"x"+duration,kind,masks,text:kind});
    }
  }
  return moves;
}

export function dryLanding(f) {
  const r = f?.rng;
  return r?.samples > 0 && r.survived === r.samples && !r.damaged && r.grounded === r.samples &&
    !inQuicksand(Buffer.from(f.ram,"base64")) && !f.neutral_death && !f.neutral_damage &&
    (f.neutral_safe || f.neutral_frames === 120);
}
