use super::forecast::{coord, display_feet, on_deck, player_x, took_damage};
use super::{Fork, MoveTrace, Peek};
use serde::Serialize;

#[derive(Default)]
pub(super) struct NeutralCheck {
    pub(super) handoff: Option<NeutralHandoff>,
    pub(super) safe_through_horizon: bool,
    pub(super) safe_wait: Option<usize>,
    pub(super) frames: usize,
    pub(super) death: Option<usize>,
    pub(super) damage: Option<usize>,
    pub(super) rested: bool,
}

#[derive(Serialize)]
pub(super) struct NeutralHandoff {
    frames: usize,
    x: i32,
    feet: i32,
    grounded: bool,
}

pub(super) fn neutral_check(
    d: &Fork,
    prune: bool,
    measure_wait: bool,
    trace: MoveTrace,
) -> Result<NeutralCheck, String> {
    let mut trial = trace.trial("neutral", None);
    let mut fork = d.clone();
    let mut check = NeutralCheck::default();
    let feet = display_feet(d);
    let mut supported = prune && static_feet(d);
    let mut airborne = d.bus().peek(0xd8) != 0;
    for t in 1..=120 {
        let b = fork.bus();
        let (suit, flash, lost) = (b.peek(0xed), b.peek(0x552), b.peek(0x554));
        trial.tick(&mut fork, 0)?;
        check.frames = t;
        // Both checks release every button from the very same landing.
        // An early terminal event can leave this unknown; followups then
        // measures the full wait independently, preserving its old semantics.
        if measure_wait && check.safe_wait.is_none() && t <= 45 {
            if !stable(&fork) {
                check.safe_wait = Some(t - 1);
            } else if t == 45 {
                check.safe_wait = Some(t);
            }
        }
        let b = fork.bus();
        if b.peek(0xf1) != 0 {
            check.death = Some(t);
            break;
        }
        if b.peek(0x70a) == 0 || b.peek(0x7974) & 128 != 0 {
            break;
        }
        if check.damage.is_none() && took_damage(&fork, suit, flash, lost) {
            check.damage = Some(t);
        }
        // Preserve an executable prefix of the release we already simulated.
        // Return control at touchdown, or after a short wait on steady footing.
        let grounded = b.peek(0xd8) == 0;
        if check.handoff.is_none() && ((grounded && (airborne || t >= 24)) || t == 120) {
            check.handoff = Some(NeutralHandoff {
                frames: t,
                x: player_x(&fork),
                feet: display_feet(&fork),
                grounded,
            });
        }
        airborne = !grounded;
        check.safe_through_horizon = t == 120 && check.damage.is_none();
        supported = supported
            && b.peek(0x3de) == 0
            && b.peek(0x571) == 0
            && b.peek(0x575) == 0
            && display_feet(&fork) == feet
            && static_feet(&fork);
        if t == 120 && supported && b.peek(0xbd) == 0 && check.damage.is_none() {
            let x = player_x(&fork);
            // Leave a half-tile of solid footing on either side of the stopped player.
            check.rested = [x - 8, x + 8]
                .into_iter()
                .all(|px| tile(b, px, feet / 16).is_some_and(|t| kind(b, t) != b'.'));
        }
    }
    Ok(check)
}

#[derive(Serialize)]
pub struct Follow {
    #[serde(skip)]
    pub(super) wait_frames: usize,
    #[serde(skip)]
    pub(super) jump_frames: usize,
    #[serde(skip)]
    pub(super) recipes: usize,
    #[serde(skip_serializing_if = "std::ops::Not::not")]
    partial: bool,
    x: i32,
    landing_feet: Option<i32>,
    masks: Vec<u8>,
    exits: usize,
    pub(super) safe_wait: usize,
    card: bool,
    deck_exits: usize,
    deck_x: Option<i32>,
}

pub(super) struct FollowupOptions {
    pub(super) lanes: usize,
    pub(super) known: Option<[i32; 2]>,
    pub(super) safe_wait: Option<usize>,
    pub(super) immediate_evasion: bool,
    pub(super) threatened: bool,
    pub(super) swim: bool,
}

