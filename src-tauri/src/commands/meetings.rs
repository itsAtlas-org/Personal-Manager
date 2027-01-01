// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

//! The Meetings tab (#1271): a recording, and the document it becomes. The recording itself is
//! [`crate::speech::recorder`]; here is what it needs from the rest of PM. [`start_meeting`] is the one
//! command of these that opens the microphone, or listens to what the computer plays, and only while the
//! Meetings mod runs.

use std::path::{Path, PathBuf};
use std::sync::Arc;

use chrono::{DateTime, Utc};
use chrono_tz::Tz;
use rusqlite::Connection;
use serde::Serialize;
use tauri::{AppHandle, Emitter, Manager};

use crate::error::{Error, Result};
use crate::ingest::{self, Document, DOCUMENT_LANDED};
use crate::llm_gateway::{self, LlmOutcome, Plan, Role};
use crate::mods::ids::ModId;
use crate::mods::tab::device;
use crate::mods::voice::{self, Switch};
use crate::notes::{self, Namespace};
use crate::openrouter::ChatMessage;
use crate::speech::dictation::Dictation;
use crate::speech::microphone::Microphone;
use crate::speech::recorder::{self, Desk, Ears, Kept, Recorder, Stage, View, Voices};
use crate::speech::speakers::{self, Said};
use crate::speech::system_sound::SystemSound;
use crate::speech::{minutes, Speech, Trouble};
use crate::{db, paths, pill, AppState};

/// Sent to every window with a [`View`], a few times a second while PM records.
const MEETING_STATUS: &str = "meeting://status";
/// Sent to every window with a [`Pill`] when the user has changed something about it.
const MEETING_PILL: &str = "meeting://pill";
/// Whose recording a line of the settings is about: a vault can be open on another computer too, and the
/// sound is only on this one.
const DEVICE_DOMAIN: &str = "pm-meeting-recording-v1";
/// Whose documents they are: the mod's, so that uninstalling it asks about them.
const MOD_ID: &str = "atlas.meetings";
/// The longest name, in characters.
const NAME_LENGTH: usize = 120;

/// Where this computer's recording that isn't a document yet is remembered ([`Kept`]).
fn kept_key(app: &AppHandle) -> Result<String> {
    let device = device::device_id(&paths::data_dir(app)?)?;
    Ok(kept_key_of(&device))
}

fn kept_key_of(device: &str) -> String {
    let whose = device::credential(DEVICE_DOMAIN, device);
    format!("meeting_recording:{whose}")
}

/// PM, as a recording of the vault that was open when it began sees it.
struct PmDesk {
    app: AppHandle,
    kept_key: String,
    epoch: u64,
    zone: Tz,
}

impl PmDesk {
    fn new(app: &AppHandle) -> Result<Self> {
        let state = app.state::<AppState>();
        let conn = state.conn()?;
        Ok(Self {
            app: app.clone(),
            kept_key: kept_key(app)?,
            epoch: state.store_epoch(),
            zone: super::try_resolve_zone(&conn)?,
        })
    }

    fn write_kept(&self, kept: Option<&Kept>) -> Result<()> {
        let line = kept.map(serde_json::to_string).transpose();
        let line = line.map_err(|e| Error::Other(format!("the recording has no line: {e}")))?;
        let state = self.app.state::<AppState>();
        let conn = state.conn()?;
        state.check_same_vault(self.epoch)?;
        match line {
            Some(line) => db::set_setting(&conn, &self.kept_key, &line),
            None => db::delete_setting(&conn, &self.kept_key),
        }
    }

    async fn ask(&self, plan: &Plan, messages: &[ChatMessage]) -> Result<String> {
        let LlmOutcome { completion, meta } =
            llm_gateway::complete(&self.app, plan, messages, false, None).await?;
        let state = self.app.state::<AppState>();
        {
            let conn = state.conn()?;
            state.check_same_vault(self.epoch)?;
            let model = completion.model.as_deref();
            let model = model.or(Some(plan.primary_model_id()));
            super::log_usage(&conn, "background", model, &completion.usage, &meta);
        }
        completion.usable_text().map(str::to_owned).ok_or_else(|| {
            let why = completion.unusable_reason();
            Error::Other(why.unwrap_or("the reply could not be used").to_owned())
        })
    }

