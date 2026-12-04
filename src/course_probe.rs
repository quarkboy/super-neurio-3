//! Input-only forecasts from the live NES. All speculative state stays in clones.
use base64::{Engine, engine::general_purpose::STANDARD};
use std::collections::{HashMap, HashSet, VecDeque};
use std::sync::Mutex;
use std::time::{Duration, Instant};
use std::sync::atomic::{AtomicUsize, Ordering};
use serde::{Deserialize, Serialize};
use super::fork::{Fork, Peek};
use tetanes_core::control_deck::ControlDeck;
pub(crate) mod vblank;

#[derive(Deserialize, Debug)]
pub struct Maneuver {
    masks: Vec<u8>,
    jump: bool,
    #[serde(default)]
    pause_on_footing: bool,
    #[serde(default)]
    stop_on_shell_brick: Option<u8>,
    #[serde(default)]
    check_next: bool,
    #[serde(default)]
    immediate_evasion: bool,
    // Accept swim strokes as the continuation after this move. The director
    // sets it once Mario is already in water or has no dry way forward.
    #[serde(default)]
    swim_follow: bool,
    #[serde(default)]
    prune_resting: bool,
    // Stop after demonstrating a landing in familiar terrain, even when
    // RNG requires us to keep neutral survival and escape evidence separate.
    #[serde(default)]
    first_known_escape: bool,
    #[serde(default)]
    known_landing_x: Option<[i32; 2]>,
    #[serde(default)]
    skip_onward: bool,
    #[serde(default)]
    scroll_window: bool,
    #[serde(default)]
    map: bool,
    #[serde(default)]
    rng_samples: usize,
}
#[derive(Serialize)]
struct RngSummary {
    #[serde(skip_serializing_if = "Vec::is_empty")]
    exit_contacts: Vec<[i32; 2]>,
    samples: usize,
    survived: usize,
    damaged: usize,
    grounded: usize,
    boss_hits: usize,
    objectives: usize,
    end_spread: i32,
}
#[derive(Serialize)]
pub struct Snapshot {
    ram: String,
    cart: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    junction: Option<u8>,
}
#[derive(Serialize)]
pub struct Forecast {
    #[serde(skip)]
    retained: Option<Box<Fork>>,
    #[serde(rename = "grounded_wait", skip_serializing_if = "Option::is_none")]
    measured_wait: Option<usize>,
    #[serde(skip_serializing_if = "is_zero")]
    neutral_frames: usize,
    #[serde(skip_serializing_if = "Option::is_none")]
    neutral_handoff: Option<NeutralHandoff>,
    #[serde(skip_serializing_if = "Option::is_none")]
    landing_profile: Option<LandingProfile>,
    #[serde(flatten)]
    memory: Snapshot,
    frames: usize,
    deck: bool,
    onward: Option<i32>,
    card: bool,
    follow: Option<Follow>,
    neutral_death: Option<usize>,
    #[serde(skip_serializing_if = "Option::is_none")]
    neutral_damage: Option<usize>,
    #[serde(skip_serializing_if = "std::ops::Not::not")]
    rested: bool,
    #[serde(skip_serializing_if = "std::ops::Not::not")]
    neutral_safe: bool,
    #[serde(flatten)]
    path: CoursePath,
    #[serde(skip_serializing_if = "Option::is_none")]
    rng: Option<RngSummary>,
}
#[derive(Default)]
struct NeutralCheck {
    handoff: Option<NeutralHandoff>,
    safe_through_horizon: bool,
    safe_wait: Option<usize>,
    frames: usize,
    death: Option<usize>,
    damage: Option<usize>,
    rested: bool,
}

#[derive(Serialize)]
struct NeutralHandoff {
    frames: usize,
    x: i32,
    feet: i32,
    grounded: bool,
}

fn neutral_check(d: &Fork, prune: bool, measure_wait: bool, trace: MoveTrace) -> Result<NeutralCheck, String> {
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
                frames: t, x: player_x(&fork), feet: display_feet(&fork), grounded,
            });
        }
        airborne = !grounded;
        check.safe_through_horizon = t == 120 && check.damage.is_none();
        supported = supported && b.peek(0x3de) == 0 && b.peek(0x571) == 0
            && b.peek(0x575) == 0 && display_feet(&fork) == feet && static_feet(&fork);
        if t == 120 && supported && b.peek(0xbd) == 0 && check.damage.is_none() {
            let x = player_x(&fork);
            // Leave a half-tile of solid footing on either side of the stopped player.
            check.rested = [x - 8, x + 8].into_iter().all(|px| {
                super::landing_probe::tile(b, px, feet / 16)
                    .is_some_and(|tile| super::landing_probe::kind(b, tile) != b'.')
            });
        }
    }
    Ok(check)
}
#[derive(Serialize)]
struct Follow {
    #[serde(skip)]
    wait_frames: usize,
    #[serde(skip)]
    jump_frames: usize,
    #[serde(skip)]
    recipes: usize,
    #[serde(skip_serializing_if = "std::ops::Not::not")]
    partial: bool,
    x: i32,
    landing_feet: Option<i32>,
    masks: Vec<u8>,
    exits: usize,
    safe_wait: usize,
    card: bool,
    deck_exits: usize,
    deck_x: Option<i32>,
}

fn moving_ceiling(d: &Fork) -> bool {
    let b = d.bus();
    b.peek(0x100) == 0xa0 && b.peek(0x70a) != 0 && b.peek(0x3de) == 0 && matches!(b.peek(0x7a01), 3 | 4)
}
fn static_feet(d: &Fork) -> bool {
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
    [x - 4, x, x + 3].into_iter().any(|px| {
        super::landing_probe::tile(b, px, feet / 16)
            .is_some_and(|tile| super::landing_probe::kind(b, tile) != b'.')
    })
}

