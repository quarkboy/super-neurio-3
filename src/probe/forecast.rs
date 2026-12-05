use super::followups::{
    FollowupOptions, NeutralCheck, followups, moving_ceiling, neutral_check, onward, stable,
};
use super::{Forecast, Fork, Maneuver, MoveTrace, Peek};
use base64::{Engine, engine::general_purpose::STANDARD};
use serde::Serialize;

#[derive(Serialize)]
pub(super) struct RngSummary {
    #[serde(skip_serializing_if = "Vec::is_empty")]
    pub(super) exit_contacts: Vec<[i32; 2]>,
    pub(super) samples: usize,
    pub(super) survived: usize,
    pub(super) damaged: usize,
    pub(super) grounded: usize,
    pub(super) boss_hits: usize,
    pub(super) objectives: usize,
    pub(super) end_spread: i32,
}

#[derive(Serialize)]
pub struct Snapshot {
    ram: String,
    cart: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    junction: Option<u8>,
}

pub(super) fn snapshot(d: &Fork) -> Snapshot {
    let b = d.bus();
    let bytes = |lo, hi| STANDARD.encode((lo..hi).map(|a| b.peek(a)).collect::<Vec<_>>());
    Snapshot {
        junction: None,
        ram: bytes(0, 0x800),
        cart: bytes(0x6000, 0x8000),
    }
}

pub(super) fn coord(d: &Fork, lo: u16, hi: u16) -> i32 {
    i32::from(d.bus().peek(lo)) + 256 * i32::from(d.bus().peek(hi))
}

pub(super) fn y_coord(d: &Fork, lo: u16, hi: u16) -> i32 {
    i32::from(d.bus().peek(lo)) + 256 * i32::from(d.bus().peek(hi) as i8)
}

pub(super) fn player_x(d: &Fork) -> i32 {
    coord(d, 0x90, 0x75) + 8
}

pub(super) fn display_feet(d: &Fork) -> i32 {
    let feet = y_coord(d, 0xa2, 0x87) + 32;
    let b = d.bus();
    if moving_ceiling(d) {
        feet + 239 - i32::from(b.peek(0xfc))
    } else {
        feet
    }
}

pub(super) fn on_deck(d: &Fork) -> bool {
    let b = d.bus();
    let x = player_x(d);
    let feet = coord(d, 0xa2, 0x87) + 32;
    (0..5).any(|i| {
        let id = b.peek(0x671 + i);
        // The cloud lift of 6-2 is four tiles wide; the other platforms are three.
        let width = if id == 0x2c { 64 } else { 48 };
        matches!(
            id,
            0x26 | 0x27 | 0x28 | 0x2c | 0x36 | 0x37 | 0x38 | 0x3a | 0x3c | 0x3e | 0x44 | 0x54
        ) && b.peek(0x661 + i) == 2
            && (coord(d, 0x91 + i, 0x76 + i) - 4..coord(d, 0x91 + i, 0x76 + i) + width + 4)
                .contains(&x)
            && (feet - (coord(d, 0xa3 + i, 0x88 + i) + 1)).abs() <= 2
            && b.peek(0xd8) == 0
    })
}

pub(super) fn tick(d: &mut Fork, mask: u8) -> Result<(), String> {
    d.tick_exact_clock(mask)
}

