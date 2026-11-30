//! Logic-only SMB3 machine for speculative forks. It runs the 6502 and the
//! MMC3 banking, delivers NMI and the MMC3 scanline IRQ from a per-scanline
//! event schedule, and keeps just enough PPU state for register side effects
//! and video-memory reads. No pixels, no APU, no per-cycle peripheral clocks.
//! The live console stays on the exact emulator; a fork is seeded from it.
use std::sync::Arc;
use tetanes_core::{control_deck::ControlDeck, mapper::Mapper, ppu::Mirroring};

pub struct Rom {
    prg: Vec<u8>,
    chr: Vec<u8>,
}

impl Rom {
    pub fn load(path: &str) -> Result<Arc<Self>, String> {
        let bytes = std::fs::read(path).map_err(|e| e.to_string())?;
        if bytes.len() < 16 || &bytes[..4] != b"NES\x1a" {
            return Err("Not an iNES file".into());
        }
        let mapper = (bytes[6] >> 4) | (bytes[7] & 0xf0);
        if mapper != 4 {
            return Err("The logic core supports MMC3 only".into());
        }
        let start = 16 + if bytes[6] & 4 != 0 { 512 } else { 0 };
        let prg_len = usize::from(bytes[4]) * 0x4000;
        let chr_len = usize::from(bytes[5]) * 0x2000;
        if !prg_len.is_power_of_two() || bytes.len() < start + prg_len + chr_len {
            return Err("Unexpected ROM layout".into());
        }
        Ok(Arc::new(Self {
            prg: bytes[start..start + prg_len].to_vec(),
            chr: bytes[start + prg_len..start + prg_len + chr_len].to_vec(),
        }))
    }
}

const C: u8 = 0x01;
const Z: u8 = 0x02;
const I: u8 = 0x04;
const D: u8 = 0x08;
const B: u8 = 0x10;
const U: u8 = 0x20;
const V: u8 = 0x40;
const N: u8 = 0x80;

const LINE: u64 = 341;
const NEVER: u64 = u64::MAX;
// Dots from a line's assertion to the first interrupt poll that sees it.
// Calibrated against the exact emulator's forecasts.
const POLL_LATENCY: u64 = 1;
// Events within a frame, in order: an MMC3 clock on each visible line, the
// frame boundary at line 240, vertical blank, the pre-render flag clear, the
// pre-render MMC3 clock, and the wrap to line 0.
const EV_BOUNDARY: u16 = 240;
const EV_VBLANK: u16 = 241;
const EV_CLEAR: u16 = 242;
const EV_PRERENDER_CLOCK: u16 = 243;
const EV_WRAP: u16 = 244;
// The first sprite pattern fetch raises A12 here when sprites use $1000.
const A12_DOT: u64 = 260;

