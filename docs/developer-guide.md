# Developer guide

This is the working guide to the older runners and tools: single-stage play with Gary, the script workbench, the first prototypes, profiling and replays. For what the project is and how to run the current game, start with the [README](../README.md). Links into `run/` point at local recordings, which are not part of the repository.

A local NES integration for Neuro-sama. In the current prototype, Gary chooses each maneuver and a deterministic motor performs it with NES controller input. GLM 5.3 cleared five of nine World 1 encounters in one comparable trial. A later airship clear brought the total demonstrated across configurations to six. [Current project status and plan](project-status-and-plan.md)

## Play a course with Gary and the explorer

The director remembers executed approaches, landings, passages and deaths across lives in each course session. When Mario repeats an unproductive route, Gary gets a hint based on those turns and up to three moves with different expected consequences. Acquiring a shell, opening a passage or changing the boss objective gives the director a new situation to evaluate. The live window shows the hint. **Next loop hint** in a saved replay jumps to the decision and shows which earlier turns triggered it.

For stream play, use `--attempts=unlimited` with `npm run gary:course -- --stage=2-pyramid --watch`. The separate `--max-turns` limit still applies.

With the native host built, the US PRG1 ROM installed, and the dedicated Mario Gary profile running, start a level in Fedora WSL:

```sh
npm run gary:course -- --stage=1-1
```

Gary chooses one numbered move per pause and can override the explorer's suggestion. The SDK sends the level goal on connection and the room goal on entry or when newly observed information changes it. Both refresh after roughly 32,000 estimated tokens. Each action request gives the explorer's short-term goal and suggested move. Every numbered option reports its expected progress, such as opening the target brick or landing 32 pixels closer. Unknown progress means the director lacks a forecast for that comparison. A lost life restarts the course at its entrance. The director retains observed connections, enemy sightings and death locations across lives.

