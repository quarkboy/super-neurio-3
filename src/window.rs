//! The host's own game window and sound, for running it by hand.
//!
//! The stream window is a web page and needs none of this, so a build without
//! the `window` feature leaves SDL out altogether and runs headless only.

#[cfg(feature = "window")]
mod imp {
    use sdl2::{
        audio::{AudioQueue, AudioSpecDesired},
        event::Event,
        pixels::PixelFormatEnum,
        render::{TextureCreator, WindowCanvas},
        video::WindowContext,
    };

    pub struct Window {
        canvas: WindowCanvas,
        creator: TextureCreator<WindowContext>,
        events: sdl2::EventPump,
        audio: AudioQueue<f32>,
    }

    impl Window {
        pub fn open() -> Result<Self, String> {
            let sdl = sdl2::init()?;
            let window = sdl
                .video()?
                .window("Neuro / Super Mario Bros. 3", 960, 720)
                .position_centered()
                .build()
                .map_err(|e| e.to_string())?;
            let canvas = window.into_canvas().build().map_err(|e| e.to_string())?;
            let creator = canvas.texture_creator();
            let events = sdl.event_pump()?;
            let desired = AudioSpecDesired { freq: Some(44100), channels: Some(1), samples: Some(1024) };
            let audio = sdl.audio()?.open_queue(None, &desired)?;
            audio.resume();
            Ok(Self { canvas, creator, events, audio })
        }

        pub fn sample_rate(&self) -> f32 {
            self.audio.spec().freq as f32
        }

        /// Draws one 256×240 RGBA frame.
        pub fn present(&mut self, pixels: &[u8]) -> Result<(), String> {
            let mut texture = self
                .creator
                .create_texture_streaming(PixelFormatEnum::RGBA32, 256, 240)
                .map_err(|e| e.to_string())?;
            texture.update(None, pixels, 256 * 4).map_err(|e| e.to_string())?;
            self.canvas.copy(&texture, None, None)?;
            self.canvas.present();
            Ok(())
        }

        pub fn closed(&mut self) -> bool {
            self.events.poll_iter().any(|e| matches!(e, Event::Quit { .. }))
        }

        pub fn queued_audio(&self) -> u32 {
            self.audio.size()
        }

        pub fn queue_audio(&self, samples: &[f32]) -> Result<(), String> {
            self.audio.queue_audio(samples)
        }
    }
}

#[cfg(not(feature = "window"))]
mod imp {
    pub struct Window;

    impl Window {
        pub fn open() -> Result<Self, String> {
            Err("This build has no game window. Run it with --batch or --headless, or build with the `window` feature.".into())
        }
        pub fn sample_rate(&self) -> f32 {
            44100.0
        }
        pub fn present(&mut self, _pixels: &[u8]) -> Result<(), String> {
            Ok(())
        }
        pub fn closed(&mut self) -> bool {
            false
        }
        pub fn queued_audio(&self) -> u32 {
            0
        }
        pub fn queue_audio(&self, _samples: &[f32]) -> Result<(), String> {
            Ok(())
        }
    }
}

pub use imp::Window;
