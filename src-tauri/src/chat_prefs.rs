// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

//! The Archivist reads what the person typed, once a conversation has gone quiet, and keeps what will matter later
//! (#145, #1715). What counts, and why a sentence is believed, is [`crate::assistant::noticed`]; this finds what is
//! new, asks the model and puts the answer into the store.
//!
//!   * **Only what the person typed.** Of a chat their side, never an answer or what PM looked up; of the Focus box
//!     the questions PM knows were typed there, and none about their health figures.
//!   * **Each line once.** `chat_sessions.prefs_covers_up_to_turn_id` and [`FOCUS_READ_TO`] say how far each was read.
//!     They move in the write that lands what was found, so a failure reads the same lines again later and nothing is
//!     noticed twice.
//!   * **Chats are read by the Background model. What was typed in Focus is read by the assistant's own model only,**
//!     because the Background one may belong to another company.
//!   * **One call for a conversation with nothing in it,** a second about what was found, one where that names a day, and
//!     one where PM keeps something it could go against ([`go_against`]). None at all where no sentence could be about the person.
//!
//! It works in the background and never speaks up. What it kept is shown as saved where it was said, with Undo, and
//! what it isn't sure of waits there and in Teach.

use std::collections::HashMap;
use std::time::{Duration, Instant};

use chrono::{DateTime, NaiveDate, NaiveDateTime, Utc};
use rusqlite::{params, Connection, OptionalExtension};
use tauri::{AppHandle, Emitter, Manager};

use crate::assistant::changes::{self, Change, From, Now, Origin};
use crate::assistant::memories::{self, Said};
use crate::assistant::noticed::{self, Noticed, Talk};
use crate::assistant::{against, focus, Switches};
use crate::error::{Error, Result};
use crate::llm_gateway::{self, LlmOutcome, Role};
use crate::openrouter::ChatMessage;
use crate::preferences::{self, DraftPreference};
use crate::reply_shape::ReplyShape;
use crate::{chat, clock, entities, AppState};

/// A conversation nobody wrote in for this long is over, for now: what was said and taken back is all there.
const QUIET_MINUTES: i64 = 10;
/// What was typed longer ago than this may have changed since, so PM asks. It is read that late where there was no model.
const FRESH_DAYS: i64 = 30;
/// How often PM looks whether one has gone quiet. It is one small query.
const LOOK_EVERY: Duration = Duration::from_secs(120);
/// The most lines one request reads. What is left is read at the next look.
const LINES_MOST: usize = 40;
/// How long one that couldn't be read is left alone, twice as long each time it fails again.
const AGAIN_AFTER: Duration = Duration::from_secs(60 * 60);
/// How far the questions typed in the Focus box were read: an id of `assistant_exchanges`. A row of `settings`.
pub(crate) const FOCUS_READ_TO: &str = "focus_noticed_up_to";

/// Where something was typed.
#[derive(Clone, Copy, Debug, PartialEq, Eq, Hash)]
enum Place {
    Chat(i64),
    Focus,
}

impl Place {
    /// Whose model reads it.
    fn role(self) -> Role {
        match self {
            Place::Chat(_) => Role::Background,
            Place::Focus => Role::Assistant,
        }
    }

    /// What the spend is logged under.
    fn spent_on(self) -> &'static str {
        match self {
            Place::Chat(_) => "chat_prefs",
            Place::Focus => "background",
        }
    }
}

/// One line the person typed.
struct Line {
    words: String,
    /// The reply to it in a chat, or the id of the question in Focus: how far reading it gets.
    read_to: i64,
    written: DateTime<Utc>,
}

/// The chats that have gone quiet with something in them that wasn't read.
fn quiet_chats(conn: &Connection) -> Result<Vec<i64>> {
    let mut stmt = conn.prepare(
        "SELECT s.conversation_id FROM chat_sessions s \
         WHERE EXISTS (SELECT 1 FROM messages m \
                       WHERE m.conversation_id = s.conversation_id AND m.role = 'assistant' \
                         AND m.id > COALESCE(s.prefs_covers_up_to_turn_id, 0)) \
           AND NOT EXISTS (SELECT 1 FROM messages m \
                           WHERE m.conversation_id = s.conversation_id \
                             AND datetime(m.created_at) > datetime('now', ?1)) \
         ORDER BY s.prefs_covers_up_to_turn_id, s.conversation_id",
    )?;
    let quiet = format!("-{QUIET_MINUTES} minutes");
    let rows = stmt.query_map([quiet], |r| r.get(0))?;
    Ok(rows.collect::<rusqlite::Result<_>>()?)
}

