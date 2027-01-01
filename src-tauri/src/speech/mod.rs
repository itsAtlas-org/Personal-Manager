// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

//! Speech to words (#1268), and words to speech: the speech engine on this computer, the models it can use,
//! the sessions that listen with it, and what reads aloud with it ([`reader`]). A company on the internet can
//! do either instead, once the user chooses one ([`cloud`], [`online_voice`]).
//!
//! The engine is a second Python worker ([`crate::sidecar_engine::SPEECH`]) in a virtual environment and
//! a sandbox of its own. **Nothing of it is here until the user asks for it**, and nothing starts it by
//! itself: launch only makes this struct. The words it returns are untrusted data, as any text is that
//! somebody else may have said.
//!
//! What the user chose is this computer's, in `voice.json`, not the vault's: whether a computer keeps up,
//! and whether it has the model, is about the computer.

pub mod aloud;
mod awake;
pub mod catalogue;
pub mod choice;
pub mod cloud;
pub mod dictation;
pub mod download;
pub(crate) mod line;
pub mod loudspeaker;
#[cfg(test)]
pub(crate) mod made_up;
pub mod microphone;
pub mod minutes;
pub mod online_voice;
pub mod pauses;
pub mod reader;
pub mod recorder;
pub mod recording;
mod resample;
pub mod speakers;
mod spoken;
mod spread;
pub mod system_sound;
mod tape;
pub mod tidy;
pub mod tone;
pub mod trial;
pub mod whose;

use std::collections::BTreeSet;
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicU64, Ordering};
use std::sync::{Arc, Condvar, Mutex, OnceLock};
use std::time::{Duration, Instant};

use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use tokio::sync::watch;

use self::catalogue::{Model, OnDisk, Voice, Weights, AUTO};
use self::choice::{AloudChoice, AloudView};
use self::cloud::By;
use self::trial::Trial;
use crate::error::Error;
use crate::sidecar::{SidecarManager, SidecarPaths, SidecarStatus};
use crate::sidecar_engine::SPEECH;

/// What the engine takes: 16-bit samples of one channel, this many a second.
pub const SAMPLE_RATE: usize = 16_000;

/// Said instead of ending the engine under somebody who speaks.
const LISTENING: &str = "PM is listening or speaking right now. Stop that first.";
/// How long the engine stays loaded after the last word. Loading takes a few seconds and holding it takes
/// about 1 GB, so it waits for somebody who only paused, and no longer.
const REST_AFTER: Duration = Duration::from_secs(5 * 60);

/// How long whoever deletes the engine waits for a download or a try to end. Setting up Python is the one
/// part that can't be broken off.
const END_TAKES: Duration = Duration::from_secs(20);

/// In the data folder.
pub const SETTINGS_FILE: &str = "voice.json";

/// What went wrong, in words for the user.
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum Trouble {
    /// The user pressed Stop.
    Stopped,
    /// The engine or the model isn't on this computer.
    NotHere,
    /// The engine was restarted, so what was being said is lost.
    Lost,
    /// The engine's process ended by itself.
    Died,
    /// A company didn't do it, and it surely costs nothing: it may be asked again (I-41).
    Unpaid(String),
    Other(String),
}

impl std::fmt::Display for Trouble {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        f.write_str(match self {
            Self::Stopped => "Stopped.",
            Self::NotHere => "The speech model isn't on this computer. Download it in Settings, under Voice.",
            Self::Lost => "The speech engine stopped listening. Try again.",
            Self::Died => {
                "The speech engine closed by itself. If it happens again, this computer may not be able to run it."
            }
            Self::Unpaid(why) | Self::Other(why) => why,
        })
    }
}

/// The manager's error, by the kind the worker gave it (`error_kind` in `pm_voice.py`).
fn trouble(e: Error) -> Trouble {
    let text = e.to_string();
    if text.contains("[no_session]") {
        Trouble::Lost
    } else if text.contains("[no_model]") || text == SPEECH.missing {
        Trouble::NotHere
    } else if text.contains(" IO error: ") {
        eprintln!("[speech] {text}");
        Trouble::Died
    } else {
        Trouble::Other(text)
    }
}

/// What a pause has closed, and what is being said now.
#[derive(Debug, Default, Clone, PartialEq, Deserialize, Serialize)]
pub struct Heard {
    pub done: Vec<Passage>,
    pub text: String,
    /// What is being said now once more, as [`Passage::words`] has it.
    #[serde(default)]
    pub words: Vec<Word>,
    /// What another voice said, which isn't among the above ([`whose`]).
    #[serde(skip)]
    pub others: Vec<String>,
    /// What is being said now, while nobody knows yet whose voice it is. `text` is empty then.
    #[serde(skip)]
    pub unsure: String,
}

