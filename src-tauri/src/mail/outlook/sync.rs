// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

//! One Outlook account's pass. Like iCloud's ([`crate::mail::sync`]) it only reads, saves what arrives as
//! it arrives, and goes on where the last one stopped.
//!
//! Graph keeps a list of changes for each folder. Asked from the start it is everything in the folder,
//! newest first; after that it is what happened since. PM keeps its place in each list, so a folder in
//! which nothing happened costs one small question. The inbox goes first and gets its texts before any
//! other folder is looked at. Of junk and deleted mail the text is asked for when one is opened.

use std::collections::{HashMap, HashSet};
use std::time::Instant;

use chrono::{DateTime, Utc};
use serde::{Deserialize, Serialize};

use super::{Ask, Change, Client, Next};
use crate::mail::copying::Progress;
use crate::mail::imap::MailError;
use crate::mail::store::{self, Folder, Role};
use crate::mail::sync::{stamp, Report, Step, Store, PASS_TIME};
use crate::mail::KEEP_TEXT_DAYS;

/// How many texts are asked for before PM looks again which are the newest.
const TEXTS_AT_ONCE: usize = 10;
/// Up to so many mails are asked one by one which conversation they are in. For more, PM reads the list.
const FEW: usize = 20;
/// Mails PM couldn't read before it takes the trouble to be Outlook's and not theirs.
const MOST_ODD: usize = 5;

/// Where PM stands in a folder, kept in its row.
#[derive(Debug, Default, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(default)]
pub struct Standing {
    /// What to ask next, as Graph gave it. None: from the start.
    pub next: Option<String>,
    /// PM has had all of the folder: what comes now is news.
    pub whole: bool,
}

pub async fn pass<S: Store, A: Ask>(
    store: &S,
    client: &Client<A>,
    source_id: &str,
    now: DateTime<Utc>,
) -> Step<Report> {
    pass_until(store, client, source_id, now, Instant::now() + PASS_TIME).await
}

pub(super) async fn pass_until<S: Store, A: Ask>(
    store: &S,
    client: &Client<A>,
    source_id: &str,
    now: DateTime<Utc>,
    until: Instant,
) -> Step<Report> {
    let since = stamp(now - chrono::Duration::days(KEEP_TEXT_DAYS));
    let listed = client.folders().await?;
    let folders = store.with(|c| {
        store::drop_old_texts(c, source_id, &since)?;
        store::put_outlook_folders(c, source_id, &listed)
    })?;
    let mut run = Run {
        store,
        client,
        since,
        until,
        opened: HashMap::new(),
        odd: HashSet::new(),
        report: Report::default(),
        copying: None,
    };
    if folders.iter().any(|f| !standing(f).whole) {
        let have = store.with(|c| store::how_many(c, source_id))?;
        run.copying = Some((have, listed.iter().map(|l| l.mails).sum()));
        run.copied(0);
    }
    for folder in &folders {
        match run.folder(folder).await {
            // One that went away while PM was reading is dropped at the next list.
            Ok(()) | Err(MailError::Gone) => {}
            Err(e) => return Err(e),
        }
        if run.report.more {
            break;
        }
        if folder.role == Role::Inbox {
            store.looked();
        }
    }
    if !run.report.more {
        run.conversations(source_id).await?;
    }
    Ok(run.report)
}

fn standing(folder: &Folder) -> Standing {
    let kept = folder.seen_status.as_deref();
    kept.and_then(|s| serde_json::from_str(s).ok())
        .unwrap_or_default()
}

struct Run<'a, S, A> {
    store: &'a S,
    client: &'a Client<A>,
    since: String,
    until: Instant,
    /// When mails that left a folder in this pass were opened in PM.
    opened: HashMap<String, String>,
    /// Mails whose text couldn't be read. Asked for again in the next pass.
    odd: HashSet<i64>,
    report: Report,
    /// The mails PM has and all there are, while it hasn't had every folder once.
    copying: Option<(usize, usize)>,
}

