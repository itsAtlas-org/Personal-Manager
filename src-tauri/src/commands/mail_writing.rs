// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

//! Help with writing a mail (#1498). This is the one file in which a model gets to read mail (INVARIANTS.md
//! I-47): the conversation the person is answering, when they ask for a draft, from an account they let the
//! assistant read. [`crate::assistant::letters`] says what goes along and how the answer is read. What comes back is
//! words for the page to put into the draft, where the person reads and changes them. Nothing here writes to a
//! mailbox, sends, or says whom a mail goes to.

use std::sync::{Arc, Mutex};

use chrono::{Duration, SecondsFormat, Utc};
use rusqlite::Connection;
use serde::Serialize;
use tauri::{AppHandle, Manager};
use tokio::sync::Notify;

use crate::assistant::letters::{self, Ask, Before, Order, Written};
use crate::assistant::Switches;
use crate::blocking::spawn_blocking_result;
use crate::error::{Error, Result};
use crate::llm_gateway::{self, LlmOutcome, Role};
use crate::mail::announce;
use crate::mail::outbox::{self, Draft, Kind, State};
use crate::mail::store;
use crate::mail::text::Party;
use crate::AppState;

use super::mail::require_own_mail;
use super::shared::resolve_zone;
use super::spend::log_usage;
use super::vaults::owns_vault;

/// The most mails of a conversation that go along.
const MAILS_MOST: usize = 8;
/// How far back a person is looked for by whom a line names, and how many the person picks from.
const WROTE_DAYS: i64 = 730;
const PICK_MOST: usize = 6;

/// The one mail the assistant is writing, and how to stop it (`AppState::mail_writing`).
#[derive(Default)]
pub struct MailWriting(Mutex<Option<Arc<Notify>>>);

impl MailWriting {
    fn lock(&self) -> std::sync::MutexGuard<'_, Option<Arc<Notify>>> {
        self.0.lock().unwrap_or_else(|held| held.into_inner())
    }

    fn begin(&self) -> Result<Arc<Notify>> {
        let mut running = self.lock();
        if running.is_some() {
            return Err(Error::Other(
                "The assistant is still writing another mail.".into(),
            ));
        }
        let stop = Arc::new(Notify::new());
        *running = Some(stop.clone());
        Ok(stop)
    }
}

/// Gives the turn back however it ends.
struct InTurn(AppHandle);

impl Drop for InTurn {
    fn drop(&mut self) {
        *self.0.state::<AppState>().mail_writing.lock() = None;
    }
}

/// Let the assistant read the mail of one account, or stop it. Only the person says so.
#[tauri::command(async)]
pub fn let_assistant_read_mail(
    window: tauri::Window,
    app: AppHandle,
    source_id: String,
    reads: bool,
) -> Result<()> {
    require_own_mail(&window, &app)?;
    let state = app.state::<AppState>();
    store::let_assistant(&*state.conn()?, &source_id, reads)?;
    announce(&app);
    Ok(())
}

/// Write the text of a draft, or change it, the way the person says. `None` when they stopped it. The draft
/// itself stays as it is: the page puts the words in, where they can be taken back.
#[tauri::command]
pub async fn help_write_mail(
    window: tauri::Window,
    app: AppHandle,
    id: i64,
    words: String,
) -> Result<Option<Written>> {
    require_own_mail(&window, &app)?;
    let typed = letters::typed(&words)?;
    let state = app.state::<AppState>();
    state.mark_user_activity();
    let stop = state.mail_writing.begin()?;
    let _turn = InTurn(app.clone());
    tokio::select! {
        written = state.in_one_vault(Box::pin(write(&app, id, typed))) => written.map(Some),
        // Dropping the answer drops its request.
        () = stop.notified() => Ok(None),
    }
}

#[tauri::command]
pub fn stop_mail_writing(window: tauri::Window, app: AppHandle) -> Result<()> {
    require_own_mail(&window, &app)?;
    if let Some(stop) = app.state::<AppState>().mail_writing.lock().as_ref() {
        stop.notify_one();
    }
    Ok(())
}

/// What a draft is about, read for the assistant once the person's yes was seen.
struct Kept {
    draft: Draft,
    to: Vec<(String, String)>,
    before: Vec<Before>,
}

impl Kept {
    fn ask<'a>(&'a self, typed: &'a str, contacts: bool, zone: chrono_tz::Tz) -> Ask<'a> {
        Ask {
            typed,
            to: &self.to,
            from_name: &self.draft.from_name,
            subject: &self.draft.subject,
            text: &self.draft.text,
            before: &self.before,
            forwards: self.draft.kind == Kind::Forward,
            contacts,
            now: Utc::now(),
            zone,
        }
    }
}

