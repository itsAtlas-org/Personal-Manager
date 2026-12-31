// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

//! One account's pass: what the server has now, brought into PM's copy. It reads and never writes to the
//! mailbox. Everything is saved as it arrives, so a pass that stops (offline, a closed laptop, its time
//! up) leaves what it got, and the next one goes on from there.
//!
//! The inbox goes first and gets its texts before any other folder is looked at, so a large mailbox is
//! useful within a minute however long the rest takes. A folder whose numbers haven't moved since PM had
//! all of it is passed over.

use std::collections::BTreeMap;
use std::time::{Duration, Instant};

use chrono::{DateTime, SecondsFormat, Utc};
use rusqlite::Connection;

use super::copying::Progress;
use super::imap::parse::{Fetched, Value};
use super::imap::{Client, MailError, Status, Which, Wire};
use super::store::{self, Folder, Marks, NewMessage, Role};
use super::{shape, text, KEEP_TEXT_DAYS};
use crate::error::Result;

/// How many messages one command asks for.
const HEADS_AT_ONCE: usize = 100;
const TEXTS_AT_ONCE: usize = 20;
/// How long a pass goes on before it lets the next one look at the inbox again.
pub(super) const PASS_TIME: Duration = Duration::from_secs(4 * 60);

pub(super) type Step<T> = std::result::Result<T, MailError>;

/// The open store, as long as it is the one the pass began in.
pub trait Store {
    fn with<T>(&self, f: impl FnOnce(&Connection) -> Result<T>) -> Step<T>;
    /// Something new is there to show.
    fn announce(&self) {}
    /// How far the first copy of the mailbox is.
    fn copied(&self, _: Progress) {}
    /// Whether the person asked for new mail since PM last began to look for it.
    fn is_asked(&self) -> bool {
        false
    }
    /// PM begins to look for new mail, in the middle of a pass.
    fn looking(&self) {}
    /// What had come when PM last began to look is here.
    fn looked(&self) {}
}

/// What a pass came to.
#[derive(Debug, Default, Clone, PartialEq, Eq)]
pub struct Report {
    pub changed: bool,
    /// Its time ran out with more to read.
    pub more: bool,
    pub left_out: LeftOut,
}

/// The mails of an account that PM couldn't make sense of and went past.
#[derive(Debug, Default, Clone, PartialEq, Eq, serde::Serialize)]
pub struct LeftOut {
    pub mails: usize,
    /// What was wrong with the last of them ([`crate::mail::gmail::Odd::code`]).
    pub code: String,
}

/// Read the account behind a signed-in `client`.
pub async fn pass<S: Store, W: Wire>(
    store: &S,
    client: &mut Client<W>,
    source_id: &str,
    now: DateTime<Utc>,
) -> Step<Report> {
    pass_until(store, client, source_id, now, Instant::now() + PASS_TIME).await
}

async fn pass_until<S: Store, W: Wire>(
    store: &S,
    client: &mut Client<W>,
    source_id: &str,
    now: DateTime<Utc>,
    until: Instant,
) -> Step<Report> {
    let since = stamp(now - chrono::Duration::days(KEEP_TEXT_DAYS));
    let listed = client.folders().await?;
    let folders = store.with(|c| {
        store::drop_old_texts(c, source_id, &since)?;
        store::put_folders(c, source_id, &listed)
    })?;
    let mut run = Run {
        store,
        client,
        since,
        until,
        report: Report::default(),
        copying: None,
    };
    run.count(source_id, &folders).await?;
    for folder in &folders {
        match run.folder(folder).await {
            // One that went away while PM was reading is dropped at the next list.
            Ok(()) | Err(MailError::Gone) => {}
            Err(e) => return Err(e),
        }
        if run.report.more {
            break;
        }
    }
    for folder in &folders {
        // Nobody waits for an answer in Spam, the bin or Drafts.
        if run.report.more || matches!(folder.role, Role::Junk | Role::Trash | Role::Drafts) {
            continue;
        }
        match run.conversations(folder).await {
            // The mail is there all the same, and the next pass asks again.
            Ok(()) | Err(MailError::Gone | MailError::Failed(_)) => {}
            Err(e) => return Err(e),
        }
    }
    Ok(run.report)
}

