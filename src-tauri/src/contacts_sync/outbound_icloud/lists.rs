// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

//! PM's labels sent to iCloud as lists (plan 7.11), while the account's Lists choice is Keep lists in
//! sync. A list is a card that names its members, so all of this is one card's worth of change per
//! label: a new list, a name, somebody put on or taken off, or the card gone.
//!
//! **What is owed** is never a mark on a person. It is worked out, at each pass, from what the two sides
//! last agreed about who is on which label ([`choices::label_differences`]), and from the renames and
//! deletes PM queued when they were made ([`crate::people::outbox`]). So a list that couldn't be changed
//! today is owed tomorrow, whatever became of the marks. A label nobody in iCloud carries has no list.
//!
//! **A change** is made on the card as it was just read ([`crate::people_icloud::lists`]): the lines of
//! the people it is about, and the name. Whoever else is on the list is Apple's to say, and what changed
//! there meanwhile is read by the next pass: the version PM holds moves on only when the card said,
//! before PM's change and after it, exactly what PM knew.
//!
//! **What is about to go is noted first** ([`SentList`]), and a new list is the label's from the moment
//! it is sent. When no answer comes, the next pass reads the card and knows PM's own write from anybody
//! else's ([`groups::hear`]); a new list that isn't there never was ([`groups::never_made`]), and goes
//! again as the same card.
//!
//! **A delete** follows the contacts' rule: the card is read, and unless it is as PM last knew it the
//! user is asked ([`ListCheck`]). It goes before the lists are read, or the list would come back as the
//! label the user has just deleted.
//!
//! **Left alone:** a list PM couldn't read and went on without, one the user is being asked about, and
//! anyone whose card a list can't name. So is a list PM can't change without losing something of it: the
//! user is told, once, and it is tried again only when it has changed ([`groups::unwritable`]). A label
//! made anew under the name of a list that is still to be deleted, or asked about, gets no list until
//! that is settled, nor does one whose name Apple has given another label's list; under the name of a list
//! that is no label's, it gets that one ([`groups::adopt_spare`]).

use std::collections::btree_map::Entry;
use std::collections::{BTreeMap, HashSet};

use rusqlite::{params, OptionalExtension};

use super::*;
use crate::contacts_accounts;
use crate::contacts_sync::groups::{self, SeenVersion, SentList};
use crate::dav::unread::{gave_up, same_etag, Unread};
use crate::people::fold::{clean_text, fold_key};
use crate::people::outbox::{LabelOp, ListCheck, OP_DELETE, OP_RENAME};
use crate::people_icloud::lists::{self, Change};
use crate::people_icloud::map::Group;

/// What one label's list is owed.
struct Job {
    label: i64,
    /// Where its list is; `None` for a label that has none yet.
    path: Option<String>,
    /// The links to put on it and to take off it.
    on: Vec<i64>,
    off: Vec<i64>,
    /// Its label was renamed in PM.
    renamed: bool,
}

/// What a job comes to once its card has been read: each link with the id a list names it by.
struct Owed {
    /// The label's name, when the list is to have it.
    name: Option<String>,
    on: Vec<(i64, String)>,
    off: Vec<(i64, String)>,
}

impl Owed {
    fn is_nothing(&self) -> bool {
        self.name.is_none() && self.on.is_empty() && self.off.is_empty()
    }

    fn sent(&self) -> SentList {
        let links = |who: &[(i64, String)]| who.iter().map(|(link, _)| *link).collect();
        SentList {
            name: self.name.clone(),
            on: links(&self.on),
            off: links(&self.off),
        }
    }
}

/// A list about to be made.
struct NewList {
    owed: Owed,
    /// Its card's name in the address book, and the path that makes.
    name: String,
    path: String,
    text: String,
}

fn idents(who: &[(i64, String)]) -> Vec<String> {
    who.iter().map(|(_, ident)| ident.clone()).collect()
}

