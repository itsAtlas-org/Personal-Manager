// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

//! Whatever a microphone gives, as the sound the speech engine takes: one channel, 16,000 samples a second.
//!
//! A band-limited conversion with a table of filters worked out once: what lies above 8 kHz is taken out
//! first, because it would otherwise come back as a noise among the words. Positions are whole numbers, so
//! an hour of sound is an hour long.

use super::SAMPLE_RATE;

/// How many zero crossings of the filter lie on each side of a sample. More is sharper and slower.
const CROSSINGS: f64 = 16.0;
/// How much of the band below the limit is kept.
const ROLL_OFF: f64 = 0.92;

pub struct Resampler {
    channels: usize,
    /// Input samples for each `per` output samples, in lowest terms.
    from: u64,
    per: u64,
    /// One filter for each place an output sample can have between two input samples.
    filters: Vec<Vec<f32>>,
    /// How many input samples a filter reaches back, and ahead.
    reach: usize,
    /// The input that is still needed, one channel; the first is number `first`.
    held: Vec<f32>,
    first: u64,
    /// The next output sample.
    next: u64,
}

impl Resampler {
    pub fn new(rate: u32, channels: u16) -> Self {
        Self::to(rate, SAMPLE_RATE as u32, channels)
    }

    /// The same, for somebody who takes another number of samples a second.
    pub fn to(rate: u32, out: u32, channels: u16) -> Self {
        let (rate, out) = (u64::from(rate.max(1)), u64::from(out));
        let divisor = gcd(rate, out);
        let (from, per) = (rate / divisor, out / divisor);
        let band = (out as f64 / rate as f64).min(1.0) * ROLL_OFF;
        let reach = (CROSSINGS / band).ceil() as usize;
        let filters = if from == per {
            Vec::new()
        } else {
            (0..per)
                .map(|place| filter(place as f64 / per as f64, band, reach))
                .collect()
        };
        Self {
            channels: usize::from(channels.max(1)),
            from,
            per,
            filters,
            reach,
            // So that the first sample has something before it.
            held: vec![0.0; reach],
            first: 0,
            next: 0,
        }
    }

    /// Take in what the microphone gave, all channels in turn, and add what comes of it to `out`.
    pub fn take(&mut self, sound: impl Iterator<Item = f32>, out: &mut Vec<i16>) {
        let mut sum = 0.0;
        let mut seen = 0;
        for sample in sound {
            sum += sample;
            seen += 1;
            if seen == self.channels {
                self.held.push(sum / self.channels as f32);
                (sum, seen) = (0.0, 0);
            }
        }
        if self.filters.is_empty() {
            out.extend(self.held.drain(self.reach..).map(whole));
            return;
        }
        loop {
            let at = self.next * self.from;
            let begin = (at / self.per - self.first) as usize;
            let Some(under) = self.held.get(begin..begin + 2 * self.reach + 1) else {
                break;
            };
            let filter = &self.filters[(at % self.per) as usize];
            out.push(whole(under.iter().zip(filter).map(|(s, f)| s * f).sum()));
            self.next += 1;
        }
        let done = (self.next * self.from / self.per - self.first) as usize;
        self.held.drain(..done.min(self.held.len()));
        self.first += done as u64;
    }
}

/// The weights for an output sample that lies `place` after an input sample, from `reach` before it to
/// `reach` after it.
fn filter(place: f64, band: f64, reach: usize) -> Vec<f32> {
    use std::f64::consts::PI;
    let width = reach as f64 + 1.0;
    let mut weights: Vec<f64> = (0..=2 * reach)
        .map(|i| {
            let x = i as f64 - reach as f64 - place;
            let wave = if x.abs() < 1e-9 {
                1.0
            } else {
                (PI * x * band).sin() / (PI * x * band)
            };
            // Blackman's window, which falls to nothing at both ends.
            let w = PI * x / width;
            wave * (0.42 + 0.5 * w.cos() + 0.08 * (2.0 * w).cos()).max(0.0)
        })
        .collect();
    let sum: f64 = weights.iter().sum();
    weights.iter_mut().for_each(|w| *w /= sum);
    weights.into_iter().map(|w| w as f32).collect()
}