impl<S: Store, A: Ask> Run<'_, S, A> {
    fn time_is_up(&mut self) -> bool {
        // The next pass follows at once and begins with the inbox.
        self.report.more |= Instant::now() >= self.until || self.store.is_asked();
        self.report.more
    }

    fn changed(&mut self) {
        self.report.changed = true;
        self.store.announce();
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

    async fn folder(&mut self, folder: &Folder) -> Step<()> {
        match self.follow(folder, standing(folder)).await {
            // Graph forgot where PM stood, or the folder is gone, which the second try then says.
            Err(MailError::Gone) => self.follow(folder, Standing::default()).await?,
            other => other?,
        }
        if matches!(folder.role, Role::Junk | Role::Trash) {
            return Ok(());
        }
        self.texts(folder).await
    }

    /// Take in what happened in a folder, page by page.
    async fn follow(&mut self, folder: &Folder, mut standing: Standing) -> Step<()> {
        if standing.next.is_none() && self.store.with(|c| store::has_mail(c, folder.id))? {
            // From the start Graph names what is there, never what isn't any more.
            let there = self.client.ids(&folder.path).await?;
            if self
                .store
                .with(|c| store::keep_only(c, folder.id, &there))?
            {
                self.changed();
            }
        }
        while !self.time_is_up() {
            let (mut changes, next) = self
                .client
                .changes(&folder.path, standing.next.as_deref())
                .await?;
            self.complete(folder, &mut changes).await?;
            let (link, done) = match next {
                Next::Page(link) => (link, false),
                Next::Since(link) => (link, true),
            };
            standing.next = Some(link);
            let first = !standing.whole;
            standing.whole |= done;
            let opened = &mut self.opened;
            let changed = self
                .store
                .with(|c| store::take_changes(c, folder, &changes, &standing, opened))?;
            if first {
                self.copied(changes.len());
            }
            if changed {
                self.changed();
            }
            if done {
                break;
            }
        }
        Ok(())
    }

    /// A change may name only what changed. Of a mail PM hasn't got, that isn't enough, nor of a draft,
    /// which is written on under the same id.
    async fn complete(&mut self, folder: &Folder, changes: &mut Vec<Change>) -> Step<()> {
        let partial: Vec<String> = changes
            .iter()
            .filter_map(|c| match c {
                Change::Is(m) if m.received().is_none() => Some(m.id.clone()),
                _ => None,
            })
            .collect();
        let lacking = match folder.role {
            Role::Drafts => partial,
            _ => self
                .store
                .with(|c| store::lacking(c, folder.id, &partial))?,
        };
        for id in lacking {
            let whole = match self.client.headers(&id).await {
                Ok(mail) => Some(mail),
                // Deleted since.
                Err(MailError::Gone) => None,
                Err(e) => return Err(e),
            };
            let at = changes
                .iter()
                .position(|c| matches!(c, Change::Is(m) if m.id == id));
            match (at, whole) {
                (Some(at), Some(mail)) => changes[at] = Change::Is(Box::new(mail)),
                (Some(at), None) => {
                    changes.remove(at);
                }
                (None, _) => {}
            }
        }
        Ok(())
    }

    /// The conversation of each mail that came without it: what PM had before it kept that, and old mail
    /// that a list from back then names.
    async fn conversations(&mut self, source_id: &str) -> Step<()> {
        let unnamed = self.store.with(|c| store::unnamed(c, source_id))?;
        if unnamed.is_empty() {
            return Ok(());
        }
        let said = if unnamed.len() > FEW {
            match self.client.conversations().await {
                Ok(said) => said,
                // The mail is there all the same, and the next pass asks again.
                Err(MailError::Failed(_)) => return Ok(()),
                Err(e) => return Err(e),
            }
        } else {
            let mut said = HashMap::new();
            for id in &unnamed {
                match self.client.conversation(id).await {
                    Ok(Some(name)) => {
                        said.insert(id.clone(), name);
                    }
                    Ok(None) | Err(MailError::Gone | MailError::Failed(_)) => {}
                    Err(e) => return Err(e),
                }
            }
            said
        };
        self.store
            .with(|c| store::name_threads(c, source_id, &unnamed, &said))?;
        self.changed();
        Ok(())
    }

    /// The texts PM keeps and hasn't got, newest first.
    async fn texts(&mut self, folder: &Folder) -> Step<()> {
        loop {
            let most = TEXTS_AT_ONCE + self.odd.len();
            let mut owed = self
                .store
                .with(|c| store::outlook_texts_owed(c, folder.id, &self.since, most))?;
            owed.retain(|(id, _)| !self.odd.contains(id));
            if owed.is_empty() {
                return Ok(());
            }
            for (id, remote_id) in owed {
                if self.time_is_up() {
                    return Ok(());
                }
                match self.client.whole(&remote_id).await {
                    Ok(mail) => {
                        let text = mail.text();
                        self.store
                            .with(|c| store::put_outlook_whole(c, id, &mail, Some(&text)))?;
                    }
                    Err(MailError::Gone) => self.store.with(|c| store::drop_gone(c, id))?,
                    // One mail Outlook can't hand over doesn't keep the rest from being read.
                    Err(MailError::Failed(_)) if self.odd.len() < MOST_ODD => {
                        self.odd.insert(id);
                        continue;
                    }
                    Err(e) => return Err(e),
                }
                self.report.changed = true;
            }
            self.changed();
        }
    }
}

#[cfg(test)]
#[path = "sync_tests.rs"]
pub(in crate::mail) mod tests;