/// A word with the space before it, and when it was said, in seconds since the session began.
#[derive(Debug, Clone, PartialEq, Deserialize, Serialize)]
pub struct Word(pub String, pub f64);

/// Words between two pauses, and when they were said, in seconds since the session began.
#[derive(Debug, Clone, Default, PartialEq, Deserialize, Serialize)]
pub struct Passage {
    pub text: String,
    pub start: f64,
    pub end: f64,
    /// The text once more, in its words, when it is known when each was said, or `guessed` ([`spread`]).
    #[serde(default)]
    pub words: Vec<Word>,
    #[serde(default)]
    pub guessed: bool,
}

/// `voice.json`. Every field may be missing.
#[derive(Default, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", default)]
struct Settings {
    model: Option<String>,
    language: Option<String>,
    /// What the last try came to. Only that of the model that is chosen is shown.
    trial: Option<Trial>,
    /// Who does the work ([`By`]), and OpenRouter's model for it.
    by: Option<String>,
    cloud_model: Option<String>,
    /// Whether PM's Background model tidies up what was said into a text box ([`tidy`]).
    tidy: bool,
    /// Whether what another voice says is left out, once PM knows the user's ([`whose`]).
    only_me: bool,
    /// PM knows the user's voice from the sentences alone, and learns nothing from what they say later.
    only_sentences: bool,
    pill: PillChoice,
    /// How PM speaks to the user.
    aloud: AloudChoice,
}

/// The pill that floats while a meeting is recorded ([`crate::pill`]).
#[derive(Debug, Clone, Copy, Default, PartialEq, Eq, Serialize, Deserialize)]
#[serde(default)]
pub struct PillChoice {
    pub on: bool,
    /// With the last words in it.
    pub words: bool,
    /// Where the person left it.
    pub at: Option<crate::pill::Corner>,
}

/// What the engine is busy with that isn't listening. One at a time.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize)]
#[serde(rename_all = "snake_case")]
pub enum JobKind {
    Install,
    Try,
    Remove,
}

/// What of its job it is at.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize)]
#[serde(rename_all = "snake_case")]
pub enum Phase {
    /// Setting up the engine. Python's own installer can't say how far it is, nor be broken off.
    Engine,
    /// Fetching the model's files, in bytes.
    Model,
    /// Reading the model from the disk.
    Loading,
    /// Listening to the model's own recording, in samples.
    Listening,
}

struct Job {
    kind: JobKind,
    model: &'static Weights,
    phase: Mutex<Phase>,
    here: AtomicU64,
    of: AtomicU64,
    heard: Mutex<String>,
    stop: watch::Sender<bool>,
}

impl Job {
    fn at(&self, phase: Phase, of: u64) -> Result<(), Trouble> {
        *self.phase.lock().unwrap() = phase;
        self.here.store(0, Ordering::Relaxed);
        self.of.store(of, Ordering::Relaxed);
        self.goes_on()
    }

    /// Fetch what isn't in `models` of its model.
    fn fetch(&self, models: &Path) -> Result<(), Trouble> {
        if self.model.on_disk(models) == OnDisk::Whole {
            return Ok(());
        }
        self.at(Phase::Model, self.model.bytes())?;
        std::fs::create_dir_all(models)
            .map_err(|e| Trouble::Other(format!("PM couldn't make a folder: {e}")))?;
        let mut stop = self.stop.subscribe();
        tauri::async_runtime::block_on(download::fetch(
            &download::Source::hub(),
            self.model,
            models,
            &self.here,
            &mut stop,
        ))
        .map_err(|fault| match fault {
            download::Fault::Stopped => Trouble::Stopped,
            other => Trouble::Other(other.to_string()),
        })
    }

    fn goes_on(&self) -> Result<(), Trouble> {
        if *self.stop.borrow() {
            return Err(Trouble::Stopped);
        }
        Ok(())
    }
}

/// Who listens now.
#[derive(Default)]
struct Listening {
    sessions: BTreeSet<u64>,
    last: u64,
    /// Goes up with every session that begins or ends, so a rest that was planned before it is off.
    moves: u64,
}

