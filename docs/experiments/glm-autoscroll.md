# What GLM sees in World 1-4

The original World 1-4 attempt ended after 123 scripts, 120 rewinds and 23m 32s. Its latest surviving checkpoint was frame 1,217. In 61 failed scripts GLM started at the entrance, where several scripts crossed the first gap and then ran on until Mario fell. This study asks which observations help GLM turn those successful movements into lasting progress.

## Comparison

Each trial starts Small Mario at the same native 1-4 entrance, clears Gary's conversation, and verifies the response model is `z-ai/glm-5.3`. GLM chooses both the buttons and the length of each script. It can rewind to any earlier living script endpoint. Every variant gets the same objective, script parser, emulator, camera-limit feedback and input budget within its phase. Terrain information is limited to the current viewport. Referenced movement measurements come from flat ground in 1-1.

| Observation | Change to what the game sends |
|---|---|
| control | Ordinary numeric scene, small ASCII map and recent actions |
| checkpoints | Explain when Mario earns a new rewind point |
| buttons | Explain buttons, neutral input, momentum and a fresh A press |
| physics | Supply measured standing jump heights, airtimes and running acceleration |
| reference | Combine checkpoints, short-turn timing, buttons, measured physics, labeled map, platform spans and movement trace |
| briefing | Describe autoscrolling, platforms, lower surfaces and the right screen boundary |
| map | Label ASCII rows with world heights, columns with letters, and individual actors and special tiles with symbols |
| platforms | Give visible surface intervals and foot position in the same world coordinates |
| history | Recall up to five executed attempts from the current checkpoint |
| trajectory | Sample Mario's position every 15 frames in the last script and at its endpoint |
| numeric | Give platform intervals and omit the map |
| short | Explain checkpoints and the time before GLM sees the next scene |
| handbook | Combine checkpoint, button and general level descriptions |
| spatial | Combine checkpoint and button descriptions with the labeled map and platform intervals |
| notebook | Combine checkpoint and timing descriptions, map, platform intervals, local history and level briefing |
| combined / json | Same mechanics and spatial aids, including history and motion trace, sent as prose or JSON |

Each of the 17 initial trials gets 12 decisions, including rewinds and rejections. The three highest scores and the control receive an independent repeat. Rank by verified clear, latest living checkpoint frame, highest surviving x, then fewer deaths. The moving camera makes elapsed level frames a useful early progress measure. A checkpoint may be airborne. The two finalists are selected by the worse of their two opening scores and get up to 220 scripts, 120 rewinds and 370 decisions. A clear requires the native goal card, the return to the World 1 map and the clear bit at the 1-4 panel.

A second comparison adds footing feedback to the best full-budget profile. Every rewind ID gets the observed stance and position of Mario's feet at that checkpoint. GLM sees the last grounded frame and position from its latest script and up to three other attempts from the same origin, including after a rewind. A regression replay confirms that Mario's last footing was at +68 frames in an entrance script that continued until death at +105. Two 24-decision comparisons reverse the order of the two profiles, followed by a full-budget attempt with the extra feedback.

