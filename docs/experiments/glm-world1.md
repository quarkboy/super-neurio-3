# GLM 5.3 on World 1

This experiment measures whether GLM can play an unfamiliar SMB3 course using a text scene, timed controller scripts and checkpoint rewinds. Each encounter begins independently as Small Mario. A failure in an earlier level does not remove a later level from the trial.

| Encounters | Accepted scripts | Rewinds | Total decisions |
|---|---:|---:|---:|
| 1-1, 1-2, 1-3, 1-5, 1-6, roaming Hammer Bro | 100 | 60 | 180 |
| Fortress | 150 | 90 | 270 |
| 1-4 and the airship | 220 | 120 | 370 |

A script can run for 1–300 NES frames. All levels use the same language and forgiving parser. Each new trial clears Gary's conversation. Rewinds and rejected submissions count toward the decision cap. The clock starts when the game requests the first action and ends when the simulator confirms a clear or the attempt ends. The replay preserves the overlap between thinking and onscreen playback.

The six numbered courses require a goal card and the correct cleared panel. The fortress requires rubble on its completed map square. The roaming Hammer Bro must disappear from the map and award an inventory item. The airship requires Larry's wand-grab state. Taking a warp whistle does not satisfy a boss objective. Toad Houses and map minigames are outside this platforming benchmark.

The 1-1 and 1-2 starts use the existing controller routes. For the later encounters an unrecorded setup emulator places Mario on the appropriate map square, checks the native tile or map object, and enters it with the A button. The airship setup also advances the king's dialogue and boarding sequence. The trial emulator loads the entrance save, records controller inputs, and checks checkpoint fingerprints on rewind. The model only receives the scene, objective, parser feedback and recent history.

## Reproduce

Build the native host with `cargo build`. Select `z-ai/glm-5.3` on the dedicated Gary OpenRouter engine, enable **Only list current actions**, and leave auto-act off. Configure the local SDK WebSocket URL in the project's private `.env`. The OpenRouter request clock applies across the suite.

```sh
python3 scripts/world1-trial.py run/watch-1-1/glm-world1-trial
```

Use a new output directory for a new trial. Reusing a directory resumes after the completed courses listed in its `results.json`. Each course has a timed recording and a branch explorer. The index links to the active live viewer while the suite runs.

For an individual attempt, set `SCRIPT_ENCOUNTER` to `course` for 1-1 or to `course-1-2`, `course-1-3`, `course-1-4`, `course-1-fortress`, `course-1-5`, `course-1-6`, `course-1-hammer-bro`, or `course-1-airship` and run `npm run gary:live`. Set `SCRIPT_LIMIT`, `SCRIPT_REWIND_LIMIT` and `SCRIPT_DECISION_LIMIT` to reproduce the table above.

The entrance and completion checks use the US PRG1 map symbols and native game state. [PRG1 map symbols](https://github.com/captainsouthbird/smb3/blob/master/smb3.asm) · [Map completion logic](https://github.com/captainsouthbird/smb3/blob/master/PRG/prg012.asm) · [Koopaling state machine](https://github.com/captainsouthbird/smb3/blob/master/PRG/prg001.asm)

