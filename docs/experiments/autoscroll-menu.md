# Autoscroll menu search

Each run started at the course entrance and executed the director's recommendation at every pause. The tests used the local emulator and the verified-menu path with speculative prefetch disabled. Each replay independently checked the controller inputs through the end card and cleared panel. Menu time covers local preparation and excludes playback, rendering, and model latency.

| Run | Decisions | Game frames | Moves of 4 frames or fewer | Total menu time | Median menu | 90th percentile |
| --- | ---: | ---: | ---: | ---: | ---: | ---: |
| [1-4, previous compact planner](../../run/profile-live-1-4-followups-11KWuP/replay.html) | 191 | 4,492 | 90 | 104.04 s | 506 ms | 759 ms |
| [1-4, revised director](../../run/profile-live-1-4-verified-rtlEc4/replay.html) | 52 | 4,447 | 0 | 35.18 s | 490 ms | 1,300 ms |
| [3-6, revised director](../../run/profile-live-3-6-verified-X5R192/replay.html) | 55 | 4,610 | 0 | 35.12 s | 456 ms | 1,262 ms |

All three runs cleared on their first life. The longer tail on 1-4 matters for real-time play even though Gary would receive 139 fewer prompts.

## Search measures

Count a verified option only when the forecast supports handing control back safely. Count progress in a scrolling room when the objective is reached or when the camera advances over at least 20 executed frames, Mario ends supported, and releasing input forecasts at least 18 frames before harm. The outcome of the whole course remains the check on these local measures.

| Stage | Menus using the compact autoscroll search | First six found a verified move | First six found progress | Searched beyond six | Candidates checked / available |
| --- | ---: | ---: | ---: | ---: | ---: |
| 1-4 | 47 | 45 | 44 | 17 | 478 / 859 |
| 3-6 | 45 | 44 | 44 | 11 | 403 / 822 |

Every fourth decision that used compact search was also sampled in a separate audit. Both search orders received six attempts on the same emulator state. Across 23 sampled states, the new order found 77 progressing options and 93 verified options in 138 attempts. The old fixed order found 54 progressing options and 103 verified options. Both covered 22 of the 23 states with at least one progressing option. The gain was in the number of useful alternatives Gary could choose. [1-4 paired results](../../run/search-order-audit-1-4-jusqGQ/results.json) · [3-6 paired results](../../run/search-order-audit-3-6-FtK88Y/results.json)

At the old 1-4 decision 30, one 120-frame coast covered five of the previous 24-frame waits. From that endpoint the menu offered two tested landings and recommended another coast. Selecting the reverse-steering jump instead landed Mario at the predicted (773, 368) after 65 frames. [Saved-state check](../../run/scroll-coast-wgxQ1L/result.json)

An experimental ordering put an earlier landing prediction into the first six even when its starting state differed. It displaced another maneuver and the resulting run lost its life. The final ordering keeps that landing available for immediate rechecking when the first group falls short. [Failed trial](../../run/profile-live-1-4-verified-AdKSqZ/result.json)
