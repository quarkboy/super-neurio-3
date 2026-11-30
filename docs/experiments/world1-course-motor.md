# Gary plays complete World 1 courses

Gary chooses one maneuver per decision. The game clock stops while the motor builds the menu and while Gary thinks. Runs, short directional taps, jumps, door and pipe interactions, and waits all advance real NES frames. The motor uses ordinary controller input on the live emulator and checks its final RAM and cartridge RAM against the private forecast for every chosen move.

## Results

GLM 5.3 cleared five of nine encounters in the nine-entrance lookahead trial. The first pass cleared only the roaming Hammer Bro. The second pass added room objectives and portal interactions along with the next-jump forecasts. One attempt per configuration measures demonstrated clears. [Replay index for all trials](http://127.0.0.1:8791/world1-motor/)

| Encounter | Full lookahead pass | Gary decisions |
|---|---|---:|
| 1-1 | Card retained, panel cleared | 20 |
| 1-2 | Card retained, panel cleared | 21 |
| 1-3 | Card retained, panel cleared | 16 |
| 1-4 | Fell at frame 997 | 19 |
| 1-5 | Entered the overhead exit pipe, collected the card and cleared the panel | 24 |
| 1-6 | Fell at frame 676 | 14 |
| Fortress | Runner held neutral through a playable room after the door | 13 |
| Hammer Bro | Defeated the enemy and collected the chest | 16 |
| Airship | Reached the boss pipe, passed it and stalled on deck | 48 |

The 191 menus took a median 2.78 s to prepare, with a 95th percentile of 5.96 s. Gary's median response took 1.30 s. The median sum of graph-build times at entrance was 46 ms. That last measure excludes native room expansion. [Recorded results](http://127.0.0.1:8791/world1-motor/prototype-02/results.json)

### Autoscroll and junction checks

In the short original 1-4 experiment, Gary's frame-695 state offered only a wait. Replaying those exact inputs with the full motor found a jump to another deck followed by a jump to stationary ground. Both ran successfully on the authoritative emulator. In the full-level trial Gary also cleared that section, then chose a jump whose forecast ended airborne without a verified next landing. [Inspect the full-level choice](http://127.0.0.1:8791/world1-motor/prototype-02/1-4/?decision=17)

A separate 1-4 attempt offered a 120-frame wait and projected the visible right edge and time to death with neutral input after arrival. Gary reached frame 2,221 and x=1,337. On decision 34 it chose an eight-frame right tap. The menu warned that Mario would be airborne, with no tested landing and death in 31 more neutral frames. The recorded label “brake” hid which direction the button pressed. The motor now labels these moves “tap left” and “tap right.” [Watch decision 34](http://127.0.0.1:8791/world1-motor/scroll-windows/1-4/?decision=34)

After the fortress door, native renderer $A0 accepted both run and jump input. The first lookahead trial automatically held neutral for an additional 255 frames and lost Mario. The corrected trial handed control back after the junction. Gary played through the moving spike room and died there on decision 24. [Corrected fortress replay](http://127.0.0.1:8791/world1-motor/fortress-handoff/1-fortress/)

On the airship, three menus in the first lookahead trial offered entry to the boss pipe. Gary passed it each time. The next trial named the preloaded Koopaling room in the pipe order. Gary entered it on decision 34 and landed all three stomps on Larry. The horizontal stall detector stopped the run at frame 3,431 with the wand falling. The runner now credits boss hits and wand-state changes as progress, and the scene reads the dropped wand's coordinates. Replaying the original 51 orders from the entrance reproduced every decision-boundary hash. With the same life and no discarded inputs, Gary selected the wand pickup on decision 52. An independent check advanced the post-victory sequence to a playable World 2 map. The airship brings the total to six distinct verified encounter clears across configurations. [Boss-room decision](http://127.0.0.1:8791/world1-motor/airship-wand/1-airship/?decision=34) · [Wand pickup](http://127.0.0.1:8791/world1-motor/airship-wand/1-airship/?decision=52)

## Level precomputation

At a native entrance, the motor reads the entire horizontal collision map up to the level width. Private copies ask SMB3's room loader to expand the alternate layout and common exit layout. These are candidate rooms. A course can lack a player-accessible entrance to the common exit. Play can add a newly encountered room, and changes to collision tiles repair the cached standing surfaces and jump connections.

The motor scans the room's full object table for cards and bosses and its tiles for door and pipe locations. A reverse graph search estimates how many changes of platform separate each supported surface from the goal region. Those distances describe geometry. The emulator checks actual controller sequences from Mario's current position, speed, enemies and camera phase. Arrival coordinates and momentum distinguish two ways to land on the same platform.

The second version checks up to eight next-jump trajectories from each shortlisted endpoint and tests how many of the next 45 neutral frames Mario stays grounded. Gary sees both measurements. When a follow-up reaches a solid tile or the card, its inputs can appear as an order in the next menu. Gary remains responsible for choosing it. Neutral input stays available even when the forecast predicts death. Moving-platform cycles beyond that horizon and slope or sprite-only landings can escape the limited continuation search.

## Trial and scoring

Each nine-encounter pass gets one independent Small Mario entrance per course, one life and zero rewinds. Map placement selects the encounter. Gary orders each maneuver. The runner uses neutral frames during game-controlled transitions. The fortress correction above documents a misclassified transition. A run ends on death, verified objective completion, 320 decisions or 780 simulated frames without advancing the room's progress high-water mark by 12 pixels. The corrected airship scorer also resets that last counter when Larry takes damage or the wand advances to a new state. Gary can take as long as needed in wall-clock time while the game is paused.

Numbered courses require a newly earned card retained on the correctly cleared map panel. The fortress requires the ruined map tile. The Hammer Bro encounter requires the map actor's removal and inventory gain. The airship scorer checks Larry and the native wand-recovery sequence. This is an isolated encounter benchmark. It does not measure a continuous campaign or the probability of clearing a course.

Build with `cargo build --offline` and run `npm run directed:world1` with the dedicated Mario Gary profile active. The runner prints its archive path. Passing a directory followed by course IDs runs a subset. `npm run directed:world1:verify -- <archive>` independently replays recorded controller inputs from the same entrances, checks each decision's memory hash, checks the replay images at controller changes, and re-scores completion from native memory. The replay's decision selector exposes every menu and order. The thinking-time checkbox plays the actual SDK response delays.

For the longer neutral wait and explicit death forecast on 1-4, run `npm run directed:world1 -- run/watch-1-1/world1-motor/new-scroll-trial 1-4 --scroll-windows`. A completed course in the supplied directory is reused. Choose a fresh directory for a new attempt.

For a previously stalled recording, use a fresh output directory and add `--continue-from=<prior-course-directory>`. This restores the entrance, replays every original order, checks all decision hashes, and resumes at the final recorded frame. The new replay contains both portions and records its source.
