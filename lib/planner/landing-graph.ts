import { landingRecipes, staticLandingRow } from "./landing-motor.ts";

// Broad-phase paths for the Small Mario running/hopping library, in pixels.
// PRG008 gives the root jump speed, speed bonus and held/released gravity.
// Acceleration is averaged over the game's fractional counter. Collisions,
// subpixels, camera push and sprite interactions are resolved by the NES.
const speeds = Array.from({ length: 15 }, (_, i) => (i - 7) / 2);
function freeArc(recipe, initial) {
  const path = [];
  let x = 0,
    y = 0,
    vx = initial,
    vy = 0,
    run = 0;
  const sign = recipe.direction === 128 ? 1 : recipe.direction === 64 ? -1 : 0;
  for (let f = 1; f <= 105; f++) {
    const j = f - recipe.runup;
    if (sign && j <= recipe.drive) {
      const accel = vx * sign < 0 ? 2 / 16 : 0.875 / 16;
      if (vx * sign < 2.5) vx = sign * Math.min(2.5, vx * sign + accel);
    } else if (j <= 0)
      vx = Math.sign(vx) * Math.max(0, Math.abs(vx) - 0.625 / 16);
    x += vx;
    if (j <= 0) {
      run = x;
      continue;
    }
    if (j === 1)
      vy = (-56 - [0, 2, 4, 8][Math.min(3, Math.floor(Math.abs(vx)))]) / 16;
    else {
      const prev = y;
      y += vy;
      if (y >= prev) path.push({ x, y, prev, f, run });
      vy = Math.min(4, vy + (j <= recipe.hold && vy < -2 ? 1 : 5) / 16);
    }
  }
  return path;
}

const recipes = [...landingRecipes()];
const curves = speeds.map((v) => recipes.map((r) => freeArc(r, v)));
const pad = 20; // Ranking tolerance; the exact search can repair uncovered edges.
function samples(source, dest, bin) {
  const dynamic = source.kind === "deck" || dest.kind === "deck";
  const list = [];
  for (const [index, path] of curves[bin].entries()) {
    const r = recipes[index];
    // PRG002 accelerates an already sinking deck by 1/16 px/frame each tick.
    const fall = (d, t) =>
      d.kind === "deck" && d.vy > 0 ? d.vy * t + (t * (t - 1)) / 32 : 0;
    const fromY = source.top + fall(source, r.runup);
    const dy = dest.top - fromY;
    const p = path.find((p) => {
      const h = dynamic ? dy + fall(dest, p.f) : dy;
      return p.prev <= h && p.y >= h;
    });
    if (!p) continue;
    const drift = dest.kind === "deck" ? dest.vx * p.f : 0;
    const left = dest.left + drift - p.x,
      right = dest.right + drift - p.x;
    // Intersect the possible starting centers with supported takeoff centers.
    const low = Math.max(source.left, source.left - p.run, left) - pad;
    const high = Math.min(source.right, source.right - p.run, right) + pad;
    if (low <= high)
      list.push({
        index,
        low,
        high,
        center: (left + right) / 2,
        span: Math.max(8, (right - left) / 2),
        frames: p.f,
      });
  }
  return list;
}

