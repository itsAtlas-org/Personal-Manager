// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

//! A line from the Focus box that a chat looks up on the web (#1446): [`crate::assistant::lookup`] says what
//! passes between the two, and this starts the chat, waits for it and brings its answer back.
//!
//! It runs apart from the box, which stays free for the next line, and up to [`MOST`] run at once. A search
//! starts from a press here ("Search"), or by itself where the person lets PM decide when to search; nothing
//! a model wrote starts one. The search is the chat's own (`conversations::send`), under its rules: the same
//! switches, the same key, the same models and limits.

use std::sync::{Arc, Mutex};

use chrono::{DateTime, Utc};
use serde::Serialize;
use tauri::ipc::Channel;
use tauri::{AppHandle, Emitter, Manager};
use tokio::sync::Notify;

use crate::assistant::focus::{self, Exchange, New};
use crate::assistant::lookup::{self, FromWeb};
use crate::error::{Error, Result};
use crate::location::commands::this_device;
use crate::own_record::asked::{self, Step};
use crate::{clock, AppState};

use super::assistant_changes::require_changes_window;
use super::assistant_focus::{answer, talk, words_for, How, Talk, CHANGED};
use super::conversations::{forget_conversation, send, Lookup, Sending};
use super::shared::resolve_zone;
use super::web_search::{has_a_key, plain_words, web_switches};

/// Told to every window when one has ended by itself, answered or not, for the mark on the Focus tab.
const LOOKED_UP: &str = "assistant://looked-up";

/// How many are looked up at once.
const MOST: usize = 3;

/// One line that is being looked up, or that failed.
#[derive(Clone)]
struct Looking {
    id: u64,
    epoch: u64,
    /// As the person typed it.
    question: String,
    /// What the chat was asked, where the assistant wrote it.
    words: Option<String>,
    /// The answer is to be put together with what PM knows.
    both: bool,
    /// Exactly these words are searched for, because the person read them and pressed Search.
    shown: bool,
    asked_at: DateTime<Utc>,
    chat: i64,
    /// The chat was started for it.
    fresh: bool,
    stop: Arc<Notify>,
    failed: Option<String>,
}

/// The same, as the box shows it.
#[derive(Serialize)]
pub struct LookingUp {
    pub id: u64,
    pub question: String,
    pub words: Option<String>,
    pub chat: i64,
    /// Why there is no answer. Not set while it runs.
    pub failed: Option<String>,
}

/// What chats are looking up for the Focus box (`AppState::lookups`).
#[derive(Default)]
pub struct Lookups(Mutex<Shelf>);

#[derive(Default)]
struct Shelf {
    last: u64,
    each: Vec<Looking>,
}

impl Lookups {
    fn lock(&self) -> std::sync::MutexGuard<'_, Shelf> {
        self.0.lock().unwrap_or_else(|held| held.into_inner())
    }

    /// Those of the vault that is open.
    pub(super) fn shown(&self, epoch: u64) -> Vec<LookingUp> {
        let shelf = self.lock();
        let here = shelf.each.iter().filter(|l| l.epoch == epoch);
        here.map(|l| LookingUp {
            id: l.id,
            question: l.question.clone(),
            words: l.words.clone(),
            chat: l.chat,
            failed: l.failed.clone(),
        })
        .collect()
    }

    fn check_room(&self, epoch: u64) -> Result<()> {
        let running = |l: &&Looking| l.epoch == epoch && l.failed.is_none();
        if self.lock().each.iter().filter(running).count() < MOST {
            return Ok(());
        }
        Err(Error::Other(format!(
            "PM is looking up {MOST} things already. Wait for one, or stop it."
        )))
    }

    /// Whether something is being looked up, or failed, in this chat.
    fn is_in(&self, chat: i64, epoch: u64) -> bool {
        let shelf = self.lock();
        shelf
            .each
            .iter()
            .any(|l| l.epoch == epoch && l.chat == chat)
    }

    fn add(&self, mut one: Looking) -> Looking {
        let mut shelf = self.lock();
        shelf.last += 1;
        one.id = shelf.last;
        // What belongs to a vault that is closed now shows nowhere and can't go on.
        shelf.each.retain(|l| l.epoch == one.epoch);
        shelf.each.push(one.clone());
        one
    }

    fn take(&self, id: u64, epoch: u64) -> Option<Looking> {
        let mut shelf = self.lock();
        let at = shelf
            .each
            .iter()
            .position(|l| l.id == id && l.epoch == epoch)?;
        Some(shelf.each.remove(at))
    }

    fn fail(&self, id: u64, why: String) {
        if let Some(l) = self.lock().each.iter_mut().find(|l| l.id == id) {
            l.failed = Some(why);
        }
    }

    /// Run a failed one again. `None` when it isn't there, or runs.
    fn again(&self, id: u64, epoch: u64) -> Option<Looking> {
        let mut shelf = self.lock();
        let one = shelf
            .each
            .iter_mut()
            .find(|l| l.id == id && l.epoch == epoch && l.failed.is_some())?;
        one.failed = None;
        one.stop = Arc::new(Notify::new());
        Some(one.clone())
    }
}

