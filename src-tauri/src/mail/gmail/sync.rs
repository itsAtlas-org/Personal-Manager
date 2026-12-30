// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

//! One Gmail account's pass. Like iCloud's ([`crate::mail::sync`]) it only reads, saves what arrives as
//! it arrives, and goes on where the last one stopped.
//!
//! Gmail keeps a mail once and puts labels on it, so PM does too: every mail stands in the account's one
//! `All mail` folder, and Inbox, Sent and the person's own labels are memberships beside it. Spam,
//! deleted mail and drafts are left alone.
//!
//! **What a pass does.** First what happened since the last one, from Gmail's own history: a few small
//! questions however large the mailbox is. Then, as long as PM hasn't the whole mailbox, the mails it
//! lacks: the recent ones in full, the inbox's first, and of the older ones who, what and when. Where
//! Gmail's history doesn't reach back to the last pass, PM compares the lists instead.

use std::collections::{HashMap, HashSet};
use std::time::Instant;

use chrono::{DateTime, Utc};
use serde::{Deserialize, Serialize};

use super::parse::RawMail;
use super::{Ask, Client, Event, Label, Much, Which};
use crate::mail::imap::MailError;
use crate::mail::store::{self, GmailMail, Labels};
use crate::mail::sync::{stamp, Report, Step, Store, PASS_TIME};
use crate::mail::KEEP_TEXT_DAYS;

/// How many mails are saved together: often enough that the tab fills while one watches.
const SAVE_AT_ONCE: usize = 10;
/// Labels whose mail PM leaves alone.
const LEFT: [&str; 4] = ["SPAM", "TRASH", "DRAFT", "CHAT"];

/// Where PM's copy stands, kept with the account's `All mail` folder.
#[derive(Debug, Default, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(default)]
pub struct Standing {
    /// How far of Gmail's history PM has.
    pub history: Option<String>,
    /// PM has every mail there was.
    pub whole: bool,
}

pub async fn pass<S: Store, A: Ask>(
    store: &S,
    client: &mut Client<A>,
    source_id: &str,
    now: DateTime<Utc>,
) -> Step<Report> {
    pass_until(store, client, source_id, now, Instant::now() + PASS_TIME).await
}

pub(super) async fn pass_until<S: Store, A: Ask>(
    store: &S,
    client: &mut Client<A>,
    source_id: &str,
    now: DateTime<Utc>,
    until: Instant,
) -> Step<Report> {
    let since = now - chrono::Duration::days(KEEP_TEXT_DAYS);
    store.with(|c| store::drop_old_texts(c, source_id, &stamp(since)))?;
    let labels = client.labels().await?;
    let (labels, standing) = store.with(|c| {
        let labels = store::put_labels(c, source_id, &labels)?;
        let standing = store::standing(c, labels.home)?;
        Ok((labels, standing))
    })?;
    let mut run = Run {
        store,
        client,
        source_id,
        since,
        until,
        labels,
        standing,
        report: Report::default(),
    };
    run.catch_up().await?;
    if !run.standing.whole && !run.report.more {
        run.the_rest().await?;
    }
    Ok(run.report)
}

struct Run<'a, S, A> {
    store: &'a S,
    client: &'a mut Client<A>,
    source_id: &'a str,
    since: DateTime<Utc>,
    until: Instant,
    labels: Labels,
    standing: Standing,
    report: Report,
}