/// The labels whose lists are owed something PM may send now, in the address book `in_book` knows the
/// paths of. Nobody in Trash or with a merge's Undo strip showing (`held`) is moved.
fn jobs(
    conn: &Connection,
    acct: Acct,
    held: &[i64],
    in_book: impl Fn(&str) -> bool,
) -> Result<Vec<Job>> {
    if !contacts_accounts::sends_lists_for(conn, acct)? {
        return Ok(Vec::new());
    }
    let mut jobs: BTreeMap<i64, Job> = BTreeMap::new();
    let taken = names_taken(conn, acct)?;
    let mut in_trash = conn.prepare("SELECT trashed_at IS NOT NULL FROM people WHERE id = ?1")?;
    for d in choices::label_differences(conn, acct)? {
        if !in_book(&d.contact) || held.contains(&d.person) {
            continue;
        }
        if in_trash.query_row(params![d.person], |r| r.get(0))? {
            continue;
        }
        for (keys, on) in [(&d.put_on, true), (&d.taken_off, false)] {
            for key in keys {
                let Some(label) = groups::label_by_key(conn, key)? else {
                    continue;
                };
                let job = job_of(&mut jobs, conn, acct, label)?;
                if job.path.is_some() || !taken.contains(key) {
                    if on { &mut job.on } else { &mut job.off }.push(d.link);
                }
            }
        }
    }
    for op in renames(conn, acct)? {
        if let Some(label) = op.label_id.filter(|_| in_book(&op.external_id)) {
            if can_rename(conn, acct, label, &op.external_id)? {
                job_of(&mut jobs, conn, acct, label)?.renamed = true;
            }
        }
    }
    let owed = |job: &Job| job.renamed || !job.on.is_empty() || !job.off.is_empty();
    Ok(jobs.into_values().filter(owed).collect())
}

/// The names (folded) a list there has, or may have again, that the user or a delete has yet to settle: no
/// label is given a new list by one of them. Nor is one put back whose old list may still be there, by
/// whatever name it goes now.
fn names_taken(conn: &Connection, acct: Acct) -> Result<HashSet<String>> {
    let mut taken = outbox::lists_going(conn, acct)?;
    taken.extend(groups::names_asked_about(conn, acct)?);
    for op in outbox::label_ops(conn, acct)?
        .iter()
        .filter(|o| o.is_kept())
    {
        let label = op.label_id.map(|id| groups::label_name(conn, id));
        taken.extend(label.transpose()?.flatten().map(|name| fold_key(&name)));
    }
    Ok(taken)
}

fn job_of<'a>(
    jobs: &'a mut BTreeMap<i64, Job>,
    conn: &Connection,
    acct: Acct,
    label: i64,
) -> Result<&'a mut Job> {
    Ok(match jobs.entry(label) {
        Entry::Occupied(job) => job.into_mut(),
        Entry::Vacant(new) => new.insert(Job {
            label,
            path: groups::link_row(conn, acct, label)?.flatten(),
            on: Vec::new(),
            off: Vec::new(),
            renamed: false,
        }),
    })
}

/// The renames the account's lists are owed.
fn renames(conn: &Connection, acct: Acct) -> Result<Vec<LabelOp>> {
    let mut owed = outbound::owed_ops(conn, acct)?;
    owed.retain(|o| o.kind == OP_RENAME);
    Ok(owed)
}

/// Whether the list at `path` is still this label's to name. Not while Apple has deleted it or given it
/// another label's name: what the user answers to that says what it is called.
fn can_rename(conn: &Connection, acct: Acct, label: i64, path: &str) -> Result<bool> {
    let mut notes = groups::notes_of(conn, acct)?.into_iter();
    let asked = notes.any(|n| n.label_id == label && n.kind != groups::NOTE_UNWRITABLE);
    Ok(!asked && is_its_list(conn, acct, label, path)?)
}

/// Whether the label called `name` says anything its list doesn't, for a list PM can't change: what the
/// user did to the label may have been undone since, and then there is nothing to tell them.
pub(in crate::contacts_sync) fn is_apart(
    conn: &Connection,
    acct: Acct,
    label: i64,
    name: &str,
) -> Result<bool> {
    let another_name = |op: &LabelOp| {
        op.kind == OP_RENAME && op.label_id == Some(label) && op.from.as_deref() != Some(name)
    };
    if outbox::label_ops(conn, acct)?.iter().any(another_name) {
        return Ok(true);
    }
    let key = fold_key(name);
    let differ = choices::differences(conn, acct, &HashSet::new())?;
    Ok(differ
        .iter()
        .any(|d| d.put_on.contains(&key) || d.taken_off.contains(&key)))
}