// Count tested single-move continuations. Keep the actual inputs for a witness
// so it can be selected at the following decision, even after menu grouping.
fn followups(d: &Fork, lanes: usize, known: Option<[i32; 2]>, safe_wait: Option<usize>, immediate_evasion: bool, threatened: bool, swim: bool, trace: MoveTrace) -> Result<Follow, String> {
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
    let hops = [(0, 64, 8, 38), (0, 128, 8, 38), (1, 64, 8, 39), (1, 128, 8, 39)];
    let mut recipes = (if immediate_evasion || threatened { &recipes[..] } else { &recipes[3..] }).to_vec();
    if threatened { recipes.extend(hops); }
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
                if b.peek(0xf1) != 0 || b.peek(0x70a) == 0 || took_damage(&probe, suit, flash, lost) {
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
        let mut timing = trace.trial("escape", trace.rows.and_then(|_| recipes.iter().position(|r| *r == (delay, dir, hold, drive))));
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
                (if t < delay + drive { dir | 2 } else if delay == 0 && keep_shell { 2 } else { 0 }) | u8::from(t < delay + hold)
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
                return Ok((frames, Some((x, feet, masks, card, deck_settled == 3 && settled != 3, unharmed))));
            }
        }
        Ok::<_, String>((masks.len(), None))
    };
    let run_wave = |wave: &[(usize, u8, usize, usize)]| {
        if lanes == 1 || wave.len() == 1 {
            return wave.iter().map(trial).collect::<Result<Vec<_>, _>>();
        }
        std::thread::scope(|scope| {
            let handles: Vec<_> = wave.chunks(wave.len().div_ceil(lanes)).map(|chunk|
                scope.spawn(move || chunk.iter().map(trial).collect::<Result<Vec<_>, _>>())
            ).collect();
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
                    && (left..=right).contains(x) {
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
        let Some((x, feet, masks, card, deck, unharmed)) = landing else { continue; };
        if !unharmed { continue; }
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
fn snapshot(d: &Fork) -> Snapshot {
    let b = d.bus();
    let bytes = |lo, hi| STANDARD.encode((lo..hi).map(|a| b.peek(a)).collect::<Vec<_>>());
    Snapshot {
        junction: None,
        ram: bytes(0, 0x800),
        cart: bytes(0x6000, 0x8000),
    }
}
fn coord(d: &Fork, lo: u16, hi: u16) -> i32 {
    i32::from(d.bus().peek(lo)) + 256 * i32::from(d.bus().peek(hi))
}
fn y_coord(d: &Fork, lo: u16, hi: u16) -> i32 {
    i32::from(d.bus().peek(lo)) + 256 * i32::from(d.bus().peek(hi) as i8)
}
fn player_x(d: &Fork) -> i32 {
    coord(d, 0x90, 0x75) + 8
}
fn display_feet(d: &Fork) -> i32 {
    let feet = y_coord(d, 0xa2, 0x87) + 32;
    let b = d.bus();
    if moving_ceiling(d) {
        feet + 239 - i32::from(b.peek(0xfc))
    } else {
        feet
    }
}
fn on_deck(d: &Fork) -> bool {
    let b = d.bus();
    let x = player_x(d);
    let feet = coord(d, 0xa2, 0x87) + 32;
    (0..5).any(|i| {
        matches!(
            b.peek(0x671 + i),
            0x26 | 0x27 | 0x28 | 0x36 | 0x37 | 0x38 | 0x3a | 0x3c | 0x3e | 0x44 | 0x54
        ) && b.peek(0x661 + i) == 2
            && (coord(d, 0x91 + i, 0x76 + i) - 4..coord(d, 0x91 + i, 0x76 + i) + 52).contains(&x)
            && (feet - (coord(d, 0xa3 + i, 0x88 + i) + 1)).abs() <= 2
            && b.peek(0xd8) == 0
    })
}
fn tick(d: &mut Fork, mask: u8) -> Result<(), String> {
    d.tick_exact_clock(mask)
}

mod scroll;
mod prefix;
#[cfg(test)]
mod prefix_experiment;
pub use scroll::scroll_route;
fn stable(d: &Fork) -> bool {
    let b = d.bus();
    b.peek(0xd8) == 0
        && b.peek(0xf1) == 0
        && b.peek(0xce) == 0
        && b.peek(0x70a) != 0
        && (matches!(b.peek(0x100), 0xc0 | 0x80)
            || moving_ceiling(d))
        && !super::landing_probe::clipped(b, player_x(d) - 8, (coord(d, 0xa2, 0x87) + 32) / 16)
}
// One more independently executable jump from the exact first touchdown, with
// neutral waits before takeoff to let the camera reveal a new platform.
fn onward(d: &Fork, trace: MoveTrace) -> Result<Option<i32>, String> {
    let mut best = None;
    for (index, (delay, dir, hold)) in [
        (1, 128, 36),
        (1, 128, 10),
        (1, 0, 30),
        (5, 128, 28),
        (12, 128, 32),
        (1, 64, 30),
    ].into_iter().enumerate() {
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
// A lone trajectory is forecast exactly, from the live RNG pool and frame
// counter. Only sampled forecasts are seeded. Seeding a single forecast with
// a fixed fake phase made it wrong about anything timed by Counter_1, such as
// Ptooie's spike ball, in the same way on every life.
fn seed_rng(d: &mut Fork, sample_idx: usize, samples: usize) {
    if samples <= 1 {
        return;
    }
    // Overwrite SMB3's 10-byte PRNG pool ($0781..=$078A) and the hidden global
    // enemy-timing phase counter Counter_1 ($0015) with deterministic non-live
    // sample values so sampled forecasts never peek at the live NES RNG or hidden AI phase.
    let mut x = (sample_idx as u64 + 1).wrapping_mul(0x9e37_79b9_7f4a_7c15);
    let wram = d.wram_mut();
    for i in 0..10 {
        x ^= x >> 12;
        x ^= x << 25;
        x ^= x >> 27;
        let b = (x.wrapping_mul(0x2545_f491_4f6c_dd1d) >> 56) as u8;
        wram[0x781 + i] = if b == 0 { 0x5a ^ (i as u8) } else { b };
    }
    wram[0x15] = (sample_idx as u8).wrapping_mul(37).wrapping_add(19);
}
fn boss_hits(d: &Fork) -> i32 {
    let b = d.bus();
    if b.peek(0x70a) == 10 && b.peek(0x22) == 0 {
        for i in 0..5 {
            if b.peek(0x671 + i) == 14 && b.peek(0x661 + i) != 0 {
                return i32::from(b.peek(0x7f + i));
            }
        }
    }
    if b.peek(0x70a) != 0 {
        for i in 0..5 {
            if b.peek(0x661 + i) == 0 {
                continue;
            }
            let id = b.peek(0x671 + i);
            if id == 0x4a {
                return 3;
            }
            if id == 0x4b || id == 0x4c {
                return (i32::from(b.peek(0x9a + i)) - 2).clamp(0, 3);
            }
        }
    }
    if b.peek(0x70a) == 3 {
        let mut alive = false;
        let mut defeated = false;
        for i in 0..5 {
            let st = b.peek(0x661 + i);
            if st == 0 {
                continue;
            }
            let id = b.peek(0x671 + i);
            if id == 0x81 {
                if st == 2 {
                    alive = true;
                } else {
                    defeated = true;
                }
            } else if id == 0x52 {
                defeated = true;
            }
        }
        if !alive && defeated {
            return 1;
        }
    }
    0
}
fn inv_count(d: &Fork) -> usize {
    let b = d.bus();
    (0x7d80..0x7d9c).filter(|&a| b.peek(a) != 0).count()
}
fn objective_won(d: &Fork, base_inv: usize) -> bool {
    let b = d.bus();
    if b.peek(0x7974) & 128 != 0 {
        return true;
    }
    if inv_count(d) > base_inv {
        return true;
    }
    if b.peek(0x70a) == 10 && b.peek(0x22) == 0 && b.peek(0x7bd) >= 3 {
        return true;
    }
    if b.peek(0x70a) != 0 {
        for i in 0..5 {
            if b.peek(0x671 + i) == 0x4a && b.peek(0x661 + i) != 0 && b.peek(0x9a + i) != 0 {
                return true;
            }
        }
    }
    false
}
fn took_damage(d: &Fork, base_suit: u8, base_flash: u8, base_suit_lost: u8) -> bool {
    let b = d.bus();
    b.peek(0xf1) == 0
        && (b.peek(0xed) < base_suit
            || b.peek(0x552) > base_flash
            || (b.peek(0x554) > 0 && base_suit_lost == 0))
}
#[derive(Clone, Serialize)]
struct CoursePath {
    path: Vec<[i32; 2]>,
    #[serde(skip_serializing_if = "Option::is_none")]
    exit_contact: Option<[i32; 2]>,
}
type MoveEnd = (Fork, usize, CoursePath);

// Sample the breakable tiles in the kicked shell's swept contact area before
// one NES frame. A changed tile while that same shell is sliding is the impact.
pub(super) struct ShellBricks {
    slot: u16,
    actor: u8,
    cells: [u16; 6],
    count: usize,
}

impl ShellBricks {
    pub(super) fn before<B: Peek>(b: B, slot: u8) -> Option<Self> {
        if slot >= 5 { return None; }
        let slot = u16::from(slot);
        if !matches!(b.peek(0x661 + slot), 3..=5) { return None; }
        let x = i32::from(b.peek(0x91 + slot)) + 256 * i32::from(b.peek(0x76 + slot));
        let y = i32::from(b.peek(0xa3 + slot)) + 256 * i32::from(b.peek(0x88 + slot) as i8);
        let vertical = b.peek(0x3ef) != 0;
        let mut contact = Self { slot, actor: b.peek(0x671 + slot), cells: [0; 6], count: 0 };
        for col in (x - 6).div_euclid(16)..=(x + 21).div_euclid(16) {
            for row in y.div_euclid(16)..=(y + 15).div_euclid(16) {
                let offset = if vertical {
                    if !(0..16).contains(&col) || !(0..240).contains(&row) { continue; }
                    row * 16 + col
                } else {
                    if !(0..240).contains(&col) || !(0..27).contains(&row) { continue; }
                    (col / 16) * 432 + row * 16 + col % 16
                };
                let addr = 0x6000 + offset as u16;
                if (0x67..=0x70).contains(&b.peek(addr)) {
                    contact.cells[contact.count] = addr;
                    contact.count += 1;
                }
            }
        }
        Some(contact)
    }

    pub(super) fn impact<B: Peek>(&self, b: B) -> Option<[u16; 2]> {
        if b.peek(0x661 + self.slot) != 5 || b.peek(0x671 + self.slot) != self.actor { return None; }
        let addr = *self.cells[..self.count].iter().find(|&&addr| !(0x67..=0x70).contains(&b.peek(addr)))?;
        let offset = addr - 0x6000;
        let (col, row) = if b.peek(0x3ef) != 0 {
            (offset % 16, offset / 16)
        } else {
            (offset / 432 * 16 + offset % 16, offset % 432 / 16)
        };
        Some([col * 16 + 8, row * 16 + 16])
    }
}

#[derive(Clone)]
struct MoveProgress {
    frames: usize,
    path: Vec<[i32; 2]>,
    previous_position: [i32; 2],
    tracking_departure: bool,
    exit_contact: Option<[i32; 2]>,
    air: bool,
    settled: usize,
}

impl MoveProgress {
    fn new(d: &Fork) -> Self {
        Self { frames: 0, path: vec![[player_x(d), display_feet(d)]], air: false, settled: 0,
            previous_position: [player_x(d), y_coord(d, 0xa2, 0x87) + 32],
            tracking_departure: d.bus().peek(0x70a) != 0 && d.bus().peek(0x3de) == 0 && d.bus().peek(0x571) == 0,
            exit_contact: None }
    }

    fn record_point(&mut self, d: &Fork) {
        let pt = [player_x(d), display_feet(d)];
        if self.path.last() != Some(&pt) { self.path.push(pt); }
    }

    fn observe(&mut self, d: &Fork, track_landing: bool) -> bool {
        self.frames += 1;
        if self.frames % 2 == 0 { self.record_point(d); }
        let b = d.bus();
        // Record the source on the frame the loader or pipe animation starts.
        // The exit can finish in the same room and clear both flags before the move ends.
        if self.tracking_departure {
            if b.peek(0x3de) != 0 || b.peek(0x571) != 0 {
                self.exit_contact = Some(self.previous_position);
                self.tracking_departure = false;
            } else {
                self.previous_position = [player_x(d), y_coord(d, 0xa2, 0x87) + 32];
            }
        }
        if b.peek(0xf1) != 0 || b.peek(0x7974) & 128 != 0 || b.peek(0x70a) == 0 {
            return true;
        }
        self.air |= b.peek(0xd8) != 0;
        self.settled = if track_landing && self.air && stable(d) { self.settled + 1 } else { 0 };
        false
    }

    fn finish(mut self, d: Fork) -> MoveEnd {
        self.record_point(&d);
        (d, self.frames, CoursePath { path: self.path, exit_contact: self.exit_contact })
    }
}

fn is_zero(n: &usize) -> bool { *n == 0 }

fn run_single(mut d: Fork, m: &Maneuver, trace: MoveTrace, seed: Option<usize>) -> Result<MoveEnd, String> {
    let mut trial = trace.trial("move", seed);
    let mut progress = MoveProgress::new(&d);
    for &mask in &m.masks {
        let contact = m.stop_on_shell_brick.and_then(|slot| ShellBricks::before(d.bus(), slot));
        let was_air = m.pause_on_footing && d.bus().peek(0xd8) != 0;
        trial.tick(&mut d, mask)?;
        if progress.observe(&d, m.jump) || (m.jump && progress.settled == 3)
            || contact.and_then(|c| c.impact(d.bus())).is_some() { break; }
        if m.pause_on_footing {
            let air = d.bus().peek(0xd8) != 0;
            if air != was_air && (!air || mask & 1 == 0) { break; }
        }
    }
    Ok(progress.finish(d))
}
fn forecast(mut d: Fork, m: &Maneuver, follow_lanes: usize, retain: bool, trace: MoveTrace) -> Result<Forecast, String> {
    if m.map {
        let mut trial = trace.trial("map", None);
        let start_x = d.bus().peek(0x79);
        let start_y = d.bus().peek(0x75);
        let mut moved = false;
        let mut frames = 0;
        let mut path = vec![[i32::from(start_x) + 8, i32::from(start_y) + 16]];
        for &mask in &m.masks {
            trial.tick(&mut d, mask)?;
            frames += 1;
            let b = d.bus();
            let mx = b.peek(0x79);
            let my = b.peek(0x75);
            if frames % 2 == 0 {
                let pt = [i32::from(mx) + 8, i32::from(my) + 16];
                if path.last() != Some(&pt) {
                    path.push(pt);
                }
            }
            if b.peek(0x70a) != 0 || (frames > 4 && b.peek(0x100) != 0xc0) {
                break;
            }
            if mx != start_x || my != start_y || b.peek(0x7b) != 0 {
                moved = true;
            }
            if moved && b.peek(0x100) == 0xc0 && b.peek(0x729) == 13 && b.peek(0x7b) == 0 {
                break;
            }
        }
        let end_pt = [
            i32::from(d.bus().peek(0x79)) + 8,
            i32::from(d.bus().peek(0x75)) + 16,
        ];
        if path.last() != Some(&end_pt) {
            path.push(end_pt);
        }
        return Ok(Forecast {
            retained: None,
            measured_wait: None,
            neutral_frames: 0,
            neutral_handoff: None,
            landing_profile: None,
            neutral_death: None,
            neutral_damage: None,
            rested: false,
            neutral_safe: false,
            frames,
            deck: false,
            onward: None,
            card: false,
            follow: None,
            path: CoursePath { path, exit_contact: None },
            rng: None,
            memory: snapshot(&d),
        });
    }
    let (d, frames, path, rng) = if m.rng_samples > 1 {
        let n = m.rng_samples.min(16);
        let base_hits = boss_hits(&d);
        let base_inv = inv_count(&d);
        let base_obj = objective_won(&d, base_inv);
        let base_suit = d.bus().peek(0xed);
        let base_flash = d.bus().peek(0x552);
        let base_suit_lost = d.bus().peek(0x554);
        let mut survived = 0;
        let mut damaged = 0;
        let mut grounded = 0;
        let mut hits = 0;
        let mut objs = 0;
        let mut min_x = i32::MAX;
        let mut max_x = i32::MIN;
        let mut rep: Option<MoveEnd> = None;
        let mut exit_contacts = Vec::new();
        for k in 0..n {
            let mut fork = d.clone();
            seed_rng(&mut fork, k, n);
            let (end_d, end_f, end_p) = run_single(fork, m, trace, Some(k))?;
            let alive = end_d.bus().peek(0xf1) == 0;
            if alive {
                exit_contacts.extend(end_p.exit_contact);
                survived += 1;
                if took_damage(&end_d, base_suit, base_flash, base_suit_lost) {
                    damaged += 1;
                }
                if end_d.bus().peek(0xd8) == 0 {
                    grounded += 1;
                }
                let px = player_x(&end_d);
                min_x = min_x.min(px);
                max_x = max_x.max(px);
                if boss_hits(&end_d) > base_hits {
                    hits += 1;
                }
                if !base_obj && objective_won(&end_d, base_inv) {
                    objs += 1;
                }
                if rep.is_none() {
                    rep = Some((end_d, end_f, end_p));
                }
            } else if k == n - 1 && rep.is_none() {
                rep = Some((end_d, end_f, end_p));
            }
        }
        let (rep_d, rep_f, rep_p) = rep.unwrap();
        let spread = if survived > 1 { max_x - min_x } else { 0 };
        (
            rep_d,
            rep_f,
            rep_p,
            Some(RngSummary {
                exit_contacts,
                samples: n,
                survived,
                damaged,
                grounded,
                boss_hits: hits,
                objectives: objs,
                end_spread: spread,
            }),
        )
    } else {
        if m.rng_samples == 1 {
            seed_rng(&mut d, 0, 1);
        }
        let (end_d, end_f, end_p) = run_single(d, m, trace, (m.rng_samples == 1).then_some(0))?;
        (end_d, end_f, end_p, None)
    };
    let mut f = finish_forecast(&d, m, frames, path, rng, follow_lanes, None, trace)?;
    if retain && m.rng_samples == 1 {
        f.retained = Some(Box::new(d));
    }
    Ok(f)
}
fn finish_forecast(
    d: &Fork,
    m: &Maneuver,
    frames: usize,
    path: CoursePath,
    rng: Option<RngSummary>,
    follow_lanes: usize,
    known_wait: Option<usize>,
    trace: MoveTrace,
) -> Result<Forecast, String> {
    let deck = on_deck(d);
    let neutral = if m.scroll_window {
        neutral_check(d, m.prune_resting && m.check_next, known_wait.is_none(), trace)?
    } else {
        NeutralCheck::default()
    };
    let neutral_safe = m.check_next && m.prune_resting && neutral.safe_through_horizon;
    Ok(Forecast {
        retained: None,
        measured_wait: neutral.safe_wait,
        neutral_frames: neutral.frames,
        neutral_handoff: if neutral.safe_through_horizon { neutral.handoff } else { None },
        landing_profile: None,
        neutral_death: neutral.death,
        neutral_damage: neutral.damage,
        rested: neutral.rested,
        neutral_safe,
        frames,
        deck,
        onward: if deck && !m.skip_onward { onward(d, trace)? } else { None },
        card: d.bus().peek(0x7974) & 128 != 0,
        follow: if m.check_next && !neutral_safe {
            let known = if (m.prune_resting || m.first_known_escape) && m.scroll_window {
                m.known_landing_x
            } else {
                None
            };
            Some(followups(d, follow_lanes, known, known_wait.or(neutral.safe_wait), m.immediate_evasion,
                neutral.death.is_some() || neutral.damage.is_some(), m.swim_follow, trace)?)
        } else {
            None
        },
        path,
        rng,
        memory: snapshot(d),
    })
}
#[derive(Serialize)]
pub struct Simulation {
    #[serde(skip_serializing_if = "Option::is_none")]
    prefix: Option<prefix::Segment>,
    move_index: usize,
    kind: &'static str,
    // Seed for moves, recipe for escape and deck checks. Both are zero-based.
    index: Option<usize>,
    frames: usize,
    clock_ms: f64,
    elapsed_ms: f64,
    slowest_frame_ms: f64,
    slowest_frame: usize,
}

#[derive(Clone, Copy)]
struct MoveTrace<'a> {
    rows: Option<&'a Mutex<Vec<Simulation>>>,
    move_index: usize,
}

impl<'a> MoveTrace<'a> {
    fn trial(self, kind: &'static str, index: Option<usize>) -> Trial<'a> {
        Trial {
            prefix: None,
            trace: self, kind, index, started: self.rows.map(|_| Instant::now()),
            frames: 0, clock: Duration::ZERO, slowest: Duration::ZERO, slowest_frame: 0,
        }
    }
}

struct Trial<'a> {
    prefix: Option<prefix::Segment>,
    trace: MoveTrace<'a>,
    kind: &'static str,
    index: Option<usize>,
    started: Option<Instant>,
    frames: usize,
    clock: Duration,
    slowest: Duration,
    slowest_frame: usize,
}

impl Trial<'_> {
    fn tick(&mut self, deck: &mut Fork, mask: u8) -> Result<(), String> {
        if self.started.is_none() { return deck.tick(mask); }
        let start = Instant::now();
        deck.tick(mask)?;
        let elapsed = start.elapsed();
        self.clock += elapsed;
        self.frames += 1;
        if elapsed > self.slowest {
            self.slowest = elapsed;
            self.slowest_frame = self.frames;
        }
        Ok(())
    }
}

impl Drop for Trial<'_> {
    fn drop(&mut self) {
        if let (Some(rows), Some(start)) = (self.trace.rows, self.started) {
            let ms = |duration: Duration| duration.as_secs_f64() * 1000.0;
            let row = Simulation {
                prefix: self.prefix.take(),
                move_index: self.trace.move_index, kind: self.kind, index: self.index,
                frames: self.frames, clock_ms: ms(self.clock), elapsed_ms: ms(start.elapsed()),
                slowest_frame_ms: ms(self.slowest), slowest_frame: self.slowest_frame,
            };
            rows.lock().unwrap().push(row);
        }
    }
}

// Wall times between parallel barriers, never sums of overlapping worker times.
#[derive(Serialize)]
struct LandingProfile {
    start_ms: f64,
    end_ms: f64,
    move_frames: usize,
    neutral_frames: usize,
    wait_frames: usize,
    jump_frames: usize,
    recipes: usize,
}

#[derive(Default, Serialize)]
pub struct BatchProfile {
    #[serde(skip_serializing_if = "Option::is_none")]
    prefix_tree: Option<prefix::Work>,
    workers: usize,
    reused_endpoints: usize,
    pub native_ms: f64,
    pub skipped_scanlines: u64,
    pub skipped_ppu_dots: u64,
    sampled_frames: Option<usize>,
    rollout_ms: Option<f64>,
    reduction_ms: Option<f64>,
    finish_ms: Option<f64>,
}

#[derive(Clone, Copy, Debug, Default, Deserialize, PartialEq)]
#[serde(rename_all = "snake_case")]
pub enum EndpointMode {
    #[default]
    Off,
    Retain,
    Reuse,
}

struct Endpoint {
    deck: Box<Fork>,
    path: CoursePath,
    safe_wait: Option<usize>,
}

#[derive(Clone, Copy)]
struct SampleResult {
    exit_contact: Option<[i32; 2]>,
    alive: bool,
    damaged: bool,
    grounded: bool,
    x: i32,
    hit: bool,
    objective: bool,
}

// All entries belong to one unmoved host. Index each seed by its own
// executed inputs: different seeds can stop on different landing frames.
// Only seed zero retains a console for follow-ups.
#[derive(Default)]
pub struct Endpoints {
    first_seed: HashMap<Vec<u8>, Endpoint>,
    samples: HashMap<Vec<u8>, [Option<SampleResult>; 16]>,
}

// A lone trajectory runs from the live RNG and a sampled one from a generated
// seed, so the same inputs end differently. Keep their cached results apart.
fn endpoint_key(samples: usize, masks: &[u8]) -> Vec<u8> {
    let mut key = Vec::with_capacity(masks.len() + 1);
    key.push(u8::from(samples > 1));
    key.extend_from_slice(masks);
    key
}

impl Endpoints {
    pub fn clear(&mut self) {
        self.first_seed.clear();
        self.samples.clear();
    }
}

pub fn run(
    base: Fork,
    moves: &[Maneuver],
    summarize_rng: bool,
    endpoints: &mut Endpoints,
    mode: EndpointMode,
    mut profile: Option<&mut BatchProfile>,
    simulations: Option<&Mutex<Vec<Simulation>>>,
    share_prefixes: bool,
) -> Result<Vec<Forecast>, String> {
    let trace = |move_index| MoveTrace { move_index, rows: simulations };
    if moves.len() > 100 || moves.iter().any(|m| {
        m.masks.is_empty() || m.masks.len() > 180 || m.stop_on_shell_brick.is_some_and(|slot| slot >= 5)
            || (summarize_rng && (m.map || m.rng_samples == 0))
    }) {
        return Err("Invalid course probe".into());
    }
    if moves.is_empty() {
        return Ok(Vec::new());
    }
    let workers = std::thread::available_parallelism().map_or(1, usize::from);
    let tree = share_prefixes && moves.len() > 1 && !summarize_rng
        && mode != EndpointMode::Reuse && moves.iter().all(|m| !m.check_next && !m.map && !m.pause_on_footing);
    let checked = moves.iter().filter(|m| m.check_next).count().max(1);
    let follow_lanes = (workers / checked).clamp(1, 8);
    let can_reuse = |m: &Maneuver| {
        mode == EndpointMode::Reuse && m.rng_samples > 0
            && !m.jump && !m.map && !m.pause_on_footing && m.stop_on_shell_brick.is_none()
    };
    let sampled_batch = summarize_rng || moves.iter().all(|m| !m.map && m.rng_samples > 1);
    let reuse: Vec<_> = moves.iter().map(|m| {
        if can_reuse(m) && (m.rng_samples == 1 || sampled_batch) {
            endpoints.first_seed.get(&endpoint_key(m.rng_samples, &m.masks))
        } else { None }
    }).collect();
    if let Some(p) = profile.as_deref_mut() {
        p.reused_endpoints = reuse.iter().flatten().count();
    }

    // Exact action checks also need the survival/damage summary for a single seed.
    // Group all (move, seed) pairs into one parallel batch.
    if sampled_batch {
        let base_hits = boss_hits(&base);
        let base_inv = inv_count(&base);
        let base_obj = objective_won(&base, base_inv);
        let cached_samples: Vec<_> = moves.iter().map(|m| {
            if can_reuse(m) { endpoints.samples.get(&endpoint_key(m.rng_samples, &m.masks)) } else { None }
        }).collect();
        let base_suit = base.bus().peek(0xed);
        let base_flash = base.bus().peek(0x552);
        let base_suit_lost = base.bus().peek(0x554);
        let mut tasks = Vec::new();
        for (mi, m) in moves.iter().enumerate() {
            let n = m.rng_samples.min(16);
            for k in 0..n {
                tasks.push((mi, k));
            }
        }
        let sample_slots: Vec<Mutex<Option<MoveEnd>>> =
            (0..tasks.len()).map(|_| Mutex::new(None)).collect();
        let next = AtomicUsize::new(0);
        let thread_count = workers.min(tasks.len());
        let start = profile.as_ref().map(|_| std::time::Instant::now());
        let prefix_work = if tree {
            let seeded: Vec<_> = tasks.iter().map(|&(i,k)| (i,Some(k))).collect();
            Some(prefix::simulate(&base, moves, &seeded, &sample_slots, workers, simulations)?)
        } else {
            std::thread::scope(|s| -> Result<(), String> {
                let handles: Vec<_> = (0..thread_count)
                    .map(|_| {
                        s.spawn(|| -> Result<(), String> {
                            loop {
                                let ti = next.fetch_add(1, Ordering::Relaxed);
                                if ti >= tasks.len() {
                                    break;
                                }
                                let (mi, k) = tasks[ti];
                                if cached_samples[mi].is_some_and(|s| s[k].is_some()) {
                                    continue;
                                }
                                let out = if let Some(end) = reuse[mi].filter(|_| k == 0) {
                                    ((*end.deck).clone(), moves[mi].masks.len(), end.path.clone())
                                } else {
                                    let mut fork = base.clone();
                                    seed_rng(&mut fork, k, moves[mi].rng_samples);
                                    run_single(fork, &moves[mi], trace(mi), Some(k))?
                                };
                                *sample_slots[ti].lock().unwrap() = Some(out);
                            }
                            Ok(())
                        })
                    })
                    .collect();
                for h in handles {
                    h.join().map_err(|_| "Course probe stopped")??;
                }
                Ok(())
            })?;
            None
        };

        let after_rollout = start.map(|_| std::time::Instant::now());
        let mut sampled_frames = 0;
        let mut reused_samples = 0;
        let mut retained_first = Vec::new();
        let mut retained_results = Vec::new();
        // Reduce per-move RNG summaries deterministically in sample order 0..n,
        // then run any post-arrival checks (onward/neutral_death/followups) in parallel.
        let mut reduced = Vec::with_capacity(moves.len());
        let mut offset = 0;
        for (mi, m) in moves.iter().enumerate() {
            let n = m.rng_samples.min(16);
            let mut survived = 0;
            let mut damaged = 0;
            let mut grounded = 0;
            let mut hits = 0;
            let mut objs = 0;
            let mut min_x = i32::MAX;
            let mut max_x = i32::MIN;
            let mut rep: Option<MoveEnd> = None;
            let mut exit_contacts = Vec::new();
            for k in 0..n {
                let mut end = sample_slots[offset + k].lock().unwrap().take();
                let sample = if let Some((deck, frames, path)) = &end {
                    if k == 0 && reuse[mi].is_some() { reused_samples += 1; }
                    else { sampled_frames += frames; }
                    let result = SampleResult {
                        exit_contact: path.exit_contact,
                        alive: deck.bus().peek(0xf1) == 0,
                        damaged: took_damage(deck, base_suit, base_flash, base_suit_lost),
                        grounded: deck.bus().peek(0xd8) == 0,
                        x: player_x(deck),
                        hit: boss_hits(deck) > base_hits,
                        objective: !base_obj && objective_won(deck, base_inv),
                    };
                    if mode == EndpointMode::Retain {
                        retained_results.push((mi, *frames, k, result));
                        if k == 0 {
                            retained_first.push((mi, *frames, Endpoint {
                                deck: Box::new(deck.clone()),
                                path: path.clone(),
                                safe_wait: None,
                            }));
                        }
                    }
                    result
                } else {
                    reused_samples += 1;
                    cached_samples[mi].unwrap()[k].unwrap()
                };
                if sample.alive {
                    exit_contacts.extend(sample.exit_contact);
                    survived += 1;
                    damaged += usize::from(sample.damaged);
                    grounded += usize::from(sample.grounded);
                    min_x = min_x.min(sample.x);
                    max_x = max_x.max(sample.x);
                    hits += usize::from(sample.hit);
                    objs += usize::from(sample.objective);
                }
                if rep.is_none() && (sample.alive || k == n - 1) {
                    rep = Some(if let Some(fresh) = end.take() {
                        fresh
                    } else if let Some(saved) = reuse[mi].filter(|_| k == 0) {
                        ((*saved.deck).clone(), m.masks.len(), saved.path.clone())
                    } else {
                        // Reconstruct just the representative if its compact
                        // outcome was cached without the full console state.
                        let mut fork = base.clone();
                        seed_rng(&mut fork, k, m.rng_samples);
                        let fresh = run_single(fork, m, trace(mi), Some(k))?;
                        sampled_frames += fresh.1;
                        reused_samples -= 1;
                        fresh
                    });
                }
            }
            offset += n;
            let (rep_d, rep_f, rep_p) = rep.unwrap();
            let spread = if survived > 1 { max_x - min_x } else { 0 };
            let summary = RngSummary {
                exit_contacts,
                samples: n,
                survived,
                damaged,
                grounded,
                boss_hits: hits,
                objectives: objs,
                end_spread: spread,
            };
            reduced.push(Mutex::new(Some((rep_d, rep_f, rep_p, summary))));
        }
        for (mi, frames, k, sample) in retained_results {
            let masks = &moves[mi].masks[..frames];
            let masks = &endpoint_key(moves[mi].rng_samples, masks)[..];
            if let Some(seeds) = endpoints.samples.get_mut(masks) {
                seeds[k] = Some(sample);
            } else if endpoints.samples.len() < 192 {
                let mut seeds = [None; 16];
                seeds[k] = Some(sample);
                endpoints.samples.insert(masks.to_vec(), seeds);
            }
        }
        for (mi, frames, end) in retained_first {
            if endpoints.first_seed.len() < 192 {
                endpoints.first_seed.entry(endpoint_key(moves[mi].rng_samples, &moves[mi].masks[..frames])).or_insert(end);
            }
        }

        let out_slots: Vec<Mutex<Option<Forecast>>> =
            (0..moves.len()).map(|_| Mutex::new(None)).collect();
        let next2 = AtomicUsize::new(0);
        let tc2 = workers.min(moves.len());
        let after_reduction = start.map(|_| std::time::Instant::now());
        std::thread::scope(|s| -> Result<(), String> {
            let handles: Vec<_> = (0..tc2)
                .map(|_| {
                    s.spawn(|| -> Result<(), String> {
                        loop {
                            let i = next2.fetch_add(1, Ordering::Relaxed);
                            if i >= moves.len() {
                                break;
                            }
                            let (rep_d, rep_f, rep_p, summary) =
                                reduced[i].lock().unwrap().take().unwrap();
                            let f = finish_forecast(&rep_d, &moves[i], rep_f, rep_p, Some(summary), follow_lanes, None, trace(i))?;
                            *out_slots[i].lock().unwrap() = Some(f);
                        }
                        Ok(())
                    })
                })
                .collect();
            for h in handles {
                h.join().map_err(|_| "Course probe stopped")??;
            }
            Ok(())
        })?;
        if let (Some(p), Some(a), Some(b), Some(c)) = (profile, start, after_rollout, after_reduction) {
            p.workers = thread_count;
            p.reused_endpoints = reused_samples;
            p.sampled_frames = Some(prefix_work.as_ref().map_or(sampled_frames, |w| w.emulated_frames));
            p.prefix_tree = prefix_work;
            p.rollout_ms = Some((b - a).as_secs_f64() * 1000.0);
            p.reduction_ms = Some((c - b).as_secs_f64() * 1000.0);
            p.finish_ms = Some(c.elapsed().as_secs_f64() * 1000.0);
        }
        return Ok(out_slots
            .into_iter()
            .map(|s| s.into_inner().unwrap().unwrap())
            .collect());
    }

    // Normal / check_next / map path: dynamic work-stealing across all CPU cores.
    let out_slots: Vec<Mutex<Option<Forecast>>> =
        (0..moves.len()).map(|_| Mutex::new(None)).collect();
    let next = AtomicUsize::new(0);
    let thread_count = workers.min(moves.len());
    let tree_ends = if tree && moves.iter().all(|m| m.rng_samples <= 1) {
        let tasks: Vec<_> = moves.iter().enumerate().map(|(i,m)| (i,(m.rng_samples == 1).then_some(0))).collect();
        let ends: Vec<_> = tasks.iter().map(|_| Mutex::new(None)).collect();
        let work = prefix::simulate(&base, moves, &tasks, &ends, workers, simulations)?;
        if let Some(p) = profile.as_deref_mut() { p.prefix_tree = Some(work); }
        Some(ends)
    } else { None };
    let landing_clock = (profile.is_some() && moves.iter().any(|m| m.check_next)).then(std::time::Instant::now);
    if let Some(p) = profile.as_deref_mut() {
        p.workers = thread_count;
    }
    std::thread::scope(|s| -> Result<(), String> {
        let handles: Vec<_> = (0..thread_count)
            .map(|_| {
                s.spawn(|| -> Result<(), String> {
                    loop {
                        let i = next.fetch_add(1, Ordering::Relaxed);
                        if i >= moves.len() {
                            break;
                        }
                        let clock = landing_clock.filter(|_| moves[i].check_next);
                        let start_ms = clock.map(|c| c.elapsed().as_secs_f64() * 1000.0);
                        let mut f = if let Some(ends) = &tree_ends {
                            let (deck, frames, path) = ends[i].lock().unwrap().take().unwrap();
                            let mut f = finish_forecast(&deck, &moves[i], frames, path, None, follow_lanes, None, trace(i))?;
                            if mode == EndpointMode::Retain && moves[i].rng_samples == 1 {
                                f.retained = Some(Box::new(deck));
                            }
                            f
                        } else if let Some(end) = reuse[i].filter(|_| moves[i].rng_samples == 1) {
                            finish_forecast(&end.deck, &moves[i], moves[i].masks.len(), end.path.clone(), None, follow_lanes, end.safe_wait, trace(i))?
                        } else {
                            forecast(base.clone(), &moves[i], follow_lanes, mode == EndpointMode::Retain, trace(i))?
                        };
                        if let (Some(clock), Some(start_ms)) = (clock, start_ms) {
                            let follow = f.follow.as_ref();
                            f.landing_profile = Some(LandingProfile {
                                start_ms,
                                end_ms: clock.elapsed().as_secs_f64() * 1000.0,
                                move_frames: if reuse[i].is_some() { 0 } else { f.frames },
                                neutral_frames: f.neutral_frames,
                                wait_frames: follow.map_or(0, |v| v.wait_frames),
                                jump_frames: follow.map_or(0, |v| v.jump_frames),
                                recipes: follow.map_or(0, |v| v.recipes),
                            });
                        }
                        *out_slots[i].lock().unwrap() = Some(f);
                    }
                    Ok(())
                })
            })
            .collect();
        for h in handles {
            h.join().map_err(|_| "Course probe stopped")??;
        }
        Ok(())
    })?;
    let mut forecasts: Vec<_> = out_slots
        .into_iter()
        .map(|s| s.into_inner().unwrap().unwrap())
        .collect();
    if let Some(p) = profile {
        if let Some(work) = &p.prefix_tree {
            p.sampled_frames = Some(work.emulated_frames);
        } else if moves.iter().all(|m| m.rng_samples <= 1) {
            p.sampled_frames = Some(forecasts.iter().zip(&reuse)
                .filter(|(_, end)| end.is_none()).map(|(f, _)| f.frames).sum());
        }
    }
    if mode == EndpointMode::Retain {
        for (m, f) in moves.iter().zip(&mut forecasts) {
            if let Some(deck) = f.retained.take() {
                // Dense menus can arrive in several batches. Overflow falls
                // back to ordinary simulation on subsequent lookups.
                if endpoints.first_seed.len() < 192 {
                    endpoints.first_seed.entry(endpoint_key(m.rng_samples, &m.masks[..f.frames]))
                        .or_insert_with(|| Endpoint { deck, path: f.path.clone(), safe_wait: None });
                }
            }
        }
    } else if mode == EndpointMode::Reuse {
        for (m, f) in moves.iter().zip(&forecasts) {
            if m.rng_samples == 1 && !m.map && !m.jump && !m.pause_on_footing && m.check_next
                && let Some(wait) = f.measured_wait.or_else(|| f.follow.as_ref().map(|survey| survey.safe_wait))
                && let Some(end) = endpoints.first_seed.get_mut(&endpoint_key(m.rng_samples, &m.masks)) {
                end.safe_wait = Some(wait);
            }
        }
    }
    Ok(forecasts)
}
static STEPPED: AtomicUsize = AtomicUsize::new(0);
static STEP_DIFFERED: AtomicUsize = AtomicUsize::new(0);

// Compare an explorer step on the logic core with the same step on the exact
// emulator. Returns whether live memory matched; the stack page is excluded.
pub fn verify_step(exact: &ControlDeck, core: &crate::logic_core::LogicCore, frames: usize) -> bool {
    let bus = exact.bus();
    let diffs: Vec<u16> = (0..0x100u16).chain(0x200..0x800).chain(0x6000..0x8000)
        .filter(|&a| bus.peek(a) != core.peek(a)).collect();
    let total = STEPPED.fetch_add(frames, Ordering::Relaxed) + frames;
    if !diffs.is_empty() {
        let differed = STEP_DIFFERED.fetch_add(1, Ordering::Relaxed) + 1;
        eprintln!("LOGIC_VERIFY step differed after {frames} frames at {:04x?}{} ({differed} differing steps in {total} stepped frames)",
            &diffs[..diffs.len().min(8)], if diffs.len() > 8 { format!(" and {} more", diffs.len() - 8) } else { String::new() });
    }
    diffs.is_empty()
}

pub fn verify_step_totals() -> (usize, usize) {
    (STEPPED.load(Ordering::Relaxed), STEP_DIFFERED.load(Ordering::Relaxed))
}

static VERIFIED: AtomicUsize = AtomicUsize::new(0);
static DIFFERED: AtomicUsize = AtomicUsize::new(0);

// Compare logic-core forecasts with the exact emulator's for the same probe.
// The stack page is excluded: bytes below the stack pointer are dead and
// depend on which instruction the last interrupt happened to land on.
pub fn verify(reference: &[Forecast], forecasts: &[Forecast]) {
    let normal = |f: &Forecast| {
        let mut v = serde_json::to_value(f).unwrap_or_default();
        if let Some(ram) = v.get("ram").and_then(|r| r.as_str()).and_then(|r| STANDARD.decode(r).ok()) {
            let mut ram = ram;
            ram[0x100..0x200].fill(0);
            v["ram"] = STANDARD.encode(ram).into();
        }
        // Wall-clock timings exist only on the profiled run.
        if let Some(fields) = v.as_object_mut() {
            fields.remove("landing_profile");
        }
        v
    };
    let mut lines = Vec::new();
    for (i, (a, b)) in reference.iter().zip(forecasts).enumerate() {
        let (a, b) = (normal(a), normal(b));
        if a != b {
            let mut keys: Vec<_> = a.as_object().into_iter().flatten()
                .filter(|(k, v)| b.get(k.as_str()) != Some(*v)).map(|(k, _)| k.as_str()).collect();
            keys.extend(b.as_object().into_iter().flatten()
                .filter(|(k, _)| a.get(k.as_str()).is_none()).map(|(k, _)| k.as_str()));
            lines.push(format!("move {i} [{}]", keys.join(",")));
        }
    }
    let total = VERIFIED.fetch_add(forecasts.len(), Ordering::Relaxed) + forecasts.len();
    let differed = DIFFERED.fetch_add(lines.len(), Ordering::Relaxed) + lines.len();
    if !lines.is_empty() {
        eprintln!("LOGIC_VERIFY {differed}/{total} forecasts differ so far; this probe: {}", lines.join("; "));
    }
}

pub fn verify_totals() -> (usize, usize) {
    (VERIFIED.load(Ordering::Relaxed), DIFFERED.load(Ordering::Relaxed))
}

// Ask the retail loader to expand the linked layout and generic exit in
// isolated machines. These are potential rooms; discovery is not reachability.
fn load_layout(d: &Fork, junction: u8) -> Result<Option<Fork>, String> {
    // The alternate-level pointer is the usual sign that a door leads
    // somewhere. A level with a junction table can also take a door without
    // one; the load below still has to show a real change of layout.
    if junction == 3 && !(0x8000..0xc000).contains(&coord(d, 0x7dfe, 0x7dff)) && d.bus().peek(0x375) == 0 {
        return Ok(None);
    }
    let mut fork = d.clone();
    fork.wram_mut()[0x3de] = junction;
    let flag = d.bus().peek(0x3df);
    for t in 0..155 {
        tick(&mut fork, 0)?;
        let b = fork.bus();
        let changed = b.peek(0x3df) != flag
            || b.peek(0x70a) != d.bus().peek(0x70a)
            || b.peek(0x22) != d.bus().peek(0x22)
            || b.peek(0x7dfe) != d.bus().peek(0x7dfe);
        if t > 20 && changed && b.peek(0x3de) == 0 && b.peek(0x70a) != 0 && b.peek(0x100) == 0xc0 {
            return Ok(Some(fork));
        }
    }
    Ok(None)
}

pub fn atlas(d: &ControlDeck) -> Result<Vec<Snapshot>, String> {
    let d = &Fork::exact(d);
    let mut rooms = Vec::new();
    for junction in [3, 4] {
        if let Some(fork) = load_layout(d, junction)? {
            let mut room = snapshot(&fork);
            room.junction = Some(junction);
            rooms.push(room);
        }
    }
    Ok(rooms)
}

#[derive(Debug, Deserialize)]
pub struct LayoutEntrance {
    x: u16,
    y: u16,
    junction: u8,
    // Walk through the door as the player does: stand at it and press Up.
    // Some doors lead on without the alternate-level pointer the forced
    // junction looks for, and only the real entry shows where Mario arrives.
    #[serde(default)]
    door: bool,
}

// Stand Mario at a door with the camera on him, press Up, and wait for the
// other side to finish loading. None when the door does not open.
fn enter_door(d: &Fork, x: u16, feet: u16) -> Result<Option<Fork>, String> {
    let mut fork = d.clone();
    for _ in 0..120 {
        if fork.bus().peek(0xeb) != 0 {
            break;
        }
        tick(&mut fork, 0)?;
    }
    let px = x.saturating_sub(8).to_le_bytes();
    let py = feet.saturating_sub(32).to_le_bytes();
    let ram = fork.wram_mut();
    let screens = u16::from(ram[0x22]) + 1;
    let camera = x.saturating_sub(128).min((screens * 256).saturating_sub(256)).to_le_bytes();
    ram[0x90] = px[0];
    ram[0x75] = px[1];
    ram[0xa2] = py[0];
    ram[0x87] = py[1];
    ram[0xfd] = camera[0];
    ram[0x12] = camera[1];
    for _ in 0..20 {
        tick(&mut fork, 0)?;
    }
    let mut entered = false;
    for _ in 0..40 {
        tick(&mut fork, 16)?;
        if fork.bus().peek(0x3de) != 0 {
            entered = true;
            break;
        }
    }
    if !entered {
        return Ok(None);
    }
    for _ in 0..400 {
        tick(&mut fork, 0)?;
        let b = fork.bus();
        // A vertical room runs the display in another mode, so the usual
        // check on the display register does not apply here.
        if b.peek(0x3de) == 0 && b.peek(0x571) == 0 && b.peek(0x70a) != 0 {
            for _ in 0..30 {
                tick(&mut fork, 0)?;
            }
            return Ok(Some(fork));
        }
    }
    Ok(None)
}

// Offline layout extraction. The retail loader consults the source screen's
// junction table. Never write a coordinate or loader flag to the live deck.
// Development aid for studying a mechanism far from the entrance: place
// Mario at a spot in the extracted layout, with the camera, and play a list
// of (buttons, frames). One snapshot follows each entry.
#[derive(Debug, Deserialize)]
pub struct LayoutSpot {
    x: u16,
    feet: u16,
    script: Vec<(u8, u16)>,
    // Another placement to continue from, in the same machine.
    #[serde(default)]
    then: Option<Box<LayoutSpot>>,
}

pub fn linked_layout(start: &ControlDeck, path: &[LayoutEntrance], spot: Option<&LayoutSpot>) -> Result<Vec<Snapshot>, String> {
    let mut deck = Fork::exact(start);
    for portal in path {
        if ![2, 3, 4].contains(&portal.junction) {
            return Err("Unknown layout junction".into());
        }
        let x = portal.x.saturating_sub(8).to_le_bytes();
        let y = portal.y.saturating_sub(16).to_le_bytes();
        let ram = deck.wram_mut();
        ram[0x90] = x[0];
        ram[0x75] = x[1];
        ram[0xa2] = y[0];
        ram[0x87] = y[1];
        let next = if portal.door { enter_door(&deck, portal.x, portal.y + 16)? } else { load_layout(&deck, portal.junction)? };
        let Some(next) = next else {
            return Ok(vec![]);
        };
        deck = next;
    }
    let mut rooms = vec![snapshot(&deck)];
    if let Some(spot) = spot {
        // Let the level finish starting first; it places Mario itself once.
        for _ in 0..120 {
            tick(&mut deck, 0)?;
            if deck.bus().peek(0xeb) != 0 {
                break;
            }
        }
        let mut next = Some(spot);
        while let Some(spot) = next {
            let x = spot.x.saturating_sub(8).to_le_bytes();
            let y = spot.feet.saturating_sub(32).to_le_bytes();
            let ram = deck.wram_mut();
            let screens = u16::from(ram[0x22]) + 1;
            let camera = spot.x.saturating_sub(128).min((screens * 256).saturating_sub(256)).to_le_bytes();
            ram[0x90] = x[0];
            ram[0x75] = x[1];
            ram[0xa2] = y[0];
            ram[0x87] = y[1];
            ram[0xfd] = camera[0];
            ram[0x12] = camera[1];
            for &(mask, frames) in &spot.script {
                for _ in 0..frames {
                    tick(&mut deck, mask)?;
                }
                rooms.push(snapshot(&deck));
            }
            next = spot.then.as_deref();
        }
    }
    Ok(rooms)
}

#[derive(Serialize)]
pub struct MapRoute {
    x: u8,
    y: u8,
    // Which 256-pixel screen of a wide map the spot is on.
    page: u8,
    // The enterable places passed on the way, as [screen, x, y]. Only a search
    // that walks through uncleared stages has any.
    via: Vec<[u8; 3]>,
    steps: usize,
    immediate: bool,
    masks: Vec<u8>,
    path: Vec<[i32; 2]>,
    #[serde(flatten)]
    memory: Snapshot,
}

fn map_step(
    d: &Fork,
    seq: &[u8],
    through: bool,
) -> Result<(Fork, Vec<u8>, Vec<[i32; 2]>, bool, bool), String> {
    let mut fork = d.clone();
    // The game lets Mario walk past one uncleared stage while Jugem's Cloud is
    // in use. Give every step of a "through" search that pass.
    if through {
        fork.wram_mut()[0x3f3] = 7;
    }
    // Where Mario stands, with the screen of a wide map he is on.
    let spot = |f: &Fork| (f.bus().peek(0x77), f.bus().peek(0x79), f.bus().peek(0x75));
    let camera = |f: &Fork| (f.bus().peek(0xfd), f.bus().peek(0x12));
    // Map pixels: a wide map's screens lie side by side.
    let point = |f: &Fork| {
        let (page, x, y) = spot(f);
        [i32::from(page) * 256 + i32::from(x) + 8, i32::from(y) + 16]
    };
    let ready = |f: &Fork| f.bus().peek(0x100) == 0xc0 && f.bus().peek(0x729) == 13 && f.bus().peek(0x7b) == 0;
    let start = spot(&fork);
    let start_camera = camera(&fork);
    let mut moved = false;
    let mut entered = false;
    let mut used = Vec::with_capacity(seq.len());
    let mut path = Vec::new();
    let mut frames = 0usize;
    // One frame of input. Returns true once the step is over: Mario entered
    // something, or he moved and the map is waiting for input again.
    let mut play = |fork: &mut Fork, mask: u8, used: &mut Vec<u8>, path: &mut Vec<[i32; 2]>,
                    moved: &mut bool, entered: &mut bool| -> Result<bool, String> {
        tick(fork, mask)?;
        used.push(mask);
        frames += 1;
        if frames % 2 == 0 {
            let pt = point(fork);
            if path.last() != Some(&pt) {
                path.push(pt);
            }
        }
        let b = fork.bus();
        if b.peek(0x70a) != 0 || (frames > 4 && b.peek(0x100) != 0xc0) {
            *entered = true;
            return Ok(true);
        }
        if spot(fork) != start || b.peek(0x7b) != 0 {
            *moved = true;
        }
        Ok(*moved && ready(fork))
    };
    let mut done = false;
    for &mask in seq {
        if play(&mut fork, mask, &mut used, &mut path, &mut moved, &mut entered)? {
            done = true;
            break;
        }
    }
    // At the edge of the screen a wide map scrolls before Mario walks: the
    // camera moved and he has not. Keep holding the direction until he sets
    // off, then let him arrive.
    let direction = seq.iter().copied().find(|mask| mask & 0xf0 != 0);
    if let (false, false, false, Some(direction)) = (done, moved, entered, direction) {
        if camera(&fork) != start_camera {
            for _ in 0..240 {
                if play(&mut fork, direction, &mut used, &mut path, &mut moved, &mut entered)? {
                    done = true;
                    break;
                }
                if moved {
                    break;
                }
            }
            for _ in 0..150 {
                if done || !moved {
                    break;
                }
                done = play(&mut fork, 0, &mut used, &mut path, &mut moved, &mut entered)?;
            }
            // The map scrolled and went nowhere: not a way on.
            if !entered && !(moved && done) {
                moved = false;
            }
        }
    }
    let end_pt = point(&fork);
    if path.last() != Some(&end_pt) {
        path.push(end_pt);
    }
    Ok((fork, used, path, moved, entered))
}

pub fn map_routes(d: &ControlDeck, through: bool, from: Option<[u8; 3]>) -> Result<Vec<MapRoute>, String> {
    let mut base = Fork::exact(d);
    // Asked from somewhere else on the map (the far end of a pipe, say): stand Mario there.
    if let Some([page, x, y]) = from {
        let w = base.wram_mut();
        w[0x77] = page;
        w[0x79] = x;
        w[0x75] = y;
    }
    let start_x = base.bus().peek(0x79);
    let start_y = base.bus().peek(0x75);
    let start_page = base.bus().peek(0x77);

    let mut enter_seq = vec![0u8; 6];
    enter_seq.extend([1u8; 3]);
    enter_seq.extend([0u8; 90]);
    let mut late_enter_seq = vec![0u8; 80];
    late_enter_seq.extend([1u8; 3]);
    late_enter_seq.extend([0u8; 90]);

    let dir_seqs: Vec<Vec<u8>> = [128u8, 64, 16, 32]
        .into_iter()
        .map(|dir| {
            let mut s = vec![0u8; 6];
            s.extend(std::iter::repeat_n(dir, 14));
            s.extend([0u8; 56]);
            s
        })
        .collect();

    let mut visited: HashSet<(u8, u8, u8)> = HashSet::new();
    let mut found: HashSet<(u8, u8, u8)> = HashSet::new();
    let mut routes: Vec<MapRoute> = Vec::new();
    let mut queue: VecDeque<(u8, u8, u8, Fork, Vec<u8>, Vec<[i32; 2]>, usize, Vec<[u8; 3]>)> =
        VecDeque::new();

    visited.insert((start_page, start_x, start_y));
    queue.push_back((
        start_page,
        start_x,
        start_y,
        base,
        Vec::new(),
        vec![[i32::from(start_page) * 256 + i32::from(start_x) + 8, i32::from(start_y) + 16]],
        0,
        Vec::new(),
    ));

    while let Some((np, nx, ny, deck, masks, path, steps, via)) = queue.pop_front() {
        let mut beyond = via.clone();
        // Test pressing A to enter the current node.
        if !found.contains(&(np, nx, ny)) {
            let (mut end_d, mut used, mut step_path, _, mut entered) = map_step(&deck, &enter_seq, false)?;
            // While the sound of arriving on some panels plays (about a second), the
            // game ignores A. Wait it out and press again before ruling the spot out.
            if !entered && deck.bus().peek(0x4d5) != 0 {
                (end_d, used, step_path, _, entered) = map_step(&deck, &late_enter_seq, false)?;
            }
            if entered {
                beyond.push([np, nx, ny]);
                found.insert((np, nx, ny));
                let mut full_masks = masks.clone();
                full_masks.extend(used);
                let mut full_path = path.clone();
                for pt in step_path {
                    if full_path.last() != Some(&pt) {
                        full_path.push(pt);
                    }
                }
                routes.push(MapRoute {
                    x: nx,
                    y: ny,
                    page: np,
                    via: via.clone(),
                    steps,
                    immediate: false,
                    masks: full_masks,
                    path: full_path,
                    memory: snapshot(&end_d),
                });
            }
        }
        if visited.len() >= 120 {
            continue;
        }
        // Explore all 4 cardinal directions.
        for seq in &dir_seqs {
            let (end_d, used, step_path, moved, entered) = map_step(&deck, seq, through)?;
            if !moved && !entered {
                continue;
            }
            let ex = end_d.bus().peek(0x79);
            let ey = end_d.bus().peek(0x75);
            let ep = end_d.bus().peek(0x77);
            let mut full_masks = masks.clone();
            full_masks.extend(used);
            let mut full_path = path.clone();
            for pt in step_path {
                if full_path.last() != Some(&pt) {
                    full_path.push(pt);
                }
            }
            if entered {
                if found.insert((ep, ex, ey)) {
                    routes.push(MapRoute {
                        x: ex,
                        y: ey,
                        page: ep,
                        via: beyond.clone(),
                        steps: steps + 1,
                        immediate: true,
                        masks: full_masks,
                        path: full_path,
                        memory: snapshot(&end_d),
                    });
                }
            } else if visited.insert((ep, ex, ey)) {
                queue.push_back((ep, ex, ey, end_d, full_masks, full_path, steps + 1, beyond.clone()));
            }
        }
    }
    Ok(routes)
}
