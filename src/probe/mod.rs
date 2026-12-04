//! Input-only forecasts from the live NES. All speculative state stays in clones.
mod followups;
mod forecast;
mod layout;
mod map;
mod prefix;
mod scroll;
pub(crate) mod vblank;

use base64::{Engine, engine::general_purpose::STANDARD};
use followups::{Follow, NeutralHandoff, moving_ceiling, stable, static_feet};
use forecast::{
    CoursePath, FinishForecast, MoveEnd, MoveProgress, RngSummary, boss_hits, coord, display_feet,
    finish_forecast, forecast, inv_count, is_zero, objective_won, on_deck, player_x, run_single,
    seed_rng, took_damage, y_coord,
};
use serde::{Deserialize, Serialize};
use std::collections::{HashMap, HashSet};
use std::sync::Mutex;
use std::sync::atomic::{AtomicUsize, Ordering};
use std::time::{Duration, Instant};
use super::fork::{Fork, Peek};
use tetanes_core::control_deck::ControlDeck;

pub use forecast::{ShellBricks, Snapshot};
pub use layout::{LayoutEntrance, LayoutSpot, linked_layout};
pub use map::map_routes;
pub use scroll::scroll_route;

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
    memory: forecast::Snapshot,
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
            trace: self,
            kind,
            index,
            started: self.rows.map(|_| Instant::now()),
            frames: 0,
            clock: Duration::ZERO,
            slowest: Duration::ZERO,
            slowest_frame: 0,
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
        if self.started.is_none() {
            return deck.tick(mask);
        }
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
                move_index: self.trace.move_index,
                kind: self.kind,
                index: self.index,
                frames: self.frames,
                clock_ms: ms(self.clock),
                elapsed_ms: ms(start.elapsed()),
                slowest_frame_ms: ms(self.slowest),
                slowest_frame: self.slowest_frame,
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

pub struct RunConfig {
    pub summarize_rng: bool,
    pub mode: EndpointMode,
    pub share_prefixes: bool,
}

