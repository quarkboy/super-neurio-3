// Gary's decisions inside a stage. One action, `mario_move`, is registered when
// Mario enters the stage and stays as it is until he leaves. Each decision is
// a force whose state lists the numbered moves on offer; `mario_move` takes one of
// those numbers. It is answered as soon as the number is known to be on the
// menu, before the move plays; how the move went opens the next decision.
//
// With `impatient`, a decision does not wait for an answer once the stream is
// about to run out of frames: a move is picked for Mario and the game goes on.
// Two rules keep her from falling behind for good once that happens:
// - Only one force is ever out. Gary queues forces instead of replacing them,
//   so a force sent for every automatic decision would have her answer each
//   one in turn, further behind each time. When the answer to the one force
//   out arrives too late, it is accepted with a note saying so (a failure
//   would be retried against that old list).
// - Automatic decisions carry on, without asking her, until the stream has
//   built up some buffer again (`caughtUp`). Only then is she forced, so she
//   has time to answer before the stream is about to pause once more.
//
// Every force carries a decision number, and `mario_move` must give it back. A move
// for an earlier decision (sent late, or sent twice) is refused, never played
// against the menu that happens to be open now.
import { FORMS } from "../campaign/map.ts";
import { CourseGoalContext, numberedCourseMenu } from "../course/course-menu.ts";
import { bossObjective } from "../planner/course-motor.ts";
import { RAM, ram } from "../smb3/memory.ts";
import { actorName } from "../smb3/smb3.ts";
import type { Action, GaryLink } from "./gary-link.ts";

export const levelActions: Action[] = [
  { name: "mario_move", description: "Make one of the numbered moves offered for Mario's current position. " +
      "`decision` is the decision number given with the list of moves; `number` is the move's number in that list.",
    schema: { type: "object", properties: { decision: { type: "integer", minimum: 1 }, number: { type: "integer", minimum: 1 } },
      required: ["decision", "number"] } },
];

const article = (name: string) => (/^[aeiou]/i.test(name) ? "an " : "a ") + name;
const seconds = (frames: number) => {
  const n = Math.max(1, Math.round(frames / 60));
  return n + (n === 1 ? " second" : " seconds");
};

/** Adds "no buttons for 30 frames" to a decision's moves, for when nobody answers in time, and returns its id. */
export function addAutoWait(view) {
  view.byId.set("autoWait30", { kind: "wait", masks: Array(30).fill(0), text: "Wait 30 frames" });
  return "autoWait30";
}

/** Mario's condition, stated outright, for the state of a decision. */
export function conditions(packet, entering = false) {
  const r = ram(packet);
  // While a stage opens the game has not yet dressed Mario; the form he had on the map is the one he gets.
  const form = FORMS[entering && !r[RAM.PLAYER_SUIT] ? r[0x746] : r[RAM.PLAYER_SUIT]] ?? "small";
  const flies = r[RAM.PLAYER_SUIT] === 3 || r[RAM.PLAYER_SUIT] === 5;
  return [
    `Mario is ${form}.`,
    r[RAM.IN_WATER] && "He is in water and swims: there is no ground to stand on, and each jump press is a stroke upward.",
    r[RAM.STAR_TIMER] && `He is invincible from a Starman for about ${seconds(r[RAM.STAR_TIMER] * 2)} more.`,
    r[RAM.PSWITCH_TIMER] && "A P-switch is running: bricks are coins and coins are bricks until it runs out.",
    r[RAM.FLY_TIMER] ? `He is flying, with about ${seconds(r[RAM.FLY_TIMER] * 2)} of flight left.`
      : flies && r[RAM.POW_RUN] === 127 && "His P-meter is full: he can take off and fly.",
    r.subarray(RAM.OBJ_STATE, RAM.OBJ_STATE + 5).includes(4) && "He is carrying a shell.",
    // A Boo's rule is not something a menu of moves shows: say it while one is about.
    [0, 1, 2, 3, 4].some((slot) => r[0x661 + slot] === 2 && r[0x671 + slot] === 0x2f) &&
      "A Boo is near: it stays still while Mario faces it and comes after him when he looks away.",
  ].filter(Boolean).join(" ");
}

