import { copyFileSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { basename, join } from "node:path";

const [destination, ...runs] = process.argv.slice(2);
if (!destination || !runs.length)
  throw Error(
    "Expected an output directory and one or more benchmark result directories",
  );
mkdirSync(destination, { recursive: true });
copyFileSync(
  new URL("../web/encounter-replays.html", import.meta.url),
  join(destination, "index.html"),
);
const index = {};
for (const run of runs) {
  const group = basename(run);
  index[group] = [];
  mkdirSync(join(destination, group), { recursive: true });
  const scores = JSON.parse(readFileSync(join(run, "scores.json"), "utf8"));
  for (const { key } of scores) {
    const { turns, hash, ...info } = JSON.parse(
      readFileSync(join(run, key + ".json"), "utf8"),
    );
    index[group].push({
      key,
      job: info.job,
      lead: info.lead,
      stage: info.stage,
      policy: info.policy,
      branch: info.branch,
      pass: info.pass,
    });
    // Publish controller inputs and measured scene text. ROMs and checkpoints stay private.
    writeFileSync(
      join(destination, group, key + ".json"),
      JSON.stringify({
        info,
        turns: turns.map(
          ({ t, choice, observation, selection, provider, replyAt }) => ({
            t,
            choice,
            observation,
            options: selection?.criteria ?? provider?.criteria,
            replyAt,
          }),
        ),
      }),
    );
    copyFileSync(
      join(run, key + ".film.json"),
      join(destination, group, key + ".film.json"),
    );
  }
}
writeFileSync(join(destination, "index.json"), JSON.stringify(index));
