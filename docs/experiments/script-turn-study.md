# Step 4 · How often should the player have to write a script?

Use player-chosen turns up to 300 frames for the full-level trial. Both cadences cleared all six starts on the first attempt. Choosing when to look again took **9 submissions** across the six starts, compared with **15** at a fixed 60 frames. The blind repeat-jump controller cleared three. [Watch the trials](http://127.0.0.1:8791/script-turns/)

## Turn length

Codex played from the text map, numeric geometry, and previous turn receipt. Each encounter had two starts. Each start used byte-identical native saves across both player cadences and the baseline. The order alternated by start, with the other cadence played in the second block. Both player arms used the strict parser, up to five accepted submissions and 300 emulated frames per branch, plus one available rewind. A fixed script had to request exactly 60 frames, even when a terminal event would stop execution earlier. The variable player could submit 1–300 frames within the same remaining branch budget.

| Start | Variable scripts / frames played / wall seconds | Fixed scripts / frames played / wall seconds | Blind repeat jump |
| --- | --- | --- | --- |
| Goomba A, standing start | 2 / 103 / 42.5 | 2 / 116 / 12.2 | Passed the live Goomba |
| Goomba B, moving start | 1 / 70 / 5.5 | 2 / 70 / 10.5 | Stomped, frame 68 |
| Pipe A, earlier plant phase | 2 / 183 / 13.2 | 4 / 192 / 24.0 | Died, frame 32 |
| Pipe B, later plant phase | 2 / 167 / 12.2 | 3 / 159 / 17.3 | Died, frame 20 |
| Gap A, running approach | 1 / 77 / 6.0 | 2 / 77 / 10.8 | Crossed, frame 63 |
| Gap B, slower approach | 1 / 74 / 6.1 | 2 / 74 / 12.2 | Crossed, frame 58 |

Both gameplay arms had zero syntax retries, zero rewinds and zero rewound frames. The table includes the full wall time from the opening packet to the terminal receipt, including decision writing, tool transport and emulation. Median time was 9.2 s with variable turns and 12.2 s with fixed turns. The first variable Goomba trial includes a local file-handoff error before the first input reached the emulator. Timings describe this Codex session, and the controller counts are the more transferable measure. The automated baseline used nine 60-frame submissions, zero retries and zero rewound frames. Its median wall time among the three clears was 0.19 s, with no player response to wait for.

On Goomba B and both gaps, each cadence reached the identical final fingerprint for its paired start. The extra fixed submission simply continued through the landing. At pipe B, fixed turns actually finished eight game frames sooner. The plant was partly retracted at frame 60, so the next script included a wait followed by a jump. The variable run waited until the opening was visibly clear. Player-chosen timing saved a submission in that pair.

The baseline held RIGHT+B continuously and added A for 18 of every 19 frames, releasing it for one frame each cycle. It ran the same sequence from every start and preserved its phase across submission boundaries. Crossing these gaps gives little evidence for authored control. Both pipe starts distinguished the policies. The blind controller jumped into the encounter immediately and died. Both authored arms waited out the plant, crossed at walking speed and braked into the base-floor opening. The scorer also distinguished an actual stomp from a live bypass at Goomba A. [Variable pipe A](http://127.0.0.1:8791/script-turns/pipeA-variable.html#2) · [Blind pipe A](http://127.0.0.1:8791/script-turns/pipeA-baseline.html#1)

The same stand-in already knew these starts from step 3 and could reuse timing across arms. This measures turn overhead and execution on rehearsed encounters. Transfer to unfamiliar terrain remains open.

## Syntax repair

A separate experiment used eight spellings of one intended gap-crossing script. Each spelling ran against both parsers from the same native save with variable turns. For a rejection, the driver checked the error code, zero executed frames and identical paused view, then sent the explicit clean revision. The correction was scripted so all pairs had the same intended inputs.

| Submitted form | Strict | Forgiving |
| --- | --- | --- |
| Clean calls, or one Lua code fence (two cases) | Accepted both | Accepted both |
| Curly quotes, lowercase buttons, or one missing final parenthesis (three cases) | Requested a revision each time | Repaired all three |
| Missing duration, unknown button, or conflicting directions (three cases) | Requested a revision each time | Requested a revision each time |

Strict took **6 correction submissions** for 8 accepted gameplay scripts. Forgiving took **3 corrections** for 8 accepted scripts and automatically repaired 3/8 first submissions. All 16 runs landed at frame 79 with identical executed masks, canonical scripts and endpoint fingerprints. Every rejected attempt advanced zero frames and required zero gameplay rewinds. All repaired moves matched the specified intent. Automated median wall time to clear was 0.21 s in each mode, including immediate resubmission where needed. The deliberately seeded cases establish what the parser can repair. Neuro's actual typo rate and correction latency remain unmeasured.

For step 5, enable forgiving parsing, show each repair in the receipt, and keep explicit correction for ambiguous input. Use variable turns, the text map and numeric surface spans. The next gate is the goal card, return to the cleared 1-1 panel and continuous replay of the accepted branch.

## Reproduce

From the repo root in Fedora WSL with the native host built and the local ROM in place:

```sh
node scripts/script-study.ts docs/experiments/script-turn-trials.json
node scripts/script-controls-study.ts baseline
node scripts/script-controls-study.ts repair
```

The first command replays all 24 authored submissions and checks every submission endpoint and starting save against the original run. The manifest includes turn order, submitted text, reasoning and observed timings. The two control commands print one JSON record per trial, including the directory holding its journal and standalone replay. [Authored trials and measurements](script-turn-trials.json) · [Baseline and repair cases](../../scripts/script-controls-study.ts)

