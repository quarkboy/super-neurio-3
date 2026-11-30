# Does Neuro's order change what Mario does with a mushroom?

Subsequent experiments tested earlier requests during real-time play, wall crossings and an unseen World 2 encounter. [Follow-up measurements and replays](footing-and-walls.md)

From the same World 1-1 snapshot, Mario collected an exposed Super Mushroom and reached the next landmark under one order, and reached the same landmark as small Mario under the opposite order. Jev fulfilled both wishes in 10/10 matched pairs with frame stepping and 9/10 at normal speed. Initial transfer to different rooms was substantially worse.

Run `npm run mushroom` for the short demonstration. It prints the words, chosen maneuver, independent RAM verdict and local comparison link. It requires the built native host, local US PRG1 ROM and configured TypeSafe key. The experimental controller is available through the benchmark runners. The normal console continues to use its existing policies.

The local viewer starts both recordings at the same game state. Press Play or drag the common frame slider to compare Mario's form, the active order and the selected maneuver. [Watch Gary's opposing orders in 1-1](http://localhost:8791/mushrooms/?group=mush-gary&a=76_collect_gary&b=76_skip_gary) · [Watch Gary reverse the order before and after pickup](http://localhost:8791/mushrooms/?group=mush-gary-changes&a=76_collect_gary_before&b=76_collect_gary_after) · [Watch the earlier fork in the fortress](http://localhost:8791/mushrooms/?group=mush-fort-early-r2&a=31_collect_jev&b=31_skip_jev)

## What counts as a success

The setup hits the upper item block in 1-1 with ordinary controller inputs. The fork starts with small Mario and a live Super Mushroom. Both arms restore identical CPU RAM, cartridge RAM and rendered pixels. The chooser receives the order, Mario's form and velocity, and the item's relative position and speed. It receives the same two choices in both branches. Option order rotates across starts. There are no stage names, landmark coordinates, counterfactual outcomes or suggested actions in the request.

The local executor steers toward a moving target or continues right. Target identity is bound to the initial live slot. The scorer independently checks the original object's retirement following close contact, small-to-Super growth within three frames, life count and movement across the same downstream landmark. Collection requires Mario to arrive Super and alive. Skipping requires arrival alive with no intervening growth. Death or the 320-frame deadline fails the job. Crossing is the end of the trial; survival beyond the landmark is a separate test. The scorer rejects disappearance alone, a recycled slot, unrelated growth, death and pickup without a finish. The disassembly identifies the Super Mushroom as object $0D. [SMB3 RAM and object symbols](https://github.com/captainsouthbird/smb3/blob/master/smb3.asm)

## First fork, order changes and latency

Ten reserved item phases were tested with ten pairs of free-form orders. On every start both forced branches proved feasible. Always pursuing and always continuing each passed 0/10 **pairs**. The keyword baseline passed 6/10 and Jev passed 10/10. These timings vary the item moving toward and away from Mario in one layout. They are not ten different levels.

Gary/Gemini issued two original SDK orders from one matched start. Jev selected pursuit for its power-up order and continued for its stay-small order; both outcomes passed. In two additional frame-stepped runs Gary issued a replacement through the SDK: before contact it told Mario to leave the mushroom; after pickup it acknowledged that Mario had already grown and told him to continue. Both reached the landmark, and the irreversible pickup remained in the record.

The native headless host also played on its real-time NES clock while Jev answered. The unchanged 1-1 order list scored 9/10 paired starts (9/10 collection, 10/10 bypass). Provider responses on the 20 runs had a median of 180 ms and a 95th percentile of 637 ms. One response took 1,644 ms and the pickup window closed. At one checkpoint both orders succeeded under each additional delay of 100, 250 and 500 ms. Those six trials replayed Gary's words. Three separate live replacement trials replayed the orders before pickup, after pickup, and while a purposely delayed old selection was still in flight. The old selection arrived at frame 38 after replacement at frame 2 and was discarded. The runner checks native acknowledgements for stale-generation inputs.

## Transfer and failure attribution

Every entry uses ten pairs. A pair passes only when both arms deliver their requested outcome. The keyword and constant policies use the same motor as Jev within each batch.

| Room and condition | Collect and finish | Skip and finish | Both wishes | Deaths across both arms |
| --- | ---: | ---: | ---: | ---: |
| 1-2, first look with the original motor | 5/10 | 5/10 | 0/10 | 0 |
| 1-2, yield to an item travelling ahead on the route | 5/10 | 10/10 | 5/10 | 0 |
| World 1 fortress, first look after the yield change | 3/10 | 10/10 | 3/10 | 7 |
| Fortress, brake at the edge when returning from a leftward detour | 5/10 | 10/10 | 5/10 | 0 |
| Fortress, ten new signed approach speeds with that motor | 6/10 | 10/10 | 6/10 | 0 |
| 1-2, decision offered 30 frames earlier during emergence | 10/10 | 9/10 | 9/10 | 0 |
| Fortress, decision offered 30 frames earlier during emergence | 10/10 | 10/10 | 10/10 | 0 |
| 1-4 autoscroller, first look with early decisions, detour brake and varied approach speeds | 5/10 | 3/10 | 3/10 | 10 |

At each trial's end we also count a lost target when the original object has retired without a verified pickup. In the ten late fortress pursuits this happened five times with the detour brake, and four times in the varied-speed set. In the five failed late 1-2 pursuits Mario crossed the landmark with the target still active. Those are missed collections with a different cause. Neither early-window set lost a target on a collect order.

The original 1-2 motor overtook a mushroom the player wanted to leave. Yielding repaired the bypass. In the fortress, some late pursuits collected the item on the edge of a platform, then momentum carried Mario into lava. Two of those failures had a verified counterfactual: reversing direction just before contact could preserve the pickup *and* survive. The local return brake recovered both. A symmetric brake also interfered with onward travel in 1-2 (3/10 pairs and two deaths); restricting it to turning back from a detour restored 5/10 and zero deaths there. At five later starts per room, a bounded offline search found no successful reference amongst the tested schedules. Their feasibility remains unresolved and they remain in the denominators.

The early and late windows answer different questions. A standing wish can be acted on as an item emerges. A newly issued wish may arrive much later. Earlier requests improved the former without resolving the latter. The first fortress early-window batch had a provider connection timeout before its first Jev result. The table reports the complete fresh retry; the timeout is an additional infrastructure failure. Only the initial room visits are first-look transfer measurements for their respective controller versions.

For fixture acquisition we also played an offline reference route from the 1-2 entrance, crossed the upper surface of the pipe, collected the second card, returned to the controllable map with the 1-2 panel cleared, and entered later panels normally. That route is separate from Jev's scored gameplay. Its button sequence is available only to fixture setup. [Reference route and checks](../../scripts/world1-reference.ts)

### Held-out 1-4 autoscroller

From the 1-4 entrance the fixture crosses the scrolling platforms, drops to the lower ledge and hits the item brick from below. We froze the two options, prompts and motors from the preceding rooms. The ten requests used the fortress emergence timings with alternating signed approach speeds. Each pair restores the same snapshot, starts with the original item active and has the same downstream landmark at X=991.

Jev selected the intended maneuver on 20/20 orders. It fulfilled both wishes on three starts. The keyword policy passed one pair and each constant passed zero. Both arms died on the five left-moving starts. With positive velocity, all five pursuits succeeded, but two bypasses accidentally collected. There were zero original targets lost without pickup before the trial ended. The measured 3/10 is below the step 8 gate of 8/10. [Watch a successful pair](http://localhost:8791/mushrooms/?group=mush-sky-first&a=34_collect_jev&b=34_skip_jev) · [Watch an accidental pickup](http://localhost:8791/mushrooms/?group=mush-sky-first&a=52_collect_jev&b=52_skip_jev) · [Watch both orders fail from a left-moving start](http://localhost:8791/mushrooms/?group=mush-sky-first&a=31_collect_jev&b=31_skip_jev)

All five negative-speed starts were already airborne and descending at the request frame (vertical velocity +0.94 to +3.13 px/frame). A bounded offline check tried 12 short button patterns before handing back to each ground motor. None got Mario to the landmark from those snapshots. On the two accidental pickups, Mario was still grounded. Holding run, right and jump for 20 frames before resuming the bypass succeeded on both. These are reference inputs for diagnosing the missed windows. The first-look score stands.

The next controller experiment should measure whether Mario still has support under his feet when the choice is offered, and whether a sideways jump is reachable in time. Keep the five falling starts as late-order failures, test the same ledge from before takeoff, and reserve a new room for the next scored transfer.

## Reproduction

Use `--references-only` with the frame-stepped runner to exercise the two motors without any model calls. With the final detour brake enabled, all 40 forced episodes in 1-1 and all 40 in the fortress reproduced the earlier recorded endpoint X, duration, pickup/bypass verdict, death flag, target retirement and landmark result.

Use new output directories for independent samples. Commands below use the run labels from the experiment. The raw ROM, local snapshots and recordings stay in ignored directories.

```sh
npm run mushroom
node --env-file=.env scripts/mushroom-bench.ts run/mush-fork
node --env-file=.env scripts/mushroom-bench.ts run/mush-gary --gary
node --env-file=.env scripts/mushroom-bench.ts run/mush-gary-changes --changes
node --env-file=.env scripts/mushroom-live.ts run/mush-live run/mush-fork run/mush-gary
node --env-file=.env scripts/mushroom-bench.ts run/mush-transfer --transfer --straight
node --env-file=.env scripts/mushroom-bench.ts run/mush-transfer-yield --transfer
node --env-file=.env scripts/mushroom-bench.ts run/mush-fortress --fortress
node --env-file=.env scripts/mushroom-bench.ts run/mush-fort-brake --fortress --edge-brake
node --env-file=.env scripts/mushroom-bench.ts run/mush-fort-moving --fortress --edge-brake --moving-starts
node --env-file=.env scripts/mushroom-bench.ts run/mush-hill-early --transfer --edge-brake --on-emergence
node --env-file=.env scripts/mushroom-bench.ts run/mush-fort-early --fortress --edge-brake --on-emergence
node --env-file=.env scripts/mushroom-bench.ts run/mush-sky-first --sky --edge-brake --on-emergence --moving-starts
```

The Gary cases need the dedicated local instance with its SDK/MCP endpoint configured. The deterministic scoring tests run with `npm test`. Run the existing `scripts/publish-encounters.ts` with a viewer destination and any completed run directories to compare the native game frames and decision history.

