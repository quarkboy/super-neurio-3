mod controller;
mod trace;
use base64::{Engine, engine::general_purpose::STANDARD};
use controller::{Change, Controller, Hold, Input};
use jpeg_encoder::{ColorType, Encoder};
use sdl2::{
    audio::{AudioQueue, AudioSpecDesired},
    event::Event,
    pixels::PixelFormatEnum,
};
use serde::Deserialize;
use serde_json::json;
use std::{
    env, fs,
    io::{self, BufRead},
    path::Path,
    sync::mpsc,
    thread,
    time::{Duration, Instant},
};
use tetanes_core::{
    control_deck::{Config, ControlDeck},
    input::{JoypadBtn, Player},
    memory::RamState,
};
use trace::Recorder;

const BUTTONS: [JoypadBtn; 8] = [
    JoypadBtn::A,
    JoypadBtn::B,
    JoypadBtn::Select,
    JoypadBtn::Start,
    JoypadBtn::Up,
    JoypadBtn::Down,
    JoypadBtn::Left,
    JoypadBtn::Right,
];

#[derive(Deserialize, Debug)]
#[serde(tag = "op", rename_all = "snake_case")]
enum Command {
    Play,
    Pause,
    Input(Input),
    Save { slot: String },
    Load { slot: String },
    Step { mask: Option<u8>, frames: u16 },
    Quit,
}

struct Host {
    deck: ControlDeck,
    restored_pixels: Option<Vec<u8>>,
    frame: u64,
    playing: bool,
    mask: u8,
    controller: Controller,
    timeline: u64,
}

impl Host {
    fn tick(&mut self) -> Result<Option<u64>, String> {
        let (mask, decision) = self
            .controller
            .next_frame(|address| self.deck.bus().peek(address));
        let pad = self.deck.joypad_mut(Player::One);
        for (i, b) in BUTTONS.into_iter().enumerate() {
            pad.set_button(b, mask & (1 << i) != 0);
        }
        self.restored_pixels = None;
        self.mask = mask;
        let _ = self.deck.clock_frame().map_err(|e| e.to_string())?;
        self.frame += 1;
        Ok(decision)
    }

    fn pixels(&mut self) -> &[u8] {
        match &self.restored_pixels {
            Some(pixels) => pixels,
            None => self.deck.frame_buffer(),
        }
    }

    fn present(
        &mut self,
        canvas: &mut sdl2::render::WindowCanvas,
        texture: &mut sdl2::render::Texture,
    ) -> Result<(), String> {
        texture
            .update(None, self.pixels(), 256 * 4)
            .map_err(|e| e.to_string())?;
        canvas.copy(texture, None, None)?;
        canvas.present();
        Ok(())
    }

    fn snapshot(&mut self, preview: bool) -> Result<(), String> {
        let bus = self.deck.bus();
        let read = |start: u16, end: u16| {
            STANDARD.encode((start..end).map(|a| bus.peek(a)).collect::<Vec<_>>())
        };
        let mut msg = json!({"frame": self.frame, "playing":self.playing, "mask":self.mask,
            "timeline":self.timeline, "ram":read(0,0x800), "cart":read(0x6000,0x8000)});
        if preview {
            let mut bytes = Vec::new();
            Encoder::new(&mut bytes, 75)
                .encode(self.pixels(), 256, 240, ColorType::Rgba)
                .map_err(|e| e.to_string())?;
            msg["image"] = STANDARD.encode(bytes).into();
        }
        println!("{msg}");
        Ok(())
    }

