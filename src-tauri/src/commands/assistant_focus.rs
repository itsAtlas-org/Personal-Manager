// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

//! A question typed in the Focus box, answered under it (#1446): [`crate::assistant::focus`] says what is
//! asked and keeps the answers, and this asks. The box is on the Focus tab and in the small briefing window,
//! with the same exchanges in both, so one question is answered at a time and either window can stop it.
//!
//! The answer comes from the assistant's own model ([`Role::Assistant`]) and never another one's, and not
//! from the web: nothing here can search. The person waits for it, so on a local model it goes before
//! background work, as a chat does.

use std::future::Future;
use std::sync::{Arc, Mutex};

use chrono::Utc;
use rusqlite::params;
use serde::Serialize;
use tauri::ipc::Channel;
use tauri::{AppHandle, Emitter, Manager};
use tokio::sync::Notify;

use crate::assistant::bundle::Room;
use crate::assistant::focus::{self, Exchange, Turn};
use crate::assistant::{cite, daily, for_chat, Switches};
use crate::blocking::spawn_blocking_result;
use crate::error::{Error, Result};
use crate::llm_gateway::{self, ChatDelta, LlmOutcome, Provider, Role};
use crate::preferences::{self, PrefContext};
use crate::{chat, db, tags, AppState};

use super::assistant_changes::require_changes_window;
use super::conversations::{retrieve_grounding, Connected};
use super::shared::resolve_zone;
use super::spend::log_usage;

/// Told to every window when a question is asked, answered, stopped or cleared.
const CHANGED: &str = "assistant://talk";

/// The one question being answered.
struct Running {
    question: String,
    epoch: u64,
    stop: Arc<Notify>,
}

/// Which question the assistant is on (`AppState::focus_talk`).
#[derive(Default)]
pub struct FocusTalk(Mutex<Option<Running>>);

impl FocusTalk {
    fn lock(&self) -> std::sync::MutexGuard<'_, Option<Running>> {
        self.0.lock().unwrap_or_else(|held| held.into_inner())
    }

    /// Take the turn, if nobody has it.
    fn begin(&self, question: &str, epoch: u64) -> Result<Arc<Notify>> {
        let mut running = self.lock();
        if running.is_some() {
            return Err(Error::Other(
                "PM is still answering your last question.".into(),
            ));
        }
        let stop = Arc::new(Notify::new());
        *running = Some(Running {
            question: question.to_owned(),
            epoch,
            stop: stop.clone(),
        });
        Ok(stop)
    }

    fn end(&self) {
        *self.lock() = None;
    }

    fn stop(&self) {
        if let Some(running) = self.lock().as_ref() {
            running.stop.notify_one();
        }
    }

    /// The question being answered, if it was asked in the vault that is open.
    fn question(&self, epoch: u64) -> Option<String> {
        let running = self.lock();
        running
            .as_ref()
            .filter(|r| r.epoch == epoch)
            .map(|r| r.question.clone())
    }
}

/// Gives the turn back however the answer ends, and tells the windows.
struct InTurn(AppHandle);

impl Drop for InTurn {
    fn drop(&mut self) {
        self.0.state::<AppState>().focus_talk.end();
        let _ = self.0.emit(CHANGED, ());
    }
}

/// What the box shows.
#[derive(Serialize)]
pub struct Talk {
    /// The newest first.
    pub exchanges: Vec<Exchange>,
    /// The question that is being answered now, asked in any window.
    pub running: Option<String>,
}

fn talk(state: &AppState) -> Result<Talk> {
    let conn = state.conn()?;
    Ok(Talk {
        exchanges: focus::all(&conn, Utc::now())?,
        running: state.focus_talk.question(state.store_epoch()),
    })
}

/// The exchanges PM remembers, and the question it is on.
#[tauri::command]
pub async fn focus_talk(window: tauri::Window) -> Result<Talk> {
    require_changes_window(&window)?;
    let app = window.app_handle().clone();
    spawn_blocking_result("the Focus box", move || talk(&app.state::<AppState>())).await
}

