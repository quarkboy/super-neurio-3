export type CorridorView = {
  room: string;
  x: number;
  feet: number;
  grounded: boolean;
  bricks: Set<number>;
  empty: Set<number>;
  walls: Set<number>;
  platforms: Set<number>;
};
export type CorridorMoves = Record<string, { category: string; path: number[][]; stableLanding?: boolean }>;
type Terrain = "wall" | "platform" | "brick" | "air";
type Ledge = { col: number; row: number; direction: number };
const key = (col: number, row: number) => row * 240 + col;

// Track the far side of a crossed passage, then return to an observed
// platform edge if that floor ends. Terrain and visits are in room space.
export class CorridorExplorer {
  private terrain = new Map<number, Terrain>();
  private stood = new Set<number>();
  private view: CorridorView | null = null;
  private heading = 0;
  private floor = 0;
  private branch: Ledge | null = null;
  private tried = new Set<number>();
  private framesOnBranch = 0;
  private attemptedLaunches = new Set<number>();

  startManeuver() {
    const view = this.view;
    if (view && this.branch && view.grounded) {
      this.attemptedLaunches.add(key(Math.floor(view.x / 16), Math.round(view.feet / 16)));
    }
  }

  followPassage(direction: number, feet: number) {
    this.heading = direction;
    this.floor = feet;
    this.branch = null;
  }

  observe(view: CorridorView | null) {
    if (view?.room !== this.view?.room) {
      this.terrain.clear();
      this.stood.clear();
      this.tried.clear();
      this.heading = 0;
      this.branch = null;
    }
    this.view = view;
    if (!view) return;
    for (const cell of view.empty) this.terrain.set(cell, "air");
    for (const cell of view.bricks) this.terrain.set(cell, "brick");
    for (const cell of view.platforms) this.terrain.set(cell, "platform");
    for (const cell of view.walls) this.terrain.set(cell, "wall");
    const col = Math.floor(view.x / 16);
    if (view.grounded) this.stood.add(key(col, Math.round(view.feet / 16)));
    if (!this.heading) return;

    if (this.branch) {
      const target = this.branch;
      if (view.grounded && this.onLedge(target, view.x, view.feet)) {
        this.floor = target.row * 16;
        this.branch = null;
      } else if (++this.framesOnBranch >= 600 || !this.lip(target)) {
        this.tried.add(key(target.col, target.row));
        this.branch = this.findBranch(view);
        this.attemptedLaunches.clear();
        this.framesOnBranch = 0;
        if (!this.branch) this.heading = 0;
      }
      return;
    }
    if (!view.grounded || Math.abs(this.floor - view.feet) > 8) return;
    const front = Math.floor((view.x + 12 * this.heading) / 16);
    const row = Math.floor((view.feet - 1) / 16);
    // Require a tall wall or a wall meeting the ceiling on Mario's side.
    // Breakable bricks, low steps and unseen cells leave the way unresolved.
    for (let height = 0; height < 5; height++) {
      if (!view.walls.has(key(front, row - height))) return;
      if (height >= 2 && view.walls.has(key(front - this.heading, row - height))) break;
    }
    this.branch = this.findBranch(view);
    this.attemptedLaunches.clear();
    this.framesOnBranch = 0;
    if (!this.branch) this.heading = 0;
  }

  private standable(col: number, row: number) {
    if (col < 0 || col >= 240 || row < 1 || row >= 27) return false;
    const support = this.terrain.get(key(col, row));
    return (support === "wall" || support === "platform") &&
      this.terrain.get(key(col, row - 1)) === "air";
  }

  private lip(target: Ledge) {
    const { col, row, direction } = target;
    // An elevated corridor has space to approach the lip from below and
    // at least three standable tiles extending away from the takeoff side.
    const beside = col - direction;
    if (beside < 0 || beside >= 240) return false;
    return this.terrain.get(key(beside, row - 1)) === "air" &&
      this.terrain.get(key(beside, row)) === "air" &&
      [0, 1, 2].every(i => this.standable(col + i * direction, row));
  }

  private findBranch(view: CorridorView) {
    const startCol = Math.floor(view.x / 16);
    const floorRow = Math.round(this.floor / 16);
    // Look back across the surveyed floor. A five-tile ascent is possible
    // in this room, but only the motor can confirm a launch from today's pose.
    for (let steps = 0; steps < 240; steps++) {
      const col = startCol - steps * this.heading;
      if (col < 0 || col >= 240) break;
      for (let rise = 2; rise <= 6; rise++) {
        const row = floorRow - rise;
        const target = { col, row, direction: this.heading };
        if (this.tried.has(key(col, row)) || !this.lip(target)) continue;
        if ([0, 1, 2].every(i => !this.stood.has(key(col + i * this.heading, row)))) return target;
      }
    }
    return null;
  }

  private onLedge(target: Ledge, x: number, feet: number) {
    if (Math.abs(feet - target.row * 16) > 3) return false;
    const end = Math.floor(x / 16);
    if ((end - target.col) * target.direction < 0) return false;
    for (let col = target.col; col !== end + target.direction; col += target.direction) {
      if (!this.standable(col, target.row)) return false;
    }
    return true;
  }

  advise(moves: CorridorMoves) {
    const view = this.view;
    if (!view || !this.heading) return null;
    const target = this.branch;
    if (!target && Math.abs(view.feet - this.floor) > 24) return null;
    // Approach the lip from the open side. A feasible landing takes
    // precedence even when Mario can jump from farther away.
    const launchX = target ? (target.col - target.direction) * 16 + 8 : 0;
    let move: string | null = null;
    let best = 0;
    for (const [id, candidate] of Object.entries(moves)) {
      const end = candidate.path.at(-1);
      if (!candidate.stableLanding || !end) continue;
      const [x, feet] = end;
      let score;
      if (target && this.onLedge(target, x, feet)) {
        score = 10000 - candidate.path.length;
      } else if (target && Math.abs(view.x - launchX) <= 48) {
        // Mario may arrive underneath the ledge with the wrong momentum.
        // Try another grounded takeoff nearby, including the rising approach.
        const launch = key(Math.floor(x / 16), Math.round(feet / 16));
        if (this.attemptedLaunches.has(launch) || Math.abs(x - launchX) > 80 ||
            feet <= target.row * 16 || feet > this.floor + 16) continue;
        score = 120 - Math.abs(x - launchX) + (this.floor - feet) / 2;
      } else if (Math.abs(feet - this.floor) <= 24) {
        score = target ? Math.abs(view.x - launchX) - Math.abs(x - launchX) : (x - view.x) * this.heading;
      } else continue;
      if (score > best) {
        best = score;
        move = id;
      }
    }
    const side = this.heading > 0 ? "right" : "left";
    const text = target
      ? `The ${side} corridor ends on this floor. Return to the ledge at (${target.col * 16 + 8}, ${target.row * 16}) and land on its upper path.`
      : `Explore the ${side} corridor on this floor.`;
    return { text: move ? text + ` Suggested move: ${move}.` : text, move };
  }
}