struct Run<'a, S, W> {
    store: &'a S,
    client: &'a mut Client<W>,
    since: String,
    until: Instant,
    report: Report,
    /// The mails PM has and all there are, while it hasn't had every folder once.
    copying: Option<(usize, usize)>,
}

impl<S: Store, W: Wire> Run<'_, S, W> {
    /// Before the first copy of a mailbox, or to go on with it: how much there is.
    async fn count(&mut self, source_id: &str, folders: &[Folder]) -> Step<()> {
        if folders.iter().all(|f| f.seen_status.is_some()) {
            return Ok(());
        }
        let mut of = 0;
        for folder in folders {
            match self.client.status(&folder.path).await {
                Ok(status) => of += status.messages as usize,
                Err(MailError::Gone) => {}
                Err(e) => return Err(e),
            }
        }
        let have = self.store.with(|c| store::how_many(c, source_id))?;
        self.copying = Some((have, of));
        self.copied(0);
        Ok(())
    }

    fn copied(&mut self, more: usize) {
        if let Some((have, of)) = &mut self.copying {
            *have += more;
            self.store.copied(Progress {
                have: *have,
                of: *of,
                work: of.saturating_sub(*have),
            });
        }
    }

    fn time_is_up(&mut self) -> bool {
        // The next pass follows at once and begins with the inbox.
        self.report.more |= Instant::now() >= self.until || self.store.is_asked();
        self.report.more
    }

    fn changed(&mut self) {
        self.report.changed = true;
        self.store.announce();
    }

    async fn folder(&mut self, folder: &Folder) -> Step<()> {
        let status = self.client.status(&folder.path).await?;
        // The inbox is always read: a mail can be starred or answered with no number moving.
        if folder.role != Role::Inbox
            && folder.seen_status.as_deref() == Some(store::status_word(&status).as_str())
        {
            return Ok(());
        }
        let validity = self.client.examine(&folder.path).await?;
        self.store
            .with(|c| store::put_validity(c, folder.id, validity))?;
        self.heads(folder, &status).await?;
        // The text of spam and deleted mail is asked for when one is opened.
        if !matches!(folder.role, Role::Junk | Role::Trash) {
            self.texts(folder).await?;
        }
        if !self.report.more {
            self.store
                .with(|c| store::put_seen_status(c, folder.id, Some(&status)))?;
        }
        Ok(())
    }

    /// Who, what and when of every message PM hasn't got, newest first.
    async fn heads(&mut self, folder: &Folder, status: &Status) -> Step<()> {
        let mut marks = Marks {
            next: u32::try_from(status.uid_next).ok().filter(|n| *n > 0),
            ..Marks::default()
        };
        // An empty folder is asked nothing: some servers answer such a search with no list at all.
        if status.messages > 0 {
            marks.all = self.client.search(Which::All).await?.into_iter().collect();
            marks.unseen = self
                .client
                .search(Which::Unseen)
                .await?
                .into_iter()
                .collect();
            marks.flagged = self
                .client
                .search(Which::Flagged)
                .await?
                .into_iter()
                .collect();
            marks.answered = self
                .client
                .search(Which::Answered)
                .await?
                .into_iter()
                .collect();
        }
        let (changed, missing) = self
            .store
            .with(|c| store::reconcile(c, folder.id, &marks))?;
        if changed {
            self.changed();
        }
        let is_inbox = folder.role == Role::Inbox;
        if is_inbox && missing.is_empty() {
            self.store.looked();
        }
        for (n, batch) in missing.chunks(HEADS_AT_ONCE).enumerate() {
            if self.time_is_up() {
                return Ok(());
            }
            let found: Vec<NewMessage> = self
                .client
                .heads(batch)
                .await?
                .iter()
                .filter_map(new_message)
                .filter(|m| batch.contains(&m.uid))
                .collect();
            if !found.is_empty() {
                let more = found.len();
                self.store
                    .with(|c| store::put_messages(c, folder.id, found))?;
                self.copied(more);
                self.changed();
            }
            // The newest come first: what is new is here, however much more there is.
            if is_inbox && n == 0 {
                self.store.looked();
            }
        }
        Ok(())
    }

    /// Which mails come before each, for the mail PM had before it kept that.
    async fn conversations(&mut self, folder: &Folder) -> Step<()> {
        let mut open = false;
        loop {
            let owed = self
                .store
                .with(|c| store::threads_owed(c, folder.id, HEADS_AT_ONCE))?;
            if owed.is_empty() || self.time_is_up() {
                return Ok(());
            }
            if !open {
                let validity = self.client.examine(&folder.path).await?;
                self.store
                    .with(|c| store::put_validity(c, folder.id, validity))?;
                open = true;
                continue;
            }
            let said = self.client.all_answering(&owed).await?;
            let said = said.into_iter().map(|(uid, a)| (uid, a.before)).collect();
            self.store
                .with(|c| store::put_threads(c, folder.id, &owed, &said))?;
            self.changed();
        }
    }

    /// The texts PM keeps and hasn't got, newest first.
    async fn texts(&mut self, folder: &Folder) -> Step<()> {
        loop {
            let owed = self
                .store
                .with(|c| store::texts_owed(c, folder.id, &self.since, TEXTS_AT_ONCE))?;
            if owed.is_empty() || self.time_is_up() {
                return Ok(());
            }
            // One command asks for the same part of each: most mail has its text in the same place.
            let mut by_part: BTreeMap<&str, Vec<u32>> = BTreeMap::new();
            for (uid, part) in &owed {
                by_part.entry(&part.part).or_default().push(*uid);
            }
            let mut got = Vec::new();
            for (part, uids) in by_part {
                for f in self.client.texts(&uids, part).await? {
                    if let (Some(uid), Some(bytes)) = (f.uid(), f.section().and_then(Value::bytes))
                    {
                        got.push((uid, bytes.to_vec()));
                    }
                }
            }
            self.store.with(|c| {
                let tx = c.unchecked_transaction()?;
                for (uid, part) in &owed {
                    // A mail the server gave no text for has none to show, and isn't asked for again.
                    let text = got
                        .iter()
                        .find(|(u, _)| u == uid)
                        .map(|(_, bytes)| text::text(part, bytes))
                        .unwrap_or_default();
                    store::put_text(&tx, folder.id, *uid, &text)?;
                }
                tx.commit()?;
                Ok(())
            })?;
            self.changed();
        }
    }
}