fn tile<B: Peek>(bus: B, x: i32, row: i32) -> Option<u8> {
    if !(0..3840).contains(&x) || !(0..27).contains(&row) {
        return None;
    }
    let col = x / 16;
    Some(bus.peek((0x6000 + (col / 16) * 432 + row * 16 + col % 16) as u16))
}

fn kind<B: Peek>(bus: B, t: u8) -> u8 {
    let q = u16::from(t >> 6);
    if t >= bus.peek(0x7e98 + q) {
        b'#'
    } else if t >= bus.peek(0x7e94 + q) {
        b'='
    } else {
        b'.'
    }
}

fn clipped<B: Peek>(bus: B, x: i32, row: i32) -> bool {
    if bus.peek(0x563) != 0 || bus.peek(0x3ef) != 0 {
        return false;
    }
    let solid = |a| kind(bus, bus.peek(a)) == b'#';
    if !solid(0x605) && !solid(0x606) {
        return false;
    }
    let l = x + 4;
    let r = x + 11;
    let empty = |px| tile(bus, px, row).is_some_and(|t| kind(bus, t) == b'.');
    empty(l)
        && empty(r)
        && ((solid(0x603) && tile(bus, l - 1, row) == Some(bus.peek(0x603)))
            || (solid(0x604) && tile(bus, r + 1, row) == Some(bus.peek(0x604))))
}

pub(super) fn moving_ceiling(d: &Fork) -> bool {
    let b = d.bus();
    b.peek(0x100) == 0xa0
        && b.peek(0x70a) != 0
        && b.peek(0x3de) == 0
        && matches!(b.peek(0x7a01), 3 | 4)
}

pub(super) fn static_feet(d: &Fork) -> bool {
    if !stable(d) || on_deck(d) {
        return false;
    }
    let b = d.bus();
    if moving_ceiling(d) {
        return true;
    }
    let feet = coord(d, 0xa2, 0x87) + 32;
    if feet % 16 != 0 || b.peek(0x3ef) != 0 {
        return false;
    }
    let x = player_x(d);
    [x - 4, x, x + 3]
        .into_iter()
        .any(|px| tile(b, px, feet / 16).is_some_and(|t| kind(b, t) != b'.'))
}

pub(super) fn stable(d: &Fork) -> bool {
    let b = d.bus();
    b.peek(0xd8) == 0
        && b.peek(0xf1) == 0
        && b.peek(0xce) == 0
        && b.peek(0x70a) != 0
        && (matches!(b.peek(0x100), 0xc0 | 0x80) || moving_ceiling(d))
        && !clipped(b, player_x(d) - 8, (coord(d, 0xa2, 0x87) + 32) / 16)
}

