import { position, roomKey } from "./course-motor.ts";
import { terrainCell, tileAt } from "./smb3.ts";
import { CorridorExplorer, type CorridorMoves, type CorridorView } from "./corridor-explorer.ts";

// Observe fully visible metatiles in the pyramid interior's horizontal tileset.
// The memory and its recommendations receive only the result of this adapter.
export function passagePercept(packet): CorridorView | null {
  const ram = Buffer.from(packet.ram, "base64");
  if (ram[0x70a] !== 3 || ram[0x3ef] || ram[0x3de] || ram[0xf1]) return null;
  const pose = position(packet);
  const cart = Buffer.from(packet.cart, "base64");
  const firstCol = Math.max(0, Math.ceil(pose.camera / 16));
  const lastCol = Math.min(239, Math.floor((pose.camera + 256) / 16) - 1);
  const firstRow = Math.max(0, Math.ceil(pose.cameraY / 16));
  const lastRow = Math.min(26, Math.floor((pose.cameraY + 192) / 16) - 1);
  const bricks = new Set<number>(), empty = new Set<number>();
  const walls = new Set<number>(), platforms = new Set<number>();
  for (let row = firstRow; row <= lastRow; row++) {
    for (let col = firstCol; col <= lastCol; col++) {
      const key = row * 240 + col;
      const tile = tileAt(cart, col, row);
      if (tile >= 0x67 && tile <= 0x70) bricks.add(key);
      else {
        const cell = terrainCell(cart, col, row);
        if (cell === ".") empty.add(key);
        else if (cell === "#") walls.add(key);
        else if (cell === "=") platforms.add(key);
      }
    }
  }
  return { room: roomKey(packet), x: pose.x, feet: pose.feet, grounded: !ram[0xd8],
    bricks, empty, walls, platforms };
}

type Opening = { col: number; row: number; direction: number; entered: boolean; crossed: boolean };

// To cross, Mario's center must enter the removed tile from the near side
// and leave on the far side at passage height. Jumping over it won't count.
function advanceCrossing(opening: Opening, previousX: number, x: number, feet: number) {
  const { col, row, direction } = opening;
  const left = col * 16, right = left + 16;
  if (Math.abs(feet - (row + 1) * 16) > 8 || (direction > 0 ? x < left : x >= right)) {
    opening.entered = false;
  } else if (x >= left && x < right) {
    if (direction > 0 ? previousX < left : previousX >= right) opening.entered = true;
  } else if (opening.entered) {
    opening.crossed = true;
  }
}

export class PassageMemory {
  private previous: ReturnType<typeof passagePercept> = null;
  private openings = new Map<number, Opening>();
  private corridor = new CorridorExplorer();

  startManeuver() {
    this.corridor.startManeuver();
  }

  observe(view: ReturnType<typeof passagePercept>) {
    const previous = this.previous;
    this.previous = view;
    this.corridor.observe(view);
    const events: { kind: string; col: number; row: number }[] = [];
    if (!view || view.room !== previous?.room) {
      this.openings.clear();
      return events;
    }
    for (const key of previous.bricks) {
      if (!view.empty.has(key)) continue;
      const col = key % 240, row = Math.floor(key / 240);
      const direction = view.x < col * 16 ? 1 : view.x >= (col + 1) * 16 ? -1 : 0;
      if (direction && Math.abs(view.feet - (row + 1) * 16) <= 8) {
        this.openings.set(key, { col, row, direction, entered: false, crossed: false });
        events.push({ kind: "opened", col, row });
      }
    }
    for (const [key, opening] of this.openings) {
      if (view.bricks.has(key)) this.openings.delete(key);
      if (opening.crossed || !view.empty.has(key)) {
        opening.entered = false;
        continue;
      }
      advanceCrossing(opening, previous.x, view.x, view.feet);
      if (opening.crossed) {
        events.push({ kind: "crossed", col: opening.col, row: opening.row });
        this.corridor.followPassage(opening.direction, view.feet);
      }
    }
    return events;
  }

  advise(moves: CorridorMoves) {
    const view = this.previous;
    if (!view) return null;
    const nearby = [...this.openings].filter(([key, { row }]) =>
      view.empty.has(key) && Math.abs((row + 1) * 16 - view.feet) <= 24);
    nearby.sort(([, a], [, b]) => Number(a.crossed) - Number(b.crossed) ||
      Math.abs(a.col * 16 + 8 - view.x) - Math.abs(b.col * 16 + 8 - view.x));
    const target = nearby[0]?.[1];
    if (!target || target.crossed) {
      const next = this.corridor.advise(moves);
      if (next || !target) return next;
    }
    const place = `the opening at (${target.col * 16 + 8}, ${(target.row + 1) * 16})`;
    if (target.crossed) return { text: `You already passed through ${place}.`, move: null };

    let move: string | null = null;
    let shortest = Infinity;
    for (const [id, candidate] of Object.entries(moves)) {
      if (candidate.category !== "safe" || candidate.path.length >= shortest) continue;
      const trial = { ...target };
      let lastX = view.x;
      for (const [x, feet] of candidate.path) {
        advanceCrossing(trial, lastX, x, feet);
        lastX = x;
      }
      const endsBeyond = target.direction > 0 ? lastX >= (target.col + 1) * 16 : lastX < target.col * 16;
      if (trial.crossed && endsBeyond) {
        move = id;
        shortest = candidate.path.length;
      }
    }
    const text = `Screen objective: test whether you can pass through ${place} to the ${target.direction > 0 ? "right" : "left"}.`;
    return { text: move ? text + ` Suggested move: ${move}.` : text, move };
  }
}
