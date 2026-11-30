# Choosing a place to land

Gary chose a drifting wooden deck in World 1-4. Mario boarded it in 49 frames. The next observation identified the same deck carrying him down. Gary chose an upper stationary ledge and Mario landed there in 39 frames. Each jump received a separate SDK order. The replay shows the menu, selected surface, NES inputs and observed landing. Playback runs on the NES clock and displays Gary's measured decision time. [Watch the two jumps](http://127.0.0.1:8791/directed-landings/boarding/gary-8zVJK6/)

## What reaches Gary

At a paused grounded state, the motor groups exposed, contiguous horizontal tile tops in the viewport into world-coordinate intervals. It also recognizes the 48-pixel wooden deck used in 1-4. Its identity is bound to the live actor slot and level spawn index. Coordinates and velocity update as the deck travels. The SDK offers stable session-local platform IDs, geometry and behavior. A jump back to the current support is labeled explicitly. On a sinking deck Gary can also wait with neutral input.

The jump library contains 42 combinations of direction, run-up, A duration and steering duration. Each trial starts from a copy of the same live NES state and requires a rising takeoff followed by three consecutive grounded frames on the same surface at first landing. A wall clip fails the trial. For each verified destination, the motor retains the shortest successful button sequence it tried. A surface without a successful sequence is logged as unresolved.

The selected sequence is applied to the authoritative emulator. A separate check reads the foot position, grounded flag and static tile or current deck identity on all three landing frames. The final native RAM and cartridge RAM must match the private prediction. On the next turn the motor searches again from Mario's new state. A wait runs exactly the requested neutral frames or ends early when the game ends play. Waiting on the recorded sinking deck for 120 frames caused Mario to die before the deadline.

## Native transfer and search coverage

| Fixture | Starts with at least two verified destinations other than the starting support | Successful live landings across all offered platform orders |
|---|---:|---:|
| 1-1 static ledges, ten approach lengths with two release timings | 20/20 | 105/105 |
| 1-4 boarding approach and sinking deck, five phases each | 10/10 | 32/32 |

