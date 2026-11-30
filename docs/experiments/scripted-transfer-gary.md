# World 1-2 transfer and Gary's first scripted 1-1 clear

Codex cleared World 1-2 on its first **session** using the same two-call controller language. Gary then cleared 1-1 using its own scripts and rewind decisions over the Neuro Game SDK. Gary's OpenRouter response metadata identified the model as `google/gemini-4-neon`.

| Player and course | Submitted scripts | Rewinds | Winning scripts | Card frame | Map-ready frame |
| --- | ---: | ---: | ---: | ---: | ---: |
| Codex, 1-1 (step 5) | 31 | 6 | 23 | 1,608 | 2,084 |
| Codex, 1-2 | 30 | 3 | 26 | 1,646 | 2,152 |
| Gary, 1-1 | 33 | 6 | 26 | 1,672 | 2,178 |

All three used the text map, numeric scene, player-chosen lengths, forgiving syntax, and budgets of 40 submissions and 10 rewinds. Both 1-1 runs started from the same entrance. The earlier experiments gave Codex familiarity with 1-1 and the first part of 1-2. These are single-session results.

**World 1-2.** The general tile grid and surface spans represented slopes, overhead pipes and holes. The named pipe and gap summaries only cover the plains tileset. I crossed the first pipe-side hole from above, using a small block as a launch point. Two deaths on the steep hill led to a shorter jump, a change of direction and a stomp on the higher Goomba. The full course ended on the 1-2 panel at (128,32) with its completion bit set, the first card retained and a new card in slot two. [Watch World 1-2](http://127.0.0.1:8791/scripted-1-2/) · [Transfer transcript](scripted-course-1-2.json)

**Gary.** The SDK registered `submit_script` and `rewind`. The forced-action packet carried the current turn number, the same language card and scene, checkpoint IDs, recent results and remaining budget. The engine received text only. The operator viewer showed sampled native video while the game ran at NES speed and held the last frame during inference. Gary used six rewinds, including four on branches where Mario was still alive. It submitted 33 accepted scripts with no syntax retries. Its final script ran right for 20 frames and jumped. Contact on the seventeenth frame of the jump interrupted the remaining buttons. After 506 neutral frames the native map was ready at (64,32) with the clear bit set, card value 3 retained and four lives.

The 39 decisions took a median 5.81 s and a maximum 23.85 s from SDK request to action receipt. The session recording preserves these waits, failed attempts and revisions. It represents checkpoint restoration and rejections as one-second transitions. The separate movie includes all 2,178 frames on the winning branch plus game audio. Both winning movies passed the native controller-mask, serialized-state CRC and video CRC check from boot through map return. [Watch Gary's decisions and rewinds](http://127.0.0.1:8791/scripted-gary/) · [Winning run with sound](http://127.0.0.1:8791/scripted-gary/win/) · [Gary's scripts and measured decision times](gary-scripted-course.json)

## Run locally

The live runner now executes each script at uncapped emulator speed and sends the resulting observation to the SDK immediately. The viewer plays sampled frames on the NES clock. While a request is outstanding, “Thinking…” can appear alongside a moving Mario. If the queued footage runs out, Mario holds his last frame. Script text, results and rewinds appear when the viewer reaches them.

The first clear is also available with simulated overlapping timing. This edition uses Neon's original 39 response times and locally remeasured script execution and rewind times. All 33 script endpoint hashes matched the original. About 32 of the 254 seconds spent waiting for decisions overlapped moving footage. [Watch the reconstructed session](http://127.0.0.1:8791/scripted-gary/overlap/)

To play World 1-2 from its entrance, run `npm run platformer -- --encounter=course-1-2 --forgiving`. Setup reaches the entrance by clearing 1-1 and entering panel 2 with ordinary NES inputs.

For a live Gary session, run the dedicated Gary instance with the OpenRouter engine on `google/gemini-4-neon`, unpaused with auto-act off, and set `NEURO_SDK_WS_URL` to its local WebSocket port. Run `npm run gary:live` and open the printed viewer URL. The default port is 8792 and `SCRIPT_LIVE_PORT` selects another. The viewer stays available after the attempt. [Local live viewer](http://127.0.0.1:8792/)

At the end of each new live attempt, **Replay this session with thinking time** opens the recording. The runner also saves it under `run/script-play-*/gary-recording-*/index.html`. Playback uses the recorded SDK request, action receipt and viewer timestamps, including any time spent waiting at the entrance or after a rewind. **Next decision** skips a wait. Playback runs locally without Gary.

Live attempts allow 40 accepted scripts, 25 rewinds and 65 total decisions. Set `SCRIPT_REWIND_LIMIT=10` to use the original rewind budget. Each recording stores the configured rewind limit in its final event.

To use local inference, select an **OpenAI-compatible** engine in Gary and pass its ID from `list_engines` as `SCRIPT_GARY_ENGINE`. The Mario profile's `mario-local-qwen` engine uses llama.cpp at `http://127.0.0.1:8080/v1`, model alias `local`, and an 8192-token context. With that engine selected, run `SCRIPT_GARY_ENGINE=mario-local-qwen npm run gary:live`. For Ollama, use `http://127.0.0.1:11434/v1` and the exact installed model tag. Local URLs bypass Gary's OpenRouter request clock.

The Mario profile also has a CPU-only Gemma 4 12B Q4_K_M engine, `mario-local-gemma`. Its model alias is `gemma4-12b` at `http://127.0.0.1:8081/v1`. The GGUF lives on Fedora's filesystem. To start the server again after WSL shuts down, run the following in Fedora.

```sh
systemd-run --user --collect --unit=mario-gemma12b-cpu \
  "$HOME/src/llama.cpp/build/bin/llama-server" \
  --model "$HOME/models/Gemma-4-12B-Q4_K_M.gguf" --alias gemma4-12b \
  --host 127.0.0.1 --port 8081 --device none --n-gpu-layers 0 \
  --ctx-size 8192 --parallel 1 --threads 8 --batch-size 256 --ubatch-size 128 \
  --jinja --reasoning off
```

With Gemma selected in Gary, run `SCRIPT_GARY_ENGINE=mario-local-gemma npm run gary:live` for a full attempt. To release the model's RAM when finished, run `systemctl --user stop mario-gemma12b-cpu`. Saved recordings play independently of the model server.

Gary registers fresh script and rewind actions for each playable turn. The model supplies only the script text or destination checkpoint. The registered action identifies the turn, so a delayed action from before a rewind cannot apply to the new branch.

For the local 8K profile, enable **Only list current actions** in Gary. This keeps retired tool definitions from growing the system prompt every turn. Gary reserves 2,048 tokens for the response and budgets the remaining 6,144 for the prompt, game observation and history.

To reproduce either recorded run without model calls, pass its JSON transcript to `node scripts/script-study.ts`, then pass the printed session directory to `node scripts/script-performance.ts` to verify and render the movie. To regenerate the timed session recording, run `node scripts/script-gary-recording.ts <session-directory>`. For an older sequential Gary recording, append `--simulate-lookahead` to reconstruct how overlapping playback would have looked.

