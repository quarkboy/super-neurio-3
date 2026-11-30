//! Approximate SMB3 timing on speculative forks only. The ROM still executes its
//! own raster and NMI handlers. Live execution and saved states use the usual clock.
use std::cell::Cell;
use std::sync::LazyLock;
use std::sync::atomic::{AtomicU64, Ordering};
use tetanes_core::{bus::Bus, control_deck::ControlDeck, mapper::Mapper};

static ENABLED: LazyLock<bool> =
    LazyLock::new(|| std::env::var("NES_PREDICTION_VBLANK_SKIP").as_deref() == Ok("1"));
static SKIPPED: AtomicU64 = AtomicU64::new(0);
static EVENT_PPU: LazyLock<Option<String>> =
    LazyLock::new(|| std::env::var("NES_PREDICTION_EVENT_PPU").ok());
static SKIPPED_DOTS: AtomicU64 = AtomicU64::new(0);

pub(crate) fn dots_skipped() -> u64 {
    SKIPPED_DOTS.load(Ordering::Relaxed)
}

pub(crate) fn scanlines_skipped() -> u64 {
    SKIPPED.load(Ordering::Relaxed)
}

fn idle_lines(b: &Bus) -> u16 {
    let pc = b.cpu.pc;
    // US PRG1 GraphicsBuf_Prep_And_WaitVSync and its bank-24 counterpart.
    // Stay in visible scanlines and let the core cross the frame boundary.
    if !matches!(pc, 0x96fb | 0xa81c)
        || b.wram[0x10] & 0x80 != 0
        || b.ppu.scanline >= 220
        || !b.ppu.ctrl_nmi_enabled
        || !b.ppu.skip_rendering
        || b.ppu.vblank_scanline != 241
    {
        return 0;
    }
    // Banked code. Check the actual LDA $10 / BPL -4 instructions.
    if [b.peek(pc), b.peek(pc + 1), b.peek(pc + 2), b.peek(pc + 3)] != [0xa5, 0x10, 0x10, 0xfc] {
        return 0;
    }
    let Mapper::Txrom(board) = &b.mapper else {
        return 0;
    };
    if board.mapper_num != 4 || board.mmc3.irq_pending {
        return 0;
    }
    let mut lines = 238 - b.ppu.scanline;
    if board.mmc3.irq_enabled && b.ppu.mask_rendering_enabled {
        if board.mmc3.irq_reload {
            return 0;
        }
        // Approximate one qualified MMC3 A12 edge per rendered line. Leave
        // a margin so the last edges and IRQ delivery execute in the core.
        lines = lines.min(u16::from(board.mmc3.irq_counter.saturating_sub(4)));
    }
    // At NTSC timing 18 scanlines span 341 whole six-cycle polling loops.
    // The shortened interval preserves CPU/PPU phase and CPU-cycle parity.
    lines / 18 * 18
}

