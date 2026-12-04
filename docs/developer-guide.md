# Developer guide

This guide covers the active codebase layout, native emulator host, planning pipeline, mock/regression harness, and verification checks for Super Neurio 3. For setup and running the campaign, start with the [README](../README.md).

## Codebase layout

- **[src/](../src/)**: Rust native host (`nes-host`) wrapping the patched TetaNES core:
  - `src/main.rs` — CLI entrypoint (`--batch`, `--version`) and stdin/stdout JSON loop.
  - `src/host.rs` — `Host` session state, `Command` dispatch, state checkpoints, frame/audio capture, and fixture helpers.
  - `src/controller.rs` — controller hold queues and conditional takeoff gates.
  - `src/fork.rs` — speculative `Fork` abstraction choosing `LogicCore` or headless `ControlDeck`.
  - `src/logic_core.rs` — fast headless 6502 + MMC3 logic-only core for speculative forecasts and rehearsals.
  - `src/probe/` — parallel course forecasting (`mod.rs`, `forecast.rs`, `followups.rs`, `prefix.rs`, `scroll.rs`, `layout.rs`, `map.rs`, `vblank.rs`).
- **[lib/](../lib/)**: TypeScript domain logic run directly via Node native type stripping (`>= 22.18`):
  - `lib/shared/` — CLI flag parsing, array utilities, and SHA-256/state hashing.
  - `lib/smb3/` — PRG1 memory map constants/decoders (`memory.ts`, `state.ts`), RAM/tile observer (`smb3.ts`), and quicksand helpers (`quicksand.ts`).
  - `lib/emulator/` — host spawning/IPC (`host.ts`, `host-path.ts`), ROM verification (`rom.ts`), IPS patching (`ips.ts`), PNG utilities (`png.ts`).
  - `lib/planner/` — static sector graphs (`platform-sectors.ts`, `course-sectors.ts`, `sector-extract.ts`, `sector-cache.ts`), runtime landing search (`landing-graph.ts`, `landing-motor.ts`, `course-motor.ts`, `maneuvers.ts`, `room-state.ts`, `seen-memory.ts`, `probe-client.ts`, `search-stage.ts`), combat/bosses (`stage-combat.ts`, `boss-setups.ts`), autoscroll/handoffs (`handoff-safety.ts`, `deck-departure.ts`, `motion-prediction.ts`, `course-loop.ts`, `stage-routes.ts`).
  - `lib/course/` — goal tracking (`goals.ts`), course session & menu pipeline (`directed-course.ts`, `local-scoring.ts`, `vertical-choices.ts`, `decision-menu.ts`, `menu-format.ts`, `menu-rank.ts`, `quick-menu.ts`, `deadline-course.ts`, `verified-course.ts`, `compound-course.ts`).
  - `lib/campaign/` — world map graphs/navigation (`map.ts`, `stages.ts`, `entrances.ts`, `trial.ts`, `play.ts`).
  - `lib/sdk/` — Neuro Game SDK client (`gary-link.ts`), map actions (`gary-map.ts`), and stage turn loop (`gary-level.ts`).
  - `lib/stream/` — HTTP/WebSocket stream server (`watch.ts`), pitch-preserving time stretcher (`time-stretch.ts`), and goal overlay state (`goal-frame.ts`).
- **[cli/](../cli/)**: Entrypoints invoked by npm scripts and releases (`campaign.ts`, `mock-world.ts`, `mock-regress.ts`, `precompute-sectors.ts`, `sprite-patch.ts`, `package-release.ts`, `start.ts`).
- **[scripts/](../scripts/)**: Host setup and TetaNES patch stack (`setup.sh`, `tetanes-*.patch`).

## Director, Sector Maps, and Speculative Core

Each paused course decision builds a short menu of moves backed by native NES forecasts:

1. **Static topology (`lib/planner/course-sectors.ts`)**: `npm run courses:precompute` builds fixed platform/jump graphs per stage room under `run/course-sectors/` keyed by payload SHA-256 and `sectorVersion`. Opening an uncached course builds its topology automatically.
2. **Menu & compound lookahead (`lib/course/`)**: `quickMenu` + `enrichQuick` provide an immediate deadline-safe shortlist, `openVerifiedCourse` / `openDirectedCourse` run deeper sector + search planning, and `openCompoundCourse` chains multi-move sequences and prefetches successor states while the AI thinks.
3. **Logic-only core (`src/logic_core.rs`)**: `LogicCore` is enabled automatically on deferred-PPU hosts (`eventPpu === "deferred"`, used by the campaign, mock, deadline, and compound/probe runners), which default `NES_PREDICTION_LOGIC_CORE=1` in [lib/emulator/host.ts](../lib/emulator/host.ts). Hosts opened with `openEncounterHost`'s default settings (`eventPpu = false`) run forecasts on exact `ControlDeck` clones unless `NES_PREDICTION_LOGIC_CORE=1` is set. Probe/explorer hosts passing `logicSteps = true` alongside `eventPpu === "deferred"` also default `NES_HOST_LOGIC_STEPS=1` to step rehearsals on `LogicCore`.
   - `NES_PREDICTION_LOGIC_CORE=1` enables `LogicCore` for forecasts even on default (`eventPpu = false`) hosts.
   - `NES_PREDICTION_LOGIC_CORE=0` disables `LogicCore` for forecasts and uses exact emulator clones.
   - `NES_PREDICTION_LOGIC_CORE=verify` runs every probe and explorer step on both `LogicCore` and exact `ControlDeck` and prints any RAM/cart divergences to stderr.
   - `NES_HOST_LOGIC_STEPS=0` keeps explorer stepping on the exact `ControlDeck`.

## Active Commands & Verification

```sh
# Build & test Rust native host
cargo build
cargo test
cargo clippy --all-targets -- -D warnings

# Typecheck, lint, and smoke-check ROM + host
npm run typecheck
npm run lint
npm run doctor

# Tests requiring no ROM vs full test suite (ROM + host)
npm run test:norom
npm test

# Benchmark mock runs and regression check (8 benchmark stages)
npm run gary:mock -- --world=1
npm run gary:regress
```

Run `npm run gary:regress -- --update` only when an intentional planner improvement changes baseline outcomes in [tests/data/mock-regression-baseline.json](../tests/data/mock-regression-baseline.json).

References: [TetaNES](https://github.com/lukexor/tetanes), the [US PRG1 disassembly](https://github.com/captainsouthbird/smb3), and the [Neuro SDK specification](https://github.com/VedalAI/neuro-sdk/blob/main/API/SPECIFICATION.md).
