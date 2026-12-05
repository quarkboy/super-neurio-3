// Keep the director's motion IDs inside the motor and its replay log. Numbers
// are assigned only after the actual menu has been pruned and ordered.
import { compoundText } from "./compound-text.ts";

export function numberedCourseMenu(view, attemptLimit?: number) {
  const ids = Object.keys(view.orders);
  const scrolling = ["survive","scroll-wait","scroll-platform"].includes(view.shortGoal?.kind);
  const numberOf = (id) => ids.indexOf(id) + 1;
  const orders = Object.fromEntries(ids.map((id, i) => {
    const move = view.byId.get(id), candidate = view.considered?.[id];
    let label = move.kind || candidate?.kind || view.orders[id];
    if (candidate?.replayedLanding && !move.witness?.card && !move.witness?.release)
      label = "Repeat tested landing";
    if (/^(jump|hop|run|running jump|walk|tap)$/i.test(label)) {
      const mask = move.masks.find(mask => mask & 192);
      if (mask) label += mask & 128 ? " right" : " left";
    }
    if (view.airborne && /jump|hop|^run\b/i.test(label) && !move.continuation) {
      const direction = move.masks.find(mask => mask & 192);
      const press = move.masks.findIndex(mask => mask & 1);
      const input = press < 0 ? "" : press === 0 ? " with jump held" : `, press jump after ${press}f`;
      label = (direction ? "Steer " + (direction & 128 ? "right" : "left") : "Release steering") + input;
    } else if (!move.witness?.release && scrolling && view.from?.vx && move.masks.every(mask => mask === 0)) {
      label = "Release buttons and coast";
    }
    const original = view.orders[id], end = candidate?.end, risk = view.risks?.[id];
    const forecast = risk || candidate?.path?.length || move.estimate || original.includes("rehearsed route");
    let description = label[0].toUpperCase() + label.slice(1);
    if (end && (!move.pauseOnFooting || candidate?.endpointChecked) && (forecast || original.includes(" → "))) {
      const target = `(${end.x},${end.feet})`;
      if (!description.endsWith(target)) description += " → " + target;
    }
    else if (scrolling) description += " · landing unchecked";
    else if (Number.isFinite(view.gx)) description += ` · aim (${view.gx},${view.gy}), landing unchecked`;
    else if (end) description += ` at (${end.x},${end.feet})`;
    if (candidate?.pauseFrame) {
      description += candidate.supported ? `, lands in ${candidate.pauseFrame}f` : `, leaves footing in ${candidate.pauseFrame}f`;
    } else description += `, ${move.pauseOnFooting ? "up to " : ""}${move.masks.length}f`;
    if (original.includes(" → ") && original.includes(" · ")) {
      const flags = original.slice(original.indexOf(" · ") + 3).split(", ").filter(flag => flag !== "objective");
      if (flags.length) description += " · " + flags.join(", ");
    } else {
      const flags = [candidate?.category, move.risk,
        risk?.damaged ? `damage ${risk.damaged}/${risk.samples}` : "",
        risk && risk.survived < risk.samples ? `survive ${risk.survived}/${risk.samples}` : "",
        move.brokeBrick && "brick opened", move.pickedUpShell && "shell acquired",
        risk?.boss_hits && "boss hit", risk?.objectives && "reward"];
      const details = [...new Set(flags.filter(flag => flag && flag !== "objective"))].join(", ");
      if (details) description += " · " + details;
    }
    if (scrolling && candidate?.neutralDeath && !description.includes("release afterward:"))
      description += ` · release afterward: death in ${candidate.neutralDeath}f`;
    const rating = view.shortGoal?.kind === "survive" ? " · survival: " : " · goal progress: ";
    const line = description + rating + (candidate?.goalRating ?? "unknown");
    // A compound option: this move and the suggested moves after it, played ahead as one.
    const chain = view.compound?.get(id);
    return [i + 1, chain ? compoundText(line, chain) : line];
  }));
  const rec = view.recommended ?? /explorer recommends (\w+)/i.exec(view.courseContext)?.[1];
  const suggested = view.noSuggestion ? undefined : numberOf(rec) || undefined;
  const hint = view.scrollHint ?? view.loopGuidance?.hint?.replace(/\bTry (\w+) \(/, (text,id) =>
    numberOf(id) ? "Try " + numberOf(id) + " (" : text);
  const lines = (view.shortContext || [view.scene, view.alert, view.courseContext].filter(Boolean).join("\n")).split("\n")
    .filter(line => line !== view.aim && line !== view.screenGoal && line !== hint && line !== view.loopGuidance?.hint &&
      !/^Suggested |^The explorer recommends /i.test(line))
    .map(line => line.split(" Screen goal: ")[0]);
  const life = view.livesRemaining != null ? view.livesRemaining + " lives remaining" :
    "Life " + view.attempt + (Number.isFinite(attemptLimit) ? " of " + attemptLimit : "");
  // The option that gives the life up, when one is offered: always the last. A player that
  // picks at random, or by the mock's dice, picks among the others (`choices` of them).
  const giveUp = numberOf(view.giveUp) || undefined;
  return {ids, orders, suggested, hint, giveUp, choices: giveUp ? ids.length - 1 : ids.length,
    levelGoal:view.aim, roomGoal:view.roomGoal ?? view.aim,
    roomVisit:[view.attempt,view.roomKey,view.entry].join("/"),
    observation: ["Short-term goal: " + view.screenGoal,
      ...(lines.some(line=>/^Life \d+\./.test(line)) ? lines.map(line=>line.replace(/^Life \d+\./,life+".")) : [life+".",...lines]),
      hint, suggested && "Explorer suggests " + suggested + "."].filter(Boolean).join("\n")};
}

// SDK traffic only exposes text at send time. Estimate incremental tokens from
// UTF-8 bytes, rather than summing provider usage that re-counts old context.
export class CourseGoalContext {
  tokens = 0;
  level = "";
  room = "";
  visit = "";
  levelAt = -Infinity;
  roomAt = -Infinity;
  account(text: string) { this.tokens += Math.ceil(Buffer.byteLength(text) / 4); }
  updates(menu) {
    const messages = [];
    if (menu.levelGoal !== this.level || this.tokens - this.levelAt >= 32000) {
      this.level = menu.levelGoal;
      this.levelAt = this.tokens;
      messages.push("Level goal: " + this.level);
    }
    if (menu.roomGoal !== this.room || menu.roomVisit !== this.visit || this.tokens - this.roomAt >= 32000) {
      this.room = menu.roomGoal;
      this.visit = menu.roomVisit;
      this.roomAt = this.tokens;
      messages.push("Room goal: " + this.room);
    }
    return messages;
  }
}