    fn input_rejection(&self, input: &Input) -> Option<&'static str> {
        if !self.playing {
            Some("paused")
        } else if input
            .timeline
            .is_some_and(|timeline| timeline != self.timeline)
        {
            Some("timeline changed")
        } else if input.until.is_some_and(|until| self.frame > until) {
            Some("frame deadline expired")
        } else {
            None
        }
    }

    fn apply(&mut self, change: &Change) -> bool {
        match change {
            Change::Play => self.playing = true,
            Change::Pause => {
                self.playing = false;
                self.controller.clear();
                self.mask = 0;
            }
            Change::Input(input) => {
                if self.input_rejection(input).is_some() {
                    return false;
                }
                self.controller.replace(input);
            }
            Change::RawHold { mask, frames } => self.controller.replace(&Input {
                steps: vec![Hold {
                    mask: *mask,
                    frames: *frames,
                    gate: None,
                }],
                until: None,
                decision: None,
                timeline: None,
            }),
        }
        true
    }

    fn restore(&mut self, bytes: &[u8]) -> Result<(), String> {
        let (pixels, state) = if let Some(body) = bytes.strip_prefix(b"NESFRAME1") {
            let (rgba, state) = body
                .split_at_checked(256 * 240 * 4)
                .ok_or("Incomplete checkpoint")?;
            (Some(rgba.to_vec()), state)
        } else {
            (None, bytes)
        };
        self.deck.load_state(state).map_err(|e| e.to_string())?;
        self.restored_pixels = pixels;
        self.controller.clear();
        self.mask = 0;
        self.timeline += 1;
        Ok(())
    }

    fn change(&mut self, change: Change, trace: &mut Option<Recorder>) -> Result<(), String> {
        let pending = self.controller.pending_decision();
        let accepted = self.apply(&change);
        if accepted
            && !matches!(change, Change::Play)
            && let Some(id) = pending
        {
            println!(
                "{}",
                json!({"event":"rejected","id":id,"frame":self.frame,"timeline":self.timeline,"reason":"superseded before frame"})
            );
        }
        if !accepted
            && let Change::Input(input) = &change
            && let Some(id) = input.decision
        {
            println!(
                "{}",
                json!({"event":"rejected","id":id,"frame":self.frame,"timeline":self.timeline,"reason":self.input_rejection(input)})
            );
        }
        if let Some(trace) = trace {
            trace.control(self.frame, self.timeline, change, accepted)?;
        }
        Ok(())
    }

    fn advance(&mut self, trace: &mut Option<Recorder>) -> Result<(), String> {
        let decision = self.tick()?;
        if let Some(trace) = trace {
            trace.frame(self, decision)?;
        }
        if let Some(id) = decision {
            println!(
                "{}",
                json!({"event":"applied","id":id,"frame":self.frame,"timeline":self.timeline})
            );
        }
        Ok(())
    }

    fn save(&mut self, slot: &str) -> Result<(), String> {
        fs::create_dir_all("run").map_err(|e| e.to_string())?;
        let path = format!("run/{slot}.state");
        let tmp = format!("{path}.tmp");
        let mut bytes = b"NESFRAME1".to_vec();
        bytes.extend_from_slice(self.pixels());
        self.deck
            .save_state(&mut bytes)
            .map_err(|e| e.to_string())?;
        fs::write(&tmp, bytes).map_err(|e| e.to_string())?;
        fs::rename(tmp, path).map_err(|e| e.to_string())
    }

    fn command(
        &mut self,
        cmd: Command,
        batch: bool,
        trace: &mut Option<Recorder>,
    ) -> Result<bool, String> {
        match cmd {
            Command::Play => self.change(Change::Play, trace)?,
            Command::Pause => self.change(Change::Pause, trace)?,
            Command::Input(input) => self.change(Change::Input(input), trace)?,
            Command::Step { mask, frames } if batch => {
                if frames > 0
                    && let Some(mask) = mask
                {
                    self.change(Change::RawHold { mask, frames }, trace)?;
                }
                if mask.is_some() || self.playing {
                    for _ in 0..frames {
                        self.advance(trace)?;
                    }
                }
            }
            Command::Step { .. } => println!("{}", json!({"error":"step requires batch mode"})),
            Command::Save { slot } | Command::Load { slot }
                if !["practice", "world1"].contains(&slot.as_str()) =>
            {
                println!("{}", json!({"error":"unknown save slot"}));
            }
            Command::Save { slot } => match self.save(&slot) {
                Ok(()) => println!("{}", json!({"event":"saved","slot":slot})),
                Err(error) => println!("{}", json!({"error":error})),
            },
            Command::Load { slot } => {
                let pending = self.controller.pending_decision();
                let loaded = fs::read(format!("run/{slot}.state"))
                    .map_err(|e| e.to_string())
                    .and_then(|bytes| {
                        self.restore(&bytes)?;
                        Ok(bytes)
                    });
                match loaded {
                    Ok(bytes) => {
                        if let Some(id) = pending {
                            println!(
                                "{}",
                                json!({"event":"rejected","id":id,"frame":self.frame,"timeline":self.timeline-1,"reason":"checkpoint loaded before frame"})
                            );
                        }
                        if let Some(trace) = trace {
                            trace.load(self.frame, self.timeline, &bytes)?;
                        }
                        println!("{}", json!({"event":"loaded","slot":slot}));
                    }
                    Err(error) => println!("{}", json!({"error":error})),
                }
            }
            Command::Quit => return Ok(false),
        }
        Ok(true)
    }
}