struct Inner {
    source_dir: PathBuf,
    data_dir: PathBuf,
    /// Made when it is first needed: making it asks Python for its version.
    manager: OnceLock<SidecarManager>,
    settings: Mutex<Option<Settings>>,
    job: Mutex<Option<Arc<Job>>>,
    job_ended: Condvar,
    /// The model of the last job, and why it failed, until the next one begins.
    went_wrong: Mutex<Option<(&'static str, String)>>,
    listening: Mutex<Listening>,
    /// The voice that read aloud last.
    read_last: Mutex<Option<&'static Voice>>,
}

/// PM's speech engine: managed state, one for the app.
#[derive(Clone)]
pub struct Speech(Arc<Inner>);

/// What the page is shown. It asks again while a job runs, so nothing here takes long.
#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Status {
    models: Vec<ModelView>,
    /// The chosen one's id.
    model: String,
    /// The one that tells a meeting's voices apart.
    speakers: WeightsView,
    /// The one that knows the user's voice from others, whether PM has learned that voice, and whether it
    /// leaves out what others say.
    own_voice: WeightsView,
    knows_voice: bool,
    only_me: bool,
    /// Whether PM goes on learning it, and how much it has learned since the sentences.
    learns: bool,
    learned: usize,
    /// The ones that read aloud, and how the user wants that done.
    voices: Vec<VoiceView>,
    aloud: AloudView,
    language: String,
    by: By,
    /// OpenRouter's id for the chosen one, whether or not OpenRouter does the work now.
    cloud_model: Option<String>,
    /// Whether what is said into a text box is tidied up.
    tidy: bool,
    /// The chosen model and the engine are both here. An engine that an update of PM left behind counts: it
    /// is brought up to date the next time it is used.
    ready: bool,
    job: Option<JobView>,
    trouble: Option<String>,
    /// The id of the model that it is about: each page shows its own.
    trouble_with: Option<&'static str>,
    trial: Option<Trial>,
}

/// Files that PM can fetch, and how many of them are here.
#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
struct WeightsView {
    id: &'static str,
    name: &'static str,
    maker: &'static str,
    page: &'static str,
    licence: catalogue::Licence,
    bytes: u64,
    here: u64,
    whole: bool,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
struct ModelView {
    #[serde(flatten)]
    weights: WeightsView,
    about: &'static str,
    memory_mb: u64,
    detects_language: bool,
    languages: &'static [catalogue::Language],
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
struct VoiceView {
    #[serde(flatten)]
    weights: WeightsView,
    about: &'static str,
    memory_mb: u64,
    languages: &'static [String],
    sounds: &'static [catalogue::Sound],
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
struct JobView {
    kind: JobKind,
    model: &'static str,
    phase: Phase,
    /// How far the phase is, of how much: 0 of 0 for a phase that can't say.
    here: u64,
    of: u64,
    heard: String,
    stopping: bool,
}

impl Speech {
    pub fn new(source_dir: PathBuf, data_dir: PathBuf) -> Self {
        Self(Arc::new(Inner {
            source_dir,
            data_dir,
            manager: OnceLock::new(),
            settings: Mutex::default(),
            job: Mutex::default(),
            job_ended: Condvar::new(),
            went_wrong: Mutex::default(),
            listening: Mutex::default(),
            read_last: Mutex::default(),
        }))
    }

    /// The folder with everything of it, `runtime/voice`: the engine and the models.
    pub fn dir(&self) -> PathBuf {
        self.0.data_dir.join("runtime").join("voice")
    }

    fn models_dir(&self) -> PathBuf {
        self.dir().join("models")
    }

    /// Where the one that tells voices apart is: beside the document engine's other models, which is all
    /// of the disk that engine may read.
    pub fn speakers_dir(&self) -> PathBuf {
        let runtime = self.0.data_dir.join("runtime");
        runtime.join("models").join("speakers")
    }

    pub fn data_dir(&self) -> &Path {
        &self.0.data_dir
    }

    /// Where the one that knows the user's voice is. PM runs it itself.
    pub fn own_voice_dir(&self) -> PathBuf {
        let runtime = self.0.data_dir.join("runtime");
        runtime.join("models").join("own-voice")
    }

    pub(crate) fn manager(&self) -> &SidecarManager {
        self.0.manager.get_or_init(|| {
            let paths = SidecarPaths::speech(self.0.source_dir.clone(), &self.0.data_dir);
            SidecarManager::of(&SPEECH, paths)
        })
    }

    // ---- What the user chose ----------------------------------------------------------------------

    fn settings(&self) -> Settings {
        let mut kept = self.0.settings.lock().unwrap();
        kept.get_or_insert_with(|| {
            let read = std::fs::read(self.0.data_dir.join(SETTINGS_FILE)).ok();
            let read = read.and_then(|bytes| serde_json::from_slice(&bytes).ok());
            // Without the file, whoever has taught PM their voice wants it for this until they say otherwise:
            // a switch that went off by itself would say nothing of it.
            read.unwrap_or_else(|| Settings {
                only_me: crate::voice_profile::is_here(&self.0.data_dir),
                ..Settings::default()
            })
        })
        .clone()
    }

