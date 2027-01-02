// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

//! A question typed in the Focus box, answered under it (#1446): [`crate::assistant::focus`] says what is
//! asked and keeps the answers, and this asks. The box is on the Focus tab and in the small briefing window,
//! with the same exchanges in both, so one question is answered at a time and either window can stop it.
//!
//! The answer comes from the assistant's own model ([`Role::Assistant`]) and never another one's, and not
//! from the web: nothing here can search. What a chat looks up for the box is `assistant_lookup.rs`. The person
//! waits for it, so on a local model it goes before background work, as a chat does.

use std::collections::{BTreeSet, HashSet};
use std::future::Future;
use std::sync::{Arc, Mutex};

use chrono::{DateTime, Utc};
use rusqlite::params;
use serde::Serialize;
use tauri::ipc::Channel;
use tauri::{AppHandle, Emitter, Manager};
use tokio::sync::Notify;

use crate::assistant::bundle::{Gathered, Room};
use crate::assistant::focus::{self, Exchange, Sees, Turn};
use crate::assistant::health_yes::HealthYes;
use crate::assistant::lookup::FromWeb;
use crate::assistant::{access, cite, daily, for_chat, lookup, watch_lines, Switches};
use crate::blocking::spawn_blocking_result;
use crate::context_budget::est_messages_tokens_upper;
use crate::error::{Error, Result};
use crate::google_live;
use crate::llm_gateway::{
    self, ChatDelta, CloudProvider, LlmOutcome, LocalArm, Plan, Provider, Role,
};
use crate::openai_compat;
use crate::own_record::asked::{self, Step};
use crate::preferences::{self, PrefContext};
use crate::retrieval::{Citation, RetrievedChunk};
use crate::secret::Secret;
use crate::speech::tone::{without_tones, Piece, Tones};
use crate::speech::Speech;
use crate::{chat, tags, AppState};

use super::assistant_changes::require_changes_window;
use super::assistant_lookup::LookingUp;
use super::conversations::{gate_line, retrieve_grounding, web_sources, went_before, Connected};
use super::shared::resolve_zone;
use super::spend::log_usage;
use super::web_search::plain_words;

/// Told to every window when a question is asked, answered, stopped or cleared.
pub(super) const CHANGED: &str = "assistant://talk";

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

/// One exchange as the box shows it.
#[derive(Serialize)]
pub struct Shown {
    #[serde(flatten)]
    pub exchange: Exchange,
    /// The web pages the answer cites, while PM still has their addresses: Brave's terms don't allow keeping
    /// them.
    pub pages: Vec<Citation>,
    /// The line about what PM searched for, as long.
    pub searched: Option<String>,
}

impl Shown {
    fn of(state: &AppState, conn: &rusqlite::Connection, exchange: Exchange) -> Result<Self> {
        let (pages, searched) = match &exchange.web {
            Some(web) => web_sources(state, conn, web.message)?,
            None => (Vec::new(), None),
        };
        Ok(Self {
            exchange,
            pages,
            searched,
        })
    }
}

/// What the box shows.
#[derive(Serialize)]
pub struct Talk {
    /// The newest first.
    pub exchanges: Vec<Shown>,
    /// The question that is being answered now, asked in any window.
    pub running: Option<String>,
    /// The lines a chat is looking up, and those that failed, the oldest first.
    pub lookups: Vec<LookingUp>,
}

