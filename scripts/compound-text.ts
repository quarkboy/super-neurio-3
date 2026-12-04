// The shape and wording of compound moves (see compound-course.ts).
export type ChainStep = { id: string; label: string; masks: number[]; startHash: string; frames: number;
  /** The menu the copy prepared before this move, and what it knew then: the real game takes them over. */
  prepared?: { view; planning; entry } };
export type Chain = {
  steps: ChainStep[];
  frames: number;
  end: { x: number; feet: number };
  path: [number, number][];
  /** The chain ends with the stage cleared. */
  cleared?: boolean;
  /** Why the chain stopped where it did, when that is worth telling. */
  stopped?: string;
};

export const sameMasks = (a: number[], b: number[]) => a.length === b.length && a.every((mask, i) => mask === b[i]);
export const playedMasks = (move) => move.kick?.masks ?? move.masks;
/** The move's name without its forecast: "Jump right → (287,368), 55f · safe" gives "jump right". */
export const shortLabel = (text: string) => {
  const label = text.split(/ → | · |, (?:up to )?\d+f| at \(/)[0].trim();
  return label[0].toLowerCase() + label.slice(1);
};

/** The text of a compound option: the first move's own line, then what follows it and where it all ends. */
export function compoundText(first: string, chain: Chain) {
  const rest = chain.steps.slice(1).map((step) => step.label);
  // "run right, run right, run right" reads better as "run right ×3".
  const told: string[] = [];
  for (const label of rest) {
    const last = told.at(-1)?.match(/^(.*?)(?: ×(\d+))?$/);
    if (last && last[1] === label) told[told.length - 1] = `${label} ×${Number(last[2] ?? 1) + 1}`;
    else told.push(label);
  }
  const end = chain.cleared ? "clears the stage" : `ends at (${chain.end.x},${chain.end.feet}) after ${chain.frames}f in all`;
  return `${first} · then ${told.join(", ")} → ${end}` + (chain.stopped ? ` (${chain.stopped})` : "");
}