/// Look a line up. `words` are what the assistant wrote for it and the person read, for a question that needs
/// what PM knows as well. Without a press (`pressed`) it needs the person's yes to searches PM decides on.
#[tauri::command]
pub async fn look_up(
    window: tauri::Window,
    text: String,
    words: Option<String>,
    pressed: bool,
) -> Result<Talk> {
    require_changes_window(&window)?;
    let app = window.app_handle().clone();
    let question = focus::typed(&text)?;
    let words = words
        .map(|w| plain_words(&w))
        .map(|w| if w.is_empty() { Err(nothing()) } else { Ok(w) })
        .transpose()?;
    let state = app.state::<AppState>();
    state.mark_user_activity();
    if !has_a_key() {
        return Err(Error::Other(
            "PM can't search the web yet. Add a Brave key in Settings > Search.".into(),
        ));
    }
    let device = this_device(&app)?;
    let epoch = state.store_epoch();
    let _hold = state.hold_same_vault_async(epoch).await?;
    let one = {
        let conn = state.conn()?;
        let (on, auto) = web_switches(&conn, Some(&device))?;
        if !on {
            return Err(Error::Other(
                "Web search is turned off in Settings > Search.".into(),
            ));
        }
        if !may_go(pressed, words.is_some(), auto) {
            return Err(Error::Other("PM asks before it searches the web.".into()));
        }
        state.lookups.check_room(epoch)?;
        let before = match words {
            None => goes_on_in(&state, &conn, &question)?,
            Some(_) => None,
        };
        let line = words.as_deref().unwrap_or(&question);
        let chat = before.map_or_else(|| lookup::start(&conn, line), Ok)?;
        state.lookups.add(Looking {
            id: 0,
            epoch,
            both: words.is_some(),
            shown: pressed && before.is_none(),
            question,
            words,
            asked_at: Utc::now(),
            chat,
            fresh: before.is_none(),
            stop: Arc::new(Notify::new()),
            failed: None,
        })
    };
    run(&app, one);
    talk(&state)
}

/// Whether a search may go: after a press, or by itself (`auto`) for the person's own line. What the assistant
/// wrote is always read first.
fn may_go(pressed: bool, written: bool, auto: bool) -> bool {
    pressed || (auto && !written)
}

fn nothing() -> Error {
    Error::Other("There is nothing to search for.".into())
}

/// The chat a line like "and on Friday?" goes on in: the last one's, while it is as Focus left it. The model
/// there writes the search from what was typed in it.
pub(super) fn goes_on_in(
    state: &AppState,
    conn: &rusqlite::Connection,
    typed: &str,
) -> Result<Option<i64>> {
    let now = Utc::now();
    let last = focus::earlier(conn, now)?.pop();
    let Some(web) = last.and_then(|e| e.web).filter(|w| !w.both) else {
        return Ok(None);
    };
    let today = clock::today_in_at(resolve_zone(conn), now);
    let goes_on = focus::leans(typed, today)
        && !state.lookups.is_in(web.chat, state.store_epoch())
        && lookup::is_as_left(conn, web.chat, web.message)?;
    Ok(goes_on.then_some(web.chat))
}