pub(super) fn talk(state: &AppState) -> Result<Talk> {
    let conn = state.conn()?;
    let exchanges = focus::all(&conn, Utc::now())?.into_iter();
    Ok(Talk {
        exchanges: exchanges
            .map(|e| Shown::of(state, &conn, e))
            .collect::<Result<_>>()?,
        running: state.focus_talk.question(state.store_epoch()),
        lookups: state.lookups.shown(state.store_epoch()),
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
/// then. `aloud`: it was said in a talk with PM, which reads the answer to them, in the tones that come with
/// the words.
#[tauri::command]
pub async fn ask_in_focus(
    window: tauri::Window,
    text: String,
    aloud: bool,
    on_words: Channel<Piece>,
) -> Result<Option<Exchange>> {
    require_changes_window(&window)?;
    let app = window.app_handle().clone();
    let typed = focus::typed(&text)?;
    let say = |piece: Piece| {
        let _ = on_words.send(piece);
    };
    let how = How {
        web: None,
        aloud,
        asked_at: Utc::now(),
    };
    in_turn(&app, &typed, answer(&app, &typed, how, &say)).await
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
    let answered = tokio::select! {
        answered = state.in_one_vault(Box::pin(work)) => answered.map(Some),
        // Dropping the answer drops its request.
        () = stop.notified() => Ok(None),
    };
    if matches!(answered, Ok(None)) {
        asked::step_in(app, typed, Step::Stopped, "");
    }
    asked::ended(app, typed, &answered);
    answered
}

/// What is read from the store before the model is asked.
struct Read {
    found: for_chat::Found,
    plan: Option<Gathered>,
    watched: Option<Gathered>,
    earlier: Vec<Exchange>,
    profile: Option<String>,
    threshold: f32,
    /// The chats that looked something up for this box.
    web_chats: BTreeSet<i64>,
    /// The chats whose words stay out of this one.
    told_of_mail: HashSet<i64>,
    /// Health figures are in it.
    health: bool,
}

/// What PM looked up for one line, and the model that is to read it.
struct Looked {
    plan: Plan,
    read: Read,
    chunks: Vec<RetrievedChunk>,
}

/// What one look-up may read beside the rest of PM.
#[derive(Clone, Copy)]
struct May {
    mail: bool,
    health: bool,
    moods: bool,
}

/// Whether an Ollama says that it hands this model on to its cloud, or to another computer. A server that doesn't
/// answer, or is no Ollama, runs what it has itself.
async fn hands_on(own: &LocalArm) -> bool {
    let token = own.token.as_ref().map(Secret::expose);
    let all = openai_compat::ollama_tags(&own.base_url, token).await;
    let is_it = |name: &str| {
        name.eq_ignore_ascii_case(&own.model)
            || name
                .strip_suffix(":latest")
                .is_some_and(|n| n.eq_ignore_ascii_case(&own.model))
    };
    all.is_some_and(|all| all.iter().any(|tag| tag.remote && is_it(&tag.name)))
}

/// The models a line goes to, and whether the person's health figures go with it: only for a question about
/// them, once they let the assistant see them, and then to no company they didn't name. With nobody left to
/// answer it goes the usual way without them, and the answer says why.
fn with_health(plan: Plan, about_health: bool, yes: &HealthYes, handed_on: bool) -> (Plan, bool) {
    if !(about_health && yes.on) {
        return (plan, false);
    }
    match yes.narrow(plan, handed_on) {
        Ok(plan) => (plan, true),
        Err(plan) => (*plan, false),
    }
}

/// What a line is looked up for.
#[derive(Clone, Copy)]
enum Use {
    /// The words of a search on the web.
    Web,
    Answer {
        /// The company that reads it aloud, where one does.
        voice: Option<CloudProvider>,
    },
}

impl Use {
    /// Whether the person's health figures may be in it. Who reads them aloud is told them too.
    fn lets_health(self, yes: &HealthYes) -> bool {
        match self {
            Use::Web => false,
            Use::Answer { voice } => yes.on && voice.is_none_or(|by| yes.lets(by)),
        }
    }
}

/// Look in all the person lets the assistant read, for one line. For the web, nothing of a mail is in it, nor what
/// a chat wrote that was told of one, and no health figure.
async fn look(app: &AppHandle, typed: &str, what_for: Use) -> Result<Looked> {
    let state = app.state::<AppState>();
    let now = Utc::now();
    let device = crate::location::commands::this_device(app)?;
    let plan = llm_gateway::resolve_plan(app, Role::Assistant)?
        .ok_or_else(|| Error::Other(llm_gateway::no_provider_message_for(app, Role::Assistant)))?
        .while_somebody_waits();

    let (pinned, before, about_health, yes) = {
        let conn = state.conn()?;
        let yes = HealthYes::read(&conn, &device)?;
        if !Switches::read(&conn, &device)?.on {
            return Err(Error::Other(
                "The assistant is off on this computer. Turn it on in Settings, under Assistant."
                    .into(),
            ));
        }
        let today = crate::clock::today_in_at(resolve_zone(&conn), now);
        let earlier = focus::earlier(&conn, now)?;
        // A question that was answered from health figures goes along with no other search.
        let others = earlier.iter().rev().filter(|e| !e.health);
        (
            tags::resolve_mentions(&conn, &tags::parse_mentions(typed))?,
            went_before(&conn, others.map(|e| e.question.as_str()), None)?,
            focus::is_about_health(typed, &earlier, today, yes.moods),
            yes,
        )
    };
    let about_health = about_health && what_for.lets_health(&yes);
    let handed_on = match plan.own_server().filter(|_| about_health) {
        Some(own) => hands_on(own).await,
        None => false,
    };
    let (plan, health) = with_health(plan, about_health, &yes, handed_on);
    let may = May {
        mail: !matches!(what_for, Use::Web),
        health,
        moods: health && yes.moods,
    };
    let files = retrieve_grounding(
        app,
        typed.to_owned(),
        None,
        pinned.clone(),
        None,
        before,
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
            read(&app, &device, &typed, &pinned, may, now)
        })
    };
    let epoch = state.store_epoch();
    let look = async {
        let mut read = look.await?;
        // Words that go to a search are made without what lies at Google, as without mail.
        if may.mail {
            let own = google_live::look_in_own(|| state.conn(), &read.found.at_google).await;
            let conn = state.conn()?;
            state.check_same_vault(epoch)?;
            if read.found.add_from_google(&conn, &own).is_err() {
                eprintln!("focus: what Google found couldn't be added; answering without it");
            }
        }
        Ok::<_, Error>(read)
    };
    let (files, read) = tokio::join!(files, look);
    let read = read?;
    let files = files.without_chats(&read.told_of_mail);
    let mut chunks = files.worth_showing(read.threshold, read.found.asks_for_files());
    // What the web said to an earlier line doesn't come back as one of the person's own chats.
    chunks.retain(|c| {
        !c.conversation_id
            .is_some_and(|id| read.web_chats.contains(&id))
    });
    Ok(Looked { plan, read, chunks })
}

/// The words for a search that needs something PM knows ([`lookup::words_request`]), for the person to read.
/// `None` when there is nothing to search for.
pub(super) async fn words_for(app: &AppHandle, typed: &str) -> Result<Option<String>> {
    let state = app.state::<AppState>();
    // Nothing from a mail may end up in a search.
    let Looked { plan, read, chunks } = look(app, typed, Use::Web).await?;
    let room = match llm_gateway::prompt_ceiling_for(app, &plan) {
        Some(ceiling) => {
            let empty = lookup::words_request(typed, "");
            let words = empty.iter().map(|m| m.content.as_str());
            ceiling - est_messages_tokens_upper(words)
        }
        None => i64::MAX,
    };
    let (beside, tokens) = focus::beside(None, None, focus::passages(&chunks));
    let part = read.found.cited(beside, tokens, Room::of(room));
    let messages = lookup::words_request(typed, &part.text);
    let shape = lookup::words_shape();
    let LlmOutcome { completion, meta } =
        llm_gateway::complete(app, &plan, &messages, false, Some(&shape)).await?;
    let model = completion
        .model
        .as_deref()
        .or(Some(plan.primary_model_id()));
    log_usage(
        &*state.conn()?,
        "background",
        model,
        &completion.usage,
        &meta,
    );
    let words = completion.usable_text().map(lookup::read_words);
    match words {
        Some(Ok(words)) => Ok(words.map(|w| plain_words(&w)).filter(|w| !w.is_empty())),
        _ => Err(Error::Other(
            "The assistant's reply can't be used. Try again, or type what to search for.".into(),
        )),
    }
}

/// How one line is answered.
pub(super) struct How<'a> {
    /// What a chat found on the web for it, where it did.
    pub web: Option<(&'a str, &'a FromWeb)>,
    /// The answer is read aloud.
    pub aloud: bool,
    pub asked_at: DateTime<Utc>,
}

