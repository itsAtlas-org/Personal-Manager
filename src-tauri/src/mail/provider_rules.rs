// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

//! Rules that run in Gmail or Outlook itself, so that they work while PM is closed (#1495). The person makes
//! one here as they make one that runs in PM ([`store::RuleDraft`]); PM hands it over and remembers which one
//! of the provider's it is.
//!
//! **What PM touches there** (INVARIANTS.md I-47). It makes rules, and deletes those that it made itself. The
//! ones a person made at their provider are shown, in words, and nothing here can change them: [`Keeper::drop`]
//! is only ever given an id that PM kept for a rule of its own.
//!
//! **A rule is never lost.** Neither provider is asked to change a rule. A changed one is made anew, and only
//! when it is there and kept in PM does the old one go. One that is switched off is deleted there and stays in
//! PM, to be made again.
//!
//! iCloud has no way for an app to make rules, so its rules run in PM.

use chrono::Utc;
use tauri::{AppHandle, Manager};

use super::gmail::{self, filters::Filters};
use super::imap::MailError;
use super::outlook::{self, rules::Rules};
use super::store::{self, Account, Provider, Rule, RuleDraft, When};
use crate::error::{Error, Result};
use crate::AppState;

/// The provider holds the sign-in good, and doesn't let PM near the rules.
pub const NOT_ALLOWED: MailError = MailError::Failed(
    "PM isn't allowed to make rules in this account any more. Allow it again, or let the rule run in PM.",
);
/// Gmail doesn't take the same filter twice.
pub const ALREADY: MailError = MailError::Failed(
    "Gmail already has a filter that does exactly this, so PM didn't make another one.",
);
const STILL_THERE: &str =
    "It works as you changed it, but the rule as it was is still there too. Delete that one at your provider.";
const GONE_THERE: &str = "It was deleted at your provider. Switch it on to make it again.";
/// The most letters of a rule's name at Outlook.
const NAME: usize = 100;

type Answer<T> = std::result::Result<T, MailError>;

/// A rule as a provider gets it.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Spec {
    pub when: When,
    /// The label's or folder's own id. Empty for Gmail's archive.
    pub folder: Option<String>,
    pub read: bool,
    pub name: String,
}

/// A rule that was made at the provider and not by PM: to read, and nothing else.
#[derive(Debug, Clone, PartialEq, Eq, serde::Serialize)]
pub struct Theirs {
    pub id: String,
    /// Outlook's have one.
    pub name: String,
    pub which: String,
    pub what: String,
    pub on: bool,
}

impl Theirs {
    pub fn new(id: &str, which: Vec<String>, what: Vec<String>, on: bool) -> Theirs {
        let line = |parts: Vec<String>, none: &str| {
            let line = super::text::clean_line(&parts.join(", "));
            let mut letters = line.chars();
            match letters.next() {
                Some(first) => first.to_uppercase().chain(letters).collect(),
                None => none.to_string(),
            }
        };
        Theirs {
            id: id.to_string(),
            name: String::new(),
            which: line(which, "All mail"),
            what: line(what, "Nothing PM has words for"),
            on,
        }
    }
}

/// Why a rule can't run at its provider, if it can't.
pub fn only_in_pm(provider: Provider, draft: &RuleDraft) -> Option<&'static str> {
    match provider {
        Provider::Icloud => Some("iCloud doesn't let PM make rules there, so this one runs in PM."),
        Provider::Server => Some("PM can't make rules at this server, so this one runs in PM."),
        _ if draft.does.tag.is_some() => {
            Some("Tags are PM's own, so a rule that puts one on runs in PM.")
        }
        Provider::Gmail if draft.when.newsletters => {
            Some("Gmail's filters don't know newsletters, so this one runs in PM.")
        }
        _ => None,
    }
}