The entrance state differs in each row of the underlying results. Each available destination gets its own branch from that exact state. The benchmark varies both the ID assignment and menu order. A successful boarding pair must include a verified wooden platform. The 15-frame wait on each of the five descending starts also ran its full duration. Preparatory input at the boarding fixture slows Mario while the deck comes into view. The exit fixture reconstructs the recorded landing at course frame 2,287. The motor receives the current game state independently of these fixture inputs. [Static cases](http://127.0.0.1:8791/directed-landings/bench-EgVDtR/static.json) · [Moving cases](http://127.0.0.1:8791/directed-landings/bench-EgVDtR/moving.json)

A 72-trajectory comparison sweep initially found a lower one-way ledge missing from the 1-1 menu. Adding running takeoffs with early release of horizontal input recovered it. Repeating the comparison found zero additional surfaces on the three reference states. On the final benchmark the mean discovery times were 4.23 seconds for static starts and 5.32 seconds for 1-4, with other verification work running concurrently. Coverage currently concerns one jump to visible flat supports and this particular deck family. The comparison does not exhaust the NES input space. [Coverage comparison](http://127.0.0.1:8791/directed-landings/bench-O0rsr5/audit.json)

## Level-load jump graph

At horizontal room entry the motor reads the collision tiles, groups exposed tops into standing intervals, and builds directed connections between nearby intervals. Each connection stores candidate controller sequences, starting-position windows and estimated landing frames at several incoming speeds. At decision time Mario's center and velocity select the relevant candidates. Changes to collision tiles update the affected standing intervals and their connections. A moving deck has a persistent slot and spawn identity. Jumps involving it use its current position, drift and sinking speed.

The estimates rank the jump library. Private headless NES instances test batches of candidates from the actual game state, including Mario's subpixel position, controller latch, enemies and scrolling. They report the first settled landing and its inputs in one reply. If the estimates produce no verified onward jump, the motor tries the rest of the library. Elsewhere a reachable destination can still be missed by either the estimates or the finite library.

The paired benchmark timed a fresh menu request on identical starting states, alternating which planner ran first. Times include emulator communication. Model time and the one-time graph build are measured separately. The original and optimized menus offered the same destinations on all 30 starts. Executing every offered order in the live emulator reproduced all 137 predicted landings and final memory hashes. [Paired timings and destination lists](http://127.0.0.1:8791/directed-landings/speed-Kmvco7/results.json)

| Starts | Median graph build at room entry | Original median menu time | Optimized median menu time | Slowest optimized menu | Live landings |
|---|---:|---:|---:|---:|---:|
| 1-1 static ledges, 20 states | 93 ms | 3,770 ms | 225 ms | 334 ms | 105/105 |
| 1-4 boarding and sinking, 10 states | 29 ms | 4,464 ms | 307 ms | 409 ms | 32/32 |

In a fresh two-order replay, the motor took 379 ms to prepare the boarding menu and 227 ms for the menu after landing. Gary chose the deck in 885 ms and the stationary ledge in 919 ms. Mario boarded in 54 frames and exited in 26 frames. The static graph required zero repairs over the two decisions. A separate regression splits a static support and compares the local repair with a fresh graph build. [Watch Gary board and exit](http://127.0.0.1:8791/directed-landings/boarding/gary-PD7gHa/) · [Turn timings and inputs](http://127.0.0.1:8791/directed-landings/boarding/gary-PD7gHa/decisions.json)

## Gary's choices

The dedicated Gary instance used GLM 5.3. On 1-1 it picked the highest platform when asked to gain height and the leftmost platform when asked to go left. Both goals succeeded again with IDs and presentation order exchanged. In free choice it selected the one-way ledge at x=[464,528), y=336. From the historical 1-4 sinking deck it chose the upper stationary ledge, x=[1392,1440), y=304. [Watch the choices](http://127.0.0.1:8791/directed-landings/gary-k1dNHo/) · [Swapped menu controls](http://127.0.0.1:8791/directed-landings/crossover/gary-D2XHql/)

With boarding and leaving combined into one instruction, Gary picked a stationary ledge first in both recorded attempts. The motor executed that choice. In the separate trial with one objective per turn, Gary boarded the deck and then left it. This is a small prompt comparison from the same starting state. [Combined instruction and exact replies](http://127.0.0.1:8791/directed-landings/gary-k1dNHo/decisions.json) · [One objective per turn](http://127.0.0.1:8791/directed-landings/boarding/gary-8zVJK6/decisions.json)

## Reproduce

### World 1-4 from the entrance

`npm run directed:landings -- --course-1-4` starts at the course entrance with no approach inputs. Gary chooses every jump or 30-frame neutral wait, including on stationary ground. If a wait leaves Mario airborne, the next turn can spend another wait. The attempt ends on a native terminal state or the 400-order budget. Playback includes a decision selector, every offered order, NES inputs and optional measured thinking pauses.

GLM 5.3 reached the second falling wooden deck in 19 decisions. At frame 695 Mario's center was x=543, 12 pixels from its right edge, moving right at 2.4375 px/frame. The deck was sinking and the menu offered only wait. After one wait he was airborne, and the next wait ended 12 frames later in an offscreen death. The run lasted 737 frames across 12 jumps and 9 waits. A fresh emulator reproduced all 738 images, including the entrance. An independent exhaustive search from the deck found zero settled landings across all 42 recipes. [Watch the entrance attempt](http://127.0.0.1:8791/directed-landings/course-1-4/gary-LNYGpF/) · [Decision history](http://127.0.0.1:8791/directed-landings/course-1-4/gary-LNYGpF/decisions.json)

### Timing and shorter trials

Build the native host with `cargo build --offline` and run `npm run directed:landings:speed` to repeat the paired timing and replay checks on all 30 states.

With the local ROM in place, run `cargo build --offline`, then `npm run directed:landings:bench`. Add `-- --audit` for the coverage sweep. With the dedicated Gary instance running, `npm run directed:landings` records the ordinary menu trials. Add `-- --boarding` for one objective per turn or `-- --crossover` for the exchanged menus. Serve `run/watch-1-1` on loopback port 8791 to watch. Generated recordings and native state stay local.