fn whole(sample: f32) -> i16 {
    (sample * 32_768.0).round().clamp(-32_768.0, 32_767.0) as i16
}

fn gcd(a: u64, b: u64) -> u64 {
    if b == 0 {
        a
    } else {
        gcd(b, a % b)
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn tone(hertz: f64, rate: u32, seconds: f64) -> Vec<f32> {
        (0..(f64::from(rate) * seconds) as usize)
            .map(|i| {
                (0.5 * (std::f64::consts::TAU * hertz * i as f64 / f64::from(rate)).sin()) as f32
            })
            .collect()
    }

    fn converted(sound: &[f32], rate: u32, channels: u16, piece: usize) -> Vec<i16> {
        let mut to = Resampler::new(rate, channels);
        let mut out = Vec::new();
        for part in sound.chunks(piece) {
            to.take(part.iter().copied(), &mut out);
        }
        out
    }

    #[test]
    fn speech_comes_through_as_it_was() {
        for rate in [
            8_000, 16_000, 22_050, 32_000, 44_100, 48_000, 96_000, 192_000,
        ] {
            let got = converted(&tone(700.0, rate, 1.0), rate, 1, 480);
            assert!(
                (15_900..=16_000).contains(&got.len()),
                "{rate}: {}",
                got.len()
            );
            let want = tone(700.0, 16_000, 1.0);
            // The very beginning has silence before it, so it isn't the tone yet.
            for (i, (got, want)) in got.iter().zip(&want).enumerate().skip(400) {
                let off = (f32::from(*got) / 32_768.0 - want).abs();
                assert!(off < 0.003, "{rate} Hz, sample {i}: {got} for {want}");
            }
        }
    }

    #[test]
    fn what_the_engine_cannot_hear_does_not_come_back_as_noise() {
        for (hertz, rate) in [(12_000.0, 48_000), (9_500.0, 44_100), (30_000.0, 96_000)] {
            let got = converted(&tone(hertz, rate, 0.5), rate, 1, 1_000);
            let loudest = got.iter().skip(200).map(|s| s.abs()).max().unwrap();
            assert!(loudest < 60, "{hertz} Hz at {rate}: {loudest}");
        }
    }

    #[test]
    fn it_makes_no_difference_how_the_sound_is_cut() {
        let sound = tone(300.0, 44_100, 0.3);
        let whole = converted(&sound, 44_100, 1, sound.len());
        for piece in [1, 7, 441, 5_000] {
            assert_eq!(converted(&sound, 44_100, 1, piece), whole, "{piece}");
        }
    }

    #[test]
    fn channels_become_one() {
        let one = tone(300.0, 48_000, 0.1);
        let two: Vec<f32> = one.iter().flat_map(|s| [*s, *s]).collect();
        assert_eq!(
            converted(&two, 48_000, 2, 960),
            converted(&one, 48_000, 1, 480)
        );
    }

    #[test]
    fn too_loud_is_as_loud_as_can_be() {
        assert_eq!(whole(3.0), i16::MAX);
        assert_eq!(whole(-3.0), i16::MIN);
        assert_eq!(whole(f32::NAN), 0);
    }

    /// A minute at 44.1 kHz is a minute, however many pieces it came in.
    #[test]
    fn a_long_recording_does_not_drift() {
        let mut to = Resampler::new(44_100, 1);
        let mut got = 0;
        let mut out = Vec::new();
        for _ in 0..60 {
            to.take(std::iter::repeat_n(0.0, 44_100), &mut out);
            got += out.len();
            out.clear();
        }
        assert!((60 * 16_000 - got) < 50, "{got}");
    }
}