/// What the provider is told of a rule.
fn spec(conn: &rusqlite::Connection, account: &Account, draft: &RuleDraft) -> Result<Spec> {
    if let Some(why) = only_in_pm(account.provider, draft) {
        return Err(Error::Other(why.into()));
    }
    let (when, does) = store::checked(conn, draft)?;
    let folder = match does.folder {
        Some(id) => Some(store::folder_path(conn, id)?),
        None => None,
    };
    let name = [&when.from, &when.subject, &when.to]
        .into_iter()
        .flatten()
        .cloned()
        .collect::<Vec<_>>()
        .join(", ");
    let name = match name.is_empty() {
        true => "Made in PM".to_string(),
        false => format!("PM: {name}").chars().take(NAME).collect(),
    };
    Ok(Spec {
        when,
        folder,
        read: does.read,
        name,
    })
}

/// Makes and deletes rules at a provider: Gmail, Outlook, or in the tests a list.
pub(super) trait Keeper {
    async fn make(&mut self, spec: &Spec) -> Answer<String>;
    async fn drop(&mut self, id: &str) -> Answer<()>;
}

struct AtGmail<A>(gmail::Client<A>);
struct AtOutlook<A>(outlook::Client<A>);

impl<A: Filters> Keeper for AtGmail<A> {
    async fn make(&mut self, spec: &Spec) -> Answer<String> {
        self.0.make_filter(spec).await
    }
    async fn drop(&mut self, id: &str) -> Answer<()> {
        self.0.delete_filter(id).await
    }
}

impl<A: Rules> Keeper for AtOutlook<A> {
    async fn make(&mut self, spec: &Spec) -> Answer<String> {
        self.0.make_rule(spec).await
    }
    async fn drop(&mut self, id: &str) -> Answer<()> {
        self.0.delete_rule(id).await
    }
}

/// The real one for an account.
enum Real {
    Gmail(AtGmail<gmail::Google>),
    Outlook(AtOutlook<outlook::Graph>),
}

impl Real {
    fn of(account: &Account) -> Answer<Real> {
        match account.provider {
            Provider::Gmail => Ok(Real::Gmail(AtGmail(gmail::Client::new(gmail::Google {
                token_key: gmail::token_key(&account.owner),
            })))),
            Provider::Outlook => Ok(Real::Outlook(AtOutlook(outlook::Client::new(
                outlook::Graph {
                    token_key: outlook::token_key(&account.owner),
                },
            )))),
            Provider::Icloud | Provider::Server => Err(NOT_ALLOWED),
        }
    }
}

impl Keeper for Real {
    async fn make(&mut self, spec: &Spec) -> Answer<String> {
        match self {
            Real::Gmail(k) => k.make(spec).await,
            Real::Outlook(k) => k.make(spec).await,
        }
    }
    async fn drop(&mut self, id: &str) -> Answer<()> {
        match self {
            Real::Gmail(k) => k.drop(id).await,
            Real::Outlook(k) => k.drop(id).await,
        }
    }
}

/// Where a rule is kept in PM.
pub(super) trait Book {
    /// Keep it with the provider's id for it, or without one.
    fn keep(&self, there: Option<&str>) -> Result<i64>;
    fn say(&self, rule: i64, trouble: &str) -> Result<()>;
}

/// Bring a rule to how it should be. `old` is what the provider has of it now and who keeps that, `new` what
/// it should have. The new one first, then PM's own row, and the old one last, so that whatever fails, one of
/// the two is still there and PM knows which.
pub(super) async fn settle<O: Keeper, N: Keeper>(
    book: &impl Book,
    old: Option<(&mut O, &str)>,
    new: Option<(&mut N, &Spec)>,
) -> Result<i64> {
    let has_new = new.is_some();
    let mut made = None;
    if let Some((keeper, spec)) = new {
        let id = keeper.make(spec).await?;
        made = Some((keeper, id));
    }
    // Without a new one, the old one has to be gone before PM forgets its id.
    let mut old = old;
    if !has_new {
        if let Some((keeper, id)) = old.take() {
            keeper.drop(id).await?;
        }
    }
    let rule = match book.keep(made.as_ref().map(|(_, id)| id.as_str())) {
        Ok(rule) => rule,
        Err(e) => {
            // PM won't know of it, so it can't stay.
            if let Some((keeper, id)) = made {
                let _ = keeper.drop(&id).await;
            }
            return Err(e);
        }
    };
    if let Some((keeper, id)) = old {
        if keeper.drop(id).await.is_err() {
            book.say(rule, STILL_THERE)?;
        }
    }
    Ok(rule)
}

