import { existsSync, readFileSync, writeFileSync, renameSync } from "node:fs";
import { join, relative } from "node:path";
import { decisionTimings } from "../service/decision-timing.ts";
import { stages } from "./campaign-stages.ts";
import { courseMenuRevision } from "./course-decision-menu.ts";

// A cached continuation is only consulted by quickMenu immediately after following a route.
// Earlier archives with no such displayed decision exercised the same menu policy.
export function routePolicyMatches(record, settings) {
  if (settings.routeCacheVersion === 1) return true;
  let followed = false;
  for (const line of readFileSync(join(record.archive, "turns.jsonl"), "utf8").split("\n")) {
    if (!line) continue;
    const turn = JSON.parse(line);
    if (followed && turn.preparationSource !== "full" && turn.preparationSource !== "entrance") return false;
    followed = turn.order === "route" && !turn.respawned;
  }
  return true;
}

export function reportCampaign(directory) {
  const records = JSON.parse(
    readFileSync(join(directory, "scorecard.json"), "utf8"),
  );
  for (const record of records) {
    const session = record.archive && join(record.archive, "session.json");
    record.menuRevision ??=
      session && existsSync(session)
        ? (JSON.parse(readFileSync(session, "utf8")).menuRevision ?? 0)
        : 0;
  }
  const runs = new Map();
  for (const r of records) {
    if (r.menuRevision !== courseMenuRevision(r.stage, r.mode === "compact"))
      continue;
    const key = r.stage + "/" + r.mode;
    if (r.completed || !runs.get(key)?.completed) runs.set(key, r);
  }
  const catalog = stages.filter((s) => s.world <= 3);
  let equivalent = 0;
  for (const [key, record] of runs) {
    if (!record.completed) continue;
    const settings = JSON.parse(readFileSync(join(record.archive, "session.json"), "utf8"));
    if (!routePolicyMatches(record, settings)) runs.delete(key);
    else if (!settings.routeCacheVersion) equivalent++;
  }
  const rows = [];
  for (const r of runs.values()) {
    if (!r.archive || !existsSync(join(r.archive, "turns.jsonl"))) continue;
    const settings = JSON.parse(readFileSync(join(r.archive, "session.json"), "utf8"));
    const telemetryPath = join(r.archive, "gary-telemetry.json");
    const telemetry = new Map(
      (existsSync(telemetryPath)
        ? JSON.parse(readFileSync(telemetryPath, "utf8"))
        : []
      ).map((v) => [v.turn, v]),
    );
    for (const line of readFileSync(join(r.archive, "turns.jsonl"), "utf8")
      .trim()
      .split("\n")
      .filter(Boolean)) {
      const t = JSON.parse(line);
      rows.push({
        ...telemetry.get(t.turn),
        stage: r.stage,
        category: r.category,
        clear: r.won,
        mode: r.mode,
        elapsedMs: t.elapsedMs,
        menuWallMs: t.menuWallMs,
        rank: t.prefetchRank,
        offered: t.offered,
        chars: t.prompt.length,
        source: t.preparationSource,
        handoffRevision: settings.handoffRevision ?? 0,
        budget: settings.fallbackBudgetMs ?? 145,
        preparedRegistration: t.preparedRegistration,
        flushedMs: t.flushedMs,
        retainedByShortlist:
          (t.shortlistRevision ?? 2) === courseMenuRevision(r.stage, true)
            ? t.retainedByShortlist
            : undefined,
        unchecked: Object.values(t.orders).filter((text) =>
          String(text).includes("· unchecked"),
        ).length,
        choseUnchecked: t.orders[t.order]?.includes("· unchecked") ?? false,
      });
    }
  }
  const results = [...runs.values()];
  const numeric = (value, digits = 1) =>
    Number.isFinite(value) ? value.toFixed(digits) : "—";
  function timings(list) {
    const {
      menuWallMs: m,
      responseMs: g,
      over200Ms: n,
    } = decisionTimings(list);
    const avg = (key) =>
      list.length
        ? list.reduce((sum, r) => sum + r[key], 0) / list.length
        : NaN;
    return [
      list.length,
      numeric(m?.mean),
      numeric(m?.median),
      numeric(m?.p90),
      numeric(m?.max),
      n,
      numeric(g?.mean, 0),
      numeric(g?.median, 0),
      numeric(g?.p90, 0),
      numeric(avg("chars"), 0),
      numeric(avg("offered")),
      list.reduce((m, t) => Math.max(m, t.offered), 0),
    ];
  }
  const header =
    "| Group | Decisions | Menu mean ms | Median | P90 | Max | Over 200 | Gary mean ms | Median | P90 | Mean prompt chars | Mean options | Max options |";
  const rule =
    "| --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: |";
  const tableRow = (cells) => "| " + cells.join(" | ") + " |";
  const output = [
    "# Gary's World 1–3 campaign",
    "",
    results.filter((r) => r.completed).length +
      " of " +
      2 * catalog.length +
      " stage runs recorded with the tested route and shortlist policies. Each pair uses the same entrance and life allowance. The SDK handoff table distinguishes delivery revisions and search budgets. A clear requires the retail completion witness.",
    "",
    equivalent + " earlier runs were retained because no displayed partial or fallback menu followed a route selection. Every earlier run with such a decision requires a new playthrough.",
    "",
    "Each game starts with fresh director memory. Gary’s dedicated profile retains its conversation history across games. The stage counts are paired observations with one playthrough per mode, so they also include variation in Gary’s choices.",
    "",
    "## Decision timing",
    "",
    "Menu time ends immediately after the director sends the forced action on the SDK socket. Reply time includes the model and transport. Prompt sizes count the decision text in characters. Each decision has equal weight in these statistics.",
    "",
    header,
    rule,
  ];
  for (const mode of ["full", "compact"])
    output.push(
      tableRow([mode, ...timings(rows.filter((t) => t.mode === mode))]),
    );
  for (const [name, filter] of [
    ["Entrance", (r) => r.rank === -1],
    ["Prefetch rank 1", (r) => r.rank === 1],
    ["Prefetch rank 2", (r) => r.rank === 2],
    ["Prefetch rank 3", (r) => r.rank === 3],
    ["Miss", (r) => r.rank === 0],
  ]) {
    output.push(tableRow([name, ...timings(rows.filter(filter))]));
  }
  if (rows.some((r) => Number.isFinite(r.promptTokens))) {
    const tokenStages = new Set(
      catalog
        .filter((stage) => {
          const stageRows = rows.filter((r) => r.stage === stage.id);
          return (
            ["full", "compact"].every((mode) =>
              stageRows.some((r) => r.mode === mode),
            ) && stageRows.every((r) => Number.isFinite(r.promptTokens))
          );
        })
        .map((stage) => stage.id),
    );
    output.push(
      "",
      "## Gary and provider measurements",
      "",
      "Token means use the " +
        tokenStages.size +
        " stages with complete provider measurements in both modes. Input tokens include the model instructions, tools and retained conversation. Receipt timings use every matched Gary receive timestamp with a recorded local pause timestamp.",
      "",
      "| Mode | Matched replies | Mean input tokens | Mean cached input | Mean output tokens | Timed receipts | Receipt median ms | P90 | Max | Over 200 |",
      "| --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: |",
    );
    for (const mode of ["full", "compact"]) {
      const group = rows.filter((r) => r.mode === mode),
        used = group.filter((r) => tokenStages.has(r.stage));
      const mean = (key) => {
        const values = used.map((r) => r[key]).filter(Number.isFinite);
        return numeric(values.reduce((n, v) => n + v, 0) / values.length, 0);
      };
      const arrivals = decisionTimings(
        group.map((r) => ({ menuWallMs: r.pauseToReceiptMs })),
      );
      const m = arrivals.menuWallMs;
      output.push(
        tableRow([
          mode,
          used.length,
          mean("promptTokens"),
          mean("cachedTokens"),
          mean("outputTokens"),
          m?.count ?? 0,
          numeric(m?.median),
          numeric(m?.p90),
          numeric(m?.max),
          arrivals.over200Ms,
        ]),
      );
    }
    output.push("", "| SDK handoff | Matched menu receipts | Median ms | P90 | Max | Over 200 |",
      "| --- | ---: | ---: | ---: | ---: | ---: |");
    for (const [revision, budget, label] of [[0, 145, "Original dispatch"], [1, 145, "Retire chosen action during playback"], [2, 145, "Pre-register successor, 145 ms search budget"], [2, 125, "Pre-register successor, 125 ms search budget"]]) {
      const timed = decisionTimings(rows.filter(r => r.handoffRevision === revision && r.budget === budget)
        .map(r => ({menuWallMs: r.pauseToReceiptMs})));
      if (timed.menuWallMs) {
        const d = timed.menuWallMs;
        output.push(tableRow([label, d.count, numeric(d.median), numeric(d.p90), numeric(d.max), timed.over200Ms]));
      }
    }
    const flushed = rows.filter(row => Number.isFinite(row.flushedMs));
    if (flushed.length) {
      const stats = decisionTimings(flushed.map(row => ({menuWallMs: row.flushedMs})));
      output.push("", "For " + flushed.length + " socket flush callbacks, the median was " +
        numeric(stats.menuWallMs.median) + " ms and the maximum was " + numeric(stats.menuWallMs.max) +
        " ms from pause. The director had already sent the matching next action schema during playback on " +
        flushed.filter(row => row.preparedRegistration).length + " decisions.");
    }
    if (rows.some(r => Number.isFinite(r.pauseToIncomingMs))) {
      output.push("", "Gary timestamps incoming SDK messages before dispatching them to its force handler. The accepted-force times above include that handler. Earlier runs anchored sender and receiver clocks at startup and can show small negative intervals after a clock correction. New runs anchor the clocks at each send.",
        "", "| Mode | Matched incoming menus | Incoming mean ms | Median | P90 | Max | Over 200 | Max handling ms |",
        "| --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: |");
      for (const mode of ["full", "compact"]) {
        const measured = rows.filter(r => r.mode === mode && Number.isFinite(r.pauseToIncomingMs));
        if (!measured.length) continue;
        const t = decisionTimings(measured.map(r => ({menuWallMs: r.pauseToIncomingMs})));
        output.push(tableRow([mode, measured.length, numeric(t.menuWallMs.mean), numeric(t.menuWallMs.median), numeric(t.menuWallMs.p90),
          numeric(t.menuWallMs.max), t.over200Ms, numeric(Math.max(...measured.map(r => r.receiverHandlingMs)))]));
      }
    }
  }
  output.push(
    "",
    "## Menu preparation",
    "",
    "| Mode | Successor menus | Top-three hits | Full forecasts ready on hits | Misses | Worst miss ms | Unchecked motions offered on misses | Unchecked choices on misses |",
    "| --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: |",
  );
  for (const mode of ["full", "compact"]) {
    const successor = rows.filter((r) => r.mode === mode && r.rank >= 0);
    const hits = successor.filter((r) => r.rank > 0),
      misses = successor.filter((r) => r.rank === 0);
    output.push(
      tableRow([
        mode,
        successor.length,
        hits.length,
        hits.filter((r) => r.source === "full").length,
        misses.length,
        numeric(misses.reduce((n, r) => Math.max(n, r.menuWallMs), -Infinity)),
        misses.reduce((n, r) => n + r.unchecked, 0),
        misses.filter((r) => r.choseUnchecked).length,
      ]),
    );
  }
  const measured = rows.filter(
    (row) =>
      row.mode === "full" && typeof row.retainedByShortlist === "boolean",
  );
  if (measured.length) {
    const clear = measured.filter((row) => row.clear);
    const retained = (group) =>
      group.filter((row) => row.retainedByShortlist).length +
      " of " +
      group.length;
    output.push(
      "",
      "On full menus with a recorded shortlist, the ten-option policy retained Gary’s actual choice on " +
        retained(measured) +
        " decisions, including " +
        retained(clear) +
        " decisions from clear runs.",
    );
  }
  output.push(
    "",
    "## Paired stage outcomes",
    "",
    "| Category | Finished pairs | Both cleared | Full only | Compact only | Neither cleared |",
    "| --- | ---: | ---: | ---: | ---: | ---: |",
  );
  for (const category of ["course", "transit", "bonus", "all"]) {
    const pairs = catalog
      .filter((s) => category === "all" || category === s.category)
      .map((s) => [runs.get(s.id + "/full"), runs.get(s.id + "/compact")])
      .filter((p) => p.every((r) => r?.completed));
    const count = (left, right) =>
      pairs.filter(([a, b]) => a.won === left && b.won === right).length;
    output.push(
      tableRow([
        category,
        pairs.length,
        count(true, true),
        count(true, false),
        count(false, true),
        count(false, false),
      ]),
    );
  }
  output.push(
    "",
    "## Stage results",
    "",
    "Each recorded outcome links to its replay. Send and incoming times are maxima in milliseconds. The incoming column uses Gary’s incoming SDK event when available. Parentheses count receipts over 200 ms out of matched receipts.",
    "",
    "| Stage | Type | Full outcome | Turns | Max send | Max incoming | Compact outcome | Turns | Max send | Max incoming |",
    "| --- | --- | --- | ---: | ---: | ---: | --- | ---: | ---: | ---: |",
  );
  const sorted = catalog.toSorted(
    (a, b) =>
      a.world - b.world ||
      Number(b.category === "course") - Number(a.category === "course") ||
      a.id.localeCompare(b.id, undefined, { numeric: true }),
  );
  const describe = (r) => {
    if (!r) return ["Pending", "—", "—", "—"];
    const s = r.won
      ? "Clear"
      : !r.completed
        ? "Interrupted"
        : r.outcome.includes("limit reached")
          ? "Decision limit"
          : r.outcome.includes("death")
            ? "Death"
            : r.outcome.startsWith("Returned")
              ? "Map return, no reward"
              : r.outcome.replaceAll("|", "/");
    const file = r.archive && join(r.archive, "replay.html");
    const incoming = rows.filter(t => t.stage === r.stage && t.mode === r.mode &&
      Number.isFinite(t.pauseToIncomingMs)).map(t => t.pauseToIncomingMs);
    return [
      file && existsSync(file)
        ? "[" + s + "](" + relative(directory, file).replaceAll("\\", "/") + ")"
        : s,
      r.turns,
      numeric(r.menuMs.max),
      incoming.length ? numeric(Math.max(...incoming)) + " (" +
        incoming.filter(ms => ms > 200).length + "/" + incoming.length + ")" : "—",
    ];
  };
  for (const s of sorted)
    output.push(
      tableRow([
        s.id,
        s.category,
        ...describe(runs.get(s.id + "/full")),
        ...describe(runs.get(s.id + "/compact")),
      ]),
    );
  const path = join(directory, "report.md");
  writeFileSync(path + ".tmp", output.join("\n") + "\n");
  renameSync(path + ".tmp", path);
  return path;
}
if (process.argv[1]?.endsWith("report-gary-worlds.ts"))
  console.log(reportCampaign(process.argv[2]));