#[derive(Clone)]
pub struct LogicCore {
    pub wram: [u8; 0x800],
    prg_ram: Box<[u8; 0x2000]>,
    rom: Arc<Rom>,
    prg_map: [usize; 4],
    chr_map: [usize; 8],
    a: u8,
    x: u8,
    y: u8,
    sp: u8,
    p: u8,
    pc: u16,
    // Interrupt-disable flag as the next interrupt poll sees it.
    poll_i: bool,
    // Dot at which each interrupt line was asserted, or NEVER.
    nmi_at: u64,
    irq_at: u64,
    // Dots between the last instruction's interrupt poll and its end.
    poll_slack: u64,
    // Time in PPU dots and CPU cycles. One cycle is three dots.
    dots: u64,
    cycles: u64,
    frame_start: u64,
    next_event: u64,
    event: u16,
    odd_frame: bool,
    short_frame: bool,
    frames: u64,
    nmi_enabled: bool,
    vblank: bool,
    rendering: bool,
    vram_step_32: bool,
    write_latch: bool,
    v: u16,
    t: u16,
    read_buffer: u8,
    oam_addr: u8,
    oam: [u8; 256],
    nametables: [u8; 0x800],
    palette: [u8; 32],
    horizontal: bool,
    bank_select: u8,
    banks: [u8; 8],
    irq_latch: u8,
    irq_counter: u8,
    irq_enabled: bool,
    irq_pending: bool,
    irq_reload: bool,
    a12_low_since: Option<u64>,
    buttons: u8,
    shift: [u8; 2],
    strobe: bool,
    /// Accesses or opcodes outside what this core models.
    pub unsupported: u32,
    /// The first of them: what happened, the program counter, and the address or opcode.
    pub first_unsupported: Option<(&'static str, u16, u16)>,
}

impl LogicCore {
    /// Seed a fork from the exact emulator. `None` means the console is not at
    /// a state this core can represent, and the caller keeps the exact clock.
    pub fn from_deck(deck: &ControlDeck, rom: &Arc<Rom>) -> Option<Self> {
        let b = deck.bus();
        let Mapper::Txrom(board) = &b.mapper else { return None };
        let m = &board.mmc3;
        let ppu = &b.ppu;
        if board.mapper_num != 4
            || b.cpu.irq_flags.bits() != 0
            || b.cpu.dma_oam_addr.is_some()
            || b.cpu.corrupted
            || ppu.scanline != 240
            || ppu.vblank_scanline != 241
            || ppu.prerender_scanline != 261
            || ppu.clock_divider != 4
            || ppu.ctrl_bg_select != 0
            || !matches!(board.mirroring, Mirroring::Horizontal | Mirroring::Vertical)
        {
            return None;
        }
        let horizontal = board.mirroring == Mirroring::Horizontal;
        let mut core = Self {
            wram: [0; 0x800],
            prg_ram: Box::new([0; 0x2000]),
            rom: rom.clone(),
            prg_map: [0; 4],
            chr_map: [0; 8],
            a: b.cpu.acc,
            x: b.cpu.x,
            y: b.cpu.y,
            sp: b.cpu.sp,
            p: b.cpu.status.bits() | U,
            pc: b.cpu.pc,
            poll_i: b.cpu.status.bits() & I != 0,
            nmi_at: NEVER,
            irq_at: if m.irq_pending { 0 } else { NEVER },
            poll_slack: 3,
            dots: 0,
            cycles: u64::from(b.cpu.cycle),
            frame_start: 0,
            next_event: 0,
            event: EV_VBLANK,
            odd_frame: ppu.frame.is_odd(),
            short_frame: false,
            frames: 0,
            nmi_enabled: ppu.ctrl_nmi_enabled,
            vblank: ppu.status_in_vblank,
            rendering: ppu.mask_rendering_enabled,
            vram_step_32: ppu.ctrl_vram_increment,
            write_latch: ppu.scroll.write_latch,
            v: ppu.scroll.v,
            t: ppu.scroll.t,
            read_buffer: ppu.vram_buffer,
            oam_addr: ppu.oamaddr,
            oam: [0; 256],
            nametables: [0; 0x800],
            palette: [0; 32],
            horizontal,
            bank_select: m.bank_select,
            banks: m.bank_values,
            irq_latch: m.irq_latch,
            irq_counter: m.irq_counter,
            irq_enabled: m.irq_enabled,
            irq_pending: m.irq_pending,
            irq_reload: m.irq_reload,
            a12_low_since: None,
            buttons: 0,
            shift: [0xff; 2],
            strobe: b.input.joypads[0].strobe,
            unsupported: 0,
            first_unsupported: None,
        };
        // Line 240 dot `cycle`, in a frame that began 240 lines ago.
        core.dots = 1 << 40;
        core.frame_start = core.dots - (240 * LINE + u64::from(ppu.cycle));
        core.next_event = core.frame_start + Self::event_position(EV_VBLANK, false);
        if m.a12_low_clock != 0 {
            core.a12_low_since =
                Some(core.cycles.saturating_sub(u64::from(m.master_clock.wrapping_sub(m.a12_low_clock))));
        }
        for (i, byte) in core.wram.iter_mut().enumerate() {
            *byte = b.wram[i];
        }
        for (i, byte) in core.prg_ram.iter_mut().enumerate() {
            *byte = b.peek(0x6000 + i as u16);
        }
        for (i, byte) in core.oam.iter_mut().enumerate() {
            *byte = ppu.oamdata[i];
        }
        let second = if horizontal { 0x2800 } else { 0x2400 };
        for i in 0..0x400 {
            core.nametables[i] = b.ppu_bus_peek(0x2000 + i as u16);
            core.nametables[0x400 + i] = b.ppu_bus_peek(second + i as u16);
        }
        for (i, byte) in core.palette.iter_mut().enumerate() {
            *byte = b.ppu_bus_peek(0x3f00 + i as u16);
        }
        for (port, pad) in b.input.joypads.iter().take(2).enumerate() {
            let held = pad.buttons.bits() as u8;
            // Bits already shifted out are gone; ones follow the eighth read.
            core.shift[port] = if pad.index >= 8 { 0xff } else { (held >> pad.index) | !(0xff >> pad.index) };
            if port == 0 {
                core.buttons = held;
            }
        }
        core.map_banks();
        Some(core)
    }

    /// A private checkpoint format for hosts whose state lives on this core.
    pub fn to_bytes(&self) -> Vec<u8> {
        let mut out = Vec::with_capacity(0x3400);
        let scalars = [
            u64::from(self.a), u64::from(self.x), u64::from(self.y), u64::from(self.sp), u64::from(self.p),
            u64::from(self.pc), u64::from(self.poll_i), self.nmi_at, self.irq_at, self.poll_slack,
            self.dots, self.cycles, self.frame_start, self.next_event, u64::from(self.event),
            u64::from(self.odd_frame), u64::from(self.short_frame), self.frames, u64::from(self.nmi_enabled),
            u64::from(self.vblank), u64::from(self.rendering), u64::from(self.vram_step_32),
            u64::from(self.write_latch), u64::from(self.v), u64::from(self.t), u64::from(self.read_buffer),
            u64::from(self.oam_addr), u64::from(self.horizontal), u64::from(self.bank_select),
            u64::from(self.irq_latch), u64::from(self.irq_counter), u64::from(self.irq_enabled),
            u64::from(self.irq_pending), u64::from(self.irq_reload), self.a12_low_since.unwrap_or(NEVER),
            u64::from(self.buttons), u64::from(self.shift[0]), u64::from(self.shift[1]), u64::from(self.strobe),
        ];
        for value in scalars {
            out.extend_from_slice(&value.to_le_bytes());
        }
        out.extend_from_slice(&self.banks);
        out.extend_from_slice(&self.wram);
        out.extend_from_slice(&self.prg_ram[..]);
        out.extend_from_slice(&self.oam);
        out.extend_from_slice(&self.nametables);
        out.extend_from_slice(&self.palette);
        out
    }

