// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

//! One Gmail account's pass. Like iCloud's ([`crate::mail::sync`]) it only reads, saves what arrives as
//! it arrives, and goes on where the last one stopped.
//!
//! Gmail keeps a mail once and puts labels on it, so PM does too: every mail stands in the account's one
//! `All mail` folder, and Inbox, Sent and the person's own labels are memberships beside it. Spam,
//! deleted mail and drafts stand in folders of their own ([`crate::mail::store`]).
//!
//! **What a pass does.** First what happened since the last one, from Gmail's own history: a few small
//! questions however large the mailbox is. Then, as long as PM hasn't the whole mailbox, the mails it
//! lacks: the recent ones in full, the inbox's first, then spam, deleted mail and drafts, and of the older
//! ones who, what and when. Where
//! Gmail's history doesn't reach back to the last pass, PM compares the lists instead.

use std::collections::{HashMap, HashSet};
use std::time::Instant;

use chrono::{DateTime, Utc};
use serde::{Deserialize, Serialize};

use super::parse::RawMail;
use super::{Ask, Client, Event, Label, Much, Odd, Which};
use crate::mail::copying::Progress;
use crate::mail::imap::MailError;
use crate::mail::store::{self, GmailMail, Labels};
use crate::mail::sync::{stamp, LeftOut, Report, Step, Store, PASS_TIME};
use crate::mail::KEEP_TEXT_DAYS;

/// How many mails are saved together: often enough that the tab fills while one watches.
const SAVE_AT_ONCE: usize = 10;
/// So many answers in a row that PM can't use aren't about the mails any more: the pass stops.
const ODD_IN_A_ROW: usize = 25;
/// How many mails of an account PM goes past at most.
const MOST_LEFT_OUT: usize = 500;
/// Labels whose mail PM leaves alone.
const LEFT: [&str; 1] = ["CHAT"];

/// Where PM's copy stands, kept with the account's `All mail` folder.
#[derive(Debug, Default, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(default)]
pub struct Standing {
    /// How far of Gmail's history PM has.
    pub history: Option<String>,
    /// PM has every mail there was.
    pub whole: bool,
    /// And its spam, deleted mail and drafts, which PM left alone at first.
    pub away: bool,
    /// The mails PM couldn't make sense of and went past, by Gmail's id, so that one of them doesn't
    /// keep the others from coming.
    pub left_out: Vec<String>,
    /// What was wrong with the last of them ([`super::Odd::code`]).
    pub code: String,
    /// The version of PM that left them out. Another one tries them again.
    pub left_by: String,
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
        copying: None,
    };
    run.try_again()?;
    run.catch_up().await?;
    run.conversations().await?;
    if !run.standing.whole && !run.report.more {
        run.the_rest().await?;
    }
    if !run.standing.left_out.is_empty() {
        run.report.left_out = LeftOut {
            mails: run.standing.left_out.len(),
            code: run.standing.code,
        };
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
    /// While PM hasn't the whole mailbox. The work is in what Gmail counts: a whole mail is three times
    /// the headers of one.
    copying: Option<Progress>,
}

