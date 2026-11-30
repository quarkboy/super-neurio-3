use super::{
    ControlDeck, HashSet, HeadlessMode, Serialize, coord, display_feet, on_deck, player_x, stable,
    static_feet, y_coord,
};

fn rail_approach(deck: &ControlDeck) -> i32 {
    let b = deck.bus();
    let x = player_x(deck);
    let feet = display_feet(deck);
    (0..5)
        .filter(|i| b.peek(0x671 + i) == 0x44 && b.peek(0x661 + i) == 2)
        .map(|i| {
            let dx = (x - coord(deck, 0x91 + i, 0x76 + i) - 24).abs();
            let dy = (feet - y_coord(deck, 0xa3 + i, 0x88 + i) - 1).abs();
            (290 - dx * 2 - dy).max(0) + 70 * i32::from(on_deck(deck) && dx < 30)
        })
        .max()
        .unwrap_or(0)
}

// Equal-duration branches keep every candidate on the same scrolling frame.
// Retain Mario at different screen positions so waiting on an earlier platform
// can survive pruning even when a far-right jump initially looks better.
#[derive(Serialize)]
pub struct ScrollRoute {
    moves: Vec<Vec<u8>>,
    expanded: usize,
    stalled: bool,
    #[serde(skip)]
    end_x: i32,
    #[serde(skip)]
    reached: bool,
}

pub fn scroll_route(
    start: &ControlDeck,
    goal_x: i32,
    goal_y: i32,
    budget: usize,
    autoscroll: bool,
) -> Result<ScrollRoute, String> {
    let budget = budget.min(4096);
    let mut route = search(start, goal_x, goal_y, budget, autoscroll, !autoscroll)?;
    if autoscroll && route.stalled && budget.saturating_sub(route.expanded) >= 12 {
        let alternate = search(start, goal_x, goal_y, budget - route.expanded, true, true)?;
        let spent = route.expanded + alternate.expanded;
        if alternate.reached
            || alternate.end_x > route.end_x
            || (!alternate.stalled && !alternate.moves.is_empty() && route.moves.is_empty())
        {
            route = alternate;
        }
        route.expanded = spent;
    }
    Ok(route)
}

