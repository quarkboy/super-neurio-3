# Super Neurio 3 — project status and plan

Updated November 27, 2026.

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
