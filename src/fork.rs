//! A speculative copy of the console. Forecasts run on the logic-only core
//! when it is enabled and can represent the live state, and on a headless
//! clone of the exact emulator otherwise.
use crate::logic_core::{LogicCore, Rom};
use crate::{BUTTONS, course_probe::vblank};
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Arc, LazyLock, OnceLock};
use tetanes_core::{
    bus::Bus,
    control_deck::{ControlDeck, HeadlessMode},
    input::Player,
};

static ROM: OnceLock<Arc<Rom>> = OnceLock::new();
// "1" forecasts on the logic core. "verify" also repeats every course probe
// on the exact emulator and reports forecasts that differ on stderr.
static MODE: LazyLock<String> =
    LazyLock::new(|| std::env::var("NES_PREDICTION_LOGIC_CORE").unwrap_or_default());
static FORCE_EXACT: AtomicBool = AtomicBool::new(false);

pub fn verifying() -> bool {
    MODE.as_str() == "verify" && ROM.get().is_some()
}

pub fn force_exact(on: bool) {
    FORCE_EXACT.store(on, Ordering::Relaxed);
}

/// Explorer hosts may keep their own stepped state on the logic core.
pub fn host_steps_enabled() -> bool {
    ROM.get().is_some() && std::env::var("NES_HOST_LOGIC_STEPS").as_deref() == Ok("1")
}

/// A logic core holding the live console's state, when it can be represented.
pub fn seed_core(deck: &ControlDeck) -> Option<LogicCore> {
    ROM.get().and_then(|rom| LogicCore::from_deck(deck, rom))
}

pub fn restore_core(bytes: &[u8]) -> Result<LogicCore, String> {
    LogicCore::from_bytes(bytes, ROM.get().ok_or("The logic core is not enabled on this host")?)
}

/// Called once at startup. A ROM the logic core cannot run leaves it disabled.
pub fn load_rom(path: &str) {
    if matches!(MODE.as_str(), "1" | "verify")
        && let Ok(rom) = Rom::load(path)
    {
        let _ = ROM.set(rom);
    }
}

pub trait Peek: Copy {
    fn peek(self, addr: u16) -> u8;
}

impl Peek for &Bus {
    #[inline]
    fn peek(self, addr: u16) -> u8 {
        Bus::peek(self, addr)
    }
}

#[derive(Clone, Copy)]
pub enum View<'a> {
    Exact(&'a Bus),
    Logic(&'a LogicCore),
}

impl View<'_> {
    #[inline]
    pub fn peek(self, addr: u16) -> u8 {
        match self {
            View::Exact(bus) => bus.peek(addr),
            View::Logic(core) => core.peek(addr),
        }
    }
}

impl Peek for View<'_> {
    #[inline]
    fn peek(self, addr: u16) -> u8 {
        View::peek(self, addr)
    }
}

#[derive(Clone)]
pub enum Fork {
    Exact(ControlDeck),
    Logic(LogicCore),
}

impl Fork {
    /// A headless clone of the exact emulator.
    pub fn exact(deck: &ControlDeck) -> Self {
        let mut deck = deck.clone();
        deck.set_headless_mode(HeadlessMode::NO_VIDEO | HeadlessMode::NO_AUDIO);
        Fork::Exact(deck)
    }

    /// The fastest fork that can represent the live console.
    pub fn seed(deck: &ControlDeck) -> Self {
        let rom = ROM.get().filter(|_| !FORCE_EXACT.load(Ordering::Relaxed));
        match rom.and_then(|rom| LogicCore::from_deck(deck, rom)) {
            Some(core) => Fork::Logic(core),
            None => Self::exact(deck),
        }
    }

    #[inline]
    pub fn bus(&self) -> View<'_> {
        match self {
            Fork::Exact(deck) => View::Exact(deck.bus()),
            Fork::Logic(core) => View::Logic(core),
        }
    }

    pub fn wram_mut(&mut self) -> &mut [u8] {
        match self {
            Fork::Exact(deck) => &mut deck.bus_mut().wram[0..0x800],
            Fork::Logic(core) => &mut core.wram[..],
        }
    }

    fn press(deck: &mut ControlDeck, mask: u8) {
        let pad = deck.joypad_mut(Player::One);
        for (i, b) in BUTTONS.into_iter().enumerate() {
            pad.set_button(b, mask & (1 << i) != 0);
        }
    }

    /// Hold `mask` for one frame on the prediction clock.
    #[inline]
    pub fn tick(&mut self, mask: u8) -> Result<(), String> {
        match self {
            Fork::Exact(deck) => {
                Self::press(deck, mask);
                vblank::clock_frame(deck)
            }
            Fork::Logic(core) => {
                core.set_buttons(mask);
                core.clock_frame();
                if core.unsupported != 0 {
                    return Err("The logic core met hardware it does not model".into());
                }
                Ok(())
            }
        }
    }

    /// Hold `mask` for one frame on the exact emulator's own clock.
    pub fn tick_exact_clock(&mut self, mask: u8) -> Result<(), String> {
        match self {
            Fork::Exact(deck) => {
                Self::press(deck, mask);
                let _ = deck.clock_frame().map_err(|e| e.to_string())?;
                Ok(())
            }
            Fork::Logic(_) => self.tick(mask),
        }
    }
}
