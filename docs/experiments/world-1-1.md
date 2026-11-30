# World 1-1 with zero inference latency

[Watch the 13-turn run on the local replay server](http://localhost:8791/jev-clear-13-turns/). It starts at the level entrance. Select a turn to inspect the request, both provider answers, the dispatched controller sequence, and the emulator's first applied frame.

| Measurement | Recorded result |
| --- | --- |
| Order | don't die and clear the level |
| Provider model | Jev 1.14.0 |
| Standard playable entrance | Frame 710, Mario at X=24 |
| Model calls / choice answers | 13 / 26 |
| First frame with a new inventory card and the card-hit flag | 2036 |
| First frame with map control on the cleared 1-1 panel | 2542 |
| Native frames verified / final lives | 2543 / 4 |

Each call offers left, neutral and right, together with A released, short repeated jumps, full repeated jumps, or a 15-frame delay followed by full jumps. Jev answers the two questions in parallel. Releasing A briefly on ground contact implements a repeat button. The control never checks an enemy, tile, pipe, or world coordinate. Each of the 13 replies was applied on the frame immediately following its observation. All level inputs came from those replies.

The scheduler checks for new contacts between turns. The successful configuration used a 160-pixel radius for a previously observed hazard and a 96-pixel horizontal radius for the card. The first relevant contact or expiry of the current turn prompts Jev. The scheduler has no movement or jump commands of its own.

## Previous losses

The two memory entries came from Jev's own earlier attempts. One records a lost life with a green fire Piranha Plant nearby. The other records an offscreen fall at a gap with a higher far bank. The matching uses actor type or the direction of the bank-height change. Neither entry contains a world position or a successful move. The local fault reports can reproduce the supplied data.

```sh
node scripts/loss-observations.ts \
  run/jev-entrance/neutral-5400-tuVCcT/traces/*.fault-1.json \
  run/jev-entrance/neutral-900-K7wyFs/traces/*.fault-1.json
```

## Performance

A 160-pixel card radius also produced a verified 15-turn clear. Mario overshot and returned for the card. In the featured 13-turn run the final observation put the card 94 pixels to Mario's right and 48 pixels above him. He collected it with right and full jumps. The emulator then played the course-clear and map-return sequence.

Five fresh runs with the 96-pixel settings produced two clears, one death, and two frame-limit expirations. The clears took 13 and 44 calls. The measured minimum applies to the experiments run on this ROM and entrance. The initial full-level experiments also compared fixed turns, single combined choices, jump hold lengths, move-result histories and controller timing variation. The featured run used deterministic controller timing throughout.

### How much did the jump timing matter?

Jev held right on all 13 turns. It selected full repeated jumps eight times and released A five times. Running right with uninterrupted full jumps from the identical entrance lost a life at X=1855. Switching one release at a time to full jumps while keeping every other recorded decision fixed caused four of the five variants to lose a life. Changing the fifth release still cleared.

In a separate comparison, 24 distinct random permutations kept the winning decision frames, direction, first and last actions, and total number of releases. One cleared, 22 lost a life, and one had yet to clear when the recording ended. This comparison measures how much the input timing mattered on one trajectory. The timing schedule was discovered during tuning on this entrance. Generalization to unseen encounters remains unmeasured.

The native recording for the featured run is `a87b7685-bafe-4490-8a63-edae869d62e4.jsonl`. Its sibling `.decisions.jsonl` contains the original questions and replies. [Download both traces and the independent audit from the local server](http://localhost:8791/jev-clear-13-turns/trace.zip). Extract the files and run `npm run replay -- /path/to/a87b7685-bafe-4490-8a63-edae869d62e4.jsonl` to verify using the local ROM.
