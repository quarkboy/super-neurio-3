mod controller;
mod course_probe;
mod fork;
mod logic_core;
mod landing_probe;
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
    io::{self, BufRead, BufWriter, Write},
    path::Path,
    sync::mpsc,
    thread,
    time::{Duration, Instant},
};
use tetanes_core::{
    control_deck::{Config, ControlDeck},
    input::{JoypadBtn, Player},
    memory::RamState,
    video::VideoFilter,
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
    CourseAtlas,
    LinkedLayout {
        path: Vec<course_probe::LayoutEntrance>,
        // Development aid: stand Mario somewhere in the layout and play inputs.
        #[serde(default)]
        spot: Option<course_probe::LayoutSpot>,
    },
    MapRoutes {
        // Also find the places that lie beyond stages Mario has not cleared, as if he could walk past them.
        #[serde(default)]
        through: bool,
    },
    ScrollRoute { x: i32, y: i32, budget: usize, autoscroll: bool },
    ProbeCourse {
        moves: Vec<course_probe::Maneuver>,
        #[serde(default)]
        profile: bool,
        #[serde(default)]
        trace_simulations: bool,
        #[serde(default)]
        share_prefixes: bool,
        #[serde(default)]
        summarize_rng: bool,
        #[serde(default)]
        endpoints: course_probe::EndpointMode,
    },
    ProbeLandings {
        surfaces: Vec<landing_probe::Surface>,
        origin: usize,
        recipes: Vec<landing_probe::Recipe>,
    },
    Play,
    Pause,
    TitleWorldFixture {
        world: u8,
    },
    CampaignStartingLives {
        lives: u8,
    },
    // Development aid: write one byte of game memory, to set up a test.
    DevPoke {
        address: u16,
        value: u8,
    },
    // Development aid: put these items in the map inventory.
    InventoryFixture {
        items: Vec<u8>,
    },
    GoombaPitFixture {
        wide: bool,
    },
    #[serde(alias = "campaign_map_fixture")]
    World1MapFixture {
        x: u8,
        y: u8,
        #[serde(default)]
        x_hi: Option<u8>,
        bonus: Option<u8>,
        #[serde(default)]
        align_camera: bool,
    },
    Input(Input),
    Save {
        slot: String,
        #[serde(default)]
        forecast_key: bool,
    },
    Load {
        slot: String,
    },
    Step {
        mask: Option<u8>,
        frames: u16,
        watch_shell_brick: Option<u8>,
        #[serde(default)]
        trace_simulations: bool,
        preview: Option<bool>,
        #[serde(default)]
        audio: bool,
        // Lossless preview for the buffered stream window.
        #[serde(default)]
        png: bool,
    },
    Quit,
}

struct Host {
    shell_impact: Option<[u16; 2]>,
    step_clock: Option<(usize, std::time::Duration)>,
    endpoints: course_probe::Endpoints,
    reference_endpoints: course_probe::Endpoints,
    deck: ControlDeck,
    // An explorer host's stepped state. Once set (outside verify mode) it is
    // the host's state and `deck` is stale until the next exact checkpoint loads.
    core: Option<logic_core::LogicCore>,
    logic_steps: bool,
    restored_pixels: Option<Vec<u8>>,
    frame: u64,
    playing: bool,
    mask: u8,
    controller: Controller,
    timeline: u64,
}

impl Host {
    fn tick(&mut self) -> Result<Option<u64>, String> {
        self.endpoints.clear();
        self.reference_endpoints.clear();
        let (mask, decision) = self
            .controller
            .next_frame(|address| self.deck.bus().peek(address));
        let pad = self.deck.joypad_mut(Player::One);
        for (i, b) in BUTTONS.into_iter().enumerate() {
            pad.set_button(b, mask & (1 << i) != 0);
        }
        self.restored_pixels = None;
        self.mask = mask;
        let start = self.step_clock.as_ref().map(|_| Instant::now());
        let _ = self.deck.clock_frame().map_err(|e| e.to_string())?;
        if let (Some(start), Some((frames, clock))) = (start, self.step_clock.as_mut()) {
            *clock += start.elapsed();
            *frames += 1;
        }
        self.frame += 1;
        Ok(decision)
    }

    fn on_core(&self) -> bool {
        self.core.is_some() && !fork::verifying()
    }