// --- in the app -----------------------------------------------------------------------------------------

/// The store a rule is kept in, if it is still the one the person was looking at.
struct Kept<'a> {
    app: &'a AppHandle,
    epoch: u64,
    put: &'a (dyn Fn(&rusqlite::Connection, Option<&str>) -> Result<i64> + Sync),
}

impl Kept<'_> {
    fn with<T>(&self, f: impl FnOnce(&rusqlite::Connection) -> Result<T>) -> Result<T> {
        let state = self.app.state::<AppState>();
        let conn = state.conn()?;
        state.check_same_vault(self.epoch)?;
        f(&conn)
    }
}

impl Book for Kept<'_> {
    fn keep(&self, there: Option<&str>) -> Result<i64> {
        self.with(|c| (self.put)(c, there))
    }
    fn say(&self, rule: i64, trouble: &str) -> Result<()> {
        self.with(|c| store::note_trouble(c, &[rule], trouble))
    }
}

fn account_that_may(conn: &rusqlite::Connection, source_id: &str) -> Result<Account> {
    let account = store::account(conn, source_id)?
        .ok_or_else(|| Error::Other("This account isn't in PM any more.".into()))?;
    if account.refused {
        return Err(MailError::SignedOut.into());
    }
    if !account.sign_in.rules {
        return Err(NOT_ALLOWED.into());
    }
    Ok(account)
}

/// The account of a rule that is at its provider, and its id there.
fn there(conn: &rusqlite::Connection, rule: Option<&Rule>) -> Result<Option<(Account, String)>> {
    match rule.and_then(|r| Some((r, r.there.clone()?))) {
        Some((rule, id)) => Ok(Some((account_that_may(conn, &rule.source_id)?, id))),
        None => Ok(None),
    }
}

/// Keep a rule the person said yes to: a new one, or `id` changed. Where it runs is the draft's to say.
pub async fn save(app: &AppHandle, id: Option<i64>, draft: &RuleDraft) -> Result<i64> {
    let state = app.state::<AppState>();
    let _turn = state.mail.ruling.lock().await;
    let epoch = state.store_epoch();
    let (old, new, same) = {
        let conn = state.conn()?;
        let rule = match id {
            Some(id) => Some(store::rule(&conn, id)?.ok_or_else(store::no_such_rule)?),
            None => None,
        };
        store::checked(&conn, draft)?;
        let old = there(&conn, rule.as_ref())?;
        let new = match draft.at_provider {
            true => {
                let account = account_that_may(&conn, &draft.source_id)?;
                let spec = spec(&conn, &account, draft)?;
                Some((account, spec))
            }
            false => None,
        };
        // Gmail doesn't take the same filter twice, and there is nothing to change.
        let same = match (&old, &new, &rule) {
            (Some((was, there)), Some((is, now)), Some(rule)) if was.source_id == is.source_id => {
                spec_of(&conn, was, rule)
                    .is_ok_and(|then| then == *now)
                    .then(|| there.clone())
            }
            _ => None,
        };
        (old, new, same)
    };
    let put = |conn: &rusqlite::Connection, there: Option<&str>| {
        store::save_rule(conn, id, draft, there, Utc::now())
    };
    let book = Kept {
        app,
        epoch,
        put: &put,
    };
    if let Some(there) = same {
        return book.keep(Some(&there));
    }
    let end = go(&book, old.as_ref(), new.as_ref()).await;
    refused_there(app, new.as_ref().map(|(a, _)| a), &end);
    end
}

fn spec_of(conn: &rusqlite::Connection, account: &Account, rule: &Rule) -> Result<Spec> {
    spec(conn, account, &rule.draft())
}

async fn go(
    book: &Kept<'_>,
    old: Option<&(Account, String)>,
    new: Option<&(Account, Spec)>,
) -> Result<i64> {
    let mut of_old = match old {
        Some((account, _)) => Some(Real::of(account)?),
        None => None,
    };
    let mut of_new = match new {
        Some((account, _)) => Some(Real::of(account)?),
        None => None,
    };
    settle(
        book,
        of_old.as_mut().zip(old.map(|(_, id)| id.as_str())),
        of_new.as_mut().zip(new.map(|(_, spec)| spec)),
    )
    .await
}

