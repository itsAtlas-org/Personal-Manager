// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

//! How the user wants to talk with the assistant: who reads its answers aloud, in which voice, how fast, and
//! how long PM waits before it takes a pause for the end of what they said. In `voice.json`, so for this
//! computer alone.

use std::collections::BTreeMap;

use serde::{Deserialize, Serialize};

use super::catalogue::{self, Sound, Voice};
use super::cloud::By;
use super::{Speech, Trouble};

/// How much faster or slower than the voice itself, with every way to read aloud.
pub const SPEEDS: std::ops::RangeInclusive<f32> = 0.7..=1.5;

/// A company's voice, as it is asked for and as the user knows it.
#[derive(Debug, Default, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", default)]
pub struct CloudVoice {
    pub model: String,
    pub voice: String,
    pub name: String,
    /// What a thousand letters cost, in dollars, when the company says so.
    pub usd_per_thousand: Option<f64>,
    /// The speeds the model takes, from and to.
    pub speeds: Option<(f32, f32)>,
}

/// How long a pause is the end of what somebody says.
#[derive(Debug, Default, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum Patience {
    Quick,
    #[default]
    Normal,
    /// For somebody who thinks while they speak.
    Patient,
}

impl Patience {
    /// In seconds.
    pub fn pause(self) -> f64 {
        match self {
            Self::Quick => 0.7,
            Self::Normal => 1.1,
            Self::Patient => 2.0,
        }
    }

    fn as_str(self) -> &'static str {
        match self {
            Self::Quick => "quick",
            Self::Normal => "normal",
            Self::Patient => "patient",
        }
    }

    /// A word this PM doesn't know doesn't lose the other settings.
    fn from_setting(word: Option<&str>) -> Self {
        [Self::Quick, Self::Patient]
            .into_iter()
            .find(|p| Some(p.as_str()) == word)
            .unwrap_or_default()
    }
}

/// As it is stored. Every field may be missing.
#[derive(Default, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", default)]
pub(super) struct AloudChoice {
    by: Option<String>,
    /// The sound of each model on this computer, by the model's id.
    sounds: BTreeMap<String, u32>,
    openrouter: Option<CloudVoice>,
    elevenlabs: Option<CloudVoice>,
    speed: Option<f32>,
    patience: Option<String>,
    headphones: bool,
}

/// What the page is shown.
#[derive(Debug, Clone, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct AloudView {
    pub by: By,
    /// The sound of each model on this computer, the first one where none was chosen.
    pub sounds: BTreeMap<String, u32>,
    pub openrouter: Option<CloudVoice>,
    pub elevenlabs: Option<CloudVoice>,
    pub speed: f32,
    pub patience: Patience,
    /// The user wears headphones, so PM may listen while it speaks.
    pub headphones: bool,
}

/// What the user changes, one or more at a time.
#[derive(Debug, Default, Deserialize)]
#[serde(rename_all = "camelCase", default, deny_unknown_fields)]
pub struct AloudChange {
    pub by: Option<By>,
    /// A model on this computer and its sound.
    pub sound: Option<(String, u32)>,
    pub openrouter: Option<CloudVoice>,
    pub elevenlabs: Option<CloudVoice>,
    pub speed: Option<f32>,
    pub patience: Option<Patience>,
    pub headphones: Option<bool>,
}

impl AloudView {
    fn of(choice: &AloudChoice) -> Self {
        // OpenAI has no voices that PM can use, and a word PM doesn't know is this computer: what the
        // assistant says never leaves by accident.
        let by = match By::from_setting(choice.by.as_deref()) {
            By::OpenRouter if choice.openrouter.is_some() => By::OpenRouter,
            By::ElevenLabs if choice.elevenlabs.is_some() => By::ElevenLabs,
            _ => By::Here,
        };
        let sound = |voice: &Voice| {
            let chosen = choice.sounds.get(&voice.id);
            let has = |id: &&u32| voice.sounds.iter().any(|s| s.id == **id);
            chosen.filter(has).copied().unwrap_or(voice.sounds[0].id)
        };
        Self {
            by,
            sounds: catalogue::voices()
                .iter()
                .map(|v| (v.id.clone(), sound(v)))
                .collect(),
            openrouter: choice.openrouter.clone(),
            elevenlabs: choice.elevenlabs.clone(),
            speed: choice.speed.filter(|s| SPEEDS.contains(s)).unwrap_or(1.0),
            patience: Patience::from_setting(choice.patience.as_deref()),
            headphones: choice.headphones,
        }
    }
}