/// Forget the renames that have come to nothing: of a label or a list that is gone, or one that is no
/// longer PM's to make ([`can_rename`]). Left owed, each would have a pass run for it every minute.
fn drop_moot_renames(conn: &Connection, acct: Acct, books: &[Url]) -> Result<()> {
    for op in renames(conn, acct)? {
        let path = [op.external_id.clone()];
        let there = books.iter().any(|b| !items::items_in(b, &path).is_empty());
        let stands = match op.label_id {
            Some(label) if there => can_rename(conn, acct, label, &op.external_id)?,
            _ => false,
        };
        if !stands {
            outbox::finish_label_op(conn, acct, &op)?;
        }
    }
    Ok(())
}

fn is_its_list(conn: &Connection, acct: Acct, label: i64, path: &str) -> Result<bool> {
    let list = groups::link_row(conn, acct, label)?.flatten();
    Ok(list.as_deref() == Some(path))
}

/// Whether the account owes iCloud's lists anything a pass could send.
pub(super) fn owes(conn: &Connection, acct: Acct, held: &[i64]) -> Result<bool> {
    Ok(!jobs(conn, acct, held, |_| true)?.is_empty())
}

/// The label's name, and the version of its list as stored.
fn stored(conn: &Connection, acct: Acct, label: i64) -> Result<Option<(String, SeenVersion)>> {
    let row: Option<(String, Option<String>)> = conn
        .query_row(
            "SELECT l.name, s.etag FROM contact_labels l JOIN label_sources s ON s.label_id = l.id \
              WHERE l.id = ?1 AND s.provider = ?2 AND s.account = ?3",
            params![label, acct.provider, acct.email],
            |r| Ok((r.get(0)?, r.get(1)?)),
        )
        .optional()?;
    Ok(row.map(|(name, text)| {
        let version = SeenVersion::parse(text.as_deref()).unwrap_or_default();
        (name, version)
    }))
}

/// Those of `links` that are still to be put `on` this label's list (or off it), each by the id a list
/// names them by. Nobody whose merge has its Undo strip showing by now (`held`).
fn still(
    conn: &Connection,
    links: &[i64],
    label: i64,
    on: bool,
    held: &[i64],
) -> Result<Vec<(i64, String)>> {
    let mut stmt = conn.prepare_cached(
        "SELECT s.snapshot, l.name_key, EXISTS(SELECT 1 FROM person_labels pl \
                  WHERE pl.person_id = p.id AND pl.label_id = l.id), p.id \
           FROM person_sources s JOIN people p ON p.id = s.person_id \
           JOIN contact_labels l ON l.id = ?2 \
          WHERE s.id = ?1 AND s.state = ?3 AND p.trashed_at IS NULL AND s.snapshot IS NOT NULL",
    )?;
    let mut out = Vec::new();
    for &link in links {
        type Row = (String, String, bool, i64);
        let row: Option<Row> = stmt
            .query_row(params![link, label, STATE_LINKED], |r| {
                Ok((r.get(0)?, r.get(1)?, r.get(2)?, r.get(3)?))
            })
            .optional()?;
        let Some((snapshot, key, carries, person)) = row else {
            continue;
        };
        if held.contains(&person) {
            continue;
        }
        let Some(card) = Snap::parse(&snapshot).map(|s| s.card) else {
            continue;
        };
        let agreed = card.labels.iter().any(|l| fold_key(l) == key);
        if carries == on && agreed != on {
            out.extend(lists::member(card.ident.as_deref()).map(|ident| (link, ident)));
        }
    }
    Ok(out)
}

