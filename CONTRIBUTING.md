# Contributing

Thanks for looking. This is a research prototype kept by one person, so the bar is "does it make the game play better, and can it be checked".

## Before you start

- You need your own ROM to run most of the code; see the [README](README.md#what-you-need). Never add a ROM, a save state, or anything taken from one (graphics, music, code) to a commit. `.gitignore` covers the usual files.
- Keep keys and addresses in `.env`, which Git ignores.

## Making a change

1. Run `bash scripts/setup.sh` once, then `npm test`. All tests should pass before and after your change.
2. If you touch how stages are played, run `npm run gary:regress`. It plays eight stages with the mock player in about a minute and compares them with a recorded baseline.
3. If you change how a stage's map is built (`lib/planner/platform-sectors.ts`, `lib/planner/course-sectors.ts`, `lib/planner/sector-extract.ts`, `lib/planner/sector-cache.ts`), raise `sectorVersion` in `lib/planner/platform-sectors.ts` so cached maps are rebuilt.
4. If you change the game host (`src/`), rebuild with `cargo build`. The scripts run `target/debug/nes-host`, which is built optimised.
5. If you change what is sent over the Neuro SDK, read the SDK's [best practices](https://github.com/VedalAI/neuro-sdk/blob/main/API/BEST_PRACTICES.md) first. In particular: register and unregister actions only on entering the world map or a stage.

## Reporting a problem

Say which stage or map position, who was playing (the mock, with its `--seed` and `--first`, or a model), and attach the run's folder from `run/` if you can. Runs with the mock are repeatable from their settings.

## Making a release

1. Set the same version in `package.json` and `Cargo.toml` (then `cargo build` once so `Cargo.lock` follows), and commit.
2. Tag that commit `v<version>` and push the tag. The Release workflow builds the Linux and Windows downloads and publishes them with their checksums.

To build a download by hand: `cargo build --release`, then `node cli/package-release.ts --platform=linux-x64 --host=target/release/nes-host`. For Windows, build with `--target x86_64-pc-windows-gnu` (needs the MinGW toolchain) and pass `--platform=win-x64`. The result lands in `dist/`.