impl AloudChoice {
    fn change(&mut self, change: AloudChange) -> Result<(), Trouble> {
        let unknown = || Trouble::Other("PM doesn't know that voice.".into());
        if let Some((model, id)) = change.sound {
            let voice = catalogue::voice(&model).ok_or_else(unknown)?;
            let has = |s: &Sound| s.id == id;
            voice
                .sounds
                .iter()
                .any(has)
                .then_some(())
                .ok_or_else(unknown)?;
            self.sounds.insert(model, id);
        }
        for (kept, new) in [
            (&mut self.openrouter, change.openrouter),
            (&mut self.elevenlabs, change.elevenlabs),
        ] {
            if let Some(new) = new {
                if new.voice.is_empty() || new.model.is_empty() {
                    return Err(unknown());
                }
                *kept = Some(new);
            }
        }
        if let Some(by) = change.by {
            let chosen = match by {
                By::Here => true,
                By::OpenRouter => self.openrouter.is_some(),
                By::ElevenLabs => self.elevenlabs.is_some(),
                By::OpenAi => false,
            };
            if !chosen {
                return Err(unknown());
            }
            self.by = Some(by.as_str().into());
        }
        if let Some(speed) = change.speed {
            self.speed = Some(speed.clamp(*SPEEDS.start(), *SPEEDS.end()));
        }
        if let Some(patience) = change.patience {
            self.patience = Some(patience.as_str().into());
        }
        if let Some(headphones) = change.headphones {
            self.headphones = headphones;
        }
        Ok(())
    }
}

impl Speech {
    pub fn aloud(&self) -> AloudView {
        AloudView::of(&self.settings().aloud)
    }

    /// All of it, or none where a part of it can't be.
    pub fn change_aloud(&self, change: AloudChange) -> Result<(), Trouble> {
        let mut aloud = self.settings().aloud;
        aloud.change(change)?;
        self.change_settings(|s| s.aloud = aloud)
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn stored(json: &str) -> AloudView {
        AloudView::of(&serde_json::from_str(json).unwrap())
    }

    fn of_openrouter() -> CloudVoice {
        CloudVoice {
            model: "a/b".into(),
            voice: "one".into(),
            ..CloudVoice::default()
        }
    }

    #[test]
    fn without_a_choice_it_is_this_computer_in_the_first_voice() {
        let view = stored("{}");
        assert_eq!((view.by, view.speed), (By::Here, 1.0));
        assert_eq!(view.patience, Patience::Normal);
        assert!(!view.headphones);
        for voice in catalogue::voices() {
            assert_eq!(view.sounds[&voice.id], voice.sounds[0].id);
        }
    }

    #[test]
    fn what_the_file_has_and_pm_does_not_know_stays_here() {
        let id = &catalogue::voices()[0].id;
        let odd = format!(
            r#"{{"by":"openai","speed":90,"patience":"endless","sounds":{{"{id}":4711}},"headphones":true}}"#
        );
        let view = stored(&odd);
        assert_eq!((view.by, view.speed), (By::Here, 1.0));
        assert_eq!(view.patience, Patience::Normal);
        assert_eq!(view.sounds[id], catalogue::voices()[0].sounds[0].id);
        assert!(view.headphones);
        // A company without a voice of it.
        assert_eq!(stored(r#"{"by":"openrouter"}"#).by, By::Here);
    }

    #[test]
    fn a_change_changes_what_it_names() {
        let mut choice = AloudChoice::default();
        let voice = &catalogue::voices()[0];
        let sound = voice.sounds.last().unwrap().id;
        let change: AloudChange = serde_json::from_value(serde_json::json!({
            "sound": [voice.id, sound], "speed": 9, "patience": "patient",
        }))
        .unwrap();
        choice.change(change).unwrap();
        let view = AloudView::of(&choice);
        assert_eq!(view.sounds[&voice.id], sound);
        assert_eq!(view.speed, 1.5);
        assert_eq!(view.patience, Patience::Patient);

        let to = |by| AloudChange {
            by: Some(by),
            ..AloudChange::default()
        };
        // A company only with a voice of it, which may come in the same change.
        assert!(choice.change(to(By::OpenRouter)).is_err());
        assert!(choice.change(to(By::OpenAi)).is_err());
        let both = AloudChange {
            openrouter: Some(of_openrouter()),
            ..to(By::OpenRouter)
        };
        choice.change(both).unwrap();
        assert_eq!(AloudView::of(&choice).by, By::OpenRouter);
        choice.change(to(By::Here)).unwrap();
        let view = AloudView::of(&choice);
        assert_eq!(
            (view.by, view.openrouter),
            (By::Here, Some(of_openrouter()))
        );

        let nobody = AloudChange {
            sound: Some((voice.id.clone(), 4711)),
            ..AloudChange::default()
        };
        assert!(choice.change(nobody).is_err());
    }

    #[test]
    fn it_is_kept_as_it_is_read() {
        let mut choice = AloudChoice::default();
        let all = AloudChange {
            by: Some(By::OpenRouter),
            openrouter: Some(CloudVoice {
                usd_per_thousand: Some(0.04),
                speeds: Some((0.7, 1.2)),
                ..of_openrouter()
            }),
            speed: Some(1.2),
            patience: Some(Patience::Quick),
            headphones: Some(true),
            ..AloudChange::default()
        };
        choice.change(all).unwrap();
        let text = serde_json::to_string(&choice).unwrap();
        assert_eq!(stored(&text), AloudView::of(&choice), "{text}");
    }
}