// A lone trajectory is forecast exactly, from the live RNG pool and frame
// counter. Only sampled forecasts are seeded. Seeding a single forecast with
// a fixed fake phase made it wrong about anything timed by Counter_1, such as
// Ptooie's spike ball, in the same way on every life.
pub(super) fn seed_rng(d: &mut Fork, sample_idx: usize, samples: usize) {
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

pub(super) fn boss_hits(d: &Fork) -> i32 {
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

pub(super) fn inv_count(d: &Fork) -> usize {
    let b = d.bus();
    (0x7d80..0x7d9c).filter(|&a| b.peek(a) != 0).count()
}

pub(super) fn objective_won(d: &Fork, base_inv: usize) -> bool {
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

pub(super) fn took_damage(
    d: &Fork,
    base_suit: u8,
    base_flash: u8,
    base_suit_lost: u8,
) -> bool {
    let b = d.bus();
    b.peek(0xf1) == 0
        && (b.peek(0xed) < base_suit
            || b.peek(0x552) > base_flash
            || (b.peek(0x554) > 0 && base_suit_lost == 0))
}

#[derive(Clone, Serialize)]
pub(super) struct CoursePath {
    pub(super) path: Vec<[i32; 2]>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub(super) exit_contact: Option<[i32; 2]>,
}

pub(super) type MoveEnd = (Fork, usize, CoursePath);

// Sample the breakable tiles in the kicked shell's swept contact area before
// one NES frame. A changed tile while that same shell is sliding is the impact.
pub struct ShellBricks {
    slot: u16,
    actor: u8,
    cells: [u16; 6],
    count: usize,
}

impl ShellBricks {
    pub fn before<B: Peek>(b: B, slot: u8) -> Option<Self> {
        if slot >= 5 {
            return None;
        }
        let slot = u16::from(slot);
        if !matches!(b.peek(0x661 + slot), 3..=5) {
            return None;
        }
        let x = i32::from(b.peek(0x91 + slot)) + 256 * i32::from(b.peek(0x76 + slot));
        let y = i32::from(b.peek(0xa3 + slot)) + 256 * i32::from(b.peek(0x88 + slot) as i8);
        let vertical = b.peek(0x3ef) != 0;
        let mut contact = Self {
            slot,
            actor: b.peek(0x671 + slot),
            cells: [0; 6],
            count: 0,
        };
        for col in (x - 6).div_euclid(16)..=(x + 21).div_euclid(16) {
            for row in y.div_euclid(16)..=(y + 15).div_euclid(16) {
                let offset = if vertical {
                    if !(0..16).contains(&col) || !(0..240).contains(&row) {
                        continue;
                    }
                    row * 16 + col
                } else {
                    if !(0..240).contains(&col) || !(0..27).contains(&row) {
                        continue;
                    }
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

    pub fn impact<B: Peek>(&self, b: B) -> Option<[u16; 2]> {
        if b.peek(0x661 + self.slot) != 5 || b.peek(0x671 + self.slot) != self.actor {
            return None;
        }
        let addr = *self.cells[..self.count]
            .iter()
            .find(|&&addr| !(0x67..=0x70).contains(&b.peek(addr)))?;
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
pub(super) struct MoveProgress {
    pub(super) frames: usize,
    path: Vec<[i32; 2]>,
    previous_position: [i32; 2],
    tracking_departure: bool,
    exit_contact: Option<[i32; 2]>,
    air: bool,
    pub(super) settled: usize,
}

impl MoveProgress {
    pub(super) fn new(d: &Fork) -> Self {
        Self {
            frames: 0,
            path: vec![[player_x(d), display_feet(d)]],
            air: false,
            settled: 0,
            previous_position: [player_x(d), y_coord(d, 0xa2, 0x87) + 32],
            tracking_departure: d.bus().peek(0x70a) != 0
                && d.bus().peek(0x3de) == 0
                && d.bus().peek(0x571) == 0,
            exit_contact: None,
        }
    }

    fn record_point(&mut self, d: &Fork) {
        let pt = [player_x(d), display_feet(d)];
        if self.path.last() != Some(&pt) {
            self.path.push(pt);
        }
    }

    pub(super) fn observe(&mut self, d: &Fork, track_landing: bool) -> bool {
        self.frames += 1;
        if self.frames.is_multiple_of(2) {
            self.record_point(d);
        }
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
        self.settled = if track_landing && self.air && stable(d) {
            self.settled + 1
        } else {
            0
        };
        false
    }

    pub(super) fn finish(mut self, d: Fork) -> MoveEnd {
        self.record_point(&d);
        (
            d,
            self.frames,
            CoursePath {
                path: self.path,
                exit_contact: self.exit_contact,
            },
        )
    }
}

pub(super) fn is_zero(n: &usize) -> bool {
    *n == 0
}

pub(super) fn run_single(
    mut d: Fork,
    m: &Maneuver,
    trace: MoveTrace,
    seed: Option<usize>,
) -> Result<MoveEnd, String> {
    let mut trial = trace.trial("move", seed);
    let mut progress = MoveProgress::new(&d);
    for &mask in &m.masks {
        let contact = m
            .stop_on_shell_brick
            .and_then(|slot| ShellBricks::before(d.bus(), slot));
        let was_air = m.pause_on_footing && d.bus().peek(0xd8) != 0;
        trial.tick(&mut d, mask)?;
        if progress.observe(&d, m.jump)
            || (m.jump && progress.settled == 3)
            || contact.and_then(|c| c.impact(d.bus())).is_some()
        {
            break;
        }
        if m.pause_on_footing {
            let air = d.bus().peek(0xd8) != 0;
            if air != was_air && (!air || mask & 1 == 0) {
                break;
            }
        }
    }
    Ok(progress.finish(d))
}

pub(super) fn forecast(
    mut d: Fork,
    m: &Maneuver,
    follow_lanes: usize,
    retain: bool,
    trace: MoveTrace,
) -> Result<Forecast, String> {
    if m.map {
        let mut trial = trace.trial("map", None);
        let start_x = d.bus().peek(0x79);
        let start_y = d.bus().peek(0x75);
        let mut moved = false;
        let mut frames = 0usize;
        let mut path = vec![[i32::from(start_x) + 8, i32::from(start_y) + 16]];
        for &mask in &m.masks {
            trial.tick(&mut d, mask)?;
            frames += 1;
            let b = d.bus();
            let mx = b.peek(0x79);
            let my = b.peek(0x75);
            if frames.is_multiple_of(2) {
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
            path: CoursePath {
                path,
                exit_contact: None,
            },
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
    let mut f = finish_forecast(
        &d,
        m,
        FinishForecast {
            frames,
            path,
            rng,
            follow_lanes,
            known_wait: None,
        },
        trace,
    )?;
    if retain && m.rng_samples == 1 {
        f.retained = Some(Box::new(d));
    }
    Ok(f)
}

pub(super) struct FinishForecast {
    pub(super) frames: usize,
    pub(super) path: CoursePath,
    pub(super) rng: Option<RngSummary>,
    pub(super) follow_lanes: usize,
    pub(super) known_wait: Option<usize>,
}

pub(super) fn finish_forecast(
    d: &Fork,
    m: &Maneuver,
    opts: FinishForecast,
    trace: MoveTrace,
) -> Result<Forecast, String> {
    let FinishForecast {
        frames,
        path,
        rng,
        follow_lanes,
        known_wait,
    } = opts;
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
        neutral_handoff: if neutral.safe_through_horizon {
            neutral.handoff
        } else {
            None
        },
        landing_profile: None,
        neutral_death: neutral.death,
        neutral_damage: neutral.damage,
        rested: neutral.rested,
        neutral_safe,
        frames,
        deck,
        onward: if deck && !m.skip_onward {
            onward(d, trace)?
        } else {
            None
        },
        card: d.bus().peek(0x7974) & 128 != 0,
        follow: if m.check_next && !neutral_safe {
            let known = if (m.prune_resting || m.first_known_escape) && m.scroll_window {
                m.known_landing_x
            } else {
                None
            };
            Some(followups(
                d,
                FollowupOptions {
                    lanes: follow_lanes,
                    known,
                    safe_wait: known_wait.or(neutral.safe_wait),
                    immediate_evasion: m.immediate_evasion,
                    threatened: neutral.death.is_some() || neutral.damage.is_some(),
                    swim: m.swim_follow,
                },
                trace,
            )?)
        } else {
            None
        },
        path,
        rng,
        memory: snapshot(d),
    })
}