/// The draft and the conversation it goes on with. An account the person hasn't let the assistant read ends it
/// here: the one the mail lies in, and the one the draft goes from.
fn read(conn: &Connection, id: i64) -> Result<Kept> {
    let draft = outbox::draft(conn, id)?;
    if draft.state != State::Draft {
        return Err(Error::Other("This mail is on its way.".into()));
    }
    let accounts = store::accounts(conn)?;
    let about = match draft.about {
        Some(about) => store::mail(conn, about)?.map(|(mail, _)| mail.row),
        None => None,
    };
    let lies_in = about.as_ref().map(|row| row.source_id.as_str());
    for source_id in [Some(draft.source_id.as_str()), lies_in]
        .into_iter()
        .flatten()
    {
        let account = accounts.iter().find(|a| a.source_id == source_id);
        let account = account
            .ok_or_else(|| Error::Other("This mail account isn't in PM any more.".into()))?;
        if account.sign_in.assistant != Some(true) {
            return Err(Error::Other(
                "The assistant may not read the mail of this account. You can allow it in Settings, under \
                 Connectors."
                    .into(),
            ));
        }
    }
    let is_own = |address: &str| {
        accounts.iter().any(|a| {
            [&a.owner, &a.sign_in.address]
                .iter()
                .any(|own| own.eq_ignore_ascii_case(address))
        })
    };
    let named = |p: &Party| {
        if p.name.trim().is_empty() {
            p.address.clone()
        } else {
            p.name.clone()
        }
    };
    let most = if draft.kind == Kind::Forward {
        1
    } else {
        MAILS_MOST
    };
    let mut before: Vec<Before> = match &about {
        Some(row) => store::conversation(conn, row.id, most)?
            .into_iter()
            .map(|m| Before {
                from: named(&m.from),
                own: is_own(&m.from.address),
                at: m.at,
                text: m.text,
            })
            .collect(),
        None => Vec::new(),
    };
    // The draft has the words of the mail it is about where PM's copy has none of them. Where the copy is
    // gone, nothing says whether the account it lay in may be read, and its words stay out.
    if let (Some(last), Some(quote)) = (before.last_mut(), &draft.quote) {
        if last.text.trim().is_empty() {
            last.text = quote.text.clone();
        }
    }
    before.retain(|m| !m.text.trim().is_empty());
    let people = [&draft.people.to, &draft.people.cc];
    let to = people.into_iter().flatten();
    Ok(Kept {
        to: to.map(|p| (p.name.clone(), p.address.clone())).collect(),
        before,
        draft,
    })
}

async fn write(app: &AppHandle, id: i64, typed: String) -> Result<Written> {
    let device = crate::location::commands::this_device(app)?;
    let plan = llm_gateway::resolve_plan(app, Role::Assistant)?
        .ok_or_else(|| Error::Other(llm_gateway::no_provider_message_for(app, Role::Assistant)))?
        .while_somebody_waits();
    let (kept, mut given, contacts, zone) = {
        let (app, typed) = (app.clone(), typed.clone());
        spawn_blocking_result("help with a mail", move || {
            let state = app.state::<AppState>();
            let conn = state.conn()?;
            let switches = Switches::read(&conn, &device)?;
            if !switches.on {
                return Err(Error::Other(
                    "The assistant is off on this computer. Turn it on in Settings, under Assistant."
                        .into(),
                ));
            }
            let kept = read(&conn, id)?;
            let zone = resolve_zone(&conn);
            let given = letters::given(&conn, &kept.ask(&typed, switches.contacts, zone))?;
            Ok((kept, given, switches.contacts, zone))
        })
        .await?
    };
    let ask = kept.ask(&typed, contacts, zone);
    let messages = given.messages(&ask, llm_gateway::prompt_ceiling_for(app, &plan));
    let shape = letters::reply_shape();
    let LlmOutcome { completion, meta } =
        llm_gateway::complete(app, &plan, &messages, false, Some(&shape)).await?;
    let model = completion
        .model
        .clone()
        .unwrap_or_else(|| plan.primary_model_id().to_owned());
    {
        let state = app.state::<AppState>();
        let _hold = state.hold_vault_async().await?;
        let conn = state.conn()?;
        log_usage(&conn, "background", Some(&model), &completion.usage, &meta);
    }
    completion
        .usable_text()
        .and_then(|reply| letters::read_reply(&ask, &given, reply))
        .ok_or_else(|| {
            Error::Other(
                "The assistant's reply can't be used. Try again, or say it another way.".into(),
            )
        })
}

// --- from the Focus box -----------------------------------------------------------------------------------

/// Where a line from the Focus box leads. The page opens the draft; the words are the person's.
#[derive(Serialize)]
pub struct ForWords {
    /// The mail it answers.
    pub about: Option<i64>,
    pub to: Vec<Party>,
    /// Whom it may mean, for the person to pick from.
    pub pick: Vec<Party>,
}

/// Whether a line of the Focus box is for the Mail tab: it asks for a mail to somebody PM knows.
pub(super) fn is_for_mail(
    app: &AppHandle,
    conn: &Connection,
    contacts: bool,
    line: &str,
) -> Result<bool> {
    let Some(order) = letters::order(line) else {
        return Ok(false);
    };
    if !owns_vault(app) || store::accounts(conn)?.is_empty() {
        return Ok(false);
    }
    let found = whom(conn, &order, contacts)?;
    Ok(found.about.is_some() || !found.to.is_empty() || !found.pick.is_empty())
}

