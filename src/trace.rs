use crate::{Host, controller::Change};
use base64::{Engine, engine::general_purpose::STANDARD};
use serde::{Deserialize, Serialize};
use std::{
    fs::{self, File},
    io::{BufRead, BufReader, BufWriter, Write},
    path::Path,
};

const VERSION: u8 = 1;

#[derive(Debug, Deserialize, Serialize)]
#[serde(tag = "type", rename_all = "snake_case")]
enum Entry {
    Header {
        version: u8,
        rom_crc: u32,
        sample_rate: f32,
        playing: bool,
    },
    Control {
        frame: u64,
        timeline: u64,
        command: Change,
        accepted: bool,
    },
    Load {
        frame: u64,
        timeline: u64,
        state: String,
    },
    Frame {
        frame: u64,
        timeline: u64,
        result: Frame,
    },
    End {
        frame: u64,
        timeline: u64,
    },
}

#[derive(Debug, Deserialize, Serialize, PartialEq)]
struct Frame {
    mask: u8,
    decision: Option<u64>,
    state_crc: u32,
    video_crc: u32,
}

fn fingerprint(
    host: &mut Host,
    decision: Option<u64>,
    buffer: &mut Vec<u8>,
) -> Result<Frame, String> {
    if buffer.is_empty() {
        buffer.resize(
            host.deck
                .serialized_state_len()
                .map_err(|e| e.to_string())?,
            0,
        );
    }
    let len = host
        .deck
        .serialize_state_into(buffer)
        .map_err(|e| e.to_string())?;
    Ok(Frame {
        mask: host.mask,
        decision,
        state_crc: crc32fast::hash(&buffer[..len]),
        video_crc: crc32fast::hash(host.deck.frame_buffer()),
    })
}

fn rom_crc(rom: &Path) -> Result<u32, String> {
    Ok(crc32fast::hash(&fs::read(rom).map_err(|e| e.to_string())?))
}

pub struct Recorder {
    writer: BufWriter<File>,
    state: Vec<u8>,
}

impl Recorder {
    pub fn create(
        path: &Path,
        rom: &Path,
        sample_rate: f32,
        playing: bool,
    ) -> Result<Self, String> {
        let crc = rom_crc(rom)?;
        let file =
            File::create_new(path).map_err(|e| format!("create trace {}: {e}", path.display()))?;
        let mut trace = Self {
            writer: BufWriter::new(file),
            state: Vec::new(),
        };
        trace.write(&Entry::Header {
            version: VERSION,
            rom_crc: crc,
            sample_rate,
            playing,
        })?;
        Ok(trace)
    }
    fn write(&mut self, entry: &Entry) -> Result<(), String> {
        serde_json::to_writer(&mut self.writer, entry).map_err(|e| e.to_string())?;
        self.writer
            .write_all(b"\n")
            .and_then(|_| self.writer.flush())
            .map_err(|e| e.to_string())
    }
    pub fn control(
        &mut self,
        frame: u64,
        timeline: u64,
        command: Change,
        accepted: bool,
    ) -> Result<(), String> {
        self.write(&Entry::Control {
            frame,
            timeline,
            command,
            accepted,
        })
    }
    pub fn load(&mut self, frame: u64, timeline: u64, state: &[u8]) -> Result<(), String> {
        self.write(&Entry::Load {
            frame,
            timeline,
            state: STANDARD.encode(state),
        })
    }
    pub fn frame(&mut self, host: &mut Host, decision: Option<u64>) -> Result<(), String> {
        let result = fingerprint(host, decision, &mut self.state)?;
        self.write(&Entry::Frame {
            frame: host.frame,
            timeline: host.timeline,
            result,
        })
    }
    pub fn finish(mut self, host: &Host) -> Result<(), String> {
        self.write(&Entry::End {
            frame: host.frame,
            timeline: host.timeline,
        })?;
        self.writer.flush().map_err(|e| e.to_string())
    }
}

pub fn replay(
    path: &Path,
    rom: &Path,
    host: &mut Host,
    through: Option<(u64, u64)>,
    mut present: impl FnMut(&mut Host) -> Result<(), String>,
) -> Result<(), String> {
    let file = File::open(path).map_err(|e| e.to_string())?;
    let mut lines = BufReader::new(file).lines();
    let header = lines
        .next()
        .ok_or("Empty trace")?
        .map_err(|e| e.to_string())?;
    let Entry::Header {
        version,
        rom_crc: expected,
        sample_rate,
        playing,
    } = serde_json::from_str(&header).map_err(|e| format!("Invalid trace header: {e}"))?
    else {
        return Err("Missing trace header".into());
    };
    if version != VERSION || expected != rom_crc(rom)? {
        return Err("Trace version or ROM checksum mismatch".into());
    }
    host.deck.set_sample_rate(sample_rate);
    host.playing = playing;
    let mut buffer = Vec::new();
    let mut ended = false;
    let mut reached = through == Some((host.timeline, host.frame));
    for line in lines {
        if reached {
            break;
        }
        let line = line.map_err(|e| e.to_string())?;
        if ended {
            return Err("Unexpected data after trace end".into());
        }
        let entry: Entry = serde_json::from_str(&line)
            .map_err(|e| format!("Invalid trace after frame {}: {e}", host.frame))?;
        let (frame, timeline) = match entry {
            Entry::Header { .. } => return Err("Duplicate trace header".into()),
            Entry::Control {
                frame,
                timeline,
                command,
                accepted,
            } => {
                if host.apply(&command) != accepted {
                    return Err(format!("Controller admission diverged at frame {frame}"));
                }
                (frame, timeline)
            }
            Entry::Load {
                frame,
                timeline,
                state,
            } => {
                let bytes = STANDARD.decode(state).map_err(|e| e.to_string())?;
                host.restore(&bytes)?;
                (frame, timeline)
            }
            Entry::Frame {
                frame,
                timeline,
                result,
            } => {
                let decision = host.tick()?;
                let actual = fingerprint(host, decision, &mut buffer)?;
                if actual != result {
                    return Err(format!(
                        "Replay diverged at frame {frame}, timeline {timeline}: expected {result:?}, actual {actual:?}"
                    ));
                }
                present(host)?;
                (frame, timeline)
            }
            Entry::End { frame, timeline } => {
                ended = true;
                (frame, timeline)
            }
        };
        if (frame, timeline) != (host.frame, host.timeline) {
            return Err(format!(
                "Trace position mismatch: expected ({frame}, {timeline}), actual ({}, {})",
                host.frame, host.timeline
            ));
        }
        reached = through == Some((host.timeline, host.frame));
    }
    if through.is_some() && !reached {
        return Err(format!(
            "Requested position was not recorded; last frame {}",
            host.frame
        ));
    }
    if !ended && !reached {
        return Err(format!("Trace incomplete after frame {}", host.frame));
    }
    println!(
        "{}",
        serde_json::json!({"verified_frames":host.frame,"timeline":host.timeline})
    );
    Ok(())
}
