import { buttonNames } from "../service/button-script.ts";

const frameMs = 1000 / 60.0988;

// All screen updates share a single playout clock, even across a rewind,
// where emulator frame numbers can go backwards. No viewer is required.
export class ViewerTimeline {
  private queue: { at: number; delta: object }[] = [];
  private timer: ReturnType<typeof setTimeout> | undefined;
  private tail = 0;
  private publish: (delta: object) => void;

  constructor(publish: (delta: object) => void) {
    this.publish = publish;
  }

  private enqueue(at: number, delta: object) {
    this.tail = at;
    this.queue.push({ at, delta });
    if (!this.timer) this.drain();
    return at;
  }

  private drain() {
    this.timer = undefined;
    while (this.queue.length) {
      const next = this.queue[0];
      const remaining = next.at - performance.now();
      if (remaining > 0) {
        this.timer = setTimeout(() => this.drain(), Math.ceil(remaining));
        return;
      }
      this.queue.shift();
      this.publish(next.delta);
    }
  }

  post(delta: object) {
    return this.enqueue(Math.max(this.tail, performance.now()), delta);
  }

  play(source, fromFrame, film) {
    const start = this.post({
      phase: "Playing Gary’s script",
      source,
      line: null,
    });
    for (const f of film) {
      this.enqueue(start + (f.t - fromFrame) * frameMs, {
        phase: f.line === null ? "Map return" : "Playing Gary’s script",
        frame: f.t,
        image: f.image,
        line: f.line,
        buttons: buttonNames(f.mask),
      });
    }
    return { start, end: this.tail };
  }
}