    fn change_settings(&self, change: impl FnOnce(&mut Settings)) -> Result<(), Trouble> {
        let mut new = self.settings();
        change(&mut new);
        let mut kept = self.0.settings.lock().unwrap();
        // Nothing is written back into a folder the user has just had emptied.
        if !crate::paths::data_dir_is_purged() {
            let bytes = serde_json::to_vec_pretty(&new).expect("settings are plain values");
            crate::vault::write_atomic(&self.0.data_dir.join(SETTINGS_FILE), &bytes)
                .map_err(|e| Trouble::Other(format!("PM couldn't save this: {e}")))?;
        }
        *kept = Some(new);
        Ok(())
    }

    pub fn pill(&self) -> PillChoice {
        self.settings().pill
    }

    pub fn change_pill(&self, change: impl FnOnce(&mut PillChoice)) -> Result<(), Trouble> {
        self.change_settings(|s| change(&mut s.pill))
    }

    /// The chosen model, or the first of the list when none is, or one that has left the list.
    pub fn model(&self) -> &'static Model {
        self.settings()
            .model
            .and_then(|id| catalogue::model(&id))
            .unwrap_or_else(catalogue::first)
    }

    pub fn choose_model(&self, id: &str) -> Result<(), Trouble> {
        let model = hears(id)?;
        self.change_settings(|s| s.model = Some(model.id.clone()))
    }

    /// The language that was chosen, if the model knows it, or whichever it hears.
    fn language(&self, model: &Model) -> String {
        match self.settings().language {
            Some(language) if model.speaks(&language) => language,
            _ if model.detects_language => AUTO.into(),
            _ => model.languages[0].code.clone(),
        }
    }

    pub fn choose_language(&self, language: &str) -> Result<(), Trouble> {
        if !self.model().speaks(language) {
            return Err(Trouble::Other(
                "The model doesn't know that language.".into(),
            ));
        }
        self.change_settings(|s| s.language = Some(language.into()))
    }

    /// Who turns speech into words: this computer, unless the user chose a company.
    pub fn by(&self) -> By {
        By::from_setting(self.settings().by.as_deref())
    }

    pub fn choose_by(&self, by: By) -> Result<(), Trouble> {
        self.change_settings(|s| s.by = Some(by.as_str().into()))
    }

    pub fn cloud_model(&self) -> Option<String> {
        self.settings().cloud_model
    }

    pub fn choose_cloud_model(&self, id: &str) -> Result<(), Trouble> {
        self.change_settings(|s| s.cloud_model = Some(id.into()))
    }

    /// Whether what is said into a text box is tidied up. Not unless the user asked for it.
    pub fn tidies(&self) -> bool {
        self.settings().tidy
    }

    pub fn choose_tidy(&self, on: bool) -> Result<(), Trouble> {
        self.change_settings(|s| s.tidy = on)
    }

    /// Whether what another voice says is left out. Also when what PM has learned is gone: it then listens to
    /// nobody, until the user has read the sentences again or turned this off.
    pub fn only_me(&self) -> bool {
        self.settings().only_me
    }

    pub fn choose_only_me(&self, on: bool) -> Result<(), Trouble> {
        self.change_settings(|s| s.only_me = on)
    }

    /// Whether PM goes on learning the user's voice from what they say ([`whose::learn`]).
    pub fn learns(&self) -> bool {
        !self.settings().only_sentences
    }

    pub fn choose_learns(&self, on: bool) -> Result<(), Trouble> {
        self.change_settings(|s| s.only_sentences = !on)
    }

    /// The chosen language as companies name it, in two or three letters, or `None` for whichever they hear.
    /// Norwegian is `no` to them: not each of them knows its two written forms apart.
    pub fn cloud_language(&self) -> Option<String> {
        let language = self.language(self.model());
        (language != AUTO)
            .then(|| {
                language
                    .split('-')
                    .next()
                    .unwrap_or_default()
                    .to_lowercase()
            })
            .filter(|l| !l.is_empty())
            .map(|l| if l == "nb" { "no".into() } else { l })
    }