/// The new lines of a chat, the oldest first. A stored time is UTC without saying so.
fn chat_lines(conn: &Connection, chat: i64) -> Result<Vec<Line>> {
    let sql = "SELECT prefs_covers_up_to_turn_id FROM chat_sessions WHERE conversation_id = ?1";
    let read: Option<Option<i64>> = conn.query_row(sql, [chat], |r| r.get(0)).optional()?;
    let Some(read) = read else {
        return Ok(Vec::new());
    };
    let pairs = chat::completed_turn_pairs_after(conn, chat, read)?;
    let lines = pairs.into_iter().take(LINES_MOST).map(|pair| Line {
        words: pair.user,
        read_to: pair.turn_id,
        written: NaiveDateTime::parse_from_str(&pair.at, "%Y-%m-%d %H:%M:%S")
            .map_or_else(|_| Utc::now(), |at| at.and_utc()),
    });
    Ok(lines.collect())
}

/// The new questions typed in Focus, where the last one is long enough ago. The first time there is nothing to read:
/// PM starts with what is typed from then on.
fn focus_lines(conn: &Connection, now: DateTime<Utc>) -> Result<Vec<Line>> {
    let read = crate::db::get_setting(conn, FOCUS_READ_TO)?.and_then(|n| n.parse().ok());
    let Some(read) = read else {
        let last = focus::last_id(conn)?;
        crate::db::set_setting(conn, FOCUS_READ_TO, &last.to_string())?;
        return Ok(Vec::new());
    };
    let typed = focus::typed_after(conn, read)?;
    let quiet = now - chrono::Duration::minutes(QUIET_MINUTES);
    if typed.iter().any(|t| t.at > quiet) {
        return Ok(Vec::new());
    }
    let lines = typed.into_iter().take(LINES_MOST).map(|t| Line {
        words: t.own.unwrap_or_default(),
        read_to: t.id,
        written: t.at,
    });
    Ok(lines.collect())
}

/// The next time what was read up to `to` isn't read again.
fn read_up_to(conn: &Connection, place: Place, to: i64) -> Result<()> {
    match place {
        Place::Chat(chat) => {
            conn.execute(
                "UPDATE chat_sessions SET prefs_covers_up_to_turn_id = ?1 WHERE conversation_id = ?2",
                params![to, chat],
            )?;
            Ok(())
        }
        Place::Focus => crate::db::set_setting(conn, FOCUS_READ_TO, &to.to_string()),
    }
}

/// The line of `chat` that `reply` answers came from Focus, so it isn't read as part of the chat, and neither is what
/// stands before it: a chat made from Focus, or for a look-up of it, begins with such lines.
pub(crate) fn came_from_focus(conn: &Connection, chat: i64, reply: i64) -> Result<()> {
    read_up_to(conn, Place::Chat(chat), reply)
}

/// The user's message that `reply` answers.
fn message_before(conn: &Connection, conversation_id: i64, reply: i64) -> Result<Option<i64>> {
    Ok(conn.query_row(
        "SELECT MAX(id) FROM messages WHERE conversation_id = ?1 AND role = 'user' AND id < ?2",
        params![conversation_id, reply],
        |r| r.get(0),
    )?)
}

/// The one project of the person's that `words` name, as it is written. Only for how something is to be done: that
/// somebody lives in a place a project is called after makes it nothing of the project's.
fn project_in(words: &str, projects: &[String]) -> Option<String> {
    let mut named = projects.iter().filter(|name| {
        name.chars().count() >= 3
            && words.match_indices(name.as_str()).any(|(at, _)| {
                let word = |c: Option<char>| {
                    c.is_some_and(|c| crate::lang::is_word_char(c) && !crate::lang::is_unspaced(c))
                };
                let behind = &words[at + name.len()..];
                !word(words[..at].chars().next_back()) && !word(behind.chars().next())
            })
    });
    let one = named.next()?;
    named.next().is_none().then(|| one.clone())
}

/// What was noticed, as a draft: the sentence itself, with nothing added to it.
fn draft_of(one: &Noticed, projects: &[String]) -> DraftPreference {
    let how = matches!(one.is, noticed::Is::Preference | noticed::Is::Decision);
    let project = how.then(|| project_in(&one.words, projects)).flatten();
    DraftPreference {
        scope: match project {
            Some(_) => preferences::SCOPE_PROJECT,
            None => preferences::SCOPE_GLOBAL,
        }
        .into(),
        project_name: project,
        value: one.words.clone(),
        kind: one.is.kind().map(str::to_owned),
        ends_on: one.until.clone(),
        ..DraftPreference::default()
    }
}