/// Answer one line, streaming the words as they come. `None` when the person stopped it: nothing is kept
/// then.
#[tauri::command]
pub async fn ask_in_focus(
    window: tauri::Window,
    text: String,
    on_words: Channel<String>,
) -> Result<Option<Exchange>> {
    require_changes_window(&window)?;
    let app = window.app_handle().clone();
    let typed = focus::typed(&text)?;
    in_turn(&app, &typed, answer(&app, &typed, &on_words)).await
}

/// Take the turn for one line and let `work` answer it. `None` when the person stopped it.
pub(super) async fn in_turn(
    app: &AppHandle,
    typed: &str,
    work: impl Future<Output = Result<Exchange>> + Send,
) -> Result<Option<Exchange>> {
    let state = app.state::<AppState>();
    // Background work that waits for a quiet moment waits for this too.
    state.mark_user_activity();
    let stop = state.focus_talk.begin(typed, state.store_epoch())?;
    let _turn = InTurn(app.clone());
    let _ = app.emit(CHANGED, ());
    tokio::select! {
        answered = state.in_one_vault(Box::pin(work)) => answered.map(Some),
        // Dropping the answer drops its request.
        () = stop.notified() => Ok(None),
    }
}

/// What is read from the store before the model is asked.
struct Read {
    found: for_chat::Found,
    plan: Option<crate::assistant::bundle::Gathered>,
    earlier: Vec<Exchange>,
    profile: Option<String>,
    threshold: Option<f32>,
}

async fn answer(app: &AppHandle, typed: &str, on_words: &Channel<String>) -> Result<Exchange> {
    let state = app.state::<AppState>();
    let asked_at = Utc::now();
    let device = crate::location::commands::this_device(app)?;
    let plan = llm_gateway::resolve_plan(app, Role::Assistant)?
        .ok_or_else(|| Error::Other(llm_gateway::no_provider_message_for(app, Role::Assistant)))?
        .while_somebody_waits();

    let pinned = {
        let conn = state.conn()?;
        if !Switches::read(&conn, &device)?.on {
            return Err(Error::Other(
                "The assistant is off on this computer. Turn it on in the Assistant tab.".into(),
            ));
        }
        tags::resolve_mentions(&conn, &tags::parse_mentions(typed))?
    };
    let files = retrieve_grounding(
        app,
        typed.to_owned(),
        None,
        pinned.clone(),
        None,
        Connected::Read,
    );
    let look = {
        let (app, typed) = (app.clone(), typed.to_owned());
        let pinned: Vec<String> = pinned
            .iter()
            .filter(|t| t.kind == "project")
            .map(|t| t.name.clone())
            .collect();
        spawn_blocking_result("the Focus box", move || {
            read(&app, &device, &typed, &pinned, asked_at)
        })
    };
    let (files, read) = tokio::join!(files, look);
    let read = read?;
    let chunks = files.worth_showing(read.threshold, read.found.asks_for_files());

    let mut turn = Turn {
        typed,
        earlier: read.earlier,
        profile: read.profile.as_deref(),
    };
    let room: Room = turn.room(llm_gateway::prompt_ceiling_for(app, &plan));
    let (beside, tokens) = focus::beside(read.plan, focus::passages(&chunks));
    let part = read.found.cited(beside, tokens, room);
    let messages = turn.messages(&part.text);

    let LlmOutcome { completion, meta } =
        llm_gateway::stream_chat(app, &plan, &messages, None, false, |delta| {
            if let ChatDelta::Answer(words) = delta {
                let _ = on_words.send(words.to_owned());
            }
        })
        .await?;

    let model = completion
        .model
        .clone()
        .unwrap_or_else(|| plan.primary_model_id().to_owned());
    // The model may have taken minutes, and the vault's key may be changing by now: what it cost and what it
    // said then both go into the vault as it is afterwards.
    let _hold = state.hold_vault_async().await?;
    let conn = state.conn()?;
    log_usage(&conn, "background", Some(&model), &completion.usage, &meta);
    let written = completion.text.trim();
    if written.is_empty() || completion.usage.refused {
        return Err(Error::Other(format!(
            "The assistant's reply can't be used: {}.",
            completion.unusable_reason().unwrap_or("it came back empty")
        )));
    }
    let mut said = cite::link(&focus::ids_behind(written, &part.refs), &part.refs);
    if completion.truncated {
        said.push_str("… (cut off: the model reached its maximum length)");
    }
    focus::keep(
        &conn,
        &focus::New {
            question: typed,
            answer: &said,
            model: &model,
            local: meta.provider == Provider::Local,
            asked_at,
            about_pm: None,
        },
        Utc::now(),
    )
}