// Count tested single-move continuations. Keep the actual inputs for a witness
// so it can be selected at the following decision, even after menu grouping.
pub(super) fn followups(
    d: &Fork,
    opts: FollowupOptions,
    trace: MoveTrace,
) -> Result<Follow, String> {
    let FollowupOptions {
        lanes,
        known,
        safe_wait,
        immediate_evasion,
        threatened,
        swim,
    } = opts;
    let mut result = Follow {
        wait_frames: 0,
        jump_frames: 0,
        recipes: 0,
        partial: false,
        x: player_x(d),
        landing_feet: None,
        masks: Vec::new(),
        exits: 0,
        safe_wait: 0,
        card: false,
        deck_exits: 0,
        deck_x: None,
    };
    if let Some(frames) = safe_wait {
        result.safe_wait = frames;
    } else {
        let mut wait = d.clone();
        let mut trial = trace.trial("footing_wait", None);
        for t in 1..=45 {
            trial.tick(&mut wait, 0)?;
            result.wait_frames = t;
            if !stable(&wait) {
                break;
            }
            result.safe_wait = t;
        }
    }
    let recipes = [
        (0, 0, 30, 30),
        (0, 64, 30, 30),
        (0, 128, 30, 30),
        (1, 128, 32, 96),
        (1, 128, 6, 96),
        (8, 128, 30, 96),
        (1, 128, 24, 18),
        (1, 0, 28, 0),
        (1, 64, 28, 96),
        (12, 128, 30, 30),
        (1, 128, 36, 10),
    ];
    let hops = [
        (0, 64, 8, 38),
        (0, 128, 8, 38),
        (1, 64, 8, 39),
        (1, 128, 8, 39),
    ];
    let mut recipes =
        (if immediate_evasion || threatened { &recipes[..] } else { &recipes[3..] }).to_vec();
    if threatened {
        recipes.extend(hops);
    }
    let keep_shell = immediate_evasion && (0..5).any(|slot| d.bus().peek(0x661 + slot) == 4);
    // Water with no floor kills a released controller, and no jump recipe can
    // settle there. Repeated swim strokes are the continuation: count one as an
    // exit when Mario has been in the water and is unharmed after 72 frames.
    // Strokes at the surface bob him out of the water for a few frames.
    if swim && (d.bus().peek(0x575) != 0 || threatened) {
        for dir in [128u8, 0, 64] {
            let mut timing = trace.trial("escape", None);
            let mut probe = d.clone();
            let mut masks = Vec::with_capacity(72);
            let mut swam = false;
            let mut alive = true;
            for t in 0..72 {
                let mask = dir | u8::from(t % 8 < 3);
                let b = probe.bus();
                let (suit, flash, lost) = (b.peek(0xed), b.peek(0x552), b.peek(0x554));
                timing.tick(&mut probe, mask)?;
                masks.push(mask);
                let b = probe.bus();
                if b.peek(0xf1) != 0
                    || b.peek(0x70a) == 0
                    || took_damage(&probe, suit, flash, lost)
                {
                    alive = false;
                    break;
                }
                swam |= b.peek(0x575) != 0;
            }
            result.jump_frames += masks.len();
            result.recipes += 1;
            if alive && swam {
                result.exits += 1;
                if result.masks.is_empty() {
                    result.x = player_x(&probe);
                    result.masks = masks;
                }
            }
        }
        if result.exits > 0 {
            return Ok(result);
        }
    }
    let trial = |&(delay, dir, hold, drive): &(usize, u8, usize, usize)| {
        let mut timing = trace.trial(
            "escape",
            trace
                .rows
                .and_then(|_| recipes.iter().position(|r| *r == (delay, dir, hold, drive))),
        );
        let mut probe = d.clone();
        let mut masks = Vec::new();
        let mut air = false;
        let mut settled = 0;
        let mut deck_settled = 0;
        let mut unharmed = true;
        for t in 0..100 {
            let mask = if t < delay {
                0
            } else {
                (if t < delay + drive {
                    dir | 2
                } else if delay == 0 && keep_shell {
                    2
                } else {
                    0
                }) | u8::from(t < delay + hold)
            };
            let b = probe.bus();
            let (suit, flash, lost) = (b.peek(0xed), b.peek(0x552), b.peek(0x554));
            timing.tick(&mut probe, mask)?;
            if took_damage(&probe, suit, flash, lost) {
                return Ok((t + 1, None));
            }
            masks.push(mask);
            let b = probe.bus();
            if b.peek(0xf1) != 0 || b.peek(0x70a) == 0 {
                break;
            }
            let card = b.peek(0x7974) & 128 != 0;
            air |= b.peek(0xd8) != 0;
            settled = if air && static_feet(&probe) {
                settled + 1
            } else {
                0
            };
            deck_settled = if air && on_deck(&probe) && stable(&probe) {
                deck_settled + 1
            } else {
                0
            };
            if card || settled == 3 || deck_settled == 3 {
                let x = player_x(&probe);
                let feet = display_feet(&probe);
                let mut frames = masks.len();
                // Touchdown alone can be one frame before contact with an enemy.
                // Test reaction time after a rescue without consuming it in the offered move.
                if threatened && !card {
                    for _ in 0..18 {
                        let b = probe.bus();
                        let (suit, flash, lost) = (b.peek(0xed), b.peek(0x552), b.peek(0x554));
                        timing.tick(&mut probe, 0)?;
                        frames += 1;
                        if probe.bus().peek(0xf1) != 0 || took_damage(&probe, suit, flash, lost) {
                            unharmed = false;
                            break;
                        }
                    }
                }
                return Ok((
                    frames,
                    Some((
                        x,
                        feet,
                        masks,
                        card,
                        deck_settled == 3 && settled != 3,
                        unharmed,
                    )),
                ));
            }
        }
        Ok::<_, String>((masks.len(), None))
    };
    let run_wave = |wave: &[(usize, u8, usize, usize)]| {
        if lanes == 1 || wave.len() == 1 {
            return wave.iter().map(trial).collect::<Result<Vec<_>, _>>();
        }
        std::thread::scope(|scope| {
            let handles: Vec<_> = wave
                .chunks(wave.len().div_ceil(lanes))
                .map(|chunk| {
                    scope.spawn(move || chunk.iter().map(trial).collect::<Result<Vec<_>, _>>())
                })
                .collect();
            let mut out = Vec::with_capacity(wave.len());
            for handle in handles {
                out.extend(handle.join().map_err(|_| "Landing probe stopped")??);
            }
            Ok(out)
        })
    };
    // Preserve recipe priority even when later trials finish first. Probe the
    // first recipe alone, then widen when a landing is harder to find.
    let outcomes = if let Some([left, right]) = known {
        let mut out = Vec::new();
        for wave in std::iter::once(&recipes[..1]).chain(recipes[1..].chunks(lanes.min(4))) {
            let batch = run_wave(wave)?;
            for (_, landing) in &batch {
                if let Some((x, feet, masks, card, deck, true)) = landing
                    && (left..=right).contains(x)
                {
                    result.jump_frames = out.iter().chain(&batch).map(|(frames, _)| frames).sum();
                    result.recipes = out.len() + batch.len();
                    if *deck {
                        result.deck_exits = 1;
                        result.deck_x = Some(*x);
                    } else {
                        result.exits = 1;
                    }
                    result.x = *x;
                    result.landing_feet = Some(*feet);
                    result.masks = masks.clone();
                    result.card = *card;
                    result.partial = true;
                    return Ok(result);
                }
            }
            out.extend(batch);
        }
        out
    } else {
        run_wave(&recipes)?
    };
    for (frames, landing) in outcomes {
        result.jump_frames += frames;
        result.recipes += 1;
        let Some((x, feet, masks, card, deck, unharmed)) = landing else {
            continue;
        };
        if !unharmed {
            continue;
        }
        if deck {
            result.deck_exits += 1;
            if result.masks.is_empty() {
                result.masks = masks;
                result.x = x;
                result.landing_feet = Some(feet);
            }
            result.deck_x = Some(result.deck_x.map_or(x, |best| best.max(x)));
        } else {
            result.exits += 1;
            if result.masks.is_empty() || (!result.card && (card || x > result.x)) {
                result.masks = masks;
                result.x = x;
                result.card = card;
                result.landing_feet = Some(feet);
            }
        }
    }
    Ok(result)
}