    async fn sum_up(&self, words: &str) -> Result<String> {
        let app = &self.app;
        let plan = llm_gateway::resolve_plan(app, Role::Background)?.ok_or_else(|| {
            Error::Other(llm_gateway::no_provider_message_for(app, Role::Background))
        })?;
        let most = minutes::reads(llm_gateway::prompt_ceiling_for(app, &plan));
        let mut parts = minutes::parts(words, most);
        // Notes on the notes, when even those are too long. They get shorter each time, or it ends here.
        while parts.len() > 1 {
            let mut notes = Vec::new();
            for (i, part) in parts.iter().enumerate() {
                let messages = minutes::ask_for_notes(part, i + 1, parts.len());
                notes.push(self.ask(&plan, &messages).await?);
            }
            let shorter = minutes::parts(&notes.join("\n"), most);
            if shorter.len() >= parts.len() {
                return Err(Error::Other(
                    "the meeting is too long for the model you chose".into(),
                ));
            }
            parts = shorter;
        }
        let all = parts.pop().unwrap_or_default();
        self.ask(&plan, &minutes::ask_for_summary(&all)).await
    }

    async fn document(&self, kept: &Kept, body: String) -> Result<Document> {
        let (app, key, title) = (self.app.clone(), kept.id.clone(), kept.title.clone());
        let state = self.app.state::<AppState>();
        state.check_same_vault(self.epoch)?;
        // The store is refused from the moment another vault is opened.
        state
            .in_one_vault(async {
                crate::vault::hold::spawn_blocking(move || {
                    let whose = ModId::parse(MOD_ID).map_err(|e| Error::Other(e.to_string()))?;
                    let whose = Namespace::Mod(whose);
                    let state = app.state::<AppState>();
                    // PM may have stopped between saving it and noting that it had. The user may have
                    // given its speakers their names since.
                    let saved = {
                        let conn = state.conn()?;
                        notes::saved(&conn, &whose, &key)?
                    };
                    if let Some(saved) = saved {
                        return Ok(saved);
                    }
                    notes::save(&state, &whose, &key, &title, &body)
                })
                .await
            })
            .await
            .map_err(|e| Error::Other(format!("the document task panicked: {e}")))?
    }
}

impl Desk for PmDesk {
    fn ears(&self, speakers: bool) -> std::result::Result<Ears, Trouble> {
        super::voice::long_ears(&self.app, speakers)
    }

    fn voices(&self) -> std::result::Result<Option<Box<dyn Voices + '_>>, String> {
        if !self.app.state::<Speech>().has_speakers() {
            return Ok(None);
        }
        let engine = &self.app.state::<AppState>().inner().sidecar;
        // It may still be on its way after PM's first start or an update. The document waits for it as well.
        engine.ensure_installed().map_err(|e| e.to_string())?;
        Ok(Some(Box::new(speakers::Model::begin(engine)?)))
    }

    fn keep(&self, kept: Option<&Kept>) -> std::result::Result<(), String> {
        self.write_kept(kept).map_err(|e| e.to_string())
    }

    fn summary(&self, words: &str) -> std::result::Result<String, String> {
        tauri::async_runtime::block_on(self.sum_up(words)).map_err(|e| e.to_string())
    }

    fn save(
        &self,
        kept: &Kept,
        seconds: f64,
        words: &[Said],
        summary: Option<&str>,
    ) -> std::result::Result<i64, String> {
        let body = minutes::document(kept.began, self.zone, seconds, words, summary);
        let document =
            tauri::async_runtime::block_on(self.document(kept, body)).map_err(|e| e.to_string())?;
        let _ = self.app.emit(DOCUMENT_LANDED, &document);
        Ok(document.id)
    }

    fn is_open(&self) -> bool {
        self.app.state::<AppState>().store_epoch() == self.epoch
    }

    fn tell(&self, view: &View) {
        if view.stage == Stage::Recording {
            // Somebody in a meeting is at work, and the model needs the processor.
            self.app.state::<AppState>().mark_user_activity();
        }
        crate::tray::say_recording(&self.app, view.stage == Stage::Recording);
        if view.stage != Stage::Recording && pill::is_there(&self.app) {
            tauri::async_runtime::spawn(follow_with_pill(self.app.clone()));
        }
        let _ = self.app.emit(MEETING_STATUS, view);
    }
}

fn dir(app: &AppHandle) -> Result<PathBuf> {
    Ok(recorder::dir(&paths::data_dir(app)?))
}

fn other(why: String) -> Error {
    Error::Other(why)
}

/// Do `what` with the recorder off the async runtime, and return how it goes.
async fn with_recorder(
    app: AppHandle,
    what: impl FnOnce(&AppHandle, &Recorder) -> Result<()> + Send + 'static,
) -> Result<View> {
    crate::blocking::spawn_blocking_result("meeting", move || {
        let recorder = app.state::<Recorder>().inner().clone();
        what(&app, &recorder)?;
        Ok(recorder.view())
    })
    .await
}

/// Whether PM has a Meetings tab: the Meetings mod runs.
#[tauri::command]
pub async fn meetings_on(app: AppHandle) -> Result<bool> {
    crate::blocking::spawn_blocking_result("meeting", move || {
        voice::is_on(&*app.state::<AppState>().conn()?, Switch::Meetings)
    })
    .await
}

