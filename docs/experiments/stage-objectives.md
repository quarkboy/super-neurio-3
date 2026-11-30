# Bosses, screen goals and remembered doors

## Game-order follow-up

All 36 play-course entrances across Worlds 1–3 have verified clears, including all 20 numbered levels, every fortress, the roaming encounters, the treasure ship and all three airships. The campaign scorecard counts map pipes and optional bonus games separately.

In autoscrolling rooms the explorer compares waiting, running and jumping at different positions on the same game frame. On rail-platform courses with a player-controlled camera, it keeps earlier takeoffs available and scores landings near a boardable platform. Each move still requires a matching live snapshot. In a room with multiple doors, the planner tries the nearer door first when both lead to equally unexplored destinations.

| Stage | Independently observed completion | Decisions | Frames |
| --- | --- | ---: | ---: |
| 1-4 | Crossed the falling platforms, entered the pipe and retained the card on the cleared panel | 148 | 4,238 |
| World 1 fortress | Crossed the moving ceiling room, defeated Boom Boom and returned to the ruined fortress with the orb | 87 | 3,491 |
| 1-6 | Used moving platforms to cross the gaps and retained the card on the cleared panel | 55 | 2,307 |
| World 1 roaming Hammer Bro | Defeated the Bro, collected its chest and returned to the map with the actor removed and the item in inventory | 7 | 695 |
| World 1 treasure ship | Took the pipe, cleared the Boomerang Bro encounter and retained the prize on returning to the map | 128 | 3,797 |
| 2-2 | Entered the side-facing exit pipe and collected the card in its destination room | 34 | 2,188 |
| World 2 fortress | Used the transit pipe and door, crossed the moving ceiling, defeated Boom Boom and returned to the ruined fortress | 60 | 3,098 |
| World 2 Boomerang Bro 1 | Waited for the encounter to load, defeated the Bro and retained the chest reward | 12 | 881 |
| 2-4 | Collected the card and returned to the cleared panel | 33 | 1,803 |
| World 2 quicksand | Crossed the quicksand course and returned with the card | 30 | 1,971 |
| World 2 Boomerang Bro 2 | Removed the roaming encounter and retained the chest reward | 10 | 881 |
| World 2 Fire Bro | Removed the roaming encounter and retained the chest reward | 7 | 712 |
| World 2 airship | Defeated Morton, collected the wand and advanced to playable Water Land | 135 | 6,375 |
| World 3 fortress 1 | Compared the destinations behind the doors, reached Boom Boom and returned with the orb. All eight door activations had verified footing | 54 | 3,396 |
| 3-4 | Collected the card and returned to the cleared panel | 41 | 2,424 |
| 3-5 | Navigated the underwater course, entered the exit room and returned with the card | 44 | 3,543 |
| World 3 Hammer Bro 1 | Removed the roaming encounter and retained the prize | 11 | 850 |
| 3-6 | Crossed the autoscrolling course, entered the pipe and returned with the card | 161 | 4,541 |
| World 3 fortress 2 | Traversed its pipe-linked rooms and returned to the ruined fortress with Boom Boom’s orb | 44 | 3,471 |
| 3-8 | Reached the goal card and returned to the cleared panel | 37 | 2,837 |
| 3-9 | Climbed onto a long shelf, used grab-block inputs to reach the second downward pipe, swam into the exit and collected the card | 49 | 2,908 |
| World 3 Hammer Bro 2 | Defeated the second roaming encounter, collected its prize and returned to the map | 18 | 1,197 |
| World 3 airship | Dropped to the lower deck to pass the mast, defeated Wendy, collected the wand and advanced to playable Giant Land | 157 | 6,321 |

Each replay starts from its own standard Small Mario entrance. To regenerate the entrances and check the awards, frame counts and final memory hashes, run `npm run campaign:search -- --verify=docs/experiments/game-order-replays.json`. [Game-order replays](game-order-replays.json)

To rebuild the 36-chapter playthrough with original NES audio and normal-speed gameplay, run `node scripts/film-worlds.ts`. The renderer checks the starting and ending memory of each course and verifies its recorded trace frame by frame. The finished film is written to `run/worlds-1-3/worlds-1-3.mp4`.

## Earlier trials

Four stages that were open in the eight-world survey now have independently verified clears from their standard map entrances. The advisor picked each move with the game paused. A second emulator regenerated the entrances, replayed ordinary controller inputs, observed each award and reproduced the ending memory hash. [Winning inputs](stage-objective-replays.json) · [Earlier stage-by-stage survey](campaign-explorer-scorecard.md)

| Stage | What the explorer did | Maneuvers | Frames through confirmed completion |
| --- | --- | ---: | ---: |
| World 1 airship | Reached Larry, stomped him, collected the wand, advanced the king and letter dialogue and reached playable World 2 | 81 | 5,516 |
| 5-2 | Navigated the vertical section, traversed two room boundaries and returned to the cleared panel with a card | 49 | 3,075 |
| World 5 fortress 1 | Defeated Boom Boom, collected the orb and returned to the cleared fortress panel | 37 | 2,271 |
| World 6 fortress 3 | Defeated Boom Boom, collected the orb and returned to the cleared fortress panel | 55 | 3,060 |

The combat objective follows the active actor through a stomp, defeat and reward. It distinguishes all seven Koopalings by world and recognizes both Boom Boom variants. The default explorer records a deferred objective if it encounters Bowser. Larry is the Koopaling with a verified victory in these trials. The World 2 and World 3 airships exhausted their stage allowances on the way.

On a distant or unreachable goal the explorer can offer a short route to a landing it reached safely in rehearsal. It remembers the floor as well as the horizontal region, and can try an intermediate ledge, ride a rising lift, or use a shell. A flight-capable suit enables running takeoff and repeated flap inputs. The flight maneuvers still need a dedicated course-clear test. In 1-6, the previous policy executed zero live moves with 4,800 expansions per target. With 128 per target and 1,536 across the stage, the revised policy executed 34 moves and reached x=1,506 before exhausting that allowance. The card is at x=2,440.

The door planner records each physical mouth and its observed arrival. It follows known links toward reachable untried entrances, tracks failed approaches for the same region and capabilities, and gives multiple candidates a share of the room search. In the castle case from the original survey, visits to the two doors fell from ten apiece to one apiece in the measured rerun. The first Water Land fortress executed 64 maneuvers over 3,531 frames and exhausted 1,536 expansions before clearing. In the vertical Pipe Land trials, 7-1 and 7-6 both executed live moves and remained open.

Fresh searches also preserved the pyramid clear in 57 maneuvers and 3,100 frames, and the 4-6 clear in 33 maneuvers and 1,991 frames. In 7-8 the planner used two pipes followed by intermediate landings and the card. That run cleared in 59 maneuvers and 2,774 frames at 512 expansions per target. The 128-expansion trial remained open.

This command verifies the four wins with the local PRG1 ROM and a current native host.

```sh
npm run campaign:search -- --verify=docs/experiments/stage-objective-replays.json
```

These commands compare the two policies with the same stage and search allowances.

```sh
npm run campaign:search -- --stages=5-fort-1 --budget=96 --total=768 --survey-explorer
npm run campaign:search -- --stages=5-fort-1 --budget=96 --total=768
```