const tileBytes = 240 * 27;
export class LandingGraph {
  rows: Array<Array<{ key: string; [k: string]: any }>> = [];
  edges = new Map();
  geometry;
  thresholds;
  stats = { buildMs: 0, repairs: 0, edgesBuilt: 0 };
  columns;
  lazy;
  constructor(packet, columns = 240, lazy = false) {
    const start = performance.now();
    this.columns = columns;
    this.lazy = lazy;
    const cart = Buffer.from(packet.cart, "base64");
    this.geometry = Buffer.from(cart.subarray(0, tileBytes));
    this.thresholds = Buffer.from(cart.subarray(0x1e94, 0x1e9c));
    for (let row = 0; row < 27; row++)
      this.rows.push(staticLandingRow(cart, row, this.columns));
    if (!lazy) this.rebuildEdges(new Set(this.surfaces().map((s) => s.key)));
    this.stats.buildMs = performance.now() - start;
  }
  surfaces() {
    return this.rows.flat();
  }
  rebuildEdges(changed) {
    for (const [key, e] of this.edges)
      if (changed.has(e.from) || changed.has(e.to)) this.edges.delete(key);
    const all = this.surfaces();
    for (const a of all)
      for (const b of all) {
        if (!changed.has(a.key) && !changed.has(b.key)) continue;
        if (
          a.left - b.right > 400 ||
          b.left - a.right > 400 ||
          a.top - b.top > 144
        )
          continue;
        const bins = speeds.map((_, i) => samples(a, b, i));
        if (bins.some((s) => s.length)) {
          this.edges.set(a.key + ":" + b.key, { from: a.key, to: b.key, bins });
          this.stats.edgesBuilt++;
        }
      }
  }
  refresh(packet) {
    const cart = Buffer.from(packet.cart, "base64"),
      bytes = cart.subarray(0, tileBytes),
      limits = cart.subarray(0x1e94, 0x1e9c);
    if (bytes.equals(this.geometry) && limits.equals(this.thresholds)) return 0;
    const rows = new Set<number>();
    if (!limits.equals(this.thresholds))
      for (let r = 0; r < 27; r++) rows.add(r);
    else
      for (let i = 0; i < tileBytes; i++)
        if (bytes[i] !== this.geometry[i]) {
          const row = Math.floor((i % 432) / 16);
          rows.add(row);
          if (row < 26) rows.add(row + 1);
        }
    const changed = new Set();
    for (const row of rows) {
      const next = staticLandingRow(cart, row, this.columns),
        prev = this.rows[row],
        old = new Set(prev.map((d) => d.key)),
        fresh = new Set(next.map((d) => d.key));
      for (const key of old) if (!fresh.has(key)) changed.add(key);
      for (const key of fresh) if (!old.has(key)) changed.add(key);
      this.rows[row] = next;
    }
    this.geometry.set(bytes);
    this.thresholds.set(limits);
    if (changed.size) {
      if(this.lazy)this.edges.clear();
      else this.rebuildEdges(changed);
      this.stats.repairs++;
    }
    return changed.size;
  }
  routes(source, destinations, pose) {
    const bin = Math.max(
        0,
        Math.min(speeds.length - 1, Math.round(pose.vx * 2) + 7),
      ),
      x = pose.x + 8;
    const choices = new Map(),
      firstSolid = new Map();
    for (const d of destinations) {
      const dynamic = d.kind === "deck" || source.kind === "deck";
      if(this.lazy && !dynamic){
        const key=source.key+":"+d.key;
        if(!this.edges.has(key))this.edges.set(key,{from:source.key,to:d.key,bins:[]});
        this.edges.get(key).bins[bin]??=samples(source,d,bin);
      }
      const options = dynamic
        ? samples(source, d, bin)
        : (this.edges.get(source.key + ":" + d.key)?.bins[bin] ?? []);
      const ranked = options
        .filter((c) => c.low <= x && x <= c.high)
        .sort(
          (a, b) =>
            Math.abs(a.center - x) / a.span +
            a.frames / 180 -
            (Math.abs(b.center - x) / b.span + b.frames / 180),
        );
      if (ranked.length) choices.set(d.key, ranked);
      for (const c of ranked) {
        // A well-inside crossing of an earlier top blocks a lower landing on
        // this arc. Leave edge grazes unresolved for exact native checks.
        if (
          c.span - Math.abs(c.center - x) > 6 &&
          x >= c.low + pad &&
          x <= c.high - pad
        )
          firstSolid.set(
            c.index,
            Math.min(firstSolid.get(c.index) ?? Infinity, c.frames),
          );
      }
    }
    for (const [key, ranked] of choices)
      choices.set(
        key,
        ranked
          .filter((c) => c.frames <= (firstSolid.get(c.index) ?? Infinity) + 2)
          .map((c) => c.index),
      );
    if (source.kind === "deck") {
      // Near tangency a few subpixels can decide whether Mario catches a
      // falling deck again. Always test low, immediate return hops natively.
      const returns = new Set(choices.get(source.key));
      recipes.forEach((r, i) => {
        if (r.runup === 1 && r.hold <= 6) returns.add(i);
      });
      choices.set(source.key, [...returns]);
    }
    return choices;
  }
}
