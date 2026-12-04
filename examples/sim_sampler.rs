//! In-process SIGPROF sampler for the headless frame loop (no perf on this box).
//! Writes sampled program counters, relative to the load base, one per line.
//! cargo run --offline --example sim_sampler -- ROM STATE OUT [frames]
//! Then: llvm-addr2line -e target/debug/examples/sim_sampler -f -i -C < OUT
use std::io::Write;
use std::sync::atomic::{AtomicUsize, Ordering};
use tetanes_core::{
    control_deck::{Config, ControlDeck, HeadlessMode},
    memory::RamState,
};

#[path = "../src/probe/vblank.rs"]
#[allow(dead_code)]
mod vblank;

const CAP: usize = 1 << 18;
static mut PCS: [usize; CAP] = [0; CAP];
static COUNT: AtomicUsize = AtomicUsize::new(0);

#[repr(C)]
struct SigAction {
    handler: usize,
    mask: [u64; 16],
    flags: i32,
    restorer: usize,
}
#[repr(C)]
struct ITimerVal {
    interval: [i64; 2],
    value: [i64; 2],
}
unsafe extern "C" {
    fn sigaction(sig: i32, act: *const SigAction, old: *mut SigAction) -> i32;
    fn setitimer(which: i32, new: *const ITimerVal, old: *mut ITimerVal) -> i32;
}

extern "C" fn on_prof(_sig: i32, _info: *const u8, ctx: *const u8) {
    // x86_64 glibc ucontext_t: gregs start at offset 40; REG_RIP is index 16.
    let pc = unsafe { *(ctx.add(40 + 16 * 8) as *const usize) };
    let i = COUNT.fetch_add(1, Ordering::Relaxed);
    if i < CAP {
        unsafe { (*std::ptr::addr_of_mut!(PCS))[i] = pc };
    }
}

fn main() {
    let args: Vec<_> = std::env::args().collect();
    let frames: usize = args.get(4).map_or(6000, |s| s.parse().unwrap());
    let mut deck = ControlDeck::with_config(Config::default().with_ram_state(RamState::AllZeros));
    deck.load_rom_path(&args[1]).unwrap();
    let bytes = std::fs::read(&args[2]).unwrap();
    let state = bytes
        .strip_prefix(b"NESFRAME1")
        .map_or(&bytes[..], |b| &b[256 * 240 * 4..]);
    deck.load_state(state).unwrap();
    deck.set_headless_mode(HeadlessMode::NO_VIDEO | HeadlessMode::NO_AUDIO);

    let maps = std::fs::read_to_string("/proc/self/maps").unwrap();
    let exe = std::env::current_exe().unwrap();
    let base = maps
        .lines()
        .find(|l| l.ends_with(exe.to_str().unwrap()))
        .map(|l| usize::from_str_radix(l.split('-').next().unwrap(), 16).unwrap())
        .unwrap();

    let act = SigAction { handler: on_prof as *const () as usize, mask: [0; 16], flags: 4 | 0x1000_0000, restorer: 0 };
    let timer = ITimerVal { interval: [0, 250], value: [0, 250] };
    unsafe {
        sigaction(27, &act, std::ptr::null_mut());
        setitimer(2, &timer, std::ptr::null_mut());
    }
    // Restart from the same state periodically so the workload stays in gameplay.
    let start = std::time::Instant::now();
    let mut done = 0;
    while done < frames {
        let mut d = deck.clone();
        for _ in 0..120.min(frames - done) {
            vblank::clock_frame(&mut d).unwrap();
            done += 1;
        }
    }
    let elapsed = start.elapsed();
    let stop = ITimerVal { interval: [0, 0], value: [0, 0] };
    unsafe { setitimer(2, &stop, std::ptr::null_mut()) };
    let n = COUNT.load(Ordering::Relaxed).min(CAP);
    let mut out = std::io::BufWriter::new(std::fs::File::create(&args[3]).unwrap());
    for i in 0..n {
        let pc = unsafe { (*std::ptr::addr_of!(PCS))[i] };
        writeln!(out, "0x{:x}", pc.wrapping_sub(base)).unwrap();
    }
    eprintln!(
        "{frames} frames in {:.0} ms ({:.0} us/frame), {n} samples",
        elapsed.as_secs_f64() * 1000.0,
        elapsed.as_secs_f64() * 1e6 / frames as f64
    );
}
