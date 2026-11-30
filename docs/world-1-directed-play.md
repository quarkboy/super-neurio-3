# Neuro directs Mario through World 1

Neuro chooses each individual maneuver. Crossing a pipe, jumping from A23 to B43, hitting a block and collecting the item it releases are separate decisions. A deterministic motor turns one order into NES input. A poorly timed jump can cost Mario a life. Build the first demo around a Goomba and opposing orders, then put a pipe, a plant and a power-up block within reach so the demo requires consecutive choices.

The 1-4 scripting study gives us both a reason to change approaches and a regression fixture. GLM reached frame 2,456 and exhausted 120 rewinds. Starting on the same descending platform, it saved on the far static ledge in two of two short trials with deck geometry and zero of two without it. Describing what the platform is doing helped. The new experiment asks whether a motor can reliably perform the crossing once Neuro names the destination. Neither GLM's relative strength versus Neuro nor Neuro's response latency has been measured here. [1-4 study](experiments/glm-autoscroll.md)

The first playable increment is the 1-1 pipe and plant encounter. It includes human controls, Gary's actual SDK orders, matched native replays and a reaction-delay regression. [Run and measurements](experiments/directed-pipe.md)

The stomp-or-spare motor passed Step 1 on 20/20 matched starts. Gary issued the opposing orders from the same entrance, and both native outcomes are available in a synchronized replay. [Goomba experiment and controls](experiments/directed-goomba.md)

Step 2a passed on 20/20 static pairs and 10/10 moving-platform pairs. Gary boarded a drifting 1-4 deck, received the sinking notification, and chose a stationary landing from the updated menu. [Landing experiment, controls and replays](experiments/directed-landings.md)

The full-course prototype builds the room graphs before Gary plays, checks the next landing from candidate endpoints, and measures independent attempts across all nine World 1 encounters. [Full-level motor, trial conditions and replays](experiments/world1-course-motor.md)

## Use the existing disassembly

