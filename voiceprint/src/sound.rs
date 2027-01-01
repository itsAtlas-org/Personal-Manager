// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

//! What the model takes instead of sound: how loud each of 80 bands of pitch is, a hundred times a second.
//! These are the "filter banks" of the speech toolkit Kaldi, in the shape the model was trained on, so every
//! number here is given by the model and none is a choice.

use std::f32::consts::PI;
use std::sync::OnceLock;

/// Bands of pitch in each frame.
pub const BANDS: usize = 80;

/// A frame is 25 ms long, and one begins every 10 ms.
const FRAME: usize = 400;
const STEP: usize = 160;
/// The next power of two, for the Fourier transform.
const PADDED: usize = 512;
const HALF: usize = PADDED / 2;
const LOWEST: f32 = 20.0;
const HIGHEST: f32 = 7_600.0;

/// How many frames this much sound gives.
pub fn frames(samples: usize) -> usize {
    (samples + STEP / 2) / STEP
}

/// The frames one after another, each of [`BANDS`] numbers, with the average of each band taken away. That
/// takes out most of what a microphone and a room do to every sound alike.
pub fn bands(sound: &[f32]) -> Vec<f32> {
    let count = frames(sound.len());
    let mut out = Vec::with_capacity(count * BANDS);
    if sound.is_empty() {
        return out;
    }
    let tables = tables();
    let (mut re, mut im) = ([0.0; PADDED], [0.0; PADDED]);
    for frame in 0..count {
        let first = (STEP * frame + STEP / 2) as isize - (FRAME / 2) as isize;
        re[FRAME..].fill(0.0);
        im.fill(0.0);
        for (at, sample) in re[..FRAME].iter_mut().enumerate() {
            *sample = sound[mirrored(first + at as isize, sound.len())];
        }
        let middle = re[..FRAME].iter().sum::<f32>() / FRAME as f32;
        re[..FRAME].iter_mut().for_each(|sample| *sample -= middle);
        for at in (1..FRAME).rev() {
            re[at] -= 0.97 * re[at - 1];
        }
        re[0] -= 0.97 * re[0];
        for (sample, weight) in re.iter_mut().zip(&tables.window) {
            *sample *= weight;
        }
        fourier(&mut re, &mut im, &tables.turns);
        for (from, weights) in &tables.bands {
            let energy: f32 = weights
                .iter()
                .enumerate()
                .map(|(at, weight)| weight * (re[from + at].powi(2) + im[from + at].powi(2)))
                .sum();
            out.push(energy.max(f32::EPSILON).ln());
        }
    }
    for band in 0..BANDS {
        let middle = out.iter().skip(band).step_by(BANDS).sum::<f32>() / count as f32;
        out.iter_mut()
            .skip(band)
            .step_by(BANDS)
            .for_each(|value| *value -= middle);
    }
    out
}

/// Sound that begins before the first sample or goes on after the last is the same sound backwards.
fn mirrored(at: isize, len: usize) -> usize {
    let len = len as isize;
    let round = at.rem_euclid(2 * len);
    (if round < len {
        round
    } else {
        2 * len - 1 - round
    }) as usize
}

struct Tables {
    window: [f32; FRAME],
    /// Cosine and sine for each step of the transform.
    turns: [(f32, f32); HALF],
    /// For each band: the first line of the spectrum it takes in, and the weight of that one and the next.
    bands: Vec<(usize, Vec<f32>)>,
}

fn tables() -> &'static Tables {
    static TABLES: OnceLock<Tables> = OnceLock::new();
    TABLES.get_or_init(|| {
        let mel = |pitch: f32| 1127.0 * (1.0 + pitch / 700.0).ln();
        let (low, high) = (mel(LOWEST), mel(HIGHEST));
        let width = (high - low) / (BANDS + 1) as f32;
        let bands = (0..BANDS)
            .map(|band| {
                let left = low + band as f32 * width;
                let (middle, right) = (left + width, left + 2.0 * width);
                let mut from = None;
                let mut weights = Vec::new();
                for line in 0..HALF {
                    let at = mel(crate::SAMPLE_RATE as f32 / PADDED as f32 * line as f32);
                    if at > left && at < right {
                        from.get_or_insert(line);
                        weights.push(if at <= middle {
                            (at - left) / (middle - left)
                        } else {
                            (right - at) / (right - middle)
                        });
                    }
                }
                (from.unwrap_or(0), weights)
            })
            .collect();
        Tables {
            window: std::array::from_fn(|at| {
                let turn = 2.0 * PI * at as f32 / (FRAME - 1) as f32;
                (0.5 - 0.5 * turn.cos()).powf(0.85)
            }),
            turns: std::array::from_fn(|at| {
                let (sin, cos) = (-2.0 * PI * at as f32 / PADDED as f32).sin_cos();
                (cos, sin)
            }),
            bands,
        }
    })
}

/// The Fourier transform, in place.
fn fourier(re: &mut [f32; PADDED], im: &mut [f32; PADDED], turns: &[(f32, f32); HALF]) {
    let mut other = 0;
    for at in 1..PADDED {
        let mut bit = PADDED >> 1;
        while other & bit != 0 {
            other ^= bit;
            bit >>= 1;
        }
        other |= bit;
        if at < other {
            re.swap(at, other);
            im.swap(at, other);
        }
    }
    let mut size = 2;
    while size <= PADDED {
        for start in (0..PADDED).step_by(size) {
            for at in 0..size / 2 {
                let (cos, sin) = turns[at * (PADDED / size)];
                let (a, b) = (start + at, start + at + size / 2);
                let (x, y) = (re[b] * cos - im[b] * sin, re[b] * sin + im[b] * cos);
                (re[b], im[b]) = (re[a] - x, im[a] - y);
                (re[a], im[a]) = (re[a] + x, im[a] + y);
            }
        }
        size *= 2;
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    /// The numbers are those of Kaldi's own code (kaldi-native-fbank 1.24) for the same sound: a tone that rises
    /// and a quieter one that doesn't.
    #[test]
    fn they_are_the_numbers_kaldi_gives() {
        let sound: Vec<f32> = (0..8_000)
            .map(|at| {
                let t = f64::from(at) / 16_000.0;
                let turn = std::f64::consts::TAU;
                let rising = (turn * (200.0 * t + 1_500.0 * t * t)).sin();
                (0.3 * rising + 0.1 * (turn * 3_000.0 * t).sin()) as f32
            })
            .collect();
        let bands = bands(&sound);
        assert_eq!(bands.len(), 50 * BANDS);
        for (frame, band, kaldi) in [
            (0, 0, 6.8938),
            (0, 40, 6.8372),
            (10, 20, 3.9362),
            (25, 40, -1.3777),
            (25, 60, -0.5185),
            (49, 10, 6.0745),
            (49, 79, 10.5859),
        ] {
            let ours = bands[frame * BANDS + band];
            assert!(
                (ours - kaldi).abs() < 0.02,
                "{frame}, {band}: {ours} and {kaldi}"
            );
        }
    }

    #[test]
    fn sound_too_short_for_a_frame_gives_what_there_is() {
        assert!(bands(&[]).is_empty());
        assert!(bands(&[0.1; 79]).is_empty());
        let one = bands(&[0.1; 100]);
        assert_eq!(one.len(), BANDS);
        assert!(one.iter().all(|value| value.is_finite()));
    }
}