    pub fn status(&self) -> Status {
        let models = self.models_dir();
        let model = self.model();
        let job = self.0.job.lock().unwrap().clone();
        let wrong = self.0.went_wrong.lock().unwrap().clone();
        Status {
            models: catalogue::models()
                .iter()
                .map(|m| ModelView::of(m, m.on_disk(&models)))
                .collect(),
            model: model.id.clone(),
            speakers: WeightsView::of(
                catalogue::speakers(),
                catalogue::speakers().on_disk(&self.speakers_dir()),
            ),
            own_voice: WeightsView::of(
                catalogue::own_voice(),
                catalogue::own_voice().on_disk(&self.own_voice_dir()),
            ),
            knows_voice: crate::voice_profile::is_here(&self.0.data_dir),
            only_me: self.only_me(),
            learns: self.learns(),
            learned: crate::voice_profile::learned(&self.0.data_dir),
            voices: catalogue::voices()
                .iter()
                .map(|v| VoiceView {
                    weights: WeightsView::of(v, v.on_disk(&models)),
                    about: &v.about,
                    memory_mb: v.memory_mb,
                    languages: &v.languages,
                    sounds: &v.sounds,
                })
                .collect(),
            aloud: self.aloud(),
            language: self.language(model),
            by: self.by(),
            cloud_model: self.cloud_model(),
            tidy: self.tidies(),
            ready: self.is_here(model),
            job: job.map(|job| JobView {
                kind: job.kind,
                model: &job.model.id,
                phase: *job.phase.lock().unwrap(),
                here: job.here.load(Ordering::Relaxed),
                of: job.of.load(Ordering::Relaxed),
                heard: job.heard.lock().unwrap().clone(),
                stopping: *job.stop.borrow(),
            }),
            trouble_with: wrong.as_ref().map(|(model, _)| *model),
            trouble: wrong.map(|(_, why)| why),
            trial: self.settings().trial.filter(|t| t.model == model.id),
        }
    }

    /// Whether `model` can be listened with, at most after the engine was brought up to date.
    fn is_here(&self, model: &Model) -> bool {
        model.on_disk(&self.models_dir()) == OnDisk::Whole && self.manager().was_installed()
    }

    // ---- The jobs ---------------------------------------------------------------------------------

    /// Download the engine and the model, whatever of them isn't here, and see that it loads. Returns once
    /// it has begun; [`Self::status`] tells the rest.
    pub fn install(&self, id: &str) -> Result<(), Trouble> {
        let which = known(id)?;
        self.begin(JobKind::Install, which.weights(), move |speech, job| {
            job.at(Phase::Engine, 0)?;
            speech.set_up()?;
            job.fetch(&speech.models_dir())?;
            job.at(Phase::Loading, 0)?;
            match which {
                Known::Hears(model) => speech.load(model).map(drop),
                Known::Reads(voice) => speech.load_voice(voice),
            }
        })
    }

    /// Download the model that tells a meeting's voices apart. PM's document engine runs it.
    pub fn install_speakers(&self) -> Result<(), Trouble> {
        self.begin(JobKind::Install, catalogue::speakers(), |speech, job| {
            job.fetch(&speech.speakers_dir())
        })
    }

    pub fn has_speakers(&self) -> bool {
        catalogue::speakers().on_disk(&self.speakers_dir()) == OnDisk::Whole
    }

    pub fn remove_speakers(&self) -> Result<(), Trouble> {
        self.begin(JobKind::Remove, catalogue::speakers(), |speech, _| {
            gone(&speech.speakers_dir())
        })
    }

    /// Download the model that knows the user's voice from others.
    pub fn install_own_voice(&self) -> Result<(), Trouble> {
        self.begin(JobKind::Install, catalogue::own_voice(), |speech, job| {
            job.fetch(&speech.own_voice_dir())
        })
    }

    pub fn remove_own_voice(&self) -> Result<(), Trouble> {
        self.begin(JobKind::Remove, catalogue::own_voice(), |speech, _| {
            gone(&speech.own_voice_dir())
        })
    }

    /// Let the chosen model listen to its own recording and see whether this computer keeps up.
    pub fn try_it(&self) -> Result<(), Trouble> {
        let model = self.model();
        self.begin(JobKind::Try, model, |speech, job| {
            if !speech.is_here(model) {
                return Err(Trouble::NotHere);
            }
            job.at(Phase::Engine, 0)?;
            speech.set_up()?;
            let recording = model.dir(&speech.models_dir()).join(&model.sample.path);
            let sample = std::fs::read(recording)
                .ok()
                .and_then(|bytes| trial::read_wav(&bytes))
                .ok_or(Trouble::NotHere)?;
            job.at(Phase::Loading, 0)?;
            if !speech.0.listening.lock().unwrap().sessions.is_empty() {
                return Err(Trouble::Other(LISTENING.into()));
            }
            // As it is the first time somebody speaks: with nothing loaded.
            speech.manager().stop_worker();
            let load = speech.load(model)?;
            job.at(Phase::Listening, 0)?;
            // In the recording's language, whatever the user speaks.
            let mut session = speech.listen_in(model, &model.sample.language)?;
            let words = &model.sample.words;
            let trial = trial::run(
                &mut session,
                &model.id,
                load,
                &sample,
                words,
                |at, of, said| {
                    job.here.store(at.min(of) as u64, Ordering::Relaxed);
                    job.of.store(of as u64, Ordering::Relaxed);
                    said.clone_into(&mut job.heard.lock().unwrap());
                    job.goes_on()
                },
            )?;
            speech.change_settings(|s| s.trial = Some(trial))
        })
    }

