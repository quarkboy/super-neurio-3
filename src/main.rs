use base64::{Engine, engine::general_purpose::STANDARD};
use jpeg_encoder::{ColorType, Encoder};
use sdl2::{
    audio::{AudioQueue, AudioSpecDesired},
    event::Event,
    pixels::PixelFormatEnum,
};
use serde::Deserialize;
use serde_json::json;
use std::{
    collections::VecDeque,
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
struct Hold {
    mask: u8,
    frames: u16,
    gate: Option<PositionGate>,
}

// A per-frame memory predicate lets game adapters time an input on the NES clock.
#[derive(Deserialize, Debug)]
struct PositionGate {
    lo: u16,
    hi: u16,
    at: u16,
}

#[derive(Deserialize, Debug)]
#[serde(tag = "op", rename_all = "snake_case")]
enum Command {
    Play,
    Pause,
    Input {
        steps: Vec<Hold>,
        until: Option<u64>,
        decision: Option<u64>,
    },
    Save {
        slot: String,
    },
    Load {
        slot: String,
    },
    Step {
        mask: u8,
        frames: u16,
    },
    Quit,
}

struct Host {
    deck: ControlDeck,
    restored_pixels: Option<Vec<u8>>,
    frame: u64,
    playing: bool,
    mask: u8,
    steps: VecDeque<Hold>,
    decision: Option<u64>,
}

impl Host {
    fn tick(&mut self, mask: u8) -> Result<(), String> {
        let pad = self.deck.joypad_mut(Player::One);
        for (i, b) in BUTTONS.into_iter().enumerate() {
            pad.set_button(b, mask & (1 << i) != 0);
        }
        self.restored_pixels = None;
        self.mask = mask;
        let _ = self.deck.clock_frame().map_err(|e| e.to_string())?;
        self.frame += 1;
        Ok(())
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
            "ram":read(0,0x800), "cart":read(0x6000,0x8000)});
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

    fn command(&mut self, cmd: Command, batch: bool) -> Result<bool, String> {
        match cmd {
            Command::Play => self.playing = true,
            Command::Pause => {
                self.playing = false;
                self.steps.clear();
                self.decision = None;
                self.mask = 0;
            }
            Command::Input {
                steps,
                until,
                decision,
            } => {
                if self.playing && until.is_none_or(|limit| self.frame <= limit) {
                    self.decision = decision;
                    self.steps = steps.into_iter().filter(|s| s.frames > 0).collect();
                }
            }
            Command::Step { mask, frames } if batch => {
                for _ in 0..frames {
                    self.tick(mask)?;
                }
            }
            Command::Step { .. } => return Err("step requires batch mode".into()),
            Command::Save { slot } | Command::Load { slot }
                if !["practice", "world1"].contains(&slot.as_str()) =>
            {
                return Err("unknown save slot".into());
            }
            Command::Save { slot } => {
                fs::create_dir_all("run").map_err(|e| e.to_string())?;
                let path = format!("run/{slot}.state");
                let tmp = format!("{path}.tmp");
                let mut bytes = b"NESFRAME1".to_vec();
                bytes.extend_from_slice(self.pixels());
                self.deck
                    .save_state(&mut bytes)
                    .map_err(|e| e.to_string())?;
                fs::write(&tmp, bytes).map_err(|e| e.to_string())?;
                fs::rename(tmp, path).map_err(|e| e.to_string())?;
                println!("{}", json!({"event":"saved","slot":slot}));
            }
            Command::Load { slot } => {
                let bytes = fs::read(Path::new("run").join(format!("{slot}.state")))
                    .map_err(|e| e.to_string())?;
                let (pixels, state) = if let Some(body) = bytes.strip_prefix(b"NESFRAME1") {
                    let (rgba, state) = body
                        .split_at_checked(256 * 240 * 4)
                        .ok_or("Incomplete checkpoint")?;
                    (Some(rgba.to_vec()), state)
                } else {
                    (None, bytes.as_slice())
                };
                self.deck.load_state(state).map_err(|e| e.to_string())?;
                self.restored_pixels = pixels;
                self.steps.clear();
                self.decision = None;
                self.mask = 0;
                println!("{}", json!({"event":"loaded","slot":slot}));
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
        .ok_or("usage: nes-host ROM [--headless | --batch]")?;
    let batch = args.iter().any(|a| a == "--batch");
    let windowed = !batch && !args.iter().any(|a| a == "--headless");
    let mut deck = ControlDeck::with_config(Config::default().with_ram_state(RamState::AllZeros));
    deck.load_rom_path(rom).map_err(|e| e.to_string())?;
    let mut host = Host {
        deck,
        restored_pixels: None,
        frame: 0,
        playing: !batch,
        mask: 0,
        steps: VecDeque::new(),
        decision: None,
    };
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
        host.deck.set_sample_rate(q.spec().freq as f32);
        q.resume();
        Some(q)
    } else {
        None
    };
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
    loop {
        let commands: Vec<_> = if batch {
            vec![rx.recv().map_err(|e| e.to_string())?]
        } else {
            rx.try_iter().collect()
        };
        for cmd in commands {
            let refresh = !matches!(cmd, Command::Input { .. });
            match host.command(cmd, batch) {
                Ok(false) => return Ok(()),
                Err(e) => println!("{}", json!({"error":e})),
                _ => {}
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
            if let Some(g) = host.steps.front().and_then(|s| s.gate.as_ref()) {
                let bus = host.deck.bus();
                let x = u16::from_le_bytes([bus.peek(g.lo), bus.peek(g.hi)]);
                if x >= g.at {
                    host.steps.pop_front();
                }
            }
            let mask = host.steps.front().map_or(0, |h| h.mask);
            if let Some(h) = host.steps.front_mut() {
                h.frames -= 1;
                if h.frames == 0 {
                    if h.gate.is_some() {
                        host.steps.clear();
                    } else {
                        host.steps.pop_front();
                    }
                }
            }
            host.tick(mask)?;
            if let Some(id) = host.decision.take() {
                println!("{}", json!({"event":"applied","id":id,"frame":host.frame}));
            }
            if let (Some(c), Some(t)) = (&mut canvas, &mut texture) {
                host.present(c, t)?;
            }
            if let Some(q) = &audio
                && q.size() < 32768
            {
                q.queue_audio(host.deck.audio_samples())?;
            }
            if host.frame.is_multiple_of(3) {
                host.snapshot(host.frame.is_multiple_of(6))?;
            }
        }
        deadline += period;
        thread::sleep(deadline.saturating_duration_since(Instant::now()));
        if Instant::now().duration_since(deadline) > period {
            deadline = Instant::now();
        }
    }
    Ok(())
}