/// Everybody a line may mean, by the person's contacts, or else by the mail that went between them.
fn called(
    conn: &Connection,
    order: &Order,
    contacts: bool,
    writers: &[store::Writer],
    is_own: &dyn Fn(&str) -> bool,
) -> Result<Vec<Party>> {
    let mut found: Vec<Party> = Vec::new();
    let mut add = |party: Party| {
        let known = |p: &Party| p.address.eq_ignore_ascii_case(&party.address);
        if party.address.contains('@') && !is_own(&party.address) && !found.iter().any(known) {
            found.push(party);
        }
    };
    if order.whom.contains('@') {
        add(Party {
            name: String::new(),
            address: order.whom.clone(),
        });
        return Ok(found);
    }
    let in_contacts = match contacts {
        true => letters::known_as(conn, &order.whom)?,
        false => Vec::new(),
    };
    // Of somebody with several addresses, the one they write from.
    let writes = |address: &str| {
        writers
            .iter()
            .position(|w| w.party.address.eq_ignore_ascii_case(address))
    };
    let add_contacts = |of: Vec<&(String, Vec<String>)>, add: &mut dyn FnMut(Party)| {
        for (name, addresses) in of {
            let last = addresses.iter().filter_map(|a| Some((writes(a)?, a))).min();
            let each = last.map_or_else(|| addresses.iter().collect(), |(_, a)| vec![a]);
            for address in each {
                add(Party {
                    name: name.clone(),
                    address: address.clone(),
                });
            }
        }
    };
    for name in order.names() {
        let of: Vec<_> = in_contacts
            .iter()
            .filter(|(called, _)| letters::means(&name, called, ""))
            .collect();
        // A contact without an address may have written from one.
        if of.iter().any(|(_, addresses)| !addresses.is_empty()) {
            add_contacts(of, &mut add);
            return Ok(found);
        }
        let is_contact = !of.is_empty();
        let means = |p: &Party| letters::means(&name, &p.name, &p.address);
        let wrote = writers.iter().map(|w| &w.party).filter(|p| means(p));
        let mut by_mail: Vec<Party> = wrote.cloned().collect();
        by_mail.extend(store::written_to(conn, &name)?.into_iter().filter(means));
        if is_contact || !by_mail.is_empty() {
            by_mail.into_iter().for_each(&mut add);
            return Ok(found);
        }
    }
    // Meant by a nickname, or by who they are ("my sister"), and not by a name they share with somebody else.
    let words: Vec<&str> = order.whom.split(' ').collect();
    let of = in_contacts
        .iter()
        .filter(|(called, _)| !words.iter().any(|word| letters::means(word, called, "")));
    add_contacts(of.collect(), &mut add);
    Ok(found)
}

/// Whom a line means, by the person's contacts and by who wrote to them. No model is asked.
fn whom(conn: &Connection, order: &Order, contacts: bool) -> Result<ForWords> {
    let accounts = store::accounts(conn)?;
    let is_own = |address: &str| {
        accounts.iter().any(|a| {
            [&a.owner, &a.sign_in.address]
                .iter()
                .any(|own| own.eq_ignore_ascii_case(address))
        })
    };
    let since = Utc::now() - Duration::days(WROTE_DAYS);
    let writers = store::writers(conn, &since.to_rfc3339_opts(SecondsFormat::Secs, true))?;
    let mut found = called(conn, order, contacts, &writers, &is_own)?;
    let about = order.answers.then(|| {
        let one = |w: &&store::Writer| {
            found
                .iter()
                .any(|p| p.address.eq_ignore_ascii_case(&w.party.address))
        };
        writers.iter().find(one).map(|w| w.newest)
    });
    let about = about.flatten();
    found.truncate(PICK_MOST);
    let (to, pick) = match (about, found.len()) {
        (Some(_), _) => (Vec::new(), Vec::new()),
        (None, 1) => (found, Vec::new()),
        (None, _) => (Vec::new(), found),
    };
    Ok(ForWords { about, to, pick })
}

/// Whom the line from the Focus box means, for the Mail tab to open a draft.
#[tauri::command(async)]
pub fn mail_for_words(window: tauri::Window, app: AppHandle, words: String) -> Result<ForWords> {
    require_own_mail(&window, &app)?;
    let device = crate::location::commands::this_device(&app)?;
    let state = app.state::<AppState>();
    let conn = state.conn()?;
    let contacts = Switches::read(&conn, &device)?.contacts;
    match letters::order(&words) {
        Some(order) => whom(&conn, &order, contacts),
        None => Ok(ForWords {
            about: None,
            to: Vec::new(),
            pick: Vec::new(),
        }),
    }
}

#[cfg(test)]
#[path = "mail_writing_tests.rs"]
mod tests;