/// How the recording goes, and any that PM's end left behind.
#[tauri::command]
pub async fn meeting_status(app: AppHandle) -> Result<View> {
    with_recorder(app, |app, recorder| {
        if recorder.has_one() {
            return Ok(());
        }
        let desk = PmDesk::new(app)?;
        let kept = db::get_setting(&*app.state::<AppState>().conn()?, &desk.kept_key)?;
        // A line that can't be read has no key to give.
        let kept = kept.and_then(|line| serde_json::from_str::<Kept>(&line).ok());
        if let Some(kept) = kept {
            let took = recorder.take_up(&dir(app)?, kept, Arc::new(desk));
            took.map_err(other)?;
        }
        Ok(())
    })
    .await
}

/// A meeting that is a document now.
#[derive(Serialize)]
pub struct Recorded {
    began: DateTime<Utc>,
    document: Document,
}

fn recorded(conn: &Connection) -> Result<Vec<Recorded>> {
    let documents = ingest::list_documents_of(conn, minutes::MADE_HERE)?;
    let with_time = documents.into_iter().filter_map(|document| {
        let began = minutes::began(document.source_id.as_deref()?)?;
        Some(Recorded { began, document })
    });
    let mut all: Vec<_> = with_time.collect();
    all.sort_by_key(|r| std::cmp::Reverse(r.began));
    Ok(all)
}

/// The meetings PM has written down, the last one first, for the list on the Meetings page.
#[tauri::command]
pub async fn recorded_meetings(app: AppHandle) -> Result<Vec<Recorded>> {
    crate::blocking::spawn_blocking_result("meeting", move || {
        recorded(&*app.state::<AppState>().conn()?)
    })
    .await
}

/// Open the microphone and record, until [`stop_meeting`]. With `computer` what this computer plays goes in
/// too: the others in an online call. Unless the user wears `headphones` the microphone hears them as well,
/// and is turned down meanwhile.
#[tauri::command]
pub async fn start_meeting(
    app: AppHandle,
    name: String,
    keep_sound: bool,
    summary: bool,
    speakers: bool,
    computer: bool,
    headphones: bool,
) -> Result<View> {
    // What an earlier one left has to be settled first.
    meeting_status(app.clone()).await?;
    with_recorder(app, move |app, recorder| {
        voice::require_on(&app.state::<AppState>(), Switch::Meetings)?;
        // What is missing is said now, not after an hour.
        super::voice::can_hear(app)?;
        let desk = PmDesk::new(app)?;
        let began = Utc::now();
        let name = name.split_whitespace().collect::<Vec<_>>().join(" ");
        let name = match name.is_empty() {
            true => minutes::name(began, desk.zone),
            false => name.chars().take(NAME_LENGTH).collect(),
        };
        let kept = Kept::new(began, name, keep_sound, summary, speakers).map_err(other)?;
        app.state::<Dictation>().drop_any();
        let computer = computer.then_some(move || SystemSound::open(headphones));
        recorder
            .begin(&dir(app)?, kept, Arc::new(desk), Microphone::open, computer)
            .map_err(other)?;
        // Nobody waits for it: the recording runs already.
        tauri::async_runtime::spawn(follow_with_pill(app.clone()));
        Ok(())
    })
    .await
}

/// The pill that floats above the other windows while PM records, as the user chose it on this computer.
#[derive(Debug, Clone, Copy, Serialize)]
pub struct Pill {
    on: bool,
    words: bool,
    /// Whether it can stay above them here.
    stays: bool,
}

#[tauri::command]
pub async fn meeting_pill(app: AppHandle) -> Pill {
    let chosen = app.state::<Speech>().pill();
    Pill {
        on: chosen.on,
        words: chosen.words,
        stays: pill::stays_above().await,
    }
}

/// Also while PM records: then it comes, goes or changes at once.
#[tauri::command]
pub async fn set_meeting_pill(app: AppHandle, on: bool, words: bool) -> Result<Pill> {
    app.state::<Speech>()
        .change_pill(|p| (p.on, p.words) = (on, words))
        .map_err(|e| other(e.to_string()))?;
    let now = meeting_pill(app.clone()).await;
    let _ = app.emit(MEETING_PILL, now);
    follow_with_pill(app).await;
    Ok(now)
}

/// Destroy the pill before "Remove PM data" clears the webview store, as `destroy_calendar_window`.
#[tauri::command]
pub fn destroy_meeting_pill(app: AppHandle) {
    pill::destroy(&app);
}