    /// Take `id`'s files off this computer, a part of a download too, and the engine with the last of them.
    pub fn remove(&self, id: &str) -> Result<(), Trouble> {
        let which = known(id)?;
        self.begin(JobKind::Remove, which.weights(), move |speech, _| {
            speech.delete(&[which.weights()])?;
            match which {
                Known::Hears(_) => speech.change_settings(|s| s.trial = None),
                Known::Reads(_) => Ok(()),
            }
        })
    }

    /// Take all of it off this computer. Returns when it is gone.
    pub fn remove_all(&self) -> Result<(), Trouble> {
        self.begin(JobKind::Remove, self.model(), |speech, _| {
            speech.delete(&in_the_folder().collect::<Vec<_>>())?;
            speech.change_settings(|s| s.trial = None)?;
            gone(&speech.speakers_dir())?;
            gone(&speech.own_voice_dir())
        })?;
        self.wait_for_the_job();
        match &*self.0.went_wrong.lock().unwrap() {
            Some((_, why)) => Err(Trouble::Other(why.clone())),
            None => Ok(()),
        }
    }

    fn delete(&self, these: &[&Weights]) -> Result<(), Trouble> {
        // Held until the files are gone: whoever is listened to would have the engine started again on them.
        let listening = self.0.listening.lock().unwrap();
        if !listening.sessions.is_empty() {
            return Err(Trouble::Other(LISTENING.into()));
        }
        self.manager().prepare_for_runtime_removal();
        let models = self.models_dir();
        for model in these {
            gone(&model.dir(&models))?;
            gone(&model.part_dir(&models))?;
        }
        if in_the_folder().any(|m| m.on_disk(&models) != OnDisk::Nothing) {
            return Ok(());
        }
        gone(&self.dir())
    }

    /// Stop the download or the try that runs. It ends a moment later.
    pub fn stop(&self) {
        if let Some(job) = &*self.0.job.lock().unwrap() {
            if job.kind != JobKind::Remove {
                job.stop.send_replace(true);
            }
        }
    }

    /// Before the folder is deleted from outside: end whatever runs, and let go of every file.
    pub fn end_everything(&self) {
        self.stop();
        self.wait_for_the_job();
        if let Some(manager) = self.0.manager.get() {
            manager.prepare_for_runtime_removal();
        }
        *self.0.settings.lock().unwrap() = None;
    }

    fn wait_for_the_job(&self) {
        let job = self.0.job.lock().unwrap();
        drop(
            self.0
                .job_ended
                .wait_timeout_while(job, END_TAKES, |job| job.is_some()),
        );
    }

    fn begin(
        &self,
        kind: JobKind,
        model: &'static Weights,
        work: impl FnOnce(&Speech, &Job) -> Result<(), Trouble> + Send + 'static,
    ) -> Result<(), Trouble> {
        let job = Arc::new(Job {
            kind,
            model,
            phase: Mutex::new(Phase::Engine),
            here: AtomicU64::new(0),
            of: AtomicU64::new(0),
            heard: Mutex::default(),
            stop: watch::Sender::new(false),
        });
        {
            let mut running = self.0.job.lock().unwrap();
            if running.is_some() {
                return Err(Trouble::Other(
                    "The speech engine is already busy. Wait until it is done.".into(),
                ));
            }
            *running = Some(job.clone());
            *self.0.went_wrong.lock().unwrap() = None;
        }
        let speech = self.clone();
        tauri::async_runtime::spawn_blocking(move || {
            /// Makes room for the next job however this one ends.
            struct Ended<'a>(&'a Inner);
            impl Drop for Ended<'_> {
                fn drop(&mut self) {
                    *self.0.job.lock().unwrap() = None;
                    self.0.job_ended.notify_all();
                }
            }
            let _ended = Ended(&speech.0);
            match work(&speech, &job) {
                Ok(()) | Err(Trouble::Stopped) => {}
                Err(wrong) => {
                    let wrong = Some((job.model.id.as_str(), wrong.to_string()));
                    *speech.0.went_wrong.lock().unwrap() = wrong;
                }
            }
        });
        Ok(())
    }

    // ---- The engine -------------------------------------------------------------------------------