fn new_message(f: &Fetched) -> Option<NewMessage> {
    let head = f
        .section()
        .and_then(Value::bytes)
        .map(text::head)
        .unwrap_or_default();
    let flag = |name: &str| {
        f.get("FLAGS")
            .and_then(Value::list)
            .is_some_and(|flags| flags.iter().any(|v| v.is(name)))
    };
    // When the server got it. The mail's own date is only its sender's word.
    let received = f
        .get("INTERNALDATE")
        .and_then(Value::text)
        .and_then(|t| DateTime::parse_from_str(t.trim(), "%d-%b-%Y %H:%M:%S %z").ok())
        .map(|d| d.with_timezone(&Utc))
        .or_else(|| DateTime::from_timestamp(head.sent?, 0))
        .unwrap_or(DateTime::UNIX_EPOCH);
    Some(NewMessage {
        uid: f.uid()?,
        remote_id: None,
        received_at: stamp(received),
        seen: flag("\\Seen"),
        flagged: flag("\\Flagged"),
        answered: flag("\\Answered"),
        head,
        shape: f.get("BODYSTRUCTURE").map(shape::shape).unwrap_or_default(),
    })
}

/// A moment as the store keeps it.
pub(super) fn stamp(at: DateTime<Utc>) -> String {
    at.to_rfc3339_opts(SecondsFormat::Secs, true)
}

/// One mail's text, asked for because the person opened it and PM hasn't got it.
pub async fn one_text<W: Wire>(client: &mut Client<W>, at: &store::AtServer) -> Step<text::Text> {
    // In another life of the folder the number is another mail's.
    if Some(client.examine(&at.path).await?) != at.uid_validity {
        return Err(MailError::Gone);
    }
    let answers = client.texts(&[at.uid], &at.part.part).await?;
    answers
        .iter()
        .find(|f| f.uid() == Some(at.uid))
        .and_then(|f| f.section().and_then(Value::bytes))
        .map(|bytes| text::text(&at.part, bytes))
        .ok_or(MailError::Gone)
}

#[cfg(test)]
#[path = "sync_tests.rs"]
pub(super) mod tests;
