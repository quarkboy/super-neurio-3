# Human-like Information & Risk Constraints (Exploration Notes)

Created November 27, 2026.

## Motivation

In the current course-motor prototype ([course-motor.ts](../service/course-motor.ts), [course_probe.rs](../src/course_probe.rs)), GLM 5.3 cleared all 9 World 1 encounters with high apparent reliability on single-shot trials. However, much of that survival rate comes from the motor giving the player **future simulation** (~3.5 seconds of deterministic NES lookahead) and **off-screen X-ray knowledge** (full room geometry and preloaded linked rooms), while **filtering out immediate deaths** on non-wait moves.

For Neuro-sama, authentic play requires a deliberate balance between:
- **Motor assistance** (handling subpixel NES button timing so the player chooses maneuvers rather than frame-by-frame inputs), and
- **Human-like visibility and risk** (the player only knows what is on screen right now, can misjudge jumps or enemies, and can genuinely lose lives from risky choices).

---

## Current Sources of Off-Screen / Future Information

| Mechanism | Where | Horizon / Scope | What It Leaks |
|---|---|---|---|
| **1st-step clone forecast** | `forecast()` in [course_probe.rs](../src/course_probe.rs) | Up to 108–120 frames (~1.8–2.0 s) | Simulates off-screen terrain, pits, moving platforms, and enemy spawns up to ~225 px past the current viewport (or +60 px in autoscrollers). |
| **2nd-step follow-up search** | `followups()` & `onward()` in [course_probe.rs](../src/course_probe.rs) | +100 frames after arrival (~3.5 s total) | Reveals platforms/decks that have not yet spawned on screen (e.g., 1-4 `wait60` predicting an approaching wooden platform past `camera + 256`). |
| **Post-arrival safety timers** | `safe_wait` (+45 f) & `neutral_death` (+120 f) in [course_probe.rs](../src/course_probe.rs) | +45 to +120 frames after arrival | Pre-computes future enemy collisions, spike-ceiling crushes, and autoscroll deaths before commitment. |
| **Immediate-death filtering** | `menu()` in [course-motor.ts](../service/course-motor.ts) | All non-`wait` moves | Drops any jump/run/tap/drop that dies or wall-clips during execution (`if (m.kind !== "wait" && (next.death \|\| next.wallClip)) continue`), leaving only safe or still-airborne moves. |
| **Whole-room X-ray map** | `CourseAtlas` & `roomRoutes()` in [course-motor.ts](../service/course-motor.ts) | Entire room (`cart[0x1b41..0x1bd0]`) | Exposes off-screen goal card / boss / pipe coordinates and `Static map: N platform changes from goal region` thousands of pixels ahead. |
| **Linked-room preloading** | `atlas()` in [course_probe.rs](../src/course_probe.rs) | Linked doors & pipes | Private clones enter doors/pipes at level start so menus can announce `"Mapped destination contains Boom Boom at x=2520"` before Mario ever enters. |

---

## Progressive Constraint Tiers to Explore

Rather than turning everything off at once, we can add flags to test a clean ladder of increasingly human-like modes:

### Tier 1 — No Whole-Room X-Ray (`--no-xray`)
- Remove `Static map: N platform changes from goal region`.
- Hide off-screen `Mapped <goal> at (x, y)` coordinates until the goal is within the visible viewport (`camera .. camera + 256`).
- Remove preloaded destination hints (`"Mapped destination contains ..."`), so doors and pipes must be discovered by entering them.
- Keep `scene` limited to currently visible terrain and currently active on-screen actors.

### Tier 2 — Viewport-Clipped Forecasts (`--visible-only`)
- Restrict clone forecasts to what is currently visible on the 256×240 screen (`x <= startCamera + 256` and `x >= startCamera`):
  - Stop or truncate move descriptions once a simulated path leaves the current visible viewport (e.g., `"Jump right off-screen"` instead of reporting an exact landing on an unseen platform).
  - Do not report newly spawned actors/platforms from past `startCamera + 256` inside `followups()` or `onward()`.
- Optionally replace exact `furthest x=...` lookahead with coarse local footing descriptions (or drop `followups()` entirely).

### Tier 3 — Drop 2-Step Lookahead & Death Prediction (`--no-lookahead`)
- Disable `check_next` (`followups()`), `onward()`, and `neutral_death` (or cap `safe_wait` to something short like 10 frames).
- Moves describe *intent and immediate target* (e.g., `"Short jump right toward platform at (x, y)"`, `"Long jump right"`, `"Wait 60 frames"`) rather than guaranteeing a safe 2-step exit.
- In autoscrollers and spike rooms, the player must read the current screen/scroll state and decide when to wait vs. move without a 120-frame death countdown.

### Tier 4 — Expose Risky & Fatal Moves (`--include-risky`)
- Remove or relax `if (m.kind !== "wait" && (next.death || next.wallClip)) continue` in [course-motor.ts](../service/course-motor.ts).
- Offer ordinary jumps/runs even when they collide with an enemy, fall into a pit, or bonk a ceiling — without pre-labeling them `"Unrecoverable fall"` (or only labeling obvious static hazards visible on screen).
- Preserve the motor's deterministic execution of the chosen maneuver while letting bad judgment actually cost Mario a life.

### Tier 5 — Real-Time / Unpaused Play (connects to Priority 5)
- Replace paused-clock decision making with live play, real inference latency, and a 30-frame reaction/replacement window.
- Combine with Tiers 1–4 so Neuro reacts to unfolding on-screen threats rather than inspecting a frozen lookahead tree.

---

## Suggested Experiment

Run a controlled ablation on World 1 (e.g., `1-1`, `1-3`, `1-4`, `1-6`, `1-fortress`, 5–10 trials per tier with a frozen motor) comparing:
1. **Baseline** (current motor)
2. **Tier 1** (`--no-xray`)
3. **Tier 2** (`--no-xray --visible-only`)
4. **Tier 3** (`--no-xray --visible-only --no-lookahead`)
5. **Tier 4** (`--include-risky`)

Track per-tier:
- Clear rate (`N / 10`),
- Cause of deaths (model misjudgment vs. off-screen surprise vs. missing motor move),
- Decision count and wall-clock time,
- Comparison between a strong reasoning model (`z-ai/glm-5.3`) and smaller/faster local models (`Qwen3 8B`, `Gemma 4 12B`).

This will directly measure how much of the current clear rate comes from the motor's crystal ball vs. the player's own spatial reasoning, and help pick the sweet spot for Neuro.
