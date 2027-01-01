// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

//! With the model itself, which isn't in the repository: `PM_VOICE_CHECK_MODEL=<the .onnx file>`. Without it
//! there is nothing to do here.

use pm_voiceprint::{Ear, SAMPLE_RATE};

/// A hum with the overtones of a voice that is so high, whose vowel changes three times a second.
fn voice(pitch: f32, seconds: f32) -> Vec<f32> {
    (0..(seconds * SAMPLE_RATE as f32) as usize)
        .map(|at| {
            let t = at as f32 / SAMPLE_RATE as f32;
            let vowel = 500.0 + 300.0 * (t * 3.0 * std::f32::consts::TAU).sin();
            let tones = (1..30).map(|tone| {
                let high = pitch * tone as f32;
                let loud = 1.0 / (1.0 + ((high - vowel) / 200.0).powi(2));
                loud * (std::f32::consts::TAU * high * t).sin()
            });
            0.1 * tones.sum::<f32>()
        })
        .collect()
}

#[test]
fn the_same_voice_is_alike_and_another_isnt() {
    let Some(file) = std::env::var_os("PM_VOICE_CHECK_MODEL") else {
        return;
    };
    let ear = Ear::open(std::fs::read(file).unwrap()).unwrap();
    let print = |sound: &[f32]| ear.print(sound).unwrap().unwrap();
    let low = print(&voice(100.0, 4.0));
    let same = low.alike(&print(&voice(100.0, 6.0)));
    let other = low.alike(&print(&voice(230.0, 4.0)));
    assert!(same > 0.8 && other < same - 0.2, "{same} and {other}");
    assert!(ear.print(&[]).unwrap().is_none());
}

#[test]
fn a_file_that_is_no_model_is_refused() {
    assert!(Ear::open(b"not a model".to_vec()).is_err());
}
