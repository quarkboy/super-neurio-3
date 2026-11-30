# Super Neurio 3 — project status and plan

Updated November 30, 2026.

**Gary can play Super Mario Bros. 3 one decision at a time.** She has cleared World 1 continuously, solved the World 2 pyramid, and beaten the World 2 airship in an isolated run. The autonomous explorer has also demonstrated entrance-to-clear routes for all 36 play courses in Worlds 1–3. The central integration gap is getting Gary through World 2 on one continuous timeline, including finding and boarding the airship again after a death.

## What has been demonstrated

| Who chose the moves | Result | Evidence |
|---|---|---|
| Gary / GLM, continuous World 1 campaign | All nine encounters from power-on to the playable World 2 map, in 381 decisions with one death. | [Campaign record](experiments/world1-course-motor.md) |
| Gary, continuous World 2 attempt | Cleared 11 encounters, including the pyramid and quicksand. The run reached the airship, lost a life there and stopped when the map runner could not finish boarding it again. | [Campaign progress](../run/gary-world2-live-Dfa8q7/progress.json) |
| Gary, isolated World 2 courses | Cleared the pyramid in 61 decisions on one life and the airship in 69 on one life, on earlier menu revisions. | [Pyramid replay](../run/gary-course-2-pyramid-qXa0Zt/replay.html) · [Airship replay](../run/gary-course-2-airship-2R6n8S/replay.html) |
| Autonomous explorer, individual entrances | Verified all 36 play courses in Worlds 1–3, including all 20 numbered stages, the multi-door fortresses and the three airships. Worlds 4–8 have partial coverage from the original survey. | [Stage results](experiments/stage-objectives.md) · [Eight-world survey](experiments/campaign-explorer-scorecard.md) |
| Director recommendation chosen every turn, latest boss tests | Cleared the World 2 airship from two saved entrances in 74 and 73 decisions, each on the first life. Both took 18 decisions in the boss room, including the wand. The World 2 fortress cleared in 36 decisions on one life. | [Morton replay](../run/profile-live-2-airship-verified-F9KROD/replay.html) · [Second entrance](../run/profile-live-2-airship-verified-DuchRF/replay.html) · [Boom Boom replay](../run/profile-live-2-fort-1-verified-ueH14S/replay.html) |

## What Gary controls