/// Show the pill or take it away, whichever the recording and the user's choice say now. One at a time: a
/// window takes a moment to come, and the recording can be over by then.
async fn follow_with_pill(app: AppHandle) {
    // Where the pill was put.
    static ONE: tokio::sync::Mutex<Option<pill::Corner>> = tokio::sync::Mutex::const_new(None);
    let mut put = ONE.lock().await;
    let speech = app.state::<Speech>();
    let wanted = || speech.pill().on && app.state::<Recorder>().view().stage == Stage::Recording;
    if wanted() {
        let chosen = speech.pill();
        match pill::show(&app, chosen.words, chosen.at).await {
            Ok(at) => *put = at.or(*put),
            Err(e) => eprintln!("[pill] it couldn't be shown: {e}"),
        }
    }
    if !wanted() {
        let at = pill::close(&app).await;
        // Only when the person moved it: the next one may be on another screen.
        if at.is_some() && at != *put {
            let _ = speech.change_pill(|p| p.at = at);
        }
    }
}

/// Close the microphone, and write down what there is.
#[tauri::command]
pub async fn stop_meeting(app: AppHandle) -> Result<View> {
    with_recorder(app, |_, recorder| {
        recorder.stop();
        Ok(())
    })
    .await
}

/// Do `what` with the recording the page shows. After another vault was open it has to be taken up first.
async fn with_the_one(
    app: AppHandle,
    what: impl FnOnce(&Recorder) -> std::result::Result<(), String> + Send + 'static,
) -> Result<View> {
    meeting_status(app.clone()).await?;
    with_recorder(app, |_, recorder| what(recorder).map_err(other)).await
}

/// Try again to write it down.
#[tauri::command]
pub async fn write_meeting(app: AppHandle) -> Result<View> {
    with_the_one(app, |recorder| {
        recorder.go_on();
        Ok(())
    })
    .await
}

/// Forget it all: the sound, and the words unless they are a document already.
#[tauri::command]
pub async fn delete_meeting(app: AppHandle) -> Result<View> {
    with_the_one(app, Recorder::delete).await
}

/// Save the sound as `path`, which the user chose, and let go of PM's own copy.
#[tauri::command]
pub async fn save_meeting_sound(app: AppHandle, path: String) -> Result<View> {
    with_the_one(app, move |recorder| recorder.save_sound(Path::new(&path))).await
}

#[tauri::command]
pub async fn delete_meeting_sound(app: AppHandle) -> Result<View> {
    with_the_one(app, Recorder::delete_sound).await
}

#[cfg(test)]
mod tests {
    use chrono::TimeZone;

    use super::*;

    /// The document's own page and its editor know a meeting by its name (`minutes::began`).
    #[test]
    fn a_meetings_document_is_known_by_its_name() {
        let began = Utc.with_ymd_and_hms(2026, 7, 1, 9, 2, 3).unwrap();
        let kept = Kept::new(began, String::new(), false, false, true).unwrap();
        let whose = Namespace::Mod(ModId::parse(MOD_ID).unwrap());
        assert_eq!(minutes::began(&whose.source_id(&kept.id)), Some(began));
        assert_eq!(minutes::began("mod:atlas.meetings:soon"), None);
        assert_eq!(minutes::began("mod:atlas.other:20260701-090203"), None);
    }

    #[test]
    fn the_list_has_the_meetings_and_nothing_else_the_last_one_first() {
        let dir = tempfile::tempdir().unwrap();
        let conn = db::open(&dir.path().join("pm.sqlite"), &"0".repeat(64)).unwrap();
        let add = |title: &str, source_id: Option<&str>| {
            conn.execute(
                "INSERT INTO documents(vault_path, title, content_hash, source_id) \
                 VALUES (?1, ?1, ?1, ?2)",
                [Some(title), source_id],
            )
            .unwrap();
        };
        add("The garden", Some("mod:atlas.meetings:20260702-090000"));
        add("The roof", Some("mod:atlas.meetings:20260701-143000"));
        add("A note", Some("mod:atlas.pinboard:20260703-090000"));
        add("Not a time", Some("mod:atlas.meetings:soon"));
        add("A file", None);
        let all = recorded(&conn).unwrap();
        let titles: Vec<_> = all.iter().map(|r| r.document.title.as_str()).collect();
        assert_eq!(titles, ["The garden", "The roof"]);
        assert_eq!(all[1].began.to_rfc3339(), "2026-07-01T14:30:00+00:00");
    }

    /// Two computers with one vault each have a line of their own, and neither says which computer it is.
    #[test]
    fn a_recording_is_remembered_for_one_computer() {
        let key = kept_key_of("a-device");
        assert_ne!(key, kept_key_of("another"));
        assert!(key.starts_with("meeting_recording:") && !key.contains("a-device"));
    }
}
