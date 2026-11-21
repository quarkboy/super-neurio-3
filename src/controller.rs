use serde::{Deserialize, Serialize};
use std::collections::VecDeque;

#[derive(Debug, Clone, Deserialize, Serialize)]
pub struct Hold {
    pub mask: u8,
    pub frames: u16,
    pub gate: Option<PositionGate>,
}

// A gate advances to the next hold when the 16-bit position reaches the threshold.
#[derive(Debug, Clone, Deserialize, Serialize)]
pub struct PositionGate {
    lo: u16,
    hi: u16,
    at: u16,
}

#[derive(Debug, Clone, Deserialize, Serialize)]
pub struct Input {
    pub steps: Vec<Hold>,
    pub until: Option<u64>,
    pub decision: Option<u64>,
    pub timeline: Option<u64>,
}

#[derive(Debug, Deserialize, Serialize)]
#[serde(tag = "op", rename_all = "snake_case")]
pub enum Change {
    Play,
    Pause,
    Input(Input),
    // Legacy batch requests can explicitly step raw input even while paused.
    RawHold { mask: u8, frames: u16 },
}

#[derive(Default)]
pub struct Controller {
    steps: VecDeque<Hold>,
    decision: Option<u64>,
}

impl Controller {
    pub fn replace(&mut self, input: &Input) {
        self.steps = input
            .steps
            .iter()
            .filter(|step| step.frames > 0)
            .cloned()
            .collect();
        self.decision = input.decision;
    }

    pub fn pending_decision(&self) -> Option<u64> {
        self.decision
    }

    pub fn clear(&mut self) {
        self.steps.clear();
        self.decision = None;
    }

    pub fn next_frame(&mut self, peek: impl Fn(u16) -> u8) -> (u8, Option<u64>) {
        if let Some(gate) = self.steps.front().and_then(|step| step.gate.as_ref()) {
            let position = u16::from_le_bytes([peek(gate.lo), peek(gate.hi)]);
            if position >= gate.at {
                self.steps.pop_front();
            }
        }
        let mask = self.steps.front().map_or(0, |step| step.mask);
        if let Some(step) = self.steps.front_mut() {
            step.frames -= 1;
            if step.frames == 0 {
                if step.gate.is_some() {
                    self.steps.clear();
                } else {
                    self.steps.pop_front();
                }
            }
        }
        (mask, self.decision.take())
    }
}