    pub fn from_bytes(bytes: &[u8], rom: &Arc<Rom>) -> Result<Self, String> {
        const SCALARS: usize = 39;
        let arrays = 8 + 0x800 + 0x2000 + 256 + 0x800 + 32;
        if bytes.len() != SCALARS * 8 + arrays {
            return Err("Unexpected logic-core checkpoint size".into());
        }
        let n = |i: usize| u64::from_le_bytes(bytes[i * 8..i * 8 + 8].try_into().unwrap());
        let mut rest = &bytes[SCALARS * 8..];
        let mut take = |len: usize| {
            let (head, tail) = rest.split_at(len);
            rest = tail;
            head
        };
        let banks: [u8; 8] = take(8).try_into().unwrap();
        let wram: [u8; 0x800] = take(0x800).try_into().unwrap();
        let prg_ram: Box<[u8; 0x2000]> = Box::new(take(0x2000).try_into().unwrap());
        let oam: [u8; 256] = take(256).try_into().unwrap();
        let nametables: [u8; 0x800] = take(0x800).try_into().unwrap();
        let palette: [u8; 32] = take(32).try_into().unwrap();
        let mut core = Self {
            wram, prg_ram, rom: rom.clone(), prg_map: [0; 4], chr_map: [0; 8],
            a: n(0) as u8, x: n(1) as u8, y: n(2) as u8, sp: n(3) as u8, p: n(4) as u8, pc: n(5) as u16,
            poll_i: n(6) != 0, nmi_at: n(7), irq_at: n(8), poll_slack: n(9),
            dots: n(10), cycles: n(11), frame_start: n(12), next_event: n(13), event: n(14) as u16,
            odd_frame: n(15) != 0, short_frame: n(16) != 0, frames: n(17), nmi_enabled: n(18) != 0,
            vblank: n(19) != 0, rendering: n(20) != 0, vram_step_32: n(21) != 0, write_latch: n(22) != 0,
            v: n(23) as u16, t: n(24) as u16, read_buffer: n(25) as u8, oam_addr: n(26) as u8,
            oam, nametables, palette, horizontal: n(27) != 0, bank_select: n(28) as u8, banks,
            irq_latch: n(29) as u8, irq_counter: n(30) as u8, irq_enabled: n(31) != 0,
            irq_pending: n(32) != 0, irq_reload: n(33) != 0,
            a12_low_since: Some(n(34)).filter(|&t| t != NEVER),
            buttons: n(35) as u8, shift: [n(36) as u8, n(37) as u8], strobe: n(38) != 0,
            unsupported: 0,
            first_unsupported: None,
        };
        if core.event > EV_WRAP || core.dots < core.frame_start {
            return Err("Corrupt logic-core checkpoint".into());
        }
        core.map_banks();
        Ok(core)
    }

    /// Controller one, in the host's mask order: A, B, Select, Start, Up, Down, Left, Right.
    pub fn set_buttons(&mut self, mask: u8) {
        self.buttons = mask;
    }

    /// Side-effect-free read of work RAM, cartridge RAM or mapped PRG ROM.
    #[inline]
    pub fn peek(&self, addr: u16) -> u8 {
        match addr {
            0x0000..=0x1fff => self.wram[usize::from(addr & 0x7ff)],
            0x6000..=0x7fff => self.prg_ram[usize::from(addr - 0x6000)],
            0x8000..=0xffff => self.prg(addr),
            _ => 0,
        }
    }

    fn event_position(event: u16, short: bool) -> u64 {
        match event {
            EV_BOUNDARY => 240 * LINE,
            EV_VBLANK => 241 * LINE + 1,
            EV_CLEAR => 261 * LINE + 1,
            EV_PRERENDER_CLOCK => 261 * LINE + A12_DOT,
            EV_WRAP => 262 * LINE - u64::from(short),
            line => u64::from(line) * LINE + A12_DOT,
        }
    }

    /// Run to the next frame boundary (the start of scanline 240).
    pub fn clock_frame(&mut self) {
        let target = self.frames + 1;
        while self.frames < target {
            while self.dots < self.next_event {
                self.step();
            }
            self.handle_event();
        }
    }

    fn handle_event(&mut self) {
        match self.event {
            EV_BOUNDARY => {
                self.frames += 1;
                self.odd_frame = !self.odd_frame;
            }
            EV_VBLANK => {
                self.vblank = true;
                if self.nmi_enabled && self.nmi_at == NEVER {
                    self.nmi_at = self.next_event;
                }
            }
            EV_CLEAR => self.vblank = false,
            EV_WRAP => {
                self.frame_start = self.next_event;
                self.event = 0;
                self.short_frame = false;
                self.next_event = self.frame_start + Self::event_position(0, false);
                return;
            }
            _ => {
                if self.rendering {
                    self.clock_irq();
                    // Background fetches resume at dot 321 and hold A12 low.
                    self.a12_low_since = Some(self.cycles + 20);
                    if self.event == EV_PRERENDER_CLOCK {
                        self.short_frame = self.odd_frame;
                    }
                }
            }
        }
        self.event += 1;
        self.next_event = self.frame_start + Self::event_position(self.event, self.short_frame);
    }

    fn clock_irq(&mut self) {
        if self.irq_counter == 0 || self.irq_reload {
            self.irq_counter = self.irq_latch;
        } else {
            self.irq_counter -= 1;
        }
        if self.irq_counter == 0 && self.irq_enabled && !self.irq_pending {
            self.irq_pending = true;
            self.irq_at = self.dots.min(self.next_event);
        }
        self.irq_reload = false;
    }

    // The PPU address bus follows `v` outside rendering. MMC3 counts a rise
    // of A12 after it has stayed low for a few CPU cycles.
    fn ppu_address(&mut self, addr: u16) {
        if addr & 0x1000 != 0 {
            let rising = self.a12_low_since.is_some_and(|low| self.cycles >= low + 4);
            self.a12_low_since = None;
            if rising {
                self.clock_irq();
            }
        } else if self.a12_low_since.is_none() {
            self.a12_low_since = Some(self.cycles);
        }
    }

    fn in_vblank_lines(&self) -> bool {
        self.dots - self.frame_start >= 240 * LINE && self.event <= EV_CLEAR
    }