/// Something noticed, and what PM's code made out about it.
struct Found {
    draft: DraftPreference,
    /// How far reading the line it stands in got ([`Line::read_to`]).
    line: i64,
    /// What PM keeps that it goes against.
    old: Option<i64>,
    sure: bool,
}

/// Whether PM knows it already, only written differently. Where a day is named, another day is something new.
fn same_in_other_words(known: &str, words: &str) -> bool {
    known != words && !noticed::names_a_day(words) && preferences::near_duplicate(known, words)
}

/// Keep what is sure and new, ask about the rest, and remember how far this was read, all or nothing. Answers how
/// many there are of both.
fn put_away(
    conn: &Connection,
    place: Place,
    found: Vec<Found>,
    read_to: i64,
    model: Option<&str>,
) -> Result<usize> {
    let chat = match place {
        Place::Chat(chat) => Some(chat),
        Place::Focus => None,
    };
    let origin = Origin {
        conversation: chat,
        ..Origin::of(From::Noticed)
    };
    let zone = crate::commands::resolve_zone(conn);
    let now = Now {
        today: clock::today_sql_in(zone),
        zone,
    };
    let mut known = memories::held_values(conn)?;
    let mut drafts = Vec::new();
    for one in found {
        // A trip that was over before PM read of it.
        if one
            .draft
            .ends_on
            .as_ref()
            .is_some_and(|end| *end < now.today)
        {
            continue;
        }
        let Some(change) = memories::change_for(conn, &one.draft)? else {
            continue;
        };
        // The very same may have another end, which `changes` sees to.
        if matches!(change, Change::AddMemory(_)) {
            let words = &one.draft.value;
            if known.iter().any(|k| same_in_other_words(k, words)) {
                continue;
            }
            known.push(words.clone());
        }
        let said = match chat {
            Some(chat) => Some(Said {
                chat,
                message: message_before(conn, chat, one.line)?,
            }),
            None => None,
        };
        let change = memories::placed(change, one.old, said);
        let new = matches!(&change, Change::AddMemory(m) if m.which.is_empty());
        drafts.push((memories::plain(change), one.sure && new));
    }
    changes::notice(conn, origin, drafts, &now, model, |tx| {
        read_up_to(tx, place, read_to)
    })
}

/// The person's day the newest of these lines that says anything was written on: what "until Friday" counts from.
fn written_on(lines: &[Line], zone: chrono_tz::Tz) -> NaiveDate {
    let newest = lines.iter().rev().find(|l| {
        let words = std::slice::from_ref(&l.words);
        !Talk::of(words).numbered().is_empty()
    });
    clock::today_in_at(zone, newest.map_or_else(Utc::now, |l| l.written))
}

fn talk_of(lines: &[Line]) -> Talk {
    let words: Vec<String> = lines.iter().map(|l| l.words.clone()).collect();
    Talk::of(&words)
}

/// How many of `lines` fit one request. 0 where not even the first does: then it is a line no model here can read.
fn that_fit(lines: &[Line], ceiling: Option<i64>, day: NaiveDate) -> usize {
    let fits = |talk: &Talk| {
        let size = |messages: Vec<ChatMessage>| {
            crate::context_budget::est_messages_tokens_upper(
                messages.iter().map(|m| m.content.as_str()),
            )
        };
        talk.numbered().len() <= noticed::MOST
            && ceiling.is_none_or(|ceiling| size(talk.first(day)) + noticed::ROOM <= ceiling)
    };
    let counts = (1..=lines.len()).rev();
    counts
        .into_iter()
        .find(|n| fits(&talk_of(&lines[..*n])))
        .unwrap_or(0)
}

/// There was nothing up to there, in the vault that was open at `epoch`.
fn nothing_up_to(app: &AppHandle, epoch: u64, place: Place, to: i64) -> Result<usize> {
    let state = app.state::<AppState>();
    let conn = state.conn()?;
    state.check_same_vault(epoch)?;
    read_up_to(&conn, place, to)?;
    Ok(0)
}