impl<S: Store, T: Transport> Turn<'_, S, T> {
    /// Whether a list may be sent this moment, asked in the guard what is about to go is noted in. `None`:
    /// the account isn't what it was when the pass began.
    fn sends_lists(&self, conn: &Connection) -> Result<Option<bool>> {
        if !choices::still_wanted(conn, self.acct, self.began)? {
            return Ok(None);
        }
        let sending = outbound::sending_now(conn, self.acct, self.ctl.scope.as_deref())?;
        Ok(Some(
            sending && contacts_accounts::sends_lists_for(conn, self.acct)?,
        ))
    }

    /// Whether this path is one of this turn's address book.
    fn holds(&self, path: &str) -> bool {
        !items::items_in(self.book, &[path.to_string()]).is_empty()
    }

    /// Send what the lists of this book are owed, once its people have been sent: somebody new has a card
    /// by now for a list to name. `known` are the lists as the pass read them, which its people are read
    /// against next, so whatever PM learns of a list here is put there too.
    pub(super) async fn send_lists(
        &self,
        books: &[Url],
        known: &mut Vec<Group>,
        unread: &[Unread],
        report: &mut Report,
    ) -> Res<()> {
        let held = self.held_now();
        let jobs = self.store.with(|c| {
            drop_moot_renames(c, self.acct, books)?;
            jobs(c, self.acct, &held, |path| self.holds(path))
        })?;
        for job in &jobs {
            if job.path.as_ref().is_some_and(|p| gave_up(unread, p)) {
                // It waits until the list reads again. A rename is owed all the while, so it is counted,
                // or the account would be tried every minute for it.
                if job.renamed {
                    outbound::tally(report, Item::Failed);
                }
                continue;
            }
            if !outbound::may_send(self.store, self.acct, self.ctl, self.began)? {
                return Ok(());
            }
            let ended = match &job.path {
                Some(path) => self.change_list(job, path, known).await,
                None => self.make_list(job, known).await,
            };
            if !self.count(ended, report).await? {
                return Ok(());
            }
        }
        Ok(())
    }

    /// Everyone whose merge has its Undo strip showing this moment, or had when the pass began.
    fn held_now(&self) -> Vec<i64> {
        let mut held = self.ctl.held.clone();
        held.extend(self.store.held_people());
        held
    }

    // --- a list changed ---

    /// What is still owed to the list just read, in the caller's transaction. A write of PM's that was
    /// never heard about is settled by it first.
    fn owed_now(
        &self,
        tx: &Connection,
        job: &Job,
        list: &Group,
        held: &[i64],
    ) -> Result<Option<Owed>> {
        if !is_its_list(tx, self.acct, job.label, &list.path)? {
            return Ok(None);
        }
        let Some((label, version)) = stored(tx, self.acct, job.label)? else {
            return Ok(None);
        };
        // As the group pass reads a name.
        let name = clean_text(&list.name);
        let ours = version.sent.as_ref().and_then(|s| s.name.as_ref()) == Some(&name);
        groups::hear(tx, self.acct, list)?;
        if ours || name == label {
            groups::settle_rename(tx, self.acct, &list.path, &label, &name)?;
        }
        let owes_name = renames(tx, self.acct)?
            .iter()
            .any(|o| o.external_id == list.path)
            && can_rename(tx, self.acct, job.label, &list.path)?;
        // Renamed at Apple since PM read it, that name is news, which the next pass reads.
        let known = ours || version.seen.as_deref().is_none_or(|seen| seen == name);
        let owed = Owed {
            name: (owes_name && known).then_some(label),
            on: still(tx, &job.on, job.label, true, held)?,
            off: still(tx, &job.off, job.label, false, held)?,
        };
        Ok((!owed.is_nothing()).then_some(owed))
    }

    async fn change_list(&self, job: &Job, path: &str, known: &mut Vec<Group>) -> Asked<Item> {
        // PM's first try was refused: the list had moved.
        let mut again = false;
        loop {
            let fresh = match self.sender.read(path).await? {
                Got::Card(fresh) => fresh,
                // It was deleted at Apple, and the user says what becomes of the label; or it is one PM
                // sent to be made that never was.
                Got::Gone => {
                    self.store.with(|c| {
                        let tx = c.unchecked_transaction()?;
                        groups::never_made(&tx, self.acct, path)?;
                        if is_its_list(&tx, self.acct, job.label, path)? {
                            groups::note_deleted(&tx, self.acct, job.label)?;
                        }
                        Ok(tx.commit()?)
                    })?;
                    return Ok(Item::Done);
                }
                Got::Refused => return Ok(Item::Failed),
            };
            let version = Some(fresh.version.as_str());
            let Some(list) = card_map::read_group(path, version, &fresh.text) else {
                return Ok(Item::Failed);
            };
            // Decided, built and noted under one guard: what goes is what is owed this moment.
            let held = self.held_now();
            let ready = self.store.with(|c| {
                match self.sends_lists(c)? {
                    None => return Ok(None),
                    Some(false) => return Ok(Some(None)),
                    Some(true) => {}
                }
                let tx = c.unchecked_transaction()?;
                // Whether the card, as PM finds it, is the one it knew.
                let known_at = stored(&tx, self.acct, job.label)?.and_then(|(_, v)| v.etag);
                let knew = same_etag(known_at.as_deref(), version);
                let owed = self.owed_now(&tx, job, &list, &held)?;
                let ready = match owed {
                    None => None,
                    Some(owed) => {
                        let change = Change {
                            name: owed.name.as_deref(),
                            put_on: &idents(&owed.on),
                            take_off: &idents(&owed.off),
                        };
                        let text = lists::change(&fresh.text, &change);
                        // One whose bytes aren't text PM can give back is never written either.
                        let text = text.filter(|t| fresh.exact || *t == fresh.text);
                        if text.is_some() {
                            self.note_list(&tx, job.label, path, Some(owed.sent()))?;
                        } else {
                            let version = fresh.version.as_str();
                            groups::note_unwritable(&tx, self.acct, job.label, version)?;
                        }
                        Some((owed, text, knew))
                    }
                };
                tx.commit()?;
                Ok(Some(ready))
            })?;
            // Whatever was settled above was settled by this card, so the people are read against it.
            remember(known, Some(list));
            let Some((owed, text, knew)) = ready.ok_or(Stop::Stopped)? else {
                return Ok(Item::Done);
            };
            // PM can't change this one: said once, and nothing is held up for it.
            let Some(text) = text else {
                return Ok(Item::Asked);
            };
            if text == fresh.text {
                self.agree_list(job.label, path, &owed)?;
                if knew {
                    self.keep_version(job.label, path, &fresh.version)?;
                }
                return Ok(Item::Done);
            }
            match self.sender.change(&fresh, &text, About::List(path)).await {
                Ok(Sent::Done(version)) => {
                    self.agree_list(job.label, path, &owed)?;
                    if let Some(version) = version.filter(|_| knew) {
                        self.keep_version(job.label, path, &version)?;
                    }
                    self.read_list_again(job.label, path, &text, knew, known)
                        .await?;
                    return Ok(Item::Done);
                }
                // Nothing was changed, so nothing is on its way and all of it is still owed: read once
                // more when the list has moved, and left for another pass when it won't stay still.
                Ok(sent @ (Sent::Moved | Sent::Refused)) => {
                    self.nothing_went(job.label, path)?;
                    if again || matches!(sent, Sent::Refused) {
                        return Ok(Item::Failed);
                    }
                    again = true;
                }
                // Apple may have it all the same: the card says, now or at the next pass.
                Err(Trouble::Silent) => {
                    return Ok(match self.sender.read(path).await? {
                        Got::Card(now) if now.text == text => {
                            self.agree_list(job.label, path, &owed)?;
                            self.take_list(job.label, path, &now, knew, known)?;
                            Item::Done
                        }
                        _ => Item::Failed,
                    });
                }
                // Turned away with the whole account.
                Err(stop) => {
                    self.nothing_went(job.label, path)?;
                    return Err(stop);
                }
            }
        }
    }

    fn nothing_went(&self, label: i64, path: &str) -> Res<()> {
        self.store.with(|c| self.note_list(c, label, path, None))
    }

    /// Note what is about to go to the list, or that nothing is on its way.
    fn note_list(
        &self,
        conn: &Connection,
        label: i64,
        path: &str,
        sent: Option<SentList>,
    ) -> Result<()> {
        if let Some((_, version)) = stored(conn, self.acct, label)? {
            groups::store_version(conn, self.acct, path, &SeenVersion { sent, ..version })?;
        }
        Ok(())
    }

    /// Apple has the change: it is what the two agree on now. Which version that is, is
    /// [`Self::keep_version`]'s; without it, the next listing that names the list reads it.
    fn agree_list(&self, label: i64, path: &str, owed: &Owed) -> Res<()> {
        self.store.with(|c| {
            let tx = c.unchecked_transaction()?;
            // Deleted in PM while the request was out, the label's agreed copies went with it.
            if is_its_list(&tx, self.acct, label, path)? {
                if let Some((name, version)) = stored(&tx, self.acct, label)? {
                    for (who, on) in [(&owed.on, true), (&owed.off, false)] {
                        for (link, _) in who {
                            groups::agree_on(&tx, *link, &name, on)?;
                        }
                    }
                    let version = SeenVersion {
                        etag: version.etag,
                        seen: owed.name.clone().or(version.seen),
                        sent: None,
                    };
                    groups::store_version(&tx, self.acct, path, &version)?;
                    groups::drop_notes(&tx, self.acct, label, Some(groups::NOTE_UNWRITABLE))?;
                    if let Some(sent) = &owed.name {
                        groups::settle_rename(&tx, self.acct, path, &name, sent)?;
                    }
                }
            }
            tx.commit()?;
            Ok(())
        })
    }

    /// The list is at a version PM knows all of: one it knew all of before with its own change made (as the
    /// answer to the write names it, and again once it has been read back). A label deleted meanwhile is
    /// owed a delete of it, which PM's own change must not make a question of.
    fn keep_version(&self, label: i64, path: &str, version: &Version) -> Res<()> {
        self.store.with(|c| {
            let etag = Some(version.as_str().to_string());
            let tx = c.unchecked_transaction()?;
            if is_its_list(&tx, self.acct, label, path)? {
                if let Some((_, was)) = stored(&tx, self.acct, label)? {
                    groups::store_version(&tx, self.acct, path, &SeenVersion { etag, ..was })?;
                }
            } else {
                outbox::change_ops(&tx, self.acct, |ops| {
                    let mut ops = ops.iter_mut();
                    let going = ops.find(|o| o.is_delete_of(path));
                    if let Some(check) = going.and_then(|o| o.check.as_mut()) {
                        check.version = etag;
                    }
                })?;
            }
            tx.commit()?;
            Ok(())
        })
    }

    /// Read a list PM has just written. `knew`: PM knew all of it before.
    async fn read_list_again(
        &self,
        label: i64,
        path: &str,
        text: &str,
        knew: bool,
        known: &mut Vec<Group>,
    ) -> Asked<()> {
        // Whatever the read comes to, the people read next in this pass are read against PM's change.
        remember(known, card_map::read_group(path, None, text));
        match self.sender.read(path).await {
            Ok(Got::Card(now)) => {
                let knew = knew && says_the_same(&now.text, text);
                Ok(self.take_list(label, path, &now, knew, known)?)
            }
            // The next listing says so.
            Ok(Got::Gone | Got::Refused) | Err(Trouble::Silent) => Ok(()),
            Err(stop) => Err(stop),
        }
    }

    fn take_list(
        &self,
        label: i64,
        path: &str,
        now: &Fresh,
        knew: bool,
        known: &mut Vec<Group>,
    ) -> Res<()> {
        let version = now.version.as_str();
        remember(known, card_map::read_group(path, Some(version), &now.text));
        if knew {
            self.keep_version(label, path, &now.version)?;
        }
        Ok(())
    }

    // --- a new list ---

    async fn make_list(&self, job: &Job, known: &mut Vec<Group>) -> Asked<Item> {
        let held = self.held_now();
        let ready = self.store.with(|c| {
            match self.sends_lists(c)? {
                None => return Ok(None),
                Some(false) => return Ok(Some(None)),
                Some(true) => {}
            }
            let tx = c.unchecked_transaction()?;
            let new = self.new_list(&tx, job, &held)?;
            tx.commit()?;
            Ok(Some(new))
        })?;
        let Some(new) = ready.ok_or(Stop::Stopped)? else {
            return Ok(Item::Done);
        };
        // A name no list can have.
        let Some(new) = new else {
            return Ok(Item::Failed);
        };
        let (label, path, text) = (job.label, new.path.as_str(), new.text.as_str());
        match self.sender.create(&new.name, text, About::NewList).await {
            Ok(Sent::Done(version)) => {
                self.agree_list(label, path, &new.owed)?;
                if let Some(version) = version {
                    self.keep_version(label, path, &version)?;
                }
                self.read_list_again(label, path, text, true, known).await?;
                Ok(Item::Done)
            }
            Ok(Sent::Moved | Sent::Refused) => {
                // Something may be in its place: the next try is by another path.
                self.store.with(|c| {
                    groups::never_made(c, self.acct, path)?;
                    outbox::forget_group_asked(c, self.acct, label)
                })?;
                Ok(Item::Failed)
            }
            Err(Trouble::Silent) => Ok(match self.sender.read(path).await? {
                Got::Card(now) if now.text == text => {
                    self.agree_list(label, path, &new.owed)?;
                    self.take_list(label, path, &now, true, known)?;
                    Item::Done
                }
                _ => Item::Failed,
            }),
            Err(stop) => Err(stop),
        }
    }

    /// Build the card of a label's new list, and make the list the label's before it goes. `None`: it
    /// isn't owed one any more. `Some(None)`: there can't be one.
    fn new_list(
        &self,
        tx: &Connection,
        job: &Job,
        held: &[i64],
    ) -> Result<Option<Option<NewList>>> {
        let on = still(tx, &job.on, job.label, true, held)?;
        let label: Option<String> = tx
            .query_row(
                "SELECT name FROM contact_labels WHERE id = ?1",
                params![job.label],
                |r| r.get(0),
            )
            .optional()?;
        let has_one = groups::link_row(tx, self.acct, job.label)?.is_some();
        let Some(label) = label.filter(|_| !on.is_empty() && !has_one) else {
            return Ok(None);
        };
        let key = fold_key(&label);
        if names_taken(tx, self.acct)?.contains(&key) {
            return Ok(None);
        }
        // One sent before that wasn't there when PM looked goes as the same card again: should the first turn
        // up after all, they are one.
        let before = outbox::list_to_make_again(tx, self.acct, job.label)?;
        outbox::forget_group_asked(tx, self.acct, job.label)?;
        // A list of the name is there, and was no label's: it is this one's now. The next pass reads it, and
        // then it is owed whoever isn't on it.
        if groups::adopt_spare(tx, self.acct, job.label, &key, |path| self.holds(path))? {
            return Ok(None);
        }
        // An id of the list's own, not the label's: a label can have had a list before this one.
        let before = before.filter(|path| self.holds(path));
        let its_ident =
            |path: &str| Some(path.rsplit('/').next()?.strip_suffix(".vcf")?.to_string());
        let ident = match before.as_deref().and_then(its_ident) {
            Some(ident) => ident,
            None => people::new_ident()?,
        };
        let text = lists::new_list(&ident, &label, &idents(&on));
        let (Some(text), Some(name)) = (text, plan::card_name(&ident)) else {
            return Ok(Some(None));
        };
        let owed = Owed {
            name: Some(label),
            on,
            off: Vec::new(),
        };
        let path = self.path_of(&name);
        let version = SeenVersion {
            sent: Some(owed.sent()),
            ..SeenVersion::default()
        };
        tx.execute(
            "INSERT INTO label_sources(label_id, provider, account, external_id, etag) \
             VALUES (?1, ?2, ?3, ?4, ?5)",
            params![
                job.label,
                self.acct.provider,
                self.acct.email,
                path,
                version.to_json()
            ],
        )?;
        Ok(Some(Some(NewList {
            owed,
            name,
            path,
            text,
        })))
    }

    // --- a list deleted ---

    /// Send the deletes the lists of this book are owed: the first of a book's sends, before its lists
    /// are read.
    pub(super) async fn delete_lists(&self, books: &[Url], report: &mut Report) -> Res<()> {
        let owed = self.store.with(|c| outbound::owed_ops(c, self.acct))?;
        for op in owed.iter().filter(|o| o.kind == OP_DELETE) {
            let path = op.external_id.as_str();
            if !self.holds(path) {
                // Its address book is gone, and the list with it.
                let one = [path.to_string()];
                if books.iter().all(|b| items::items_in(b, &one).is_empty()) {
                    self.store.with(|c| self.list_is_gone(c, path))?;
                }
                continue;
            }
            if !outbound::may_send(self.store, self.acct, self.ctl, self.began)? {
                return Ok(());
            }
            // A label just deleted: its list waits while the Undo is offered.
            if self.store.undo_open().groups.iter().any(|g| g == path) {
                continue;
            }
            let ended = self.delete_list(path).await;
            if !self.count(ended, report).await? {
                return Ok(());
            }
        }
        Ok(())
    }

    fn list_is_gone(&self, conn: &Connection, path: &str) -> Result<()> {
        outbox::drop_label_ops(conn, self.acct, path, Some(OP_DELETE))
    }

    async fn delete_list(&self, path: &str) -> Asked<Item> {
        let gone = || -> Asked<Item> {
            self.store.with(|c| self.list_is_gone(c, path))?;
            Ok(Item::Done)
        };
        // Read, judge, delete. Should the list move in the moment between, it is all done once more.
        for _ in 0..2 {
            let fresh = match self.sender.read(path).await? {
                Got::Card(fresh) => fresh,
                Got::Gone => return gone(),
                Got::Refused => return Ok(Item::Failed),
            };
            // The list went, and somebody's card has its name: never PM's to delete for a label's sake.
            if !card_map::is_group_card(&fresh.text) {
                return gone();
            }
            match self.judge_list(path, fresh.version.as_str())? {
                deletes::Verdict::Go => {}
                deletes::Verdict::Ask => return Ok(Item::Asked),
                deletes::Verdict::CalledOff => return Ok(Item::Done),
            }
            let answer = self.sender.delete(&fresh, About::List(path)).await;
            // Turned away, it never happened, and may be called off again.
            if !matches!(answer, Ok(Sent::Done(_)) | Err(Trouble::Silent)) {
                self.store
                    .with(|c| outbox::note_delete_out(c, self.acct, path, false))?;
            }
            match answer {
                Ok(Sent::Done(_)) => return gone(),
                Ok(Sent::Moved) => {}
                Ok(Sent::Refused) => return Ok(Item::Failed),
                Err(Trouble::Silent) => {
                    return match self.sender.read(path).await? {
                        Got::Gone => gone(),
                        _ => Ok(Item::Failed),
                    }
                }
                Err(stop) => return Err(stop),
            }
        }
        Ok(Item::Failed)
    }

    /// Whether the list, just read at `version`, may go: it is as PM last knew it, or as it was when the
    /// user said to delete it anyway. Otherwise they are asked, under the same guard.
    fn judge_list(&self, path: &str, version: &str) -> Res<deletes::Verdict> {
        let judged = self.store.with(|c| {
            match self.sends_lists(c)? {
                None => return Ok(None),
                Some(false) => return Ok(Some(deletes::Verdict::CalledOff)),
                Some(true) => {}
            }
            let now = iso_now(c)?;
            let mut verdict = deletes::Verdict::CalledOff;
            let is_it = |known: Option<&str>| same_etag(known, Some(version));
            outbox::change_ops(c, self.acct, |ops| {
                let mut ops = ops.iter_mut();
                // (Undone while the first try was out, it is the user's to keep.)
                let Some(op) = ops.find(|o| o.is_delete_of(path) && !o.is_kept()) else {
                    return;
                };
                let out = &mut op.at;
                let check = op.check.get_or_insert_with(ListCheck::default);
                let agreed = check.anyway == Some(true)
                    && is_it(check.asked.as_ref().map(|(version, _)| version.as_str()));
                verdict = if agreed || is_it(check.version.as_deref()) {
                    *out = Some(now);
                    deletes::Verdict::Go
                } else {
                    check.asked = Some((version.to_string(), now));
                    check.anyway = None;
                    deletes::Verdict::Ask
                };
            })?;
            Ok(Some(verdict))
        })?;
        judged.ok_or(Stop::Stopped)
    }
}

