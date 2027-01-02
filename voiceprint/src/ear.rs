// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

//! The model, and what it makes of a voice.

use std::fmt;

use rten::Model;
use rten_tensor::prelude::*;
use rten_tensor::NdTensor;
use zeroize::{Zeroize, ZeroizeOnDrop, Zeroizing};

use crate::sound::{bands, BANDS};
use crate::speech::Speech;
use crate::SAMPLE_RATE;

/// How many numbers a voice comes to.
pub const NUMBERS: usize = 192;

/// More speech than this says no more about a voice, and takes longer.
const ENOUGH: usize = 30 * SAMPLE_RATE;

/// A voice in numbers. Two of the same person point the same way, whatever was said.
///
/// Nobody can hear them, but a voice can be imitated from them, so they are treated like a recording: wiped
/// from the memory when they are dropped, and never printed.
#[derive(Clone, PartialEq, Zeroize, ZeroizeOnDrop)]
pub struct Print([f32; NUMBERS]);

impl Print {
    /// `None` when they point nowhere: silence, or a file that is damaged.
    pub fn new(mut numbers: [f32; NUMBERS]) -> Option<Self> {
        let length = numbers.iter().map(|n| n * n).sum::<f32>().sqrt();
        if !length.is_normal() {
            numbers.zeroize();
            return None;
        }
        numbers.iter_mut().for_each(|n| *n /= length);
        Some(Self(numbers))
    }

    pub fn numbers(&self) -> &[f32; NUMBERS] {
        &self.0
    }

    /// From about 0 for two strangers to 1 for the same sound.
    pub fn alike(&self, other: &Self) -> f32 {
        self.0.iter().zip(&other.0).map(|(a, b)| a * b).sum()
    }

    /// What `all` have in common.
    pub fn middle<'a>(all: impl IntoIterator<Item = &'a Self>) -> Option<Self> {
        let mut sum = [0.0; NUMBERS];
        for one in all {
            sum.iter_mut().zip(&one.0).for_each(|(sum, n)| *sum += n);
        }
        Self::new(sum)
    }
}

impl fmt::Debug for Print {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        f.write_str("Print(…)")
    }
}

/// The model couldn't be read, or couldn't make anything of a sound.
#[derive(Debug)]
pub struct Broken(String);

impl fmt::Display for Broken {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        write!(f, "the voice model didn't work: {}", self.0)
    }
}

impl std::error::Error for Broken {}

/// The model, in the memory.
pub struct Ear(Model);

impl Ear {
    /// `model` is the whole file. The caller has checked that it is the right one.
    pub fn open(model: Vec<u8>) -> Result<Self, Broken> {
        Model::load(model)
            .map(Self)
            .map_err(|e| Broken(e.to_string()))
    }

    /// The voice in a recording, and for how many seconds it speaks there. `None` when nobody does.
    pub fn voice(&self, recording: &[f32]) -> Result<Option<(Print, f32)>, Broken> {
        let speech = Speech::find(recording);
        let mut words = Zeroizing::new(speech.joined(recording));
        words.truncate(ENOUGH);
        Ok(self.print(&words)?.map(|print| (print, speech.seconds())))
    }

    /// What the model makes of a sound that is speech from its beginning to its end. `None` when there is too
    /// little of it.
    pub fn print(&self, sound: &[f32]) -> Result<Option<Print>, Broken> {
        let mut bands = bands(sound);
        let frames = bands.len() / BANDS;
        if frames < 2 {
            return Ok(None);
        }
        let heard = NdTensor::from_data([1, frames, BANDS], std::mem::take(&mut bands));
        let numbers = self.0.run_one(heard.view().into(), None);
        heard.into_data().zeroize();
        let numbers: NdTensor<f32, 2> = numbers
            .map_err(|e| Broken(e.to_string()))?
            .try_into()
            .map_err(|_| Broken("it gave something else than numbers".into()))?;
        let mut numbers = numbers.into_data();
        let print = <[f32; NUMBERS]>::try_from(&numbers[..]).map(Print::new);
        numbers.zeroize();
        print.map_err(|_| Broken(format!("it gave {} numbers", numbers.len())))
    }
}