/// Read what is new in one place. Short read lock, the model off the lock, then a short write that lands what was
/// found and moves on. Answers how much was found.
async fn read_place(app: &AppHandle, place: Place) -> Result<usize> {
    let (mut lines, projects, zone, epoch) = {
        let state = app.state::<AppState>();
        let conn = state.conn()?;
        let epoch = state.store_epoch();
        let lines = match place {
            Place::Chat(chat) => chat_lines(&conn, chat)?,
            Place::Focus => focus_lines(&conn, Utc::now())?,
        };
        (
            lines,
            entities::canonical_project_names(&conn)?,
            crate::commands::resolve_zone(&conn),
            epoch,
        )
    };
    let move_on = |to| nothing_up_to(app, epoch, place, to);
    let Some(last) = lines.last() else {
        return Ok(0);
    };
    // Questions, thanks and the like need no model.
    if talk_of(&lines).numbered().is_empty() {
        return move_on(last.read_to);
    }
    let Some(route) = llm_gateway::resolve_plan(app, place.role())? else {
        return Ok(0);
    };
    let ceiling = llm_gateway::prompt_ceiling_for(app, &route);
    match that_fit(&lines, ceiling, written_on(&lines, zone)) {
        0 => {
            eprintln!("archivist: a line is too long for the model's window, and stays unread");
            return move_on(lines[0].read_to);
        }
        fit => lines.truncate(fit),
    }
    let read_to = lines[lines.len() - 1].read_to;
    let talk = talk_of(&lines);
    let asked = talk.numbered().len();
    if asked == 0 {
        return move_on(read_to);
    }

    let day = written_on(&lines, zone);
    let shape = noticed::first_shape(asked);
    let first = ask(app, &route, place, &talk.first(day), &shape).await?;
    let found = talk.found(&first.text).ok_or_else(unreadable)?;
    if found.is_empty() {
        return move_on(read_to);
    }
    let shape = noticed::second_shape(&found);
    let second = ask(app, &route, place, &talk.second(&found, day), &shape).await?;
    let mut found = noticed::agreed(found, &second.text).ok_or_else(unreadable)?;
    if found.is_empty() {
        return move_on(read_to);
    }
    if let Some(messages) = noticed::ends(&found, day) {
        let ends = ask(app, &route, place, &messages, &noticed::ends_shape(&found)).await;
        let ends = ends.inspect_err(|e| eprintln!("archivist: no end days ({e})"));
        let ends = ends.ok().map(|reply| reply.text);
        found = noticed::with_ends(found, ends.as_deref(), day);
    }

    let drafts: Vec<_> = found.iter().map(|one| draft_of(one, &projects)).collect();
    // Without an answer all of it is asked about.
    let old = go_against(app, &route, &drafts, place.spent_on()).await;
    let looked = old.is_ok();
    let old = old.unwrap_or_else(|e| {
        eprintln!("archivist: couldn't compare with what PM keeps ({e})");
        vec![None; drafts.len()]
    });
    let fresh = Utc::now() - chrono::Duration::days(FRESH_DAYS);
    let found = found
        .iter()
        .zip(drafts)
        .zip(old)
        .map(|((one, draft), old)| Found {
            draft,
            line: lines[one.message].read_to,
            old,
            sure: one.sure && looked && lines[one.message].written > fresh,
        });
    let found = found.collect();
    let many = {
        let state = app.state::<AppState>();
        let conn = state.conn()?;
        // In the vault the lines were read from: another has a conversation by the same number.
        state.check_same_vault(epoch)?;
        put_away(&conn, place, found, read_to, Some(&first.model))?
    };
    if many > 0 {
        let _ = app.emit(crate::commands::ASSISTANT_CHANGED, ());
    }
    Ok(many)
}

fn unreadable() -> Error {
    Error::Other("the model's reply couldn't be read".into())
}

/// A reply, and the model that gave it.
struct Reply {
    text: String,
    model: String,
}

/// Ask the model of `place`. What it cost is logged whatever became of the answer. One that stopped halfway is an
/// error, so that the lines are read again later: "nothing found" and "I lost the thread" aren't the same.
async fn ask(
    app: &AppHandle,
    plan: &llm_gateway::Plan,
    place: Place,
    messages: &[ChatMessage],
    shape: &ReplyShape,
) -> Result<Reply> {
    let LlmOutcome { completion, meta } =
        llm_gateway::complete(app, plan, messages, false, Some(shape)).await?;
    let model = completion.model.as_deref();
    let model = model.unwrap_or(plan.primary_model_id()).to_owned();
    {
        let state = app.state::<AppState>();
        let conn = state.conn()?;
        let spent_on = place.spent_on();
        crate::commands::log_usage(&conn, spent_on, Some(&model), &completion.usage, &meta);
    }
    let text = completion.usable_text().ok_or_else(|| {
        let why = completion.unusable_reason();
        Error::Other(why.unwrap_or("the reply could not be used").into())
    })?;
    Ok(Reply {
        text: text.to_owned(),
        model,
    })
}

