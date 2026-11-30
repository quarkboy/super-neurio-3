import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { mkdtempSync, mkdirSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { openEncounterHost, saveFork } from "./encounter-host.ts";
import { prepareLandingStart } from "./landing-starts.ts";
import { LandingGraph } from "../service/landing-graph.ts";
import {
  landingSurfaces,
  supportUnderMario,
  landingRecipes,
  probeLanding,
  landingMarkers,
} from "../service/landing-motor.ts";
import { observe, tileAt } from "../service/smb3.ts";
import { buttonNames } from "../service/button-script.ts";

const digest = (p) =>
  createHash("sha256").update(p.ram).update(p.cart).digest("hex");
const name = (d) =>
  d.kind === "deck"
    ? "wooden platform"
    : d.kind === "="
      ? "one-way ledge"
      : "solid ledge";
function describe(d) {
  return (
    `${name(d)}, x=[${d.left},${d.right}), top y=${d.top}` +
    (d.kind !== "deck"
      ? ""
      : `, moving horizontally ${d.vx} px/frame; ${d.vy > 0 ? "sinking at " + d.vy + " px/frame" : "descends once Mario lands on it"}`)
  );
}

function coursePosition(packet, s = observe(packet)) {
  const r = Buffer.from(packet.ram, "base64");
  return {
    x: s.x + 8, feetY: s.y + 32,
    cameraX: r[0xfd] + 256 * r[0x12] - r.readInt8(0x780),
    phase: s.phase, death: s.death,
  };
}

// Independently check native pose, terrain and the bound actor on execution.
function verifyFooting(p, d) {
  const r = Buffer.from(p.ram, "base64"),
    c = Buffer.from(p.cart, "base64");
  const x = r[0x90] + 256 * r[0x75],
    feet = r[0xa2] + 256 * r[0x87] + 32;
  assert.ok(!r[0xd8] && !r[0xf1]);
  if (d.kind === "deck") {
    const i = d.slot,
      left = r[0x91 + i] + 256 * r[0x76 + i],
      top = r[0xa3 + i] + 256 * r[0x88 + i];
    assert.equal(r[0x671 + i], 0x36);
    assert.equal(r[0x661 + i], 2);
    assert.equal("deck/" + i + "/" + r[0x659 + i], d.key);
    assert.ok(x + 8 >= left && x + 8 < left + 48 && feet === top + 1);
  } else {
    assert.equal(feet, d.top);
    assert.ok(
      [4, 11].some((dx) => {
        if (x + dx < d.left || x + dx >= d.right) return false;
        const tile = tileAt(c, Math.floor((x + dx) / 16), feet / 16);
        return tile !== undefined && tile >= c[0x1e94 + (tile >> 6)];
      }),
    );
  }
}

export async function openLandingDemo(
  spec,
  {
    record = false,
    turnLimit = 1,
    waitFrames = 15,
    recipes = landingRecipes,
    useGraph = recipes === landingRecipes,
  } = {},
) {
  if (!Number.isInteger(waitFrames) || waitFrames < 1 || waitFrames > 120)
    throw Error("Wait duration must be 1–120 frames");
  const dir = mkdtempSync(join(tmpdir(), "mario-landings-"));
  let host, probe;
  const close = () => {
    host?.close();
    probe?.close();
    rmSync(dir, { recursive: true, force: true });
  };
  try {
    host = await openEncounterHost(dir);
    if (!useGraph) {
      mkdirSync(join(dir, "probe"));
      probe = await openEncounterHost(join(dir, "probe"));
    }
    let graph;
    let packet = await prepareLandingStart(
      host,
      spec,
      useGraph
        ? (p) => {
            graph = new LandingGraph(p);
          }
        : undefined,
    );
    const initialDigest = digest(packet),
      history = [],
      film = [];
    await host.next({ op: "save", slot: "world1" });
    if (record)
      film.push({ image: packet.image, buttons: buttonNames(packet.mask) });
    let turn = 0,
      cached,
      first,
      terminal = false;
    const aliases = new Map();
    function alias(d) {
      if (!aliases.has(d.key)) aliases.set(d.key, "P" + (aliases.size + 1));
      return aliases.get(d.key);
    }
    const canWait = (origin) => spec.course === "1-4" || origin?.kind === "deck";
    async function discover() {
      const started = performance.now();
      const repaired = graph?.refresh(packet) ?? 0;
      const surfaces = landingSurfaces(packet, graph?.surfaces()),
        origin = supportUnderMario(packet, surfaces);
      const autoscroll = spec.course === "1-4";
      if (!origin && !autoscroll)
        throw Error(
          "No supported takeoff surface at " +
            JSON.stringify(spec) +
            " feet=" +
            (observe(packet).y + 32),
        );
      const found = new Map();
      let attempts = 0;
      if (origin && graph) {
        const routes = graph.routes(origin, surfaces, observe(packet)),
          library = [...recipes()],
          tried = new Set();
        const verify = async (indices) => {
          const { landings } = await host.next({
            op: "probe_landings",
            surfaces,
            origin: surfaces.findIndex((s) => s.key === origin.key),
            recipes: indices.map((i) => library[i]),
          });
          for (const [i, landing] of landings.entries()) {
            tried.add(indices[i]);
            attempts++;
            if (!landing) continue;
            const target = surfaces[landing.target],
              prev = found.get(target.key);
            if (!prev || prev.masks.length > landing.masks.length)
              found.set(target.key, {
                target,
                masks: landing.masks,
                hash: digest(landing),
              });
          }
        };
        for (;;) {
          const next = new Set();
          const pending = [...routes]
            .filter(([key]) => !found.has(key))
            .map(([, list]) => list.filter((i) => !tried.has(i)));
          const levels = Math.max(0, ...pending.map((list) => list.length));
          for (let rank = 0; rank < levels && next.size < 8; rank++)
            for (const list of pending)
              if (list[rank] !== undefined && next.size < 8)
                next.add(list[rank]);
          if (!next.size) break;
          await verify([...next]);
        }
        // A ceiling hit or actor bounce can open a route outside the free-arc
        // estimate. Repair an otherwise empty onward menu with the full library.
        if (![...found.keys()].some((key) => key !== origin.key)) {
          const remaining = library
            .map((_, i) => i)
            .filter((i) => !tried.has(i));
          if (remaining.length) await verify(remaining);
        }
      } else if (origin) {
        await saveFork(host, probe, packet);
        for (const recipe of recipes()) {
          const p = await probe.next({ op: "load", slot: "practice" });
          attempts++;
          const landing = await probeLanding(
            probe,
            p,
            surfaces,
            origin,
            recipe,
          );
          if (!landing) continue;
          const key = landing.surface.key;
          if (
            !found.has(key) ||
            found.get(key).masks.length > landing.masks.length
          ) {
            found.set(key, {
              target: surfaces.find((d) => d.key === key),
              masks: landing.masks,
              hash: digest(landing.packet),
            });
          }
        }
      }
      return {
        surfaces,
        origin,
        found,
        hash: digest(packet),
        attempts,
        repaired,
        planMs: Math.round(performance.now() - started),
      };
    }
    async function view() {
      cached ??= await discover();
      first ??= cached;
      const { origin, surfaces, found } = cached;
      const targets = [...found.values()].map((e) => ({
        id: alias(e.target),
        surface: e.target,
        frames: e.masks.length,
      }));
      const orders = Object.fromEntries(
        targets.map((t) => [
          t.id,
          (t.surface.key === origin?.key
            ? "Jump and land back on the current "
            : "Land on ") +
            describe(t.surface) +
            ".",
        ]),
      );
      if (canWait(origin))
        orders.wait =
          "Release every button for " + waitFrames + " frames. Time and scrolling continue.";
      const s = observe(packet);
      const position = coursePosition(packet, s);
      const camera = spec.course === "1-4"
        ? ` Autoscrolling right. Visible world x=[${position.cameraX},${position.cameraX+256}).`
        : "";
      return {
        turn,
        origin,
        targets,
        orders,
        unresolved: surfaces.filter((s) => !found.has(s.key)),
        attempts: cached.attempts,
        graph: graph && {
          ...graph.stats,
          edges: graph.edges.size,
          repaired: cached.repaired,
        },
        planMs: cached.planMs,
        hash: cached.hash,
        position,
        scene: `World ${spec.course}. Mario's feet are at (${position.x},${position.feetY}); horizontal velocity ${s.vx} px/frame. Current support: ${origin ? describe(origin) : "no verified footing for a jump"}. Coordinates increase rightward and downward.${camera}`,
        alert:
          origin?.kind === "deck" && origin.vy > 0
            ? "Mario's wooden platform is sinking."
            : null,
      };
    }
    async function execute(id, v) {
      if (
        terminal ||
        history.length >= turnLimit ||
        !cached ||
        v.turn !== turn ||
        v.hash !== digest(packet)
      )
        throw Error("Expired or unknown landing order");
      const wait = id === "wait",
        edge = wait
          ? null
          : [...cached.found.values()].find(
              (e) => aliases.get(e.target.key) === id,
            );
      if (wait ? !canWait(cached.origin) : !edge)
        throw Error("Destination unavailable");
      const masks = wait ? Array(waitFrames).fill(0) : edge.masks,
        start = history.reduce((frames, move) => frames + move.frames, 0);
      if (record) film.at(-1).markers = landingMarkers(packet, v.targets);
      let used = 0,
        air = false,
        furthestX = v.position.x,
        support;
      for (const mask of masks) {
        packet = await host.next({
          op: "step",
          mask,
          frames: 1,
          preview: record,
        });
        used++;
        if (record)
          film.push({
            image: packet.image,
            buttons: buttonNames(mask),
            markers: landingMarkers(packet, v.targets),
          });
        const s = observe(packet);
        furthestX = Math.max(furthestX, s.x + 8);
        air ||= !s.grounded;
        if (s.phase !== "level-play") {
          terminal = true;
          break;
        }
        if (!wait && used > masks.length - 3)
          verifyFooting(packet, edge.target);
      }
      support = supportUnderMario(packet, cached.surfaces);
      if (!wait) {
        assert.ok(air && !terminal && support?.key === edge.target.key);
        assert.equal(
          digest(packet),
          edge.hash,
          "Live landing diverged from private emulator",
        );
      }
      const outcome = terminal
        ? observe(packet).phase
        : wait
          ? "Waited " +
            used +
            " frames; " +
            (support ? describe(support) : "Mario is airborne")
          : "Landed on " + id + " · " + describe(support);
      const entry = {
        order: id,
        outcome,
        frames: used,
        start,
        origin: cached.origin,
        from: v.position,
        to: coursePosition(packet),
        furthestX,
        target: edge?.target,
        observed: support,
        inputs: masks.slice(0, used),
        description:
          v.scene +
          "\n" +
          Object.entries(v.orders)
            .map(([k, d]) => k + " — " + d)
            .join("\n"),
        alert: v.alert,
      };
      history.push(entry);
      turn++;
      cached = null;
      return entry;
    }
    // Benchmarks branch at the captured entrance. Reuse its verified edges only
    // after an exact state match and issue a fresh menu epoch on every restore.
    async function reset(reverseIds = false, reverseMenu = false) {
      packet = await host.next({ op: "load", slot: "world1" });
      assert.equal(digest(packet), initialDigest);
      history.length = 0;
      turn++;
      terminal = false;
      cached = first;
      aliases.clear();
      const edges = [...first.found.values()];
      for (const e of reverseIds ? [...edges].reverse() : edges)
        alias(e.target);
      cached = {
        ...first,
        found: new Map(
          (reverseMenu ? [...edges].reverse() : edges).map((e) => [
            e.target.key,
            e,
          ]),
        ),
      };
      if (record) {
        film.length = 0;
        film.push({ image: packet.image, buttons: buttonNames(packet.mask) });
      }
      return view();
    }
    return {
      view,
      execute,
      reset,
      close,
      history,
      film,
      get finished() {
        return terminal || history.length >= turnLimit;
      },
    };
  } catch (e) {
    close();
    throw e;
  }
}
