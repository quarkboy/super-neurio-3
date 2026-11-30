# Seven OpenRouter models play World 1-1

Each attempt began with fresh actor context over Gary’s Neuro Game SDK connection. All runs shared the same entrance fingerprint, text observation, objective and forgiving button-script parser. The standard budget allowed 40 accepted scripts, 10 rewinds and 65 decisions, with a 120-second deadline per request.

The elapsed clock ran from the first SDK request until the emulator verified the retained goal card and cleared 1-1 panel, or until the attempt ended. It includes all SDK response time, emulation, invalid submissions and checkpoint restoration. The viewer clock includes any queued footage through the final frame. Emulator boot, model switching and replay export fall outside both clocks.

| OpenRouter player | Outcome | Elapsed | SDK thinking | Viewer | Scripts | Rewinds | Rejections |
| --- | --- | ---: | ---: | ---: | ---: | ---: | ---: |
| [google/gemini-4-hydrogen](http://127.0.0.1:8791/model-comparison-20261121-191002/gemini-4-hydrogen/) | Cleared | 3:37.9 | 3:12.7 | 3:47.0 | 37 | 8 | 0 |
| [z-ai/glm-5.3](http://127.0.0.1:8791/model-comparison-20261121-191002/glm-5.3/) | Attempt budget reached | 1:08.2 | 0:51.8 | 1:09.3 | 14 | 10 | 0 |
| [deepseek/deepseek-v4.1-flash](http://127.0.0.1:8791/model-comparison-20261121-191002/deepseek-v4.1-flash/) | Attempt budget reached | 1:40.3 | 1:26.7 | 1:42.2 | 14 | 10 | 0 |
| [openai/gpt-6.1-terra](http://127.0.0.1:8791/model-comparison-20261121-191002/gpt-6.1-terra/) | Cleared | 2:08.2 | 1:48.2 | 2:17.2 | 31 | 6 | 0 |
| [openai/gpt-6-luna](http://127.0.0.1:8791/model-comparison-20261121-191002/gpt-6-luna/) | Attempt budget reached | 4:00.3 | 3:50.2 | 4:00.3 | 16 | 5 | 44 |
| [openai/gpt-6.2-astra](http://127.0.0.1:8791/model-comparison-20261121-191002/gpt-6.2-astra/) | Attempt budget reached | 2:16.8 | 1:49.2 | 2:17.9 | 28 | 10 | 7 |
| [anthropic/claude-fable-5.2](http://127.0.0.1:8791/model-comparison-20261121-191002/claude-fable-5.2/) | Cleared | 4:11.1 | 3:54.9 | 4:20.4 | 25 | 4 | 0 |
| [openai/gpt-6.2-astra (with clock)](http://127.0.0.1:8791/model-comparison-20261121-191002/gpt-6.2-astra-clock/) | Cleared | 1:48.6 | 1:27.5 | 1:59.8 | 31 | 3 | 0 |

Responses were checked against the model identifiers in Gary’s generation events. Astra played twice, once before and once after the rolling request cap. Each other model played once. Replays include every submitted script, rewind and thinking interval.

GPT-6.2 Astra and Claude Fable 5.2 served as the two controls under the same budgets.

Luna used all 65 decisions. Gary rejected 42 requests carrying an old turn number and two unavailable actions. OpenRouter also returned HTTP 429 for its 20-requests-per-minute limit on Luna. The pending request was resumed twice. The elapsed and SDK thinking columns include the rate-limit waits.

[All session replays](http://127.0.0.1:8791/model-comparison-20261121-191002/) · [Measured timings and map evidence](gary-model-comparison.json)

For a follow-up trial, raise the rewind limit and keep the other settings fixed. Both GLM and DeepSeek exhausted their ten rewinds with only 14 of 40 scripts used in this trial.

## Rolling request clock

The dedicated Gary profile reserves a slot immediately before each OpenRouter inference HTTP dispatch, including transport retries. It holds a request while 20 timestamps are inside the preceding 60 seconds. The profile persists these timestamps across model switches. Queue time counts toward the run and replay clocks.

- anthropic/claude-fable-5.2 dispatched 29 requests, peaking at 10 in a rolling minute. Gary logged 0 provider errors and rejected 0 stale turn IDs.
- openai/gpt-6.2-astra dispatched 34 requests, peaking at 20 in a rolling minute. Gary logged 0 provider errors and rejected 0 stale turn IDs.

The original Astra run encountered two rate-limit pauses and seven stale turn IDs. For example, on turn 24 it submitted turn 22 four times. Those rejections advanced zero frames. The first Fable connection failed before any decision because the provider rejected required tool selection. The scored Fable trial started fresh with automatic tool selection, the same force prompt, and the same available game actions.

## GLM and DeepSeek with 25 rewinds

Both repeats used the wall-clip landing feedback and the rolling 20-request clock. The rewind limit rose from 10 to 25. The entrance, objective, script language, 40-script limit, 65-decision limit and 120-second request deadline matched the original trials. Elapsed time includes thinking, throttling, simulation, rejected actions and rewinds.

| Model and replay | Result | Elapsed | Waiting for decisions | Viewer | Scripts | Rewinds | Rejections |
| --- | --- | ---: | ---: | ---: | ---: | ---: | ---: |
| [z-ai/glm-5.3](http://127.0.0.1:8791/model-comparison-20261121-191002/glm-5.3-rewind25/) | Cleared | 2:20.0 | 2:01.2 | 2:28.2 | 37 | 6 | 0 |
| [deepseek/deepseek-v4.1-flash](http://127.0.0.1:8791/model-comparison-20261121-191002/deepseek-v4.1-flash-rewind25/) | Script limit | 4:48.5 | 3:59.7 | 4:49.7 | 40 | 23 | 0 |
