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

## Continuous play

`npm run gary:campaign` plays one unbroken game through the stream window: power-on, title, world map, each stage Mario enters, and back to the map after a clear or a lost life. Nothing is reloaded between stages, so lives, power-ups, cards and the map carry on as the game keeps them. A game over takes Continue, up to three times.

The command starts the window's server and the game, and waits at the title screen. Everything else is done in [the window](http://127.0.0.1:4183/):

- **Who plays**: the Neuro SDK, or the mock player.
- **Neuro SDK address**: where to connect. It starts as `NEURO_SDK_WS_URL` or `--sdk=`.
- **Starting world**: 1 to 8. A later world starts on that world's map.
- **Starting lives**: 1 to 99.
- **Start game** leaves the title screen and, for the SDK, connects first. A failed connection is reported in the panel and the game stays at the title screen.
- **Full reset** throws away the game in progress, closes the SDK connection and returns to the title screen with a fresh game. The server keeps running.

The panel's **On-screen annotations** section turns each overlay on the picture on or off: move paths, the paths of moves not chosen, move numbers, the goal arrow and the waiting message. The choice is kept per browser; `?hide=paths,others,numbers,arrow,wait` in the address sets it for a page that cannot be clicked.

The panel's **Timing** section can be changed at any time, also while a game runs:

- **Top speed** (at most 100%) and **slowest speed**: playback runs at the top speed with a healthy buffer and slows toward the slowest as it empties.
- **Slow down below**, **resume after a pause at**, **buffer limit** and **hold before each life**, in seconds.
- **When the stream is about to pause for a move**: wait for the answer (the stream pauses), make move 1, make a random move, or have Mario wait 30 frames with no buttons held, each without waiting for the answer. It acts when the buffer falls below the level given beside it, and only on stage moves, never on the map. Once that happens, decisions go on being made automatically, without asking, until the buffer is back to a second level (4 seconds by default), so that she then has time to answer. Only one force is ever out: Gary queues forces and answers each in turn, so forcing every automatic decision leaves her further behind with each one. The late answer to the force still out is accepted with the note "Decision N was made for you (move K) because the stream was about to pause", never played, and the current decision is then forced; the next decision's state says the same. `--auto-pick=first|random|wait`, `--auto-pick-below=` and `--auto-pick-until=` set the starting values. The panel and the run's result count the moves made this way.

`--mock`, `--world`, `--lives` and `--sdk` set what the panel starts out showing. `--start` begins at once without the button, `--once` ends the process with the game, and `--no-stream` runs with no window (and implies both).

- **Gary's connection.** One connection for the whole game, following the SDK's best practices: `startup` once, a stable set of actions that changes only on arriving at the map and on entering a stage, every action answered (unknown or untimely ones with a failure), and each answer sent as soon as the action is known to be valid, before the game acts on it. What the action then did opens the next decision. [Connection](../scripts/gary-link.ts) · [map turn](../scripts/gary-map.ts) · [stage turn](../scripts/gary-level.ts)
- **Map decisions.** On the map Gary has four actions: `mario_list_items` (what Mario carries, numbered, and what each does), `mario_use_item` (use the item with that number), `mario_list_places` (the places Mario can walk to and enter from where he stands, numbered) and `mario_go_to` (walk to the place with that number and enter, which ends the map turn). A number with no entry fails with the current list. The stream panel shows the places and items, and the walking routes on the map picture.
- **Stage decisions with Gary.** Inside a stage there is one action, `mario_move`. Every force carries a decision number that runs on through the whole game; `mario_move` takes that decision number and the number of a move from the list. A move for an earlier decision, sent late or twice, is refused with "You already chose a move for decision N" and the current list. `--silent-moves` forces these without asking Gary to speak about each one.
- **What Gary is told in a stage.** Each decision's state opens with Mario's condition stated outright: his form, and when they apply, that he is swimming, invincible (with seconds left), under a running P-switch, flying or able to take off, or carrying a shell. Things that happen become short context messages: entering the stage (silent), and, open for him to speak about, an enemy stomped or defeated (watched frame by frame, with boss stomps counted out of three), a power-up collected, a hit, a P-switch pressed, entering or leaving water, a lost life and a clear. Mock runs record the same condition and events in `turns.jsonl`.
- **Chasing the airship.** When Mario loses a life on the airship it flies to another spot on the map. On his return to the map the player is told once, as context open for speech: "The airship escaped! It flew off and is now waiting elsewhere on this map. World 1-5 is in the way and must be cleared to reach it." The same line, without the first sentence, stays in the map's state until the airship is reached. The stages in the way are found by a second flood fill that walks past uncleared stages the way Jugem's Cloud does and notes each one passed; Toad Houses and Spade Panels are left out, since Mario can walk by them. The airship appears on the list of places as "Airship" once he can walk to it, and is entered there directly, without the king's room.
- **Reachable places.** The host finds them by flood fill with the game itself: from Mario's spot it tries each direction on a copy of the game and carries on from wherever he comes to rest. Locks, rocks, bridges, cleared panels and a cloud in use behave as they really do, on every world's map.
- **Items.** An item is used through the map's own item panel. The game decides whether it can be used here; a refused item (a Hammer with no rock beside Mario) stays in the inventory. The Warp Whistle is refused for now.
- **Stage decisions.** Each visit to a stage is one course session with a single life. A later visit to the same stage starts as the next life of that course, with everything the earlier visits learned: deaths, connections to avoid, rooms and items seen, and the turn history. It is dropped once the stage is cleared.
- **Other options.** `--max-turns` caps decisions per visit, `--think-ms` and `--first` shape the mock, and every `--stream-*` option applies.
- **Records.** `campaign.jsonl` has one line per visit, `turns.jsonl` one per decision, `result.json` the totals.

[Campaign loop](../scripts/campaign-play.ts) · [front end](../scripts/gary-campaign.ts)

## Buffered stream window

The stream window plays the game back from a buffer while the game itself runs ahead. The game runs headless as fast as it can and still stops for every decision. Each frame it makes, with its sound, joins a queue, and the page plays the queue on its own clock.

- **Speed.** `--stream=0.5` plays at half speed. Sound is stretched to match, at its normal pitch.
- **Slowing down.** Below 4 seconds of buffer the playback slows in a straight line, down to half the set speed when the buffer is empty. The speed changes by at most 15% of the set speed each second.
- **Stalls.** An empty buffer stops playback until 2 seconds are buffered again. The menu being decided shows meanwhile.
- **Before each life.** The first picture of a life is held for 2.5 seconds to build the buffer.
- **Full buffer.** The game waits once 20 seconds are buffered.
- **Buffer meter.** The bar above the picture shows the seconds buffered out of the maximum, with a tick where slowing starts. It turns amber below that tick and red during a stall.
- **Move paths.** The forecast path of every numbered move is drawn on the picture with its number at the end. Once the choice is known, the chosen path is thick and the rest fade. A dashed path is a move forecast as dangerous.

