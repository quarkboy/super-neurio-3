use super::{Fork, Maneuver, MoveEnd, MoveProgress, MoveTrace, ShellBricks, Simulation, seed_rng};
use serde::Serialize;
use std::collections::BTreeMap;
use std::sync::{Mutex, mpsc};

#[derive(Serialize)]
pub(super) struct Segment {
    start_frame: usize,
    move_indices: Vec<usize>,
}

#[derive(Default, Serialize)]
pub(super) struct Work {
    pub logical_frames: usize,
    pub emulated_frames: usize,
    pub trajectories: usize,
    pub workers_used: usize,
}

type Seed = Option<usize>;
type Task = (usize, Seed); // move index and RNG sample, in caller output order

#[derive(Clone)]
struct State {
    deck: Fork,
    progress: MoveProgress,
}

// Only queued or running work owns a sender. Finishing the last branch closes
// the channel, waking idle workers without an extra barrier at each tree depth.
struct Job {
    state: Box<State>,
    ids: Vec<usize>,
    seed: Seed,
    sender: mpsc::Sender<Job>,
}

struct Batch<'a> {
    moves: &'a [Maneuver],
    tasks: &'a [Task],
    ends: &'a [Mutex<Option<MoveEnd>>],
    traces: Option<&'a Mutex<Vec<Simulation>>>,
}

impl Batch<'_> {
    fn movement(&self, id: usize) -> &Maneuver {
        &self.moves[self.tasks[id].0]
    }

    fn explore(&self, mut job: Job) -> Result<usize, String> {
        let mut advanced = 0;
        loop {
            let depth = job.state.progress.frames;
            // IDs are sorted by their input strings. Equal next buttons are
            // contiguous, and the first and last strings bound their common prefix.
            let button = |id| self.movement(id).masks[depth];
            while button(job.ids[0]) != button(*job.ids.last().unwrap()) {
                let last = button(*job.ids.last().unwrap());
                let split = job.ids.partition_point(|&id| button(id) != last);
                let child = Job {
                    state: job.state.clone(),
                    ids: job.ids.split_off(split),
                    seed: job.seed,
                    sender: job.sender.clone(),
                };
                job.sender
                    .send(child)
                    .map_err(|_| "Prefix workers stopped")?;
            }
            let first = self.movement(job.ids[0]);
            let last = self.movement(*job.ids.last().unwrap());
            let jump = job.ids.iter().any(|&id| self.movement(id).jump);
            let trace = MoveTrace {
                rows: self.traces,
                move_index: self.tasks[job.ids[0]].0,
            };
            let mut trial = trace.trial("move_prefix", job.seed);
            if self.traces.is_some() {
                trial.prefix = Some(Segment {
                    start_frame: depth,
                    move_indices: job.ids.iter().map(|&id| self.tasks[id].0).collect(),
                });
            }
            let mut terminal = false;
            for (&mask, &other) in first.masks[depth..].iter().zip(&last.masks[depth..]) {
                if mask != other {
                    break;
                }
                let contact = first.stop_on_shell_brick.and_then(|slot| ShellBricks::before(job.state.deck.bus(), slot));
                trial.tick(&mut job.state.deck, mask)?;
                advanced += 1;
                terminal = job.state.progress.observe(&job.state.deck, jump) || contact.and_then(|c| c.impact(job.state.deck.bus())).is_some();
                if terminal || (jump && job.state.progress.settled == 3) {
                    break;
                }
            }
            drop(trial);
            let p = &job.state.progress;
            let finished = |id| {
                terminal
                    || p.frames == self.movement(id).masks.len()
                    || (p.settled == 3 && self.movement(id).jump)
            };
            // Transfer the final deck by ownership. Only an intermediate or
            // duplicate endpoint needs a copy of a deck another move still uses.
            let mut retained = Vec::new();
            let mut ending = job
                .ids
                .iter()
                .copied()
                .filter(|&id| finished(id))
                .peekable();
            retained.extend(job.ids.iter().copied().filter(|&id| !finished(id)));
            while let Some(id) = ending.next() {
                if retained.is_empty() && ending.peek().is_none() {
                    *self.ends[id].lock().unwrap() =
                        Some(job.state.progress.finish(job.state.deck));
                    return Ok(advanced);
                }
                *self.ends[id].lock().unwrap() = Some(p.clone().finish(job.state.deck.clone()));
            }
            job.ids = retained;
        }
    }
}

pub(super) fn simulate(
    base: &Fork,
    moves: &[Maneuver],
    tasks: &[Task],
    ends: &[Mutex<Option<MoveEnd>>],
    workers: usize,
    traces: Option<&Mutex<Vec<Simulation>>>,
) -> Result<Work, String> {
    let batch = Batch {
        moves,
        tasks,
        ends,
        traces,
    };
    // Only branches with the same impact stop can terminate together.
    let mut seeds = BTreeMap::new();
    for (id, &(i, seed)) in tasks.iter().enumerate() {
        seeds.entry((seed, moves[i].stop_on_shell_brick)).or_insert_with(Vec::new).push(id);
    }
    let (sender, receiver) = mpsc::channel();
    for ((seed, _), mut ids) in seeds {
        ids.sort_unstable_by(|&a, &b| batch.movement(a).masks.cmp(&batch.movement(b).masks));
        let mut deck = base.clone();
        if let Some(k) = seed {
            let samples = ids.iter().map(|&id| moves[tasks[id].0].rng_samples).max().unwrap_or(1);
            seed_rng(&mut deck, k, samples);
        }
        let progress = MoveProgress::new(&deck);
        sender
            .send(Job {
                state: Box::new(State { deck, progress }),
                ids,
                seed,
                sender: sender.clone(),
            })
            .map_err(|_| "Prefix workers stopped")?;
    }
    drop(sender);
    let receiver = Mutex::new(receiver);
    let mut work = Work {
        trajectories: tasks.len(),
        ..Work::default()
    };
    std::thread::scope(|scope| -> Result<(), String> {
        let handles: Vec<_> = (0..workers.min(tasks.len()))
            .map(|_| {
                scope.spawn(|| {
                    let mut frames = 0;
                    loop {
                        let job = receiver.lock().unwrap().recv();
                        let Ok(job) = job else { break };
                        frames += batch.explore(job)?;
                    }
                    Ok::<_, String>(frames)
                })
            })
            .collect();
        for handle in handles {
            let frames = handle.join().map_err(|_| "Prefix worker stopped")??;
            work.emulated_frames += frames;
            work.workers_used += usize::from(frames > 0);
        }
        Ok(())
    })?;
    work.logical_frames = ends
        .iter()
        .map(|slot| slot.lock().unwrap().as_ref().unwrap().1)
        .sum();
    Ok(work)
}