fn search(
    start: &ControlDeck,
    goal_x: i32,
    goal_y: i32,
    budget: usize,
    autoscroll: bool,
    retain: bool,
) -> Result<ScrollRoute, String> {
    const WIDTH: usize = 12;
    const FRAMES: usize = 24;
    let spikes = super::moving_ceiling(start);
    struct Branch {
        deck: ControlDeck,
        path: Vec<usize>,
        score: i32,
    }
    let mut recipes = Vec::new();
    for (dir, jump, delay) in [
        (0, 0, 0),
        (128, 0, 0),
        (64, 0, 0),
        (128, 24, 1),
        (0, 24, 1),
        (64, 24, 1),
        (128, 16, 8),
        (128, 6, 1),
        (128, 24, 0),
    ] {
        recipes.push(
            (0..FRAMES)
                .map(|t| dir | 2 | u8::from(t >= delay && t < delay + jump))
                .collect::<Vec<_>>(),
        );
    }
    if spikes || retain {
        for runup in [6, 14, 20] {
            recipes.push(
                (0..FRAMES)
                    .map(|f| 130 | u8::from(f >= runup && f < runup + 6))
                    .collect(),
            );
            recipes.push(
                (0..FRAMES)
                    .map(|f| if f < runup { 130 } else { 2 })
                    .collect(),
            );
        }
    }
    if retain {
        recipes.extend([vec![130; 8], vec![66; 8], vec![2; 8], vec![2; 96]]);
        if autoscroll {
            recipes.push(vec![131; 8]);
            recipes.push(vec![3; 8]);
        }
    }
    let mut base = start.clone();
    base.set_headless_mode(HeadlessMode::NO_VIDEO | HeadlessMode::NO_AUDIO);
    let mut beam = vec![Branch {
        deck: base,
        path: Vec::new(),
        score: 0,
    }];
    let mut expanded = 0;
    let mut best_path = Vec::new();
    let mut best_x = player_x(start);
    let mut deferred = Vec::<Branch>::new();
    let mut visited = HashSet::new();
    while !beam.is_empty() && expanded + beam.len() <= budget.min(4096) {
        expanded += beam.len();
        let mut pool = std::thread::scope(|scope| {
            let mut workers = Vec::new();
            for node in &beam {
                let recipes = &recipes;
                workers.push(scope.spawn(move || -> Result<Vec<Branch>, String> {
                    let mut children = Vec::new();
                    for (i, masks) in recipes.iter().enumerate() {
                        let mut deck = node.deck.clone();
                        for &mask in masks {
                            super::apply_buttons(&mut deck, mask);
                            super::vblank::clock_frame(&mut deck)?;
                        }
                        let b = deck.bus();
                        let x = player_x(&deck);
                        let y = display_feet(&deck);
                        let camera = coord(&deck, 0xfd, 0x12) - i32::from(b.peek(0x780) as i8);
                        if b.peek(0xf1) != 0 || b.peek(0x70a) == 0 || y > 465 || x < camera - 8 {
                            continue;
                        }
                        let lead = if spikes || !autoscroll {
                            goal_x - camera
                        } else {
                            (goal_x - camera).clamp(24, 155)
                        };
                        let score = -(x - camera - lead).abs()
                            + 48 * i32::from(stable(&deck))
                            + 15 * i32::from(static_feet(&deck))
                            + if !autoscroll {
                                rail_approach(&deck) / 2 - node.path.len() as i32
                            } else if retain {
                                camera - node.path.len() as i32
                            } else {
                                0
                            }
                            - (y - goal_y).max(0) / 3;
                        let mut path = node.path.clone();
                        path.push(i);
                        children.push(Branch { deck, path, score });
                    }
                    Ok(children)
                }));
            }
            let mut pool = Vec::new();
            for job in workers {
                pool.extend(job.join().map_err(|_| "scroll worker panicked")??);
            }
            Ok::<_, String>(pool)
        })?;
        pool.sort_by_key(|c| std::cmp::Reverse(c.score));
        let mut cells = HashSet::new();
        let mut lanes = std::collections::HashMap::new();
        beam.clear();
        for node in pool {
            let x = player_x(&node.deck);
            let y = display_feet(&node.deck);
            if node.deck.bus().peek(0x7974) & 128 != 0 {
                return Ok(ScrollRoute {
                    moves: node.path.iter().map(|&i| recipes[i].clone()).collect(),
                    expanded,
                    stalled: false,
                    end_x: goal_x,
                    reached: true,
                });
            }
            if stable(&node.deck) {
                let aligned =
                    !spikes || (node.deck.bus().peek(0xfc) >= 226 && (goal_x - x).abs() <= 10);
                if aligned && (goal_x - x).abs() < 56 && (goal_y - y).abs() < 65 {
                    return Ok(ScrollRoute {
                        moves: node.path.iter().map(|&i| recipes[i].clone()).collect(),
                        expanded,
                        stalled: false,
                        end_x: goal_x,
                        reached: true,
                    });
                }
                if x > best_x {
                    best_x = x;
                    best_path = node.path.clone();
                }
            }
            let b = node.deck.bus();
            if retain {
                // The camera can stop here. Keep an earlier takeoff available
                // when the most advanced branch strands Mario on a high ledge.
                let rail = (0..5)
                    .find(|i| b.peek(0x671 + i) == 0x44 && b.peek(0x661 + i) == 2)
                    .map(|i| {
                        (
                            coord(&node.deck, 0x91 + i, 0x76 + i) / 16,
                            y_coord(&node.deck, 0xa3 + i, 0x88 + i) / 16,
                        )
                    });
                if visited.insert((
                    x / 8,
                    y / 8,
                    (b.peek(0xbd) as i8) / 8,
                    (b.peek(0xcf) as i8) / 16,
                    b.peek(0xd8),
                    rail,
                    if autoscroll {
                        coord(&node.deck, 0xfd, 0x12) / 8
                    } else {
                        0
                    },
                )) {
                    deferred.push(node);
                }
                continue;
            }
            let lane = x.div_euclid(32);
            let count = lanes.entry(lane).or_insert(0);
            if *count >= 3 || beam.len() >= (if spikes { 24 } else { WIDTH }) {
                continue;
            }
            if !cells.insert((
                x / 12,
                y / 12,
                (b.peek(0xbd) as i8) / 12,
                (b.peek(0xcf) as i8) / 16,
                b.peek(0xd8),
            )) {
                continue;
            }
            *count += 1;
            beam.push(node);
        }
        if retain {
            deferred.sort_by_key(|c| std::cmp::Reverse(c.score));
            deferred.truncate(192);
            beam.extend(deferred.drain(..deferred.len().min(WIDTH)));
        }
    }
    let moves = if best_x - player_x(start) >= 96 {
        best_path.iter().map(|&i| recipes[i].clone()).collect()
    } else {
        Vec::new()
    };
    Ok(ScrollRoute {
        moves,
        expanded,
        stalled: beam.is_empty(),
        end_x: best_x,
        reached: false,
    })
}