/// Let it run by itself: the box is free, and either window shows what comes.
fn run(app: &AppHandle, one: Looking) {
    let _ = app.emit(CHANGED, ());
    let app = app.clone();
    tauri::async_runtime::spawn(async move {
        let state = app.state::<AppState>();
        let done = state
            .in_one_vault(async {
                state.check_same_vault(one.epoch)?;
                tokio::select! {
                    found = Box::pin(find(&app, &one)) => found.map(Some),
                    // Dropping the reply drops its request.
                    () = one.stop.notified() => Ok(None),
                }
            })
            .await;
        match done {
            Ok(Some(_)) => {
                state.lookups.take(one.id, one.epoch);
                let _ = app.emit(LOOKED_UP, ());
            }
            // Stopped: whoever pressed Stop has taken it away.
            Ok(None) => {}
            Err(_) if state.store_epoch() != one.epoch => {
                state.lookups.take(one.id, one.epoch);
            }
            Err(e) => {
                asked::step_in(&app, &one.question, Step::Failed, &e.to_string());
                state.lookups.fail(one.id, e.to_string());
                let _ = app.emit(LOOKED_UP, ());
            }
        }
        let _ = app.emit(CHANGED, ());
    });
}

/// Ask the chat, and keep what it said as the answer in Focus.
async fn find(app: &AppHandle, one: &Looking) -> Result<Exchange> {
    let kind = if one.shown {
        Lookup::Shown
    } else {
        Lookup::Typed
    };
    let line = one.words.as_deref().unwrap_or(&one.question).to_owned();
    // Nobody watches it being written.
    let nobody = Channel::new(|_| Ok(()));
    let sent = Box::pin(send(
        app.clone(),
        one.chat,
        line,
        Sending::lookup(kind),
        nobody,
    ))
    .await?;
    let web = FromWeb {
        chat: one.chat,
        message: sent.message_id,
        both: one.both,
        words: one.words.clone(),
    };
    if one.both {
        let beside = lookup::beside(&sent.content);
        let how = How {
            web: Some((beside.as_str(), &web)),
            aloud: false,
            asked_at: one.asked_at,
        };
        let put_together = answer(app, &one.question, how, &|_: &str| {});
        match Box::pin(put_together).await {
            Ok(exchange) => return Ok(exchange),
            // The web's half is there and was paid for.
            Err(e) => eprintln!("assistant: a web answer stays on its own ({e})"),
        }
    }
    let state = app.state::<AppState>();
    let _hold = state.hold_same_vault_async(one.epoch).await?;
    let conn = state.conn()?;
    focus::keep(
        &conn,
        &New {
            question: &one.question,
            answer: &lookup::gist(&sent.content),
            model: &sent.model,
            local: sent.local,
            asked_at: one.asked_at,
            about_pm: None,
            web: Some(&FromWeb { both: false, ..web }),
            health: false,
            typed: false,
        },
        Utc::now(),
    )
}

/// Stop one, or put a failed one away. A chat that was started for it and has no answer goes with it.
#[tauri::command]
pub async fn stop_lookup(window: tauri::Window, id: u64) -> Result<Talk> {
    require_changes_window(&window)?;
    let app = window.app_handle().clone();
    let state = app.state::<AppState>();
    let epoch = state.store_epoch();
    if let Some(one) = state.lookups.take(id, epoch) {
        one.stop.notify_one();
        let _hold = state.hold_same_vault_async(epoch).await?;
        let conn = state.conn()?;
        if one.fresh && lookup::is_empty(&conn, one.chat)? {
            forget_conversation(&state, &conn, one.chat)?;
        }
    }
    let _ = app.emit(CHANGED, ());
    talk(&state)
}

/// Try a failed one again, in the same chat: a search that was paid for is used again there.
#[tauri::command]
pub async fn retry_lookup(window: tauri::Window, id: u64) -> Result<Talk> {
    require_changes_window(&window)?;
    let app = window.app_handle().clone();
    let state = app.state::<AppState>();
    let epoch = state.store_epoch();
    state.lookups.check_room(epoch)?;
    if let Some(one) = state.lookups.again(id, epoch) {
        run(&app, one);
    }
    talk(&state)
}

/// The words the assistant would search for, for a line that needs the web and something PM knows. Nothing is
/// sent to the web. `None` when PM can answer it alone.
#[tauri::command]
pub async fn words_to_look_up(window: tauri::Window, text: String) -> Result<Option<String>> {
    require_changes_window(&window)?;
    let app = window.app_handle().clone();
    let typed = focus::typed(&text)?;
    let state = app.state::<AppState>();
    state.mark_user_activity();
    state.in_one_vault(Box::pin(words_for(&app, &typed))).await
}

#[cfg(test)]
#[path = "assistant_lookup_tests.rs"]
mod tests;
