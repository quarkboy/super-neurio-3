import { courseRngSamples, position, roomKey, standingDeckLabel } from "../service/course-motor.ts";
import { landingSurfaces, supportUnderMario } from "../service/landing-motor.ts";
import { witnessedRelease } from "../service/handoff-safety.ts";
import { progressRating } from "./course-goals.ts";

const horizon = 100;
const reactionFrames = 18;

// Run only on the speculative successor. The native landing probe in
// probe_course stops after three grounded frames following an airborne arc.
export async function findDeckDeparture(host, packet, goalX, samples, current) {
  if (standingDeckLabel(packet) !== "sinking deck" || Buffer.from(packet.ram, "base64")[0x3ef]) return;
  const origin = supportUnderMario(packet, landingSurfaces(packet));
  if (origin?.kind !== "deck") return;
  const start = position(packet), room = roomKey(packet);
  const forward = goalX < start.x ? 64 : 128;
  const count = courseRngSamples(packet, samples);
  const reverse = forward === 128 ? 64 : 128;
  // Cover the run-up window with a full-height jump first. Interleaving the
  // delays lets a short thinking interval still cover early and late takeoffs.
  for (const [direction, hold] of [[forward, 38], [forward, 14], [reverse, 38]]) {
    for (const parity of [0, 1]) {
      if (!current()) return;
      const recipes = [];
      for (let delay = parity; delay <= 32; delay += 2) {
        const run = direction | 2;
        const masks = [
          ...Array(delay).fill(run),
          ...Array(hold).fill(run | 1),
          ...Array(horizon - delay - hold).fill(run),
        ];
        recipes.push({ delay, masks });
      }
      const batch = await host.next({
        op: "probe_course", share_prefixes: true,
        moves: recipes.map(({ masks }) => ({ masks, jump: true, skip_onward: true })),
      });
      if (!current()) return;
      const landings = batch.forecasts.flatMap((f, i) => {
        if (f.frames === horizon || f.frames <= recipes[i].delay || roomKey(f) !== room) return [];
        const support = supportUnderMario(f, landingSurfaces(f));
        if (!support || support.key === origin.key) return [];
        const end = position(f);
        const gain = (end.x - start.x) * (direction === 128 ? 1 : -1);
        if (gain <= 0) return [];
        return [{ support, end, gain, delay: recipes[i].delay, masks: recipes[i].masks.slice(0, f.frames) }];
      }).sort((a, b) => Number(a.support.kind === "deck") - Number(b.support.kind === "deck") ||
        a.end.feet - b.end.feet || b.gain - a.gain);
      // Check exact executable inputs with the normal RNG policy and enough
      // time after touchdown for the director to make the next decision.
      const distinct = landings.filter((a, i) => landings.findIndex(b => b.support.key === a.support.key) === i).slice(0, 3);
      if (!distinct.length) continue;
      const { forecasts } = await host.next({
        op: "probe_course", summarize_rng: true,
        moves: distinct.map(({ masks }) => ({ masks, jump: false, rng_samples: count, scroll_window: true, skip_onward: true })),
      });
      for (const [i, f] of forecasts.entries()) {
        const landing = distinct[i], risk = f.rng;
        if (!current()) return;
        const dangerAt = Math.min(f.neutral_death ?? Infinity, f.neutral_damage ?? Infinity);
        if (risk.survived !== count || risk.grounded !== count || risk.damaged || f.frames !== landing.masks.length ||
            roomKey(f) !== room || supportUnderMario(f, landingSurfaces(f))?.key !== landing.support.key ||
            !(f.grounded_wait >= reactionFrames) || dangerAt <= reactionFrames) continue;
        if (count > 1) {
          const { forecasts: [reaction] } = await host.next({
            op: "probe_course", summarize_rng: true,
            moves: [{ masks: [...landing.masks, ...Array(reactionFrames).fill(0)], jump: false, rng_samples: count, skip_onward: true }],
          });
          if (reaction.rng.survived !== count || reaction.rng.damaged || !current()) continue;
        }
        const side = direction === 128 ? "right" : "left", end = position(f);
        const kind = landing.delay ? `Run ${side} ${landing.delay}f, then jump` : `Jump ${side} immediately`;
        return {
          move: { kind, text: kind, masks: landing.masks, follow: witnessedRelease(f) },
          risk,
          candidate: {
            kind, category: "platform", end, camera: end.camera, path: f.path,
            deckDeparture: true, forwardDeparture: direction === forward, endpointChecked: true, supported: true,
            reactionLanding: true, groundedWait: f.grounded_wait, neutralDeath: f.neutral_death, neutralDamage: f.neutral_damage,
          },
        };
      }
    }
  }
}

export function offerDeckDeparture(view, departure) {
  if (!departure) return;
  view.byId.set("depart", { ...departure.move });
  view.orders.depart = departure.move.text;
  view.considered.depart = {
    ...departure.candidate,
    goalRating: progressRating(view.shortGoal, view.from, departure.candidate, departure.move, departure.risk),
  };
  view.risks.depart = departure.risk;
  if (departure.candidate.forwardDeparture) {
    view.recommended = "depart";
    view.courseContext = view.courseContext.split("\n").filter(line => !/^The explorer recommends /i.test(line)).join("\n");
  }
}