    fn map_banks(&mut self) {
        let prg_banks = self.rom.prg.len() / 0x2000;
        let bank = |n: usize| (n % prg_banks) * 0x2000;
        let (r6, r7) = (usize::from(self.banks[6]), usize::from(self.banks[7]));
        self.prg_map = if self.bank_select & 0x40 == 0 {
            [bank(r6), bank(r7), bank(prg_banks - 2), bank(prg_banks - 1)]
        } else {
            [bank(prg_banks - 2), bank(r7), bank(r6), bank(prg_banks - 1)]
        };
        let chr_banks = (self.rom.chr.len() / 0x400).max(1);
        let chr = |n: usize| (n % chr_banks) * 0x400;
        let r = |i: usize| usize::from(self.banks[i]);
        let low = [chr(r(0) & !1), chr(r(0) | 1), chr(r(1) & !1), chr(r(1) | 1)];
        let high = [chr(r(2)), chr(r(3)), chr(r(4)), chr(r(5))];
        let (first, second) = if self.bank_select & 0x80 == 0 { (low, high) } else { (high, low) };
        self.chr_map[..4].copy_from_slice(&first);
        self.chr_map[4..].copy_from_slice(&second);
    }

    #[inline(always)]
    fn prg(&self, addr: u16) -> u8 {
        let slot = usize::from(addr >> 13) & 3;
        // The maps only hold in-range bank offsets.
        self.rom.prg[self.prg_map[slot] + usize::from(addr & 0x1fff)]
    }

    fn nametable_index(&self, addr: u16) -> usize {
        let a = usize::from(addr);
        if self.horizontal { ((a >> 1) & 0x400) | (a & 0x3ff) } else { a & 0x7ff }
    }

    fn palette_index(addr: u16) -> usize {
        let i = usize::from(addr & 0x1f);
        if i & 0x13 == 0x10 { i & 0x0f } else { i }
    }

    fn video_peek(&self, addr: u16) -> u8 {
        match addr & 0x3fff {
            a @ 0x0000..=0x1fff => {
                self.rom.chr.get(self.chr_map[usize::from(a >> 10)] + usize::from(a & 0x3ff)).copied().unwrap_or(0)
            }
            a @ 0x2000..=0x3eff => self.nametables[self.nametable_index(a)],
            a => self.palette[Self::palette_index(a)],
        }
    }

    fn advance_v(&mut self) {
        self.v = self.v.wrapping_add(if self.vram_step_32 { 32 } else { 1 }) & 0x7fff;
        self.ppu_address(self.v);
    }

    #[cold]
    fn io_read(&mut self, addr: u16) -> u8 {
        match addr {
            0x2000..=0x3fff => match addr & 7 {
                2 => {
                    let status = u8::from(self.vblank) << 7;
                    self.vblank = false;
                    self.write_latch = false;
                    status
                }
                4 => self.oam[usize::from(self.oam_addr)],
                7 => {
                    let addr = self.v & 0x3fff;
                    let value = self.video_peek(addr);
                    let out = if addr < 0x3f00 {
                        std::mem::replace(&mut self.read_buffer, value)
                    } else {
                        self.read_buffer = self.nametables[self.nametable_index(addr)];
                        value
                    };
                    self.advance_v();
                    out
                }
                _ => 0,
            },
            0x4016 | 0x4017 => {
                let port = usize::from(addr & 1);
                if self.strobe {
                    let held = if port == 0 { self.buttons } else { 0 };
                    return 0x40 | (held & 1);
                }
                let bit = self.shift[port] & 1;
                self.shift[port] = (self.shift[port] >> 1) | 0x80;
                0x40 | bit
            }
            // Nothing is mapped below cartridge RAM. SMB3's tile lookups can
            // reach just under $6000; the exact emulator reads zero there.
            0x4100..=0x5fff => 0,
            _ => {
                self.note_unsupported("read", addr);
                0
            }
        }
    }

    #[cold]
    fn note_unsupported(&mut self, what: &'static str, detail: u16) {
        self.unsupported += 1;
        self.first_unsupported.get_or_insert((what, self.pc, detail));
    }

    pub fn unsupported_reason(&self) -> String {
        match self.first_unsupported {
            Some((what, pc, detail)) => format!(
                "The logic core met hardware it does not model: {what} ${detail:04x} near ${pc:04x} (code {:02x?}, X {:02x} Y {:02x})",
                (0..6).map(|i| self.peek(pc.wrapping_sub(4).wrapping_add(i))).collect::<Vec<_>>(), self.x, self.y),
            None => "The logic core met hardware it does not model".into(),
        }
    }

