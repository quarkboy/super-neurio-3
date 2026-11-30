# Can the player read a 1-1 encounter from text?

Codex played twelve short encounters on the US PRG1 ROM. Both observation formats gave enough information to stomp the first Goomba and cross the first gap at two different starts. The first pipe exposed a missing detail. Several scripts carried Mario over the pipe and onto a raised platform. The old receipt reported a landing without saying which surface he had reached.

| Matched start | First view | Numbers only, first attempt | Numbers and map, first attempt |
| --- | --- | --- | --- |
| Goomba A, stationary at entrance | Numbers | Stomped, 2 scripts | Stomped, 2 scripts |
| Goomba B, already moving right | Map | Stomped, 2 scripts | Stomped, 2 scripts |
| Pipe A, pressed against left wall | Map | Died beyond pipe, 3 scripts | Reached base floor, 3 scripts |
| Pipe B, 31 frames later against wall | Numbers | Died beyond pipe, 3 scripts | Alive on higher ground at budget, 3 scripts |
| Gap A, moving right at 2.5 px/frame | Numbers | Crossed, 1 script | Crossed, 1 script |
| Gap B, facing left with 1.375 px/frame rightward velocity | Map | Crossed, 1 script | Crossed, 1 script |

| Across six starts per format | Numbers only | Numbers and map |
| --- | ---: | ---: |
| Cleared on first attempt | 4/6 | 5/6 |
| Cleared after allowed retries | 6/6 | 6/6 |
| Rewinds | 2 | 1 |
| Frames rewound | 297 | 265 |
| Total accepted scripts, including failed branches | 14 | 13 |

## How the comparison worked

Each start was recreated from power-on with ordinary controller inputs. Within each pair the native turn-zero save files matched byte for byte. The player saw the objective, the assigned text view, and previous turn receipts. Both arms used the same strict parser, variable durations up to 300 frames per script, and a budget of three submissions per attempt with one rewind. A retry could reuse an earlier checkpoint. All opening scripts were chosen before any gameplay outcomes were inspected. When both representations led to the same choice, that choice was kept. In particular, all six paired opening scripts were identical.

The Goomba task required flattening the original actor and landing at least 24 px past it. The pipe task required reaching the **base floor** beyond the pipe. That criterion is narrower than simply getting past the plant. The gap task required reaching the opposite bank alive. Raw per-frame RAM confirmed every accepted branch. Both gap starts remained airborne across the four missing tiles and landed at world X=1229 or 1237. All four first pipe attempts reached a grounded position on the far side. Three still missed the stricter floor objective.

One stand-in played both sides and already knew 1-1. Alternating first exposure and locking opening decisions reduces some ordering effects. It cannot remove memory of the other format or of earlier play. Looking only at each start's first exposure gives 2/3 successes for numbers and 3/3 for the map. The single extra first-attempt success is a reason to examine the pipe, not evidence of a general advantage for the map.

## Why the pipe attempts missed

- **Pipe A, numbers only.** I expected a running jump to carry Mario over the plant and down to the ground. The trace shows landings at sprite origins (364,336), (391,336) and (503,352), then death. Mario had cleared the pipe and stayed above the base floor at Y=384. In the map arm I aimed for the opening beside the pipe and braked. That branch ended at (391,384).
- **Pipe B, numbers only.** I kept running when the receipt showed Mario falling with a Goomba below him. He landed at (504,352) and died farther right. The trace supports the overshoot. It does not identify the enemy that caused the death.
- **Pipe B, map.** I saw a Koopa ahead and jumped past it, expecting to descend. Mario continued over raised terrain and ended the third submission alive at (775,368). The map helped identify the immediate hazard, but I had already run past the place where I meant to land.
- **Retries.** In each failed branch I rewound to a plant observation, used walking speed across the lip, then braked. All three landed at base-floor Y=384, with X between 389 and 390. The native image shows Mario in the narrow opening between the pipe and the tall green platform.

## What changed after scoring

Both views now name visible solid and one-way surface tops with horizontal spans and elevations relative to the center of Mario's feet. For those spans, the left edge is inclusive and the right edge exclusive. Landing receipts now give the frame and world coordinates of Mario's feet, and report when he leaves a support without jumping. The former pipe-B receipt said only “landed” twice. With the same buttons, the revised receipt locates the second landing at feet (397,368), still 48 px above the base floor. The native regression test checks that example.

The twelve trials were replayed after these changes. Their native starting saves and all 27 submission endpoint fingerprints matched the archived values. This verifies identical gameplay under the recorded scripts. The revised observation wording still needs testing with fresh decisions. Keep both formats available for the next experiment comparing turn lengths and syntax repair.

## Replay and reproduce

[Watch the twelve original trials on the local replay server](http://127.0.0.1:8791/script-observation/). Select a pipe trial and use the attempt selector to inspect its earlier branches.

Run `node scripts/script-study.ts docs/experiments/script-observation-trials.json` from the project root after building the native host and supplying the local ROM. It verifies each starting save and submission endpoint, then prints the directory containing its journal and standalone replay. The journal includes the applied masks and per-frame scoring evidence. The checked-in files contain the authored scripts, intentions and original player-visible observations. [Scripts and verification fingerprints](script-observation-trials.json) · [Original packets in turn order within each trial](script-observation-packets.jsonl)

