use super::forecast::{coord, snapshot, tick};
use super::{Fork, Snapshot};
use serde::Deserialize;
use tetanes_core::control_deck::ControlDeck;

// Ask the retail loader to expand the linked layout and generic exit in
// isolated machines. These are potential rooms; discovery is not reachability.
fn load_layout(d: &Fork, junction: u8) -> Result<Option<Fork>, String> {
    // The alternate-level pointer is the usual sign that a door leads
    // somewhere. A level with a junction table can also take a door without
    // one; the load below still has to show a real change of layout.
    if junction == 3
        && !(0x8000..0xc000).contains(&coord(d, 0x7dfe, 0x7dff))
        && d.bus().peek(0x375) == 0
    {
        return Ok(None);
    }
    let mut fork = d.clone();
    fork.wram_mut()[0x3de] = junction;
    let flag = d.bus().peek(0x3df);
    for t in 0..155 {
        tick(&mut fork, 0)?;
        let b = fork.bus();
        let changed = b.peek(0x3df) != flag
            || b.peek(0x70a) != d.bus().peek(0x70a)
            || b.peek(0x22) != d.bus().peek(0x22)
            || b.peek(0x7dfe) != d.bus().peek(0x7dfe);
        if t > 20 && changed && b.peek(0x3de) == 0 && b.peek(0x70a) != 0 && b.peek(0x100) == 0xc0 {
            return Ok(Some(fork));
        }
    }
    Ok(None)
}

#[derive(Debug, Deserialize)]
pub struct LayoutEntrance {
    x: u16,
    y: u16,
    junction: u8,
    // Walk through the door as the player does: stand at it and press Up.
    // Some doors lead on without the alternate-level pointer the forced
    // junction looks for, and only the real entry shows where Mario arrives.
    #[serde(default)]
    door: bool,
}

// Stand Mario at a door with the camera on him, press Up, and wait for the
// other side to finish loading. None when the door does not open.
fn enter_door(d: &Fork, x: u16, feet: u16) -> Result<Option<Fork>, String> {
    let mut fork = d.clone();
    for _ in 0..120 {
        if fork.bus().peek(0xeb) != 0 {
            break;
        }
        tick(&mut fork, 0)?;
    }
    let px = x.saturating_sub(8).to_le_bytes();
    let py = feet.saturating_sub(32).to_le_bytes();
    let ram = fork.wram_mut();
    let screens = u16::from(ram[0x22]) + 1;
    let camera = x
        .saturating_sub(128)
        .min((screens * 256).saturating_sub(256))
        .to_le_bytes();
    ram[0x90] = px[0];
    ram[0x75] = px[1];
    ram[0xa2] = py[0];
    ram[0x87] = py[1];
    ram[0xfd] = camera[0];
    ram[0x12] = camera[1];
    for _ in 0..20 {
        tick(&mut fork, 0)?;
    }
    let mut entered = false;
    for _ in 0..40 {
        tick(&mut fork, 16)?;
        if fork.bus().peek(0x3de) != 0 {
            entered = true;
            break;
        }
    }
    if !entered {
        return Ok(None);
    }
    for _ in 0..400 {
        tick(&mut fork, 0)?;
        let b = fork.bus();
        // A vertical room runs the display in another mode, so the usual
        // check on the display register does not apply here.
        if b.peek(0x3de) == 0 && b.peek(0x571) == 0 && b.peek(0x70a) != 0 {
            for _ in 0..30 {
                tick(&mut fork, 0)?;
            }
            return Ok(Some(fork));
        }
    }
    Ok(None)
}

// Offline layout extraction. The retail loader consults the source screen's
// junction table. Never write a coordinate or loader flag to the live deck.
// Development aid for studying a mechanism far from the entrance: place
// Mario at a spot in the extracted layout, with the camera, and play a list
// of (buttons, frames). One snapshot follows each entry.
#[derive(Debug, Deserialize)]
pub struct LayoutSpot {
    x: u16,
    feet: u16,
    script: Vec<(u8, u16)>,
    // Another placement to continue from, in the same machine.
    #[serde(default)]
    then: Option<Box<LayoutSpot>>,
}

pub fn linked_layout(
    start: &ControlDeck,
    path: &[LayoutEntrance],
    spot: Option<&LayoutSpot>,
) -> Result<Vec<Snapshot>, String> {
    let mut deck = Fork::exact(start);
    for portal in path {
        if ![2, 3, 4].contains(&portal.junction) {
            return Err("Unknown layout junction".into());
        }
        let x = portal.x.saturating_sub(8).to_le_bytes();
        let y = portal.y.saturating_sub(16).to_le_bytes();
        let ram = deck.wram_mut();
        ram[0x90] = x[0];
        ram[0x75] = x[1];
        ram[0xa2] = y[0];
        ram[0x87] = y[1];
        let next = if portal.door {
            enter_door(&deck, portal.x, portal.y + 16)?
        } else {
            load_layout(&deck, portal.junction)?
        };
        let Some(next) = next else {
            return Ok(vec![]);
        };
        deck = next;
    }
    let mut rooms = vec![snapshot(&deck)];
    if let Some(spot) = spot {
        // Let the level finish starting first; it places Mario itself once.
        for _ in 0..120 {
            tick(&mut deck, 0)?;
            if deck.bus().peek(0xeb) != 0 {
                break;
            }
        }
        let mut next = Some(spot);
        while let Some(spot) = next {
            let x = spot.x.saturating_sub(8).to_le_bytes();
            let y = spot.feet.saturating_sub(32).to_le_bytes();
            let ram = deck.wram_mut();
            let screens = u16::from(ram[0x22]) + 1;
            let camera = spot
                .x
                .saturating_sub(128)
                .min((screens * 256).saturating_sub(256))
                .to_le_bytes();
            ram[0x90] = x[0];
            ram[0x75] = x[1];
            ram[0xa2] = y[0];
            ram[0x87] = y[1];
            ram[0xfd] = camera[0];
            ram[0x12] = camera[1];
            for &(mask, frames) in &spot.script {
                for _ in 0..frames {
                    tick(&mut deck, mask)?;
                }
                rooms.push(snapshot(&deck));
            }
            next = spot.then.as_deref();
        }
    }
    Ok(rooms)
}
