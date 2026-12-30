// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

//! On Windows an output can be opened for listening ("loopback"), which cpal does when it is asked for an
//! input stream of an output. While nothing plays, nothing comes.

use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::Arc;

use cpal::traits::{DeviceTrait, HostTrait};

use crate::speech::microphone::{self, Deaf, Sound};

pub struct Ear {
    _stream: cpal::Stream,
    /// The output it listens to, and whether that went away.
    of: Option<String>,
    lost: Arc<AtomicBool>,
}

impl Ear {
    pub fn open(give: impl Fn(&[i16]) + Send + 'static) -> Result<Self, String> {
        let output = output().ok_or("This computer has no loudspeakers or headphones.")?;
        let lost = Arc::new(AtomicBool::new(false));
        let gone = lost.clone();
        let heard = Arc::new(std::sync::Mutex::new(give));
        let give = move |sound: Sound| match sound {
            Sound::Piece(piece) => (heard.lock().unwrap())(&piece),
            Sound::Lost => gone.store(true, Ordering::Relaxed),
        };
        let config = output.default_output_config().map_err(|e| e.to_string())?;
        let stream = microphone::begin(&output, &config.config(), config.sample_format(), give);
        Ok(Self {
            _stream: stream.map_err(why)?,
            of: output.name().ok(),
            lost,
        })
    }

    pub fn is_right(&self) -> bool {
        !self.lost.load(Ordering::Relaxed)
            && output().and_then(|output| output.name().ok()) == self.of
    }
}

/// The output the system uses.
fn output() -> Option<cpal::Device> {
    cpal::default_host().default_output_device()
}

fn why(deaf: Deaf) -> String {
    match deaf {
        Deaf::Other(why) => why,
        Deaf::None => "The loudspeakers or headphones are gone.".into(),
        Deaf::NotAllowed => "Windows doesn't let PM listen to it.".into(),
    }
}