To watch a live game, run `npm run gary:course -- --stage=2-pyramid --watch` and open [the local watch window](http://127.0.0.1:4183/). Click **Enable sound** to hear the NES. The window shows the menu during each pause and highlights Gary's selection during playback. A cyan arrow points to the explorer's current target. It follows a visible shell carrier, turns amber at a remembered location, and points outward at the screen edge for an offscreen target. A search without a known location has no arrow. Use `--watch-port=4184` to choose another port.

The default director offers up to ten motions. While Gary is considering a menu, it rehearses the next decision after each of the three highest-ranked choices. A matching save-state fingerprint lets the director use the completed forecast. When the chosen branch is ready, the director can register its next action schema during playback and checks the available moves again at the pause. On a miss it checks urgent motions first and stops waiting at 125 ms to leave time for SDK delivery. Remaining untested motions are labeled **unchecked**. The run records the time from the final live frame to socket send and flush. Matched Gary receipts in `gary-telemetry.json` measure when Gary accepted the force. Entrance loading and first-menu preparation happen before play opens. The game clock pauses while Gary thinks.

Use `--full-context` to compare the broader menu and detailed prompt under the same deadline. Use `--legacy-menu` for the original exhaustive preparation. To measure all World 1–3 stages, run `npm run gary:worlds -- --out=run/gary-menu-validation`. With an idle Gary profile it plays one life per stage in each mode, saves a verified replay for each completed recording, and updates `scorecard.json`. Running the same command resumes the scorecard. Campaign options include `--stage=2-pyramid`, `--mode=compact`, `--attempts=5`, and `--max-turns=500`. Use a fresh output directory when changing settings.

Use a stage ID such as `2-pyramid` or `3-fort-1`. Defaults are four entrance attempts and 400 decisions. For simulated motions the director uses one trajectory when it detects no active RNG actor and up to four generated seeds when it detects one. Rocky Wrench is not sampled: its only random read is the thrown wrench's starting vertical speed, so a single forecast beside one runs from the live RNG and is exact. On a cache miss it checks the endpoints first, then checks the strongest candidates for coasting danger and escape jumps. In boss encounters the shortlist retains the strongest sampled hit and reward and gives Gary their odds. Change the limits with `--attempts`, `--max-turns`, and `--samples` (2–16). Each run prints the path to its decision log, including Gary's prompt, choice, the buttons played and the observed outcome.

For faster course predictions, `--skip-vblank-wait` skips the ROM's idle polling loops. The experimental `--event-ppu` option also skips pixel processing on eligible visible scanlines and caches which sprites cover each scanline. Changes to sprite Y coordinates or sprite height refresh that cache. Live moves and replay rendering use the exact clock. The session records the clock choice so preparation profiles can reproduce it.

Use `--deferred-ppu` to enable the cached prediction clock and batch its updates during the quiet portion of visible scanlines. The PPU catches up before register accesses, mapper writes, and the sprite fetch interval.

Wherever the deferred clock is selected, forecasts run on a logic-only core instead of the full emulator. It executes the 6502 and the MMC3 banking, delivers NMI and the MMC3 scanline interrupt from a per-scanline schedule, and skips the wait-for-vblank loop. It has no APU and draws nothing. A fork is seeded from the live console at a frame boundary and falls back to the exact emulator when the state cannot be represented. The explorer host also keeps its rehearsed state on the core, so its steps, saves and loads avoid the full emulator; until it loads an exact checkpoint again it answers only `step`, `probe_course`, `scroll_route`, `save` and `load`. The host that plays the real game always uses the exact emulator. Forecast memory matches the exact emulator except for dead bytes below the stack pointer.

Set `NES_PREDICTION_LOGIC_CORE=0` to forecast on the exact emulator, or `NES_PREDICTION_LOGIC_CORE=verify` to run every course probe and explorer step on both and report differences on stderr, with totals when each host exits. `NES_HOST_LOGIC_STEPS=0` keeps explorer steps on the exact emulator. To compare the core with the exact emulator directly, run `cargo run --offline --example logic_core_check -- ROM STATE [forecasts] [frames]`.

Run `npm run courses:precompute` once to cache the fixed geometry of the playable courses. Supply course IDs to build a subset. Starting a directed course builds its cache automatically if needed. The cache is keyed by the cartridge hash and graph format in `run/course-sectors/`.

The retail level loader supplies the tiles and linked layouts. A flood fill groups adjacent supported positions with headroom into platforms. Each cached connection records its takeoff, landing, required action and eligible suits. Small and tall Mario have separate clearance maps. Suits with the same ground abilities share adjacency lists. A* uses these connections for the current form and accounts for carrying a shell, a charged flight meter and available runway. Opening a wall or changing a supporting tile repairs the affected connections for this life. The fixed cache remains available for retries.

Gary sees a screen objective from the route. The motor samples actual NES inputs and enemy timings from the paused state. Moving platforms, swimming, combat and unmodeled connections can require a local emulator search. That search shares a 24-node budget and a 1,000 ms allowance across the turn. An in-flight emulator batch can finish after the allowance. Adjust it with `--budget` and `--search-ms`.

Open the run's `replay.html` in a browser to watch with game audio. Choose a decision to compare the offered trajectories with Mario's actual path, see the recorded goal arrow, read Gary's prompt, or inspect the sampled survival counts. Toggle thinking pauses to watch at game speed. The director saves a standalone replay for clears and for partial runs with at least one completed decision. To rebuild a replay from its archive, run `node scripts/gary-course-replay.ts run/<run-folder>`.

Expand **Decision timings** for the current turn and the run's median, 90th percentile and range. Gary's response time measures the round trip from requesting a move to receiving her choice. The full decision pause starts when the director begins preparing the choices and ends when it accepts the move. Preparation includes the explorer search and RNG simulations. The thinking-time playback toggle uses Gary’s recorded response time. Older recordings have response times only.

To profile preparation, build the native host with `cargo build --offline`, then run `npm run gary:profile -- <archive> [turns]` on a Gary course recording with an archived entrance state. It regenerates each menu, executes Gary's recorded choice, and checks the inputs and state hashes. The report in `run/preparation-profile-*/profile.json` breaks down wall time, candidate counts, and RNG trajectories per decision. Native `sampled_frames` counts the initial move frames across seeds and excludes post-arrival checks. Append `--compare-checks` after the turn count to measure follow-up jumps, neutral waits, and one versus multiple RNG seeds on the same paused states. Comparison runs use disposable forks and are timed separately from preparation.

You can also run the replay command while Gary is playing or after an interrupted session. It writes `preview.html` through the latest completed decision, using a separate emulator so Gary can continue.

Use `--profile-landings` after the turn count to record the NES frames spent coasting, waiting and trying jumps for each landing. The report includes batch completion times and candidate forecasts repeated in later passes. A diagnostic comparison replays the same batches with exhaustive escape checks disabled on disposable forks. The director uses its normal safety checks for every recorded choice.

During a paused decision the director caches each RNG seed’s outcome under the exact controller frames it executed. It keeps the first seed’s emulator state for landing checks. If a different seed supplies the representative landing, it can replay that seed while reusing the other outcomes. The neutral coast also supplies the 45-frame footing check. Advancing or loading the live emulator clears both caches. Preparation profiles count reused move-and-seed trajectories, escape jumps, and neutral trials separately from the options offered to Gary.

The director tests releasing the controls for 120 game frames (about two seconds). When no active RNG actor is present at the start or the move endpoint, surviving the entire window without damage skips all escape jumps, including when Mario coasts or lands during the check. With an active RNG actor, the director measures survival across the configured seeds. When searching for an escape on a representative trajectory, it can stop at the first tested unharmed landing in known terrain. If none qualifies, it finishes the survey. Gary can reuse the tested jump. Use `--verify-landings` to compare with an exhaustive survey or `--audit-escapes` to record the neutral outcome and number of jumps for each offered landing.

Add `--profile-emulator` to a live `gary:course` run to trace individual simulations. For example, `npm run gary:course -- --stage=2-pyramid --max-turns=250 --profile-emulator` starts at the pyramid entrance. The replay’s decision timing panel shows the simulated frames, escape jumps, and slowest simulation for the selected turn.

Each `probe_course` entry in `emulator-trace.jsonl` contains the turn, batch, director phase, move inputs, native batch timing and individual trials. A trial includes its zero-based move index, seed or recipe index, executed frames, elapsed time, time inside `ControlDeck::clock_frame`, and its slowest frame (one-based). A reused endpoint contributes no first-move trial. Individual worker times overlap. Use the batch wall time for decision latency. Live and explorer `step` entries also report their actual frame count and frame-clock time. The replay renderer writes the totals by phase and trial type to `emulator-summary.json`.

The candidate menu and room route search simulate common controller inputs once per starting state and RNG seed. Workers pick up independent branches when inputs diverge. Landing checks can still use a retained endpoint. The native batch profile records logical move frames, actual frame advances, and the number of workers that advanced a branch. Each `move_prefix` trace identifies the contributing move indices and the starting frame of the shared segment. The replay counts complete trajectories and shows the repeated frame advances avoided. In archives from before prefix sharing, `movePrefixWork` reports the potential savings.

For an autoscroll run with more time to check landings, use `npm run gary:course -- --stage=1-4 --verified-menu --watch`. This mode pauses the game while it tests the compact menu's follow-up moves. It opens with the full planner and calls it again when the quick search has no verified suggestion or the room is outside forced scrolling. It records which search supplied each decision.

During forced scrolling, the room goal is to survive. The short-term goal names the next route platform or exit. Gary can wait on safe footing until the camera reveals it, then choose among tested moves toward it. A neutral wait hands back control when the target appears. Where moving platforms bridge disconnected parts of the fixed map, the director uses the next fixed landing as a target and tests the intervening moves in the emulator.

For a continuous World 1 campaign, run `node --env-file-if-exists=.env scripts/gary-world1-live.ts --verified-menu` in Fedora WSL. Gary starts with 99 lives and plays the six numbered courses, fortress, Hammer Bro and airship. The map runner carries lives and course observations between visits and saves a replay for each attempt. [Live watch window](http://127.0.0.1:4183/)

Add `--world=2` for the five desert courses, fortress, quicksand, pyramid, roaming Bros and airship. If there is no walking route to a remaining course, the World 2 runner can select its panel on the current map. Castle dialogue and boarding advance on screen before Gary receives her first airship menu. The handoff checks for a physical response to steering on emulator forks.

The first six candidates depend on Mario's footing. The director prioritizes a previously tested continuation from the same state, a cached route, or an immediate evasion when available. From stable footing it tests long coasts and jumps through touchdown. From a sinking deck it prioritizes departures. In midair it considers steering and prior landing evidence. When the first six yield fewer than two safe input families (jump, steer, coast), or no safe progress, it rechecks a previously predicted landing from the live state if available, then tests the remaining candidates as needed.

For this search, a verified move survives every sampled trajectory without damage and has a tested continuation, reaction window, or objective result. Autoscroll progress means achieving an objective or advancing the camera for a move of at least 20 frames with support at the endpoint and no forecast neutral damage or death in the next 18 frames. Ranking favors reaction time and space ahead of Mario. A coast stops early if Mario leaves his footing. Jumps can carry through a steering change to touchdown.

Run `node scripts/report-course-search.ts <run-directory>` to inspect decisions, four-frame-or-shorter inputs, menu times, the number of first groups that found a verified or progressing move, and how often the director widened its search. The per-move counts are grouped by starting footing. They describe the candidates actually tested during that run. The full turn log includes the sampled outcomes used for each group. [1-4 and 3-6 measurements and replays](experiments/autoscroll-menu.md)

### Historical World 1–3 results

The one-life deadline campaign recorded both menu modes for 66 stages. Of the 36 play courses, Gary cleared 14 with full context and 11 with compact context. Both 1-4 attempts ended in death on decision 7. All 2,529 local sends met 200 ms. Seven of 1,720 measured SDK receipts exceeded it. The autonomous explorer separately cleared all 36 play courses. The menu-readiness replay can supply archived inputs missing from a new menu, so its measurements apply to the recorded trajectory. [Gary scorecard](../run/gary-menu-validation/report.md) · [Explorer clear records](experiments/stage-objectives.md)

## Play by writing scripts

The earlier scripted platformer workbench gives the player a paused text view and lets her write short button scripts, rewind and watch her attempts. Codex cleared all of World 1-1 this way and replayed the 23 winning scripts continuously through the card award and map return. [Watch or reproduce the clear](experiments/scripted-course.md) · [Experiment plan](scripted-platformer-plan.md)

Gary with Gemini 4 Neon cleared 1-1 over the Neuro Game SDK, and Codex cleared 1-2 with the same scripting interface. Use `npm run gary:live` with the dedicated local Gary profile to watch a fresh attempt. [Replays, transcripts and setup](experiments/scripted-transfer-gary.md)

After the local ROM and native host are set up, run `npm run platformer` in Fedora WSL. The workbench starts paused at the 1-1 entrance and prints a text map, speeds and visible actors. Enter one call per line and submit with `:run`. For example:

```text
hold("RIGHT+B", 18)
wait(4)
:run
```

Use `:rewind 0` to restore the entrance or choose another printed checkpoint. A syntax error leaves the same turn open for a corrected submission. Add `-- --forgiving` to normalize button case, curly quotes and a missing trailing parenthesis. Each session writes a private journal and a standalone `replay.html` to the directory printed at startup. Select an attempt to watch its path from the entrance, including the script lines and applied buttons.

The first trial ends on death or on landing at least 24 pixels past the original Goomba. Codex produced both a stomp and a live bypass after rewinding to frame 48. Reproduce the attempts with `npm run platformer < docs/experiments/scripted-goomba.txt`. [Stand-in transcript](experiments/scripted-goomba.txt)

Try a matched observation checkpoint with `npm run platformer -- --encounter=pipe --variant=B --format=numeric`. Encounters are `goomba`, `pipe` and `gap`, each with starts `A` and `B`. Choose `numeric` for actor distances, surface spans and elevations, or `map` to include the tile grid. [Twelve-trial comparison, scripts and replays](experiments/script-observation-study.md)

To play with fixed-length turns, add `--cadence=fixed60` after the npm `--` separator. Each script must request exactly 60 frames. The default lets the player choose 1–300 frames. [Turn-length comparison, blind repeat-jump baseline and syntax-repair trials](experiments/script-turn-study.md)

## Earlier Jev prototype

Start with the [maneuver-controller validation sequence](full-game-plan.md#maneuver-controller-validation-sequence) for the mushroom-detour experiments and the steps through World 8. The [full-game implementation plan](full-game-plan.md) also covers the emulator, stream operation, and campaign performance tests.

Run `npm run mushroom` with the local ROM, built host and configured Jev key to watch the two-choice controller. It restores the same 1-1 state for “get the mushroom” and “leave it,” prints both independently scored outcomes, and provides a synchronized local replay. [Mushroom trials and transfer results](experiments/mushroom-fork.md)

Run `npm run mushroom -- --wood` to watch the wall encounter in 1-3. The replay shows the order, both offered maneuvers and the buttons applied by the emulator. [Footing, walls and live request timing](experiments/footing-and-walls.md)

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

Live Jev requests include the configured polling interval, the previous observed delay from observation to applied input, and an estimate of when another input could replace an interruptible move. The estimate assumes the same delay on the next request. Each move lists its duration in frames and whether the scheduler waits for its sequence to finish. Frame-stepped fixtures report their injected delay instead.

In playable levels Jev gets ordinary movement choices based on whether Mario is grounded or airborne. A leftward or rightward jump can be queued in the air and fires on landing. Geometry and actors are reported as observations. Encounter-specific moves such as `jump_across_pipe` and `jump_to_card` belong to the assisted rehearsal and fixture baseline. The earlier successful 1-1 replay used that assisted menu.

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

To test “stomp on the goomba” from the 1-1 entrance with the game frozen during each model request, run `npm run fixture -- entrance-goomba --policy=jev --step-frames=15`. Each reply takes effect on the next emulated frame. The next decision can replace any unfinished input after 15 frames, including a jump. The trial ends early on a verified stomp or failure.

### Play all of 1-1 with Jev

This run starts at the playable entrance. Each call asks Jev for a D-pad direction and an A-button behavior on the same frozen frame. The choices stay the same throughout the level. Repeated jumps use Mario's grounded flag to release and press A again.

```sh
npm run fixture -- clear-1-1 --policy=jev --controls=buttons \
  --step-frames=900 --contact-radius=160 --close-step=45 --target-radius=96 \
  --last-loss=docs/experiments/1-1-losses.json "--order=don't die and clear the level"
```

The long turn limit is 900 emulated frames. The fixture requests input sooner near the goal card or a hazard resembling one from Jev's recorded losses, then uses a 45-frame limit while it is close. Jev sees nearby terrain and actors, measured motion, and the results of up to four recent choices. When a previous loss matches the current surroundings it also sees that observation. The controller gets its buttons solely from the two answers. For a fixed-period comparison, omit all proximity and loss flags and set `--step-frames` to the desired interval.

The lowest count observed was 13 calls, or 26 individual button answers. Mario retained four lives, collected the card and returned to the cleared 1-1 panel. In five additional runs with those settings, two cleared in 13 and 44 calls. [Replay and experiment notes](experiments/world-1-1.md)

## Run the paused explorer across all eight worlds

With the local PRG1 ROM and a current `cargo build --offline`, `npm run campaign:search` prepares the entrances, runs the survey, and independently replays clears. To try one stage at the pyramid's search allowance, run `npm run campaign:search -- --stages=3-fort-1 --budget=4800 --total=14400`. Each invocation writes to a new archive under `run/`. [Campaign scorecard](experiments/campaign-explorer-scorecard.md) · [Implementation plan](campaign-explorer-plan.md)

To compare against the original explorer, run the full survey with `--original-explorer`. Pass its archive followed by any retest archives to `node scripts/campaign-scorecard.ts SURVEY RETEST`. The resulting folder includes a Markdown scorecard, every selected trial and a manifest of all attempts. Run `npm run campaign:search -- --verify=ARCHIVE` to replay its credited outcomes. Use `--entrances=DIR` to verify them from independently regenerated entrance states.

The current paused advisor pursues Koopalings, Boom Boom, and their rewards, searches for grounded intermediate landings, and routes through remembered door destinations. Use `--survey-explorer` to run the earlier card-and-portal advisor with working map pipes. [Boss and exploration trials](experiments/stage-objectives.md)

## Measure decision latency at the World 1-1 pit

```sh
cargo build --locked
npm run gap-timing -- fixed 0 6 12 15 18 19 20
npm run gap-timing -- jev --trials=5
npm run gap-timing -- fixed 25 --lead=12
```

Both modes replay the same approach and keep Run + Right held while awaiting one move. The fixed sweep delivers the recorded `jump_at_edge` choice after an exact number of emulated frames. The Jev trial runs the native headless clock continuously during the real HTTP request. Trials use a fixed order and the same move validation and native input controller as the console. Each output row gives frame numbers relative to loading the World 1-1 checkpoint. `reply` is the latest observed frame when the choice arrived. `applied` is the native acknowledgement. `firstA`, `takeoff` and `landing` distinguish the jump-button press, upward movement and independently scored landing. Each row includes its replay path. A scored miss is a result row so a sweep continues through the failure boundary.

From the standard observation at frame 396, deliveries delayed 0 through 19 frames cleared the gap. At 19 the host applied the move on frame 416 and Mario landed on 469. At 20 the move was unavailable and Mario walked off on 417. Five historical paced trials using the assisted Jev menu all chose the edge jump, took off on 410 and landed on 463. Provider times ranged from 128 to 228 ms. An offline stress test moving the observation 12 frames earlier cleared the same gap with a 25-frame delay. Current paced Jev trials use the ordinary movement menu.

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