/// Answer one line from what PM knows.
pub(super) async fn answer(
    app: &AppHandle,
    typed: &str,
    how: How<'_>,
    say: &(impl Fn(Piece) + Send + Sync),
) -> Result<Exchange> {
    let How {
        web,
        aloud,
        asked_at,
    } = how;
    let state = app.state::<AppState>();
    let speech = app.state::<Speech>();
    let voice = aloud.then(|| speech.aloud());
    let tone = voice.as_ref().is_some_and(|v| v.takes_tone());
    let voice = voice.and_then(|v| v.by.company());
    let Looked { plan, read, chunks } = look(app, typed, Use::Answer { voice }).await?;
    let health = read.health;
    let mut turn = Turn {
        typed,
        earlier: read.earlier,
        profile: read.profile.as_deref(),
        web: web.map(|(text, _)| text),
        aloud,
        tone,
    };
    let room: Room = turn.room(llm_gateway::prompt_ceiling_for(app, &plan));
    let (beside, tokens) = focus::beside(read.plan, read.watched, focus::passages(&chunks));
    let part = read.found.cited(beside, tokens, room);
    let messages = turn.messages(&part.text);
    // All it was given to read: a word in brackets that stands there is a quotation, and no tone.
    let given = messages.last().map_or("", |m| m.content.as_str());

    let mut tones = Tones::new(given);
    let LlmOutcome { completion, meta } =
        llm_gateway::stream_chat(app, &plan, &messages, None, false, |delta| match delta {
            ChatDelta::Answer(words) if tone => tones.take(words, &mut |piece| say(piece)),
            ChatDelta::Answer(words) => say(Piece::words(words)),
            _ => {}
        })
        .await?;
    tones.end(&mut |piece| say(piece));

    let model = completion
        .model
        .clone()
        .unwrap_or_else(|| plan.primary_model_id().to_owned());
    // The model may have taken minutes, and the vault's key may be changing by now: what it cost and what it
    // said then both go into the vault as it is afterwards.
    let _hold = state.hold_vault_async().await?;
    let conn = state.conn()?;
    log_usage(&conn, "background", Some(&model), &completion.usage, &meta);
    let written = match tone {
        true => without_tones(&completion.text, given),
        false => completion.text.clone(),
    };
    let written = written.trim();
    if written.is_empty() || completion.usage.refused {
        return Err(Error::Other(format!(
            "The assistant's reply can't be used: {}.",
            completion.unusable_reason().unwrap_or("it came back empty")
        )));
    }
    let written = focus::ids_behind(written, &part.refs);
    let written = if completion.truncated {
        written
    } else {
        focus::names_what_it_counts(&written, &read.found.then, &part.refs)
    };
    let mut said = cite::link(&written, &part.refs);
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
            web: web.map(|(_, from)| from),
            health,
            // A look-up doesn't know whether its question was said aloud.
            typed: !aloud && web.is_none(),
        },
        Utc::now(),
    )
}

