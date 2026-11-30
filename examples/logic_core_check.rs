//! Differential check of the logic-only core against the exact emulator.
//! The exact emulator plays random held inputs. Every `horizon` frames a core
//! is seeded from it and both run the same inputs with no further syncing, as
//! a forecast would. Work RAM and cartridge RAM are compared after each frame.
//! Bytes below the stack pointer are dead and reported separately.
//! cargo run --offline --example logic_core_check -- ROM STATE [episodes] [horizon] [seed]
use std::time::Instant;
use tetanes_core::{
    control_deck::{Config, ControlDeck, HeadlessMode},
    input::{JoypadBtn, Player},
    memory::RamState,
};

#[path = "../src/logic_core.rs"]
#[allow(dead_code)]
mod logic_core;
use logic_core::{LogicCore, Rom};

const BUTTONS: [JoypadBtn; 8] = [
    JoypadBtn::A, JoypadBtn::B, JoypadBtn::Select, JoypadBtn::Start,
    JoypadBtn::Up, JoypadBtn::Down, JoypadBtn::Left, JoypadBtn::Right,
];

fn press(deck: &mut ControlDeck, mask: u8) {
    let pad = deck.joypad_mut(Player::One);
    for (i, b) in BUTTONS.into_iter().enumerate() {
        pad.set_button(b, mask & (1 << i) != 0);
    }
}

fn main() {
    let args: Vec<_> = std::env::args().collect();
    let episodes: usize = args.get(3).map_or(40, |s| s.parse().unwrap());
    let horizon: usize = args.get(4).map_or(180, |s| s.parse().unwrap());
    let mut rng: u64 = args.get(5).map_or(1, |s| s.parse().unwrap());
    let frames = episodes * horizon;
    let rom = Rom::load(&args[1]).unwrap();
    let mut deck = ControlDeck::with_config(Config::default().with_ram_state(RamState::AllZeros));
    deck.load_rom_path(&args[1]).unwrap();
    let bytes = std::fs::read(&args[2]).unwrap();
    let state = bytes.strip_prefix(b"NESFRAME1").map_or(&bytes[..], |b| &b[256 * 240 * 4..]);
    deck.load_state(state).unwrap();
    deck.set_headless_mode(HeadlessMode::NO_VIDEO | HeadlessMode::NO_AUDIO);
    let start = deck.clone();

    // Held-input segments like the planner's moves: a direction, B, and jump taps.
    let mut next = move || {
        rng ^= rng << 13;
        rng ^= rng >> 7;
        rng ^= rng << 17;
        rng
    };
    let mut masks = Vec::with_capacity(frames);
    while masks.len() < frames {
        let r = next();
        let dir = [0u8, 128, 128, 128, 64, 32][(r % 6) as usize];
        let run = if r & 0x100 != 0 { 2 } else { 0 };
        let hold = 4 + (r >> 12) % 50;
        let jump_at = (r >> 20) % 40;
        let jump_len = 1 + (r >> 28) % 30;
        for t in 0..hold {
            let jump = u8::from(t >= jump_at && t < jump_at + jump_len);
            masks.push(dir | run | jump);
        }
    }
    masks.truncate(frames);

    let (mut clean, mut refused, mut unsupported) = (0usize, 0usize, 0usize);
    let mut dead_stack_frames = 0usize;
    let mut failures = Vec::new();
    let mut core = None;
    let mut diverged = false;
    // Frames whose live memory differed, and whether the latest frame did.
    let (mut differing, mut last_differs, mut transient) = (0usize, false, 0usize);
    for (f, &mask) in masks.iter().enumerate() {
        if f % horizon == 0 {
            if f > 0 && core.is_some() {
                if !diverged { clean += 1 } else if !last_differs { transient += 1 }
            }
            core = LogicCore::from_deck(&deck, &rom);
            refused += usize::from(core.is_none());
            diverged = false;
        }
        press(&mut deck, mask);
        let _ = deck.clock_frame().unwrap();
        let Some(fork) = core.as_mut() else { continue };
        fork.set_buttons(mask);
        fork.clock_frame();
        let bus = deck.bus();
        let dead = 0x100..=0x100 + u16::from(bus.cpu.sp);
        let mut live = Vec::new();
        let mut stale = false;
        for a in (0..0x800u16).chain(0x6000..0x8000) {
            if bus.peek(a) != fork.peek(a) {
                if dead.contains(&a) { stale = true } else { live.push(a) }
            }
        }
        dead_stack_frames += usize::from(stale);
        last_differs = !live.is_empty();
        differing += usize::from(last_differs);
        if (!live.is_empty() || fork.unsupported != 0) && !diverged {
            diverged = true;
            unsupported += fork.unsupported as usize;
            let detail: Vec<String> = live.iter().take(10)
                .map(|&a| format!("${a:04x} exact {:02x} core {:02x}", bus.peek(a), fork.peek(a))).collect();
            failures.push(format!("episode {} diverged {} frames in ({} bytes): {}",
                f / horizon, f % horizon + 1, live.len(), detail.join(", ")));
        }
    }
    if core.is_some() {
        if !diverged { clean += 1 } else if !last_differs { transient += 1 }
    }
    println!("{episodes} forecasts of {horizon} frames: {clean} identical in live memory, {} differed at some frame ({transient} of those matched again by the last frame, {differing} differing frames in all), {refused} could not be seeded, {unsupported} unsupported accesses; dead stack bytes differed on {dead_stack_frames} frames",
        failures.len());
    for line in failures.iter().take(6) {
        println!("  {line}");
    }

    // Speed on the same inputs from the same start.
    let sample = &masks[..masks.len().min(3000)];
    let mut exact = start.clone();
    let t = Instant::now();
    for &mask in sample {
        press(&mut exact, mask);
        let _ = exact.clock_frame().unwrap();
    }
    let exact_us = t.elapsed().as_secs_f64() * 1e6 / sample.len() as f64;
    let Some(mut fast) = LogicCore::from_deck(&start, &rom) else { return };
    let t = Instant::now();
    for &mask in sample {
        fast.set_buttons(mask);
        fast.clock_frame();
    }
    let core_us = t.elapsed().as_secs_f64() * 1e6 / sample.len() as f64;
    let t = Instant::now();
    for _ in 0..2000 {
        std::hint::black_box(LogicCore::from_deck(&start, &rom));
    }
    let seed_us = t.elapsed().as_secs_f64() * 1e6 / 2000.0;
    println!("  exact core clock {exact_us:.0} us/frame, logic core {core_us:.1} us/frame ({:.0}x), seeding {seed_us:.0} us", exact_us / core_us);
}
