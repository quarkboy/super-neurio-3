// The mock player's dice. Number 1 with probability `first`; the rest split
// between 2 and 3. A menu with fewer options gives the missing share to the
// highest number it has.
export function mockChoice(random: () => number, options: number, first: number) {
  const roll = random();
  if (options <= 1 || roll < first) return 1;
  if (options === 2) return 2;
  return roll < first + (1 - first) / 2 ? 2 : 3;
}
export function mulberry32(state: number) {
  return () => {
    state = (state + 0x6d2b79f5) | 0;
    let t = Math.imul(state ^ (state >>> 15), 1 | state);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}
