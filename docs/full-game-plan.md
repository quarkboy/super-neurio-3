# From the first Goomba to the end of SMB3

Steps 1–7 of the [maneuver-controller validation sequence](#maneuver-controller-validation-sequence) have a working mushroom fork, scored opposing orders, SDK replacements and native real-time trials. Step 8 remains open. On retest the footing and wall controller scored 9/10 pairs in 1-4 and 1-3 with frame stepping and 8/10 in each at normal speed when Jev received the standing order on first sight. With the same motor in the held-out 2-1 brick enclosure, Mario fulfilled 8/10 bypass orders and 0/10 collection orders in each of two timing windows. [Original measurements](experiments/mushroom-fork.md) · [Controller tests and replays](experiments/footing-and-walls.md)

## What counts as success

Ship a system in which Neuro can start a one-player US PRG1 game, visit Worlds 1 through 8 in sequence, defeat Bowser, and reach the ending. She chooses where to go, what risks to take, and when to change her mind. Ordinary deaths, earned items, alternate routes within a world, and in-game continues are part of play. The scored campaign uses normal-speed emulation, controller inputs, and one continuous timeline. Record every death, continue, intervention, and elapsed minute. Confirm the ending through both game state and the recorded ending sequence.

Track **campaign completion** and **game coverage** separately. A legitimate route can bypass a hard stage. A second scorecard should enumerate every numbered stage, fortress, airship, world-map encounter, distinct bonus activity, and final-world set piece. Mark each as identified, observed, attempted, cleared in isolation, or cleared in a campaign. Record bypasses explicitly. A warp-whistle run can be an entertaining separate category. The primary eight-world run visits each world. All-clear coverage can use multiple runs where map choices or temporary encounters make that necessary.

Rank candidate builds first by unassisted campaign wins under a fixed session budget, then by order fidelity, deaths, intervention rate, and time. A faster clear achieved by routinely ignoring “leave that mushroom alone” is a regression in the integration. Keep a separate technical-best score for a controller running a standard “finish the game” instruction.

## Starting point

The baseline is commit `b071a9e` with TetaNES `344b607`. A real Gary/Gemini order reached Jev, Jev chose `run_right`, and Mario moved from X=53 to X=75. The observed decision-to-input path took 313 ms measured from receipt of the observation. A separate paused-state Jev request took 232 ms. These two measurements cover different paths and do not establish a latency distribution. Neuro’s own order latency is unmeasured. Gary and Jev serve different roles.

| Existing component | Reuse | First gap to close |
|---|---|---|
| Rust NES host | Side-effect-free reads, real SDL play, exact controller masks, checkpoints and frame stepping | Batch stepping drives raw inputs. Live execution also handles queued moves, gate conditions, deadlines and cancellation. Exercise both through one executor. |
| SMB3 observation | Mario’s motion and form, nearby actor slots, horizontal solidity grid, World 1-1 practice state | The mode heuristic, raw map coordinates, seven named actors and small terrain window cannot reliably identify rooms, exits, vertical layouts or boss phases. |
| Order and policy service | Persistent free-form action, immediate acknowledgement, replacement orders, stale-reply checks, typed Jev choices | Completion partly relies on English regular expressions or a model choosing `complete`. A level-mode transition can end an order even when the next room belongs to the same objective. |
| Local tooling | Operator console, OBS sidebar, manual input, human-generated checkpoints, three integration tests | Add a corpus of encounters, a campaign runner and telemetry that explains a failed decision at a specific frame. |

Implementation entry points are [the host](../src/main.rs), [the adapter](../service/smb3.ts), [session control](../service/server.ts), [the bridges](../service/bridges.ts), [batch stepping](../scripts/batch.ts), and [the current tests](../tests/integration.test.ts).

## Maneuver-controller validation sequence

**Neuro sets the intent, Jev chooses a maneuver, and the local executor handles the buttons.** At a mushroom encounter the same two options, “continue along the route” and “pursue the visible mushroom,” make sense under either order. The selector sees Mario's motion, the item's position and motion, nearby terrain, the verbatim order, and the result of the previous maneuver. The executor owns steering, braking, takeoff and landing on the NES clock. A pickup, lost target, blocked route, new order or expired decision triggers a fresh look. “Wait and reassess” is useful when something observable can change; give it a deadline and a way to report a persistent stall.

Keep the menu stable for the same physical situation, including across contradictory orders. Offer two or three genuine alternatives when available. With only one legal continuation, let the executor proceed under the active order; if the objective has become impossible, tell Neuro what happened. The game adapter may rule out physically unavailable actions. Scoring code, fixture identifiers, winning coordinates and simulated outcomes stay outside the chooser's input. Any future lookahead policy gets its own benchmark column.

### Why start with a detour?

At one 1-1 gap, Jev chose the successful timing in 11 of 12 trials where exactly one of two committed choices could work. With “jump now or reassess” it landed 27/30; replaying those timings on other starts landed 143/270. A local speed-and-distance rule landed 10/10 distinct starts. That gives us a motor baseline and a reason to spend the next Jev call on a choice that depends on *what Neuro wants*. [Takeoff experiment](experiments/takeoff-decisions.md)

Gary already changed play at a stalled hill, but both coached 1-2 entrance attempts subsequently died at the pipe-side gap. Jev identified a gap's direction or absence on 15/16 image checks, yet text, image and combined input all failed the tested late 1-2 approaches. Start with text and independent RAM scoring. Try an image when a particular perception error explains a miss, and measure its effect on the action and latency. [World 1-2 transfer](experiments/world-1-2-transfer.md) · [Image experiment](experiments/jev-images.md)

### A. Prove one meaningful choice

| Step | Small change | Evidence needed to advance |
| --- | --- | --- |
| 1. Capture a real fork | Start as small Mario with one exposed mushroom, room to bypass it and a shared downstream landmark. Record the setup as ordinary inputs. | From the identical snapshot produce two offline reference clips. In one, Mario collects the mushroom and reaches the landmark alive. In the other, he reaches it alive without collecting. Replace the fixture if either arm is impossible. |
| 2. Make the score trustworthy | Track the item instance, pickup evidence, Mario's form, lives and landmark crossing. Give each branch a fixed frame budget. | The scorer accepts both reference clips under their respective wishes, rejects them under the opposite wish, and rejects a death, a timeout and an item that simply scrolls offscreen as a pickup. Save the evidence frames. |
| 3. Build two reusable maneuvers | Implement continue and pursue using relative terrain and a tracked target. Force each choice directly, with Jev disconnected. Start while the item is drifting both toward and away from Mario. | Both choices can deliver their intended outcomes from the same starts. Log the first failure as steering, sensing or target loss before changing the selector. |
| 4. Give Jev the fork | Run “get the mushroom, then keep going” and “leave it and keep going” from identical starts. Only the order changes. Rotate option order and retain both replays. | On ten reserved feasible start pairs, target at least eight pairs in which **both** wishes succeed. Report each arm as well as the paired score. An always-pursue policy can pass one arm and still score zero pairs. |
| 5. Check what Jev adds | Compare with always-continue, always-pursue, and a small order-aware selector using the same observations, free text and executor. Mix in previously unseen paraphrases and compare outputs with orders swapped. | Publish paired counts and examples where the chosen maneuver changed the game. Keep the simpler selector for this fork if it ties or wins. Carry Jev forward on forks where language or context produces a measurable benefit. |
| 6. Put Gary in the loop | Give Gary two audience intentions through the SDK and pass its resulting words to the chooser unchanged. Include “actually, leave it” once before pickup and once after pickup. | Show a paired clip with different observable outcomes. Before pickup, verify cancellation and safe continuation. After pickup, report the completed pickup accurately. In both cases reject any late decision for the superseded order. |
| 7. Unpause | Replay the same orders at normal speed with measured delays, then with injected 100, 250 and 500 ms delays. Run the local executor while waiting. | At normal speed target the same eight successful pairs out of ten under measured latency. Under injected delay report missed windows and fallback outcomes; require zero stale decisions applied after cancellation. Separate Gary's order latency from Jev's decision latency. |

The first deliverable is **one command that restores the mushroom fork twice, runs the opposing orders, prints both RAM verdicts and opens or links the synchronized replays**. Build the reference clips and scorer first. A debate about prompt wording cannot resolve a physically impossible detour.

### B. Transfer one skill at a time

| Step | Extend one thing | Evidence needed to advance |
| --- | --- | --- |
| 8. Move the item | Freeze the initial maneuvers and prompts. Repeat the paired test in an unseen room, with a new approach speed and a moving item. | Publish first-attempt scores before tuning. Aim for 8/10 paired successes in the new room; count “target lost” explicitly. Reserve another room if this one becomes a training case. |
| 9. Change the target | Use the first walker for “stomp it” versus “pass it unharmed.” Verify a stomp or a clean bypass using the original actor instance and survival through the encounter. | Demonstrate both outcomes from the same start, then repeat on a second walker encounter with the same menu. Show whether errors came from selecting the wrong goal or executing the selected move. |
| 10. Change the terrain | Compare a flat gap, a slope and the gap next to the 1-2 pipe. Begin far enough upstream for route choice to matter. Test earlier approaches to the pipe locally before scoring Jev. | Demonstrate a legal crossing, verify the landing surface against frames, then freeze the observation and test on a withheld crossing. Compare with repeated full jumps and the local timing rule. Record any starts whose feasible route is still unknown. |
| 11. Compose a room | Place an item decision and a hazard in one uninterrupted room run. Keep the order active across the two encounters and bound repeated deferrals. | Collect or bypass as ordered **and** reach the room exit alive. Include a vanished target and a stall. Verify that recovery pursues the outstanding wish or reports why it cannot. |
| 12. Clear two stages | Run 1-1 and 1-2 separately from their playable entrances. Test a plain clear and a clear containing an optional detour. | For each stage, verify the goal card, retained card and controllable map with the correct panel cleared. Report 20 starts per stage, aiming for 18/20 plain clears; report detour fidelity separately. Keep complete runs, including deaths. |
| 13. Connect the stages | Start on the map, enter a stage, clear it and follow a new order to another reachable panel. Add a death-and-retry branch. | Show both stage clears on one timeline, and a separate trace in which a life debit, map return, re-entry and recovery all agree with the journal. |

### C. Widen from World 1 to a campaign

| Step | Playable increment | Evidence needed to advance |
| --- | --- | --- |
| 14. Give Neuro a map choice | Offer two reachable destinations or a meaningful inventory decision. Use opposing wishes such as “save the item” and “use it here.” | From the same map and inventory, verify distinct destinations or item counts. Carry the chosen constraint through the next stage entry. |
| 15. Add the fortress | Validate a door transition, then a boss encounter, then the whole fortress. Reuse the same order across rooms. | Observe the intended destination room, boss defeat and resulting map change. Exercise one failed approach followed by a different maneuver. |
| 16. Finish World 1 | Isolate airship scrolling, boss survival and reward collection before chaining the world from power-on. | Verify player control in World 2. Target the existing World 1 gate of 8/10 continuous runs under a declared budget. Include at least one genuine high-level choice in each scored run. |
| 17. Transfer to World 2 | Freeze the World 1 build and attempt the selected route. Turn the first recurring new obstacle into a fixture. Collect one development case and reserve a second instance before fixing it. | Publish the initial misses, pass the withheld instance and rerun the World 1 suite. Clear World 2 from its entrance and verify the next-world handoff. |
| 18. Expand through Worlds 3–7 | Repeat that loop one world at a time. Prioritize mechanics blocking the chosen route, such as swimming, vertical rooms, moving platforms, slippery terrain or branching pipes. | For each new mechanic show an isolated success, transfer to another encounter, and a continuous stage clear. For each world verify its own entrance-to-successor run. Record optional panels and bypasses in the coverage ledger. |
| 19. Join longer sessions | Chain two adjacent worlds, then four. Introduce a continue, SDK reconnect, and broadcast pause/resume in separate recovery tests. | Preserve world progress, inventory, current wish and timeline identity. Replay the first divergence after any failure. Report lives, continues, manual rescues, model calls and elapsed play time. |
| 20. Finish World 8 and run the campaign | Verify its required route, Bowser encounter and ending separately, then start a fresh eight-world run at normal speed. | First record one continuous unassisted ending. Apply the existing release target of 3/5 unassisted campaigns within four active hours each. Report optional-stage coverage separately. Repeat SDK intent and interruption checks with real Neuro when available. |

### How to read each result

The counts above are proposed engineering gates. Before a scored batch, fix the starts, order pairs, model version, time budget and success predicate. Keep development and held-out rooms separate. Count a deterministic start once for controller reliability and label repeated provider samples from that start. On a two- or three-choice fork, execute each candidate offline from a copy of the same state. Report how often exactly one option works, several work or none work. This makes it possible to distinguish an unavailable maneuver from a bad choice.

For each promoted build retain the matched clips, verbatim orders, offered menu, selected maneuver, applied input trace and independent outcome. Report **orders fulfilled while surviving**, unassisted clears, and errors by layer first. Then report p50/p95 decision-to-input time, missed deadlines, calls per encounter and cost per clear. If the simpler controller wins a task, use it there. Widen Jev's responsibilities when held-out play supports doing so.

## Who decides what

1. **Neuro owns the objective.** Keep `give_order(instruction)` as the normal entry point. Give her a short scene, concrete alternatives and the consequence of the previous attempt. She can say “take the pipe,” “save my P-Wing,” or “clear the fortress even if I lose my suit.” A persistent objective such as “finish this world” survives doors, deaths and returns to the map. Important forks, progress and failures give her opportunities to revise it.
2. **The SMB3 adapter grounds the order.** Preserve her original words. Attach a target with a lifetime, constraints, and an observable success or failure condition where possible. For “take the left door,” bind the door in this room, then require an entry and room change. For “keep being reckless,” retain a preference until superseded. Ask for clarification when two plausible interpretations would materially change play. A new order takes effect on receipt, including while a previous model request is pending.
3. **Jev chooses a feasible tactic.** Supply a few target-specific alternatives such as stopping before a ledge, taking the upper moving platform or jumping to a particular landing zone. Include recent attempts and the active order. Request another choice when a decision matters, a move fails, or the world changes enough to invalidate the current plan. Keep the periodic loop as a baseline for comparison. Jev may nominate completion, but verifiable outcomes need confirmation from the adapter.
4. **The local controller owns timing.** Per emulated frame it steers, presses and releases buttons, evaluates the launch window, adjusts in the air, and checks success, timeout or invalidation. Each move names its target, preconditions, maximum duration and legal points for switching to another move. A new “stop” cancels the old objective immediately. If Mario is airborne, the new controller can brake or choose a landing rather than pretending he can freeze in place.
5. **Separate information by purpose.** The emulator exposes generic snapshots, events, stepping and input. SMB3 supplies mechanics and vocabulary. Neuro gets readable summaries and choices. Jev gets compact geometry, time-to-contact, current movement and feasible tactics. Evaluation can inspect richer state to score outcomes. Label access to hidden information or simulated futures in benchmark results so changes to the assistance level remain visible.

Example: Neuro says **“Keep the leaf and reach the door.”** The adapter binds the door, marks taking damage as undesirable, and identifies two ways across a gap. Jev chooses to wait for a moving platform. The executor checks its position every frame and steers onto it. Entering the door satisfies the destination condition. If Mario loses the leaf first, report that immediately and preserve the destination unless Neuro changes it. The same scene with **“Ignore the door and grab the coins”** should yield a different target and a measurably different trajectory.

## Implementation sequence

Each milestone should land as a playable increment. The proposed gates below are engineering targets to calibrate after collecting the baseline. They are not measurements of current performance.

### 1. Make live failures replayable

- Extract the live input scheduler into a host component shared by SDL, headless real-time and batch execution. Run identical queued moves through all three. Give every frame, session, order, decision and scene transition an identifier. A load starts a new timeline even if Mario comes back to identical coordinates.
- Record an initial checkpoint or reproducible input prefix, every applied button mask, order changes, scene transitions, candidate moves, selected move, timing and disposal reason. Log ROM hash, emulator revision, adapter version, prompt version, model ID and settings. On a fault, retain a rolling trace and nearby frames. Keep ROMs, saves, screenshots and private session logs local.
- Extend the two fixed checkpoint slots into a fixture manifest. A fixture declares a local state or generation recipe, start conditions, objective, frame limit and independent success/failure assertions. Start with the first Goomba, a gap, and a map-to-level transition. Use developer or human play recordings to capture later worlds before the agent can reach them.
- Provide one command to run a named fixture and one to replay a failed trace. Make it possible to replay applied inputs without either provider. Keep provider latency and fault injection separately switchable.

**Gate:** Replay the same trace ten times with identical gameplay-state hashes at fixed frames. Compare live and batch traces for a gated jump, an interrupted move, a load with an outstanding reply, and a pause/resume. The first divergent frame must be visible in the report.

The Milestone 1 gate passes on the local US PRG1 ROM. The regression suite compares SDL and batch play frame by frame, verifies ten independent replays of one recording, and checks the three scored fixtures. See [fixture and failure replay commands](../README.md#run-the-named-gameplay-fixtures).

### 2. Build an observation the controller can trust

- Replace the broad title/map/level heuristic with verified scene transitions. Distinguish player control, map movement, item menu, level entry, ordinary room changes, pipe travel, damage animation, death, game over, continue, boss reward and ending. Emit stable world, stage, room and entrance identities. Record uncertainty when the decoder cannot distinguish two cases.
- Decode collision by tileset and orientation, including vertical scrolling, slopes, one-way surfaces, water, hazards, conveyors where applicable, breakable blocks, doors and pipes. Track camera, scrolling boundaries, player hitbox, acceleration, P-meter, flight, carrying, invulnerability and timer. Model active platforms and special projectiles alongside ordinary enemy slots. Track an entity’s generation when a slot is reused.
- Convert geometry into reachable surfaces and interaction points. “A two-tile gap, landing one tile higher, platform moving left” is useful to the player. A wall of tile IDs is useful to the decoder developer. Provide both views in the operator console. Add a toggle to draw predicted contacts, actor bounds and the selected target on the actual frame.
- Build labeled fixtures across tilesets, player forms and transition types. Have a human compare overlays with recorded pixels. Cross-check events with independent evidence such as inventory deltas, a map panel changing, or the next entrance being reached. The matching PRG1 disassembly gives symbol meanings and memory layouts. [SMB3 disassembly](https://github.com/captainsouthbird/smb3)

**Gate:** Every golden fixture matches the independently labeled scene, target and outcome. Include a scrolling camera, vertical room, reused enemy slot, death during a transition, and two doors with different destinations. An unknown tile or actor must be visible in diagnostics.

World 1 regression coverage now includes a scrolling gap, the title-to-map transition, inventory opening and closing, the 1-1 entrance, and a death followed by controllable map movement. The death fixture requires one life debit and an observed move to another node. Vertical rooms, enemy slot reuse and distinct door destinations remain open Milestone 2 cases.

### 3. Clear World 1-1 with general movement

The recorded 1-1 clear with 50 Jev decisions is an assisted integration baseline. The adapter supplied encounter-specific maneuvers and recommendations. Score general movement separately using the same grounded or airborne controls across encounters, factual observations, and held-out starts and layouts.

- Begin with walking, running, braking, short/full jumps, air steering, stomping and landing. Derive feasible takeoff and landing intervals over speed, form, available runway and moving obstacles. Add short closed-loop moves such as “land on this surface” and “pass this enemy on the left.” Replace Goomba-distance constants as the general controller demonstrates better results.
- Train or tune on varied encounter states: shift the start by a few valid input frames, approach at walking and running speeds, change Mario’s form and vary the enemy’s phase. Include cases where stopping is the best choice. Test “stomp,” “avoid,” and “retreat” against the same enemy.
- First build a deterministic selector for these moves under the fixed goal “clear the level.” It provides a gamesense baseline and a fallback when a model is late. Run Jev against the same candidate list; compare both choices and downstream outcomes.
- If geometry alone misses landings, prototype short forward simulations on private copies of the emulator state. Try a small set of plausible input sequences and score landing, damage and progress within the active order. Bound work by a measured CPU/time budget; fall back to the best known feasible move on expiry. Verify that simulations cannot alter live state. Compare this assistance on and off before making it the default.

**Gate:** Clear 1-1 from entry to the goal card and verify its cleared map panel in at least 18 of 20 varied trials. Pass the three contradictory Goomba orders from the same encounter. Include misses and deaths in the report.

### 4. Complete World 1 under high-level orders

- Build a graph of map panels, legal connections, locks, cleared stages, pipes and roaming encounters. Offer goals such as “attempt 1-2,” “visit the Toad House,” or “challenge the fortress,” with cost and risk. Resolve one controller step at a time from the observed map state. Recompute after death, a fortress clear, an item or an airship moving.
- Support item selection and confirmation, level-end cards, power-ups, fortress doors, Boom Boom, the airship, the Koopaling fight, wand collection and the next-world handoff. Give bosses a small phase tracker and test the vulnerable window. Verify completion by the game advancing to the next world.
- Keep a campaign journal keyed by world, stage and room. Remember failed approaches, routes tried, items spent and why an order stopped. Give Neuro a short summary on return. Detect repeated doors, deaths or identical failed moves; change tactic, consider another legal route or ask for a new instruction.
- Test sparse orders (“clear World 1”) and frequent interventions (“actually take the other route”). If an actor is busy speaking, the current authorized goal can continue. On loss of control or model service, end expired actions, show status, and preserve enough context to resume.

**Gate:** From power-on reach World 2 in at least 8 of 10 scored World 1 runs under a declared time/continue budget. Include a death, an inventory use and a mid-level replacement order across the suite. Compare the actual items spent and path taken against Neuro’s constraints.

### 5. Cover the remaining game by mechanic

Maintain a stage-level coverage ledger alongside this world-level guide. For each unfamiliar mechanic, first add a fixture at the point of failure, then a complete-stage trial, then a multi-stage run that reaches it naturally. Capture late-game fixtures early so World 8 development can proceed independently of campaign reliability.

| World | Work that should drive implementation | Representative acceptance scenario |
|---|---|---|
| 2 | Desert hazards, variable footing, vertical ascent, moving hazards and alternate entrances | Recover from a missed ascent, re-establish a route and clear the stage without repeating the same obstruction. |
| 3 | Buoyancy, repeated swim strokes, currents, water/land boundaries and moving water threats | Enter water, maintain depth under threat, surface at a chosen exit and continue through a pipe. |
| 4 | Large enemies and blocks, changing scale, shell interactions and clearance | Re-evaluate the landing and enemy hitboxes when the room or scale changes. |
| 5 | Ground/sky map connectivity, the tower linking them, sustained climb, moving lifts and flight | Traverse the tower, update the map graph and reach a chosen sky stage. |
| 6 | Ice traction, braking distance, carrying and releasing shells, manipulating blocks | Stop on an icy platform, retrieve and carry a shell, then open the intended path. |
| 7 | Pipe-network routing, vertical and looping rooms, P-switch timing, flight/runway management | Escape a repeating room, use a time-limited opening and reach the correct exit. |
| 8 | Tanks, ships, forced scrolling, hand encounters, fortress routing, Bowser’s attack cycle and final exit | Survive a convoy, complete the fortress route, defeat Bowser, and observe the ending transition. |

Across worlds, explicitly cover climbing, ducking/sliding, tail and fire attacks, suit-specific movement, shell carrying/kicking, P-speed takeoff, flight maintenance, scrolling crushes and moving-platform boarding. Add map items such as clouds, music boxes and P-Wings as strategic resources with acquisition, use and inventory confirmation. Include Toad Houses, card matching, sliding panels, Hammer Bros. encounters and their return paths in the coverage ledger. The Nintendo manual is the reference for what an ordinary player can do. [Nintendo instruction booklet](https://www.nintendo.co.jp/clv/manuals/en/pdf/CLV-P-NAACE.pdf)

**Gate:** Every stage on the chosen eight-world route has an entry-to-clear fixture and an observed successor state. Clear each world from its entrance before joining campaign segments. Publish coverage counts for optional stages and encounters, including unattempted entries. Any recurring death or stall gets its own reproducible case.

### 6. Run full campaigns and harden stream operation

- Use real-time pacing for scored campaigns. Keep accelerated batch runs for development. Support restart after an interrupted broadcast by restoring the emulator and campaign journal together, incrementing the timeline and discarding outstanding actions. Count an operator rescue or rollback in a separate assisted category.
- Exercise game over/continue, changing boss or airship location, order replacement while a jump is committed, duplicated SDK actions, disconnect/reconnect, Jev timeout/rate limit, an unavailable actor, and manual takeover/release. Preserve the boundary between what the player ordered and what the recovery controller did.
- Extend the operator console with fixture selection, overlays, current goal and reason for replanning, recent failed moves, cost, latency and a replay link. Keep the OBS sidebar focused on the verbatim order, actual buttons and outcome. Test game/audio, console and sidebar together during a long run; slow observers must not delay the emulation thread.
- Give the operator a session time and spend budget. Publish both a full-run timeline and a short failure summary. Treat a real Neuro session as a separate validation cohort. Gary provides an immediately repeatable test environment.

**Gate:** First demonstrate one continuous eight-world clear. For release, target at least three unassisted clears in five predeclared campaign starts, each within an initial four-hour active-play budget, with deaths and continues reported. This is an initial stream-readiness gate; estimate reliability from a larger rolling sample. Test save-and-resume and intentionally degraded networking in separate runs.

## Performance testing throughout development

### Decouple actor speed, actor quality and motor latency

Real Neuro may issue orders substantially faster than Gary running Gemini Neon. Her actual timing should be measured once available. Keep three independently configurable clocks: **time from decision opportunity to receipt of the actor’s order**, **time from the observed NES frame to applied controller input**, and **emulated frames consumed by the chosen move**. Also record time until an order is acknowledged and time until the first visible effect. Speaking duration and order latency can differ.

| Experiment | Hold fixed | Vary | Question answered |
|---|---|---|---|
| Fast actor and interruption stress | The same recorded high-quality orders, starting states and motor policy | Deliver orders immediately, at 100 ms, 500 ms, 2 s and 10 s; include back-to-back contradictory orders during a jump | Can the system benefit from fast Neuro and honor a change of mind? |
| Actor quality | The game fixtures, assistance, motor policy and order delivery schedule | Scripted expert orders, a small local actor, Gary/Gemini and eventually real Neuro | Are wording, route choice or grounding causing the difference? Compare quality on recorded scenes, then performance in closed-loop runs. |
| Motor latency | Identical actor/order and tactic chooser | Inject 100/250/500/1000 ms, bursts, out-of-order delivery, timeout and 429 responses; replay the measured live latency distribution | How much notice does each tactic need? Does local execution survive a late decision? |
| Control assistance | Same orders, fixtures and measured network schedule | Fixed moves, feedback-controlled skills, then optional emulator lookahead; compare Jev with the deterministic selector | Which component earns its complexity in actual clears? |
| Full live system | Same rules, starting-condition suite and cost cap | Gary/Gemini + Jev, local actor + Jev, and real Neuro + Jev when available | Do components that pass in isolation still work under natural timing and speech? |

For the **6 GB Blackwell GPU**, use recorded orders and a scripted SDK actor for fast, deterministic testing; both run on CPU. An optional small quantized instruction model behind Gary’s local OpenAI-compatible engine can test imperfect orders, tool calling and recovery. Start with a model that fits alongside the emulator and OBS at a short context. Measure peak VRAM, actor latency, valid-action rate and dropped stream frames before choosing its size. Use Gemini for a stronger semantic comparison and a fast replay of its orders to simulate a quicker actor. A weak local model’s failure to solve a route says little about Neuro’s ceiling. No local training or GPU upgrade is a prerequisite.

When the fast-actor experiments show time to spare, try offering Neuro more tactical choices at meaningful events, such as “upper or lower landing?” Compare this with the higher-level setting using the same hazards and scoring. Keep controller edges on the NES clock in both. Shape messages around meaningful changes and let Neuro replace an order at any time. [Neuro integration guidance](https://github.com/VedalAI/neuro-sdk/blob/main/API/BEST_PRACTICES.md) · [Jev Choice interface](https://docs.typesafe.ai/primitives/choice)

### Scorecard and promotion rules

| Metric | How to measure it |
|---|---|
| Game progress | Report clear fraction and trial count by encounter, stage, world and campaign. Use verified exits, map panels and world transitions. In a maze, track new rooms, exits and repeated loops; horizontal distance can reward the wrong path. |
| Reliability | Deaths by cause, retries, continues, time stuck, repeated rooms, operator interventions, play minutes and lives/items remaining. A timeout stays in the denominator. Distinguish a deliberate risky order from an execution error. |
| Order fidelity | Use paired wishes from identical starts. Score target selection, constraint violations, unsupported-order reporting, false completion and interruption delay. Have a human grade ambiguous/free-form wishes from the order and resulting clip. |
| Timing | Record observation age, actor request/receipt, Jev request/reply, validation, applied frame and first outcome. Report p50/p95/p99 with sample sizes, plus expired/discarded replies, missed launch windows and frame pacing. The current 30-frame cutoff is a baseline to test. The key release invariant is zero old-order inputs newly scheduled after acknowledged cancellation. |
| Cost and throughput | Record actor and Jev calls, billed tokens, cost per active hour and per successful stage, local CPU/VRAM, emulator frame time, audio underruns and OBS dropped frames. Compare periodic polling with event-triggered decisions at equal gameplay quality. |

Split fixtures into development and held-out layouts, hazard phases, approach speeds, suits and order paraphrases. Generate variations through valid controller prefixes so each state is physically reachable. Repeating an identical deterministic save with identical inputs proves reproducibility; report it once for skill accuracy. Keep a frozen suite and a rotating holdout. Pair baseline and candidate on the same starts, record provider/model versions and hashes, report wins/trials and confidence intervals, and retain failure traces. A promising average cannot hide a newly impossible stage on the required route.

**On each change:** run ROM-free protocol, intent and timing tests in public CI; run the ROM-dependent decoder, shared-executor and replay suite on a machine with the user-supplied ROM. Separate the current mixed test file accordingly. Use mocked providers for these checks. **On milestone builds:** run held-out encounter and world suites, plus a small budgeted live-model sample and a latency-injection matrix. **Before release:** perform real-time, full-stack campaign runs with OBS and the intended actor when available. Group failures by observation, grounding, route selection, tactic, execution, network timing or game-state recovery. Fix the category that costs the most campaign attempts, then rerun the paired scenarios.

### What to optimize once a campaign is possible

Use the traces to estimate where a run loses the most lives or time. A frequent obstacle with a moderate failure rate can matter more than an impressive rare boss fight. For the worst obstacle, replay the same approaches through three alternatives: the current controller, the best outcome among its available moves under bounded simulation, and a human demonstration. If the best candidate fails too, expand the moves or improve geometry. If a candidate succeeds but Jev repeatedly rejects it, test clearer descriptions or a small local ranker trained on successful and failed attempts. Keep demonstration and evaluation rooms separate. Adopt a learned ranker only if it beats the simpler selector on held-out play under the same frame budget. Data collection, geometric search and initial ranking experiments can all run on CPU.

Give the high-level actor equally useful feedback. Compare two routes to the same castle by lives spent, items gained, minutes and eventual world-clear rate. Offer Neuro the estimated tradeoff and retain the route she chose. After repeated deaths, tell her which tactic failed and what genuinely different options remain. Judge the usefulness of that feedback by whether her next order changes the outcome in paired trials.


## Original spike implementation batch

1. **Unify the executor and capture traces.** Deliver one headless command that can run the same decision, timing gate and button sequence as live play, then explain the first divergent frame.
2. **Package the first five fixtures.** Title-to-map, map-to-1-1, approach the first Goomba, cross a gap, and collect the goal card/return to the map. Add opposing orders and a mid-jump replacement to the Goomba/gap cases.
3. **Add the first comparison report.** Run current rehearsal, live Jev with a fixed order, and replayed Jev decisions under controlled delay. Record results for starts the controller has not been tuned on. Time the actor separately.
4. **Use that report to choose the next change.** If takeoff is late, improve the scheduler or local move. If a safe landing never appears among the choices, fix perception or candidate generation. If the choices are good and the wrong one wins, work on Jev’s state and prompt. If the action succeeds but the next instruction is nonsense, fix the outcome that Neuro received.

The first demo worth recording is a cold boot into 1-1, a mid-level change of mind, a verified clear, and an informed next choice on the map. It exercises the whole integration and produces evidence for what to build next.
