import assert from "node:assert/strict";
import { copyFileSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { openEncounterHost } from "../emulator/host.ts";
import { findDeckDeparture, offerDeckDeparture } from "../planner/deck-departure.ts";
import { sha256Hex as digest, stateDigest } from "../shared/hash.ts";
import { menuPaths } from "../stream/watch.ts";
import {
  bonusMenu,
  enrichQuick,
  presentMenu,
  quickMenu,
} from "./decision-menu.ts";
import { openDirectedCourse } from "./directed-course.ts";

// Leave time for the SDK socket and Gary's event loop after an uncached search.
export const fallbackBudgetMs = 125;
const statePath = (d, slot) => join(d, "run", slot + ".state");
async function checkpointKey(host) {
  await host.next({ op: "save", slot: "practice", forecast_key: true });
  return digest(readFileSync(join(host.dir, "run/practice.key")));
}

// Preserve method prototypes and shared references (e.g. a remembered actor).
// The static topology and immutable distance functions are shared. Runtime
// maps, tiles, actor memory and provisional routes belong to the fork.
export function forkCopy(value, memo) {
  if (value === null || typeof value !== "object") return value;
  if (memo.has(value)) return memo.get(value);
  if (Buffer.isBuffer(value)) return Buffer.from(value);
  if (ArrayBuffer.isView(value) && "slice" in value && typeof value.slice === "function")
    return value.slice();
  const copy =
    value instanceof Map
      ? new Map()
      : value instanceof Set
        ? new Set()
        : Array.isArray(value)
          ? []
          : Object.create(Object.getPrototypeOf(value));
  memo.set(value, copy);
  if (value instanceof Map)
    for (const [k, v] of value) copy.set(forkCopy(k, memo), forkCopy(v, memo));
  else if (value instanceof Set)
    for (const v of value) copy.add(forkCopy(v, memo));
  else for (const k of Object.keys(value)) copy[k] = forkCopy(value[k], memo);
  return copy;
}
export function copyCheckpoint(cp, topology) {
  const memo = new Map([
    [cp.pending, cp.pending],
    [cp.history, cp.history.slice()],
    [cp.packet, cp.packet],
  ]);
  if (topology) memo.set(topology, topology);
  return forkCopy(cp, memo);
}
function boundedWait(promise, deadline) {
  let timer: any;
  return Promise.race([
    promise,
    new Promise((resolve) => {
      timer = setTimeout(resolve, Math.max(0, deadline - performance.now()));
    }),
  ]).finally(() => clearTimeout(timer));
}

// Both the controller-visible state and the emulator key must agree. Keep the
// planning snapshot paired with the menu that produced it.
export function matchingPrefetch(job, signature, stateHash) {
  const result = job?.result;
  return result && signature && result.hash === signature && result.v.hash === stateHash ? result : null;
}

export async function openDeadlineCourse(
  live,
  probe,
  stage,
  options,
  work,
  watch,
  compact = true,
): Promise<Record<string, any>> {
  const hosts = [];
  async function hostAt(name, logicSteps = false) {
    const dir = join(work, name);
    mkdirSync(join(dir, "run"), { recursive: true });
    copyFileSync(statePath(live.dir, "world1"), statePath(dir, "world1"));
    const host = await openEncounterHost(dir, true, "deferred", undefined, logicSteps);
    hosts.push(host);
    return host;
  }
  let fast: any, shadow: any, search: any, alternate: any, alternateSearch: any;
  try {
    fast = await hostAt("deadline");
    shadow = await hostAt("prefetch");
    search = await hostAt("prefetch-search", true);
    alternate = await hostAt("alternates");
    alternateSearch = await hostAt("alternate-search", true);
  } catch (err) {
    for (const h of hosts) h.close();
    throw err;
  }
  let root: any,
    bytes: any,
    signature: any,
    selected: any,
    cycle: any,
    fastBusy = false,
    closed = false,
    checkpointPending: any;
  const activeLanes = new Set();
  function guarded(host, job) {
    return {
      ...host,
      async next(cmd) {
        if (job.cancelled || closed) throw Error("Branch cancelled");
        const p = await host.next(cmd);
        if (job.cancelled || closed) throw Error("Branch cancelled");
        return p;
      },
    };
  }
  async function forecast(job, cp, order, source, lane, searchLane) {
    const checkpoint = copyCheckpoint(cp, options.topology);
    const a = guarded(lane, job),
      b = guarded(searchLane, job);
    writeFileSync(statePath(a.dir, "practice"), source);
    const p = await a.next({ op: "load", slot: "practice" });
    assert.equal(p.ram, cp.packet.ram);
    assert.equal(p.cart, cp.packet.cart);
    const fork = await openDirectedCourse(a, b, stage, {
      ...options,
      checkpoint,
      deferLoopGuidance: true,
      log: () => {},
      onPreparationPhase: undefined,
    });
    const row = await fork.takeTurn(order, cp.pending);
    if (fork.finished || row.respawned) return;
    const hash = await checkpointKey(a);
    const successor = readFileSync(statePath(a.dir, "practice"));
    const v = quickMenu(fork, stage, row);
    job.result = {
      hash,
      v,
      packet: fork.packet,
      history: fork.history,
      planning: forkCopy(
        fork.planningState(),
        new Map([[options.topology, options.topology]]),
      ),
      kind: "partial",
    };
    if (!Number.isFinite(v.gx)) return;
    if (job.rank===1) {
      job.departure = await findDeckDeparture(a,fork.packet,v.gx,options.samples,()=>!job.cancelled && !closed);
      if (job.departure) job.improved.resolve();
    }
    await enrichQuick(
      v,
      a,
      fork.packet,
      options.samples,
      performance.now() + 110,
      () => !job.cancelled && !job.adopted,
    );
    job.refine = async () => {
      await a.next({ op: "load", slot: "practice" });
      const full = await fork.view();
      if (!job.cancelled) {
        job.result = {
          hash,
          v: full,
          packet: fork.packet,
          history: fork.history,
          planning: fork.planningState(),
          kind: "full",
        };
        job.improved.resolve();
      }
    };
    job.successor = successor;
  }
  async function runQueue(group, cp, source, lane, searchLane, entries) {
    if (
      activeLanes.has(lane) ||
      group.started.has(lane) ||
      closed ||
      cycle !== group
    )
      return;
    group.started.add(lane);
    activeLanes.add(lane);
    try {
      for (const [order, job] of entries) {
        if (job.cancelled || closed || cycle !== group) continue;
        job.promise = forecast(job, cp, order, source, lane, searchLane).catch(
          (err) => {
            if (!job.cancelled && !closed)
              console.warn("Prefetch failed:", order, err.message);
          },
        );
        await job.promise;
      }
      for (const [, job] of entries) {
        if (job.cancelled || closed || cycle !== group || !job.refine) continue;
        writeFileSync(statePath(lane.dir, "practice"), job.successor);
        job.promise = job.refine().catch((err) => {
          if (!job.cancelled && !closed)
            console.warn("Prefetch refinement:", err.message);
        });
        await job.promise;
      }
    } finally {
      activeLanes.delete(lane);
      if (cycle !== group) cycle?.kick?.();
    }
  }
  return {
    get history() {
      return root?.history ?? [];
    },
    get seen() {
      return root?.planningState().seen;
    },
    carryOver() {
      return root?.carryOver();
    },
    get packet() {
      return root?.packet;
    },
    get finished() {
      return root?.finished ?? false;
    },
    get won() {
      return root?.won ?? false;
    },
    get outcome() {
      return root?.outcome ?? "";
    },
    async ready() {
      if (root) return;
      const entrance = await openDirectedCourse(shadow, search, stage, {
        ...options,
        // The rehearsal learns on its own copy of what earlier visits found.
        carried: options.carried && forkCopy(options.carried, new Map<unknown, unknown>([
          [options.carried.history, options.carried.history.slice()], [options.topology, options.topology]])),
        deferLoopGuidance: true,
        log: () => {},
      });
      const hash = await checkpointKey(shadow);
      selected = {
        rank: -1,
        result: {
          hash,
          v: bonusMenu(entrance, stage) ?? (await entrance.view()),
          planning: entrance.planningState(),
        },
      };
      root = await openDirectedCourse(live, probe, stage, options);
    },
    async view() {
      const start = root.pausedAt,
        until = start + fallbackBudgetMs;
      checkpointPending = checkpointKey(live).then((hash) => ({
        hash,
        source: readFileSync(statePath(live.dir, "practice")),
      }));
      const snapshot = await boundedWait(checkpointPending, until);
      signature = snapshot?.hash;
      bytes = snapshot?.source;
      const job = selected;
      const stateHash = stateDigest(root.packet);
      if (!job?.result && job?.promise)
        await boundedWait(job.promise, Math.min(until, performance.now() + 15));
      let adopted = matchingPrefetch(job, signature, stateHash);
      let v: any;
      if (adopted) {
        v = adopted.v;
        job.adopted = true;
      } else {
        v = quickMenu(root, stage, root.history.at(-1));
        if (job && (job.result || !signature)) job.cancelled = true;
      }
      // A verified steering tap alone does not cover a crossing or a wait.
      if (!adopted || (!job?.departure && v.scrolling && adopted.kind === "partial" &&
          !Object.entries(v.considered as Record<string, any>).some(([id,c]) => c.footingChecked && c.category !== "danger" &&
            v.byId.get(id).masks.length > 8))) {
        let active = true;
        if (
          bytes &&
          Number.isFinite(v.gx) &&
          !fastBusy &&
          performance.now() < until
        ) {
          fastBusy = true;
          const source = bytes,
            p = root.packet;
          const task = (async () => {
            writeFileSync(statePath(fast.dir, "practice"), source);
            await fast.next({ op: "load", slot: "practice" });
            if (active)
              await enrichQuick(
                v,
                fast,
                p,
                options.samples,
                until,
                () => active,
              );
          })().finally(() => {
            fastBusy = false;
          });
          await boundedWait(job?.improved && !job.cancelled ? Promise.race([task,job.improved.promise]) : task, until);
        }
        active = false;
      }
      // Refinement can finish while the fallback host is checking moves.
      // Adopt its menu and planning state together before closing the branch.
      const latest = matchingPrefetch(job, signature, stateHash);
      if (latest && latest !== adopted &&
          (latest.kind === "full" || (!adopted && (job.departure || latest.v.candidateCount > v.candidateCount)))) {
        adopted = latest;
        v = latest.v;
        v.prefetchUpgraded = latest.kind === "full";
      }
      if (adopted) offerDeckDeparture(v,job.departure);
      if (cycle) for (const j of cycle.values()) j.cancelled = true;
      cycle = null;
      selected = null;
      v.pauseStart = start;
      v.prefetchRank = adopted ? job.rank : 0;
      v.preparationSource = adopted
        ? (adopted.kind ?? "entrance")
        : job?.result && !latest
          ? "state mismatch"
          : job?.promise
            ? "unfinished"
            : "miss";
      presentMenu(v, root.packet, [], compact, stage.id, options.previousTurns?.concat(root.history) ?? root.history);
      v.preparationMs = performance.now() - start;
      return root.install(v, adopted?.planning);
    },
    sent(v, ms) {
      watch?.update({
        phase: "Gary is deciding",
        turn: v.turn,
        goal: v.screenGoal,
        goalRoom: v.roomKey, shortGoal: v.shortGoal, levelGoal: v.aim, roomGoal: v.roomGoal,
        hint: v.garyMenu?.hint ?? v.loopGuidance?.hint,
        suggested: v.noSuggestion ? null : v.garyMenu?.suggested ?? v.recommended,
        menuWallMs: ms,
        orders: v.garyMenu?.orders ?? v.orders,
        paths: menuPaths(v, v.garyMenu),
        choice: null,
      });
      if (!bytes) return;
      const group: Map<string, any> & { started?: Set<any>; kick?: () => void } = new Map(
        v.ranked
          .slice(0, 3)
          .map((id, i) => [id, { rank: i + 1, cancelled: false, improved:Promise.withResolvers() }]),
      );
      group.started = new Set();
      cycle = group;
      const cp = root.checkpoint(),
        source = bytes;
      const entries = [...group];
      group.kick = () => {
        for (const [lane, helper, jobs] of [
          [shadow, search, entries.slice(0, 1)],
          [alternate, alternateSearch, entries.slice(1)],
        ])
          void runQueue(group, cp, source, lane, helper, jobs).catch((err) =>
            console.warn("Prefetch:", err.message),
          );
      };
      setImmediate(group.kick);
    },
    expectedOrders(order) {
      const job = cycle?.get(order), next = job?.result;
      if (!next?.packet) return null;
      const view = forkCopy(next.v,new Map());
      offerDeckDeparture(view,job.departure);
      const preview = presentMenu(view, next.packet, [], compact, stage.id, options.previousTurns?.concat(next.history) ?? next.history);
      return Object.keys(preview.orders);
    },
    async takeTurn(order, v, meta) {
      await checkpointPending;
      selected = cycle?.get(order);
      if (cycle)
        for (const [id, j] of cycle)
          if (id !== order || !j.promise) j.cancelled = true;
      watch?.update({
        phase: "Playing",
        choice: String(meta?.selectedNumber ?? order),
        replyMs: meta?.elapsedMs,
        last: "Gary chose " + (meta?.selectedNumber ?? order) + " · " +
          (v.garyMenu?.orders[meta?.selectedNumber] ?? v.orders[order]),
      });
      return root.takeTurn(order, v, {
        ...meta,
        prefetchRank: v.prefetchRank,
        preparationSource: v.preparationSource,
        ...(v.prefetchUpgraded && {prefetchUpgraded:true}),
        offered: Object.keys(v.orders).length,
        cachedRoute: Boolean(v.cachedRoute),
        retainedByShortlist: v.compactChoices.has(order),
        shortlistRevision: v.shortlistRevision,
      });
    },
    close() {
      closed = true;
      if (cycle) for (const j of cycle.values()) j.cancelled = true;
      for (const h of hosts) h.terminate();
    },
  };
}
