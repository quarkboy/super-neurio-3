# Jev gameplay image experiment

We ran 105 Jev episodes, 52 deterministic controller episodes, and 16 separate perception requests using the local US PRG1 game and the hosted `jev-1.14.0` model. Images usually let Jev tell which side of Mario contained a gap. They did not consistently improve landing rates.

## Gameplay

Each comparison started from identical RAM, cartridge RAM, and rendered pixels. The harness checked a hash after restoring each checkpoint, rotated the three provider conditions, and froze emulation during inference. Each turn lasted 18 emulated frames. All conditions used one Choice question with the same twelve controller options. Success required Mario to be airborne over the opening and then grounded alive beyond the far edge within 144 frames. The scorer sampled RAM every frame.

- **Text** received the normal structured player view including position, motion, terrain and nearby actors.
- **Image** received one complete unannotated game screen per decision. The order, turn length and name of the preceding choice were still text. No RAM, coordinates, velocity, or prior image was in this condition.
- **Both** received that same screen and the structured view. Jev's image input uses an asset reference and an opt-in header. Each native 256×240 emulator JPEG was enlarged to 512×480 using nearest-neighbor scaling and encoded as JPEG. [TypeSafe image documentation](https://docs.typesafe.ai/images)

| Starting conditions and order | Text | Image | Both | Always right + full jumps |
| --- | ---: | ---: | ---: | ---: |
| 1-1, three standard approaches, cross the gap | 6/6 | 6/6 | 6/6 | 3/3 |
| 1-2, three approaches to the narrow gap beside the pipe, cross the gap | 0/6 | 0/6 | 0/6 | 0/3 |
| 1-1, three earlier approaches, cross the gap | 6/6 | 6/6 | 6/6 | 3/3 |
| 1-1, six further-back approaches, explore to the right and stay alive | 11/12 | 12/12 | 9/12 | 6/6 |
| 1-1, moving left at X=1042, explore to the right and stay alive | 0/5 | 0/5 | 1/5 | 0/1 |

On the first two rows **all 150 Jev replies selected the same move**, right with repeated full jumps. At the pipe-side gap, the three initial X positions were 550, 580, and 600. These are late approaches. The runs do not establish that any of them admits a safe crossing with these controls.

For the final row we used local controller trials to find a checkpoint where full jumps fail and another stable menu choice succeeds, before querying Jev there. Mario started at X=1042 with horizontal velocity −1.3125 px/frame after 44 frames of steering left. Always choosing delayed right jumps succeeded. The only successful Jev run opened with a short right jump, then switched to full jumps for the remaining five turns. This is an exploratory, deliberately timing-sensitive case. Five retries from one snapshot give little basis for estimating transfer to other gaps.

## Perception

A fresh image-only Choice asked which side of Mario contained the nearest visible break in the ground, allowing “none.” It received six approach frames from the first two rows and two gap-free entrances. The eight images were also tested horizontally mirrored. No controller, order, level ID, coordinates, filenames or label history entered the request.

| Frames | Correct |
| --- | ---: |
| Six original gap approaches | 6/6 |
| Same six mirrored | 5/6 |
| Two entrances, original and mirrored | 4/4 |

Jev answered “none” on the mirrored 1-1 approach from X=1011, where the near edge is visible and the far bank is offscreen. The 15/16 result measures direction or absence on eight underlying scenes. It does not measure distance estimation, landing prediction or motor timing.

## Time per decision

The primary suite produced 50 successful API responses in each condition. The end-to-end interval below starts before screenshot preparation and ends after the response is decoded. It excludes emulation, prompting by a higher-level model and dispatch to the controller.

| Input | Median decision | 90th percentile | Median API round trip | Median input tokens |
| --- | ---: | ---: | ---: | ---: |
| Text | 93 ms | 114 ms | 93 ms | 913 |
| Image | 213 ms | 262 ms | 191 ms | 1,408 |
| Both | 215 ms | 239 ms | 191 ms | 1,637 |

These measurements apply to this client, network, encoder and run. At NES speed, the roughly 120 ms difference between the text and image medians would consume about seven additional game frames in a live, unpaused loop.

## Reproduce

Run with the local ROM, built native host, and configured TypeSafe key. Raw save states, decisions, and frames stay under the ignored output directories. Image conditions send the current game screen to TypeSafe. Choose new output directories for fresh samples. A repeat with the same directory resumes completed episodes.

```sh
node --env-file=.env scripts/vision-gap.ts run/vision-gap-v1 all
node --env-file=.env scripts/vision-gap.ts run/vision-gap-early all --early
node --env-file=.env scripts/vision-gap.ts run/vision-gap-timing all --timing
node --env-file=.env scripts/vision-gap.ts run/vision-gap-reversal all --reversal
node --env-file=.env scripts/vision-grounding.ts run/vision-gap-v1
node scripts/summarize-vision.ts run/vision-gap-v1 run/vision-gap-early run/vision-gap-timing run/vision-gap-reversal
node scripts/publish-encounters.ts run/watch-1-1/vision run/vision-gap-v1 run/vision-gap-early run/vision-gap-timing run/vision-gap-reversal
```