pub fn run(
    base: Fork,
    moves: &[Maneuver],
    cfg: RunConfig,
    endpoints: &mut Endpoints,
    mut profile: Option<&mut BatchProfile>,
    simulations: Option<&Mutex<Vec<Simulation>>>,
) -> Result<Vec<Forecast>, String> {
    let RunConfig {
        summarize_rng,
        mode,
        share_prefixes,
    } = cfg;
    let trace = |move_index| MoveTrace {
        move_index,
        rows: simulations,
    };
    if moves.len() > 100
        || moves.iter().any(|m| {
            m.masks.is_empty()
                || m.masks.len() > 180
                || m.stop_on_shell_brick.is_some_and(|slot| slot >= 5)
                || (summarize_rng && (m.map || m.rng_samples == 0))
        })
    {
        return Err("Invalid course probe".into());
    }
    if moves.is_empty() {
        return Ok(Vec::new());
    }
    let workers = std::thread::available_parallelism().map_or(1, usize::from);
    let tree = share_prefixes
        && moves.len() > 1
        && !summarize_rng
        && mode != EndpointMode::Reuse
        && moves
            .iter()
            .all(|m| !m.check_next && !m.map && !m.pause_on_footing);
    let checked = moves.iter().filter(|m| m.check_next).count().max(1);
    let follow_lanes = (workers / checked).clamp(1, 8);
    let can_reuse = |m: &Maneuver| {
        mode == EndpointMode::Reuse
            && m.rng_samples > 0
            && !m.jump
            && !m.map
            && !m.pause_on_footing
            && m.stop_on_shell_brick.is_none()
    };
    let sampled_batch = summarize_rng || moves.iter().all(|m| !m.map && m.rng_samples > 1);
    let reuse: Vec<_> = moves
        .iter()
        .map(|m| {
            if can_reuse(m) && (m.rng_samples == 1 || sampled_batch) {
                endpoints
                    .first_seed
                    .get(&endpoint_key(m.rng_samples, &m.masks))
            } else {
                None
            }
        })
        .collect();
    if let Some(p) = profile.as_deref_mut() {
        p.reused_endpoints = reuse.iter().flatten().count();
    }

    // Exact action checks also need the survival/damage summary for a single seed.
    // Group all (move, seed) pairs into one parallel batch.
    if sampled_batch {
        let base_hits = boss_hits(&base);
        let base_inv = inv_count(&base);
        let base_obj = objective_won(&base, base_inv);
        let cached_samples: Vec<_> = moves
            .iter()
            .map(|m| {
                if can_reuse(m) {
                    endpoints
                        .samples
                        .get(&endpoint_key(m.rng_samples, &m.masks))
                } else {
                    None
                }
            })
            .collect();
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
            let seeded: Vec<_> = tasks.iter().map(|&(i, k)| (i, Some(k))).collect();
            Some(prefix::simulate(
                &base,
                moves,
                &seeded,
                &sample_slots,
                workers,
                simulations,
            )?)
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
                                    (
                                        (*end.deck).clone(),
                                        moves[mi].masks.len(),
                                        end.path.clone(),
                                    )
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
                    if k == 0 && reuse[mi].is_some() {
                        reused_samples += 1;
                    } else {
                        sampled_frames += frames;
                    }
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
                            retained_first.push((
                                mi,
                                *frames,
                                Endpoint {
                                    deck: Box::new(deck.clone()),
                                    path: path.clone(),
                                    safe_wait: None,
                                },
                            ));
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
                endpoints
                    .first_seed
                    .entry(endpoint_key(
                        moves[mi].rng_samples,
                        &moves[mi].masks[..frames],
                    ))
                    .or_insert(end);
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
                            let f = finish_forecast(
                                &rep_d,
                                &moves[i],
                                FinishForecast {
                                    frames: rep_f,
                                    path: rep_p,
                                    rng: Some(summary),
                                    follow_lanes,
                                    known_wait: None,
                                },
                                trace(i),
                            )?;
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
        if let (Some(p), Some(a), Some(b), Some(c)) =
            (profile, start, after_rollout, after_reduction)
        {
            p.workers = thread_count;
            p.reused_endpoints = reused_samples;
            p.sampled_frames = Some(
                prefix_work
                    .as_ref()
                    .map_or(sampled_frames, |w| w.emulated_frames),
            );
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
        let tasks: Vec<_> = moves
            .iter()
            .enumerate()
            .map(|(i, m)| (i, (m.rng_samples == 1).then_some(0)))
            .collect();
        let ends: Vec<_> = tasks.iter().map(|_| Mutex::new(None)).collect();
        let work = prefix::simulate(&base, moves, &tasks, &ends, workers, simulations)?;
        if let Some(p) = profile.as_deref_mut() {
            p.prefix_tree = Some(work);
        }
        Some(ends)
    } else {
        None
    };
    let landing_clock =
        (profile.is_some() && moves.iter().any(|m| m.check_next)).then(std::time::Instant::now);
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
                            let mut f = finish_forecast(
                                &deck,
                                &moves[i],
                                FinishForecast {
                                    frames,
                                    path,
                                    rng: None,
                                    follow_lanes,
                                    known_wait: None,
                                },
                                trace(i),
                            )?;
                            if mode == EndpointMode::Retain && moves[i].rng_samples == 1 {
                                f.retained = Some(Box::new(deck));
                            }
                            f
                        } else if let Some(end) = reuse[i].filter(|_| moves[i].rng_samples == 1) {
                            finish_forecast(
                                &end.deck,
                                &moves[i],
                                FinishForecast {
                                    frames: moves[i].masks.len(),
                                    path: end.path.clone(),
                                    rng: None,
                                    follow_lanes,
                                    known_wait: end.safe_wait,
                                },
                                trace(i),
                            )?
                        } else {
                            forecast(
                                base.clone(),
                                &moves[i],
                                follow_lanes,
                                mode == EndpointMode::Retain,
                                trace(i),
                            )?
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
            p.sampled_frames = Some(
                forecasts
                    .iter()
                    .zip(&reuse)
                    .filter(|(_, end)| end.is_none())
                    .map(|(f, _)| f.frames)
                    .sum(),
            );
        }
    }
    if mode == EndpointMode::Retain {
        for (m, f) in moves.iter().zip(&mut forecasts) {
            if let Some(deck) = f.retained.take() {
                // Dense menus can arrive in several batches. Overflow falls
                // back to ordinary simulation on subsequent lookups.
                if endpoints.first_seed.len() < 192 {
                    endpoints
                        .first_seed
                        .entry(endpoint_key(m.rng_samples, &m.masks[..f.frames]))
                        .or_insert_with(|| Endpoint {
                            deck,
                            path: f.path.clone(),
                            safe_wait: None,
                        });
                }
            }
        }
    } else if mode == EndpointMode::Reuse {
        for (m, f) in moves.iter().zip(&forecasts) {
            if m.rng_samples == 1
                && !m.map
                && !m.jump
                && !m.pause_on_footing
                && m.check_next
                && let Some(wait) = f
                    .measured_wait
                    .or_else(|| f.follow.as_ref().map(|survey| survey.safe_wait))
                && let Some(end) = endpoints
                    .first_seed
                    .get_mut(&endpoint_key(m.rng_samples, &m.masks))
            {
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
pub fn verify_step(
    exact: &ControlDeck,
    core: &crate::logic_core::LogicCore,
    frames: usize,
) -> bool {
    let bus = exact.bus();
    let diffs: Vec<u16> = (0..0x100u16)
        .chain(0x200..0x800)
        .chain(0x6000..0x8000)
        .filter(|&a| bus.peek(a) != core.peek(a))
        .collect();
    let total = STEPPED.fetch_add(frames, Ordering::Relaxed) + frames;
    if !diffs.is_empty() {
        let differed = STEP_DIFFERED.fetch_add(1, Ordering::Relaxed) + 1;
        eprintln!(
            "LOGIC_VERIFY step differed after {frames} frames at {:04x?}{} ({differed} differing steps in {total} stepped frames)",
            &diffs[..diffs.len().min(8)],
            if diffs.len() > 8 {
                format!(" and {} more", diffs.len() - 8)
            } else {
                String::new()
            }
        );
    }
    diffs.is_empty()
}

pub fn verify_step_totals() -> (usize, usize) {
    (
        STEPPED.load(Ordering::Relaxed),
        STEP_DIFFERED.load(Ordering::Relaxed),
    )
}

static VERIFIED: AtomicUsize = AtomicUsize::new(0);
static DIFFERED: AtomicUsize = AtomicUsize::new(0);

// Compare logic-core forecasts with the exact emulator's for the same probe.
// The stack page is excluded: bytes below the stack pointer are dead and
// depend on which instruction the last interrupt happened to land on.
pub fn verify(reference: &[Forecast], forecasts: &[Forecast]) {
    let normal = |f: &Forecast| {
        let mut v = serde_json::to_value(f).unwrap_or_default();
        if let Some(ram) = v
            .get("ram")
            .and_then(|r| r.as_str())
            .and_then(|r| STANDARD.decode(r).ok())
        {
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
            let mut keys: Vec<_> = a
                .as_object()
                .into_iter()
                .flatten()
                .filter(|(k, v)| b.get(k.as_str()) != Some(*v))
                .map(|(k, _)| k.as_str())
                .collect();
            keys.extend(
                b.as_object()
                    .into_iter()
                    .flatten()
                    .filter(|(k, _)| a.get(k.as_str()).is_none())
                    .map(|(k, _)| k.as_str()),
            );
            lines.push(format!("move {i} [{}]", keys.join(",")));
        }
    }
    let total = VERIFIED.fetch_add(forecasts.len(), Ordering::Relaxed) + forecasts.len();
    let differed = DIFFERED.fetch_add(lines.len(), Ordering::Relaxed) + lines.len();
    if !lines.is_empty() {
        eprintln!(
            "LOGIC_VERIFY {differed}/{total} forecasts differ so far; this probe: {}",
            lines.join("; ")
        );
    }
}

pub fn verify_totals() -> (usize, usize) {
    (
        VERIFIED.load(Ordering::Relaxed),
        DIFFERED.load(Ordering::Relaxed),
    )
}