/**
 * Watches the game frame by frame for enemies Mario beats, which are over too
 * quickly to see by comparing one decision with the next. Feed it every frame
 * played; take() gives the messages since it was last asked.
 */
export function enemyWatch() {
  let last: Buffer | null = null,
    bossHits: number | null = null;
  const bosses: string[] = [];
  // How often each thing happened to each kind of enemy since take() was last called.
  const counts = new Map<string, { verb: string; name: string; tail: string; count: number }>();
  const note = (verb: string, id: number, tail = "") => {
    const known = actorName(id);
    const name = !known || /^actor /i.test(known) ? "enemy" : known;
    const key = verb + name + tail;
    const entry = counts.get(key) ?? { verb, name, tail, count: 0 };
    entry.count++;
    counts.set(key, entry);
  };
  const shelled = (id: number) => /koopa|buzzy|spiny/i.test(actorName(id) ?? "");
  return {
    observe(packet) {
      const r = Buffer.from(packet.ram, "base64");
      if (!r[0x70a]) {
        last = null;
        return;
      }
      if (last)
        for (let slot = 0; slot < 5; slot++) {
          const was = last[0x661 + slot], now = r[0x661 + slot], id = last[0x671 + slot];
          if (was === now || r[0x671 + slot] !== id) continue;
          // Object states: 2 active, 3 stomped flat or into its shell, 5 kicked, 6 knocked off the screen, 7 squashed.
          if (was === 2 && (now === 3 || now === 7)) note("stomped", id, now === 3 && shelled(id) ? " into its shell" : "");
          // A flattened enemy leaving is the end of a stomp already told, not a second defeat.
          else if (now === 6 && (was === 2 || was === 5 || (was === 3 && shelled(id)))) note("defeated", id);
        }
      const boss = bossObjective(packet);
      const hits = boss && ["boom", "koopaling"].includes(boss.kind) ? boss.hits : null;
      if (hits != null && bossHits != null && hits > bossHits && hits <= 3) bosses.push(`Mario stomped ${boss.name}: ${hits} of 3.`);
      bossHits = hits;
      last = r;
    },
    take() {
      const lines = [...counts.values()].map(({ verb, name, tail, count }) => count === 1
        ? `Mario ${verb} ${article(name)}${tail}.`
        : `Mario ${verb} ${count} ${name}s${tail.replace("its shell", "their shells")}.`);
      counts.clear();
      return [...lines, ...bosses.splice(0)];
    },
  };
}

/** What happened to Mario between two decisions that is worth telling, as short context messages. */
export function events(before, after, row, stage: string, { entering = false, over = false } = {}) {
  const a = Buffer.from(before.ram, "base64"), b = Buffer.from(after.ram, "base64");
  const was = FORMS[a[0xed]] ?? "small", now = FORMS[b[0xed]] ?? "small";
  const messages: string[] = [];
  const pickups: string[] = (row?.pickups ?? []).map((text: string) => text.replace(/^Collected /, "").replace(/\.$/, ""));
  const died = /ended in death/.test(row?.outcome ?? "");
  for (const item of pickups)
    messages.push(`Mario collected ${article(item)}` + (item === "Starman" ? " and is invincible for a short while."
      : now !== was ? ` and is now ${now}.` : "."));
  // The game dresses Mario as a stage opens and undresses him as it ends; neither is news.
  if (!pickups.length && !died && !entering && !over && b[0xed] !== a[0xed])
    messages.push(b[0xed] === 0 || (a[0xed] > 1 && b[0xed] === 1)
      ? `Mario was hit and is now ${now}.` : `Mario is now ${now}.`);
  if (!a[0x567] && b[0x567]) messages.push("Mario pressed a P-switch: bricks are coins and coins are bricks for a short while.");
  if (!a[0x575] && b[0x575] && !died) messages.push("Mario is in the water now and swims.");
  if (a[0x575] && !b[0x575] && !died) messages.push("Mario is out of the water.");
  if (died) messages.push(`Mario lost a life in ${stage}.`);
  return messages;
}