pub(crate) fn clock_frame(deck: &mut ControlDeck) -> Result<(), String> {
    if !*ENABLED {
        let _ = deck.clock_frame().map_err(|e| e.to_string())?;
        return Ok(());
    }
    let frame = deck.frame_number();
    let b = deck.bus_mut();
    b.ppu.prediction_clock = matches!(EVENT_PPU.as_deref(), Some("1" | "deferred"))
        && b.ppu.skip_rendering
        && b.ppu.prerender_scanline == 261
        && b.ppu.clock_divider == 4
        && matches!(&b.mapper, Mapper::Txrom(board) if board.mapper_num == 4);
    b.ppu.prediction_defer_sync =
        b.ppu.prediction_clock && EVENT_PPU.as_deref() == Some("deferred");
    let event_ppu = b.ppu.prediction_clock;
    let before = b.ppu.prediction_skipped_dots;
    let skip = Cell::new(0);
    while deck.frame_number() == frame {
        skip.set(0);
        let _ = deck
            .clock_frame_until(|b| {
                let lines = idle_lines(b);
                skip.set(lines);
                lines != 0
            })
            .map_err(|e| e.to_string())?;
        let lines = skip.get();
        if lines != 0 {
            let b = deck.bus_mut();
            // Compress elapsed hardware time, including APU time. Both ends
            // are ordinary visible lines. The unskipped tail still renders
            // the mapper edges, vertical blank, and CPU interrupt entry.
            b.ppu.scanline += lines;
            if let Mapper::Txrom(board) = &mut b.mapper
                && board.mmc3.irq_enabled
                && b.ppu.mask_rendering_enabled
            {
                board.mmc3.irq_counter -= lines as u8;
            }
            SKIPPED.fetch_add(u64::from(lines), Ordering::Relaxed);
        }
    }
    if event_ppu {
        SKIPPED_DOTS.fetch_add(
            deck.bus().ppu.prediction_skipped_dots - before,
            Ordering::Relaxed,
        );
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::Bus;

    #[test]
    fn prediction_clock_batches_ram_cycles_and_flushes_before_register_writes() {
        let mut bus = Bus::default();
        bus.ppu.prediction_clock = true;
        bus.ppu.prediction_defer_sync = true;
        bus.ppu.is_visible_scanline = true;
        bus.ppu.scanline = 100;
        bus.ppu.cycle = 32;
        bus.ppu.mask_rendering_enabled = true;
        bus.ppu.oamdata[0] = 240;
        // The cached reference catches up at both halves of each CPU cycle.
        let mut eager = bus.clone();
        eager.ppu.prediction_defer_sync = false;
        for _ in 0..20 {
            assert_eq!(bus.read(0), eager.read(0));
        }
        assert!(bus.ppu.master_clock + 100 < eager.ppu.master_clock);
        // A mirrored PPUCTRL write changes the background pattern table and
        // ends the eligible interval. All elapsed dots use the old selection.
        for b in [&mut bus, &mut eager] {
            b.write(0x2008, 0x10);
        }
        assert_eq!(bus.ppu.master_clock, eager.ppu.master_clock);
        assert_eq!(bus.ppu.scroll.addr(), eager.ppu.scroll.addr());
        assert_eq!(
            bus.ppu.prediction_skipped_dots,
            eager.ppu.prediction_skipped_dots
        );
        // Restore the quiet interval, cross dot 256 and reach the next line.
        for b in [&mut bus, &mut eager] {
            b.write(0x2000, 0);
        }
        for _ in 0..90 {
            assert_eq!(bus.read(0), eager.read(0));
        }
        for b in [&mut bus, &mut eager] {
            b.clock_sync();
        }
        assert_eq!(
            (bus.ppu.scanline, bus.ppu.cycle),
            (eager.ppu.scanline, eager.ppu.cycle)
        );
        assert_eq!(bus.ppu.scroll.addr(), eager.ppu.scroll.addr());
        assert_eq!(
            bus.ppu.prediction_skipped_dots,
            eager.ppu.prediction_skipped_dots
        );
    }

    #[test]
    fn sprite_selection_tracks_oam_writes_and_height_on_prediction_forks() {
        fn write(bus: &mut Bus, address: u8, value: u8) {
            bus.ppu.mask_rendering_enabled = false;
            bus.ppu.oamaddr = address;
            bus.ppu.write_oamdata(value);
        }

        fn evaluate(bus: &mut Bus, line: u16, indices: &[u8], overflow: bool) {
            let p = &mut bus.ppu;
            p.prediction_clock = true;
            p.is_visible_scanline = true;
            p.scanline = line;
            p.cycle = 255;
            p.mask_rendering_enabled = true;
            p.status_spr_overflow = false;
            let time = p.master_clock + 4;
            bus.ppu_clock_to(time);
            let p = &bus.ppu;
            assert_eq!(usize::from(p.spr_count), indices.len());
            assert_eq!(p.status_spr_overflow, overflow);
            for (dest, &index) in indices.iter().enumerate() {
                let start = usize::from(index) * 4;
                assert_eq!(
                    p.secondary_oamdata[dest * 4..dest * 4 + 4],
                    p.oamdata[start..start + 4]
                );
            }
            assert!(
                p.secondary_oamdata
                    .iter()
                    .skip(indices.len() * 4)
                    .all(|&v| v == 0xff),
                "unused entries on scanline {line}"
            );
        }

        let mut bus = Bus::default();
        for i in 0..64 {
            write(
                &mut bus,
                i * 4,
                if (1..=9).contains(&i) { 100 } else { 255 },
            );
            write(&mut bus, i * 4 + 1, i);
        }
        evaluate(&mut bus, 107, &[1, 2, 3, 4, 5, 6, 7, 8], true);
        evaluate(&mut bus, 108, &[], false);
        write(&mut bus, 4, 200);
        write(&mut bus, 8 + 3, 17);
        evaluate(&mut bus, 107, &[2, 3, 4, 5, 6, 7, 8, 9], false);
        let mut fork = bus.clone();
        fork.write_ctrl(0x20); // 16-pixel sprites
        evaluate(&mut fork, 115, &[2, 3, 4, 5, 6, 7, 8, 9], false);
        write(&mut fork, 8, 230);
        evaluate(&mut fork, 239, &[2], false);
        evaluate(&mut bus, 115, &[], false);
    }
}