fn read(
    app: &AppHandle,
    device: &str,
    typed: &str,
    pinned: &[String],
    may: May,
    now: chrono::DateTime<Utc>,
) -> Result<Read> {
    let state = app.state::<AppState>();
    let conn = state.conn()?;
    let zone = resolve_zone(&conn);
    let mut earlier = focus::earlier(&conn, now)?;
    if !may.health {
        // An answer with health figures in it goes only where the figures may.
        earlier.retain(|e| !e.health);
    }
    let before = earlier.last().map(|e| e.question.as_str());
    let switches = Switches::read(&conn, device)?;
    let sees = Sees {
        contacts: switches.contacts,
        mail: may.mail,
        health: may.health,
        moods: may.moods,
    };
    let today = daily::plan_day(now, zone, daily::choices(&conn)?.hour).to_string();
    Ok(Read {
        found: focus::look_up(&conn, sees, typed, &earlier, pinned, now, zone)?,
        plan: focus::plan_section(&conn, &today)?,
        watched: watch_lines::section(&conn, typed, before, now, zone)?,
        earlier,
        profile: preferences::preferences_preamble(&conn, PrefContext::global())?,
        threshold: gate_line(&conn),
        web_chats: lookup::all(&conn)?,
        health: may.health,
        told_of_mail: match may.mail {
            true => HashSet::new(),
            false => access::told_of_mail(&conn)?,
        },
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
        // What was looked up has its chat.
        if let Some(web) = exchanges.last().and_then(|e| e.web.as_ref()) {
            return chat_of(&conn, web);
        }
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
    let last = pairs.last().map(|(_, _, message)| *message);
    for (question, answer, message) in pairs {
        // As in a chat, the rows are the backstop for a file that couldn't be written.
        if let Err(e) = chat::record_turn_pair(state, chat_id, &question, &answer, message) {
            eprintln!("chat: vault append for conversation {chat_id} failed ({e})");
        }
    }
    // What was typed in Focus is read by the assistant's own model only (`chat_prefs.rs`), not as part of a chat.
    if let Some(last) = last {
        crate::chat_prefs::came_from_focus(&*state.conn()?, chat_id, last)?;
    }
    Ok(chat_id)
}

fn chat_of(conn: &rusqlite::Connection, web: &FromWeb) -> Result<i64> {
    let sql = "SELECT EXISTS(SELECT 1 FROM conversations WHERE id = ?1)";
    if conn.query_row(sql, [web.chat], |r| r.get(0))? {
        return Ok(web.chat);
    }
    Err(Error::Other("That chat isn't there any more.".into()))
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

    /// Figures go along for a question about them alone, and with them nobody is asked who may not have them.
    #[test]
    fn health_goes_only_with_its_question_and_to_who_may_have_it() {
        use crate::assistant::health_yes::Company;
        use crate::llm_gateway::RoutePlan;
        let plan = |model: &str| {
            Plan::Route(RoutePlan::LocalOnly(LocalArm {
                role: Role::Assistant,
                base_url: "http://127.0.0.1:1".into(),
                model: model.into(),
                token: None,
                waited_for: false,
            }))
        };
        let yes = |on: bool, companies: &[Company]| HealthYes {
            on,
            moods: false,
            companies: companies.to_vec(),
        };
        let goes = |model: &str, about: bool, yes: &HealthYes| {
            with_health(plan(model), about, yes, false).1
        };
        assert!(goes("llama3", true, &yes(true, &[])));
        assert!(!goes("llama3", false, &yes(true, &[])));
        assert!(!goes("llama3", true, &yes(false, &[Company::Ollama])));
        // Ollama's cloud is no computer of theirs.
        assert!(!goes("gpt-oss:cloud", true, &yes(true, &[])));
        assert!(goes("gpt-oss:cloud", true, &yes(true, &[Company::Ollama])));
        // Nor is one that Ollama hands on under another name.
        assert!(!with_health(plan("mine"), true, &yes(true, &[]), true).1);
        assert!(with_health(plan("mine"), true, &yes(true, &[Company::Ollama]), true).1);
    }

    /// A company that reads an answer aloud is told what is in it, so it needs its own yes.
    #[test]
    fn health_is_read_aloud_only_by_who_may_have_it() {
        use crate::assistant::health_yes::Company;
        let yes = |on: bool, companies: &[Company]| HealthYes {
            on,
            moods: false,
            companies: companies.to_vec(),
        };
        let by = |voice: Option<CloudProvider>| Use::Answer { voice };
        let all = yes(true, &[Company::OpenRouter, Company::Gemini]);
        assert!(by(None).lets_health(&yes(true, &[])));
        assert!(!by(None).lets_health(&yes(false, &[])));
        assert!(!by(Some(CloudProvider::OpenRouter)).lets_health(&yes(true, &[Company::Gemini])));
        assert!(by(Some(CloudProvider::OpenRouter)).lets_health(&all));
        assert!(!by(Some(CloudProvider::ElevenLabs)).lets_health(&all));
        assert!(!Use::Web.lets_health(&all));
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
                    web: None,
                    health: false,
                    typed: false,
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
        // Who reads chats for what is worth remembering doesn't read what was typed in Focus.
        let unread: i64 = conn
            .query_row(
                "SELECT COUNT(*) FROM messages m JOIN chat_sessions s USING (conversation_id) \
                  WHERE m.conversation_id = ?1 \
                    AND m.id > IFNULL(s.prefs_covers_up_to_turn_id, 0)",
                [chat],
                |r| r.get(0),
            )
            .unwrap();
        assert_eq!(unread, 0);
        let access = crate::assistant::access::Answers::read(&conn, Some(chat)).unwrap();
        assert!(access.access().is_nothing());
        assert!(crate::chat::assert_user_turn_allowed(&conn, chat).is_ok());
    }
}