/**
 * Plays one visit to a stage. `session` is a course session (view, takeTurn,
 * history, finished, sent). Returns when the session finishes or `maxTurns`
 * decisions have been made.
 */
export async function playLevelWithGary(link: GaryLink, session, {
  life = 1,
  maxTurns = Infinity,
  priority = "medium" as "low" | "medium" | "high",
  silent = false,
  stage = "the stage",
  // False when taking a visit up again after a dropped connection.
  announce = true,
  // When the stream is about to pause: what to do without waiting for an answer
  // ("first": move 1, "random": any move, "wait": no buttons for 30 frames), or "off".
  autoPick = (() => "off") as () => "off" | "first" | "random" | "wait",
  // Gives a promise that resolves when the stream is about to pause, and a way to stop watching.
  impatient = null as null | (() => { promise: Promise<unknown>; cancel(): void }),
  // True once the stream has enough buffered again to give her time to answer.
  caughtUp = (() => true) as () => boolean,
  onAutoPick = (_decision: number, _did: string) => {},
  // An enemyWatch() that is being fed the frames this session plays.
  enemies = null as ReturnType<typeof enemyWatch> | null,
  // Decision numbers run on through the whole game, so one from an earlier stage is never taken for a current one.
  counter = { decision: 0 } as { decision: number; outstanding?: { decision: number; at: number } | null; catchingUp?: boolean },
} = {}) {
  const goals = new CourseGoalContext();
  // Decisions made without her, by number, with what was done.
  const automatic = new Map<number, string>();
  const over = (decision: number) => automatic.has(decision)
    ? `Decision ${decision} was made for you (${automatic.get(decision)}) because the stream was about to pause.`
    : `You already chose a move for decision ${decision}.`;
  let made = 0,
    pickedFor = "";
  link.refuseQueued("Mario has only just entered the stage.");
  // The force still unanswered, if any. Entering a stage (or reconnecting) clears any earlier one.
  counter.outstanding = null;
  await session.ready?.();
  if (announce) await link.context(`Mario enters ${stage}.`, true);
  while (!session.finished && made < maxTurns) {
    const view = await session.view();
    const menu = numberedCourseMenu(view, life);
    view.garyMenu = menu;
    const moves = Object.entries(menu.orders).map(([n, text]) => `${n}. ${text}`).join("\n");
    const lastOutcome = session.history.at(-1)?.outcome;
    const decision = ++counter.decision;
    const state = ["Decision " + decision + ".", conditions(session.packet, made === 0), menu.observation, pickedFor,
      lastOutcome && "Last move: " + lastOutcome, "Moves:", moves]
      .filter(Boolean).join("\n");
    const current = `This is decision ${decision}. The moves are:\n${moves}`;
    for (const message of goals.updates(menu)) {
      goals.account(message);
      await link.context(message, true);
    }
    goals.account(state);
    const started = performance.now();
    const force = async () => {
      await link.force({ query: "What is Mario's next move?", state, ephemeral: true,
        priority: view.alert ? "high" : priority, silent });
      counter.outstanding = { decision, at: performance.now() };
    };
    const menuWallMs = view.pauseStart == null ? undefined : performance.now() - view.pauseStart;
    session.sent?.(view, menuWallMs);
    let chosen: number | undefined,
      order: string | undefined;
    pickedFor = "";
    const mode = autoPick();
    const pickForHer = () => {
      // Never the option that gives the life up, which is last when it is offered.
      const count = menu.choices ?? Object.keys(menu.orders).length;
      if (mode === "wait") order = addAutoWait(view);
      else chosen = mode === "random" ? 1 + Math.floor(Math.random() * count) : 1;
      automatic.set(decision, order ? "Mario waited for 30 frames" : "move " + chosen);
      pickedFor = over(decision);
      counter.catchingUp = true;
      onAutoPick(decision, automatic.get(decision)!);
    };
    // The answer to an earlier force, after the game has moved on: it ends that force and is not played.
    const tooLate = (id: string, args: Record<string, unknown>) => {
      const late = Number.isInteger(args.decision) && (args.decision as number) < decision
        ? over(args.decision as number) : `That was for an earlier list of moves; the game has moved on to decision ${decision}.`;
      link.result(id, true, late + " The next list of moves follows.");
      counter.outstanding = null;
    };
    const stale = () => counter.outstanding != null && counter.outstanding.decision !== decision;
    // Whatever arrived while the last move played is the answer to the force still out.
    while (stale()) {
      const queued = link.take();
      if (!queued) break;
      tooLate(queued.id, queued.args);
    }
    // A force unanswered this long has been given up on by the other side.
    if (stale() && performance.now() - counter.outstanding!.at > 30000) counter.outstanding = null;
    if (mode !== "off" && counter.catchingUp && !caughtUp()) {
      // Still rebuilding the buffer: go on without asking.
      pickForHer();
    } else {
      counter.catchingUp = false;
      if (counter.outstanding == null) await force();
      const low = mode !== "off" ? impatient?.() : null;
      while (chosen === undefined && order === undefined) {
        const incoming = await link.next(low?.promise);
        if (!incoming) {
          // No answer in time. The force stays out; nothing new is forced until it is answered.
          pickForHer();
          break;
        }
        const { id, name, args } = incoming;
        const valid = name === "mario_move" && args.decision === decision &&
          Number.isInteger(args.number) && Boolean(menu.orders[args.number as number]);
        if (valid) {
          chosen = args.number as number;
          counter.outstanding = null;
          link.result(id, true);
        } else if (stale()) {
          tooLate(id, args);
          await force();
        } else if (name !== "mario_move") {
          link.result(id, false, `There is no action called ${name} inside a stage. Use mario_move.`);
        } else if (!Number.isInteger(args.decision)) {
          link.result(id, false, "Give the decision number with your move. " + current);
        } else if ((args.decision as number) < decision) {
          link.result(id, false, over(args.decision as number) + " " + current);
        } else if ((args.decision as number) > decision) {
          link.result(id, false, `Decision ${args.decision} has not come up yet. ` + current);
        } else {
          link.result(id, false, "No move has that number. " + current);
        }
      }
      low?.cancel();
    }
    const elapsedMs = Math.round(performance.now() - started);
    const before = session.packet;
    const row = await session.takeTurn(order ?? menu.ids[chosen! - 1], view, {
      elapsedMs, prompt: state, decision, selectedNumber: chosen, ...(automatic.has(decision) && { autoPicked: mode }), menuIds: menu.ids, numberedOrders: menu.orders,
      levelGoal: menu.levelGoal, roomGoal: menu.roomGoal, shortGoal: view.shortGoal,
      suggestedNumber: menu.suggested, numberedHint: menu.hint,
      ...(menuWallMs !== undefined && { menuWallMs }),
    });
    made++;
    // Things worth a remark go out as context she may speak about.
    const told = events(before, session.packet, row, stage, { entering: made === 1, over: session.finished });
    for (const message of [...(enemies?.take() ?? []), ...told])
      await link.context(message, false);
    if (session.won) await link.context(`Mario cleared ${stage}.`, false);
    // Anything sent while the move played belongs to no decision.
    // While a force is still out, what arrives is its answer; the next decision deals with it.
    if (counter.outstanding == null) link.refuseQueued(over(decision) + " Wait for the next list of moves.");
  }
  return made;
}
