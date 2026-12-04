// Plays sound slower or faster without changing its pitch (WSOLA).
// Each output hop is a windowed piece of the input, taken from near where
// the playback rate says it should come from, at the offset that lines up
// best with what was just played. At rate 1 the output equals the input.
const N = 1024, // window
  HOP = N / 2,
  SEARCH = 448;
const window = Float32Array.from({ length: N }, (_, i) => 0.5 - 0.5 * Math.cos((2 * Math.PI * i) / N));

export class TimeStretch {
  private input = new Float32Array(1 << 15);
  private base = 0; // absolute index of input[0]
  private length = 0;
  private position = 0; // absolute input index the next hop should start from
  private previous = -1; // absolute start of the last piece used
  private tail = new Float32Array(HOP);
  private fresh = true;

  /** Absolute input sample index the next output hop starts from. */
  get cursor() {
    return this.position;
  }
  /** Total input samples received since the last reset. */
  get received() {
    return this.base + this.length;
  }

  push(samples: Float32Array) {
    if (this.length + samples.length > this.input.length) {
      const grown = new Float32Array(Math.max(this.input.length * 2, this.length + samples.length));
      grown.set(this.input.subarray(0, this.length));
      this.input = grown;
    }
    this.input.set(samples, this.length);
    this.length += samples.length;
  }

  /** One output hop, or null when more input is needed first. `rate` is input samples per output sample. */
  pull(rate: number): Float32Array | null {
    const nominal = Math.round(this.position);
    if (nominal + SEARCH + N > this.base + this.length) return null;
    const start = this.best(nominal);
    const at = start - this.base;
    const out = new Float32Array(HOP);
    for (let i = 0; i < HOP; i++) out[i] = this.tail[i] + this.input[at + i] * window[i];
    for (let i = 0; i < HOP; i++) this.tail[i] = this.input[at + HOP + i] * window[HOP + i];
    this.previous = start;
    this.fresh = false;
    this.position += HOP * rate;
    this.trim();
    return out;
  }

  /** The fade-out of what is already playing; the next input starts a new sound. */
  flush(): Float32Array | null {
    const out = this.fresh ? null : this.tail.slice();
    this.tail.fill(0);
    this.base = this.length = this.position = 0;
    this.previous = -1;
    this.fresh = true;
    return out;
  }

  private best(nominal: number) {
    // What would naturally follow the last piece.
    const want = this.previous + HOP - this.base;
    if (this.previous < 0 || want < 0) return Math.max(this.base, nominal);
    const low = Math.max(this.base, nominal - SEARCH),
      high = Math.min(this.base + this.length - N, nominal + SEARCH);
    if (this.previous + HOP >= low && this.previous + HOP <= high) return this.previous + HOP;
    const x = this.input;
    let best = Math.min(Math.max(nominal, low), high),
      score = -Infinity;
    for (let s = low; s <= high; s += 2) {
      const a = s - this.base;
      let dot = 0,
        energy = 1e-9;
      for (let i = 0; i < HOP; i += 2) {
        dot += x[a + i] * x[want + i];
        energy += x[a + i] * x[a + i];
      }
      const value = dot / Math.sqrt(energy);
      if (value > score) {
        score = value;
        best = s;
      }
    }
    return best;
  }

  private trim() {
    const keep = Math.min(Math.round(this.position) - SEARCH, this.previous + HOP) - this.base;
    if (keep < 16384) return;
    this.input.copyWithin(0, keep, this.length);
    this.base += keep;
    this.length -= keep;
  }
}
