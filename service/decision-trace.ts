import {
  appendFileSync,
  mkdirSync,
  readFileSync,
  writeFileSync,
} from "node:fs";
import { createHash, randomUUID } from "node:crypto";
import { execFileSync } from "node:child_process";
import { payloadHash } from "./smb3.ts";
import { moveInstructions, padQuestions } from "./bridges.ts";

const hash = (data) => createHash("sha256").update(data).digest("hex");
function revision(dir) {
  try {
    return execFileSync("git", ["-C", dir, "rev-parse", "HEAD"], {
      encoding: "utf8",
      stdio: ["ignore", "pipe", "ignore"],
    }).trim();
  } catch {
    return null;
  }
}
function remember(list, entry, limit) {
  list.push(entry);
  if (list.length > limit) list.shift();
}

// The native trace is the replay authority. The sidecar explains what happened before each input.
export class DecisionTrace {
  readonly session = randomUUID();
  readonly base: string;
  readonly replay: string;
  private events = [];
  private observations = [];
  private faults = 0;
  private started = performance.now();

  constructor(settings, directory = process.env.NES_TRACE_DIR || "run/traces") {
    mkdirSync(directory, { recursive: true });
    this.base = directory + "/" + this.session;
    this.replay = this.base + ".jsonl";
    this.event(
      "session",
      { frame: 0, timeline: 0 },
      {
        version: 1,
        romPayloadSha256: payloadHash,
        emulatorRevision: revision("vendor/tetanes"),
        projectRevision: revision("."),
        adapterSha256: hash(
          readFileSync(new URL("./smb3.ts", import.meta.url)),
        ),
        promptSha256: hash(moveInstructions),
        ...(settings.controls === "buttons" && { padQuestionsSha256: hash(JSON.stringify(padQuestions)) }),
        replay: this.replay,
        settings,
      },
    );
  }
  event(type, position, details = {}) {
    const entry = {
      type,
      session: this.session,
      frame: position.frame,
      timeline: position.timeline,
      ms: Math.round(performance.now() - this.started),
      ...details,
    };
    appendFileSync(
      this.base + ".decisions.jsonl",
      JSON.stringify(entry) + "\n",
      { mode: 0o600 },
    );
    remember(this.events, entry, 64);
  }
  observe(packet, state) {
    remember(
      this.observations,
      {
        frame: packet.frame,
        timeline: packet.timeline,
        mask: packet.mask,
        state,
        image: packet.image,
      },
      60,
    );
  }
  fault(reason, position, details = {}) {
    this.event("fault", position, { reason, ...details });
    const path = this.base + ".fault-" + ++this.faults + ".json";
    writeFileSync(
      path,
      JSON.stringify({
        session: this.session,
        replay: this.replay,
        reason,
        frame: position.frame,
        timeline: position.timeline,
        ...details,
        events: this.events,
        observations: this.observations,
      }),
      { mode: 0o600 },
    );
    return path;
  }
}