// One more independently executable jump from the exact first touchdown, with
// neutral waits before takeoff to let the camera reveal a new platform.
pub(super) fn onward(d: &Fork, trace: MoveTrace) -> Result<Option<i32>, String> {
    let mut best = None;
    for (index, (delay, dir, hold)) in [
        (1, 128, 36),
        (1, 128, 10),
        (1, 0, 30),
        (5, 128, 28),
        (12, 128, 32),
        (1, 64, 30),
    ]
    .into_iter()
    .enumerate()
    {
        let mut trial = trace.trial("deck_onward", Some(index));
        let mut fork = d.clone();
        let mut air = false;
        let mut settled = 0;
        for t in 0..96 {
            let m = if t < delay {
                0
            } else {
                dir | 2 | u8::from(t < delay + hold)
            };
            trial.tick(&mut fork, m)?;
            if fork.bus().peek(0xf1) != 0 {
                break;
            }
            if t >= delay && fork.bus().peek(0xd8) != 0 {
                air = true;
            }
            if air && stable(&fork) {
                settled += 1;
                if settled == 3 {
                    if !on_deck(&fork) {
                        best = Some(best.unwrap_or(i32::MIN).max(player_x(&fork)));
                    }
                    break;
                }
            } else {
                settled = 0;
            }
        }
    }
    Ok(best)
}
