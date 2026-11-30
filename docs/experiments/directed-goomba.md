# Stomp or spare the first Goomba

From one paused World 1-1 entrance, Gary chose to flatten G1 when asked to flatten it, and to leave G1 alive when asked to leave it alive for a photo. Both SDK requests exposed the same scene and both maneuvers. Mario landed safely beyond the original Goomba in each case. The Gary event log identified `z-ai/glm-5.3`. The stomp decision took 967 ms and the move lasted 114 NES frames. The spare decision took 556 ms and the move lasted 108 frames. Playback synchronizes the two native runs at their first controller frame. It excludes thinking and planning time.

[Play the matched Gary recording](http://127.0.0.1:8791/directed-goomba/session-x7tKKh/) · [Try the two live orders](http://127.0.0.1:8799/)

## Opposing-order benchmark

We fixed 20 entrance variants before tuning on a separate entrance state. Each variant combines one of five delays with one of four ordinary controller sequences. The resulting states cover both facing directions, horizontal speeds from −0.6875 to +1.4375 px/frame, and initial Goomba separations from 157 to 198 px. Each policy ran from the same saved state within a row. All 20 initial RAM and cartridge digests were distinct.

| Policy | Stomp requests satisfied | Spare requests satisfied | Starts satisfying both |
|---|---:|---:|---:|
| Motor follows the requested maneuver | 20/20 | 20/20 | 20/20 |
| Always select the stomp maneuver | 20/20 | 0/20 | 0/20 |
| Run right and repeat a full jump on landing | 5/20 | 15/20 | 0/20 |

Always-stomp reuses the measured stomp trajectory for both requests. The fixed hopper similarly gets one native trajectory per start, scored against both requests. For the directed motor each order gets its own search. The gate was 18/20 paired successes. These are deterministic variations on one encounter. Gary made two decisions in total.

The original entrance motor bound the Goomba once and tried combinations of horizontal takeoff distance and A duration. Each candidate had a 150-frame timeout. An independent reader checked the enemy state and a 12-frame grounded finish beyond it. The terrain experiment below replaces this search and extends the landing check to slopes.

On the first benchmark pass median native planning time across the 40 directed orders was 407 ms. The slowest was 2.91 s. The game pauses during decisions and searches. This benchmark measures order fidelity within the encounter. Reaction deadlines and transfer to other terrain have separate gates.

[First benchmark, including every start, forecast, button sequence and native outcome](http://127.0.0.1:8791/directed-goomba/bench-txieiT/results.json) · [Gary's prompts, decisions and timings](http://127.0.0.1:8791/directed-goomba/session-x7tKKh/decisions.json)

## Reproduce locally

### Terrain transfer

The original motor failed all 40 stomp candidates from a stock 1-1 ledge with G1's feet 48 px below Mario's. It succeeded at sparing G1 there and at both orders over a constructed 32 px pit. The entrance results alone did not distinguish these cases.

The revised motor measures the grounded run-up in a private copy of the game. It samples takeoff frames up to the point Mario would walk off his support or meet the enemy. Relative height and closing speed rank the jump trials. The search varies A duration and airborne braking and can test stepping off a ledge. The emulator verifies the actual collision and landing. The order stays bound to the selected enemy slot. For a gap between Mario and G1, the finish must be on or beyond the far bank as well as past G1. A live spare requires the Goomba to have footing at the end. The evaluator checks Mario's descent and height at stomp contact and allows grounded movement on slopes.

| Starting position | Stomp | Spare |
|---|---|---|
| 1-1 ledge, G1 48 px lower and 93 px ahead | Stomped after a two-frame A press and airborne braking | Passed alive |
| 1-2 hillside, G1 15 px higher and 15 px ahead | Stomped | Passed alive |
| Same hillside eight frames earlier, G1 29 px higher and 10 px ahead | No verified move | No verified move |
| 1-1 controlled pit, 32 px wide, 80 px to near edge | Stomped and finished across | Passed alive and finished across |
| 1-1 controlled pit, 160 px wide, 16 px to near edge | No verified move | No verified move |

The ledge and hillside fixtures use ordinary inputs in stock courses. The pit fixtures change only the entrance's collision tiles in an unrecorded native test host. All scored movement uses ordinary controller input. Failed searches leave the live frame, controller mask, timeline, RAM and cartridge RAM unchanged. The test uses direct opposing orders to isolate the motor. Reachability is bounded to the tested maneuver library.

[Watch the ledge comparison](http://127.0.0.1:8791/directed-goomba/ledge/) · [Watch the hillside comparison](http://127.0.0.1:8791/directed-goomba/hillside/)

The revised motor also satisfied both orders on all 20 original entrance pairs. [Terrain-aware entrance regression](http://127.0.0.1:8791/directed-goomba/bench-1F74qs/results.json)

Run `cargo build --offline` and `node --test tests/directed-goomba.test.ts` to exercise all five terrain conditions. Use `npm run directed:goomba -- --terrain=ledge` or `--terrain=hillside` for the stock-course recordings.

### Entrance benchmark and live controls

With the native host built and the local ROM in place, run `npm run directed:goomba:bench` for the 20 paired starts and controls. Use `npm run directed:goomba -- --gary` with the dedicated Gary instance running to record a new paired replay. Omit `--gary` for the direct-order recording. Each invocation writes a new archive under `run/watch-1-1/directed-goomba/`. Serve `run/watch-1-1` on loopback port 8791 for the replay links. To give Mario orders directly, run `npm run directed:play -- --goomba` and open port 8799.
