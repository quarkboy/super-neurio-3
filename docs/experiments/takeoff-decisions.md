# Jev as a takeoff decision maker

The order was “Cross the gap to the right and land safely on the far bank.” The executor owned direction and jump duration. Jev chose only the timing. All tests ran on the four-tile World 1-1 gap with the emulator paused during inference.

## Which decisions did we give it?

| Interface | Options available every time | Landings |
| --- | --- | ---: |
| Two choices, committed | Jump now, or run for 15 frames and jump | 23/30 |
| Three choices, committed | Jump now, after 6 frames, or after 15 frames | 22/30 |
| Two choices, reassess | Jump now, or run 6 frames and ask again if grounded | 27/30 |

We used ten initial states with three samples per interface and state. All variants used the same start snapshots, mission, and full jump. The only airborne behavior was the deterministic executor holding right through the flight. The model saw grounded status, signed horizontal velocity, distances to the two banks and their relative height. When asked again it also saw the result of its preceding choice. Menu order rotated. The request contained no waypoint, recommended action, elapsed time to a winning takeoff, or simulated outcome.

The ten starts included three forward approaches, two coasting approaches and five braking durations. Each was reached with ordinary controller inputs. A pass required Mario to be airborne over the gap and then grounded alive beyond the far bank, within 144 frames. Only one jump was available per episode. A missed landing and a walk-off both counted as failures.

## What did Jev contribute?

In the two-choice committed test, exactly one option could work on four starts. Jev chose that option in 11/12 attempts. Both options worked on four other starts and neither worked on the remaining two. The maximum possible score for that menu was 24/30.

Always jumping immediately landed 7/10. Waiting exactly 6 frames landed 6/10, waiting 15 landed 5/10, and running without jumping landed 0/10. A rule using the same measurements chose launch when Mario's rightward speed was at least 1.5 pixels per frame and the near bank was within 48 pixels. It landed 8/10 as a one-shot selector and 10/10 when allowed to reassess every six frames. Its thresholds were fixed before the runs.

The reassessing Jev used 92 requests across 30 attempts. On one approach Mario was 38 pixels from the near edge and moving left at 1.3125 pixels/frame. Jev chose six more frames of running seven times. By frame 42 Mario was 19 pixels from the edge and moving right at 1.75 pixels/frame. Jev launched and Mario landed at X=1210. All three retries from that snapshot crossed. None of the three committed takeoff timings could cross from that start.

We replayed each of the 30 Jev takeoff schedules on all nine *other* starting states. That produced **143/270** landings, versus **27/30** on their original states. Replaying every schedule on its own start reproduced all 30 outcomes. These are reused schedules and ten starts at one gap. The comparison measures the value of matching timing to state on this fixture. It does not estimate an independent-trial success rate for other levels.

The experiment changed the observation, movement executor, and decision cadence relative to earlier twelve-choice tests. Only the two- versus three-choice committed comparison keeps those other factors fixed. Six emulated frames are about 100 ms. In a live controller that often needs an answer faster than a hosted request can return, the motor rule can own the takeoff while Jev selects a maneuver farther in advance.

## Reproduce

Use the local PRG1 ROM, built native host, and configured Jev key. Output directories contain score tables, complete request and decision traces, and native frames for the local comparison viewer.

```sh
node --env-file=.env scripts/takeoff-decision.ts run/takeoff-v1
node --env-file=.env scripts/takeoff-decision.ts run/takeoff-three --three-only
node scripts/takeoff-decision.ts run/takeoff-timings --replay-timings run/takeoff-v1
node scripts/publish-encounters.ts run/watch-1-1/takeoff run/takeoff-v1 run/takeoff-three
```