The stream goal is an engaging player who can choose, fail and learn across lives. The map handles level selection. Inside a course, the SDK sends the level goal and room goal as context. At each pause Gary receives a short-term target and up to ten numbered moves with English descriptions, relevant coordinates and estimated progress. The director can recommend a move, but Gary chooses what the emulator actually executes. On a retry the director remembers sightings, transitions and failed approaches while the course restores its terrain. Repeated approaches can trigger a hint and distinct alternatives. [Live play guide](../README.md#play-a-course-with-gary-and-the-explorer)

The explorer caches standable platforms and their connections from level data. A* finds routes that account for Mario’s form, clearance, shell access and flight. A broken brick updates the affected connections. Autoscroll goals can tell Mario to wait for a platform to appear, then move to it. The motor forecasts candidate inputs, checks whether coasting or a follow-up jump leaves Mario safe, and samples multiple enemy timings when relevant. [Geometry and routing](../scripts/course-sectors.ts) · [Course motor](../service/course-motor.ts)

The latest boss change gives a positioning move credit for the stomp it makes possible on the next decision. At Morton decision 59, the old jump hit in five of eight forecasts and killed Mario in three. An eight-frame tap right followed by a jump left also hit in five, with all eight surviving. The director rechecked the attack from the actual landing. In a separate test, after two forced waits, its first free choice jumped and landed a stomp. [Branch results](../run/morton-decision59/branch-results.json) · [Forced-wait trial](../run/morton-decision59/wait-control/result.json)

## Latency and watching a run

Both the default deadline mode and `--verified-menu` automatically enable the VBlank wait shortcut and deferred PPU synchronization for headless predictions. The first skips eligible stretches of the game's idle polling loop. The second batches PPU clock updates between synchronization points. Live controller input and replay rendering use the exact clock. The World 2 airship timings below already include both speedups. [Course clock defaults](../scripts/gary-course.ts) · [Native prediction clock](../src/course_probe/vblank.rs)

The game clock pauses while Gary decides. The default deadline mode prepares up to three likely next menus while she thinks and prioritizes urgent checks on a cache miss. The 200 ms target covers pause-to-menu delivery. Gary’s response time is measured separately. Verified-menu mode takes the time to test continuations and can fall back to the full planner. [Menu modes and timing](../README.md#play-a-course-with-gary-and-the-explorer)

Forecasts now run on a logic-only core that executes the game’s 6502 code and interrupts without the picture or sound hardware. One frame costs 30–40 µs on a single core, against about 390 µs on the fastest prediction clock and 1,200 µs on the stock emulator. The explorer’s rehearsal steps use the same core. The host that plays the real game still uses the exact emulator. [Logic core](../src/logic_core.rs) · [Fork selection](../src/fork.rs) · [Switches and checks](../README.md#play-a-course-with-gary-and-the-explorer)

With the director’s recommendation chosen every turn, verified-menu preparation for the World 2 airship fell from 40.7 s to 4.6 s over the run. The median went from 407 ms to 46 ms, P95 from 1,690 ms to 152 ms, and the slowest turn from 1,780 ms to 355 ms. The World 2 fortress now takes 3.5 s in total, with a 73 ms median, 180 ms P95 and 243 ms slowest turn. Both still clear on one life, in 79 and 39 decisions. These measurements cover menu preparation with the game paused; deadline mode has not been timed since the change. [Airship before](../run/logic-core-validation/airship-before.jsonl) · [Airship after](../run/logic-core-validation/airship-logic-core.jsonl) · [Fortress after](../run/logic-core-validation/fort-1-logic-core.jsonl)

The core was checked against the exact emulator in two ways. From 71 stage entrances in Worlds 1–3, 2,092 of 2,130 unbroken 180-frame forecasts with random held inputs matched on every frame; 37 differed for a frame or two and matched again, and one N-Spade forecast stayed different. In full planner runs of five stages, 1 of 9,683 forecasts differed. Explorer steps matched except for 11 single frames in the fortress, ten of them consecutive during a door transition while the room was loading. Dead bytes below the stack pointer are excluded from these comparisons. [Forecast sweep](../run/logic-core-validation/forecast-sweep) · [Planner verification logs](../run/logic-core-validation)

Random enemies are sampled less. Beside an active RNG actor the director now runs four generated seeds per move, down from eight. Two seeds were too few: the first attack on Morton read as safe in both and killed Mario. Rocky Wrench is no longer sampled, because its only random read is the thrown wrench’s starting vertical speed; a lone forecast beside one uses the live RNG and is exact. [Seed policy](../service/course-motor.ts)

To watch Gary use the verified planner, run this from the project root in Fedora WSL with the native host, ROM and Gary profile ready. Open the watch window and click **Enable sound**. It shows the current target arrow, the menu and the chosen input. Each saved replay lets you inspect the same decision alongside its predicted and actual trajectory. [Watch window](http://127.0.0.1:4183/)

```sh
npm run gary:course -- --stage=2-airship --verified-menu --watch
```

## Mock Gary runs

A mock responder stands in for Gary to test the director without a model. It picks menu number 1 with probability X and numbers 2 and 3 with the rest, or picks uniformly at random. Each stage starts from its own map entrance with ten lives in one session, headless, on the verified-menu planner. Run it with `npm run gary:mock -- --world=1 --first=0.9 --lives=10`. [Mock runner](../scripts/mock-gary-world.ts)

| World | Policy | Courses cleared | On the first life | Results |
|---|---|---|---|---|
| 1 | X = 90% | 10 of 10 | 9 | [Summary](../run/mock-gary-world1-x90-v2/summary.json) |
| 1 | Uniform random | 10 of 10 | 6 | [Summary](../run/mock-gary-world1-random/summary.json) |
| 2 | X = 90% | 12 of 12 | 10 | [Summary](../run/mock-gary-world2-x90/summary.json) |
| 3 | X = 90% | 12 of 14 | 7 | [Summary](../run/mock-gary-world3-x90/summary.json) |
| 4 | X = 90% | 10 of 12 | 8 | [Summary](../run/mock-gary-world4-x90/summary.json) |
| 5 | X = 90% | 16 of 17 | 14 | [Summary](../run/mock-gary-world5-x90/summary.json) |
| 6 | X = 90% | 14 of 17 | 10 | [Summary](../run/mock-gary-world6-x90/summary.json) |
| 7 | X = 90% | 6 of 14 | 3 | [Summary](../run/mock-gary-world7-x90/summary.json) |
| 8 | X = 90% | 6 of 11 | 4 | [Summary](../run/mock-gary-world8-x90/summary.json) |

The table is the first survey, before the fixes below. Worlds 4–8 ran with a 1,000-decision cap per stage, and Worlds 5–8 ran while fixes were being made, so later worlds include some of them.

### Courses the first survey did not clear

“Stuck” means the stage hit the decision cap, usually looping in one place until the timer ran out. “Died out” means all ten lives were lost.

| Stage | Result | What happened | Status |
|---|---|---|---|
| 3-4 | Stuck | Looped near x = 975 beside a floorless pond, then timed out. | Fixed: clears on life 1, 3 and 1 across three seeds. |
| 3-8 | Died out | Ten deaths around the water. | Fixed: clears on the first life. |
| 4-1 | Stuck | Aimed for a ceiling pipe; never saw the Giant Land exit pipe. | Fixed: clears on the first life. |
| 4-5 | Stuck | Same exit pipe. | Fixed: clears on the first life. |
| 5-tower-up | Stuck | Loops through the pipe at x = 464. | Open |
| 6-2 | Died out | Deaths during autoscroll, last at x ≈ 650. | Open |
| 6-5 | Stuck | Loops between the pipes at x ≈ 496 and x ≈ 1680. | Open |
| 6-fort-3 | Stuck | Waits at (144, 176). | Open |
| 7-1 | Stuck | Vertical pipe maze; stalls near the bottom. | Open |
| 7-2 | Stuck | Loops near x = 1240. | Open |
| 7-4 | Died out | Deaths in the second, underwater room. | Open |
| 7-5 | Stuck | Loops through the pipe at x = 800. | Open |
| 7-6 | Stuck | Vertical room with screen wrap. | Open |
| 7-7 | Stuck | Loops near x = 1850. | Open |
| 7-8 | Died out | Deaths near x = 2750. | Open |
| 7-fort-1 | Stuck | Wanders between x = 500 and x = 1250. | Open |
| 8-airship, 8-battleship, 8-tank-2 | No verified clear | Reached the end and returned to the map, but the runner did not recognize a clear. | Open |
| 8-bowser | Stuck | Loops near x = 300. | Open |
| 8-fort-1 | Stuck | Re-enters the door at x = 560. | Open |

Stages that cleared but used many lives: 3-3 (4), World 3 airship (7, now 1 after a fix), 6-1 (5), 6-7 (7).

### Fixes from the survey

- **Floorless water.** Releasing the buttons in water with no floor is fatal, and no jump can settle there, so every move into such water was rated a trap. The landing check now accepts repeated swim strokes as the continuation. [Landing check](../src/course_probe.rs)
- **Leaving water quickly.** Short leap-out-of-water moves were added so Mario can leave before a patrolling fish arrives. [Swim moves](../service/course-motor.ts)
- **Impossible mapped jumps.** When Mario makes no progress on a platform connection for several turns, the director stops following it and asks the explorer for a route. [Director](../scripts/directed-course.ts)
- **Giant Land exit pipe.** The sideways exit in World 4 uses its own tiles and is now recognized. [Portals](../service/course-motor.ts)
- **Dropping during autoscroll.** Heading for the edge that leads down to a lower deck now counts as lining up the takeoff. [Scroll goals](../scripts/course-goals.ts)

N-Spade always ends as a lost game because the director does not track the cards. The first World 3 survey showed nearly every death on option 1: the director either recommended a move it had marked fatal or left one first when it had no suggestion.

## Open milestones

1. Run actual Gary on the updated boss menus and compare her choices with the recommendation-only controls. Track lives, repeated approaches, decisions to clear and menu latency.
2. Recheck airship relocation and boarding after a death, then verify a continuous World 2 clear through the transition to the World 3 map.
3. Validate Gary in game order through the World 3 courses the explorer has solved, then extend coverage through Worlds 4–8. A continuous eight-world clear remains open.
4. Once progression is reliable, test play with the clock running while the model thinks. The proposed first trial uses one-third or half game speed and measures whether a move is still viable when the reply arrives.

<details>
<summary>November 27 World 1 milestone, detailed scorecard and earlier plan</summary>


The goal is for Neuro to play Super Mario Bros. 3 one decision at a time. She chooses where to land, whether to wait on a sinking platform, or whether to enter a pipe. The motor handles the button timing. Her choices can cost a life. The first campaign milestone is a recorded run from power-on through every World 1 encounter to a playable World 2 map.

**Gary running GLM 5.3 has now cleared all nine World 1 encounters both individually and in one continuous power-on campaign to playable World 2.** The continuous campaign (`full-run-v2`) completed all nine World 1 encounters (1-1 through 1-6, Fortress, Roaming Hammer Bro, and Castle/Airship) in 381 decisions and 31,968 frames with 1 death, 0 continues, and 5 lives remaining on arrival at playable World 2, independently verified from power-on frame 0. Repeated reliability trials, human-like visibility constraints, live unpaused reaction play, and a run with the real Neuro are the next milestones. [Trial records and scoring](experiments/world1-course-motor.md) · [Human-like constraints exploration](human-like-constraints.md)

## How a turn works

1. **On the world map**, the motor probes legal directional moves and stage entries on private emulator copies (`map: true`) and reports cleared/remaining encounters, lives, inventory, and the live Roaming Hammer Bro position. [Map motor](../service/map-motor.ts)
2. **At a course entrance**, the motor reads the horizontal collision map, identifies places Mario can stand, and builds candidate jump connections across the room. Private emulator copies load candidate linked rooms. The graph gives a rough distance in platform changes to an objective. A pipe or door still has to be reached and entered during play.
3. **At each decision**, the motor tests controller sequences on copies of the current emulator state. This accounts for Mario's momentum and subpixel position, the camera, enemies, moving/track platforms (`0x26..0x28`, `0x36..0x38`, `0x3a`, `0x3c`, `0x3e`, `0x44`), and the fortress moving spike ceiling. For shortlisted endpoints it tests up to eight follow-up jumps (tracking both static and moving-deck landings) and checks what happens if Mario releases the controls. Tile changes update the cached geometry.
4. **Gary picks one move** through the Neuro Game SDK. The full-course menu offers runs, directional taps, drops, jumps, waits, Toad House chest opens, and nearby door or pipe interactions. It distinguishes grounded landings, airborne endpoints with tested continuations, and unrecoverable falls. Waiting stays available even when the forecast predicts death. The live emulator executes the selected input, checks its ending memory against the forecast and hands the next decision back to Gary. Both planning and model inference happen with the game paused.
5. **The replay preserves the choice and overlays all considered trajectories.** Viewers can inspect the menu Gary saw, the exact NES-simulated trajectories of every considered move locked to the scrolling camera, the move Gary chose, and the resulting gameplay. Independent verifiers replay the raw controller inputs from entrance or power-on and check decision-boundary memory hashes. [Motor implementation](../service/course-motor.ts) · [Course probe](../src/course_probe.rs) · [Campaign runner](../scripts/world1-campaign.ts) · [Campaign verifier](../scripts/verify-world1-campaign.ts)

Earlier experiments put JEV in charge of short controller actions, then asked Gary to write button scripts. The scripting interface produced a 1-1 clear, but GLM exhausted 120 rewinds on a 1-4 trial. The current design shifts jump execution into the motor and keeps the destination and timing choice with the player. Separate motor tests achieved both Goomba orders (stomp and spare) on 20/20 paired starts, and the requested landings on 20/20 static and 10/10 moving-platform pairs. Those target-specific tests cover capabilities beyond the current full-course menu. [Scripting study](experiments/glm-autoscroll.md) · [Goomba trials](experiments/directed-goomba.md) · [Landing trials](experiments/directed-landings.md)

## World 1 scorecard

The middle column is the earlier comparable nine-entrance trial (`prototype-02`). The right column records verified clears after subsequent motor improvements, culminating in the single-timeline power-on campaign (`full-run-v2`). Repeated trials with a frozen motor are still needed to estimate reliability.

| Encounter | Earlier nine-entrance trial | Strongest verified evidence |
|---|---|---|
| 1-1 | Clear in 20 decisions | Card retained and panel cleared; cleared in continuous campaign (`#3–#26`) |
| 1-2 | Clear in 21 | Card and panel verified; cleared in continuous campaign (`#29–#47`) |
| 1-3 | Clear in 16 | Card and panel verified; cleared in continuous campaign (`#49–#65`, +1-Up) |
| 1-4 | Fell at frame 997, decision 19 | **Cleared in 59 decisions** (`1-4-deck-followups`, frame 4,267) after adding moving-deck follow-ups and fall clarity; also cleared in continuous campaign (`#69–#124`) |
| 1-5 | Clear in 24 | Used overhead exit pipe, earned card and cleared panel; cleared in continuous campaign (`#180–#218`) |
| 1-6 | Fell at frame 676, decision 14 | **Cleared in 24 decisions** (`1-6-v2`, frame 2,096) after adding `0x3c`/`0x44`/`0x37` moving-platform support and ledge-drop maneuvers; also cleared in continuous campaign (`#228–#254`) |
| Fortress | Runner incorrectly held neutral after a door | **Cleared in 33 decisions** (`1-fortress-v2`, frame 2,857) after fixing `$A0` spike-room follow-ups, low-ceiling jumps, door cycle info, and Boom Boom + orb tracking; also cleared in continuous campaign (`#128–#163`) |
| Roaming Hammer Bro | Clear in 16 | Enemy removed from map and chest reward added; encountered live on the map and cleared in continuous campaign (`#255–#287`) |
| Castle and airship | Passed the boss pipe and stalled after 48 decisions | Cleared in 52 decisions (`airship-wand`); also cleared in continuous campaign (`#290–#381`), defeating Larry and advancing to **playable World 2** |
| **Full World 1 campaign** | — | **Cleared from power-on to playable World 2** (`full-run-v2`: 381 decisions, 31,968 frames, 1 death, 0 continues, 5 lives remaining; all 9 encounters cleared on one timeline) |

The local viewer includes considered-move trajectory overlays locked to the scrolling camera: [Full World 1 campaign](http://127.0.0.1:8791/world1-campaign/full-run-v2/) · [1-3 clear](http://127.0.0.1:8791/world1-motor/prototype-02/1-3/) · [1-4 clear](http://127.0.0.1:8791/world1-motor/1-4-deck-followups/1-4/) · [1-6 clear](http://127.0.0.1:8791/world1-motor/1-6-v2/1-6/) · [Fortress clear](http://127.0.0.1:8791/world1-motor/1-fortress-v2/1-fortress/) · [Larry's wand](http://127.0.0.1:8791/world1-motor/airship-wand/1-airship/?decision=52)

Across 191 earlier menus, median menu preparation took 2.78 seconds (95th percentile 5.96 seconds). Gary's median reply took 1.30 seconds. Median entrance graph construction took 46 milliseconds, excluding native room expansion.

## What to build next

### Cross-life guidance in Gary’s stream controller

The director remembers attempts across lives in the current level. It records the situation, the approach Gary chose, and the actual landing, room transition or death. Returning to a wall carrying a shell counts as a changed situation. Returning to the same wall empty-handed and repeating the same jump with the same outcome is evidence of a loop.

When a loop emerges, give Gary one short hint connecting an observed outcome to an actionable screen goal. At the pyramid, that could be “Your last two jumps ended at this wall. You saw a Koopa on the lower platform to the left.” Offer a few moves with visibly different consequences, such as dropping directly toward the Koopa or landing on the ledge beside it to approach from farther away. Keep the ten-option ceiling and let Gary choose the move.

Saved replays show the hint, its supporting turns, the offered alternatives and Gary’s choice. A retrospective review marks proposed hints separately from the original menu. The next live comparison should measure how long unproductive repetition lasts and whether Gary changes her approach after seeing a hint. Stream play supports unlimited lives.

### Earlier campaign priorities

| Priority | Work | Evidence for advancing |
|---|---|---|
| 1. Measure repeatability & player agency | Freeze the motor and run repeated trials (e.g. 10 fresh runs per encounter and fresh World 1 campaigns) across GLM 5.3 and smaller local models. Bring tested stomp, spare, block-hit, and collect-or-leave choices into the full-course menu. | Target ≥ 8/10 held-out clears per encounter and ≥ 8/10 fresh World 1 campaigns under a declared wall-time and continue budget. Report deaths, missing moves, model mistakes and replay mismatches separately. |
| 2. Explore human-like visibility & risk | Test the progressive constraint tiers documented in [human-like-constraints.md](human-like-constraints.md): `--no-xray`, `--visible-only`, `--no-lookahead`, and `--include-risky` (exposing dangerous/dying jumps instead of filtering them out). | Compare clear rates and death causes across tiers to separate motor lookahead from model spatial reasoning and pick the right balance for Neuro. |
| 3. Test live reaction | Measure menu preparation and SDK latency separately. Add urgent notifications for approaching threats and sinking supports, with an opportunity to replace the current order. Test a 30-frame reaction allowance and delayed or stale replies. | Compare paused and live play on the same encounters. Record warning lead time, false alarms, missed deadlines and any movement the player never ordered. Measure Neuro's latency when she is connected. |
| 4. Expand to World 2+ & vertical rooms | Add support for vertical rooms (`$3ef != 0`), diagonal/vertical scrolling courses (e.g. 5-9, 6-2), and World 2+ map decoding and enemies. | Verify World 2 campaign progression and vertical-room navigation with the same independent replay checks. |

## Run or inspect a trial

With the local ROM present and the dedicated Mario Gary profile active, build the native host with `cargo build --offline`:

```sh
# Run a full continuous World 1 campaign from power-on to playable World 2
npm run directed:world1:campaign -- run/watch-1-1/world1-campaign/new-run

# Independently verify a completed campaign archive from power-on
npm run directed:world1:campaign:verify -- run/watch-1-1/world1-campaign/full-run-v2

# Run an isolated course trial with scroll-window forecasts
npm run directed:world1 -- run/watch-1-1/world1-motor/new-scroll-trial 1-4 --scroll-windows

# Independently verify an isolated course archive
npm run directed:world1:verify -- run/watch-1-1/world1-motor/1-4-deck-followups
```

</details>