    /// Set the engine up, or bring it up to date. Nothing to do on any other day.
    fn set_up(&self) -> Result<(), Trouble> {
        let manager = self.manager();
        if matches!(manager.status(), SidecarStatus::Ready) && manager.was_installed() {
            return Ok(());
        }
        manager.ensure_installed().map_err(trouble)
    }

    /// Read `model` from the disk, and say how long that took.
    fn load(&self, model: &Model) -> Result<Duration, Trouble> {
        let began = Instant::now();
        let params = json!({ "model": model.id, "threads": model.threads });
        let loaded = self.call("load", params);
        // Whatever comes next, or nothing: it holds the model from now on.
        self.rest_later();
        loaded?;
        Ok(began.elapsed())
    }

    /// The same for one that reads aloud.
    fn load_voice(&self, voice: &Voice) -> Result<(), Trouble> {
        let params = json!({ "voice": voice.id, "kind": voice.kind, "threads": voice.threads });
        let loaded = self.call("load_voice", params);
        self.rest_later();
        loaded.map(drop)
    }

    fn call(&self, method: &str, params: Value) -> Result<Value, Trouble> {
        self.manager().call(method, params).map_err(trouble)
    }

    /// Refuses while the chosen model, or the engine, isn't on this computer: asked before the microphone
    /// is opened, so that the system doesn't ask the user about it for nothing.
    pub fn require_here(&self) -> Result<(), Trouble> {
        self.is_here(self.model())
            .then_some(())
            .ok_or(Trouble::NotHere)
    }

    /// Begin listening with the chosen model, in the chosen language. **Blocking**, for a few seconds when
    /// the model isn't loaded. What the user hasn't downloaded isn't fetched here.
    pub fn listen(&self) -> Result<Session, Trouble> {
        self.require_here()?;
        let model = self.model();
        self.set_up()?;
        self.listen_in(model, &self.language(model))
    }

    fn listen_in(&self, model: &Model, language: &str) -> Result<Session, Trouble> {
        let mut session = Session {
            held: self.hold(),
            open: false,
        };
        let params = json!({
            "session": session.held.id,
            "model": model.id,
            "threads": model.threads,
            "language": language,
        });
        self.call("start", params)?;
        session.open = true;
        Ok(session)
    }

    /// Keep the engine from being stopped or taken away for as long as what this returns is there.
    fn hold(&self) -> Held {
        let mut listening = self.0.listening.lock().unwrap();
        listening.last += 1;
        listening.moves += 1;
        let id = listening.last;
        listening.sessions.insert(id);
        Held {
            speech: self.clone(),
            id,
        }
    }

    /// Stop the engine in a while, unless somebody listens again before then.
    fn rest_later(&self) {
        let moves = self.0.listening.lock().unwrap().moves;
        let speech = self.clone();
        tauri::async_runtime::spawn(async move {
            tokio::time::sleep(REST_AFTER).await;
            let _ = tauri::async_runtime::spawn_blocking(move || speech.rest(moves)).await;
        });
    }

    /// Stop the engine if nobody has listened since `moves`. Returns whether it did.
    fn rest(&self, moves: u64) -> bool {
        // Held while it stops, so that a session that begins now waits and starts a new one.
        let listening = self.0.listening.lock().unwrap();
        let idle = listening.sessions.is_empty() && listening.moves == moves;
        if idle && self.0.job.lock().unwrap().is_none() {
            self.manager().stop_worker();
            return true;
        }
        false
    }
}

/// What the engine can use.
#[derive(Clone, Copy)]
enum Known {
    Hears(&'static Model),
    Reads(&'static Voice),
}

impl Known {
    fn weights(self) -> &'static Weights {
        match self {
            Self::Hears(model) => model,
            Self::Reads(voice) => voice,
        }
    }
}

fn known(id: &str) -> Result<Known, Trouble> {
    match catalogue::voice(id) {
        Some(voice) => Ok(Known::Reads(voice)),
        None => hears(id).map(Known::Hears),
    }
}

fn hears(id: &str) -> Result<&'static Model, Trouble> {
    catalogue::model(id).ok_or_else(|| Trouble::Other("PM doesn't know that speech model.".into()))
}

/// Everything that has a folder beside the engine ([`Speech::models_dir`]).
fn in_the_folder() -> impl Iterator<Item = &'static Weights> {
    let models = catalogue::models().iter().map(|m| &m.weights);
    models.chain(catalogue::voices().iter().map(|v| &v.weights))
}

