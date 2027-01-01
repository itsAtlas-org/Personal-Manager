// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

//! What a person said after they had read the sentences, on ordinary days. A voice isn't the same in the morning,
//! with a cold or into another microphone, and six sentences that were read one after the other know nothing of
//! that.

use std::cmp::Ordering;

use crate::ear::{Print, NUMBERS};

/// How many of them are kept of each kind of device. The newest: a voice changes over the years.
pub const KEPT: usize = 30;
/// And no more than so many of one day, or one long talk would be all there is.
pub const A_DAY: usize = 3;
/// In bytes, as it is kept.
pub(crate) const BYTES: usize = 4 + 1 + NUMBERS * 4;

/// What it was said to. Each has microphones of its own, so one may not push out what the other has.
#[derive(Clone, Copy, Debug, PartialEq, Eq, PartialOrd, Ord)]
pub enum On {
    Computer,
    Phone,
}

#[derive(Clone, Debug, PartialEq)]
pub(crate) struct Later {
    /// Days since 1970.
    pub day: u32,
    pub on: On,
    pub print: Print,
}

impl Later {
    /// The newest first, and the same on every device.
    fn order(&self, other: &Self) -> Ordering {
        let numbers = self.print.numbers().iter().zip(other.print.numbers());
        (other.day, other.on)
            .cmp(&(self.day, self.on))
            .then_with(|| {
                let mut differ = numbers.map(|(a, b)| b.total_cmp(a));
                differ.find(|o| o.is_ne()).unwrap_or(Ordering::Equal)
            })
    }

    pub fn write(&self, bytes: &mut Vec<u8>) {
        bytes.extend_from_slice(&self.day.to_le_bytes());
        bytes.push(match self.on {
            On::Computer => 0,
            On::Phone => 1,
        });
        self.print.write(bytes);
    }

    pub fn read(bytes: &[u8; BYTES]) -> Option<Self> {
        let (day, rest) = bytes.split_first_chunk()?;
        let (on, print) = rest.split_first()?;
        Some(Self {
            day: u32::from_le_bytes(*day),
            on: match on {
                0 => On::Computer,
                1 => On::Phone,
                _ => return None,
            },
            print: Print::read(print.try_into().ok()?)?,
        })
    }
}

/// Put them in order, each once, and let go of the oldest.
pub(crate) fn tidy(all: &mut Vec<Later>) {
    all.sort_by(Later::order);
    all.dedup();
    let (mut computer, mut phone) = (0, 0);
    all.retain(|one| {
        let so_many = match one.on {
            On::Computer => &mut computer,
            On::Phone => &mut phone,
        };
        *so_many += 1;
        *so_many <= KEPT
    });
}
