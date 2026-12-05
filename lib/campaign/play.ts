// One unbroken game: power-on, title, world map, each stage Mario enters,
// and back to the map after a clear or a death. Nothing is reloaded, so
// lives, power-ups, cards and the map all carry on as the game keeps them.
//
// The caller supplies who decides: chooseMap() picks a destination on the
// map, and playStage() plays one visit to a stage through a course session.

import { copyFileSync, mkdirSync } from "node:fs";
import { join } from "node:path";
import { openEncounterHost } from "../emulator/host.ts";
import { prepareSectors } from "../planner/course-sectors.ts";
import { evidence } from "../smb3/state.ts";
import { boardAirship } from "./entrances.ts";
import { airshipLine, describeItems, type Item, type MapView, mapPlaces, type Place, stageAt, stageName, useItem } from "./map.ts";
import { type Stage, stages } from "./stages.ts";

export { type MapView, stageAt, stageName } from "./map.ts";

/** One stop on the map: what is there now, and a way to use an item before choosing where to go. */
export type MapTurn = {
  readonly view: MapView;
  /** Things that happened since the last stop on the map and are worth telling the player, such as the airship flying off. */
  readonly notices: string[];
  useItem(item: Item): Promise<{ ok: boolean; message: string }>;
};

const readyMap = (raw) => !raw.tileset && raw.renderer === 0xc0 && raw.mapOperation === 13 && !raw.mapTravel;

export type StageVisit = { stage: Stage; won: boolean; died: boolean; outcome: string; decisions: number };

