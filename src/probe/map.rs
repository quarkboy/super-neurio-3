use super::forecast::{snapshot, tick};
use super::{Fork, Snapshot};
use serde::Serialize;
use std::collections::{HashSet, VecDeque};
use tetanes_core::control_deck::ControlDeck;

#[derive(Serialize)]
pub struct MapRoute {
    x: u8,
    y: u8,
    // Which 256-pixel screen of a wide map the spot is on.
    page: u8,
    // The enterable places passed on the way, as [screen, x, y]. Only a search
    // that walks through uncleared stages has any.
    via: Vec<[u8; 3]>,
    steps: usize,
    immediate: bool,
    masks: Vec<u8>,
    path: Vec<[i32; 2]>,
    #[serde(flatten)]
    memory: Snapshot,
}

struct MapStep {
    fork: Fork,
    used: Vec<u8>,
    path: Vec<[i32; 2]>,
    moved: bool,
    entered: bool,
}

struct MapQueueEntry {
    page: u8,
    x: u8,
    y: u8,
    deck: Fork,
    masks: Vec<u8>,
    path: Vec<[i32; 2]>,
    steps: usize,
    via: Vec<[u8; 3]>,
}

fn map_step(d: &Fork, seq: &[u8], through: bool) -> Result<MapStep, String> {
    let mut fork = d.clone();
    // The game lets Mario walk past one uncleared stage while Jugem's Cloud is
    // in use. Give every step of a "through" search that pass.
    if through {
        fork.wram_mut()[0x3f3] = 7;
    }
    // Where Mario stands, with the screen of a wide map he is on.
    let spot = |f: &Fork| (f.bus().peek(0x77), f.bus().peek(0x79), f.bus().peek(0x75));
    let camera = |f: &Fork| (f.bus().peek(0xfd), f.bus().peek(0x12));
    // Map pixels: a wide map's screens lie side by side.
    let point = |f: &Fork| {
        let (page, x, y) = spot(f);
        [i32::from(page) * 256 + i32::from(x) + 8, i32::from(y) + 16]
    };
    let ready =
        |f: &Fork| f.bus().peek(0x100) == 0xc0 && f.bus().peek(0x729) == 13 && f.bus().peek(0x7b) == 0;
    let start = spot(&fork);
    let start_camera = camera(&fork);
    let mut moved = false;
    let mut entered = false;
    let mut used = Vec::with_capacity(seq.len());
    let mut path = Vec::new();
    let mut frames = 0usize;
    // One frame of input. Returns true once the step is over: Mario entered
    // something, or he moved and the map is waiting for input again.
    let mut play = |fork: &mut Fork,
                    mask: u8,
                    used: &mut Vec<u8>,
                    path: &mut Vec<[i32; 2]>,
                    moved: &mut bool,
                    entered: &mut bool|
     -> Result<bool, String> {
        tick(fork, mask)?;
        used.push(mask);
        frames += 1;
        if frames.is_multiple_of(2) {
            let pt = point(fork);
            if path.last() != Some(&pt) {
                path.push(pt);
            }
        }
        let b = fork.bus();
        if b.peek(0x70a) != 0 || (frames > 4 && b.peek(0x100) != 0xc0) {
            *entered = true;
            return Ok(true);
        }
        if spot(fork) != start || b.peek(0x7b) != 0 {
            *moved = true;
        }
        Ok(*moved && ready(fork))
    };
    let mut done = false;
    for &mask in seq {
        if play(&mut fork, mask, &mut used, &mut path, &mut moved, &mut entered)? {
            done = true;
            break;
        }
    }
    // At the edge of the screen a wide map scrolls before Mario walks: the
    // camera moved and he has not. Keep holding the direction until he sets
    // off, then let him arrive.
    let direction = seq.iter().copied().find(|mask| mask & 0xf0 != 0);
    if let (false, false, false, Some(direction)) = (done, moved, entered, direction)
        && camera(&fork) != start_camera
    {
        for _ in 0..240 {
            if play(&mut fork, direction, &mut used, &mut path, &mut moved, &mut entered)? {
                done = true;
                break;
            }
            if moved {
                break;
            }
        }
        for _ in 0..150 {
            if done || !moved {
                break;
            }
            done = play(&mut fork, 0, &mut used, &mut path, &mut moved, &mut entered)?;
        }
        // The map scrolled and went nowhere: not a way on.
        if !entered && !(moved && done) {
            moved = false;
        }
    }
    let end_pt = point(&fork);
    if path.last() != Some(&end_pt) {
        path.push(end_pt);
    }
    Ok(MapStep {
        fork,
        used,
        path,
        moved,
        entered,
    })
}

