# Does a higher-level order change how Mario plays?

Gary changed a reproducible failure into a successful crossing in World 1-2. That effect transferred to the first obstacle of two attempts from the entrance. All six full-course attempts ended before the goal. In the shorter tests, Jev still trailed a small objective-aware controller.

## Two orders from one emulator snapshot

Mario was running uphill at X=277. The dedicated Mario Gary instance used `google/gemini-4-neon` and sent a free-form `give_order` through the game's SDK bridge in response to each audience brief. The benchmark passed the accepted text verbatim to `jev-1.14.0`. Each branch ran for 126 frames.

| Audience brief | Gary's order | NES outcome |
| --- | --- | --- |
| Scout beyond the hill, reaching X=425 alive | “Push up over this hill and keep heading right—let's see what's hiding on the other side, and stay alive!” | Reached X=523 alive |
| Wait at X=300 for a photo | “Move a little to the right to the photo spot at X=300, then stop and hold still there for the camera!” | Ended at X=312 alive, inside X=284–316 for every one of the final 24 frames |

The operator supplied the audience intentions. Gary supplied the orders. This pair demonstrates that the same motor model can deliver two incompatible outcomes. It is one pair.

## Can Gary recover a failed order?

We replayed six motor decisions from a failed scouting trial, verified that the resulting observation matched the recorded one, and forked the emulator at X=338. Gary received the original mission, the current textual scene and the last few measured movements. It issued “You're blocked! Jump up and over the obstacle ahead, then keep heading right past the hill to reach X=425.”

| Order or controller | Crossed X=425 alive | Final X |
| --- | ---: | --- |
| Original scouting order, Jev | 0/5 | 339 on every attempt |
| Gary's recovery order, Jev | 5/5 | 561–570 |
| Always right with repeated full jumps | 1/1 | 561 |

We alternated which wording ran first. Starting RAM, cartridge RAM, rendered frame, previous movement, available controls and turn length matched. These are repeated model calls from **one** emulated state. Gary authored the correction once and we reused it in all five retries. Its earlier Mario session and the scouting/photo experiments were in its context. No emulator screenshot was sent to either provider.

## Can Jev choose useful moves across starts?

Four objectives were scored independently of model text. The Goomba had to enter squashed state in its original slot, or remain alive as Mario passed it by at least 20 pixels without stomping it during the trial. In 1-2 the scouting threshold was X=425, and the photo required staying within 16 pixels of X=300 for the final 24 frames. Every objective required surviving to frame 126. NES snapshots were sampled at most three frames apart and on every frame of the photo scoring interval.

Jev had seven turns of 18 frames with the emulator paused for inference. The 12 stable controls combine left, neutral or right with no jump, short jumps, full jumps or delayed full jumps. Each task used three approach timings. The first suite used 40/56/72 frames of approach in 1-1 and 120/144/168 in 1-2. We then tested a second suite at 48/64/76 and 128/152/176. These timings sample two encounters, not six independent levels.

| Controller and trial set | Stomp | Spare and pass | Scout | Wait for photo | Total |
| --- | ---: | ---: | ---: | ---: | ---: |
| Jev, separate direction and jump questions, first set | 0/3 | 0/3 | 1/3 | 1/3 | 2/12 |
| Same Jev format, fresh starts | 1/3 | 0/3 | 0/3 | 0/3 | 1/12 |
| Jev, one combined move, same fresh starts | 1/3 | 1/3 | 3/3 | 1/3 | 6/12 |
| Replay the combined model's same-job choices from the next starting offset | 0/3 | 1/3 | 3/3 | 1/3 | 5/12 |
| Always run right, fresh starts | 0/3 | 0/3 | 0/3 | 0/3 | 0/12 |
| Always run right with full jumps, fresh starts | 0/3 | 1/3 | 3/3 | 0/3 | 4/12 |
| Objective-aware hand-written controller, fresh starts | 0/3 | 3/3 | 3/3 | 3/3 | 9/12 |

The combined format uses the existing single-question instructions and descriptions. The scorer, state, cadence and physical moves match. Both the question grouping and its wording changed. Each format got one live model run per cell. Cross-start playback uses no fresh inference and releases the pad if the source trace ended early. The scripted controller uses distance for the Goomba, repeated jumps for scouting, and position and velocity for the photo. It gets the objective identifier directly. It is a motor-control benchmark, with no language interpretation cost.

## Prospective full World 1-2 attempts

The experiment entered the numbered 2 panel through ordinary NES input after clearing 1-1. Each policy started at the playable 1-2 entrance with either zero or 24 idle frames added. The shared mission was “Clear World 1-2 and stay alive.” Jev used separate direction/jump questions at 36-frame intervals. The Gary condition automatically requested a new order when four successive X positions spanned less than eight pixels. There was a six-turn cooldown and a maximum of two consultations. No one intervened during play. Attempts ended on death, 360 frames without eight pixels of new progress, verified card and map completion, or a 2,700-frame cap.

| Controller | Zero-frame offset | 24-frame offset | Clears |
| --- | --- | --- | ---: |
| Always right with full jumps | Died at X=630 | Died at X=630 | 0/2 |
| Jev alone | Stalled at X=339 | Stalled at X=339 | 0/2 |
| Gary on stalls, Jev at the controls | Passed the hill, died at X=630 | Passed the hill, died at X=633 | 0/2 |

Gary generated a fresh order during each coached run. The terminal image shows a narrow break in the ground beside an overhead pipe. The recorded 1-2 observation includes the local tile grid. The higher-level floor-gap description in the current decoder applies only to the plains tileset. A useful next test is to measure recognition of landable edges and empty support on multiple tilesets, then freeze the representation and score withheld crossings against repeated jumping and cross-start action playback.

## Reproduction

The examples assume the built native host, the local PRG1 ROM, and the existing ignored environment file. Use new output directories to retain independent provider samples. Template commands below use the same destination names as the recorded experiment. Each benchmark writes its own isolated checkpoint directory.

```sh
node --env-file=.env scripts/encounter-bench.ts run/encounter-v1
node --env-file=.env scripts/encounter-bench.ts run/encounter-fresh --fresh
node --env-file=.env scripts/encounter-bench.ts run/encounter-joint --fresh --joint

node --env-file=.env scripts/gary-encounter-orders.ts run/encounter-v1/1-2_144_scout_right_release.json run/encounter-v1/gary-orders.json
node --env-file=.env scripts/encounter-bench.ts run/encounter-gary run/encounter-v1/gary-orders.json

node --env-file=.env scripts/gary-encounter-orders.ts run/encounter-v1/1-2_120_scout_jev.json run/encounter-v1/recovery.json --recovery
node --env-file=.env scripts/encounter-bench.ts run/encounter-recovery run/encounter-v1/recovery.json run/encounter-v1/1-2_120_scout_jev.json --recovery

node --env-file=.env scripts/second-course.ts run/encounter-course
node scripts/publish-encounters.ts run/watch-1-1/encounters run/encounter-recovery run/encounter-course run/encounter-gary run/encounter-v1 run/encounter-fresh run/encounter-joint
```

Gary's MCP and SDK WebSocket share the dedicated loopback endpoint configured in `NEURO_SDK_WS_URL`. The script checks that Gary has no other connected game. The recovery command expects an unsuccessful scout run. A fresh live rerun can succeed there, in which case use the original recorded failure or identify and report a different failed trial. Per-run JSON contains orders, observations, choices and scores. The comparison viewer pairs sampled native NES frames on the same emulated clock and exposes every motor decision. All game recordings and save states live under the ignored `run/` directory.

