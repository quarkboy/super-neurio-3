# Neuro plays platformers, five seconds at a time

Can a player who sees only a text description write a short controller script, recognize what happened, and improve it on a second attempt? The first demonstration should show that whole loop in one encounter. The proof of concept ends with a 1-1 clear and a continuous, normal-speed replay of the scripts that earned it.

Codex plays the first trials through the same text interface we intend to give Neuro. The experiment uses a deterministic parser, the SMB3 state adapter and the existing NES host. Gary with Gemini Neon comes after the proof of concept. This path needs neither a decision model nor model training.

**Steps 1–6 completed.** Codex cleared 1-1 and 1-2 with player-chosen turns and forgiving parsing. Gary on Gemini 4 Neon independently cleared 1-1 over the Game SDK in 33 scripts and six rewinds. All three winning branches replayed continuously through the card award and cleared map panel. [Transfer and Gary replays](experiments/scripted-transfer-gary.md) · [First full-course performance](experiments/scripted-course.md) · [Turn-length and repair results](experiments/script-turn-study.md) · [Representation pilot](experiments/script-observation-study.md)

## One turn

1. Freeze the emulator at a frame boundary. Send the objective, the current scene, the previous turn's outcome and available rewind points. Teach the script syntax once at session start and make the short reference available again on request.
2. The player submits a script or rewinds to a previous turn start. Validate the entire submission before advancing a frame. A turn ID binds the submission to its snapshot. Duplicate submissions return the original receipt.
3. Run the accepted button sequence for its declared duration and pause. Stop early on loss of control through death or course clear, discard the unconsumed instructions, and report how many frames actually ran. On clear, record and verify the neutral-input transition through the card award and return to the map.
4. Give the player the new state and the frame offsets of observed events. Continuing accepts the current path provisionally. Rewinding restores the earlier game state and allows a different script. Keep the previous attempt readable so the player can use what she learned.

## A language small enough to put on one card

Start with two Lua-shaped calls, one per line. A small parser compiles them directly to NES button masks. A full Lua runtime adds little to the first experiment.

```lua
hold("RIGHT+B", 18)
hold("RIGHT+B+A", 14)
hold("RIGHT+B", 20)
wait(8)
```

This example takes exactly 60 frames, about one second. Each line gives the **complete** button state for its duration. On line three Mario releases A while continuing to run right. Adjacent holds containing A keep it down across the boundary. Another press requires a frame with A released. Pausing and resuming between scripts adds zero emulated frames.

Durations are positive integer frames. The script ends after the last line, so Neuro controls when she looks again. Start with a ceiling of 300 frames per submission, roughly five seconds. One frame is legal. Show both frames and approximate seconds in the receipt. Expose the ordinary NES buttons by name and reject contradictory directions. The first version is a sequence of timed inputs. If repeated failures show a need to react *within* a script, separately test one bounded condition such as holding a button set until landing or a specified frame limit. Score that version separately.

### When the script is almost right

Implement **error codes and self-correction first**. Then compare that mode with a small deterministic syntax repair pass. In both modes, one malformed line leaves the entire script unexecuted and the turn open. A resubmission for that turn needs only the corrected script. Syntax retries cost zero game frames and zero gameplay rewinds.

| Submission | Proposed response |
| --- | --- |
| `hold(“right+b”, 18` | In forgiving mode normalize quotes and button case, close the unambiguous trailing parenthesis, and run `hold("RIGHT+B", 18)`. The receipt shows the exact repair. |
| `hold("RIGHT+B")` | `E_DURATION_MISSING · line 1 · How many frames should these buttons be held? Example: hold("RIGHT+B", 12). 0 frames executed.` |
| `hold("JUMP", 12)` | `E_BUTTON_UNKNOWN · line 1 · JUMP is not a button name. A is the SMB3 jump button. 0 frames executed.` Neuro supplies the revision. |
| Two lines totaling 340 frames | `E_TURN_LIMIT · 340 requested, 300 available. Shorten this turn or split it. 0 frames executed.` |

Also accept a single unambiguous Markdown code fence. Preserve the submitted text, canonical script, repairs, errors and final applied inputs. An automatic repair must yield one interpretation while preserving the authored button tokens and durations under documented normalization. Missing numbers, ambiguous code blocks, conflicting directions and extra executable text get an error. Limit the response to the first actionable error, with the offending line and a valid syntax example. If errors repeat, show the two-call reference again.

Before gameplay, test a corpus covering clean scripts, harmless transcription mistakes, ambiguous intent and a bad last line after valid earlier lines. Require exact masks for every repaired case and zero frame advancement for every rejected case. During play compare strict parsing plus self-correction against forgiving parsing plus self-correction. Count repair rate, extra model turns and any accepted script whose meaning the player disputes. Choose the least intrusive mode that works with the actual player.

## What the player sees

Use a small annotated text map and a short numeric list together. The map shows the shape of platforms and space above and below Mario. The numbers preserve timing that would disappear if everything were rounded to 16-pixel tiles. A proposed packet, with **illustrative values**, looks like this:

```text
Turn 7 | World 1-1 | paused | objective: reach the goal card
Mario: small, grounded, moving right at 1.5 px/frame; vertical speed 0
Visible terrain (16 px/cell; right →, down ↓)
............
..M..g......
######...###
M Mario   g Goomba   # solid   . open   ? unknown
From Mario's front foot: floor ends 53 px right; next floor begins 101 px right.
Goomba: 48 px right of Mario's center; moving left at 0.5 px/frame.
Last turn: 24/24 frames; moved 29 px right; landed at +17f; still small.
Rewind points: turn 6, turn 5, level entrance.
```

Build both views from the same paused snapshot. Align terrain and actors to a documented origin. Include speed on each axis, facing, grounded/rising/falling, form, currently held buttons, and relevant walls, ceilings, one-way platforms and visible hazards. Mark unknown geometry and unmeasured velocity explicitly. Clip observations to the visible play area. Report collisions, a blocked run, pickup, damage or a missed landing only when supported by game evidence. A short event history matters after a long script because the final position alone can hide *when* a mistake occurred.

Calibrate against native frames with an operator looking at the pixels. In scored play the stand-in receives only the packet, language card and its own turn history. Keep old winning inputs, search tools, screenshots, future layout and scorer outputs out of that interface. Include a held-out encounter or approach speed because Codex has already worked on 1-1 in this project.

## Rewind and the victory replay

Store an entrance snapshot and a checkpoint for each turn start in a private session directory. Each attempt records its parent checkpoint, relative frame, original and canonical source, actual frame count, button masks and ending fingerprint. Restore both game and observation context on rewind. Previous failed attempts remain labeled as history. Reject a delayed submission for a superseded turn.

On clear, follow the parent links from the winning endpoint to the entrance. Compile those accepted script segments in order, including any early stop and the recorded map transition. Play that sequence from the entrance at native speed with SDL video and audio. The stream sidebar can highlight the current script line and buttons. Playback requires zero model calls, thinking pauses or intermediate loads. Offer the failed branches separately for viewers who want to see how the player learned.

Use the existing frame trace to compare button masks, serialized emulator-state CRC and video CRC against the winning branch at **every** relative frame. Verify the card and controllable map with the 1-1 panel cleared. Any mismatch fails the replay check and reports the first divergent frame.

## Experiment sequence

| Step | Deliverable | Evidence to advance |
| --- | --- | --- |
| 1. Frozen workbench | A local command starts an isolated 1-1 encounter, prints the language card and one text packet, and accepts a script or rewind. Use the native batch host and keep session checkpoints separate from operator saves. | Waiting advances zero frames. Test 1-, 60- and 300-frame scripts, repeated A holds, release/repress, invalid and duplicate submissions. Compare every mask with the authored input. |
| 2. One correction and one rewind | Codex plays the first Goomba from text. Exercise a malformed submission, a valid attempt, rewind and a revised attempt. Keep the full transcript. | The corrected submission starts at the identical turn hash. From the same starting state demonstrate a stomp and an alive bypass under opposing objectives. Score the original actor and survival past it. |
| 3. Test the representation | Use matched starts at the Goomba, first pipe and first gap. Compare a numeric description alone with the same description plus the text map. Split the starts and alternate which format is seen first. | Compare first-attempt success, rewind count and the player's explanation of each miss against the frame trace. Fix a bad coordinate or missing event before expanding the language. |
| 4. Test turn length and repair policy | Compare player-chosen lengths up to 300 frames with fixed 60-frame requests on the same tasks. Separately compare the two syntax modes. | Report gameplay submissions, syntax retries, rewound frames, first-attempt outcomes and wall time to clear. Run a repeat-run-and-jump baseline on the same starts. |
| 5. Finish and perform 1-1 | Codex plays from the playable entrance using only submitted scripts and turn-boundary rewinds. Proposed first budget: 40 accepted scripts and 10 rewinds. Preserve failures when the budget expires. | Verify the goal card, retained card and cleared map panel. Deliver the transcript, branch history and a watchable normal-speed replay with zero divergent frames. This is the proof-of-concept gate. |
| 6. Transfer, then connect Gary | Repeat the frozen interface on an unused layout or reserved starts. After the proof-of-concept gate, give Gary/Gemini Neon the same language card, text packets, errors and rewind action through the Game SDK. | Publish first-look results and compare Gary and Codex on the same starts and budgets. Measure model response time separately from gameplay. A slower writer can take longer without losing a frame of Mario time. |

The first implementation slice is steps 1 and 2. It should end with a small replay someone can watch, a visible syntax correction, and two genuinely different outcomes authored from the same text state.

## Implementation starting points

- Reuse native batch stepping and controller input, the isolated encounter host, and the existing entrance/Goomba/pipe/gap fixtures. [Native host](../src/main.rs) · [Encounter host](../scripts/encounter-host.ts) · [Fixture scorer](../scripts/fixtures.ts)
- Build a dedicated text renderer over measured SMB3 state. Keep its interface separate from the earlier policy menus. [State decoder](../service/smb3.ts)
- Reuse the trace fingerprints and SDL clock. Add accepted-branch export and paced playback as explicit deliverables. The existing trace verifier provides the frame comparison. [Frame trace](../src/trace.rs)
