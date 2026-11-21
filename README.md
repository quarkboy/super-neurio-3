# Neuro plays Super Mario Bros. 3

A local NES integration for Neuro-sama. Neuro gives a free-form order, Jev picks a short controller move using decoded game state, and the native host applies its buttons on emulated frames. A limited local rehearsal controller exercises the same pipeline without credentials.

See the [full-game implementation plan](docs/full-game-plan.md) for the campaign roadmap, controller milestones, and performance test suite.

## Play the first encounter

In Fedora WSL, run `npm start` from the project root. Open [the control room](http://localhost:8787), press **Start**, then **Pause** and **Load World 1-1**. The practice point has Small Mario moving toward the first Goomba. While paused, send **Stomp it**, **Jump over the Goomba**, or **Turn around and run away**, then press **Resume**. Pause and reload the same state between attempts. A replacement order interrupts the previous controller move.

The native SDL window renders the full-rate game and plays its audio. The web monitor shows a lower-rate preview. **Take manual control** enables keyboard or a standard-mapped browser gamepad while the control room has focus. Arrow keys move, Z presses A, X presses B, Enter presses Start, and left Shift presses Select. **Save checkpoint** and **Load checkpoint** use a separate operator slot.

## Setup on a fresh checkout

Use a recent Rust toolchain, SDL2 development libraries (Fedora package `SDL2-devel`), Git, and Node.js 22.18 or newer with npm. Create `roms/` and place your own US PRG1 SMB3 iNES cartridge there, or set `ROM_PATH` in your local `.env` to an existing file. The adapter checks mapper 4 and the SHA-256 of the PRG+CHR payload. Run:

```sh
(umask 077 && cp -n .env.example .env)
bash scripts/setup.sh
npm test
npm start
```

Keep API keys in the ignored `.env` file. The tracked `.env.example` lists the supported settings with blank credential fields. Gary manages its OpenRouter credentials in its own local profile.

Setup creates a local TetaNES checkout on the `neuro-integration` branch at upstream commit `344b607bb40fcbc021d7d965d25661d4885858f5`, builds the host, installs the protocol test dependency, and generates the World 1-1 save through normal controller inputs. Rerunning setup preserves an existing emulator checkout. ROMs, checkpoints, runtime output, credentials, and the emulator checkout are ignored by the parent repository.

In this workspace the console can also run as a transient Fedora user service. Use `bash scripts/console-service.sh` to start it after a shutdown, `systemctl --user restart neuro-mario-console` after changing configuration, and `systemctl --user stop neuro-mario-console` to close it. Use one console instance per workspace. For a machine without a display or audio device, set `HEADLESS=1` in `.env`.

## Connect live services

Set `NEURO_SDK_WS_URL` to the WebSocket endpoint supplied for your session (or a local SDK simulator). Set `TYPESAFE_API_KEY` and optionally `JEV_MODEL` in `.env`. Restart the service, start the emulator, and select **Jev** in the console. The application defaults to local rehearsal at launch.

The Neuro bridge registers `give_order({instruction})`, acknowledges validated actions immediately, sends significant outcomes as context, and refreshes quiet scene context during play. Jev receives the original order, the initial and latest observations, and the available moves. The service accepts one decision request at a time. Pause, load, manual takeover and replacement orders invalidate pending work. Replies older than 30 emulated frames expire. Each move has a bounded button sequence. The displayed latency runs from receipt of the observation until the emulator acknowledges applying the decision. The 250 ms setting controls the minimum request interval.

## OBS

Capture the game window and its audio. On a 1920×1080 scene, size the game to 1440×1080 on the left. Add [the stream sidebar](http://localhost:8787/overlay) as a 480×1080 Browser Source at X = 1440, Y = 0. Set its frame rate to 30 or 60. It displays the order, actual NES inputs, last outcome and observed scene. If your Windows capture backend cannot select a WSLg window, use a display capture cropped to the game window.

## Record and replay controller input

Set `NES_RECORD=1` in your local `.env` and restart the console service. Each **Start** opens a fresh file under `run/traces/`; the service log prints its path. Play through the normal console and press **Stop** to finish the recording. Replay it from the project root:

```sh
npm run replay -- run/traces/RECORDING.jsonl
```

Replay starts from power-on with the same ROM and uses the native frame controller. It reapplies controller changes at their original frame boundaries and restores any checkpoint loads embedded in the trace. No model connection, SDL window, or original save slot is needed. Each frame is checked against the applied button mask, decision acknowledgement, CRC32 of the serialized emulator state, and CRC32 of the RGBA video frame. Success reports the verified frame count. A mismatch identifies the first divergent frame and timeline. An interrupted recording without its end marker reports an incomplete trace. Recordings can contain game state and pixels and belong in the ignored `run/` directory.

To record a standalone host, pass `--record PATH` after the ROM path (the directory must exist and the file must be new). SDL, real-time `--headless`, and `--batch` all advance the same controller. In batch mode, send `play`, then `input` and `{"op":"step","frames":30}` to advance the queued move. Existing `step` commands that specify a mask still run that exact input for the requested frames. A successful load increments the timeline and clears pending input. A decision can carry the timeline of the observation it used and an inclusive host-frame deadline (`until`).

## Run the named gameplay fixtures

Each fixture advances the native emulator from a known start. An independent check reads game memory to score the result. An unexpected change in lives or reaching the frame limit without meeting the goal fails the trial.

| Fixture | Goal |
| --- | --- |
| `first-goomba` | Jump and squash the first Goomba in World 1-1. |
| `cross-gap` | Cross the four-tile pit in World 1-1 while airborne and land on the far side. |
| `map-to-level` | Enter the World 1-1 panel and reach the playable level entrance. |
| `title-to-map` | Start a one-player game from the title and move from Start to the first World 1 junction. |
| `death-to-map` | After falling into the 1-1 pit, lose exactly one life and move to the first junction on the map. |
| `goal-card` | Jump into the World 1-1 goal card and regain control on its cleared map panel. |

The goal-card fixture plays a recorded controller approach from power-on. At frame 1892 the selected policy takes over with the card 119 pixels ahead. The score requires a new card in inventory, the in-level card-hit flag, the completion bit for 1-1, and Mario standing on the cleared tile when map input returns. Run `npm run fixture -- goal-card` for rehearsal or add `--policy=jev` to use Jev.

The control room and Neuro receive distinct updates for Mario dying, the life counter changing, and map input becoming available. A standing order survives the death and map return. Jev receives its next move request when input is available. Both map fixtures verify movement between two nodes.

```sh
npm run fixture -- --list
npm run fixture -- cross-gap
npm run fixture -- first-goomba --policy=jev
npm run fixture -- cross-gap --delay-frames=36
npm run replay -- run/traces/SESSION.fault-1.json
```

Fixtures always record. The default rehearsal policy runs offline. The Jev policy uses your local credential and records the provider response time. The fixture pauses emulated time during inference so you can independently set delivery latency in frames. The 36-frame example intentionally exceeds the 30-frame decision deadline and exits with a failure report. Use the printed report path for the replay command. To test missing replies, add `--fault=drop-first` or `--fault=drop-all`.

In live play, enable recording with `NES_RECORD=1`. Set `NES_TRACE_DIR` to choose a directory other than `run/traces/`. The `.decisions.jsonl` journal ties an order to its observation, candidate moves, selected move, timing, and host acknowledgement or rejection. A fault report retains up to 60 recent observations with available preview images and 64 journal events. Replaying the report verifies the native recording through the reported timeline and frame, even while the session is still recording. Keep the report and replay in their recorded location.

## Measure decision latency at the World 1-1 pit

```sh
cargo build --locked
npm run gap-timing -- fixed 0 6 12 15 18 19 20
npm run gap-timing -- jev --trials=5
npm run gap-timing -- fixed 25 --lead=12
```

Both modes replay the same approach and keep Run + Right held while awaiting one move. The fixed sweep delivers the recorded `jump_at_edge` choice after an exact number of emulated frames. The Jev trial runs the native headless clock continuously during the real HTTP request. Trials use a fixed order and the same move validation and native input controller as the console. Each output row gives frame numbers relative to loading the World 1-1 checkpoint. `reply` is the latest observed frame when the choice arrived. `applied` is the native acknowledgement. `firstA`, `takeoff` and `landing` distinguish the jump-button press, upward movement and independently scored landing. Each row includes its replay path. A scored miss is a result row so a sweep continues through the failure boundary.

From the standard observation at frame 396, deliveries delayed 0 through 19 frames cleared the gap. At 19 the host applied the move on frame 416 and Mario landed on 469. At 20 the move was unavailable and Mario walked off on 417. Five paced Jev trials on this approach all chose the edge jump, took off on 410 and landed on 463. Provider times ranged from 128 to 228 ms. An offline stress test moving the observation 12 frames earlier cleared the same gap with a 25-frame delay.

## Development

In the control room, **Show gap edges** marks the left bank in yellow and the right bank in cyan on the matching game frame. In horizontal plains rooms the observation reports the width of a nearby opening through the base floor, each edge's signed distance from Mario's center, and the two bank heights. Other tilesets and vertical rooms still use the existing observation.

Run `node --env-file-if-exists=.env --test tests/gap-observation.test.ts` to replay the recorded World 1-1 jump one frame at a time. The test checks the model's gap data, Neuro's description, and both projected lip positions across 70 consecutive frames. It measures the edges in the emulator JPEG independently of RAM. The first mismatch reports its timeline and frame.

- `src/main.rs` drives TetaNES, peeks CPU and cartridge memory without side effects, outputs frame snapshots, and accepts timed input, conditional takeoff, save/load, and deterministic batch-step commands. `src/controller.rs` handles holds and takeoff gates. `src/trace.rs` records and verifies controller runs. Its line-delimited JSON interface uses stdin/stdout.
- `service/smb3.ts` maps RAM to the scene, Mario, nearby actors, and horizontal-level terrain. It defines the moves that Jev can choose and the limited rehearsal rules. A new game can reuse the native host and supply its own decoder and moves.
- `service/server.ts` owns the session, order lifecycle, loopback HTTP console, and event stream. `service/bridges.ts` implements the Neuro WebSocket and Jev Choice interfaces.
- `scripts/batch.ts` replays frame-counted button sequences on the real core. `npm run practice` regenerates the World 1-1 checkpoint. `npm test` exercises three distinct gameplay outcomes, order replacement against a local Neuro WebSocket server, and Jev request/response handling against a test double. The replay test compares SDL and batch frame by frame, replays the same trace ten times, and checks that a damaged trace fails.
- `web/` holds the operator and OBS views. Both consume the same frame-numbered session state.

Verified gameplay targets include entering World 1-1, stomping its first Goomba, crossing a four-tile pit, recovering from a death and collecting the goal card from a prepared approach. The card trial follows the automatic return until the cleared 1-1 panel accepts map input again. Other areas can run in the emulator. The adapter currently reports a subset of actor names, models horizontal metatile solidity, and has limited title/map actions. Vertical terrain, specialized minigames, and later-world tactics need additional game-specific decoding and playtesting.

References include [TetaNES](https://github.com/lukexor/tetanes), the [US PRG1 disassembly](https://github.com/captainsouthbird/smb3), the [Neuro protocol](https://github.com/VedalAI/neuro-sdk/blob/main/API/SPECIFICATION.md), and [Jev Choice](https://docs.typesafe.ai/primitives/choice).