impl WeightsView {
    fn of(m: &'static Weights, on_disk: OnDisk) -> Self {
        Self {
            id: &m.id,
            name: &m.name,
            maker: &m.maker,
            page: &m.page,
            licence: m.licence.clone(),
            bytes: m.bytes(),
            here: match on_disk {
                OnDisk::Nothing => 0,
                OnDisk::Part(bytes) => bytes,
                OnDisk::Whole => m.bytes(),
            },
            whole: on_disk == OnDisk::Whole,
        }
    }
}

impl ModelView {
    fn of(m: &'static Model, on_disk: OnDisk) -> Self {
        Self {
            weights: WeightsView::of(m, on_disk),
            about: &m.about,
            memory_mb: m.memory_mb,
            detects_language: m.detects_language,
            languages: &m.languages,
        }
    }
}

/// Close the microphone that is open for a text box or a talk, and stop speaking: whoever it was for is gone,
/// or wants something else now.
pub fn hang_up(app: &tauri::AppHandle) {
    use tauri::Manager;
    if let Some(dictation) = app.try_state::<dictation::Dictation>() {
        dictation.drop_any();
    }
    if let Some(aloud) = app.try_state::<aloud::Aloud>() {
        aloud.hush_any();
    }
}

/// Nobody sees `window` any more: a talk in it is over, and so is reading sentences aloud there, so that no
/// microphone is open and nothing is said by what isn't there. Its page isn't told by every system that it is
/// hidden.
pub fn out_of_sight(app: &tauri::AppHandle, window: &str) {
    use tauri::Manager;
    if let Some(dictation) = app.try_state::<dictation::Dictation>() {
        dictation.drop_talk_in(window);
    }
    if let Some(aloud) = app.try_state::<aloud::Aloud>() {
        aloud.hush_in(window);
    }
    whose::stop_learning(app, Some(window));
}

/// Take a folder away, whatever it holds. On Windows an engine that has just ended holds its files for a
/// moment longer.
fn gone(dir: &Path) -> Result<(), Trouble> {
    crate::wipe::remove_retrying(dir)
        .then_some(())
        .ok_or_else(|| {
            Trouble::Other("PM couldn't delete all of it. Try again in a moment.".into())
        })
}

/// Somebody needs the engine.
struct Held {
    speech: Speech,
    id: u64,
}

impl Drop for Held {
    fn drop(&mut self) {
        {
            let mut listening = self.speech.0.listening.lock().unwrap();
            listening.sessions.remove(&self.id);
            listening.moves += 1;
        }
        self.speech.rest_later();
    }
}

/// Somebody is being listened to. Dropping it forgets what was said and not yet returned.
pub struct Session {
    held: Held,
    /// The engine has it. Not once the engine failed: asking it anything more would start a new one.
    open: bool,
}

impl Session {
    /// Take in a piece of sound, and return the words so far. **Blocking**, for a fraction of its length.
    pub fn hear(&mut self, sound: &[i16]) -> Result<Heard, Trouble> {
        use base64::Engine as _;
        let bytes: Vec<u8> = sound.iter().flat_map(|s| s.to_le_bytes()).collect();
        let audio = base64::engine::general_purpose::STANDARD.encode(bytes);
        self.ask("feed", json!({ "session": self.held.id, "audio": audio }))
    }

    /// The sound has ended: the last words.
    pub fn finish(&mut self) -> Result<Heard, Trouble> {
        let heard = self.ask("finish", json!({ "session": self.held.id }));
        self.open = false;
        heard
    }

    fn ask(&mut self, method: &str, params: Value) -> Result<Heard, Trouble> {
        if !self.open {
            return Err(Trouble::Lost);
        }
        let reply = self
            .held
            .speech
            .call(method, params)
            .inspect_err(|_| self.open = false)?;
        serde_json::from_value(reply).map_err(|e| {
            Trouble::Other(format!(
                "The speech engine answered in a way PM doesn't know: {e}"
            ))
        })
    }
}

impl Drop for Session {
    fn drop(&mut self) {
        if self.open {
            let session = json!({ "session": self.held.id });
            let _ = self.held.speech.call("cancel", session);
        }
    }
}

impl trial::Engine for Session {
    fn hear(&mut self, sound: &[i16]) -> Result<Heard, Trouble> {
        Session::hear(self, sound)
    }

    fn finish(&mut self) -> Result<Heard, Trouble> {
        Session::finish(self)
    }

    fn used(&mut self) -> Result<(f64, Option<u64>), Trouble> {
        let stats = self.held.speech.call("stats", json!({}))?;
        let cpu = stats["cpu_seconds"].as_f64().unwrap_or(0.0);
        Ok((cpu, stats["peak_bytes"].as_u64()))
    }
}

#[cfg(test)]
mod tests;