/// The [`Progress::work`] in asking for a mail.
fn work(much: Much) -> usize {
    match much {
        Much::Headers => 1,
        Much::Whole => 3,
    }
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

    /// An update may read what the last version couldn't.
    fn try_again(&mut self) -> Step<()> {
        if !self.standing.away {
            // An account from before PM read these: only they are missing.
            self.standing.whole = false;
        }
        let version = env!("CARGO_PKG_VERSION");
        if self.standing.left_out.is_empty() || self.standing.left_by == version {
            return Ok(());
        }
        self.stand(Standing {
            history: self.standing.history.clone(),
            ..Standing::default()
        })
    }

    /// Bring what PM has to what the mailbox is now.
    async fn catch_up(&mut self) -> Step<()> {
        let Some(from) = self.standing.history.clone() else {
            return self.compare().await;
        };
        match self.client.events(&from).await {
            Ok((events, at)) => self.follow(events, at).await,
            // What PM can't read of the history it wouldn't read the next time either.
            Err(MailError::Gone | MailError::Odd(_)) => self.compare().await,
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
            let (changed, missing) = self
                .store
                .with(|c| store::follow(c, &self.labels, &events))?;
            if changed {
                self.changed();
            }
            let gone = |id: &String| {
                let mut events = events.iter();
                events.any(|e| matches!(e, Event::Deleted(gone) if gone == id))
            };
            if self.standing.left_out.iter().any(gone) {
                let mut standing = self.standing.clone();
                standing.left_out.retain(|id| !gone(id));
                self.stand(standing)?;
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
        let known = self.store.with(|c| store::known(c, &self.labels))?;
        if !known.is_empty() {
            let mut lists: HashMap<String, HashSet<String>> = HashMap::new();
            let marks = ["UNREAD", "STARRED"].map(str::to_string);
            for label in self.labels.ids().into_iter().chain(marks) {
                match self.client.ids(Which::Label(&label)).await {
                    Ok(ids) => lists.insert(label, ids.into_iter().collect()),
                    // Its mail keeps it as PM has it.
                    Err(MailError::Odd(_)) => continue,
                    Err(e) => return Err(e),
                };
            }
            let there: HashSet<String> = there.into_iter().collect();
            let changed = self
                .store
                .with(|c| store::compare(c, &self.labels, &there, &lists))?;
            if changed {
                self.changed();
            }
        }
        // An empty mailbox has no history to stand at.
        self.stand(Standing {
            whole: at.is_none(),
            history: at,
            ..self.standing.clone()
        })
    }

    /// Every mail there is, newest first, and after that spam and deleted mail, which Gmail's own list
    /// leaves out.
    async fn mails(&mut self) -> Step<Vec<String>> {
        let mut all = self.client.ids(Which::All).await?;
        all.extend(self.out_of_the_way().await?);
        Ok(all)
    }

    async fn out_of_the_way(&mut self) -> Step<Vec<String>> {
        let mut ids = self.client.ids(Which::Label("SPAM")).await?;
        ids.extend(self.client.ids(Which::Label("TRASH")).await?);
        Ok(ids)
    }

    /// The conversation of each mail PM had before it kept that.
    async fn conversations(&mut self) -> Step<()> {
        let unnamed = self.store.with(|c| store::unnamed(c, self.source_id))?;
        if unnamed.is_empty() {
            return Ok(());
        }
        let said = match self.client.conversations().await {
            Ok(said) => said,
            // Mail is read all the same, and the next pass asks again.
            Err(MailError::Odd(_)) => return Ok(()),
            Err(e) => return Err(e),
        };
        self.store
            .with(|c| store::name_threads(c, self.source_id, &unnamed, &said))?;
        self.changed();
        Ok(())
    }

    /// The mails PM hasn't got yet.
    async fn the_rest(&mut self) -> Step<()> {
        let mut there = self.client.ids(Which::All).await?;
        let away = self.out_of_the_way().await?;
        there.extend(away.iter().cloned());
        let mut away: HashSet<String> = away.into_iter().collect();
        away.extend(self.client.ids(Which::Label("DRAFT")).await?);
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
        let known = self.store.with(|c| store::known(c, &self.labels))?;
        let of = there.len();
        let mut missing: Vec<(String, Much)> = there
            .into_iter()
            .filter(|id| !known.contains(id) && !self.standing.left_out.contains(id))
            .map(|id| {
                let much = if recent.contains(&id) {
                    Much::Whole
                } else {
                    Much::Headers
                };
                (id, much)
            })
            .collect();
        self.copying = Some(Progress {
            have: of - missing.len(),
            of,
            work: missing.iter().map(|(_, much)| work(*much)).sum(),
        });
        self.copied(&[]);
        // Newest first within each: the sort keeps the order of equals. The old mail comes last: there can
        // be hours of it, and nobody waits for it.
        let place = |id: &String, much: Much| match much {
            Much::Whole => 0,
            Much::Headers if away.contains(id) => 1,
            Much::Headers => 2,
        };
        missing.sort_by_key(|(id, much)| (place(id, *much), !inbox.contains(id)));
        let old = missing.split_off(missing.partition_point(|(id, much)| place(id, *much) < 2));
        self.fetch(missing).await?;
        if self.report.more {
            return Ok(());
        }
        self.stand(Standing {
            away: true,
            ..self.standing.clone()
        })?;
        self.fetch(old).await?;
        if !self.report.more {
            self.stand(Standing {
                whole: true,
                ..self.standing.clone()
            })?;
        }
        Ok(())
    }

    /// These were asked for, whatever came of it.
    fn copied(&mut self, these: &[(String, Much)]) {
        if let Some(at) = &mut self.copying {
            at.have += these.len();
            let done: usize = these.iter().map(|(_, much)| work(*much)).sum();
            at.work = at.work.saturating_sub(done);
            self.store.copied(*at);
        }
    }

    async fn fetch(&mut self, wanted: Vec<(String, Much)>) -> Step<()> {
        let mut in_a_row = 0;
        for batch in wanted.chunks(SAVE_AT_ONCE) {
            let mut got = Vec::with_capacity(batch.len());
            let before = self.standing.clone();
            for (id, much) in batch {
                if self.time_is_up() {
                    break;
                }
                let stop = match self.mail(id, *much).await {
                    Ok(mail) => {
                        in_a_row = 0;
                        self.standing.left_out.retain(|left| left != id);
                        if !LEFT.iter().any(|l| mail.0.has(l)) {
                            got.push(mail);
                        }
                        continue;
                    }
                    // Deleted since it was listed.
                    Err(MailError::Gone) => {
                        self.standing.left_out.retain(|left| left != id);
                        continue;
                    }
                    Err(MailError::Odd(odd)) => {
                        in_a_row += 1;
                        self.leave_out(id, odd);
                        let left = self.standing.left_out.len();
                        if in_a_row < ODD_IN_A_ROW && left <= MOST_LEFT_OUT {
                            continue;
                        }
                        // It isn't these mails: they are asked for again.
                        self.standing.left_out.truncate(left - in_a_row);
                        odd.into()
                    }
                    Err(e) => e,
                };
                self.save(got).await?;
                self.stand(self.standing.clone())?;
                return Err(stop);
            }
            self.save(got).await?;
            if self.standing != before {
                self.stand(self.standing.clone())?;
            }
            if self.report.more {
                break;
            }
            self.copied(batch);
        }
        Ok(())
    }

    /// A mail, or who, what and when of one whose text PM can't read: opening it asks for the text again.
    async fn mail(&mut self, id: &str, much: Much) -> Step<(RawMail, Much)> {
        match self.client.mail(id, much).await {
            Err(MailError::Odd(odd)) if much == Much::Whole => {
                match self.client.mail(id, Much::Headers).await {
                    Ok(mail) => Ok((mail, Much::Headers)),
                    // What was wrong with the whole one says more.
                    Err(MailError::Odd(_)) => Err(odd.into()),
                    Err(e) => Err(e),
                }
            }
            mail => mail.map(|mail| (mail, much)),
        }
    }

    fn leave_out(&mut self, id: &str, odd: Odd) {
        let standing = &mut self.standing;
        standing.left_out.retain(|left| left != id);
        standing.left_out.push(id.to_string());
        standing.code = odd.code();
        standing.left_by = env!("CARGO_PKG_VERSION").into();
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
        self.store
            .with(|c| store::put_gmail(c, &self.labels, mails))?;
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
