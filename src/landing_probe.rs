//! Verify candidate jumps against clones of the live NES and return the input
//! sequence and memory at first settled landing. The live deck never advances.
use super::BUTTONS;
use base64::{Engine, engine::general_purpose::STANDARD};
use serde::{Deserialize, Serialize};
use tetanes_core::{
    bus::Bus,
    control_deck::{ControlDeck, HeadlessMode},
    input::Player,
};

#[derive(Clone, Copy, Debug, Deserialize)]
pub struct Recipe {
    direction: u8,
    runup: u8,
    hold: u8,
    drive: u8,
}

#[derive(Debug, Deserialize)]
pub struct Surface {
    kind: String,
    left: i32,
    right: i32,
    top: i32,
    slot: Option<usize>,
    spawn: Option<u8>,
}
#[derive(Serialize)]
pub struct Landing {
    target: usize,
    masks: Vec<u8>,
    ram: String,
    cart: String,
}

fn coord(bus: &Bus, lo: u16, hi: u16) -> i32 {
    i32::from(bus.peek(lo)) + 256 * i32::from(bus.peek(hi))
}
pub(super) fn tile<B: super::fork::Peek>(bus: B, x: i32, row: i32) -> Option<u8> {
    if !(0..3840).contains(&x) || !(0..27).contains(&row) {
        return None;
    }
    let col = x / 16;
    Some(bus.peek((0x6000 + (col / 16) * 432 + row * 16 + col % 16) as u16))
}
pub(super) fn kind<B: super::fork::Peek>(bus: B, t: u8) -> u8 {
    let q = u16::from(t >> 6);
    if t >= bus.peek(0x7e98 + q) {
        b'#'
    } else if t >= bus.peek(0x7e94 + q) {
        b'='
    } else {
        b'.'
    }
}
pub(super) fn clipped<B: super::fork::Peek>(bus: B, x: i32, row: i32) -> bool {
    if bus.peek(0x563) != 0 || bus.peek(0x3ef) != 0 {
        return false;
    }
    let solid = |a| kind(bus, bus.peek(a)) == b'#';
    if !solid(0x605) && !solid(0x606) {
        return false;
    }
    let l = x + 4;
    let r = x + 11;
    let empty = |px| tile(bus, px, row).is_some_and(|t| kind(bus, t) == b'.');
    empty(l)
        && empty(r)
        && ((solid(0x603) && tile(bus, l - 1, row) == Some(bus.peek(0x603)))
            || (solid(0x604) && tile(bus, r + 1, row) == Some(bus.peek(0x604))))
}
fn footing(
    bus: &Bus,
    surfaces: &[Surface],
    retired: &[bool; 5],
    x: i32,
    feet: i32,
) -> Option<usize> {
    for (i, s) in surfaces.iter().enumerate() {
        if let Some(slot) = s.slot {
            let a = slot as u16;
            if retired[slot] || Some(bus.peek(0x659 + a)) != s.spawn {
                continue;
            }
            let left = coord(bus, 0x91 + a, 0x76 + a);
            if feet == coord(bus, 0xa3 + a, 0x88 + a) + 1 && (left..left + 48).contains(&(x + 8)) {
                return Some(i);
            }
        }
    }
    if feet % 16 != 0 {
        return None;
    }
    for dx in [8, 4, 11] {
        let at = x + dx;
        if let Some(t) = tile(bus, at, feet / 16) {
            let k = kind(bus, t);
            if k == b'.'
                || tile(bus, at, feet / 16 - 1).is_some_and(|above| kind(bus, above) == b'#')
            {
                continue;
            }
            if let Some(i) = surfaces.iter().position(|s| {
                s.slot.is_none()
                    && s.top == feet
                    && s.kind.as_bytes() == [k]
                    && (s.left..s.right).contains(&at)
            }) {
                return Some(i);
            }
        }
    }
    None
}
fn trial(
    mut deck: ControlDeck,
    surfaces: &[Surface],
    origin: usize,
    r: Recipe,
) -> Result<Option<Landing>, String> {
    deck.set_headless_mode(HeadlessMode::NO_VIDEO | HeadlessMode::NO_AUDIO);
    let mut masks = Vec::with_capacity(105);
    let mut airborne = false;
    let mut first = None;
    let mut settled = 0;
    let mut retired = [false; 5];
    for f in 1..=105i32 {
        let j = f - i32::from(r.runup);
        let mut mask = if j <= i32::from(r.drive) {
            r.direction | 2
        } else {
            0
        };
        if j > 0 && j <= i32::from(r.hold) {
            mask |= 1
        }
        if settled > 0 {
            mask = 0
        }
        masks.push(mask);
        let pad = deck.joypad_mut(Player::One);
        for (i, b) in BUTTONS.into_iter().enumerate() {
            pad.set_button(b, mask & (1 << i) != 0);
        }
        let _ = deck.clock_frame().map_err(|e| e.to_string())?;
        let b = deck.bus();
        let tileset = b.peek(0x70a);
        if !matches!(b.peek(0x100), 0x80 | 0xc0)
            || tileset == 0
            || b.peek(0x7974) & 128 != 0
            || b.peek(0xf1) != 0
            || b.peek(0xce) != 0
            || (b.peek(0x727) == 0
                && tileset == 1
                && b.peek(0x7976) == 32
                && b.peek(0x7978) == 0
                && b.peek(0x797a) == 64
                && b.peek(0xeb) == 0)
        {
            break;
        }
        for s in surfaces.iter().filter(|s| s.slot.is_some()) {
            let slot = s.slot.unwrap();
            let a = slot as u16;
            retired[slot] |= b.peek(0x671 + a) != 0x36
                || b.peek(0x661 + a) != 2
                || Some(b.peek(0x659 + a)) != s.spawn;
        }
        if b.peek(0xd8) != 0 {
            if first.is_some()
                || j <= 0
                || (!airborne && (mask & 1 == 0 || b.peek(0xcf) as i8 >= 0))
            {
                break;
            }
            airborne = true;
            continue;
        }
        let x = coord(b, 0x90, 0x75);
        let feet = coord(b, 0xa2, 0x87) + 32;
        if clipped(b, x, feet / 16) {
            break;
        }
        let Some(target) = footing(b, surfaces, &retired, x, feet) else {
            break;
        };
        if !airborne {
            if target != origin || j > 4 {
                break;
            }
            continue;
        }
        if first.is_some_and(|i| i != target) {
            break;
        }
        first = Some(target);
        settled += 1;
        if settled == 3 {
            let read =
                |lo: u16, hi: u16| STANDARD.encode((lo..hi).map(|a| b.peek(a)).collect::<Vec<_>>());
            return Ok(Some(Landing {
                target,
                masks,
                ram: read(0, 0x800),
                cart: read(0x6000, 0x8000),
            }));
        }
    }
    Ok(None)
}

pub fn check(
    deck: &ControlDeck,
    surfaces: &[Surface],
    origin: usize,
    recipes: &[Recipe],
) -> Result<Vec<Option<Landing>>, String> {
    if origin >= surfaces.len()
        || surfaces.len() > 512
        || recipes.len() > 128
        || surfaces.iter().any(|s| s.slot.is_some_and(|i| i >= 5))
    {
        return Err("Invalid landing probe batch".into());
    }
    let workers = std::thread::available_parallelism()
        .map_or(1, usize::from)
        .min(8);
    let mut results = Vec::with_capacity(recipes.len());
    for batch in recipes.chunks(workers) {
        std::thread::scope(|scope| -> Result<(), String> {
            let jobs: Vec<_> = batch
                .iter()
                .map(|r| {
                    let fork = deck.clone();
                    scope.spawn(move || trial(fork, surfaces, origin, *r))
                })
                .collect();
            for job in jobs {
                results.push(job.join().map_err(|_| "Landing probe stopped")??)
            }
            Ok(())
        })?;
    }
    Ok(results)
}
