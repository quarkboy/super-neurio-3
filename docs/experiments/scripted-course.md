# The first scripted World 1-1 clear

[Watch the 34.68-second performance with game audio and synchronized scripts](http://127.0.0.1:8791/scripted-course/). The player runs at NES speed, including the card animation and return to the map. The page also links to the other attempts.

Codex played from the first controllable frame at the entrance. Each turn used the text map, numeric geometry and preceding turn receipt. The player wrote the complete button sequence and chose its duration. Forgiving parsing was enabled. All submissions were valid as written. Setup used ordinary inputs to reach the entrance. The course itself used the authored scripts in the transcript. [All submitted scripts, rewinds and intentions](scripted-course-trial.json)

| Measure | Observed |
| --- | --- |
| Accepted submissions | 31 of the 40 budgeted |
| Turn-boundary rewinds | 6 of the 10 budgeted, discarding 387 frames |
| Scripts on the winning branch | 23 |
| Card contact | Relative frame 1,608, after 20 of the final script's 72 requested frames |
| Map ready | Relative frame 2,084, after 476 neutral frames |
| Map evidence | World 1, map operation 13, travel 0, Mario at (64,32), cleared tile 0, completion bit 0x80 |
| Inventory and lives | First card slot went from 0 to 1 and retained 1 on the map. Four lives at entrance and finish. |

Three rewinds followed deaths, two revised approaches to obstacles, and one corrected a missed card jump. At the raised gap, the receipt located the landing on the staircase at +42 frames and the loss of support at +48. The revised script jumped at +44. At the goal, the first running jump passed the card. The winning approach braked until Mario was at rest with the card seven pixels to the right, then jumped nearly straight up.

## What was verified

The first attempt to replay the winning branch from power-on diverged in serialized state on the first frame after a native save-state rewind. Across the complete initial branch, 1,586 of 2,084 state CRCs differed. All 2,084 frame-buffer CRCs and controller masks agreed. This mattered because the proof of concept requires the full emulator state to agree too.

Full-course rewinds now start a fresh native host and reconstruct the target checkpoint from the accepted inputs leading to it. The player still sees a single paused turn. The original 31 submissions and six rewinds reproduced all 31 original endpoint fingerprints. The exporter then followed the winning parent chain, recompiled the scripts, trimmed the last script at card contact, and added the recorded neutral transition. A fresh replay from boot checked the applied mask, serialized-state CRC and video CRC for every frame against that branch's native recordings, with zero divergence and zero intermediate loads. It verified 710 setup frames plus 2,084 course frames. The video starts immediately after setup.

## Reproduce locally

Use the project's local ROM, built host and Node environment. The exporter also uses FFmpeg with H.264 and AAC encoders.

```sh
node scripts/script-study.ts docs/experiments/scripted-course-trial.json
node scripts/script-performance.ts <session-directory>
```

The first command prints the session directory after checking the original endpoint fingerprints. The second verifies and exports the winning trace, MP4, synchronized player and branch viewer into a new performance directory. Open its `index.html` or serve that directory locally. To play the same trace through the native SDL window with audio, use the entrance frame printed by the exporter.

```sh
target/debug/nes-host "<local-rom>" --replay "<performance-directory>/winning.trace.jsonl" --watch-from 710
```

To play a fresh attempt yourself, use `npm run platformer -- --encounter=course --cadence=variable --forgiving`.

