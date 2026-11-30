import assert from "node:assert/strict";
import { readdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";

const quantile = (xs, p) =>
  [...xs].sort((a, b) => a - b)[Math.ceil(xs.length * p) - 1];
for (const dir of process.argv.slice(2)) {
  const games = readdirSync(dir)
    .filter((n) => /^1-[12]_.*_\d+\.json$/.test(n))
    .map((n) => JSON.parse(readFileSync(join(dir, n), "utf8")));
  const hashes = new Map();
  for (const game of games) {
    const key = game.stage + "/" + game.lead;
    if (hashes.has(key)) assert.equal(hashes.get(key), game.hash);
    hashes.set(key, game.hash);
    if (["image", "both", "text"].includes(game.policy))
      for (const t of game.turns) {
        assert.equal(!!t.screenSha256, game.policy !== "text");
        assert.equal(!!t.observation.current, game.policy !== "image");
        assert.equal(t.response.model, "jev-1.14.0");
      }
  }
  const scores = games.map(({ turns, ...s }) => ({
    ...s,
    decisions: turns.length,
  }));
  writeFileSync(join(dir, "scores.json"), JSON.stringify(scores, null, 2));
  for (const [policy, group] of Map.groupBy(games, (g) => g.policy)) {
    const turns = group.flatMap((g) => g.turns),
      remote = turns.filter((t) => t.response);
    console.log(
      dir,
      policy,
      Object.fromEntries(
        [...Map.groupBy(group, (g) => g.stage)].map(([s, gg]) => [
          s,
          gg.filter((g) => g.pass).length + "/" + gg.length,
        ]),
      ),
      remote.length
        ? {
            calls: remote.length,
            medianMs: Math.round(
              quantile(
                remote.map((t) => t.decisionMs),
                0.5,
              ),
            ),
            p90Ms: Math.round(
              quantile(
                remote.map((t) => t.decisionMs),
                0.9,
              ),
            ),
            medianApiMs: Math.round(
              quantile(
                remote.map((t) => t.apiMs),
                0.5,
              ),
            ),
            medianInputTokens: quantile(
              remote.map((t) => t.response.usage.input_tokens),
              0.5,
            ),
            rightHold: remote.filter((t) => t.choice === "right_hold").length,
          }
        : {},
    );
  }
}
