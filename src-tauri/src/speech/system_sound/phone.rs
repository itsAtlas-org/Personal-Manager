// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

//! What a phone plays belongs to the app that plays it, so PM hears the microphone alone.

pub struct Ear;

impl Ear {
    pub fn open(_give: impl FnMut(&[i16]) + Send + 'static) -> Result<Self, String> {
        Err("A phone doesn't let PM hear what other apps play.".into())
    }

    pub fn is_right(&self) -> bool {
        true
    }
}