/// For each of `found`, what PM keeps that it goes against ([`against`]). Asks no model where PM keeps nothing.
pub(crate) async fn go_against(
    app: &AppHandle,
    plan: &crate::llm_gateway::Plan,
    found: &[DraftPreference],
    spent_on: &str,
) -> Result<Vec<Option<i64>>> {
    let asked = {
        let state = app.state::<AppState>();
        let conn = state.conn()?;
        against::Asked::read(&conn, found)?
    };
    let Some(asked) = asked else {
        return Ok(vec![None; found.len()]);
    };
    let shape = against::shape();
    let crate::llm_gateway::LlmOutcome { completion, meta } =
        crate::llm_gateway::complete(app, plan, &asked.messages, false, Some(&shape)).await?;
    {
        let state = app.state::<AppState>();
        let conn = state.conn()?;
        let model = completion
            .model
            .as_deref()
            .or(Some(plan.primary_model_id()));
        crate::commands::log_usage(&conn, spent_on, model, &completion.usage, &meta);
    }
    let reply = completion.usable_text();
    asked.answer(reply.ok_or_else(|| Error::Other("the reply could not be used".into()))?)
}

/// Those that couldn't be read lately: how often, and when to try again.
type Failed = HashMap<Place, (u32, Instant)>;

/// Where there is something to read, and a model to read it with.
fn places(app: &AppHandle) -> Vec<Place> {
    let mut places = Vec::new();
    if ready(app) && !own_work_waits(app, Role::Background) {
        let state = app.state::<AppState>();
        let chats = state.conn().and_then(|conn| quiet_chats(&conn));
        places.extend(chats.unwrap_or_default().into_iter().map(Place::Chat));
    }
    if assistant_is_on(app) && !own_work_waits(app, Role::Assistant) {
        places.push(Place::Focus);
    }
    places
}

/// Read every place that has gone quiet. One that fails doesn't hold up the others, and is left alone for a while.
async fn look(app: &AppHandle, failed: &mut Failed) {
    for place in places(app) {
        let waits = failed
            .get(&place)
            .is_some_and(|(_, at)| *at > Instant::now());
        if waits || own_work_waits(app, place.role()) {
            continue;
        }
        match read_place(app, place).await {
            Ok(_) => {
                failed.remove(&place);
            }
            Err(e) => {
                eprintln!("archivist: {place:?} couldn't be read ({e})");
                let times = failed.get(&place).map_or(0, |(times, _)| *times);
                let again = Instant::now() + AGAIN_AFTER * 2u32.pow(times.min(6));
                failed.insert(place, (times + 1, again));
            }
        }
    }
}

/// [`look`], if no other one is at it.
async fn look_alone(app: &AppHandle, failed: &mut Failed) {
    let state = app.state::<AppState>();
    let Some(_guard) = crate::BusyGuard::acquire(&state.prefs_busy) else {
        return;
    };
    // `_guard` resets the flag on drop, a panic included.
    look(app, failed).await;
}

/// Whether the vault is unlocked and the Background role has a model. The rule lives in
/// [`crate::llm_gateway::background_ready`].
fn ready(app: &AppHandle) -> bool {
    crate::llm_gateway::background_ready(app)
}

/// Whether the assistant is on here: with it off, nothing typed in Focus is a question to it.
fn assistant_is_on(app: &AppHandle) -> bool {
    let on = || -> Result<bool> {
        let device = crate::location::commands::this_device(app)?;
        let state = app.state::<AppState>();
        let conn = state.conn()?;
        Ok(Switches::read(&conn, &device)?.on)
    };
    on().unwrap_or(false)
}

/// Power saving is on, and the model is one on this computer. What is left is found by [`catch_up`].
fn own_work_waits(app: &AppHandle, role: Role) -> bool {
    crate::llm_gateway::own_work_waits(app, role)
}

/// What waited while PM saved power, now that it is over.
pub fn catch_up(app: &AppHandle) {
    let app = app.clone();
    tauri::async_runtime::spawn(async move {
        look_alone(&app, &mut Failed::new()).await;
    });
}

/// Look every now and then, from a while after the start on, for what has gone quiet. What was said before PM was
/// closed is found the same way.
pub fn spawn_archivist(app: AppHandle, launch_stagger: Duration) {
    tauri::async_runtime::spawn(async move {
        // F-54: staggered so the launch passes don't all fire at once on unlock (see lib.rs).
        tokio::time::sleep(launch_stagger).await;
        let mut failed = Failed::new();
        loop {
            look_alone(&app, &mut failed).await;
            tokio::time::sleep(LOOK_EVERY).await;
        }
    });
}

#[cfg(test)]
#[path = "chat_prefs_tests.rs"]
mod tests;