fn read(
    app: &AppHandle,
    device: &str,
    typed: &str,
    pinned: &[String],
    now: chrono::DateTime<Utc>,
) -> Result<Read> {
    let state = app.state::<AppState>();
    let conn = state.conn()?;
    let zone = resolve_zone(&conn);
    let earlier = focus::earlier(&conn, now)?;
    let switches = Switches::read(&conn, device)?;
    let today = daily::plan_day(now, zone, daily::choices(&conn)?.hour).to_string();
    Ok(Read {
        found: focus::look_up(&conn, switches, typed, &earlier, pinned, now, zone)?,
        plan: focus::plan_section(&conn, &today)?,
        earlier,
        profile: preferences::preferences_preamble(&conn, PrefContext::global())?,
        threshold: db::retrieval_confidence_threshold(&conn),
    })
}

/// Stop the answer that is being written, in whichever window it was asked.
#[tauri::command]
pub fn stop_focus_answer(window: tauri::Window) -> Result<()> {
    require_changes_window(&window)?;
    window.state::<AppState>().focus_talk.stop();
    Ok(())
}

/// Change what is remembered, and tell the windows.
async fn change(
    window: tauri::Window,
    work: impl FnOnce(&rusqlite::Connection) -> Result<()> + Send + 'static,
) -> Result<Talk> {
    require_changes_window(&window)?;
    let app = window.app_handle().clone();
    spawn_blocking_result("the Focus box", move || {
        let state = app.state::<AppState>();
        work(&*state.conn()?)?;
        let _ = app.emit(CHANGED, ());
        talk(&state)
    })
    .await
}

/// Fold the last answer away. The next line starts afresh.
#[tauri::command]
pub async fn put_focus_answer_away(window: tauri::Window) -> Result<Talk> {
    change(window, focus::put_away).await
}

/// Forget every question and answer.
#[tauri::command]
pub async fn clear_focus_talk(window: tauri::Window) -> Result<Talk> {
    change(window, focus::clear).await
}

/// "Continue in Chat": a new chat that begins with the exchange, and with what its question went on from. From
/// then on it is an ordinary chat, which may search the web and sees nothing else of PM until it is allowed.
/// Answers with its id.
#[tauri::command]
pub async fn continue_focus_in_chat(window: tauri::Window, exchange: i64) -> Result<i64> {
    require_changes_window(&window)?;
    let app = window.app_handle().clone();
    let state = app.state::<AppState>();
    let epoch = state.store_epoch();
    let _hold = state.hold_same_vault_async(epoch).await?;
    into_a_chat(&state, exchange, Utc::now())
}

fn into_a_chat(state: &AppState, exchange: i64, now: chrono::DateTime<Utc>) -> Result<i64> {
    let (chat_id, pairs) = {
        let mut conn = state.conn()?;
        let zone = resolve_zone(&conn);
        let exchanges = focus::with_what_it_leans_on(&conn, exchange, zone, now)?;
        let title: String = exchanges[0].question.chars().take(48).collect();
        let tx = conn.transaction()?;
        tx.execute("INSERT INTO conversations(title) VALUES (?1)", [title])?;
        let chat_id = tx.last_insert_rowid();
        let mut pairs = Vec::new();
        for e in exchanges {
            // Without PM's links: a chat's own marks are its numbered sources.
            let answer = cite::unlinked(&e.answer);
            tx.execute(
                "INSERT INTO messages(conversation_id, role, content) VALUES (?1, 'user', ?2)",
                params![chat_id, e.question],
            )?;
            tx.execute(
                "INSERT INTO messages(conversation_id, role, content, model) \
                 VALUES (?1, 'assistant', ?2, ?3)",
                params![chat_id, answer, e.model],
            )?;
            pairs.push((e.question, answer, tx.last_insert_rowid()));
        }
        tx.commit()?;
        (chat_id, pairs)
    };
    for (question, answer, message) in pairs {
        // As in a chat, the rows are the backstop for a file that couldn't be written.
        if let Err(e) = chat::record_turn_pair(state, chat_id, &question, &answer, message) {
            eprintln!("chat: vault append for conversation {chat_id} failed ({e})");
        }
    }
    Ok(chat_id)
}