The moving-platform comparison uses the better full-budget profile with or without footing history. The original map marked the wooden platform with one character and listed its velocity. The revised map draws its visible 48-pixel deck, lists the endpoints and top height, and explains its descent on contact. In the native replay at frame 303 the first deck occupies x=[318,366) with its top at y=319. [Native wooden-platform routines](https://github.com/captainsouthbird/smb3/blob/master/PRG/prg002.asm#L2432-L2453)

At frame 2,333 of the footing trial, GLM repeatedly restored a checkpoint reporting Mario as grounded with zero vertical velocity. Replaying its exact inputs with the deck observation revealed what was carrying him. His feet were at (1,375, 419) on a deck descending at 2.9375 px/frame. Another deck 84 px above his feet was moving left at 0.5 px/frame. These are present-state measurements GLM can use without being given a target platform or a script.

The matched landing probes begin at the first frame of that contact, course frame 2,287. Reconstructing the input branch from the entrance put Mario's feet at (1,369, 352). Advancing 46 neutral frames recreated the later position at (1,375, 419), including after rewind. Both versions get 12 decisions, the combined observation and footing history, and the usual full-course objective. Only the moving-deck observation changes. The local score requires GLM to end a surviving script grounded on a static surface beyond the original deck's right edge. The score is private to the evaluator. Each version plays twice in alternating order.

## Opening results

| Profile repeated | Latest living frame, first / repeat | Saved while grounded beyond the first gap, first / repeat |
|---|---:|---|
| Original screen with camera-limit feedback | 100 / 0 | no / no |
| Physics reference only | 300 / 145 | yes / no |
| Button, checkpoint and level handbook | 235 / 132 | yes / yes |
| Combined prose | 255 / 320 | yes / yes |

A zero means GLM never ended a script alive. For the grounded outcome we required an accepted, surviving checkpoint with the native scene reporting footing and Mario's x at least 224, the start of the first far bank. Across the single-run contrasts, the labeled ASCII map reached frame 231, platform intervals alone saved no checkpoint, and the same information set in JSON and prose reached frames 189 and 255 respectively. The JSON versus prose comparison has one opening trial per format.

## Full-course results

All five runs below used the same entrance and allowance. Each spent all 120 rewinds. All ended before collecting a card. The historical run preceded the explicit feedback about the right screen limit. Saved frame and saved x are independent maxima over surviving script endpoints. A later frame can describe Mario falling into a pit.

| Input | Latest saved frame | Furthest saved x | Decisions | Deaths | Wall time |
|---|---:|---:|---:|---:|---:|
| Original World 1 run | 1,217 | 739 | 244 | 115 | 23m 32s |
| Physics only | 500 | 469 | 250 | 107 | 24m 08s |
| Combined prose | 2,053 | 1,245 | 303 | 93 | 24m 47s |
| Combined with footing | 2,398 | 1,411 | 273 | 100 | 32m 55s |
| Combined with footing and moving decks | 2,456 | 1,448 | 290 | 86 | 32m 47s |

Footing reached frame 1,000 on decision 42, compared with decision 106 for combined prose and 225 for the historical run. The matched 24-decision opening runs had mixed results. The ordinary combined observation reached frames 203 and 158. Footing reached 200 and 203. There was one full-course run of each variant.

In the furthest full run the last grounded checkpoint came at frame 2,396, with Mario's feet at (1,394, 442) on a descending platform. At frame 2,456 they were at (1,456, 462) and he was falling. The extra 58 frames over the footing-only trial included the fall. [Full run replay](http://127.0.0.1:8791/glm-1-4-study/decks-combined-footing-decks/1-4/) · [Every observation](http://127.0.0.1:8791/glm-1-4-study/decks-combined-footing-decks/inputs.txt)

## Matched landing results

| Observation from the same native landing | Saved on a static ledge beyond the deck, first / repeat | Latest relative frame, first / repeat | Rewinds, first / repeat |
|---|---|---:|---:|
| Combined with footing | no / no | 125 / 55 | 5 / 5 |
| Combined with footing and moving decks | yes / yes | 180 / 271 | 4 / 4 |

In the first successful probe, GLM saved a checkpoint 80 frames after the start with its feet at (1,408, 304) on the upper static ledge. All four runs had 12 decisions. The paired trials support keeping the deck width, motion and riding information for 1-4. The course-level performance and the value of each individual field still have substantial sampling uncertainty. [First successful probe](http://127.0.0.1:8791/glm-1-4-study/landing1-combined-footing-decks/1-4/) · [Repeat](http://127.0.0.1:8791/glm-1-4-study/landing2-combined-footing-decks/1-4/) · [Matched footing-only probe](http://127.0.0.1:8791/glm-1-4-study/landing1-combined-footing/1-4/)

## Reproduce or watch

Use a fresh results directory for a new experiment. Running against an existing directory resumes completed trials. Configure the dedicated Gary OpenRouter engine and native host as described in [the World 1 benchmark](glm-world1.md).

```sh
python3 scripts/autoscroll-study.py run/watch-1-1/glm-1-4-study
python3 scripts/autoscroll-study.py run/watch-1-1/glm-1-4-study --footing-study
```

To run just the furthest full-course profile from the ordinary entrance:

```sh
SCRIPT_OBSERVATION_VARIANT=combined SCRIPT_OBSERVATION_FOOTING=1 SCRIPT_OBSERVATION_DECKS=1 \
  python3 scripts/world1-trial.py run/watch-1-1/glm-1-4-decks-repeat --only 1-4
```

For the matched probes, use the turns log of the recorded footing trial that produced checkpoint 72. The extractor validates each prefix against the original native positions and checks Mario is standing on a moving deck before writing the local snapshot.

```sh
node scripts/autoscroll-landing.ts run/script-play-WpVwYs/turns.jsonl 72 122 run/glm-1-4-deck-landing.state
python3 scripts/autoscroll-study.py run/watch-1-1/glm-1-4-study --deck-start run/glm-1-4-deck-landing.state
```

The local study dashboard links to each timed replay and the exact observation sent on each turn. A replay includes failed branches, rewinds and measured thinking time. The results file records limits, elapsed wall time and native completion evidence. [Study dashboard](http://127.0.0.1:8791/glm-1-4-study/) · [Results JSON](http://127.0.0.1:8791/glm-1-4-study/results.json)