    #[cold]
    fn io_write(&mut self, addr: u16, val: u8) {
        match addr {
            0x2000..=0x3fff => match addr & 7 {
                0 => {
                    let enable = val & 0x80 != 0;
                    if enable && !self.nmi_enabled && self.vblank && self.nmi_at == NEVER {
                        self.nmi_at = self.dots;
                    }
                    if !enable {
                        self.nmi_at = NEVER;
                    }
                    self.nmi_enabled = enable;
                    self.vram_step_32 = val & 4 != 0;
                    self.t = (self.t & !0x0c00) | (u16::from(val & 3) << 10);
                }
                1 => self.rendering = val & 0x18 != 0,
                3 => self.oam_addr = val,
                4 => {
                    self.oam[usize::from(self.oam_addr)] = val;
                    self.oam_addr = self.oam_addr.wrapping_add(1);
                }
                5 => {
                    if self.write_latch {
                        self.t = (self.t & !0x73e0) | (u16::from(val & 7) << 12) | (u16::from(val & 0xf8) << 2);
                    } else {
                        self.t = (self.t & !0x001f) | u16::from(val >> 3);
                    }
                    self.write_latch = !self.write_latch;
                }
                6 => {
                    if self.write_latch {
                        self.t = (self.t & 0x7f00) | u16::from(val);
                        self.v = self.t;
                        if !self.rendering || self.in_vblank_lines() {
                            self.ppu_address(self.v);
                        }
                    } else {
                        self.t = (self.t & 0x00ff) | (u16::from(val & 0x3f) << 8);
                    }
                    self.write_latch = !self.write_latch;
                }
                7 => {
                    match self.v & 0x3fff {
                        0x0000..=0x1fff => {}
                        a @ 0x2000..=0x3eff => {
                            let i = self.nametable_index(a);
                            self.nametables[i] = val;
                        }
                        a => self.palette[Self::palette_index(a)] = val,
                    }
                    self.advance_v();
                }
                _ => {}
            },
            0x4014 => {
                let page = u16::from(val) << 8;
                for i in 0..256u16 {
                    let byte = self.read(page | i);
                    self.oam[usize::from(self.oam_addr.wrapping_add(i as u8))] = byte;
                }
                // One halt cycle, then an alignment cycle unless the next one is a read cycle.
                self.tick(514 - (self.cycles & 1));
            }
            0x4016 => {
                let strobe = val & 1 != 0;
                if self.strobe && !strobe {
                    self.shift = [self.buttons, 0];
                }
                self.strobe = strobe;
            }
            // Sound registers and the frame counter have no effect on game logic.
            0x4000..=0x4013 | 0x4015 | 0x4017 => {}
            0x8000..=0xffff => match addr & 0xe001 {
                0x8000 => {
                    self.bank_select = val;
                    self.map_banks();
                }
                0x8001 => {
                    self.banks[usize::from(self.bank_select & 7)] = val;
                    self.map_banks();
                }
                0xa000 => self.horizontal = val & 1 != 0,
                0xa001 => {}
                0xc000 => self.irq_latch = val,
                0xc001 => self.irq_reload = true,
                0xe000 => {
                    self.irq_enabled = false;
                    self.irq_pending = false;
                    self.irq_at = NEVER;
                }
                _ => self.irq_enabled = true,
            },
            0x4100..=0x5fff => {}
            _ => self.note_unsupported("write", addr),
        }
    }

    #[inline(always)]
    fn read(&mut self, addr: u16) -> u8 {
        if addr < 0x2000 {
            self.wram[usize::from(addr & 0x7ff)]
        } else if addr >= 0x8000 {
            self.prg(addr)
        } else if addr >= 0x6000 {
            self.prg_ram[usize::from(addr - 0x6000)]
        } else {
            self.io_read(addr)
        }
    }

    #[inline(always)]
    fn write(&mut self, addr: u16, val: u8) {
        if addr < 0x2000 {
            self.wram[usize::from(addr & 0x7ff)] = val;
        } else if (0x6000..0x8000).contains(&addr) {
            self.prg_ram[usize::from(addr - 0x6000)] = val;
        } else {
            self.io_write(addr, val);
        }
    }

    #[inline(always)]
    fn tick(&mut self, cycles: u64) {
        self.cycles += cycles;
        self.dots += cycles * 3;
    }

    #[inline(always)]
    fn fetch(&mut self) -> u8 {
        let value = self.read(self.pc);
        self.pc = self.pc.wrapping_add(1);
        value
    }

    #[inline(always)]
    fn fetch16(&mut self) -> u16 {
        let lo = self.fetch();
        u16::from(lo) | (u16::from(self.fetch()) << 8)
    }

    fn push(&mut self, val: u8) {
        self.wram[0x100 + usize::from(self.sp)] = val;
        self.sp = self.sp.wrapping_sub(1);
    }

    fn pull(&mut self) -> u8 {
        self.sp = self.sp.wrapping_add(1);
        self.wram[0x100 + usize::from(self.sp)]
    }

    #[inline(always)]
    fn zn(&mut self, val: u8) {
        self.p = (self.p & !(Z | N)) | (val & N) | if val == 0 { Z } else { 0 };
    }

    #[inline(always)]
    fn zp(&mut self) -> u16 {
        u16::from(self.fetch())
    }
    #[inline(always)]
    fn zpx(&mut self) -> u16 {
        u16::from(self.fetch().wrapping_add(self.x))
    }
    #[inline(always)]
    fn zpy(&mut self) -> u16 {
        u16::from(self.fetch().wrapping_add(self.y))
    }
    // Indexed modes charge the page-crossing cycle only when `penalty` is set.
    #[inline(always)]
    fn indexed(&mut self, base: u16, index: u8, penalty: bool) -> u16 {
        let addr = base.wrapping_add(u16::from(index));
        if penalty && (addr ^ base) & 0xff00 != 0 {
            self.tick(1);
        }
        addr
    }
    #[inline(always)]
    fn absx(&mut self, penalty: bool) -> u16 {
        let base = self.fetch16();
        self.indexed(base, self.x, penalty)
    }
    #[inline(always)]
    fn absy(&mut self, penalty: bool) -> u16 {
        let base = self.fetch16();
        self.indexed(base, self.y, penalty)
    }
    #[inline(always)]
    fn indx(&mut self) -> u16 {
        let zp = self.fetch().wrapping_add(self.x);
        u16::from(self.wram[usize::from(zp)]) | (u16::from(self.wram[usize::from(zp.wrapping_add(1))]) << 8)
    }
    #[inline(always)]
    fn indy(&mut self, penalty: bool) -> u16 {
        let zp = self.fetch();
        let base =
            u16::from(self.wram[usize::from(zp)]) | (u16::from(self.wram[usize::from(zp.wrapping_add(1))]) << 8);
        self.indexed(base, self.y, penalty)
    }

