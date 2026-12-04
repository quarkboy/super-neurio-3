//! Raw cost of the primitives every forecast is built from: cloning a console,
//! clocking one headless frame, and doing both on many threads at once.
//! cargo run --offline --example sim_microbench -- ROM STATE
use std::time::Instant;
use tetanes_core::{
    control_deck::{Config, ControlDeck, HeadlessMode},
    memory::RamState,
};

#[path = "../src/probe/vblank.rs"]
#[allow(dead_code)]
mod vblank;

fn ms(t: Instant) -> f64 {
    t.elapsed().as_secs_f64() * 1000.0
}

fn frames(d: &mut ControlDeck, n: usize, fast: bool) {
    for _ in 0..n {
        if fast {
            vblank::clock_frame(d).unwrap();
        } else {
            let _ = d.clock_frame().unwrap();
        }
    }
}

fn main() {
    let args: Vec<_> = std::env::args().collect();
    let mut deck = ControlDeck::with_config(Config::default().with_ram_state(RamState::AllZeros));
    deck.load_rom_path(&args[1]).unwrap();
    let bytes = std::fs::read(&args[2]).unwrap();
    let state = bytes
        .strip_prefix(b"NESFRAME1")
        .map_or(&bytes[..], |b| &b[256 * 240 * 4..]);
    deck.load_state(state).unwrap();
    println!("size_of ControlDeck = {} bytes (inline part)", std::mem::size_of::<ControlDeck>());

    // 1. Clone
    for _ in 0..50 {
        let _ = std::hint::black_box(deck.clone());
    }
    let n = 2000;
    let t = Instant::now();
    for _ in 0..n {
        let _ = std::hint::black_box(deck.clone());
    }
    println!("clone: {:.1} us each", ms(t) * 1000.0 / n as f64);

    // 2. Single-thread frames
    let n = 3000;
    let mut d = deck.clone();
    let t = Instant::now();
    frames(&mut d, n, false);
    println!("rendered frame (video+audio): {:.1} us", ms(t) * 1000.0 / n as f64);
    let mut d = deck.clone();
    d.set_headless_mode(HeadlessMode::NO_VIDEO | HeadlessMode::NO_AUDIO);
    let t = Instant::now();
    frames(&mut d, n, false);
    println!("headless frame, core clock: {:.1} us", ms(t) * 1000.0 / n as f64);
    let mut d = deck.clone();
    d.set_headless_mode(HeadlessMode::NO_VIDEO | HeadlessMode::NO_AUDIO);
    let t = Instant::now();
    frames(&mut d, n, true);
    println!(
        "headless frame, prediction clock (env VBLANK_SKIP={:?} EVENT_PPU={:?}): {:.1} us",
        std::env::var("NES_PREDICTION_VBLANK_SKIP").ok(),
        std::env::var("NES_PREDICTION_EVENT_PPU").ok(),
        ms(t) * 1000.0 / n as f64
    );

    // 2b. How much 6502 work a frame really contains.
    let mut d = deck.clone();
    d.set_headless_mode(HeadlessMode::NO_VIDEO | HeadlessMode::NO_AUDIO);
    let (mut executed, mut idle) = (0u64, 0u64);
    for _ in 0..600 {
        let frame = d.frame_number();
        while d.frame_number() == frame {
            let pc = d.bus().cpu.pc;
            let before = d.bus().cpu.cycle;
            d.clock_instr().unwrap();
            let spent = u64::from(d.bus().cpu.cycle.wrapping_sub(before));
            executed += spent;
            // GraphicsBuf_Prep_And_WaitVSync polling loop (LDA $10 / BPL).
            if matches!(pc, 0x96fb | 0x96fd | 0xa81c | 0xa81e) {
                idle += spent;
            }
        }
    }
    println!(
        "6502 cycles per frame: {} total, {} in the wait-for-vblank loop ({:.0}%), {} of game logic",
        executed / 600, idle / 600, 100.0 * idle as f64 / executed as f64, (executed - idle) / 600
    );

    // 2c. What the prediction clock still executes per frame.
    let mut d = deck.clone();
    d.set_headless_mode(HeadlessMode::NO_VIDEO | HeadlessMode::NO_AUDIO);
    let (c0, l0, p0) = (d.bus().cpu.cycle, vblank::scanlines_skipped(), vblank::dots_skipped());
    frames(&mut d, 600, true);
    println!(
        "prediction clock per frame: {} CPU cycles still executed of 29780, {:.0} scanlines skipped of 262, {:.0} PPU dots skipped of 89342",
        d.bus().cpu.cycle.wrapping_sub(c0) / 600,
        (vblank::scanlines_skipped() - l0) as f64 / 600.0,
        (vblank::dots_skipped() - p0) as f64 / 600.0
    );

    // 3. A typical trial: clone + 60 frames, repeated
    let t = Instant::now();
    for _ in 0..200 {
        let mut d = deck.clone();
        d.set_headless_mode(HeadlessMode::NO_VIDEO | HeadlessMode::NO_AUDIO);
        frames(&mut d, 60, true);
    }
    println!("clone + 60 frames, 1 thread: {:.2} ms per trial", ms(t) / 200.0);

    // 4. Thread scaling: T threads each do `per` trials of clone + 60 frames.
    for threads in [1usize, 2, 4, 6, 8, 12, 16] {
        let per = 40;
        let t = Instant::now();
        std::thread::scope(|s| {
            for _ in 0..threads {
                s.spawn(|| {
                    for _ in 0..per {
                        let mut d = deck.clone();
                        d.set_headless_mode(HeadlessMode::NO_VIDEO | HeadlessMode::NO_AUDIO);
                        frames(&mut d, 60, true);
                    }
                });
            }
        });
        let wall = ms(t);
        println!(
            "{threads:2} threads: wall {wall:7.1} ms, {:.0} frames/s total, {:.1} us/frame/thread",
            (threads * per * 60) as f64 / wall * 1000.0,
            wall * 1000.0 / (per * 60) as f64
        );
    }

    // 5. Spawning a scoped thread pool that does nothing.
    let t = Instant::now();
    for _ in 0..200 {
        std::thread::scope(|s| {
            for _ in 0..16 {
                s.spawn(|| std::hint::black_box(0));
            }
        });
    }
    println!("spawn+join 16 scoped threads: {:.0} us", ms(t) * 1000.0 / 200.0);
}
