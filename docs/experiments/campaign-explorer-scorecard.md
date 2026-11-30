# Paused explorer results across all eight worlds

This is the original survey. Subsequent game-order trials have verified all 36 play-course entrances in Worlds 1–3. [Current results and replays](stage-objectives.md#game-order-follow-up)

The explorer cleared **24/107 play-course entrances**, including **23/56 numbered levels**. It traversed **46/46 map-pipe entrances** and earned prizes at **0/49 optional bonus entrances**. Every credited outcome was replayed from its entrance and matched the ending RAM and cartridge hash.

## Results by world

| World | Play courses | Numbered subset | Map pipe directions | Optional bonuses | Original survey clears | Numbered levels still open |
| --- | ---: | ---: | ---: | ---: | ---: | --- |
| 1 | 4/10 | 4/6 | 0/0 | 0/5 | 3/15 | 1-4, 1-6 |
| 2 | 4/12 | 3/5 | 2/2 | 0/6 | 3/20 | 2-2, 2-4 |
| 3 | 4/14 | 4/9 | 6/6 | 0/11 | 3/31 | 3-4, 3-5, 3-6, 3-8, 3-9 |
| 4 | 2/12 | 2/6 | 4/4 | 0/7 | 1/23 | 4-1, 4-2, 4-4, 4-5 |
| 5 | 2/17 | 2/9 | 2/2 | 0/7 | 2/26 | 5-2, 5-3, 5-4, 5-6, 5-7, 5-8, 5-9 |
| 6 | 5/17 | 5/10 | 4/4 | 0/6 | 3/27 | 6-2, 6-3, 6-5, 6-6, 6-7 |
| 7 | 2/14 | 2/9 | 16/16 | 0/7 | 0/37 | 7-1, 7-2, 7-4, 7-5, 7-6, 7-7, 7-9 |
| 8 | 1/11 | 1/2 | 12/12 | 0/0 | 0/23 | 8-2 |

## What each trial measures

Each fixture starts Small Mario with four lives and an empty card tray at a retail US PRG1 entrance. The explorer chooses its own maneuvers using a private emulator for search. The live emulator runs ordinary controller inputs, pauses between decisions and gets one life per attempt. The model and any stored winning route are absent from decision making. The world map selects the starting encounter. The shared treasure ship and N-Spade game appear once, white houses once per eligible world, and roaming enemies at their initial map slots. Conditional bonus objects are placed directly for the test. Their unlock conditions, the Warp Zone selector, multiplayer and a continuous campaign fall outside this score.

The original survey allowed 128 node expansions per target and 384 per stage. Retests use the per-target cap shown below and three times that cap per stage. Live limits were 250 decisions and 24,000 frames. The original and selected trials start with identical game memory. A miss describes the tested explorer, entrance and budget. Reaching a room, touching a card or returning to the source pipe earns no credit.

## Outcomes and diagnostics

| Selected outcome | Play courses | Map pipes | Bonuses |
| --- | ---: | ---: | ---: |
| Cleared | 24 | 46 | 0 |
| No route | 33 | 0 | 0 |
| No target | 44 | 0 | 49 |
| Stage budget | 3 | 0 | 0 |
| Vertical room | 3 | 0 | 0 |

“No target” means the selector offered no reachable supported landmark. “No route” means rehearsal offered no maneuver within its allotted searches. The expansion column counts actual expansions across all targets. “Vertical room” marks the explicit geometry guard. Turns count movements actually executed in the live emulator. Verified rows give the emulator award and ending frame. In missed rows the landmark is the last room objective, and any coordinates in parentheses are the last search’s best rehearsal pose.

The [portable replays](campaign-explorer-replays.json) contain the controller inputs and memory hashes for every credited outcome. Run `npm run campaign:search -- --verify=docs/experiments/campaign-explorer-replays.json` to regenerate their entrances and check them. See the [implementation plan](../campaign-explorer-plan.md) for each failure group.

## World 1

| Entrance | Type | Original | Best observed | Cap | Expansions | Turns | Evidence |
| --- | --- | --- | --- | ---: | ---: | ---: | --- |
| 1-1 | course | Cleared | Cleared | 128 | 82 | 33 | card and cleared panel at frame 1888 |
| 1-2 | course | No route | Cleared | 4800 | 152 | 41 | card and cleared panel at frame 2210 |
| 1-3 | course | Cleared | Cleared | 128 | 33 | 28 | card and cleared panel at frame 1708 |
| 1-4 | course | No route | No route | 512 | 512 | 0 | pipe · best pose (724, 314) |
| 1-5 | course | Cleared | Cleared | 128 | 110 | 37 | card and cleared panel at frame 2288 |
| 1-6 | course | No route | No route | 4800 | 4800 | 0 | goal card · best pose (1697, 372) |
| 1-airship | course | No target | No target | 128 | 118 | 63 | Koopaling |
| 1-fort-1 | course | No route | No route | 128 | 296 | 22 | door · best pose (258, 383) |
| 1-hammerbro-1 | course | No target | No target | 128 | 0 | 0 | Hammer Bro |
| 1-house-1 | bonus | No target | No target | 128 | 0 | 0 | no recognized landmark |
| 1-house-2 | bonus | No target | No target | 128 | 0 | 0 | no recognized landmark |
| 1-n-spade | bonus | No target | No target | 128 | 0 | 0 | no recognized landmark |
| 1-spade-1 | bonus | No target | No target | 128 | 0 | 0 | no recognized landmark |
| 1-treasure-ship | course | No route | No route | 128 | 128 | 0 | pipe · best pose (627, 59) |
| 1-white-house | bonus | No target | No target | 128 | 0 | 0 | no recognized landmark |

## World 2

| Entrance | Type | Original | Best observed | Cap | Expansions | Turns | Evidence |
| --- | --- | --- | --- | ---: | ---: | ---: | --- |
| 2-1 | course | Cleared | Cleared | 128 | 111 | 37 | card and cleared panel at frame 1943 |
| 2-2 | course | No target | No target | 128 | 0 | 0 | no recognized landmark |
| 2-3 | course | Cleared | Cleared | 128 | 59 | 35 | card and cleared panel at frame 2115 |
| 2-4 | course | No target | No target | 128 | 0 | 0 | goal card |
| 2-5 | course | Cleared | Cleared | 128 | 57 | 25 | card and cleared panel at frame 1553 |
| 2-airship | course | No route | No route | 128 | 128 | 0 | pipe · best pose (707, 97) |
| 2-boomerangbro-1 | course | No target | No target | 128 | 0 | 0 | no recognized landmark |
| 2-boomerangbro-2 | course | No target | No target | 128 | 0 | 0 | Hammer Bro |
| 2-firebro-3 | course | No target | No target | 128 | 0 | 0 | Hammer Bro |
| 2-fort-1 | course | No target | No target | 128 | 0 | 0 | Boom Boom |
| 2-house-1 | bonus | No target | No target | 128 | 0 | 0 | no recognized landmark |
| 2-house-2 | bonus | No target | No target | 128 | 0 | 0 | no recognized landmark |
| 2-house-3 | bonus | No target | No target | 128 | 0 | 0 | no recognized landmark |
| 2-pipe-8-128 | transit | No route | Cleared | 128 | 17 | 5 | paired map exit at frame 329 |
| 2-pipe-14-96 | transit | No route | Cleared | 128 | 32 | 6 | paired map exit at frame 298 |
| 2-pyramid | course | Stage budget | Cleared | 4800 | 1144 | 57 | card and cleared panel at frame 3100 |
| 2-quicksand | course | No route | No route | 128 | 128 | 0 | goal card · best pose (2825, 374) |
| 2-spade-1 | bonus | No target | No target | 128 | 0 | 0 | no recognized landmark |
| 2-spade-2 | bonus | No target | No target | 128 | 0 | 0 | no recognized landmark |
| 2-white-house | bonus | No target | No target | 128 | 0 | 0 | no recognized landmark |

## World 3

| Entrance | Type | Original | Best observed | Cap | Expansions | Turns | Evidence |
| --- | --- | --- | --- | ---: | ---: | ---: | --- |
| 3-1 | course | Cleared | Cleared | 128 | 73 | 50 | card and cleared panel at frame 2759 |
| 3-2 | course | Cleared | Cleared | 128 | 122 | 45 | card and cleared panel at frame 2543 |
| 3-3 | course | No route | Cleared | 512 | 182 | 45 | card and cleared panel at frame 2439 |
| 3-4 | course | No route | No route | 512 | 512 | 0 | goal card · best pose (1108, 432) |
| 3-5 | course | No route | No route | 512 | 512 | 0 | pipe · best pose (1154, 383) |
| 3-6 | course | No route | No route | 512 | 512 | 0 | pipe · best pose (371, 380) |
| 3-7 | course | Cleared | Cleared | 128 | 84 | 37 | card and cleared panel at frame 1912 |
| 3-8 | course | No target | No target | 128 | 0 | 0 | no recognized landmark |
| 3-9 | course | No target | No target | 128 | 0 | 0 | pipe |
| 3-airship | course | No route | No route | 128 | 128 | 0 | pipe · best pose (317, 76) |
| 3-fort-1 | course | Stage budget | Stage budget | 128 | 384 | 27 | door · best pose (1114, 343) |
| 3-fort-2 | course | No target | No target | 128 | 46 | 42 | pipe |
| 3-hammerbro-1 | course | No target | No target | 128 | 0 | 0 | Hammer Bro |
| 3-hammerbro-2 | course | No target | No target | 128 | 0 | 0 | no recognized landmark |
| 3-house-1 | bonus | No target | No target | 128 | 0 | 0 | no recognized landmark |
| 3-house-2 | bonus | No target | No target | 128 | 0 | 0 | no recognized landmark |
| 3-house-3 | bonus | No target | No target | 128 | 0 | 0 | no recognized landmark |
| 3-house-4 | bonus | No target | No target | 128 | 0 | 0 | no recognized landmark |
| 3-house-5 | bonus | No target | No target | 128 | 0 | 0 | no recognized landmark |
| 3-pipe-4-160 | transit | No route | Cleared | 128 | 8 | 5 | paired map exit at frame 339 |
| 3-pipe-10-128 | transit | No route | Cleared | 128 | 10 | 4 | paired map exit at frame 288 |
| 3-pipe-10-160 | transit | No route | Cleared | 128 | 5 | 4 | paired map exit at frame 283 |
| 3-pipe-20-96 | transit | No route | Cleared | 128 | 13 | 3 | paired map exit at frame 265 |
| 3-pipe-22-96 | transit | No route | Cleared | 128 | 17 | 5 | paired map exit at frame 325 |
| 3-pipe-45-128 | transit | No route | Cleared | 128 | 13 | 3 | paired map exit at frame 265 |
| 3-spade-1 | bonus | No target | No target | 128 | 0 | 0 | no recognized landmark |
| 3-spade-2 | bonus | No target | No target | 128 | 0 | 0 | no recognized landmark |
| 3-spade-3 | bonus | No target | No target | 128 | 0 | 0 | no recognized landmark |
| 3-spade-4 | bonus | No target | No target | 128 | 0 | 0 | no recognized landmark |
| 3-spade-5 | bonus | No target | No target | 128 | 0 | 0 | no recognized landmark |
| 3-white-house | bonus | No target | No target | 128 | 0 | 0 | no recognized landmark |

## World 4

| Entrance | Type | Original | Best observed | Cap | Expansions | Turns | Evidence |
| --- | --- | --- | --- | ---: | ---: | ---: | --- |
| 4-1 | course | No route | No route | 512 | 512 | 0 | pipe · best pose (230, 196) |
| 4-2 | course | No target | No target | 128 | 0 | 0 | no recognized landmark |
| 4-3 | course | No route | Cleared | 512 | 237 | 57 | card and cleared panel at frame 2998 |
| 4-4 | course | No route | No route | 512 | 512 | 0 | pipe · best pose (127, 367) |
| 4-5 | course | No route | No route | 512 | 512 | 0 | pipe · best pose (1410, 260) |
| 4-6 | course | Cleared | Cleared | 128 | 78 | 33 | card and cleared panel at frame 1991 |
| 4-airship | course | No target | No target | 128 | 0 | 0 | pipe |
| 4-fort-1 | course | No route | No route | 128 | 206 | 25 | Boom Boom · best pose (1107, 288) |
| 4-fort-2 | course | No route | No route | 128 | 128 | 0 | Boom Boom · best pose (779, 366) |
| 4-heavybro-1 | course | No target | No target | 128 | 0 | 0 | Hammer Bro |
| 4-heavybro-2 | course | No target | No target | 128 | 0 | 0 | Hammer Bro |
| 4-heavybro-3 | course | No target | No target | 128 | 0 | 0 | Hammer Bro |
| 4-house-1 | bonus | No target | No target | 128 | 0 | 0 | no recognized landmark |
| 4-house-2 | bonus | No target | No target | 128 | 0 | 0 | no recognized landmark |
| 4-house-3 | bonus | No target | No target | 128 | 0 | 0 | no recognized landmark |
| 4-house-4 | bonus | No target | No target | 128 | 0 | 0 | no recognized landmark |
| 4-pipe-2-128 | transit | No route | Cleared | 128 | 8 | 5 | paired map exit at frame 339 |
| 4-pipe-4-64 | transit | No route | Cleared | 128 | 17 | 5 | paired map exit at frame 329 |
| 4-pipe-18-64 | transit | No route | Cleared | 128 | 10 | 4 | paired map exit at frame 287 |
| 4-pipe-26-128 | transit | No route | Cleared | 128 | 32 | 6 | paired map exit at frame 298 |
| 4-spade-1 | bonus | No target | No target | 128 | 0 | 0 | no recognized landmark |
| 4-spade-2 | bonus | No target | No target | 128 | 0 | 0 | no recognized landmark |
| 4-white-house | bonus | No target | No target | 128 | 0 | 0 | no recognized landmark |

## World 5

| Entrance | Type | Original | Best observed | Cap | Expansions | Turns | Evidence |
| --- | --- | --- | --- | ---: | ---: | ---: | --- |
| 5-1 | course | Cleared | Cleared | 128 | 119 | 34 | card and cleared panel at frame 1859 |
| 5-2 | course | Vertical room | Vertical room | 128 | 4 | 4 | Mario at 48, 60 |
| 5-3 | course | No target | No target | 128 | 4 | 4 | no recognized landmark |
| 5-4 | course | No target | No target | 128 | 0 | 0 | no recognized landmark |
| 5-5 | course | Cleared | Cleared | 128 | 58 | 31 | card and cleared panel at frame 1875 |
| 5-6 | course | No target | No target | 128 | 0 | 0 | no recognized landmark |
| 5-7 | course | No route | No route | 512 | 1124 | 92 | goal card · best pose (968, 98) |
| 5-8 | course | No target | No target | 128 | 0 | 0 | no recognized landmark |
| 5-9 | course | No route | No route | 512 | 512 | 0 | pipe · best pose (565, 72) |
| 5-airship | course | No route | No route | 128 | 128 | 0 | pipe · best pose (579, 196) |
| 5-fort-1 | course | No target | No target | 128 | 47 | 25 | Boom Boom |
| 5-fort-2 | course | No route | No route | 128 | 154 | 4 | pipe · best pose (1242, 362) |
| 5-hammerbro-1 | course | No target | No target | 128 | 0 | 0 | Hammer Bro |
| 5-hammerbro-2 | course | No target | No target | 128 | 0 | 0 | Hammer Bro |
| 5-hammerbro-3 | course | No target | No target | 128 | 0 | 0 | Hammer Bro |
| 5-house-1 | bonus | No target | No target | 128 | 0 | 0 | no recognized landmark |
| 5-house-2 | bonus | No target | No target | 128 | 0 | 0 | no recognized landmark |
| 5-house-3 | bonus | No target | No target | 128 | 0 | 0 | no recognized landmark |
| 5-pipe-4-64 | transit | No route | Cleared | 128 | 13 | 3 | paired map exit at frame 264 |
| 5-pipe-6-64 | transit | No route | Cleared | 128 | 13 | 3 | paired map exit at frame 264 |
| 5-spade-1 | bonus | No target | No target | 128 | 0 | 0 | no recognized landmark |
| 5-spade-2 | bonus | No target | No target | 128 | 0 | 0 | no recognized landmark |
| 5-spade-3 | bonus | No target | No target | 128 | 0 | 0 | no recognized landmark |
| 5-tower-down | course | No route | No route | 128 | 128 | 0 | pipe · best pose (136, 320) |
| 5-tower-up | course | No target | No target | 128 | 0 | 0 | pipe |
| 5-white-house | bonus | No target | No target | 128 | 0 | 0 | no recognized landmark |

## World 6

| Entrance | Type | Original | Best observed | Cap | Expansions | Turns | Evidence |
| --- | --- | --- | --- | ---: | ---: | ---: | --- |
| 6-1 | course | Cleared | Cleared | 128 | 96 | 34 | card and cleared panel at frame 1894 |
| 6-2 | course | No route | No route | 512 | 512 | 0 | pipe · best pose (421, 436) |
| 6-3 | course | No route | No route | 512 | 1024 | 0 | goal card · best pose (971, 271) |
| 6-4 | course | No route | Cleared | 512 | 353 | 45 | card and cleared panel at frame 2119 |
| 6-5 | course | No target | No target | 128 | 0 | 0 | goal card |
| 6-6 | course | No target | No target | 128 | 0 | 0 | goal card |
| 6-7 | course | No route | No route | 512 | 512 | 0 | pipe · best pose (365, 215) |
| 6-8 | course | Cleared | Cleared | 128 | 100 | 44 | card and cleared panel at frame 2233 |
| 6-9 | course | Cleared | Cleared | 128 | 265 | 61 | card and cleared panel at frame 3041 |
| 6-10 | course | No route | Cleared | 512 | 304 | 48 | card and cleared panel at frame 2441 |
| 6-airship | course | No target | No target | 128 | 0 | 0 | pipe |
| 6-fort-1 | course | No route | No route | 128 | 128 | 0 | door · best pose (617, 119) |
| 6-fort-2 | course | No route | No route | 128 | 128 | 0 | door · best pose (617, 419) |
| 6-fort-3 | course | No target | No target | 128 | 124 | 42 | Boom Boom |
| 6-hammerbro-1 | course | No target | No target | 128 | 0 | 0 | Hammer Bro |
| 6-hammerbro-2 | course | No target | No target | 128 | 0 | 0 | Hammer Bro |
| 6-hammerbro-3 | course | No target | No target | 128 | 0 | 0 | Hammer Bro |
| 6-house-1 | bonus | No target | No target | 128 | 0 | 0 | no recognized landmark |
| 6-house-2 | bonus | No target | No target | 128 | 0 | 0 | no recognized landmark |
| 6-pipe-4-128 | transit | No route | Cleared | 128 | 17 | 5 | paired map exit at frame 329 |
| 6-pipe-14-64 | transit | No route | Cleared | 128 | 32 | 6 | paired map exit at frame 299 |
| 6-pipe-16-96 | transit | No route | Cleared | 128 | 8 | 5 | paired map exit at frame 353 |
| 6-pipe-22-32 | transit | No route | Cleared | 128 | 6 | 4 | paired map exit at frame 312 |
| 6-spade-1 | bonus | No target | No target | 128 | 0 | 0 | no recognized landmark |
| 6-spade-2 | bonus | No target | No target | 128 | 0 | 0 | no recognized landmark |
| 6-spade-3 | bonus | No target | No target | 128 | 0 | 0 | no recognized landmark |
| 6-white-house | bonus | No target | No target | 128 | 0 | 0 | no recognized landmark |

## World 7

| Entrance | Type | Original | Best observed | Cap | Expansions | Turns | Evidence |
| --- | --- | --- | --- | ---: | ---: | ---: | --- |
| 7-1 | course | Vertical room | Vertical room | 128 | 6 | 6 | Mario at 40, 1840 |
| 7-2 | course | No target | No target | 128 | 0 | 0 | pipe |
| 7-3 | course | No route | Cleared | 512 | 328 | 39 | card and cleared panel at frame 2141 |
| 7-4 | course | No target | No target | 128 | 4 | 4 | no recognized landmark |
| 7-5 | course | No target | No target | 128 | 6 | 6 | pipe |
| 7-6 | course | Vertical room | Vertical room | 128 | 4 | 4 | Mario at 40, 1840 |
| 7-7 | course | No target | No target | 128 | 0 | 0 | goal card |
| 7-8 | course | No route | Cleared | 512 | 908 | 62 | card and cleared panel at frame 2903 |
| 7-9 | course | No target | No target | 128 | 0 | 0 | goal card |
| 7-airship | course | No route | No route | 128 | 128 | 0 | pipe · best pose (449, 115) |
| 7-fort-1 | course | Stage budget | Stage budget | 128 | 384 | 21 | pipe · best pose (312, 222) |
| 7-fort-2 | course | No route | No route | 128 | 128 | 0 | pipe · best pose (469, 336) |
| 7-house-1 | bonus | No target | No target | 128 | 0 | 0 | no recognized landmark |
| 7-house-2 | bonus | No target | No target | 128 | 0 | 0 | no recognized landmark |
| 7-house-3 | bonus | No target | No target | 128 | 0 | 0 | no recognized landmark |
| 7-pipe-3-112 | transit | No route | Cleared | 128 | 32 | 6 | paired map exit at frame 298 |
| 7-pipe-4-80 | transit | No route | Cleared | 128 | 17 | 5 | paired map exit at frame 328 |
| 7-pipe-5-112 | transit | No route | Cleared | 128 | 8 | 5 | paired map exit at frame 352 |
| 7-pipe-5-144 | transit | No route | Cleared | 128 | 13 | 3 | paired map exit at frame 265 |
| 7-pipe-6-80 | transit | No route | Cleared | 128 | 5 | 4 | paired map exit at frame 283 |
| 7-pipe-8-144 | transit | No route | Cleared | 128 | 5 | 4 | paired map exit at frame 283 |
| 7-pipe-9-48 | transit | No route | Cleared | 128 | 6 | 4 | paired map exit at frame 311 |
| 7-pipe-11-80 | transit | No route | Cleared | 128 | 17 | 5 | paired map exit at frame 329 |
| 7-pipe-13-48 | transit | No route | Cleared | 128 | 17 | 5 | paired map exit at frame 324 |
| 7-pipe-16-144 | transit | No route | Cleared | 128 | 13 | 3 | paired map exit at frame 264 |
| 7-pipe-17-80 | transit | No route | Cleared | 128 | 17 | 5 | paired map exit at frame 324 |
| 7-pipe-18-112 | transit | No route | Cleared | 128 | 5 | 4 | paired map exit at frame 283 |
| 7-pipe-19-80 | transit | No route | Cleared | 128 | 8 | 5 | paired map exit at frame 339 |
| 7-pipe-22-112 | transit | No route | Cleared | 128 | 32 | 6 | paired map exit at frame 298 |
| 7-pipe-26-48 | transit | No route | Cleared | 128 | 10 | 4 | paired map exit at frame 287 |
| 7-pipe-29-64 | transit | No route | Cleared | 128 | 17 | 5 | paired map exit at frame 325 |
| 7-plant-1 | course | No route | No route | 128 | 128 | 0 | pipe · best pose (324, 283) |
| 7-plant-2 | course | No target | No target | 128 | 96 | 18 | no recognized landmark |
| 7-spade-1 | bonus | No target | No target | 128 | 0 | 0 | no recognized landmark |
| 7-spade-2 | bonus | No target | No target | 128 | 0 | 0 | no recognized landmark |
| 7-spade-3 | bonus | No target | No target | 128 | 0 | 0 | no recognized landmark |
| 7-white-house | bonus | No target | No target | 128 | 0 | 0 | no recognized landmark |

## World 8

| Entrance | Type | Original | Best observed | Cap | Expansions | Turns | Evidence |
| --- | --- | --- | --- | ---: | ---: | ---: | --- |
| 8-1 | course | No route | Cleared | 512 | 183 | 44 | card and cleared panel at frame 2122 |
| 8-2 | course | No target | No target | 512 | 536 | 22 | pipe |
| 8-airship | course | No route | No route | 128 | 128 | 0 | pipe · best pose (423, 326) |
| 8-battleship | course | No target | No target | 128 | 0 | 0 | pipe |
| 8-bowser | course | Stage budget | Stage budget | 128 | 384 | 167 | door · best pose (502, 263) |
| 8-fort-1 | course | No target | No target | 128 | 0 | 0 | Boom Boom |
| 8-hand-east | course | No route | No route | 128 | 128 | 0 | Hammer Bro · best pose (367, 280) |
| 8-hand-middle | course | No route | No route | 128 | 128 | 0 | pipe · best pose (614, 334) |
| 8-hand-west | course | No target | No target | 128 | 97 | 25 | no recognized landmark |
| 8-pipe-6-80 | transit | No route | Cleared | 128 | 4 | 4 | paired map exit at frame 293 |
| 8-pipe-8-48 | transit | No route | Cleared | 128 | 4 | 4 | paired map exit at frame 293 |
| 8-pipe-18-80 | transit | No route | Cleared | 128 | 4 | 4 | paired map exit at frame 293 |
| 8-pipe-24-80 | transit | No route | Cleared | 128 | 4 | 4 | paired map exit at frame 293 |
| 8-pipe-26-48 | transit | No target | Cleared | 128 | 17 | 4 | paired map exit at frame 350 |
| 8-pipe-28-112 | transit | No target | Cleared | 128 | 17 | 4 | paired map exit at frame 350 |
| 8-pipe-34-80 | transit | No target | Cleared | 128 | 17 | 4 | paired map exit at frame 350 |
| 8-pipe-36-144 | transit | No route | Cleared | 128 | 17 | 5 | paired map exit at frame 329 |
| 8-pipe-38-80 | transit | No route | Cleared | 128 | 4 | 4 | paired map exit at frame 293 |
| 8-pipe-44-112 | transit | No target | Cleared | 128 | 17 | 4 | paired map exit at frame 350 |
| 8-pipe-44-144 | transit | No route | Cleared | 128 | 32 | 6 | paired map exit at frame 299 |
| 8-pipe-50-112 | transit | No target | Cleared | 128 | 17 | 4 | paired map exit at frame 350 |
| 8-tank-1 | course | No route | No route | 128 | 128 | 0 | pipe · best pose (1068, 298, carrying shell) |
| 8-tank-2 | course | No route | No route | 128 | 128 | 0 | pipe · best pose (1720, 313) |