    #[inline(always)]
    fn adc(&mut self, val: u8) {
        let sum = u16::from(self.a) + u16::from(val) + u16::from(self.p & C);
        let result = sum as u8;
        self.p = (self.p & !(C | V))
            | if sum > 0xff { C } else { 0 }
            | if (self.a ^ result) & (val ^ result) & 0x80 != 0 { V } else { 0 };
        self.a = result;
        self.zn(result);
    }
    #[inline(always)]
    fn compare(&mut self, reg: u8, val: u8) {
        self.p = (self.p & !C) | u8::from(reg >= val);
        self.zn(reg.wrapping_sub(val));
    }
    #[inline(always)]
    fn asl(&mut self, val: u8) -> u8 {
        self.p = (self.p & !C) | (val >> 7);
        let out = val << 1;
        self.zn(out);
        out
    }
    #[inline(always)]
    fn lsr(&mut self, val: u8) -> u8 {
        self.p = (self.p & !C) | (val & 1);
        let out = val >> 1;
        self.zn(out);
        out
    }
    #[inline(always)]
    fn rol(&mut self, val: u8) -> u8 {
        let out = (val << 1) | (self.p & C);
        self.p = (self.p & !C) | (val >> 7);
        self.zn(out);
        out
    }
    #[inline(always)]
    fn ror(&mut self, val: u8) -> u8 {
        let out = (val >> 1) | ((self.p & C) << 7);
        self.p = (self.p & !C) | (val & 1);
        self.zn(out);
        out
    }
    #[inline(always)]
    fn modify(&mut self, addr: u16, op: fn(&mut Self, u8) -> u8) {
        let val = self.read(addr);
        let out = op(self, val);
        self.write(addr, out);
    }
    fn inc(&mut self, val: u8) -> u8 {
        let out = val.wrapping_add(1);
        self.zn(out);
        out
    }
    fn dec(&mut self, val: u8) -> u8 {
        let out = val.wrapping_sub(1);
        self.zn(out);
        out
    }
    #[inline(always)]
    fn branch(&mut self, taken: bool) {
        let offset = self.fetch() as i8;
        if taken {
            let target = self.pc.wrapping_add(offset as u16);
            if (target ^ self.pc) & 0xff00 != 0 {
                self.tick(2);
            } else {
                // A taken branch within the page polls a cycle early.
                self.tick(1);
                self.poll_slack = 6;
            }
            self.pc = target;
        }
    }

    fn interrupt(&mut self, vector: u16) {
        self.push((self.pc >> 8) as u8);
        self.push(self.pc as u8);
        self.push((self.p & !B) | U);
        self.p |= I;
        self.poll_i = true;
        self.poll_slack = 3;
        self.pc = u16::from(self.prg(vector)) | (u16::from(self.prg(vector + 1)) << 8);
        self.tick(7);
    }

    // GraphicsBuf_Prep_And_WaitVSync and its bank-24 twin poll `LDA $10 / BPL`
    // until the NMI sets bit 7. Take whole six-cycle laps up to the next event.
    #[inline(always)]
    fn skip_idle(&mut self) -> bool {
        if !matches!(self.pc, 0x96fb | 0xa81c) || self.wram[0x10] & 0x80 != 0 {
            return false;
        }
        let pc = self.pc;
        if [self.prg(pc), self.prg(pc + 1), self.prg(pc + 2), self.prg(pc + 3)] != [0xa5, 0x10, 0x10, 0xfc] {
            return false;
        }
        let laps = (self.next_event - self.dots) / 18;
        if laps == 0 {
            return false;
        }
        self.a = self.wram[0x10];
        self.zn(self.a);
        self.tick(laps * 6);
        true
    }