/// The exchange a new line may go on from, for the router.
pub(super) fn before_it(conn: &rusqlite::Connection) -> Result<Option<Exchange>> {
    Ok(focus::earlier(conn, Utc::now())?.pop())
}

#[cfg(test)]
mod tests {
    use super::*;

    fn a_store() -> (tempfile::TempDir, AppState) {
        let dir = tempfile::tempdir().unwrap();
        let state = AppState::for_tests(dir.path(), &"00".repeat(32));
        (dir, state)
    }

    #[test]
    fn one_question_at_a_time_and_only_in_the_vault_it_was_asked_in() {
        let talk = FocusTalk::default();
        talk.begin("what's on today?", 1).unwrap();
        assert!(talk.begin("and tomorrow?", 1).is_err());
        assert_eq!(talk.question(1).as_deref(), Some("what's on today?"));
        assert_eq!(talk.question(2), None);
        talk.end();
        assert_eq!(talk.question(1), None);
        assert!(talk.begin("and tomorrow?", 1).is_ok());
    }

    #[tokio::test]
    async fn a_stop_pressed_before_the_answer_listens_is_not_lost() {
        let talk = FocusTalk::default();
        talk.stop();
        let stop = talk.begin("what's on today?", 1).unwrap();
        talk.stop();
        tokio::time::timeout(std::time::Duration::from_secs(1), stop.notified())
            .await
            .unwrap();
    }

    /// The chat starts with the whole of what was said, in turns, without the links, and allowed to see
    /// nothing.
    #[test]
    fn a_chat_goes_on_from_an_answer_and_what_it_leaned_on() {
        let (_dir, state) = a_store();
        let now = Utc::now();
        let last = {
            let conn = state.conn().unwrap();
            let mut last = 0;
            for (question, answer) in [
                ("who is coming to the launch?", "Nobody yet."),
                (
                    "what's on my calendar on Wednesday?",
                    "The dentist [Dentist](#pm-open/event/e1 \"Open Dentist\").",
                ),
                ("and on Thursday?", "Nothing."),
            ] {
                let new = focus::New {
                    question,
                    answer,
                    model: "m",
                    local: true,
                    asked_at: now,
                    about_pm: None,
                };
                last = focus::keep(&conn, &new, now).unwrap().id;
            }
            last
        };
        let chat = into_a_chat(&state, last, now).unwrap();
        let conn = state.conn().unwrap();
        let said: Vec<(String, String)> = conn
            .prepare("SELECT role, content FROM messages WHERE conversation_id = ?1 ORDER BY id")
            .unwrap()
            .query_map([chat], |r| Ok((r.get(0)?, r.get(1)?)))
            .unwrap()
            .collect::<std::result::Result<_, _>>()
            .unwrap();
        let pair = |role: &str, text: &str| (role.to_owned(), text.to_owned());
        assert_eq!(
            said,
            [
                pair("user", "what's on my calendar on Wednesday?"),
                pair("assistant", "The dentist."),
                pair("user", "and on Thursday?"),
                pair("assistant", "Nothing."),
            ]
        );
        let access = crate::assistant::access::Answers::read(&conn, Some(chat)).unwrap();
        assert!(access.access().is_nothing());
        assert!(crate::chat::assert_user_turn_allowed(&conn, chat).is_ok());
    }
}