The local ROM's payload matches the adapter's expected hash. Captain Southbird's annotated 6502 disassembly targets this exact US PRG1 revision. Its author reports that NESASM reproduces the original bytes. First pin a source revision and assembler, build locally, and compare PRG and CHR separately with the user's ROM. Record the hashes, tool version and bank/address mapping. That local rebuild comparison is a milestone. Keep ROMs, generated graphics, save states and reconstructed binaries local. [Upstream build description](https://github.com/captainsouthbird/smb3#readme) · [Local ROM identification](../service/rom.ts)

Build a small reference table alongside the SMB3 adapter. For each fact, record the upstream symbol or routine, its units, when in the frame it is valid, and a trace that verifies it. Start with controller latches, fractional position and velocity, jump and stomp contact, platform carry and camera push. Then cover tileset-specific collision, room loading, spawn slots, boss phases and map rewards as the tests need them. A vertical velocity of zero in Mario's own field can coincide with his feet moving downward on a sinking deck.

Use the original game in TetaNES as the movement oracle. Translate a routine into Rust or TypeScript when decoding a stage or generating candidate moves needs it, and compare its predictions against the ROM frame by frame. If emulator rollouts exceed the live budget, profile them and translate the expensive movement subset first. A whole-game C or Rust reconstruction is a possible separate deliverable. The Goomba experiment can settle the architectural question much earlier.

## The interface Neuro gets

Example observation and orders, with illustrative IDs:

```text
You're on A23. The pipe is ahead. Its Piranha Plant P2 is rising.
B43, just beyond the pipe, is a wooden platform that sinks when you land on it.
Q4 is a fresh power-up block above you. Goomba G7 is approaching from behind.

“Stomp the Goomba.”                  stomp(G7)
“Leave it alive and get past it.”    pass(G7, keep_alive=true)
“Jump from here to the upper ledge.” land_on(B43)
“Jump the pipe now.”                cross(pipe, start=now)
“Jump the pipe avoiding the plant.” cross(pipe, avoid=P2, start=now)
“Wait until the plant retracts.”    wait_for(retracted(P2), limit=60 frames)
“Hit that power-up block.”          bump(Q4)
```

Expose one-hop actions with a target, optional avoidance constraint and timing. Accept structured SDK calls or unambiguous names such as “the approaching Goomba.” A short run-up, button hold and airborne steering belong to one jump. On its landing, ask again. A stomp can return control at the bounce, while Mario is still airborne. Bumping a block returns the observed hit and any spawned object as a new target. “Finish the course” describes the objective; each movement still needs its own decision. Walking off an edge, waiting on a sinking deck and taking an exposed jump are legitimate choices.

Give Neuro the knowledge of a player familiar with the sprites. Name recognizable objects and their behavior on first sight, then report changes concisely: “B43 sinks on contact,” “B43 is carrying you down,” “P2 is retracting,” or “Q4 has been used.” Distinguish a falling wooden deck from a donut lift with a shake phase and from a permanently fixed ledge. When a block's contents are concealed, describe its visible kind and identify the item when it emerges. Keep the annotated map as an optional spatial reference.

Use stable room-local IDs for surfaces and generation IDs for actors. Moving a platform or scrolling the camera preserves its identity. Reusing an enemy slot creates a new identity. A scene carries a revision, the active order and its latest result. Recheck the target when an answer arrives. A valid replacement takes over at the earliest physically possible point. Report an expired target, ambiguous reference, lost power-up or unavoidable landing explicitly. Keep one outstanding SDK decision at a time.

## Precompute one-move connections

1. **Extract places to stand.** Decode each room into collision surfaces. Give continuous surfaces stable IDs and split their usable ranges at takeoff edges, overhead obstructions and block-alignment points. Represent moving supports in deck-local coordinates. Preserve the contributing tiles so two adjacent ledges can split or merge after a change.
2. **Build a sparse directed graph offline.** From each standing range, enumerate *every candidate destination within a conservative one-move movement envelope*, including the same surface. Also enumerate reachable block undersides as interaction targets. Test run-ups, launch positions, jump heights, braking and directions in private emulator rollouts. Keep multiple useful trajectories to a destination, such as a low arc and a high arc. Store controller recipes, launch and landing ranges, duration, swept clearance, Mario form and incoming-speed requirements. Report verified, physically excluded and unresolved cases separately. A failed finite search is inconclusive. Check coverage against denser brute-force sweeps in small fixtures before scaling to all World 1 rooms.
3. **Bind the move to the current frame.** Filter by actual speed, subpixel position, held buttons and camera limits. Bind moving actors and platforms to their current phase. Use live rollouts to distinguish physical execution from hazard exposure. A plain “jump now” takes the ordinary immediate arc even if a plant is rising. An explicit “avoid P2” lets the motor choose a different immediate arc within that jump. If it cannot meet the constraint, report that promptly. Waiting for an opening, choosing another landing or making a second jump requires Neuro's authorization. Keep risky executable moves available; a contact forecast never vetoes a plain order.
4. **Repair changed geometry locally.** Index both successful edges and potential connections by the tiles in their takeoff, sweep, clearance and landing regions. When the game confirms a brick broke, update standable ranges immediately, invalidate affected moves and rerun the candidate search around the changed tiles. Also discover newly opened arcs through formerly solid space and remove the old top as a landing. A used block can retain its support while losing its bump reward. A bump that leaves a brick intact has different consequences from a break. Recheck affected in-flight orders against the new geometry and report lost targets. Compare incremental results with a fresh room rebuild after single and adjacent changes.
5. **Execute exactly one move.** Apply its inputs to the authoritative host, checking actual contact and motion on each frame. Allow corrections within the chosen maneuver. Log damage, missed targets, unintended landings and death as observed. A private rollout can be discarded freely; a bad decision in the scored game stands. The next action belongs to Neuro.

## Urgent notifications and reaction time

Run a short threat forecast on the emulator clock using Mario's current committed motion and the visible actors' motion and phases. Check predicted contact with enemies and projectiles, plant emergence during a crossing, and imminent loss of support or camera crush. Report the threat, direction, time estimate and available physical control. An illustrative alert is “G7 closing from behind; likely contact in 28 frames. You're airborne and can still steer.” Send it immediately even during a maneuver. Deduplicate by hazard and encounter, then update on material changes such as reversal, earlier contact or clearance. An approaching enemy several ledges below Mario should stay in ordinary scene information.

Treat 0.5 seconds as an experimental **response budget** (about 30 NES frames). The warning needs to precede the **last frame when an effective response can start** by that much where the threat is observable early enough; contact time alone can overstate the opportunity. Measure first visibility, warning dispatch, receipt of the replacement order, first changed input and actual contact. Count genuinely late reveals separately. One outstanding SDK decision can receive urgent context; use decision revisions so a superseded reply cannot override a newer order. An interruption can release buttons or steer in the air. A fresh ground jump still requires footing.

Start with a paused decision mode to measure choice quality. For the live gate, the game clock runs while Neuro thinks. Finish the committed maneuver unless replaced; at its boundary release the inputs pending the next order. Momentum, gravity, scrolling and enemies continue. A late or ignored warning can kill Mario. Test the same encounters with injected delays of 0, 15, 30 and 60 frames, plus Gary's measured end-to-end delays. Track advance notice, missed hazards, false alerts, survival and deaths under each delay. Report paused and live results separately.

The neighboring project already separates an SDK order from its real-time motor, uses a restricted planning view, and checks candidate jumps in simulation. Borrow that division of labor. Mario needs a time-dependent answer to “can I land there **from here, now**?” even for an edge that exists in the static graph. For the primary benchmark, Neuro sees visible or previously discovered targets. The motor may inspect ROM geometry and run private movement forecasts. Label that assistance in the recording. [Evil BOOM SDK](../../evil-boom/docs/NEURO.md) · [Jump checks](../../evil-boom/native/src/navigator/jumps.rs) · [Route search](../../evil-boom/native/src/nav/path.rs)

## Smoke tests and gates

These are proposed pass criteria. Freeze the starts, perturbations, deadlines and scoring rules before evaluating a build. Use separate development and held-out starts. For each opposing-order pair, establish independently that both outcomes are physically possible. Keep impossible starts in a separate set to test honest failure reporting.

| Step | Playable demonstration | Gate to move on |
|---|---|---|
| 0. Verify the oracle | Run identical button masks from a private fork and the authoritative host. Include a held A button, subpixel motion, a moving deck and a room transition. Existing session restore already handles an input-latch caveat. | Match RAM, cartridge state, pixels and contact events across the tested horizons. Planning leaves the authoritative frame and controller untouched. Measure candidates per second and p95 planning time on this machine. |
| 1. Stomp or spare | Use the first 1-1 Goomba. Vary starting speed, distance, facing and enemy phase. Send explicit orders directly to the motor first. | At least 18/20 held-out starts satisfy **both** opposing orders from the same state. Require target-specific stomp or live bypass, downstream survival and a timeout. Compare with always-stomp and run-and-jump baselines. Publish a side-by-side replay from one start. |
| 2a. Choose a landing | Offer two reachable ledges. Swap their IDs and prompt order. Repeat on the recorded 1-4 falling deck at course frame 2,287 and other phases. Label deck behavior before boarding and announce when it starts sinking. | At least 18/20 static pairs and 8/10 moving pairs land on the requested surface. A wait on the sinking deck runs for exactly the requested duration or until death. No automatic escape jump. |
| 2b. Plant and urgent interrupt | Use a native pipe encounter with a live Piranha Plant. From one identical Small Mario start, compare an exposed immediate jump, an explicitly avoiding jump, and a wait followed by a separately authorized jump. Include a threat behind Mario and a harmless enemy on another elevation. | Find a native fixture where the exposed jump really kills Mario and at least one alternative succeeds. Verify both outcomes with ordinary NES input. On 20 held-out, early-observable threat starts, target at least 18 warnings in time for a 30-frame reply, at most one false urgent alert on 20 harmless controls, and zero uncommanded evasions. |
| 2c. Change a block | Hit a power-up block from below, then separately choose to collect or leave its item. Bump a brick while Small and break it in a form that can. Exercise a newly opened jump and a vanished landing. | Native block, item and footing evidence agrees with the results. After each edit the locally repaired connections match a full rebuild at the same search budget. Unrelated connections retain their IDs and cached recipes. |
| 3. Put Gary in the loop | Give a Gary stand-in the scene one maneuver at a time. Allow a replacement in midair. Include a stale reply and a deliberately ignored warning. | At least 9/10 feasible opposing-order pairs produce both outcomes end to end in paused mode. Repeat at the four frame-delay settings and with real SDK latency. Score motor fidelity, choice quality and survival separately. |
| 4. Chain rooms and courses | Clear 1-1 and transfer to 1-2 and 1-3. Reserve an unfamiliar room or entrance until the motor is frozen. | At least 8/10 clean entrances per course reach a goal card and the correct cleared map panel. Show a deliberate optional detour under one order and a bypass under another. Log any course-specific rule. |
| 5. Cover World 1 | Add the remaining numbered courses, fortress, roaming Hammer Bro and airship as isolated encounters. | Each row below has native completion evidence and at least 8/10 held-out entrance trials under a declared budget. Keep deaths, retries and interventions in the results. |
| 6. Play one continuous world | Start at power-on. Neuro chooses accessible map destinations and each course maneuver on one continuous campaign timeline. Allow ordinary deaths, earned items and continues. | First milestone: one recorded all-clear. Reliability target: 8/10 fresh campaigns within a predeclared wall-time and continue budget. Verify playable World 2. Audit every jump, block hit and boss attack against an order. Label the decision-clock mode on every run. |

## World 1 coverage

| Encounters | What the controller must demonstrate |
|---|---|
| 1-1, 1-2, 1-3 | Stomps and live bypasses, blocks and pickups, pipes and alternate elevations, enemy/projectile avoidance. Independent card and panel checks on each stage. |
| 1-4 | Time movement relative to the camera. Board, ride and leave moving decks. Recover when a landing window closes. Require the actual course card and panel. |
| 1-5 and 1-6 | Inspect each room's tileset, friction, geometry and actors at its native entrance. Exercise the distinct movement cases observed there. Clear each course with the shared planner and verify both panels. |
| Fortress | Choose doors and traverse room transitions, survive hazards, direct the attack on Boom Boom, collect the orb and verify the ruined fortress on the map. |
| Roaming Hammer Bro | Find the live encounter on the map, enter it, avoid thrown hammers, defeat the opponent and collect the chest. Verify map-object removal and inventory gain. |
| Castle and airship | Enter through the castle, advance the king's dialogue, survive scrolling and projectiles, defeat Larry and recover the wand. Continue through the restoration sequence into playable World 2. |

Define “all World 1” for the scored platforming run as all six numbered stages, the fortress, the roaming encounter and the airship on one timeline. Log Toad Houses and map minigames separately as optional map activities; give Neuro the choice to visit them. A whistle or early departure cannot satisfy coverage. Existing isolated fixtures may place Mario at a map tile for development. The campaign reaches each encounter by controller input.

## What to build first

Reuse the native host and controller, SMB3 adapter, fixture and outcome readers, SDK bridge and replay viewer. The mushroom fork already supplies a matched-order test pattern. Add a room/actor target registry, a private rollout API, a bounded maneuver search and an order executor. Keep the evaluator independent of the executor's success message. The first deliverable is a two-button demo, **Stomp G7** and **Spare G7**, with the same starting state, native outcome evidence and uninterrupted playback of each choice. Gate the level-wide planner on that result. [Controller](../src/controller.rs) · [Adapter](../service/smb3.ts) · [Fixture evidence](../scripts/fixtures.ts) · [World 1 checks](../scripts/world1-courses.ts) · [Mushroom fork](experiments/mushroom-fork.md)

For every trial log the scene Neuro received, the actual order and target, feasibility forecast, planning time, controller inputs, interventions, native outcome and real elapsed time. The streamer sidebar shows **what Neuro asked**, **what Mario is doing** and **what happened**. A replay should make it possible to distinguish a misunderstood order, a bad reachability prediction, a missed input window and a successful move that served the wrong target.
