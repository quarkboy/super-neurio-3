# Direct Mario at the first pipe

Mario starts running at 2.4375 pixels/frame toward the first 1-1 pipe. Its plant is extended 32 pixels. Choose one maneuver at a time using the local controls, or watch Gary and the three reference trials. The decision clock pauses between orders. [Play the encounter](http://127.0.0.1:8798/) · [First recorded Gary trial](http://127.0.0.1:8791/directed-pipe/first-gary/#gary)

| From the same starting machine state | Native outcome |
|---|---|
| Jump across now | The ordinary arc held A for 20 frames. Small Mario died on frame 29. |
| Jump across while avoiding the plant | A higher arc held A for 28 frames. Mario landed beyond the pipe at x=411. The maneuver ended at frame 53 after three supported frames. |
| Wait for retraction | With neutral input Mario coasted to the wall. The plant retracted on frame 83. Mario stayed there until the next order. |

The motor tests eight one-jump recipes with a retracted plant to compile a small library of connections from the approach onto the lip or beyond it. The plain crossing uses the ordinary recipe even when a private emulator predicts a fatal collision. Explicit avoidance evaluates alternative crossing arcs against the current native state. When none succeeds, the order returns a failure and advances zero frames. The authoritative emulator executes the chosen inputs and the runner verifies the resulting CPU RAM and cartridge RAM against the private prediction. This slice covers a single pipe and Small Mario.

The original Gary run used GLM 5.3 through the Mario OpenRouter profile. It waited for retraction (2.537 s to decide), ordered a crossing that landed on the lip (0.849 s), and issued another crossing that reached the far side (0.662 s). The recording includes every order, action outcome and game frame. For delay calibration a native regression switches the recorded ordinary jump to the higher jump after 0, 15, 30 or 60 frames. The first two cross. At the latter two delays Mario already died at frame 29. The SDK demonstration delivers its warning at the paused decision. Unpaused threat interrupts and level-wide graph building remain future increments.

From the project directory with the native host built and the supported ROM in place:

```sh
npm run directed:play
npm run directed:pipe -- --gary
```

The first command serves the interactive demo on loopback port 8798. The second writes the matched recordings and Gary run under the local replay server's `directed-pipe` directory. Run it without `--gary` for the three deterministic comparisons or use `--interactive` to record terminal decisions. Gary uses the SDK URL in the private project configuration. If the Mario profile is offline, launch its existing instance with `gary-instance.sh mario-3 --start-server`. The focused native tests run with `node --test tests/directed-pipe.test.ts`.
