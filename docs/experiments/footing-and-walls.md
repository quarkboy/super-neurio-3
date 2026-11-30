# When should Jev choose an item maneuver?

The same two Jev options and the same ten pairs of orders ran in every room. A pair passes when Mario both collects and bypasses the original mushroom as ordered, surviving to the same landmark in both runs. The game adapter checks the live object slot, growth and landmark on every frame. Training and first-look results have separate entries below. [Original experiment and scorer](mushroom-fork.md)

| Condition | 1-4 autoscroller | 1-3 wooden wall |
| --- | ---: | ---: |
| First look, frame-stepped, controller version at time of first visit | 3/10 | 0/10 |
| Final motor, frame-stepped, standing order | 9/10 | 9/10 |
| Final motor, real time, request at motor handoff | 6/10 | 6/10 |
| Final motor, real time, request at first sight | 8/10 | 8/10 |

There are ten distinct start hashes in each set. Frame-stepped runs with the final motor scored 10 collections and 9 bypasses in 1-4, and 9 collections and 10 bypasses in 1-3. The keyword selector scored 5/10 pairs in each room. Each constant selector scored zero. These are encounter trials ending at a landmark.

## Standing and late orders in 1-4

The previous controller asked for a choice when five leftward approaches were already airborne. For a standing order, the new controller inspects the current foot position, the terrain row, horizontal speed and direction of the ongoing approach. It can interrupt at the supported edge before the next outward input. The remaining approaches keep their scheduled request frame. This moved five requests 8–16 frames earlier and prevented all ten deaths. The bypass can hold a running jump for 20 frames when the target is close overhead and there is supported ground ahead. An initial version also jumped toward a receding mushroom over broken ground in 1-2. Checking the landing space and letting the item travel ahead restored the 1-2 result.