impl<S: Store, A: Ask> Run<'_, S, A> {
    fn time_is_up(&mut self) -> bool {
        self.report.more |= Instant::now() >= self.until;
        self.report.more
    }

    fn changed(&mut self) {
        self.report.changed = true;
        self.store.announce();
    }

    fn stand(&mut self, standing: Standing) -> Step<()> {
        self.store
            .with(|c| store::put_standing(c, self.labels.home, &standing))?;
        self.standing = standing;
        Ok(())
    }

    /// Bring what PM has to what the mailbox is now.
    async fn catch_up(&mut self) -> Step<()> {
        let Some(from) = self.standing.history.clone() else {
            return self.compare().await;
        };
        match self.client.events(&from).await {
            Ok((events, at)) => self.follow(events, at).await,
            Err(MailError::Gone) => self.compare().await,
            Err(e) => Err(e),
        }
    }

    /// Do what Gmail says happened. PM moves on to `at` only once it has all of it: until then the next
    /// pass goes through the same events again, which changes nothing it already did.
    async fn follow(&mut self, events: Vec<Event>, at: String) -> Step<()> {
        if !events.is_empty() {
            let named: Vec<&String> = events
                .iter()
                .filter_map(|e| match e {
                    Event::Labels { added, .. } => Some(added),
                    _ => None,
                })
                .flatten()
                .collect();
            self.know(&named).await?;
            let home = self.labels.home;
            let (changed, missing) = self
                .store
                .with(|c| store::follow(c, home, &self.labels, &events, &LEFT))?;
            if changed {
                self.changed();
            }
            self.fetch(missing.into_iter().map(|id| (id, Much::Whole)).collect())
                .await?;
            if self.report.more {
                return Ok(());
            }
        }
        self.stand(Standing {
            history: Some(at),
            ..self.standing.clone()
        })
    }

    /// Without a history to go by: what left the mailbox goes, and the marks and labels of what PM has are
    /// what Gmail lists now.
    async fn compare(&mut self) -> Step<()> {
        // Before the lists, so that what happens while they are read is in the history after it.
        let at = self.client.standing().await?;
        let there = self.mails().await?;
        let home = self.labels.home;
        let known = self.store.with(|c| store::known(c, home))?;
        if !known.is_empty() {
            let mut lists: HashMap<String, HashSet<String>> = HashMap::new();
            let marks = ["UNREAD", "STARRED"].map(str::to_string);
            for label in self.labels.ids().into_iter().chain(marks) {
                let ids = self.client.ids(Which::Label(&label)).await?;
                lists.insert(label, ids.into_iter().collect());
            }
            let there: HashSet<String> = there.into_iter().collect();
            let changed = self
                .store
                .with(|c| store::compare(c, home, &self.labels, &there, &lists))?;
            if changed {
                self.changed();
            }
        }
        // An empty mailbox has no history to stand at.
        self.stand(Standing {
            whole: at.is_none(),
            history: at,
        })
    }

    /// Every mail PM keeps, newest first.
    async fn mails(&mut self) -> Step<Vec<String>> {
        let drafts: HashSet<String> = self
            .client
            .ids(Which::Label("DRAFT"))
            .await?
            .into_iter()
            .collect();
        let mut all = self.client.ids(Which::All).await?;
        all.retain(|id| !drafts.contains(id));
        Ok(all)
    }

    /// The mails PM hasn't got yet.
    async fn the_rest(&mut self) -> Step<()> {
        let there = self.mails().await?;
        let recent: HashSet<String> = self
            .client
            .ids(Which::Since(self.since.timestamp()))
            .await?
            .into_iter()
            .collect();
        let inbox: HashSet<String> = self
            .client
            .ids(Which::Label("INBOX"))
            .await?
            .into_iter()
            .collect();
        let home = self.labels.home;
        let known = self.store.with(|c| store::known(c, home))?;
        let mut missing: Vec<(String, Much)> = there
            .into_iter()
            .filter(|id| !known.contains(id))
            .map(|id| {
                let much = if recent.contains(&id) {
                    Much::Whole
                } else {
                    Much::Headers
                };
                (id, much)
            })
            .collect();
        // Newest first within each: the sort keeps the order of equals.
        missing.sort_by_key(|(id, much)| (*much != Much::Whole, !inbox.contains(id)));
        self.fetch(missing).await?;
        if !self.report.more {
            let standing = Standing {
                whole: true,
                ..self.standing.clone()
            };
            self.stand(standing)?;
        }
        Ok(())
    }

    async fn fetch(&mut self, wanted: Vec<(String, Much)>) -> Step<()> {
        for batch in wanted.chunks(SAVE_AT_ONCE) {
            let mut got = Vec::with_capacity(batch.len());
            for (id, much) in batch {
                if self.time_is_up() {
                    break;
                }
                match self.client.mail(id, *much).await {
                    Ok(mail) if LEFT.iter().any(|l| mail.has(l)) => {}
                    Ok(mail) => got.push((mail, *much)),
                    // Deleted since it was listed.
                    Err(MailError::Gone) => {}
                    Err(e) => {
                        self.save(got).await?;
                        return Err(e);
                    }
                }
            }
            self.save(got).await?;
            if self.report.more {
                break;
            }
        }
        Ok(())
    }

    async fn save(&mut self, got: Vec<(RawMail, Much)>) -> Step<()> {
        if got.is_empty() {
            return Ok(());
        }
        let named: Vec<&String> = got.iter().flat_map(|(m, _)| &m.label_ids).collect();
        self.know(&named).await?;
        let mails: Vec<GmailMail> = got
            .iter()
            .map(|(m, much)| gmail_mail(m, *much, self.since))
            .collect();
        let home = self.labels.home;
        self.store
            .with(|c| store::put_gmail(c, home, &self.labels, mails))?;
        self.changed();
        Ok(())
    }

    /// Read the labels again when a mail wears one that PM hasn't heard of: it was made a moment ago.
    async fn know(&mut self, named: &[&String]) -> Step<()> {
        if named
            .iter()
            .all(|id| is_gmails_own(id) || self.labels.has(id))
        {
            return Ok(());
        }
        let listed: Vec<Label> = self.client.labels().await?;
        self.labels = self
            .store
            .with(|c| store::put_labels(c, self.source_id, &listed))?;
        Ok(())
    }
}

/// Gmail's own labels are words in capitals; the person's are `Label_` and a number.
fn is_gmails_own(id: &str) -> bool {
    !id.chars().any(|c| c.is_ascii_lowercase())
}

/// A mail as the store takes it. Its text only when PM asked for it and is to keep it.
pub(crate) fn gmail_mail(m: &RawMail, much: Much, since: DateTime<Utc>) -> GmailMail {
    let received = m.received();
    let whole = much == Much::Whole;
    GmailMail {
        id: m.id.clone(),
        labels: m.label_ids.clone(),
        received_at: stamp(received),
        head: m.head(),
        shape: whole.then(|| m.shape()),
        text: (whole && received >= since).then(|| m.text()),
    }
}

#[cfg(test)]
#[path = "sync_tests.rs"]
pub(in crate::mail) mod tests;