/// The provider took the permission back: PM asks for it again before the next rule.
fn refused_there<T>(app: &AppHandle, account: Option<&Account>, end: &Result<T>) {
    let (Some(account), Err(e)) = (account, end) else {
        return;
    };
    if e.to_string() == NOT_ALLOWED.words() {
        if let Ok(conn) = app.state::<AppState>().conn() {
            let _ = store::let_rules(&conn, &account.source_id, false);
        }
    }
}

/// Switch a rule on or off. One that runs at the provider is made there again, or deleted there.
pub async fn turn(app: &AppHandle, id: i64, on: bool) -> Result<()> {
    let state = app.state::<AppState>();
    let _turn = state.mail.ruling.lock().await;
    let epoch = state.store_epoch();
    let (old, new) = {
        let conn = state.conn()?;
        let rule = store::rule(&conn, id)?.ok_or_else(store::no_such_rule)?;
        if on == rule.on {
            return Ok(());
        }
        let old = there(&conn, Some(&rule))?;
        let new = match on && rule.at_provider {
            true => {
                let account = account_that_may(&conn, &rule.source_id)?;
                let spec = spec_of(&conn, &account, &rule)?;
                Some((account, spec))
            }
            false => None,
        };
        (old, new)
    };
    let put = |conn: &rusqlite::Connection, there: Option<&str>| {
        store::turn_rule(conn, id, on, there, Utc::now())?;
        Ok(id)
    };
    let book = Kept {
        app,
        epoch,
        put: &put,
    };
    let end = go(&book, old.as_ref(), new.as_ref()).await;
    refused_there(app, new.as_ref().map(|(a, _)| a), &end);
    end.map(drop)
}

/// Forget a rule, at the provider first.
pub async fn delete(app: &AppHandle, id: i64) -> Result<()> {
    let state = app.state::<AppState>();
    let _turn = state.mail.ruling.lock().await;
    let epoch = state.store_epoch();
    let old = {
        let conn = state.conn()?;
        let rule = store::rule(&conn, id)?;
        there(&conn, rule.as_ref())?
    };
    let put = |conn: &rusqlite::Connection, _: Option<&str>| {
        store::delete_rule(conn, id)?;
        Ok(id)
    };
    let book = Kept {
        app,
        epoch,
        put: &put,
    };
    go(&book, old.as_ref(), None).await.map(drop)
}

/// The rules an account has that PM didn't make. One of PM's that is gone there is switched off here.
pub async fn theirs(app: &AppHandle, source_id: &str) -> Result<Vec<Theirs>> {
    let state = app.state::<AppState>();
    let _turn = state.mail.ruling.lock().await;
    let epoch = state.store_epoch();
    let (account, called) = {
        let conn = state.conn()?;
        (
            account_that_may(&conn, source_id)?,
            store::folder_names(&conn, source_id)?,
        )
    };
    let name = |id: &str| called.get(id).cloned();
    let asked: Answer<Vec<Theirs>> = match Real::of(&account) {
        Ok(Real::Gmail(mut k)) => {
            k.0.filters()
                .await
                .map(|all| all.iter().map(|f| f.told(name)).collect())
        }
        Ok(Real::Outlook(k)) => {
            k.0.rules()
                .await
                .map(|all| all.iter().map(|r| r.told(name)).collect())
        }
        Err(e) => Err(e),
    };
    let all = asked.map_err(Error::from);
    refused_there(app, Some(&account), &all);
    let all = all?;
    let conn = state.conn()?;
    state.check_same_vault(epoch)?;
    let mut ours = std::collections::HashSet::new();
    for rule in store::rules(&conn)? {
        let Some(there) = rule.there.clone().filter(|_| rule.source_id == source_id) else {
            continue;
        };
        if !all.iter().any(|t| t.id == there) {
            store::turn_rule(&conn, rule.id, false, None, Utc::now())?;
            store::note_trouble(&conn, &[rule.id], GONE_THERE)?;
        }
        ours.insert(there);
    }
    Ok(all.into_iter().filter(|t| !ours.contains(&t.id)).collect())
}

#[cfg(test)]
#[path = "provider_rules_tests.rs"]
mod tests;