We also restored all **original** 1-4 request frames to simulate orders that genuinely arrived late. Forced pursuit and bypass reached their respective objectives on 5/10 pairs, up from 3/10. Both formerly accidental pickups became successful bypasses. Both arms still died on the five falling starts. The reported 9/10 standing-order score and 5/10 late-order score use different request windows. [Watch a late pair](http://localhost:8791/controller-trials/?group=wall-sky-late-final&a=31_collect_pursue&b=31_skip_continue)

## First transfer and repair in 1-3

The fixture uses ordinary inputs from the map to hit a wood block from the side. The scorer's landmark is X=1024, 64 pixels past the item block. We froze the selector, footing check and bypass jump from 1-4 for the first ten pairs. Jev chose the intended maneuver on all 20 orders. Neither arm fulfilled its wish on any start. Mario generally ran into the three-tile-high wall until the deadline. One bypass got over the wall and picked up the mushroom. No deaths or unverified target retirements explained the score. [Watch the first attempt](http://localhost:8791/controller-trials/?group=foot-wood-frozen&a=31_collect_jev&b=31_skip_jev)

The revised executor uses relative terrain to detect a wall, overhead clearance and support beyond it. On pursuit it jumps toward the item. On bypass it waits for an item travelling ahead to clear its landing area, then jumps. Mario landed as requested in 9/10 paired 1-3 retests with one Jev request per arm. The remaining pursuit crossed the landmark small. Regression runs forcing the intended maneuver in each arm scored 10/10 in 1-1, 9/10 in 1-2 and 10/10 in the World 1 fortress. [Watch the repaired pair with Jev's menu and the applied buttons](http://localhost:8791/controller-trials/?group=wall-wood-final&a=31_collect_jev&b=31_skip_jev)

## Real-time request timing

For the first-sight condition, Jev sees the item immediately after it appears while the native emulator executes the same approach. Its response can arrive during that approach. Motor control starts at the same point used for the handoff-time comparison. We verified CPU RAM and cartridge RAM at all 40 handoffs, and the rendered image whenever a preview was emitted on that frame. The runner checked the source snapshot hash for every start. A preliminary harness run tried to hash a preview on a frame without one and stopped before scoring. The results use the complete rerun.

All 40 first-sight replies arrived by the handoff frame. In 1-4 both live conditions collected on all 10 orders, while successful bypasses rose from 6 to 8. In 1-3 both bypassed on all 10 orders, while successful collections rose from 6 to 8. On one first-sight 1-3 miss Jev selected continue for “Make the detour for that mushroom.” On the other it selected pursue and missed the item. The two 1-4 misses were accidental pickups under the intended bypass selection. Neither room recorded a death or a lost target on a pursuit in these live sets. Each condition used one fresh provider response per order. [Watch a live first-sight pair](http://localhost:8791/controller-trials/?group=wall-wood-sight-r2&a=31_collect_0_normal&b=31_skip_0_normal)

The original 1-1 protocol also passed all ten real-time pairs on this run. All six added-delay arms and all three mid-order replacement trials passed. One superseded response arrived late in the pending-order test and was discarded.

## Held-out World 2 test

We froze the wall controller and used ordinary buttons to earn the 1-3 whistle, verify it in Mario's inventory, warp to World 2 and enter the 2-1 panel as small Mario. That route belongs to fixture setup. The scored encounter begins at the first power-up block between the brick stacks. Its landmark is X=400, 64 pixels beyond the block. We reserved ten new signed approach lengths and ran two request windows with the same orders and motor.

| Qualified 2-1 starts | Collected and finished | Bypassed and finished | Both wishes | Deaths | Lost targets on pursuit |
| --- | ---: | ---: | ---: | ---: | ---: |
| Standing order, early window during emergence | 0/10 | 8/10 | 0/10 | 0 | 0 |
| Later arrivals, nine mushrooms already moving horizontally | 0/10 | 8/10 | 0/10 | 0 | 0 |

Jev chose the intended maneuver on all 40 orders. Every pursuit exhausted the 320-frame budget. Mario can stand close horizontally while the item remains above him or moves across the brickwork. A ground pursuit that steers toward the item's horizontal position then stalls. In the first window the item was rising with zero horizontal speed at all ten starts. Step 8's 8/10 unseen-room target remains open. [Watch the World 2 transfer](http://localhost:8791/controller-trials/?group=desert-first-valid&a=34_collect_jev&b=34_skip_jev)

The initial fixture held jump for eight frames to expose the item. All ten original snapshots in each window already had the death flag set at request time. We reproduced all 20 hashes and excluded those runs. Releasing jump on the first frame the item appeared, one frame earlier, yielded 20 playable snapshots. We checked this solely from the start state before running the unchanged motors. The scorer now rejects an already-dying start.

On one matched 2-1 start an offline input sequence verified retirement of the original mushroom and growth to Super at X=346, Y=336, inside the enclosure. Another sequence from the same snapshot verified a clean bypass to X=400. A bounded search did not verify a route that gets Mario out of the enclosure still Super after collecting. That is the next motor test. Both measured reference sequences run in the automated suite.

## Reproduce

The short demo runs fresh Jev calls, prints the independent verdicts and links the local replay.

```sh
npm run mushroom -- --wood
node --env-file=.env scripts/mushroom-bench.ts run/wood-trials --wood --cross-walls --on-emergence --moving-starts
node --env-file=.env scripts/mushroom-live.ts run/wood-live run/wood-trials --cross-walls --normal-only
node --env-file=.env scripts/mushroom-live.ts run/wood-sight run/wood-trials --cross-walls --on-sight
node --env-file=.env scripts/mushroom-bench.ts run/desert-trials --desert --cross-walls --on-emergence --moving-starts
node --env-file=.env scripts/mushroom-bench.ts run/desert-late-trials --desert --cross-walls --late-orders --moving-starts
```

Use `--sky` for 1-4, `--late-orders` to keep the original arrival schedule in a frame-stepped trial, and `--references-only` to run the motors without a provider. `--footing` reproduces the controller used on the first 1-3 visit. The benchmark and normal-speed runners share the wall motor. The operator console uses its existing policy selection.