/// Whether two texts of a list say the same of what PM reads of one: its name, and who is on it.
fn says_the_same(a: &str, b: &str) -> bool {
    let read = |text| card_map::read_group("", None, text).map(|l| (l.name, l.members));
    read(a).is_some_and(|a| read(b) == Some(a))
}

/// Put what a list says now in place of what the pass read of it.
fn remember(known: &mut Vec<Group>, list: Option<Group>) {
    let Some(list) = list else { return };
    known.retain(|g| !same_path(&g.path, &list.path));
    known.push(list);
}

/// The lists PM wants read whatever a listing names: the ones it has sent something and heard nothing
/// back about, and the ones whose delete the user called off, which are labels again once they are read.
/// The first can't wait for the list to change: what PM noted of its own write says nothing of anybody
/// else's, and somebody put on the list by hand later would be taken for the one PM had put there.
pub(in crate::contacts_sync) fn to_look_for(
    conn: &Connection,
    acct: Acct,
) -> Result<HashSet<String>> {
    let mut stmt = conn.prepare(
        "SELECT external_id, etag FROM label_sources \
          WHERE provider = ?1 AND account = ?2 AND external_id IS NOT NULL",
    )?;
    let listed = stmt
        .query_map(params![acct.provider, acct.email], |r| {
            Ok((r.get::<_, String>(0)?, r.get::<_, Option<String>>(1)?))
        })?
        .collect::<std::result::Result<Vec<_>, _>>()?;
    let unheard = listed.into_iter().filter(|(_, stored)| {
        SeenVersion::parse(stored.as_deref()).is_some_and(|v| v.sent.is_some())
    });
    let mut paths: HashSet<String> = unheard.map(|(path, _)| path).collect();
    let ops = outbox::label_ops(conn, acct)?.into_iter();
    paths.extend(ops.filter(|o| o.is_kept()).map(|o| o.external_id));
    Ok(paths)
}
