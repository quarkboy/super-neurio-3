mod controller;
mod fork;
mod host;
mod logic_core;
mod probe;

use controller::Controller;
use host::{Command, Host};
use std::{
    env,
    io::{self, BufRead},
    sync::mpsc,
    thread,
};
use tetanes_core::{
    control_deck::{Config, ControlDeck},
    input::JoypadBtn,
    memory::RamState,
    video::VideoFilter,
};

pub(crate) const BUTTONS: [JoypadBtn; 8] = [
    JoypadBtn::A,
    JoypadBtn::B,
    JoypadBtn::Select,
    JoypadBtn::Start,
    JoypadBtn::Up,
    JoypadBtn::Down,
    JoypadBtn::Left,
    JoypadBtn::Right,
];

fn main() -> Result<(), String> {
    let args: Vec<_> = env::args().collect();
    // The scripts check this against their own version before using a prebuilt host.
    if args.len() == 2 && args[1] == "--version" {
        println!("nes-host {}", env!("CARGO_PKG_VERSION"));
        return Ok(());
    }
    let rom = match args.as_slice() {
        [_, rom, flag] if !rom.starts_with('-') && flag == "--batch" => rom,
        _ => return Err("usage: nes-host ROM --batch | nes-host --version".into()),
    };
    let mut deck = ControlDeck::with_config(
        Config::default()
            .with_ram_state(RamState::AllZeros)
            .with_filter(VideoFilter::Pixellate),
    );
    deck.load_rom_path(rom).map_err(|e| e.to_string())?;
    fork::load_rom(rom);
    let mut host = Host {
        step_clock: None,
        shell_impact: None,
        endpoints: probe::Endpoints::default(),
        reference_endpoints: probe::Endpoints::default(),
        deck,
        core: None,
        logic_steps: fork::host_steps_enabled(),
        restored_pixels: None,
        frame: 0,
        playing: false,
        mask: 0,
        controller: Controller::default(),
        timeline: 0,
    };
    host.deck.set_sample_rate(44100.0);
    let (tx, rx) = mpsc::channel();
    thread::spawn(move || {
        for line in io::stdin().lock().lines().map_while(Result::ok) {
            if let Ok(cmd) = serde_json::from_str(&line)
                && tx.send(cmd).is_err()
            {
                return;
            }
        }
        let _ = tx.send(Command::Quit);
    });
    host.snapshot(true, false, false)?;
    'session: loop {
        let cmd = rx.recv().map_err(|e| e.to_string())?;
        let refresh = !matches!(
            cmd,
            Command::Input(_)
                | Command::ProbeCourse { .. }
                | Command::LinkedLayout { .. }
                | Command::MapRoutes { .. }
                | Command::ScrollRoute { .. }
        );
        let preview = !matches!(
            cmd,
            Command::Step {
                preview: Some(false),
                ..
            }
        );
        let audio = matches!(
            cmd,
            Command::Step {
                audio: true,
                frames: 1,
                ..
            }
        );
        let png = matches!(cmd, Command::Step { png: true, .. });
        if !host.command(cmd)? {
            break 'session;
        }
        if refresh {
            host.snapshot(preview, audio, png)?;
        }
    }
    Ok(())
}