Each of these has an option: `--stream-low`, `--stream-floor`, `--stream-slew`, `--stream-resume`, `--stream-hold-ms` and `--stream-max`. On the mock, `--think-scale=0.4` multiplies every decision delay, to stand in for a faster model. A run prints a summary and writes it, with a half-second trace of buffer and speed, to `stream.json` and `stream.jsonl` in its run directory. "Produced" in the summary is game seconds made per second of the run, the fastest speed that could never stall.

```
npm run gary:course -- --stage=1-1 --stream=0.5          # with Gary; add --wait-for-viewer to start when the page opens
npm run gary:mock -- --world=1 --stage=1-1 --stream=0.5 --think-ms=1500-4000   # no model; the mock waits that long per decision
```

`--think-ms` also takes a `turns.jsonl` from a real run and draws its delays from the reply times recorded there. Open [the stream window](http://127.0.0.1:4183/) and click **Enable sound**; `/?sound` turns sound on by itself where the browser allows it, as an OBS browser source does. [Stream server](../scripts/stream-watch.ts) · [page](../web/stream-watch.html) · [sound stretcher](../service/time-stretch.ts)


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

### Quick regression check

`npm run gary:regress` runs eight stages at once with the X = 90% mock and compares each with a recorded baseline; it takes about a minute. The stages are 1-1, 2-fort-1, 3-4, 3-airship, 5-tower-up, 6-1, 6-fort-3 and the connector 8-pipe-8-48, each chosen for a different part of the planner. A stage that stops clearing, or needs more lives, fails the check. `--update` records a new baseline. The full eight-world run is the end-of-day check. [Regression runner](../scripts/mock-regression.ts) · [Baseline](../tests/data/mock-regression-baseline.json)

### After the fixes

A full rerun of all eight worlds at X = 90% with every fix below, ten lives and a 600-decision cap per stage. It clears 94 of 107 courses, 82 of them on the first life.

| World | Courses cleared | On the first life | Deaths | Not cleared |
|---|---|---|---|---|
| 1 | 10 of 10 | 9 | 1 | — |
| 2 | 12 of 12 | 10 | 2 | — |
| 3 | 14 of 14 | 14 | 0 | — |
| 4 | 12 of 12 | 11 | 1 | — |
| 5 | 16 of 17 | 15 | 2 | tower-up (stuck) |
| 6 | 15 of 17 | 11 | 23 | 6-2 (died out), 6-5 (stuck) |
| 7 | 6 of 14 | 5 | 25 | 7-1, 7-2, 7-5, 7-6, 7-7, 7-9, fortress 1 (stuck); 7-4 (died out) |
| 8 | 9 of 11 | 7 | 4 | Bowser’s castle and fortress 1 (stuck) |

“Stuck” means the stage hit the decision cap. “Died out” means all ten lives were lost. 7-9 cleared in the first survey on its third life after 657 decisions, so here it is stopped by the lower cap. 6-7 clears only on its tenth life. [Results](../run/mock-full4)

### Latest full run

All eight worlds at X = 90% on commit `c664075`, ten lives and a 2,000-decision cap per stage, the eight worlds run side by side. It clears 101 of 107 courses, 86 of them on the first life, and 173 of all 202 stages including bonus houses and map pipes (143 in the run above).

| World | Courses cleared | On the first life | Deaths | Not cleared |
|---|---|---|---|---|
| 1 | 10 of 10 | 10 | 0 | — |
| 2 | 12 of 12 | 9 | 3 | — |
| 3 | 14 of 14 | 14 | 0 | — |
| 4 | 12 of 12 | 10 | 3 | — |
| 5 | 17 of 17 | 17 | 0 | — |
| 6 | 17 of 17 | 13 | 14 | — |
| 7 | 9 of 14 | 6 | 36 | 7-1, 7-4, 7-6, 7-7, fortress 1 |
| 8 | 10 of 11 | 7 | 11 | Bowser’s castle |

Nineteen map-pipe connector rooms clear that never did before, from the pipe-mouth and entry-pipe fixes. One connector, 6-pipe-4-128, cleared before and now does not. Some stages clear on a later life than before: 4-fort-1 (life 3), 6-fort-2 (life 4), 8-fort-1 (life 4). The higher cap matters: 6-7, 7-9 and 8-fort-1 each need more than 600 decisions. [Results](../run/mock-full6)

### What was wrong in the first survey

| Stage | First survey | Cause | Now |
|---|---|---|---|
| 3-4 | Stuck near x = 975 | A floorless pond that every move into was rated fatal. | Clears (life 1) |
| 3-8 | Died out | Same water rating. | Clears (life 1) |
| World 3 airship | 6 deaths at a mast | Never dropped to the lower deck. | Clears (life 1) |
| 4-1, 4-5 | Stuck | The Giant Land exit pipe was not recognized. | Clear (life 1) |
| 6-fort-3 | Stuck at (144, 176) | The rising Boo room floor was read as mid-air, so the door was never offered. | Clears (life 1) |
| World 8 tank 2, battleship, airship | No verified clear | Boss detection gave up in one-screen deck rooms, so the orb was never seen. | Clear (life 1) |
| 6-1 | Cleared on life 5, later died out | A jump rated safe hit a Ptooie’s spike ball every time; single forecasts used a fake frame-counter phase. | Clears (life 1) |
| 7-8 | Died out near x = 2750 | Same forecast error. | Clears (life 4) |
| 7-5 | Shuttled between pipes near x = 800 | The map read hidden coin blocks as open air, allowed low hops and walk-offs to travel as far as a full jump, and the motor could not lift grab blocks. Both time-ups came from repeating the same dead ends. | Clears (life 1, 302 decisions, 19,198 of about 22,600 frames on the clock) |
| 7-9 | Cleared once in 657 decisions, then not in 700 | The platform map was missing three links of the girder maze, so the explorer had to find them physically. | Clears (life 2, 573 decisions). Life 1 runs out its clock near the start. |
| 8-fort-1 | Used one door about 330 times | The map had one layout and no door links, no goal, no P-switch doors, and nothing sent Mario for a power-up. Small Mario cannot pass the brick walls that split both layouts. | Clears; life 1 in 310 and 392 decisions in two runs, life 4 in 1,742 in a third where an early mushroom was missed |
| 6-2 | Lost all ten lives at (652, 352) | While Mario rode a cloud lift, the scroll target was taken from the wall top beside him as if he already stood on it, so hopping onto that wall read as moving away and dropping to the floor read as progress. | Clears (life 4, 220 decisions) |
| 6-5 | Cycled through the pipes | Needs a leaf, a runway cleared of grab blocks, a fresh Koopa shell carried up a 304 px shaft in flight, the shell kicked from the ledge to clear two Nippers and one brick, and a tail swipe for the other brick. None of that was planned. | Clears (life 1, 314 decisions, 19,402 frames) |
| 5-tower-up | Stuck in a pipe loop | Went back down the arrival pipe instead of searching for the unused exit, then had no way to use the vine in the sky room. | Clears (life 1) |

### Full eight-world run, 2 December 2026

On commit 7e5c3a9, same settings as the run above (ten lives, 2,000-decision cap, worlds in parallel): **105 of 107 courses and 185 of 202 stages**, against 101 and 173. Worlds 7 and 8 clear every course, including Bowser’s castle. [Results](../run/mock-full8)

| World | Courses cleared | Stages cleared | Cleared on first life | Lives lost | Courses not cleared |
|---|---|---|---|---|---|
| 1 | 10 of 10 | 13 of 15 | 13 | 0 | — |
| 2 | 12 of 12 | 19 of 20 | 16 | 3 | — |
| 3 | 14 of 14 | 27 of 31 | 27 | 0 | — |
| 4 | 12 of 12 | 21 of 23 | 18 | 4 | — |
| 5 | 17 of 17 | 24 of 26 | 23 | 3 | — |
| 6 | 15 of 17 | 23 of 27 | 21 | 20 | 6-5, 6-7 |
| 7 | 14 of 14 | 36 of 37 | 29 | 16 | — |
| 8 | 11 of 11 | 22 of 23 | 17 | 6 | — |

The stages that are not courses and did not clear are the fifteen spade and N-spade bonus games, which return to the map without a verified clear, and the connector 8-pipe-28-112.

- **6-5** hits the cap. It clears on mock seed 1 with the code up to commit 0a67f2a and fails seeds 2 and 3 on that same code, so its earlier first-life clear was one seed; the route through its grab blocks and shell flight is not reliable.
- **6-7** lost all ten lives. In the earlier runs it cleared only on its tenth life.
- **7-6** cleared on its seventh life, as before; six lives ran out the level clock first.
- A first full run on commit d619c7d scored 104 courses: 7-fort-1 and 7-9 failed there and were fixed before this one. [Results](../run/mock-full7)

### Still open

Every course has cleared at least once; two do not clear in the latest full run (6-5 and 6-7, above). 6-2 and 6-5 are optional for finishing World 6.

| Stage | What happens | What it appears to need |
|---|---|---|
| 6-5 | Hits the decision cap: fumbles at the two grab blocks on the runway, then cannot set up the shell flight. Clears on one mock seed in three with earlier code. | A dependable way to lift each grab block (the lift move is not offered from where the route stands him) and to fetch the shell before the takeoff. |
| 6-7 | Lost all ten lives; earlier it cleared only on the tenth. | Not examined. |
| 7-6 | Clears, but only on the seventh life; six run out the level clock in the middle of the shaft. | Fewer wasted turns on the first up lift and at the block row. |

### Fixes from the survey

- **Floorless water.** Releasing the buttons in water with no floor is fatal, and no jump can settle there, so every move into such water was rated a trap. The landing check now accepts repeated swim strokes as the continuation, but only once Mario is already in water or a dry connection has failed; crediting it everywhere sent him into Boss Bass water. [Landing check](../src/course_probe.rs)
- **Leaving water quickly.** Short leap-out-of-water moves were added so Mario can leave before a patrolling fish arrives. [Swim moves](../service/course-motor.ts)
- **Impossible mapped jumps.** When twelve of the last sixteen decisions started on the same platform connection from within a few tiles, the director stops following it for a while and asks the explorer for a route. [Director](../scripts/directed-course.ts)
- **Unused exits.** If the platform map cannot reach an exit that has never been used, the director searches for it physically before going back through the arrival pipe. [Sector routes](../scripts/course-sectors.ts)
- **Exact single forecasts.** A lone forecast used to run from a fixed fake random seed and a fake value of the game’s frame counter. Several enemies time themselves from that counter, so the forecast had them at the wrong phase on every life: on 6-1 a jump rated safe hit a Ptooie’s spike ball each time. A lone forecast now runs from the live random pool and frame counter. Beside a recognized random enemy the director still runs four forecasts from generated seeds, never the live one, and the two kinds are cached separately. 6-1 went from dying out to a first-life clear, and World 3 from 8 deaths to none. [Seeding](../src/course_probe.rs)
- **Death memory.** A move that already killed Mario from the same spot on an earlier life is marked dangerous on later lives. [Director](../scripts/directed-course.ts)
- **Used exits.** The director no longer goes back and forth through a pipe it has used twice, and it treats a stalled direct exit target like a stalled connection. On 7-2 the map said a hanging pipe could be entered from the ledge beside it, when Mario has to drop to the floor below and jump up into it. [Sector routes](../scripts/course-sectors.ts)
- **Vines.** The sky room of 5-tower-up has its exit pipe in the ceiling, reached by a vine that grows from a brick (tile $6F) when it is bumped from below. When an exit sits above Mario near such a brick, the explorer first rehearses bumping it, then climbing the vine (tile $85) until Mario stands on footing near its top; the platform map takes over from there. The motor offers the same moves on its own menu: bump the brick, grab the vine, climb up or down, and step off. Pressing A on a vine does nothing in this game, so the only way off is sideways. While Mario holds a vine the platform map is not consulted, because it has no footing there. [Vine targets](../service/stage-routes.ts) · [Explorer](../scripts/search-stage.ts) · [Motor](../service/course-motor.ts)
- **Routing around a stall.** A stalled connection used to hand the room straight to the explorer. Now every mapped connection landing near it costs more for 150 turns, so another mapped way wins if there is one; the explorer takes over only when there is none. [Director](../scripts/directed-course.ts) · [Sector routes](../scripts/course-sectors.ts)
- **Downward pipe mouths.** The map placed the stand-point for a pipe mouth that opens downward on the nearest ledge at about its height. It is now the floor directly beneath the mouth. In a map-pipe connector room this made the entry pipe reachable, so the pipe beside Mario’s starting point is now the last choice among untried exits. [Platform sectors](../service/platform-sectors.ts)
- **Fortress doors with no junction table.** The map builder skipped these doors. It now follows them: they swap to the level’s other layout and leave Mario where he stood. 8-fort-1’s map has both layouts and every door link. [Sector atlas](../scripts/course-sectors.ts)
- **Hidden blocks.** Invisible coin, 1-up and note blocks (tiles $44–$46) let Mario fall through, stop a rising jump, and turn solid when bumped. The map used to read them as open air. It now refuses upward passage through them, and when it has no way to the end as it stands but would have one with them solid, it sends Mario under the nearest block the route depends on to bump it. It finds those by leaving each run of blocks out in turn. [Platform sectors](../service/platform-sectors.ts) · [Sector routes](../scripts/course-sectors.ts)
- **Jump reach from air time.** The map capped every jump at about 144 px across whatever its height. Measured in the game, a standing jump of 20, 33, 47, 60 and 70 px is in the air for 25, 33, 41, 49 and 56 frames, about 12.5 + 0.62 × height. Reach is now 2.5 px a frame of air time, so a low hop under a ceiling spans about 73 px. This removed ten impossible jumps from 3-4 alone, including the one over its pond; the director now also lets Mario swim once the map has had no dry way on for six turns. A 68 px jump height was added for a four-tile step under a low ceiling.
- **Dropping off a lip.** The map refused a plain walk-off when the lower platform starts exactly at the edge of the upper one.
- **Walk-off reach.** A walk-off now gets only the time it takes to fall that far, so it cannot drift 72 px while dropping one tile.
- **Grab blocks in the motor.** Only the explorer could lift a grab block. The motor’s own menu now offers it wherever one is within reach. [Motor](../service/course-motor.ts)
- **Stalls are remembered for the session.** A stalled connection used to be avoided for 150 decisions, so each new life relearned it and ran out the clock.
- **Holes in the floor above.** Where the floor above has a one-tile opening beside the end of a platform, the map adds a jump straight up through it, up to four tiles. Its sampled arcs move sideways too fast to fit. For a connection that lifts a grab block out of a wall it also tries a landing 24 px further in, past the joint left standing; allowing that everywhere sent the World 3 airship to the wrong landing.
- **Fortress goal.** A fortress or airship map now ends at its boss, so the map can plan a whole route instead of trying untested doors. 2-fort-1 went from 114 decisions to 49.
- **P-switch doors.** A door that exists only while a P-switch runs is an object (id 8), not a tile. The map lists these as dormant exits. When the way to the end exists only with one layout’s doors open, the route first bumps the brick holding that layout’s switch from below, then stands on the switch. Measured: the brick ($70) turns into a used block and the switch ($F2) appears above it; stepping on it starts a timer at $567 that lasts about 500 frames. A door reached in mid-air is treated as arriving on the first footing below it. [Sector routes](../scripts/course-sectors.ts) · [Room recognition](../service/course-motor.ts)
- **Bricks and coins under a P-switch.** While a switch runs the game reads bricks as coins and coins as bricks without rewriting the map. The live map applies that swap while the timer at $567 is non-zero, and the “switch running” hypothesis uses it too.
- **Shell-gated walls.** A wall that needs a shell is a way through only when Mario holds one or a carrier has been seen in the room. Before, the route walked up to such walls and stalled.
- **Power-ups when a bigger form opens the way.** When there is no route as Mario is, but big or raccoon Mario would have one, or could reach a switch the route needs, the route sends him under the nearest unhit ? block he can reach. Every visible ? block is treated alike; what is inside is not used, and bricks with hidden items are not targets. A move that collects a visible power-up scores higher while following the map.
- **Several switches.** The switch hypothesis asks whether the way to the end exists with every P-switch running, then goes for whichever switch can be reached. 8-fort-1 needs two.
- **What a layout taught about shells is kept.** A layout visited with no shell carrier in sight stays shell-less in the plan after Mario leaves it. Before, the plan assumed a shell on the other side of every door and shuttled through it.
- **Scroll target while riding a lift.** On a lift Mario stands on no tile, and the map’s nearest platform is where he is headed, not where he is. The scroll target is now that platform until he is on it.
- **Flight.** Several pieces. The map allows an upward connection of 320 px (was 288), which the shaft in 6-5 needs. A run-up is measured across platforms joined by a slope and must be 192 px, the distance at which the P meter fills from a standstill on ice (measured). When the route to the end would exist with grab blocks out of the way, Mario is sent to lift only the groups it depends on. The director’s flight option is now a plan over several decisions: back up to the start of the runway, run it, take off under the opening, flap straight up, steer onto the landing. It keeps its target while Mario is in the air and holds B throughout. A shell is fetched before a flight that leads to a shell wall, since the flight is one-way.
- **Stationary enemies.** A cell held by a Nipper that stays put (object $33) is closed to Mario in the map and open to a kicked shell. The floor under it is still footing, reached by a shell-only step, which is where the shell gets kicked from. The cell opens once its spot has been on screen with the enemy gone. A new life puts enemies, switches and ? blocks back.
- **Tail reach.** A tail swipe breaks bricks beside Mario, not ones he is falling past.
- **Shell carriers from the object list.** A layout whose object list places a Koopa or Buzzy Beetle counts as having a shell to be had, seen or not. When the route needs a shell and no carrier has been seen, Mario first goes to where the level places one.
- **A shell that will last.** A stunned Koopa wakes after a while, even in hand. Before the run-up with a shell, the director rehearses the whole climb on the private emulator and withholds the flight if the shell is not still held at the end; Mario then stomps the Koopa again for a fresh one. No takeoff toward a shell wall happens without a shell. If the carrier is not at its spot, Mario leaves the room and comes back, which restores it, and that verdict stands until he does.
- **Steps that cost a hit.** The explorer discards a rehearsed step that ends in a smaller form, and the director does not recommend one while another move is rated safe. With no mapped step to weigh against, a move that collects a visible power-up is the recommendation.
- **Grab blocks one at a time.** The check for which grab blocks a route depends on is per block: the top of a tall column can stay, since big Mario runs under it.
- **Vertical rooms.** A vertical room wraps left to right, in the platform map and in the explorer’s tile distances. A room the offline extraction could not reach, such as the pipe room behind 7-1’s door, is mapped from the live game the first time Mario stands in it. The vertical menu gained the explorer’s range of runs and jumps and lined-up pipe entries. In a connector room, entering the pipe over the starting point is no longer offered from beneath it.
- **Vertical pipe rooms (7-1).** Where each transit pipe comes out is read from the room’s own tiles by following the pipe body from mouth to mouth. A level pipe carries Mario to its far cap; a mouth resting on it is not joined to it, and a sideways mouth with no floor in front is not usable. Note blocks are their own material: a jump from one rises 86 px against 71 from the ground, they stay in the live map while they dip, and the vertical menu tries the A press at each moment of the bounce. A step taller than 78 px needs 40 px of floor behind the takeoff, checked when routing so a run-up across joined slopes counts; in 2-pyramid this sends Mario onto the block beside the wall first instead of straight up to the platform. Vertical rooms accept a foothold that is safe for half a second (the ones beside wall Piranha Plants), make no mid-air “pause early” decisions, aim a spread of jumps at the route’s next landing, and treat entering a pipe the route does not want as dangerous. [Tracer](../scripts/course-sectors.ts), [menu](../scripts/directed-course.ts)
- **An exit used on an earlier life.** Once Mario had used an exit whose far side the map does not have, such as the pipe to an airship’s cabin, the route treated it as visited and found nothing to aim for on later lives; on 3-airship every life after the first died at the same wall. The route now falls back to such an exit when nothing else is left. [Routes](../scripts/course-sectors.ts)
- **Flying into a hanging pipe (7-fort-1).** A pipe mouth hanging in open air, with nothing to jump from, has a “perch” in the map under it that only a flight reaches. The flight is steered flap by flap on the probe emulator, from Mario’s position and sideways drift, with Up held: in the air a drift never dies away, so no fixed schedule keeps him under the mouth. [Perch](../service/platform-sectors.ts), [flight](../scripts/directed-course.ts)
- **Getting the right power-up (7-fort-1).** A giant ? block (an object, not a tile) is a power-up source. A source that can only be reached with a P-switch running sends Mario to work the switch first; that plan is judged from on top of the switch as well as from where he stands, since the bricks under him may be the ones it removes. A switch brick with plain bricks packed under it is reached by big Mario breaking up through them. The coin ? block (tile 0x63) is not a source, a block that gave big Mario no tail is not chased again, and a room’s blocks count as fresh once he leaves it. A loose block item is chased when the map has no way on in his current form. Under a block to be bumped, a dedicated move tries standing still or a step either way before the jump. [Route](../scripts/course-sectors.ts)
- **Bowser (8-bowser).** He is beaten by his own weight. Options are scored by castle bricks gone from the arena floor, counted in full only in the columns with no stone under them; while nothing is breaking Mario holds a spot over those columns, where Bowser aims his leap, and once the hole is open he keeps jumping across it. Bowser fallen below the floor counts as beaten. [Scoring](../scripts/directed-course.ts), [combat](../service/stage-combat.ts)
- **Starmen (7-7).** Munchers are hazards in the map and floor while the star timer ($553) runs. With no way on, the route heads for the nearest Starman block (tile 0x62); with a star running and not enough of it left to reach an exit, for the next block ahead; a star on the loose is caught before anything else. The star comes out moving away from the side of the block Mario met, and one left behind off the screen is gone, so the bump is planned from up to 130 px away: a spread of “keep going N frames, then jump and steer back”, ranked by where Mario ends up and whether the star is still there and heading onward. During a star, options are scored by ground covered per frame. The fourth block can only be hit from below, standing on Munchers, so the run from the third has to be clean. [Route](../scripts/course-sectors.ts), [bump](../scripts/directed-course.ts)
- **Small-only courses (7-9).** Where the map has a whole way to the end as small Mario and none as big Mario, a move whose forecast picks up a loose power-up is treated as dangerous. [Guard](../scripts/directed-course.ts)
- **Underwater autoscroll (7-4).** While Mario is in water in an autoscroll room, the scroll target is a waypoint a few tiles along the shortest swim through open water toward the exit, kept on screen, instead of the top of the next platform; reaching it means swimming to it, and standing on the sea floor scores no better than being in the water. The swim menu gained “up, then across”, “up and across” with quicker strokes, and sinking sideways. [Scroll point](../scripts/course-sectors.ts), [swim moves](../service/course-motor.ts)
- **Directional lifts (7-6).** Measured from saved states of real play: the arrow tile pairs `54 55`, `56 57` and `58 59` carry Mario up, right and left at half a pixel a frame; `5a 5c` starts upward and each hop steps it through up, left, up, right, never down. The tile stays solid, a lift vanishes when Mario’s head meets something, and a sideways lift keeps running with nobody on it. In the map each lift has “ride” footholds along where it can carry him, reachable only from that lift: a line for the fixed kinds, an upward area for the steerable kind, followed one row at a time and bounded at 28 tiles (it ran a little over 850 frames when timed; its true limit is not known). A sideways lift’s ride continues past an obstacle that pushes Mario off and can be boarded again from ordinary ground beyond it. The route search carries which lift Mario is on, read from the object under his feet, so where two lifts’ rides cross a sideways lift is not planned as rising. On a lift the vertical menu offers ride, step-then-ride, ride-then-step and hop-to-turn moves. Spikes in the pipe-room tileset are hazards. [Map](../service/platform-sectors.ts), [menu](../scripts/directed-course.ts)
- **Where Mario stands, and where he is going.** Menu options are scored by map distance to the spot Mario uses an exit from, as the route is, not to the exit’s own coordinates. An overhead pipe with no floor beneath can be entered from a block right beside its mouth. A pose at the lip of real ground matches that ground rather than whatever touches it.
- **Dying on a mapped connection** makes it expensive for the next 300 decisions, so the next life goes another way if the map has one.
- **Giant Land exit pipe.** The sideways exit in World 4 uses its own tiles and is now recognized. [Portals](../service/course-motor.ts)
- **Autoscroll.** Three changes: heading for a drop-off edge counts as lining up the takeoff while Mario stands directly above the lower deck; a “back up, then take a running jump” move exists for ledges higher than a standing jump; and when the quick menu’s best suggestion only holds position, the full planner is used if it can offer a rehearsed route through the scrolling room. [Scroll goals](../scripts/course-goals.ts) · [Quick menu](../scripts/course-decision-menu.ts) · [Verified planner](../scripts/verified-course.ts)
- **Rising Boo room.** Its floor is drawn as a separate layer like the spiked-ceiling rooms and is now handled the same way; the rise is treated as finished within a tile of the top. [Scroll modes](../service/smb3.ts)
- **World 8 deck rooms.** Boss detection falls through to Boom Boom when a one-screen deck room has no Koopaling. [Boss detection](../service/course-motor.ts)

N-Spade always ends as a lost game because the director does not track the cards. Many deaths in the first survey were on option 1: the director either recommended a move it had marked fatal or left one first when it had no suggestion.

## Continuous play, all eight worlds (2 December 2026)

Each world was started from its own first map screen with ten lives and played as one unbroken game by the mock (suggested move 90% of the time, no items used). Eight games ran side by side on one machine.

| World | Result | Lives lost in that world | Where they went |
|---|---|---|---|
| 1 | cleared | 0 | |
| 2 | cleared | 1 | 2-pyramid |
| 3 | cleared | 8 | 3-2 ×2, 3-3 ×3, 3-8, airship ×2 |
| 4 | cleared | 1 | 4-fort-2 |
| 5 | cleared | 5 | 5-1 ×2, tower, 5-7, 5-9 |
| 6 | not cleared | 9 and counting | 6-5 ×5 and 6-7 ×4; neither clears on its own either |
| 7 | not cleared | 11 | 7-5 ×10, all on the clock: the route loops between two ledges |
| 8 | reached Bowser's castle | 10 | hand trap ×2, airship ×3, 8-1, 8-2 ×3, Bowser |

A second game that carried on from World 1 lost five lives in World 2 and one that carried on into World 5 lost one there, so the figures move from game to game.

What was fixed to get here:

- **Map pipes.** From one end of each pipe pair Mario is still sliding out of the pipe when the stage opens, so "where he came in" was read wrong and he left by the pipe he had entered. It is now read once he has control.
- **Where a pipe leads.** The list of places says what is at the far end of each pipe ("comes out by World 3-3 and the Fortress", or "nothing new to enter where it comes out"), found by running the map search from the far end and on through further pipes. A pipe with nothing beyond it is listed last.
- **Bonus things that appear mid-game.** The N-Spade card game, the White Toad House and the treasure ship take over a Hammer Bro's map slot in any world. They were only known in World 1; elsewhere the stage was misnamed and the game hung in the card screen.
- **The castle after the airship has flown.** It is no longer offered as a place to go, and entering it no longer ends the run.
- **Landings with no way out.** When every move on offer was fatal, the life was really lost at the last move made while there was a choice. Where that move put Mario is remembered, and later lives are not offered moves that end there as sound. (7-1: four lives down the same shaft became one.)
- **A stalled only-route.** A mapped connection that stalled was given up for the rest of the stage, on every later life, even when the map knew no other way. It is now set aside for 25 decisions and tried again.
- **Note blocks in ordinary rooms.** The high jump needs A held as the block throws Mario; those jumps were only offered in vertical rooms. (2-1 from a small start: four lives lost became none.)

Stage knowledge is kept by stage, not by visit order: a stage left for another and returned to starts from what its earlier visits learned. The journal's `life` field on each entry shows it.

Still open: the stuck stretches above (6-5, 6-7, 7-5, the World 8 airship and 8-2 all end on the clock), and knowledge of a stage is dropped once it is cleared, so it is not there if a game over un-clears it.

## Compound moves (2 December 2026)

The first three options in each stage list are now compound: the move, then the moves the explorer would have suggested after it, played ahead on copies of the game until about two seconds have gone by ([scripts/compound-course.ts](../scripts/compound-course.ts)). Choosing one plays the whole chain. The chain stops early at a new room, a fight or a suggested move that looks dangerous. While the player thinks, the menus that would follow each compound option are prepared.

The eight worlds were played again the same way as above (mock, ten lives, each from its own map), with compound moves on.

| | Single moves (morning) | Compound moves |
|---|---|---|
| Decisions per minute of play, most worlds | about 41 | 25–28 |
| Decisions per minute, Worlds 1 and 8 | about 41 | about 36 |
| Compound moves that ended exactly where forecast | | 4,185 of 4,193 |
| Mean time to prepare a menu | | 1.1–2.6 s, with several games sharing one machine |

- About half of all decisions were still single moves. Most of those are pipe entries: a room change ends a chain. In World 6 that was about 1,550 of 2,000.
- Worlds 1–5 cleared and World 8 beat Bowser, as before. Lives lost moved by a few either way (World 2: 3 against 1, World 5: 3 against 5, World 8: 7 against 10), and repeat games differ by as much, so there is no sign that compound moves cost lives.
- Not yet measured: how long Gary waits for a menu with compound moves on an otherwise idle machine. The mock takes no thinking time, so preparing ahead cannot help it.

Two things turned up in these runs and were fixed:

- **World 7 map.** For about a second after Mario walks onto the 7-4 panel the game ignores A while a sound plays. The map search pressed A once, saw nothing happen, and left 7-4 out of the list of places, so the game circled ten map pipes until the visit limit. The search now waits and presses again ([src/course_probe.rs](../src/course_probe.rs)).
- **Stage 6-7.** See below.

### Stage 6-7

6-7 is an auto-scrolling ice stage where several falling donut lifts are the only way down through a floor. It had never cleared. What it needed:

- **Riding a lift down.** Standing on a lift that sits in a slot (wall or floor beside it on the side of the goal), Mario is offered "Ride the lift down, then step off" and "…then jump off", tried at several timings. Before, every option was a jump off the lift, and he waited there until the scroll took him.
- **The last lift before the exit pipe.** There the screen has stopped scrolling and the other move generator is in charge. It now offers "Step onto the falling lift" (walk on and come to rest; on ice that takes the right number of steps) and then "Ride the lift down, then leave", keeping only the timings that worked when tried. The exit went from about 105 decisions of wandering to four.
- **A ledge under a ledge with a wall ahead** (x 437). The next platform to the right was named as the goal though a wall stood in the way. The goal is now the ledge overhead, with a move that goes back to its lip and jumps up.
- **A walled, roofed pocket** (x 1259). It is no longer named as the next platform.

With the mock, 6-7 now clears with every one of twelve seeds: ten on the first life, two on the second.

### Stage 7-4

7-4 is an underwater stage that scrolls by itself, sideways and up and down, through a field of Jelectros (stinging blocks). It had never cleared: every life ended in the field around x 1150–1260. No enemy was near; Big Bertha was not the cause. What it needed:

- **The edge of the screen is a wall.** Mario cannot swim out of view, so a Jelectro at the top of the screen cannot be passed over the top. The swim route did not know that, aimed over it, and the scroll crushed Mario against it. The route now stays inside the screen.
- **Room to swim.** A gap two tiles high between Jelectros cannot be held: Mario sinks between strokes and each stroke lifts him most of a tile. The route looks first for a way with a spare tile above and below.
- **Finer strokes.** The only swim moves were 40 frames long and all rose quickly. In scrolling water there are now 16- and 32-frame moves that rise, rise slowly, hold depth (a stroke every 19 frames) or sink, each straight, left and right.
- **Ranking.** In water the first choice was "repeat the last landing", and moves were marked down for what would happen if the buttons were then released, which under water is always that Mario sinks onto something. Swim moves are now ranked by headway along the route.

With the mock, 7-4 now clears with every one of six seeds: four on the first life, two on the second. Mario swims across no faster than the screen scrolls (about half a pixel a frame), so the field is passed by changing depth in good time.

### Fortress 1 of World 7 (3 December 2026)

The fortress needs a tail: big Mario breaks up to a P-switch door, takes the Tanooki Suit from the giant ? block behind it, then flies up to a pipe hanging in the first hall. In the continuous game it had taken 17 of 21 lives, each spent walking back and forth through one pair of doors until the clock ran out. Two things were wrong:

- **The same room, mapped twice.** The pre-calculated map holds the fortress's right-hand room as two layouts, one for each way into it. What Mario learns about a ? block ("used", "gave big Mario no tail") was filed under the layout, so the other copy's block still looked worth a visit. From the hall the plan went back for it through the door, and once inside nothing was there to do, so the plan left again. Blocks are now known by room and place.
- **Flower blocks.** A ? block with a flower in it (tile 0x60) gives small Mario a mushroom and big Mario a Fire Flower, never a tail. The plan used to find that out by going back and bumping it a second time. It is now known from the tile.

With the mock the fortress clears on the first life with every seed tried: four seeds with compound moves (32–38 decisions) and four without (71–157). On one life it used to fail; the earlier fix only worked from the second life, on what the first had learned.

`npm run gary:mock` now takes `--compound=120` to play a single stage with compound moves, and with `CAMPAIGN_ENTRANCES=dir` set the continuous game keeps each stage's entrance as a saved state, which `MOCK_START=file` replays. That is how this was found: the loop only happened from the real entrance.

The P-Wing was tried in 6-5 (`--items=8,8,8 --wing-for=6-5`). Mario carried the shell up the shaft, then jumped into the plants on the ledge, was hit and lost the wing. The planner also does not know that P-Wing flight has no time limit: the menu kept saying "about 9 seconds of flight left". 6-5 is still not cleared; it is optional on the map.

### Full games and harness faults (3 December 2026)

Seven full mock games from 1-1 were played with compound moves, at 90%, 80%, 70% and 60% first-option rates. With the game's own five lives only the 80% game beat Bowser; the other three had four game overs in World 7 or 8. With 10 lives (`--lives=10 --continue-lives=10`) the 90%, 70% and 60% games all beat Bowser with no Continue. Worlds 7 and 8 took about 60% of all lives lost, and about 93 of 245 lives went to the clock running out. 6-5 was never cleared in 15 visits; 7-5 was cleared in one game of seven and 7-7 in two.

The records showed four harness faults, now fixed:

- **A Bowser win was reported as "The game did not return to the map".** The ending never returns to the map. A cleared `8-bowser` now ends the game with "Game cleared: the princess is rescued."
- **Clears with a full inventory were not verified.** The clear check wanted the inventory to grow, and it cannot grow past 28 items. The Toad houses, plant stages, hand traps, `8-tank-1` and World 6 Hammer Bros were all recorded as "Returned to the map without a verified clear". A full inventory at the entrance now counts as the prize (`scripts/campaign-trial.ts`).
- **The N-Spade card game took up to 40 game minutes.** After the first matched pair put a prize in the inventory, every later move sat through the 6,000-frame wait meant for a collected chest. A card game now never waits. The recorded 40.7-minute visit replays in 60 seconds.
- **A place that starts by itself trapped the session.** When Mario comes back to the map on a spot where the N-Spade panel or a wandering enemy stands, the game starts that place at once. The session of the stage he had just left carried on inside it: three map-pipe visits ran to the 600-decision limit inside a card game with only "wait" on offer, and one game stopped after a second Heavy Bro fight. The session now ends with "Another place began on the way back to the map." once a stage loads after the map has been shown, and the continuous game plays the new place as its own visit.

New development aids: `MOCK_CHOICES=1,1,2` makes the mock's first decisions those option numbers, `MOCK_START` with `--stage=N-n-spade` reads a card game from the saved state, and `--start-state` accepts a state saved inside a stage.

**Stage 1-6 stalled on a dead-end ledge.** Four of nine full-game visits took 75 to 312 decisions, and from a saved entrance the mock stalled every time when it always took the recommended option. Mario stands on the short ledge at x 1024–1072. The way on is back up to the platform at (976, 352) and a running jump to (1184, 384). The advisor rehearsed a route to the "screen landing" 192 px ahead every turn: it always failed, it used the whole search budget, and because that target moves with Mario the failure was never remembered, so the ledges behind him were never searched. A screen landing or goal card search that finds nothing twice from the same part of a room now gives way to the ledge targets, with a fresh try every sixth turn (`staleMisses` in `scripts/search-stage.ts`). The same entrance now clears on the first life in 12 to 37 decisions over seven runs.

**World 8 airship pipe.** In the 90% five-life game one life was lost to Boom Boom on the World 8 airship, and six of the next seven lives then rode the scroll to the end and stood beside the boss pipe until the clock ran out. The route memory drops an entrance once everything behind it is known to lead nowhere new. Boom Boom is marked at (200, 120), which the memory's map cannot reach from where the pipe lets Mario out, so after one trip the pipe counted as a dead end and was never a target again; it was only entered when Mario happened to be standing on it as the scroll stopped. A boss in the room behind an entrance now always keeps that entrance open. In the logs of all seven games no other boss stage showed the pattern: every other life lost to a boss was followed by a return to the boss. [Route memory](../service/stage-routes.ts)

**7-6 lifts.** All 33 lives lost in 7-6 ended with the clock running out part-way up the tower, after about ten falls of 120 px or more each; 70% of the falls came from the recommended move. Traced move by move, they came from two places. At the left pipe (y 1056) the route has Mario hop over the pipe and drop back onto the left-moving lift, and the recommended step off the pipe came before the lift had arrived. Under the spike band (y 704) the steerable lift was ridden up to y 762, where a turning hop is fatal, so the only way out was to run off it. Every option in the room is rated “unknown”, since a fall lands on a floor, and a move that stopped in mid-air was scored by the foothold it was passing. Changed: in a room of lifts a move that ends in mid-air is scored from the floor under it; a steerable lift’s ride keeps four rows below spikes and turns only where there is headroom for the hop; the transit pipe beside the first up lift is entered from that lift (two rows of headroom, as the lift is gone once Mario’s head meets something), and a move that really goes into the route’s pipe outranks the rest; a ride that leaves under 90 frames before something overhead kills is marked down; a longer side-step on a rising lift was added to the menu. From saved entrances with the 80% mock, 8 of 8 single lives cleared in 77 to 254 s with 0 to 5 falls each (7 of 40 lives in the full games). The map version changed (now 61, see 8-2, 7-5 and 6-5 below): run `npm run courses:precompute` after pulling, as a map built on the fly by a test run came out incomplete for 1-1. [Map](../service/platform-sectors.ts), [scoring](../scripts/directed-course.ts)

**8-2 quicksand column.** All 18 lives lost in 8-2 ran out the clock without leaving x 200–590. The quicksand column at x 384–415 opens into the bonus chamber underneath, whose pipes come back up further along the level, and the map read the sand as open air: the route through the chamber was the cheapest, so every step led into the sand, where the quicksand rule only offers ways out. Mario went in and out until time ran out; the surface route was only taken after several lives had marked the drop as failing. In the desert tileset, quicksand with open space under it is now a barrier in the map, so the route is the surface one from the first life. From saved entrances with the 80% mock, 7 of 8 single lives cleared in 11 to 19 decisions; the eighth died further along at x 2032. The chamber and its shortcut are no longer used. [Map](../service/platform-sectors.ts)

**7-5 hidden blocks.** 7-5 was cleared once in 26 visits; the other 25 lives ran out the clock in the pipe maze. The map has a rule for a one-tile hole in the floor above: Mario rises straight through it and steps onto the upper floor. The rule counted a hidden block as a hole, so the route kept asking for a jump up through the hidden block at (848, 80) and similar ones, which a rising jump only bumps solid. The planner looped between that jump and the pipe back down until time ran out. A hidden block is no longer a hole for that rule (map version 60). Always taking the recommended move, three saved entrances cleared in 52 to 58 decisions; with the 80% mock, 6 of 8 single lives cleared. The two that failed were both stuck around x 1500–1650, by the grab-block cage and the pipe at (1536, 144); that stretch has not been traced. [Map](../service/platform-sectors.ts)

**6-5 shell flight.** 6-5 was never cleared in 15 visits; one life in 15 flew with a shell in hand. It failed at several steps, fixed in turn. (1) A lifted grab block is thrown the way Mario faces and kills what it hits: the lift from the left of the stack threw it at the Koopa the flight needs. With a shell carrier ahead Mario now turns round with the block and throws it behind him. (2) While clearing the runway nothing told lifts from kicks: a move that really lifts a block now outranks the rest, and one that kicks a shell or loses the Koopa is marked down. (3) The middle and top blocks of the stack come away only from a short hop, which is now a move. (4) Backing up for the run pressed into the grab block on the slope for ever, and backed up too far for the plan to stay on offer; a blocked back-up now counts as the start. (5) The takeoff came after a fixed number of frames, before the P meter was full (it filled about 175 px into the run, measured); the run is now rehearsed until the meter is full, several takeoff points are tried, and the map asks for 224 px of runway instead of 192. (6) The climb kept the run's sideways speed and carried Mario into the ceiling beside the shaft; each flap is now steered to stay under the opening. (7) A flight forecast to be hit (the Koopa waking in hand) no longer gets the flight bonus, and a plan is dropped once the tail is lost. (8) A Koopa that is missing but not killed comes back when its starting spot scrolls off the screen and back (measured), so that is tried before leaving the room, which puts the grab blocks back. Always taking the recommended move, 3 of 4 saved entrances cleared on the first life in 24 to 41 decisions (0 of 2 before). With the 80% mock only 1 of 6 single lives cleared: several reached the ledge and were undone there by one wrong choice (the shell kicked the wrong way, a jump off the ledge, a hit from a Nipper), after which there is no way back up in the time left. The ledge and recovering from a failed attempt are the open parts. [Lift](../service/course-motor.ts), [flight](../scripts/directed-course.ts), [Koopa](../scripts/course-sectors.ts)

Still open from these games: in one visit to 8-1 small Mario went left through the one-tile tunnel at x 1088–1232 for a 1-Up and was shut in at its dead end by a Boo 8 px away (actor 0x2f). A Boo stays still while Mario faces it, so every wait was forecast safe and every move out fatal, and only waits were offered until the decision limit. The stall is left as it is; the Boo is now named, and while one is active the decision's condition text states its rule. Lives lost are also undercounted when a 1-up is gained in the same visit.

### Full eight-world run, 4 December 2026

Same settings as the 2 December run (X = 90%, ten lives, 2,000-decision cap, worlds in parallel), on the working tree with every fix above: **106 of 107 courses and 186 of 202 stages** (105 and 185 on 2 December), 168 stages on the first life (164), 46 lives lost (52). [Results](../run/mock-full8-1204c)

| World | Courses cleared | Stages cleared | Cleared on first life | Lives lost | Courses not cleared |
|---|---|---|---|---|---|
| 1 | 10 of 10 | 13 of 15 | 12 | 1 | — |
| 2 | 12 of 12 | 19 of 20 | 16 | 5 | — |
| 3 | 14 of 14 | 27 of 31 | 27 | 0 | — |
| 4 | 12 of 12 | 21 of 23 | 18 | 4 | — |
| 5 | 17 of 17 | 24 of 26 | 23 | 3 | — |
| 6 | 17 of 17 | 25 of 27 | 21 | 9 | — |
| 7 | 13 of 14 | 35 of 37 | 32 | 15 | 7-7 |
| 8 | 11 of 11 | 22 of 23 | 19 | 9 | — |

Better than 2 December: 6-5 (first life, 83 decisions) and 6-7 (second life) now clear; 7-6 clears on the first life in 86 decisions (seventh life, 1,188); 7-4 on the first life (fourth). Worse: 7-7 lost all ten lives (third life before), Bowser’s castle took eight lives (two), the World 2 airship four (two). Each of those three first differs from the 2 December run at a move that exists only in uncommitted code older than this session (the falling-lift ride in the castle, “Go back to the takeoff” on the airship, a route-search step in 7-7), so they are not from the fixes above; they have not been traced.

Two faults showed in the first of the day’s three full runs and were fixed before this one. Nine connector pipes ended back on the map: the first decision opens while Mario is still sliding out of the entry pipe, and its move carried him off before the entry point was recorded, so the route took the entry pipe for the exit. Where he was first seen in the pipe is now the entry point, and that pipe is not offered while he slides out. And the hop-and-lift move added for 6-5 was offered beside every grab block, which changed the line of play in 3-3; it is now offered only for a block higher in a column with none beside Mario’s feet, and 3-3 plays exactly as on 2 December. The 1-6 search change of 3 December was loosened as well (a fresh try every third time, not every sixth) after it stalled 1-6 for 470 decisions on this seed. Results vary a little between runs of the same code, since the route search has a time budget: 7-5 cleared on the second life in one of the three runs and hit the decision cap in another.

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