pub fn map_routes(
    d: &ControlDeck,
    through: bool,
    from: Option<[u8; 3]>,
) -> Result<Vec<MapRoute>, String> {
    let mut base = Fork::exact(d);
    // Asked from somewhere else on the map (the far end of a pipe, say): stand Mario there.
    if let Some([page, x, y]) = from {
        let w = base.wram_mut();
        w[0x77] = page;
        w[0x79] = x;
        w[0x75] = y;
    }
    let start_x = base.bus().peek(0x79);
    let start_y = base.bus().peek(0x75);
    let start_page = base.bus().peek(0x77);

    let mut enter_seq = vec![0u8; 6];
    enter_seq.extend([1u8; 3]);
    enter_seq.extend([0u8; 90]);
    let mut late_enter_seq = vec![0u8; 80];
    late_enter_seq.extend([1u8; 3]);
    late_enter_seq.extend([0u8; 90]);

    let dir_seqs: Vec<Vec<u8>> = [128u8, 64, 16, 32]
        .into_iter()
        .map(|dir| {
            let mut s = vec![0u8; 6];
            s.extend(std::iter::repeat_n(dir, 14));
            s.extend([0u8; 56]);
            s
        })
        .collect();

    let mut visited: HashSet<(u8, u8, u8)> = HashSet::new();
    let mut found: HashSet<(u8, u8, u8)> = HashSet::new();
    let mut routes: Vec<MapRoute> = Vec::new();
    let mut queue: VecDeque<MapQueueEntry> = VecDeque::new();

    visited.insert((start_page, start_x, start_y));
    queue.push_back(MapQueueEntry {
        page: start_page,
        x: start_x,
        y: start_y,
        deck: base,
        masks: Vec::new(),
        path: vec![[
            i32::from(start_page) * 256 + i32::from(start_x) + 8,
            i32::from(start_y) + 16,
        ]],
        steps: 0,
        via: Vec::new(),
    });

    while let Some(MapQueueEntry {
        page: np,
        x: nx,
        y: ny,
        deck,
        masks,
        path,
        steps,
        via,
    }) = queue.pop_front()
    {
        let mut beyond = via.clone();
        // Test pressing A to enter the current node.
        if !found.contains(&(np, nx, ny)) {
            let mut step = map_step(&deck, &enter_seq, false)?;
            // While the sound of arriving on some panels plays (about a second), the
            // game ignores A. Wait it out and press again before ruling the spot out.
            if !step.entered && deck.bus().peek(0x4d5) != 0 {
                step = map_step(&deck, &late_enter_seq, false)?;
            }
            if step.entered {
                beyond.push([np, nx, ny]);
                found.insert((np, nx, ny));
                let mut full_masks = masks.clone();
                full_masks.extend(step.used);
                let mut full_path = path.clone();
                for pt in step.path {
                    if full_path.last() != Some(&pt) {
                        full_path.push(pt);
                    }
                }
                routes.push(MapRoute {
                    x: nx,
                    y: ny,
                    page: np,
                    via: via.clone(),
                    steps,
                    immediate: false,
                    masks: full_masks,
                    path: full_path,
                    memory: snapshot(&step.fork),
                });
            }
        }
        if visited.len() >= 120 {
            continue;
        }
        // Explore all 4 cardinal directions.
        for seq in &dir_seqs {
            let step = map_step(&deck, seq, through)?;
            if !step.moved && !step.entered {
                continue;
            }
            let ex = step.fork.bus().peek(0x79);
            let ey = step.fork.bus().peek(0x75);
            let ep = step.fork.bus().peek(0x77);
            let mut full_masks = masks.clone();
            full_masks.extend(step.used);
            let mut full_path = path.clone();
            for pt in step.path {
                if full_path.last() != Some(&pt) {
                    full_path.push(pt);
                }
            }
            if step.entered {
                if found.insert((ep, ex, ey)) {
                    routes.push(MapRoute {
                        x: ex,
                        y: ey,
                        page: ep,
                        via: beyond.clone(),
                        steps: steps + 1,
                        immediate: true,
                        masks: full_masks,
                        path: full_path,
                        memory: snapshot(&step.fork),
                    });
                }
            } else if visited.insert((ep, ex, ey)) {
                queue.push_back(MapQueueEntry {
                    page: ep,
                    x: ex,
                    y: ey,
                    deck: step.fork,
                    masks: full_masks,
                    path: full_path,
                    steps: steps + 1,
                    via: beyond.clone(),
                });
            }
        }
    }
    Ok(routes)
}