export async function playCampaign({
  work,
  watch = null,
  world = 1,
  lives = null as number | null,
  startItems = null as number[] | null,
  startState = null as string | null,
  waitForStart = null as null | (() => Promise<{ world?: number; lives?: number | null; oneWorld?: boolean; startState?: string | null; maxVisits?: number } | void>),
  signal = undefined as AbortSignal | undefined,
  maxVisits = 400,
  oneWorld = false,
  maxContinues = 3,
  continueLives = null as number | null,
  chooseMap,
  playStage,
  log = (_row: Record<string, unknown>) => {},
}: {
  work: string;
  watch?: any;
  world?: number;
  lives?: number | null;
  /**
   * Called with the game at the title screen; the game starts when it resolves, with any settings it gives.
   * `lives: null` leaves the lives as they are; `startState` and `maxVisits` are as the options of those names
   * (a state saved at a stage's entrance and one visit play that stage alone).
   */
  waitForStart?: null | (() => Promise<{ world?: number; lives?: number | null; oneWorld?: boolean; startState?: string | null; maxVisits?: number } | void>);
  /** Aborting it stops the campaign at the next frame. */
  signal?: AbortSignal;
  /** Development aid: a saved game on the world map to carry on from, in place of a new game. */
  startState?: string | null;
  /** Development aid: item ids to start with. */
  startItems?: number[] | null;
  maxVisits?: number;
  /** End the game when the starting world is cleared. */
  oneWorld?: boolean;
  maxContinues?: number;
  /** Development aid: lives to set after each Continue, in place of the game's own. */
  continueLives?: number | null;
  /** Returns the id of the place to go to. */
  chooseMap: (turn: MapTurn) => Promise<string>;
  /** `carried` is what earlier visits to this stage learned; return the session's carryOver() as `carry`. */
  playStage: (visit: { stage: Stage; live; probe; topology; dir: string; visit: number; world: number; lives: number; carried }) =>
    Promise<{ won: boolean; outcome: string; decisions: number; carry? }>;
  log?: (row: Record<string, unknown>) => void;
}) {
  mkdirSync(join(work, "live/run"), { recursive: true });
  let live = await openEncounterHost(join(work, "live"), true, "deferred");
  if (watch) live = watch.wrap(live);
  // Count every frame played, whoever steps the game.
  let frames = 0;
  const counted = live.next;
  live = { ...live, next: (cmd) => {
    // A reset stops the game at its next step, whoever is stepping it.
    if (signal?.aborted) throw Error("Campaign reset");
    if (cmd.op === "step") frames += cmd.frames;
    return counted(cmd);
  } };
  const visits = new Map<string, number>();
  // What the sessions of earlier visits learned, by stage, until the stage is cleared.
  const learned = new Map<string, unknown>();
  // Where the airship was last seen away from its castle, to tell when it has flown off (again).
  let airshipSpot = "";
  const record: StageVisit[] = [];
  let packet: any,
    continues = 0,
    deaths = 0,
    outcome = "";
  const one = async (mask = 0) => {
    if (signal?.aborted) throw Error("Campaign reset");
    packet = await live.next({ op: "step", mask, frames: 1, preview: false });
    return packet;
  };
  const raw = () => evidence(packet);

  // Whatever the game shows between a stage and the map: tallies, the king,
  // the letter, a lost life, game over. Tap A now and then to move it along.
  // With `encounter` set, Mario standing in a stage with no clock is a second
  // encounter that began by itself (a wandering enemy walked onto him as the
  // first one ended), and "stage" is returned for it to be played.
  async function untilMap(encounter = false): Promise<boolean | "stage"> {
    let waited = 0,
      over = 0,
      idle = 0;
    for (let n = 0; n < 14000; n++) {
      const r = raw();
      if (encounter) {
        const ram = Buffer.from(packet.ram, "base64");
        const playing = r.tileset && r.renderer === 0xc0 && !ram[0x5ee] && !ram[0x5ef] && !ram[0x5f0];
        idle = playing ? idle + 1 : 0;
        if (idle >= 600) return "stage";
      }
      if (readyMap(r)) {
        if (over >= 100 && continueLives) {
          await live.next({ op: "campaign_starting_lives", lives: continueLives });
          await one();
        }
        return true;
      }
      let mask = 0;
      if (!r.tileset && (r.lives === 0 || r.lives === 255)) {
        // Game over: Continue.
        over++;
        if (over === 100 && ++continues > maxContinues) {
          outcome = `Game over ${continues} times.`;
          return false;
        }
        if (over > 60 && over % 40 === 0) mask = over % 80 === 0 ? 8 : 1;
      } else if ([15, 16, 17].includes(r.tileset)) {
        // A card or picture game nobody is playing: press and move on until it ends.
        if (++waited % 40 === 0) mask = waited % 80 === 0 ? 128 : 1;
      } else if (!r.tileset) {
        // A map animation, the king's room, the letter.
        if (++waited > 120 && waited % 45 === 0) mask = 1;
      } else if (r.renderer !== 0xc0 && !(r.renderer === 0xa0 && [2, 10].includes(r.tileset))) {
        if (++waited > 180 && waited % 45 === 0) mask = 1;
      }
      // Otherwise Mario is still in a stage the session gave up on: its clock runs out.
      await one(mask);
    }
    outcome = "The game did not return to the map.";
    return false;
  }

  try {
    watch?.update({ stage: "Title", phase: "Starting the game", turn: null, orders: {}, paths: {}, choice: null, last: "" });
    await one();
    // Through the opening to the title screen's menu, and wait there.
    for (const [mask, count] of [[0, 120], [8, 2], [0, 35]])
      for (let i = 0; i < count; i++) await one(mask);
    if (waitForStart) {
      watch?.update({ phase: "Waiting at the title screen" });
      watch?.rest();
      const chosen = await waitForStart();
      if (signal?.aborted) throw Error("Campaign reset");
      if (chosen) {
        world = chosen.world ?? world;
        lives = chosen.lives === undefined ? lives : chosen.lives;
        oneWorld = chosen.oneWorld ?? oneWorld;
        startState = chosen.startState ?? startState;
        maxVisits = chosen.maxVisits ?? maxVisits;
      }
      watch?.update({ phase: "Starting the game" });
    }
    for (const [mask, count] of [[8, 2], [0, 52]])
      for (let i = 0; i < count; i++) await one(mask);
    if (world > 1) await live.next({ op: "title_world_fixture", world });
    for (let n = 0; n < 900 && !readyMap(raw()); n++) await one();
    if (!readyMap(raw())) throw Error("The game did not reach the world map");
    if (startState) {
      copyFileSync(startState, join(work, "live/run/practice.state"));
      packet = await live.next({ op: "load", slot: "practice" });
      for (let n = 0; n < 300 && !readyMap(raw()) && !raw().tileset; n++) await one();
    }
    if (startItems) {
      await live.next({ op: "inventory_fixture", items: startItems });
      await one();
    }
    if (lives) {
      await live.next({ op: "campaign_starting_lives", lives });
      await one();
    }

    for (let visit = 1; visit <= maxVisits && !outcome; visit++) {
      if (signal?.aborted) throw Error("Campaign reset");
      const here = raw();
      let choice: Place = { id: "start-state", name: "", text: "", stage: null, steps: 0, visits: 0, masks: [], path: null };
      let continuesBefore = continues;
      // A start state saved inside a stage (a development aid) is played from there: no place is chosen first.
      if (!here.tileset) {
      let view = await mapPlaces(live, packet, visits);
      const notices: string[] = [];
      const escaped = view.airship && view.airship.spot !== airshipSpot;
      airshipSpot = view.airship?.spot ?? "";
      if (escaped) {
        notices.push("The airship escaped! " + airshipLine(view.airship!).replace("The airship has flown off and is waiting", "It flew off and is now waiting"));
        log({ visit, airship: view.airship });
      }
      const show = (change) => {
        const items = describeItems(view.items).map((line) => line.split(":")[0]);
        watch?.update({ stage: `World ${view.world} map`, turn: null, goalRoom: "map", shortGoal: null, goal: "", roomGoal: "",
          levelGoal: `Choose where to go. Mario is ${view.form} with ${view.lives} lives.`,
          hint: items.length ? "Items: " + items.join(", ") : "No items.", suggested: view.options.length ? 1 : null,
          menuWallMs: null, replyMs: null,
          orders: Object.fromEntries(view.options.map((o, i) => [i + 1, o.text])),
          paths: Object.fromEntries(view.options.flatMap((o, i) => o.path ? [[i + 1, { points: o.path, category: "objective" }]] : [])),
          choice: null, ...change });
      };
      show({ phase: "Gary is choosing where to go", last: notices[0] ?? record.at(-1)?.outcome ?? "" });
      if (!view.options.length && !view.items.length) {
        outcome = "No stage can be reached from here on the map.";
        break;
      }
      const turn: MapTurn = {
        notices,
        get view() {
          return view;
        },
        async useItem(item) {
          watch?.update({ phase: "Using the " + item.name, last: "Gary uses the " + item.name });
          const used = await useItem(one, packet, item);
          packet = used.packet;
          view = await mapPlaces(live, packet, visits);
          show({ phase: "Gary is choosing where to go", last: used.message });
          log({ visit, item: item.name, used: used.ok, message: used.message });
          return { ok: used.ok, message: used.message };
        },
      };
      const asked = performance.now();
      const id = await chooseMap(turn);
      const options = view.options;
      choice = options.find((o) => o.id === id) ?? options[0];
      if (!choice) {
        outcome = "No stage can be reached from here on the map.";
        break;
      }
      visits.set(choice.id, (visits.get(choice.id) ?? 0) + 1);
      watch?.update({ phase: "Travelling", choice: String(options.indexOf(choice) + 1), replyMs: performance.now() - asked,
        last: "Gary chose " + (options.indexOf(choice) + 1) + " · " + choice.text });
      continuesBefore = continues;

      for (const mask of choice.masks) {
        await one(mask);
        if (raw().tileset) break;
      }
      for (let n = 0; n < 600 && !raw().tileset && raw().mapOperation !== 13; n++) await one();
      if (!raw().tileset) {
        // The map changed under Mario (a wandering enemy moved, say). Look again.
        log({ visit, chose: choice.id, entered: false });
        if (!(await untilMap())) break;
        continue;
      }
      }
      for (let n = 0; n < 120 && raw().tileset && !raw().renderer; n++) await one();
      const inside = Buffer.from(packet.cart, "base64");
      const found = stageAt(raw().world, inside[0x1978], inside[0x197a], inside[0x1976], inside) ?? choice.stage;
      // A wandering enemy is met wherever it stands now, not where the stage table first put it.
      let stage = found && { ...found, col: inside[0x1978] * 16 + (inside[0x197a] >> 4), y: inside[0x1976] };
      // From its castle the airship is boarded after the king's room. Once it has flown off, Mario starts on its deck at once.
      let boarded = true;
      // (A start state saved at an airship's entrance is already on its deck.)
      if (found?.tile === 0xc9 && stage!.col === found.col && stage!.y === found.y && !(raw().tileset === 10 && raw().renderer === 0xc0))
        try {
          await boardAirship(packet, (mask = 0) => one(mask), 1);
        } catch {
          // The king's room with no airship to board: it flew off earlier.
          boarded = false;
        }
      if (!stage) log({ visit, unknownSpot: [inside[0x1978], inside[0x197a], inside[0x1976]], tileset: raw().tileset,
        objects: [...inside.subarray(0x1f15, 0x1f23)].map((id, slot) => [id, inside[0x1f07 + slot], inside[0x1ef9 + slot], inside[0x1eeb + slot]]).filter(([id]) => id) });
      const livesIn = raw().lives;
      // `life` counts the visits whose learning this one starts from, however many other stages were played in between.
      log({ visit, entering: stage?.id ?? choice.id, lives: livesIn, life: ((learned.get(stage?.id ?? "") as any)?.attempt ?? 0) + 1 });
      watch?.update({ stage: stage?.id ?? choice.id, phase: "Entering " + stageName(stage), turn: null, orders: {}, paths: {}, choice: null });
      let result = { won: false, outcome: "No course plan for this map spot; waited it out.", decisions: 0 };
      // Set when the way back to the map has already been followed.
      let settled: boolean | undefined;
      if (!boarded) result.outcome = "The airship is not at the castle.";
      else if (stage) for (let round = 0; round < 3; round++) {
        const dir = join(work, `visit-${visit}` + (round ? "-" + round : ""));
        mkdirSync(join(dir, "run"), { recursive: true });
        await live.next({ op: "save", slot: "world1" });
        const entrance = await live.next({ op: "load", slot: "world1" });
        packet = entrance;
        // Development aid: CAMPAIGN_ENTRANCES=dir keeps each stage's entrance as dir/<visit>-<stage>.state.
        if (process.env.CAMPAIGN_ENTRANCES) {
          mkdirSync(process.env.CAMPAIGN_ENTRANCES, { recursive: true });
          copyFileSync(join(work, "live/run/world1.state"), join(process.env.CAMPAIGN_ENTRANCES, `${visit}-${stage.id}.state`));
        }
        let probe: any;
        try {
          const topology = await prepareSectors(stage.id, live, entrance);
          probe = await openEncounterHost(dir, true, "deferred", undefined, true);
          const { carry, ...played } = await playStage({ stage, live, probe, topology, dir, visit, world: here.world,
            lives: livesIn, carried: learned.get(stage.id) });
          result = played;
          if (played.won || !carry) learned.delete(stage.id);
          else learned.set(stage.id, carry);
        } catch (error) {
          if (signal?.aborted) throw Error("Campaign reset");
          if (process.env.COURSE_DEBUG) console.error("STAGE ERROR", error?.stack ?? error);
          result = { won: false, outcome: "Runner error: " + (error?.message ?? error), decisions: 0 };
        } finally {
          probe?.close();
        }
        // The session stepped the game; pick up where it left it.
        packet = await live.next({ op: "step", mask: 0, frames: 1, preview: false });
        if (round === 2) break;
        if (result.outcome.startsWith("Another place began")) {
          // Whatever stood on Mario's map spot started by itself: play it as its own visit.
          const now = Buffer.from(packet.cart, "base64");
          const next = stageAt(raw().world, now[0x1978], now[0x197a], now[0x1976], now);
          if (!next || !raw().tileset) break;
          record.push({ stage, ...result, died: false });
          log({ visit, stage: stage.id, won: false, died: false, decisions: result.decisions, outcome: result.outcome,
            world: raw().world, lives: raw().lives, frames });
          stage = { ...next, col: now[0x1978] * 16 + (now[0x197a] >> 4), y: now[0x1976] };
          visit++;
          log({ visit, entering: stage.id, lives: raw().lives, life: 1, startedByItself: true });
          continue;
        }
        if (!/bro/.test(stage.id)) break;
        const reached = await untilMap(true);
        if (reached !== "stage") { settled = reached; break; }
        log({ visit, entering: stage.id, again: round + 1 });
      }
      if (result.won && stage?.id === "8-bowser") {
        // The ending never returns to the map.
        record.push({ stage, ...result, died: false });
        log({ visit, stage: stage.id, won: true, died: false, decisions: result.decisions, outcome: result.outcome,
          world: here.world, lives: livesIn, frames });
        outcome = "Game cleared: the princess is rescued.";
        break;
      }
      if (!(settled ?? (await untilMap()))) {
        record.push({ stage: stage ?? ({ id: choice.id } as Stage), ...result, died: true });
        break;
      }
      const after = raw();
      const died = after.lives < livesIn || continues > continuesBefore;
      if (died) deaths++;
      const row = { stage: stage ?? ({ id: choice.id } as Stage), ...result, died };
      record.push(row);
      log({ visit, stage: row.stage.id, won: row.won, died, decisions: row.decisions, outcome: row.outcome,
        world: after.world, lives: after.lives, frames });
      if (after.world !== here.world) {
        log({ worldCleared: here.world, visit, frames });
        if (oneWorld) outcome = `World ${here.world} cleared.`;
      }
    }
    outcome ||= "Visit limit reached.";
  } finally {
    live.close();
  }
  return { outcome, visits: record, deaths, continues, frames, world: packet ? raw().world : world, lives: packet ? raw().lives : null };
}