fn main() -> Result<(), String> {
    let args: Vec<_> = env::args().collect();
    let rom = args
        .get(1)
        .ok_or("usage: nes-host ROM [--headless | --batch] [--record TRACE | --replay TRACE]")?;
    let trace_path = |flag: &str| -> Result<Option<&Path>, String> {
        args.iter()
            .position(|arg| arg == flag)
            .map(|index| {
                args.get(index + 1)
                    .filter(|arg| !arg.starts_with("--"))
                    .map(Path::new)
                    .ok_or_else(|| format!("{flag} requires a trace path"))
            })
            .transpose()
    };
    let record = trace_path("--record")?;
    let replay = trace_path("--replay")?;
    if replay.is_some() && record.is_some() {
        return Err("Choose either --record or --replay".into());
    }
    let batch = args.iter().any(|a| a == "--batch");
    let every_frame = args.iter().any(|a| a == "--snapshot-every-frame");
    let windowed = !batch && !args.iter().any(|a| a == "--headless");
    let mut deck = ControlDeck::with_config(Config::default().with_ram_state(RamState::AllZeros));
    deck.load_rom_path(rom).map_err(|e| e.to_string())?;
    let mut host = Host {
        deck,
        restored_pixels: None,
        frame: 0,
        playing: !batch,
        mask: 0,
        controller: Controller::default(),
        timeline: 0,
    };
    if let Some(path) = replay {
        let through = args
            .iter()
            .position(|arg| arg == "--through")
            .map(|i| {
                let (timeline, frame) = args
                    .get(i + 1)
                    .and_then(|s| s.split_once(':'))
                    .ok_or("--through requires TIMELINE:FRAME")?;
                Ok::<_, String>((
                    timeline.parse::<u64>().map_err(|e| e.to_string())?,
                    frame.parse::<u64>().map_err(|e| e.to_string())?,
                ))
            })
            .transpose()?;
        return trace::replay(path, Path::new(rom), &mut host, through);
    }
    let sdl = if windowed { Some(sdl2::init()?) } else { None };
    let mut canvas = if let Some(sys) = &sdl {
        let window = sys
            .video()?
            .window("Neuro / Super Mario Bros. 3", 960, 720)
            .position_centered()
            .build()
            .map_err(|e| e.to_string())?;
        Some(window.into_canvas().build().map_err(|e| e.to_string())?)
    } else {
        None
    };
    let creator = canvas.as_ref().map(|c| c.texture_creator());
    let mut texture = creator
        .as_ref()
        .map(|c| c.create_texture_streaming(PixelFormatEnum::RGBA32, 256, 240))
        .transpose()
        .map_err(|e| e.to_string())?;
    let mut events = sdl.as_ref().map(|s| s.event_pump()).transpose()?;
    let audio: Option<AudioQueue<f32>> = if let Some(sys) = &sdl {
        let desired = AudioSpecDesired {
            freq: Some(44100),
            channels: Some(1),
            samples: Some(1024),
        };
        let q = sys.audio()?.open_queue(None, &desired)?;
        q.resume();
        Some(q)
    } else {
        None
    };
    let sample_rate = audio.as_ref().map_or(44100.0, |q| q.spec().freq as f32);
    host.deck.set_sample_rate(sample_rate);
    let mut trace = record
        .map(|path| Recorder::create(path, Path::new(rom), sample_rate, host.playing))
        .transpose()?;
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
    let period = Duration::from_secs_f64(1.0 / 60.0988);
    let mut deadline = Instant::now();
    host.snapshot(true)?;
    'session: loop {
        let commands: Vec<_> = if batch {
            vec![rx.recv().map_err(|e| e.to_string())?]
        } else {
            rx.try_iter().collect()
        };
        for cmd in commands {
            let refresh = !matches!(cmd, Command::Input(_));
            if !host.command(cmd, batch, &mut trace)? {
                break 'session;
            }
            if refresh {
                if let (Some(c), Some(t)) = (&mut canvas, &mut texture) {
                    host.present(c, t)?;
                }
                host.snapshot(true)?;
            }
        }
        if batch {
            continue;
        }
        if events
            .as_mut()
            .is_some_and(|e| e.poll_iter().any(|x| matches!(x, Event::Quit { .. })))
        {
            break;
        }
        if host.playing {
            host.advance(&mut trace)?;
            if let (Some(c), Some(t)) = (&mut canvas, &mut texture) {
                host.present(c, t)?;
            }
            if let Some(q) = &audio
                && q.size() < 32768
            {
                q.queue_audio(host.deck.audio_samples())?;
            }
            if every_frame || host.frame.is_multiple_of(3) {
                host.snapshot(host.frame.is_multiple_of(6))?;
            }
        }
        deadline += period;
        thread::sleep(deadline.saturating_duration_since(Instant::now()));
        if Instant::now().duration_since(deadline) > period {
            deadline = Instant::now();
        }
    }
    if let Some(trace) = trace {
        trace.finish(&host)?;
    }
    Ok(())
}
