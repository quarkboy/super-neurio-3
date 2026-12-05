// Compound moves: a menu option that is several moves long.
//
// The top options of each menu are played ahead on a copy of the game. After
// the option's own move the copy keeps taking the explorer's suggested move,
// until about two seconds of play have gone by or something comes up that
// should be decided afresh. The option is then offered as the whole chain, with
// where it really ends. The game is deterministic, so choosing the option
// plays out exactly as it did on the copy.
import { copyFileSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { openEncounterHost } from "../emulator/host.ts";
import { position } from "../planner/course-motor.ts";
import { type Chain, type ChainStep, playedMasks, sameMasks, shortLabel } from "./compound-text.ts";
import { numberedCourseMenu } from "./course-menu.ts";
import { copyCheckpoint } from "./deadline-course.ts";
import { openVerifiedCourse } from "./verified-course.ts";

/**
 * A verified course session whose top options are compound.
 * `work` is a folder for the two extra game copies. `chains` is how many of
 * the menu's options are played ahead, `targetFrames` how long a chain aims to be.
 */
export async function openCompoundCourse(live, probe, stage, options, {
  work,
  life = 1,
  targetFrames = 120,
  chains = 3,
  maxSteps = 8,
  budgetMs = Infinity,
}: { work: string; life?: number; targetFrames?: number; chains?: number; maxSteps?: number;
  /** Once a chain has taken this long to play ahead it is offered as it stands. */
  budgetMs?: number }) {
  const session = await openVerifiedCourse(live, probe, stage, options);
  if (!(targetFrames > 0) || chains < 1) return session;
  const hosts: any[] = [];
  const hostAt = async (name: string, logicSteps: boolean) => {
    const dir = join(work, name);
    mkdirSync(join(dir, "run"), { recursive: true });
    // A life lost on the copy restarts it from the same entrance as the real game.
    copyFileSync(join(live.dir, "run/world1.state"), join(dir, "run/world1.state"));
    const host = await openEncounterHost(dir, true, "deferred", undefined, logicSteps);
    hosts.push(host);
    return host;
  };
  // One pair of game copies per chain, so the chains are played ahead side by side.
  type Lane = { game; search; trace: [number, number][] | null };
  const lanes: Lane[] = [];
  try {
    for (let i = 0; i < chains; i++) {
      const lane: Lane = { game: null, search: await hostAt("compound-search-" + i, true), trace: null };
      const game = await hostAt("compound-" + i, false);
      // Every frame the copy plays leaves a point of the chain's path.
      lane.game = { ...game, async next(cmd) {
        const packet = await game.next(cmd);
        if (lane.trace && cmd.op === "step" && (cmd.frames ?? 1) === 1) {
          const at = position(packet);
          lane.trace.push([at.x, at.feet]);
        }
        return packet;
      } };
      lanes.push(lane);
    }
  } catch (error) {
    for (const host of hosts) host.close();
    throw error;
  }

  type Source = { host; packet };
  type Token = { cancelled: boolean };
  /** A chain played ahead on a lane, and the copy that played it, still standing where the chain ends. */
  type Ahead = { chain: Chain | null; fork; lane: Lane; endHash: string; turn: number; open: boolean; state?: Buffer };

  async function playAhead(lane: Lane, source: Source, id: string, view, checkpoint, token: Token): Promise<Ahead> {
    if (source.host.dir !== lane.game.dir)
      copyFileSync(join(source.host.dir, "run/practice.state"), join(lane.game.dir, "run/practice.state"));
    const restored = await lane.game.next({ op: "load", slot: "practice" });
    if (restored.ram !== source.packet.ram || restored.cart !== source.packet.cart) throw Error("The copy differs from the game");
    const fork = await openVerifiedCourse(lane.game, lane.search, stage, {
      ...options, checkpoint: copyCheckpoint(checkpoint, options.topology), log: () => {}, onPreparationPhase: undefined });
    const steps: ChainStep[] = [];
    let frames = 0, stopped: string | undefined, cleared = false, open = true, endHash = "";
    let path: [number, number][] = [], end = view.from;
    let next: { id: string; view; label: string; prepared?: ChainStep["prepared"] } = { id, view, label: "" };
    const trace = [];
    lane.trace = trace;
    const began = performance.now();
    try {
      while (steps.length < maxSteps) {
        if (token.cancelled) throw Error("No longer needed");
        const move = next.view.byId.get(next.id);
        const row = await fork.takeTurn(next.id, next.view);
        const lost = row.respawned || row.approach?.died;
        open = !lost && !fork.finished;
        // A follow-up that costs the life is not part of the offer: the chain ends before it.
        if (lost && steps.length) {
          stopped = "the suggested move after that loses a life";
          break;
        }
        steps.push({ id: next.id, label: next.label, masks: playedMasks(move).slice(), startHash: row.startHash, frames: row.frames,
          ...(next.prepared && { prepared: next.prepared }) });
        frames += row.frames;
        path = trace.slice();
        end = row.to;
        endHash = row.nextHash;
        cleared = fork.won;
        if (!open || row.approach?.endRoom !== row.room || frames >= targetFrames) break;
        // Every further step costs a whole menu on the copy. A run of very short ones (the
        // four-frame coasting suggested in the water under 8-battleship, say) buys little
        // play for that, and a chain that is slow to build holds the real menu up.
        if (steps.length >= 4 && frames < 10 * steps.length) break;
        if (performance.now() - began > budgetMs) break;
        const after = await fork.view();
        const menu = numberedCourseMenu(after, life);
        const suggested = menu.suggested && menu.ids[menu.suggested - 1];
        // Anything that needs a fresh look ends the chain: no clear suggestion, a
        // dangerous one, a fight, a bonus game, or a hint about going in circles.
        if (!suggested || after.preparationSource === "bonus" || after.bossPhase != null || after.alert ||
            menu.hint || after.considered?.[suggested]?.category === "danger") break;
        // Kept as it is now, before the copy moves on.
        const { planning, entry } = copyCheckpoint(fork.checkpoint(), options.topology);
        next = { id: suggested, view: after, label: shortLabel(menu.orders[menu.suggested!]), prepared: { view: after, planning, entry } };
      }
    } finally {
      lane.trace = null;
    }
    const chain = steps.length > 1
      ? { steps, frames, end: { x: end.x, feet: end.feet }, path, ...(cleared && { cleared }), ...(stopped && { stopped }) } : null;
    return { chain, fork, lane, endHash, turn: fork.history.length + 1, open };
  }

  /** Makes the top options of a menu compound. Gives the copies that can go on from where their option ends, likeliest first. */
  async function compound(v, source: Source, checkpoint, token: Token): Promise<Ahead[]> {
    v.compound = new Map<string, Chain>();
    if (v.preparationSource === "bonus") return [];
    const started = performance.now();
    const menu = numberedCourseMenu(v, life);
    // The suggested option first, then the others in the order they are listed.
    const order = [...new Set([menu.suggested && menu.ids[menu.suggested - 1], ...menu.ids].filter(Boolean))] as string[];
    await source.host.next({ op: "save", slot: "practice" });
    const played = await Promise.all(order.slice(0, chains).map(async (id, i) => {
      try {
        const ahead = await playAhead(lanes[i], source, id, v, checkpoint, token);
        if (ahead.chain) v.compound.set(id, ahead.chain);
        return ahead;
      } catch (error) {
        if (process.env.COURSE_DEBUG && !token.cancelled) console.error("Compound move not built:", id, error?.message ?? error);
        return null;
      }
    }));
    // Each copy's game is kept aside: its lane is about to be used for other things.
    const open: Ahead[] = [];
    for (const ahead of played) {
      if (!ahead?.open || token.cancelled || open.some((other) => other.endHash === ahead.endHash && other.turn === ahead.turn)) continue;
      await ahead.lane.game.next({ op: "save", slot: "practice" });
      ahead.state = readFileSync(join(ahead.lane.game.dir, "run/practice.state"));
      open.push(ahead);
    }
    v.compoundMs = performance.now() - started;
    return open;
  }

  // While the player thinks, the copies prepare the menus that follow the compound
  // options, the suggested one first. Whichever of them is chosen, its next menu is then ready.
  type Prepared = { view; planning; entry; aheads: Ahead[] };
  type Job = { hash: string; turn: number; token: Token; result: Prepared | null };
  let prefetch: { jobs: Job[]; done: Promise<void> } | null = null;
  async function prepareNext(ahead: Ahead, token: Token): Promise<Prepared> {
    writeFileSync(join(ahead.lane.game.dir, "run/practice.state"), ahead.state!);
    await ahead.lane.game.next({ op: "load", slot: "practice" });
    const next = await ahead.fork.view();
    if (token.cancelled) throw Error("No longer needed");
    const checkpoint = ahead.fork.checkpoint();
    const { planning, entry } = copyCheckpoint(checkpoint, options.topology);
    const aheads = await compound(next, { host: ahead.lane.game, packet: ahead.fork.packet }, checkpoint, token);
    if (token.cancelled) throw Error("No longer needed");
    return { view: next, planning, entry, aheads };
  }
  function prepareAhead(aheads: Ahead[]) {
    if (!aheads.length || closed) return;
    const jobs: Job[] = aheads.map((ahead) => ({ hash: ahead.endHash, turn: ahead.turn, token: { cancelled: false }, result: null }));
    const done = (async () => {
      for (const [i, job] of jobs.entries()) {
        if (job.token.cancelled) continue;
        job.result = await prepareNext(aheads[i], job.token).catch((error) => {
          if (process.env.COURSE_DEBUG && !job.token.cancelled) console.error("Next menu not prepared ahead:", error?.message ?? error);
          return null;
        });
      }
    })();
    prefetch = { jobs, done };
  }

  const view = session.view, takeTurn = session.takeTurn;
  let built: any = null, closed = false;
  session.view = async () => {
    if (built && !session.finished && built.turn === session.history.length + 1) return built;
    const started = performance.now();
    const ready = prefetch;
    prefetch = null;
    let v: any, aheads: Ahead[] = [];
    if (ready) {
      const here = session.history.at(-1)?.nextHash;
      // Two options of different lengths can end in the same game state: the menu must also be for this turn.
      const turn = session.history.length + 1;
      const job = session.finished ? undefined : ready.jobs.find((job) => job.hash === here && job.turn === turn);
      for (const other of ready.jobs) if (other !== job) other.token.cancelled = true;
      // The copies must have finished before they are used again; the menu wanted is prepared on the way.
      await ready.done;
      if (job?.result) {
        // A menu that does not fit after all is prepared again below; adopt checks before it changes anything.
        try {
          v = session.adopt(job.result.view, job.result.planning, job.result.entry);
          v.preparedAhead = true;
          v.preparationMs = performance.now() - started;
          aheads = job.result.aheads;
        } catch (error) {
          if (process.env.COURSE_DEBUG) console.error("Prepared menu not used:", error?.message ?? error);
          v = undefined;
        }
      }
    }
    if (!v) {
      v = await view();
      if (session.finished) return v;
      aheads = await compound(v, { host: live, packet: session.packet }, session.checkpoint(), { cancelled: false });
      v.preparationMs = performance.now() - started;
    }
    built = v;
    prepareAhead(aheads);
    return v;
  };
  session.takeTurn = async (id, v, meta: Record<string, any> = {}) => {
    const chain: Chain | undefined = v.compound?.get(id);
    let row = await takeTurn(id, v, { ...meta, ...(chain && { compoundSteps: chain.steps.length }), ...(v.preparedAhead && { preparedAhead: true }) });
    if (!chain) return row;
    const rows = [row];
    for (const step of chain.steps.slice(1)) {
      if (session.finished || row.respawned || row.nextHash !== step.startHash) break;
      // The real game is where the copy was, so the menu the copy prepared is this one and the move does the same thing.
      let next: any;
      try {
        next = step.prepared ? session.adopt(step.prepared.view, step.prepared.planning, step.prepared.entry) : await view();
      } catch {
        break;
      }
      const move = next.byId.get(step.id);
      if (!move || !sameMasks(playedMasks(move), step.masks)) break;
      built = next;
      next.compound = new Map();
      row = await takeTurn(step.id, next, { chainedFrom: rows[0].turn, ...(meta.decision != null && { decision: meta.decision }) });
      rows.push(row);
    }
    if (rows.length === 1) return row;
    const pickups = rows.flatMap((r) => r.pickups ?? []);
    return { ...row, turn: rows[0].turn, from: rows[0].from, start: rows[0].start, startHash: rows[0].startHash,
      inputs: rows.flatMap((r) => r.inputs), frames: rows.reduce((sum, r) => sum + r.frames, 0),
      motionFrames: rows.reduce((sum, r) => sum + r.frames, 0) - row.frames + row.motionFrames,
      ...(pickups.length && { pickups }), chained: rows.length,
      outcome: [...rows.slice(0, -1).flatMap((r) => r.pickups ?? []), row.outcome].join(" ") };
  };
  /** Decisions made so far: a compound move is one, however many moves it played. */
  session.decisions = () => session.history.filter((row) => row.chainedFrom == null).length;
  const close = session.close;
  session.close = () => {
    closed = true;
    for (const job of prefetch?.jobs ?? []) job.token.cancelled = true;
    close?.();
    for (const host of hosts) host.terminate();
  };
  return session;
}