    #[inline(always)]
    fn step(&mut self) {
        // A line asserted after the last instruction's poll waits one more instruction.
        let polled = self.dots - self.poll_slack;
        if self.nmi_at.saturating_add(POLL_LATENCY) <= polled {
            self.nmi_at = NEVER;
            self.interrupt(0xfffa);
            return;
        }
        if !self.poll_i && self.irq_at.saturating_add(POLL_LATENCY) <= polled {
            self.interrupt(0xfffe);
            return;
        }
        self.poll_slack = 3;
        if self.nmi_at == NEVER && (self.poll_i || self.irq_at == NEVER) && self.skip_idle() {
            return;
        }
        let i_before = self.p & I != 0;
        let mut delayed_i = false;
        let op = self.fetch();
        macro_rules! load {
            ($reg:ident, $addr:expr, $cycles:expr) => {{
                let addr = $addr;
                self.$reg = self.read(addr);
                self.zn(self.$reg);
                self.tick($cycles);
            }};
        }
        macro_rules! store {
            ($reg:ident, $addr:expr, $cycles:expr) => {{
                let addr = $addr;
                self.write(addr, self.$reg);
                self.tick($cycles);
            }};
        }
        macro_rules! alu {
            ($op:ident, $addr:expr, $cycles:expr) => {{
                let addr = $addr;
                let val = self.read(addr);
                self.$op(val);
                self.tick($cycles);
            }};
        }
        macro_rules! rmw {
            ($op:ident, $addr:expr, $cycles:expr) => {{
                let addr = $addr;
                self.modify(addr, Self::$op);
                self.tick($cycles);
            }};
        }
        macro_rules! imm {
            () => {{
                let addr = self.pc;
                self.pc = self.pc.wrapping_add(1);
                addr
            }};
        }
        match op {
            0xa9 => load!(a, imm!(), 2),
            0xa5 => load!(a, self.zp(), 3),
            0xb5 => load!(a, self.zpx(), 4),
            0xad => load!(a, self.fetch16(), 4),
            0xbd => load!(a, self.absx(true), 4),
            0xb9 => load!(a, self.absy(true), 4),
            0xa1 => load!(a, self.indx(), 6),
            0xb1 => load!(a, self.indy(true), 5),
            0xa2 => load!(x, imm!(), 2),
            0xa6 => load!(x, self.zp(), 3),
            0xb6 => load!(x, self.zpy(), 4),
            0xae => load!(x, self.fetch16(), 4),
            0xbe => load!(x, self.absy(true), 4),
            0xa0 => load!(y, imm!(), 2),
            0xa4 => load!(y, self.zp(), 3),
            0xb4 => load!(y, self.zpx(), 4),
            0xac => load!(y, self.fetch16(), 4),
            0xbc => load!(y, self.absx(true), 4),
            0x85 => store!(a, self.zp(), 3),
            0x95 => store!(a, self.zpx(), 4),
            0x8d => store!(a, self.fetch16(), 4),
            0x9d => store!(a, self.absx(false), 5),
            0x99 => store!(a, self.absy(false), 5),
            0x81 => store!(a, self.indx(), 6),
            0x91 => store!(a, self.indy(false), 6),
            0x86 => store!(x, self.zp(), 3),
            0x96 => store!(x, self.zpy(), 4),
            0x8e => store!(x, self.fetch16(), 4),
            0x84 => store!(y, self.zp(), 3),
            0x94 => store!(y, self.zpx(), 4),
            0x8c => store!(y, self.fetch16(), 4),
            0x69 => alu!(adc, imm!(), 2),
            0x65 => alu!(adc, self.zp(), 3),
            0x75 => alu!(adc, self.zpx(), 4),
            0x6d => alu!(adc, self.fetch16(), 4),
            0x7d => alu!(adc, self.absx(true), 4),
            0x79 => alu!(adc, self.absy(true), 4),
            0x61 => alu!(adc, self.indx(), 6),
            0x71 => alu!(adc, self.indy(true), 5),
            0xe9 => alu!(sbc, imm!(), 2),
            0xe5 => alu!(sbc, self.zp(), 3),
            0xf5 => alu!(sbc, self.zpx(), 4),
            0xed => alu!(sbc, self.fetch16(), 4),
            0xfd => alu!(sbc, self.absx(true), 4),
            0xf9 => alu!(sbc, self.absy(true), 4),
            0xe1 => alu!(sbc, self.indx(), 6),
            0xf1 => alu!(sbc, self.indy(true), 5),
            0x29 => alu!(and, imm!(), 2),
            0x25 => alu!(and, self.zp(), 3),
            0x35 => alu!(and, self.zpx(), 4),
            0x2d => alu!(and, self.fetch16(), 4),
            0x3d => alu!(and, self.absx(true), 4),
            0x39 => alu!(and, self.absy(true), 4),
            0x21 => alu!(and, self.indx(), 6),
            0x31 => alu!(and, self.indy(true), 5),
            0x09 => alu!(ora, imm!(), 2),
            0x05 => alu!(ora, self.zp(), 3),
            0x15 => alu!(ora, self.zpx(), 4),
            0x0d => alu!(ora, self.fetch16(), 4),
            0x1d => alu!(ora, self.absx(true), 4),
            0x19 => alu!(ora, self.absy(true), 4),
            0x01 => alu!(ora, self.indx(), 6),
            0x11 => alu!(ora, self.indy(true), 5),
            0x49 => alu!(eor, imm!(), 2),
            0x45 => alu!(eor, self.zp(), 3),
            0x55 => alu!(eor, self.zpx(), 4),
            0x4d => alu!(eor, self.fetch16(), 4),
            0x5d => alu!(eor, self.absx(true), 4),
            0x59 => alu!(eor, self.absy(true), 4),
            0x41 => alu!(eor, self.indx(), 6),
            0x51 => alu!(eor, self.indy(true), 5),
            0xc9 => alu!(cmp, imm!(), 2),
            0xc5 => alu!(cmp, self.zp(), 3),
            0xd5 => alu!(cmp, self.zpx(), 4),
            0xcd => alu!(cmp, self.fetch16(), 4),
            0xdd => alu!(cmp, self.absx(true), 4),
            0xd9 => alu!(cmp, self.absy(true), 4),
            0xc1 => alu!(cmp, self.indx(), 6),
            0xd1 => alu!(cmp, self.indy(true), 5),
            0xe0 => alu!(cpx, imm!(), 2),
            0xe4 => alu!(cpx, self.zp(), 3),
            0xec => alu!(cpx, self.fetch16(), 4),
            0xc0 => alu!(cpy, imm!(), 2),
            0xc4 => alu!(cpy, self.zp(), 3),
            0xcc => alu!(cpy, self.fetch16(), 4),
            0x24 => alu!(bit, self.zp(), 3),
            0x2c => alu!(bit, self.fetch16(), 4),
            0x0a => {
                self.a = self.asl(self.a);
                self.tick(2);
            }
            0x06 => rmw!(asl, self.zp(), 5),
            0x16 => rmw!(asl, self.zpx(), 6),
            0x0e => rmw!(asl, self.fetch16(), 6),
            0x1e => rmw!(asl, self.absx(false), 7),
            0x4a => {
                self.a = self.lsr(self.a);
                self.tick(2);
            }
            0x46 => rmw!(lsr, self.zp(), 5),
            0x56 => rmw!(lsr, self.zpx(), 6),
            0x4e => rmw!(lsr, self.fetch16(), 6),
            0x5e => rmw!(lsr, self.absx(false), 7),
            0x2a => {
                self.a = self.rol(self.a);
                self.tick(2);
            }
            0x26 => rmw!(rol, self.zp(), 5),
            0x36 => rmw!(rol, self.zpx(), 6),
            0x2e => rmw!(rol, self.fetch16(), 6),
            0x3e => rmw!(rol, self.absx(false), 7),
            0x6a => {
                self.a = self.ror(self.a);
                self.tick(2);
            }
            0x66 => rmw!(ror, self.zp(), 5),
            0x76 => rmw!(ror, self.zpx(), 6),
            0x6e => rmw!(ror, self.fetch16(), 6),
            0x7e => rmw!(ror, self.absx(false), 7),
            0xe6 => rmw!(inc, self.zp(), 5),
            0xf6 => rmw!(inc, self.zpx(), 6),
            0xee => rmw!(inc, self.fetch16(), 6),
            0xfe => rmw!(inc, self.absx(false), 7),
            0xc6 => rmw!(dec, self.zp(), 5),
            0xd6 => rmw!(dec, self.zpx(), 6),
            0xce => rmw!(dec, self.fetch16(), 6),
            0xde => rmw!(dec, self.absx(false), 7),
            0xe8 => {
                self.x = self.x.wrapping_add(1);
                self.zn(self.x);
                self.tick(2);
            }
            0xc8 => {
                self.y = self.y.wrapping_add(1);
                self.zn(self.y);
                self.tick(2);
            }
            0xca => {
                self.x = self.x.wrapping_sub(1);
                self.zn(self.x);
                self.tick(2);
            }
            0x88 => {
                self.y = self.y.wrapping_sub(1);
                self.zn(self.y);
                self.tick(2);
            }
            0xaa => {
                self.x = self.a;
                self.zn(self.x);
                self.tick(2);
            }
            0xa8 => {
                self.y = self.a;
                self.zn(self.y);
                self.tick(2);
            }
            0x8a => {
                self.a = self.x;
                self.zn(self.a);
                self.tick(2);
            }
            0x98 => {
                self.a = self.y;
                self.zn(self.a);
                self.tick(2);
            }
            0xba => {
                self.x = self.sp;
                self.zn(self.x);
                self.tick(2);
            }
            0x9a => {
                self.sp = self.x;
                self.tick(2);
            }
            0x48 => {
                self.push(self.a);
                self.tick(3);
            }
            0x68 => {
                self.a = self.pull();
                self.zn(self.a);
                self.tick(4);
            }
            0x08 => {
                self.push(self.p | B | U);
                self.tick(3);
            }
            0x28 => {
                self.p = (self.pull() & !B) | U;
                delayed_i = true;
                self.tick(4);
            }
            0x4c => {
                self.pc = self.fetch16();
                self.tick(3);
            }
            0x6c => {
                let ptr = self.fetch16();
                let hi = (ptr & 0xff00) | (ptr.wrapping_add(1) & 0x00ff);
                self.pc = u16::from(self.read(ptr)) | (u16::from(self.read(hi)) << 8);
                self.tick(5);
            }
            0x20 => {
                let target = self.fetch16();
                let ret = self.pc.wrapping_sub(1);
                self.push((ret >> 8) as u8);
                self.push(ret as u8);
                self.pc = target;
                self.tick(6);
            }
            0x60 => {
                let lo = self.pull();
                self.pc = (u16::from(lo) | (u16::from(self.pull()) << 8)).wrapping_add(1);
                self.tick(6);
            }
            0x40 => {
                self.p = (self.pull() & !B) | U;
                let lo = self.pull();
                self.pc = u16::from(lo) | (u16::from(self.pull()) << 8);
                self.tick(6);
            }
            0x00 => {
                self.pc = self.pc.wrapping_add(1);
                self.push((self.pc >> 8) as u8);
                self.push(self.pc as u8);
                self.push(self.p | B | U);
                self.p |= I;
                self.pc = u16::from(self.prg(0xfffe)) | (u16::from(self.prg(0xffff)) << 8);
                self.tick(7);
            }
            0x10 => {
                self.tick(2);
                self.branch(self.p & N == 0)
            }
            0x30 => {
                self.tick(2);
                self.branch(self.p & N != 0)
            }
            0x50 => {
                self.tick(2);
                self.branch(self.p & V == 0)
            }
            0x70 => {
                self.tick(2);
                self.branch(self.p & V != 0)
            }
            0x90 => {
                self.tick(2);
                self.branch(self.p & C == 0)
            }
            0xb0 => {
                self.tick(2);
                self.branch(self.p & C != 0)
            }
            0xd0 => {
                self.tick(2);
                self.branch(self.p & Z == 0)
            }
            0xf0 => {
                self.tick(2);
                self.branch(self.p & Z != 0)
            }
            0x18 => {
                self.p &= !C;
                self.tick(2);
            }
            0x38 => {
                self.p |= C;
                self.tick(2);
            }
            0x58 => {
                self.p &= !I;
                delayed_i = true;
                self.tick(2);
            }
            0x78 => {
                self.p |= I;
                delayed_i = true;
                self.tick(2);
            }
            0xb8 => {
                self.p &= !V;
                self.tick(2);
            }
            0xd8 => {
                self.p &= !D;
                self.tick(2);
            }
            0xf8 => {
                self.p |= D;
                self.tick(2);
            }
            0xea => self.tick(2),
            _ => {
                self.note_unsupported("opcode", u16::from(op));
                self.tick(2);
            }
        }
        // CLI, SEI and PLP take effect on the interrupt poll one instruction later.
        self.poll_i = if delayed_i { i_before } else { self.p & I != 0 };
    }

    #[inline(always)]
    fn sbc(&mut self, val: u8) {
        self.adc(!val);
    }
    #[inline(always)]
    fn and(&mut self, val: u8) {
        self.a &= val;
        self.zn(self.a);
    }
    #[inline(always)]
    fn ora(&mut self, val: u8) {
        self.a |= val;
        self.zn(self.a);
    }
    #[inline(always)]
    fn eor(&mut self, val: u8) {
        self.a ^= val;
        self.zn(self.a);
    }
    #[inline(always)]
    fn cmp(&mut self, val: u8) {
        self.compare(self.a, val);
    }
    #[inline(always)]
    fn cpx(&mut self, val: u8) {
        self.compare(self.x, val);
    }
    #[inline(always)]
    fn cpy(&mut self, val: u8) {
        self.compare(self.y, val);
    }
    #[inline(always)]
    fn bit(&mut self, val: u8) {
        self.p = (self.p & !(Z | V | N)) | (val & (V | N)) | if self.a & val == 0 { Z } else { 0 };
    }
}