    // The state forecasts start from.
    fn fork(&self) -> fork::Fork {
        match &self.core {
            Some(core) if !fork::verifying() => fork::Fork::Logic(core.clone()),
            _ => fork::Fork::seed(&self.deck),
        }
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

    fn snapshot(&mut self, preview: bool, audio: bool, png: bool) -> Result<(), String> {
        let bus = self.deck.bus();
        let core = self.core.as_ref().filter(|_| !fork::verifying());
        let preview = preview && core.is_none();
        let read = |start: u16, end: u16| {
            STANDARD.encode((start..end).map(|a| core.map_or_else(|| bus.peek(a), |c| c.peek(a))).collect::<Vec<_>>())
        };
        let mut msg = json!({"frame": self.frame, "playing":self.playing, "mask":self.mask,
            "timeline":self.timeline, "inputActive":self.controller.active(),
            "ram":read(0,0x800), "cart":read(0x6000,0x8000)});
        if let Some(point) = self.shell_impact.take() {
            msg["shell_impact"] = json!(point);
        }
        if let Some((frames, clock)) = self.step_clock.take() {
            msg["step_profile"] = json!({"frames": frames, "clock_ms": clock.as_secs_f64() * 1000.0});
        }
        if preview {
            let mut bytes = Vec::new();
            if png {
                let mut encoder = png::Encoder::new(&mut bytes, 256, 240);
                encoder.set_color(png::ColorType::Rgba);
                encoder.set_compression(png::Compression::Fast);
                let mut writer = encoder.write_header().map_err(|e| e.to_string())?;
                writer.write_image_data(self.pixels()).map_err(|e| e.to_string())?;
                writer.finish().map_err(|e| e.to_string())?;
            } else {
                Encoder::new(&mut bytes, 95)
                    .encode(self.pixels(), 256, 240, ColorType::Rgba)
                    .map_err(|e| e.to_string())?;
            }
            msg["image"] = STANDARD.encode(bytes).into();
        }
        if audio {
            let pcm: Vec<u8> = self.deck.audio_samples().iter()
                .flat_map(|sample| sample.to_le_bytes()).collect();
            msg["pcm"] = STANDARD.encode(pcm).into();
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
        if let Some(body) = state.strip_prefix(b"NESLOGIC1") {
            self.core = Some(fork::restore_core(body)?);
            self.restored_pixels = None;
        } else {
            self.deck.load_state(state).map_err(|e| e.to_string())?;
            self.core = None;
            self.restored_pixels = pixels;
        }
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

    fn save(&mut self, slot: &str, forecast_key: bool) -> Result<(), String> {
        fs::create_dir_all("run").map_err(|e| e.to_string())?;
        let path = format!("run/{slot}.state");
        let tmp = format!("{path}.tmp");
        let mut bytes = b"NESFRAME1".to_vec();
        if let Some(core) = self.core.as_ref().filter(|_| !fork::verifying()) {
            if forecast_key {
                return Err("A host stepped on the logic core has no forecast key".into());
            }
            // Same envelope as an exact checkpoint, without a picture.
            bytes.resize(bytes.len() + 256 * 240 * 4, 0);
            bytes.extend_from_slice(b"NESLOGIC1");
            bytes.extend_from_slice(&core.to_bytes());
        } else {
            bytes.extend_from_slice(self.pixels());
            self.deck
                .save_state(&mut bytes)
                .map_err(|e| e.to_string())?;
        }
        fs::write(&tmp, bytes).map_err(|e| e.to_string())?;
        fs::rename(tmp, path).map_err(|e| e.to_string())?;
        if forecast_key {
            // A restore deliberately keeps the playback device's post-mix
            // filter history. It cannot affect interrupts, game RNG or input.
            // Compare every serialized console field with just that history
            // normalized; the saved state and the live audio stay untouched.
            let mut bus = self.deck.bus().clone();
            bus.apu.filter_chain = tetanes_core::apu::filter::FilterChain::new(
                bus.apu.region, bus.apu.sample_rate / bus.apu.speed,
            );
            let file = fs::File::create(format!("run/{slot}.key")).map_err(|e| e.to_string())?;
            tetanes_core::fs::save(file, &bus).map_err(|e| e.to_string())?;
        }
        Ok(())
    }

    fn command(
        &mut self,
        cmd: Command,
        batch: bool,
        trace: &mut Option<Recorder>,
    ) -> Result<bool, String> {
        if !matches!(cmd, Command::ProbeCourse { .. } | Command::Save { .. }
            | Command::ProbeLandings { .. } | Command::CourseAtlas | Command::LinkedLayout { .. }
            | Command::MapRoutes { .. } | Command::ScrollRoute { .. }) {
            self.endpoints.clear();
            self.reference_endpoints.clear();
        }
        if self.on_core()
            && !matches!(cmd, Command::Step { .. } | Command::ProbeCourse { .. } | Command::ScrollRoute { .. }
                | Command::Save { .. } | Command::Load { .. } | Command::Quit)
        {
            println!("{}", json!({"error":"this host's state is on the logic core; load an exact checkpoint first"}));
            return Ok(true);
        }
        if fork::verifying()
            && !matches!(cmd, Command::Step { .. } | Command::ProbeCourse { .. } | Command::ScrollRoute { .. }
                | Command::Save { .. } | Command::Quit | Command::CourseAtlas | Command::LinkedLayout { .. }
                | Command::MapRoutes { .. } | Command::ProbeLandings { .. })
        {
            self.core = None;
        }
        match cmd {
            Command::CourseAtlas | Command::LinkedLayout { .. } | Command::MapRoutes { .. } | Command::ProbeCourse { .. } | Command::ScrollRoute { .. } => {
                let reply = match cmd {
                    Command::CourseAtlas if batch => {
                        course_probe::atlas(&self.deck).map(|rooms| json!({"rooms":rooms}))
                    }
                    Command::LinkedLayout { path, spot } if batch => {
                        course_probe::linked_layout(&self.deck,&path,spot.as_ref()).map(|rooms| json!({"rooms":rooms}))
                    }
                    Command::MapRoutes { through } if batch => {
                        course_probe::map_routes(&self.deck, through).map(|routes| json!({"routes":routes}))
                    }
                    Command::ScrollRoute { x, y, budget, autoscroll } if batch => {
                        course_probe::scroll_route(&self.fork(), x, y, budget, autoscroll).map(|route| json!({"routes":route}))
                    }
                    Command::ProbeCourse { moves, profile, trace_simulations, summarize_rng, endpoints, share_prefixes } if batch => {
                        let simulations = trace_simulations.then(|| std::sync::Mutex::new(Vec::new()));
                        let profile = profile || trace_simulations;
                        let mut timing = profile.then(course_probe::BatchProfile::default);
                        let start = profile.then(Instant::now);
                        let previous_skips = course_probe::vblank::scanlines_skipped();
                        let previous_dots = course_probe::vblank::dots_skipped();
                        let reference = if fork::verifying() {
                            fork::force_exact(true);
                            let exact = course_probe::run(fork::Fork::seed(&self.deck), &moves, summarize_rng, &mut self.reference_endpoints, endpoints, None, None, share_prefixes);
                            fork::force_exact(false);
                            exact.ok()
                        } else {
                            None
                        };
                        course_probe::run(self.fork(), &moves, summarize_rng, &mut self.endpoints, endpoints, timing.as_mut(), simulations.as_ref(), share_prefixes).map(|forecasts| {
                            if let Some(reference) = &reference {
                                course_probe::verify(reference, &forecasts);
                            }
                            if let (Some(mut t), Some(start)) = (timing, start) {
                                t.native_ms = start.elapsed().as_secs_f64() * 1000.0;
                                t.skipped_scanlines = course_probe::vblank::scanlines_skipped() - previous_skips;
                                t.skipped_ppu_dots = course_probe::vblank::dots_skipped() - previous_dots;
                                let mut reply = json!({"forecasts": forecasts, "profile": t});
                                if let Some(rows) = simulations {
                                    reply["simulations"] = json!(rows.into_inner().unwrap());
                                }
                                reply
                            } else {
                                json!({"forecasts": forecasts})
                            }
                        })
                    }
                    _ => Err("course probes require batch mode".into()),
                };
                println!("{}", reply.unwrap_or_else(|error| json!({"error":error})));
            }
            Command::ProbeLandings {
                surfaces,
                origin,
                recipes,
            } => {
                if batch {
                    match landing_probe::check(&self.deck, &surfaces, origin, &recipes) {
                        Ok(landings) => println!("{}", json!({"landings":landings})),
                        Err(e) => println!("{}", json!({"error":e})),
                    }
                } else {
                    println!("{}", json!({"error":"landing probes require batch mode"}))
                }
            }
            Command::Play => self.change(Change::Play, trace)?,
            Command::Pause => self.change(Change::Pause, trace)?,
            Command::GoombaPitFixture { wide } => {
                // Controlled offline collision fixture at the small-Mario 1-1 entrance.
                // Replace only entrance metatiles. Both live play and forecasts after
                // setup use the retail engine and ordinary controller inputs.
                let bus = self.deck.bus_mut();
                if batch
                    && trace.is_none()
                    && bus.peek(0x70a) == 1
                    && bus.peek(0x90) == 24
                    && bus.peek(0x75) == 0
                    && bus.peek(0x675) == 114
                    && bus.peek(0x665) == 2
                    && bus.peek(0x797a) == 64
                    && bus.peek(0x727) == 0
                {
                    let first_col = if wide { 3 } else { 7 };
                    let end_col = if wide { 13 } else { 9 };
                    for col in first_col..end_col {
                        for row in 0..27 {
                            assert!(bus.poke(0x6000 + row * 16 + col, 0x80));
                        }
                    }
                } else {
                    println!(
                        "{}",
                        json!({"error":"pit fixture requires an unrecorded 1-1 entrance"})
                    );
                }
            }
            Command::TitleWorldFixture { world } => {
                // After the title fanfare and before Map_Init, use the same
                // world selector as the retail title menu without enabling debug powers.
                let bus = self.deck.bus_mut();
                if batch && trace.is_none() && (1..=8).contains(&world)
                    && bus.peek(0x100) == 0x20 && bus.peek(0xde) == 4
                {
                    bus.wram[0x727] = world - 1;
                } else {
                    println!("{}", json!({"error":"fixture requires the pre-map title state and world 1..8"}));
                }
            }
            Command::CampaignStartingLives { lives } => {
                let bus = self.deck.bus_mut();
                if batch && trace.is_none() && (1..=99).contains(&lives)
                    && bus.peek(0x727) < 8 && bus.peek(0x70a) == 0
                    && bus.peek(0x729) == 13 && bus.peek(0x7b) == 0
                {
                    bus.wram[0x736] = lives;
                } else {
                    println!("{}", json!({"error":"starting lives requires an idle world map and 1..99 lives"}));
                }
            }
            Command::DevPoke { address, value } => {
                if batch && trace.is_none() {
                    self.deck.bus_mut().poke(address, value);
                } else {
                    println!("{}", json!({"error":"dev_poke requires an unrecorded batch host"}));
                }
            }
            Command::InventoryFixture { items } => {
                let bus = self.deck.bus_mut();
                if batch && trace.is_none() && items.len() <= 27 && items.iter().all(|item| *item <= 13)
                    && bus.peek(0x70a) == 0 && bus.peek(0x729) == 13 && bus.peek(0x7b) == 0
                {
                    for slot in 0..27 {
                        bus.poke(0x7d80 + slot as u16, items.get(slot).copied().unwrap_or(0));
                    }
                } else {
                    println!("{}", json!({"error":"inventory fixture requires an idle world map and up to 27 item ids of 0..13"}));
                }
            }
            Command::World1MapFixture { x, y, x_hi, bonus, align_camera } => {
                let bus = self.deck.bus_mut();
                if batch
                    && trace.is_none()
                    && bus.peek(0x727) <= 7
                    && bus.peek(0x70a) == 0
                    && bus.peek(0x729) == 13
                    && bus.peek(0x7b) == 0
                    && x % 16 == 0
                    && y % 16 == 0
                    && (!align_camera || x_hi.is_some_and(|hi| hi < 4))
                    && bonus.is_none_or(|kind| (9..=11).contains(&kind)
                        && (3..=7).contains(&bus.peek(0x7f17))
                        && bus.peek(0x7efb) == x && bus.peek(0x7eed) == y
                        && Some(bus.peek(0x7f09)) == x_hi)
                {
                    // Position Mario on a real map square before pressing A. The
                    // recorded trial loads the resulting state through a normal load.
                    if let Some(hi) = x_hi {
                        bus.wram[0x77] = hi;
                        if align_camera {
                            // MapObjects_UpdateDrawEnter only checks objects on
                            // the visible page. Align the camera before game input.
                            let col = hi.saturating_mul(16).saturating_add(x / 16);
                            let left = col.saturating_sub(4) & !7;
                            bus.wram[0x12] = left / 16;
                            bus.wram[0xfd] = left.wrapping_mul(16);
                            bus.wram[0x24] = left;
                            bus.wram[0x23] = left.saturating_add(17);
                        }
                    }
                    bus.wram[0x79] = x;
                    bus.wram[0x75] = y;
                    if let Some(kind) = bonus {
                        // Isolate the shared bonus room, independently of its unlock condition.
                        bus.poke(0x7f17, kind);
                    }
                } else {
                    println!(
                        "{}",
                        json!({"error":"fixture requires an idle, unrecorded world map and valid map location"})
                    );
                }
            }
            Command::Input(input) => self.change(Change::Input(input), trace)?,
            Command::Step { mask, frames, trace_simulations, watch_shell_brick, preview, .. } if batch => {
                // Raw held input with no picture is all an explorer rehearsal needs.
                let raw = mask.filter(|_| {
                    self.logic_steps && trace.is_none() && !self.playing && preview == Some(false) && !self.controller.active()
                });
                if raw.is_some() && self.core.is_none() {
                    self.core = fork::seed_core(&self.deck);
                }
                if self.on_core() {
                    let Some(mask) = raw else {
                        println!("{}", json!({"error":"this host's state is on the logic core; step it with a mask and preview false"}));
                        return Ok(true);
                    };
                    let mut core = self.core.take().unwrap();
                    let started = trace_simulations.then(Instant::now);
                    let mut done = 0;
                    for _ in 0..frames {
                        let contact = watch_shell_brick
                            .and_then(|slot| course_probe::ShellBricks::before(fork::View::Logic(&core), slot));
                        core.set_buttons(mask);
                        core.clock_frame();
                        done += 1;
                        if let Some(point) = contact.and_then(|c| c.impact(fork::View::Logic(&core))) {
                            self.shell_impact = Some(point);
                            break;
                        }
                    }
                    if core.unsupported != 0 {
                        println!("{}", json!({"error":core.unsupported_reason()}));
                    }
                    self.core = Some(core);
                    self.frame += done;
                    self.mask = mask;
                    self.restored_pixels = None;
                    self.step_clock = started.map(|s| (done as usize, s.elapsed()));
                    return Ok(true);
                }
                // In verify mode the core shadows the exact emulator instead.
                let mut shadow = self.core.take().filter(|_| raw.is_some());
                let before = self.frame;
                self.step_clock = trace_simulations.then_some((0, std::time::Duration::ZERO));
                if frames > 0
                    && let Some(mask) = mask
                {
                    self.change(Change::RawHold { mask, frames }, trace)?;
                }
                if mask.is_some() || self.playing {
                    for _ in 0..frames {
                        let contact = watch_shell_brick.and_then(|slot| course_probe::ShellBricks::before(self.deck.bus(), slot));
                        self.advance(trace)?;
                        if let Some(point) = contact.and_then(|c| c.impact(self.deck.bus())) {
                            self.shell_impact = Some(point);
                            break;
                        }
                    }
                }
                if let (Some(core), Some(mask)) = (shadow.as_mut(), raw) {
                    let advanced = (self.frame - before) as usize;
                    for _ in 0..advanced {
                        core.set_buttons(mask);
                        core.clock_frame();
                    }
                    if course_probe::verify_step(&self.deck, core, advanced) {
                        self.core = shadow;
                    }
                }
            }
            Command::Step { .. } => println!("{}", json!({"error":"step requires batch mode"})),
            Command::Save { slot, .. } | Command::Load { slot }
                if !["practice", "world1"].contains(&slot.as_str()) =>
            {
                println!("{}", json!({"error":"unknown save slot"}));
            }
            Command::Save { slot, forecast_key } => match self.save(&slot, forecast_key) {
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
            Command::Quit => {
                if fork::verifying() {
                    let (total, differed) = course_probe::verify_totals();
                    let (frames, steps) = course_probe::verify_step_totals();
                    eprintln!("LOGIC_VERIFY total: {differed} of {total} forecasts differed from the exact emulator; {steps} steps differed over {frames} stepped frames");
                }
                return Ok(false);
            }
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
    let frame_arg = |flag: &str| -> Result<Option<u64>, String> {
        trace_path(flag)?
            .map(|p| {
                p.to_string_lossy()
                    .parse::<u64>()
                    .map_err(|_| format!("{flag} requires a nonnegative frame"))
            })
            .transpose()
    };
    let watch_from = frame_arg("--watch-from")?;
    let capture_from = frame_arg("--capture-from")?;
    let capture_dir = trace_path("--capture-dir")?;
    if capture_dir.is_some() != capture_from.is_some()
        || ((capture_from.is_some() || watch_from.is_some()) && replay.is_none())
    {
        return Err(
            "Use --replay with --watch-from FRAME or --capture-from FRAME --capture-dir DIR".into(),
        );
    }
    let windowed = watch_from.is_some()
        || (replay.is_none() && !batch && !args.iter().any(|a| a == "--headless"));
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
        endpoints: course_probe::Endpoints::default(),
        reference_endpoints: course_probe::Endpoints::default(),
        deck,
        core: None,
        logic_steps: fork::host_steps_enabled(),
        restored_pixels: None,
        frame: 0,
        playing: !batch,
        mask: 0,
        controller: Controller::default(),
        timeline: 0,
    };
    let through = if replay.is_some() {
        args.iter()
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
            .transpose()?
    } else {
        None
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
        q.resume();
        Some(q)
    } else {
        None
    };
    let sample_rate = audio.as_ref().map_or(44100.0, |q| q.spec().freq as f32);
    host.deck.set_sample_rate(sample_rate);
    let period = Duration::from_secs_f64(1.0 / 60.0988);
    if let Some(path) = replay {
        let mut capture = capture_dir
            .map(|dir| -> Result<_, String> {
                let file = |name| {
                    fs::File::create_new(dir.join(name))
                        .map(BufWriter::new)
                        .map_err(|e| e.to_string())
                };
                Ok((file("frames.rgba")?, file("audio.f32le")?))
            })
            .transpose()?;
        let mut next_presentation = None;
        trace::replay(path, Path::new(rom), &mut host, through, |host| {
            if capture_from.is_some_and(|n| host.frame > n)
                && let Some((video, sound)) = &mut capture
            {
                video.write_all(host.pixels()).map_err(|e| e.to_string())?;
                for sample in host.deck.audio_samples() {
                    sound
                        .write_all(&sample.to_le_bytes())
                        .map_err(|e| e.to_string())?;
                }
            }
            if watch_from.is_some_and(|n| host.frame > n) {
                let deadline = next_presentation.get_or_insert_with(Instant::now);
                thread::sleep(deadline.saturating_duration_since(Instant::now()));
                *deadline += period;
                if events
                    .as_mut()
                    .is_some_and(|e| e.poll_iter().any(|e| matches!(e, Event::Quit { .. })))
                {
                    return Err("Playback closed".into());
                }
                if let (Some(c), Some(t)) = (&mut canvas, &mut texture) {
                    host.present(c, t)?;
                }
                if let Some(q) = &audio {
                    q.queue_audio(host.deck.audio_samples())?;
                }
            }
            Ok(())
        })?;
        if let Some((mut video, mut sound)) = capture {
            video
                .flush()
                .and_then(|_| sound.flush())
                .map_err(|e| e.to_string())?;
        }
        return Ok(());
    }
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
    let mut deadline = Instant::now();
    host.snapshot(true, false, false)?;
    'session: loop {
        let commands: Vec<_> = if batch {
            vec![rx.recv().map_err(|e| e.to_string())?]
        } else {
            rx.try_iter().collect()
        };
        for cmd in commands {
            let refresh = !matches!(
                cmd,
                Command::Input(_)
                    | Command::ProbeLandings { .. }
                    | Command::ProbeCourse { .. }
                    | Command::CourseAtlas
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
            let audio = matches!(cmd, Command::Step { audio: true, frames: 1, .. });
            let png = matches!(cmd, Command::Step { png: true, .. });
            if !host.command(cmd, batch, &mut trace)? {
                break 'session;
            }
            if refresh {
                if let (Some(c), Some(t)) = (&mut canvas, &mut texture) {
                    host.present(c, t)?;
                }
                host.snapshot(preview, audio, png)?;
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
                host.snapshot(host.frame.is_multiple_of(6), false, false)?;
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
