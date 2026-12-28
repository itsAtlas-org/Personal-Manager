// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

//! Sending PM's changes to iCloud, person by person: the counterpart of [`super::outbound`], over
//! CardDAV. [`Sends`] is two steps of each address book's turn ([`super::pass_icloud`] says where): the
//! lists the user deleted; then every waiting delete, each person whose link is marked, the new people,
//! and the lists. What goes out does so through [`super::icloud_io`], the one sender.
//!
//! **The gate** is the outbound half's: the account's sending On and its Sync not Paused, the link not
//! `local_only`, no merge Undo strip showing, and nobody in Trash but for a delete the user asked for.
//! It is asked again before every item, and once more in the guard each merge or judgement runs in, so
//! a switch turned while a request is out stops the next one.
//!
//! **Update.** The card is read fresh; the three-way merge takes in what changed at Apple; PM's own
//! changes are made on the text just read, touching only their lines (`people_icloud::patch`); and the
//! PUT carries the version that text had. Refused as stale (412), it is all done once more from a
//! fresh read, and a second refusal becomes a question. **What Apple took becomes the agreed copy at
//! once**, and the card is then read again and merged once more, for its version and for anything that
//! changed at Apple in between: judged against what PM had sent, it can't be mistaken for PM's. What is
//! about to be sent is noted before it goes ([`Snap::sent`]), so a write whose answer never came, or
//! came to a store that had closed, is known for PM's own when the card is next read. A mark that is
//! about nothing of the card's (a label, a star) is cleared with no request at all. A card PM can't read as
//! anybody is never written: the user is told once, and the change waits until it can be read again
//! ([`crate::people::unreadable`]).
//!
//! **Create.** A new card's name is the person's own id, sent only where no card is. That makes a lost
//! answer cheap to settle: the next pass asks for the name. If the card is there it is linked, and if it
//! isn't it is sent again. The agreed copy is kept with the send, before it goes, so an edit made while
//! the answer was out is told from one made at Apple.
//!
//! **Delete.** Never on an old promise: the card is read, and unless it is the one PM last agreed with,
//! and one PM can still read, the user is asked ([`crate::people::deletes`]). iCloud would delete it
//! whatever the request said.
//!
//! **Silence** (no answer, a server error) is nobody's word that nothing happened, so a write that met
//! one is looked up by reading the card. When a card's own requests are met with silence, PM asks
//! whether Apple answers anything else: if it does, the trouble is that card's, which is counted and
//! left waiting while the rest are sent; if it doesn't, the pass ends as it would for any outage. More
//! than a few silences in one turn end its sends whatever else answers, so they can't take hours.
//!
//! **Lists** are cards of their own, and [`lists`] sends them: the deletes before the pass reads Apple's
//! lists, the rest once the people have been sent. A person's card doesn't say which lists they are in,
//! so the merge here leaves labels out of it altogether ([`labels_apart`]) and what was agreed about them
//! stays as it was. For a card PM has never read with its lists, or not since the link was last live, the
//! reading half still has that to do: such a link is left without a version, which is what makes it read
//! the card.

pub(super) mod lists;

use reqwest::Url;
use rusqlite::{params, Connection};

use super::apply;
use super::choices;
use super::groups::LabelMap;
use super::icloud_io::{About, Asked, Fresh, Gate, Got, Sender, Sent, Trouble};
use super::matching;
use super::outbound::{self, field_word, Cand, Item, Res, Taken, Took};
use super::pass::{Ctl, Report, Stop, Store};
use super::stored_where;
use crate::contacts_accounts::{Acct, ListsChoice};
use crate::dav::client::{Client, Transport, Version};
use crate::dav::unread::Unread;
use crate::dav::{href, items};
use crate::error::Result;
use crate::ingest::iso_now;
use crate::people::card::Card;
use crate::people::{
    self, deletes, outbox, pairs, sources, unreadable, STATE_GONE, STATE_IGNORED, STATE_LINKED,
    STATE_LOCAL_ONLY, STATE_PENDING_CREATE, STATE_PENDING_DELETE,
};
use crate::people_google::map::{Mapped, Snap, Unchecked};
use crate::people_google::merge::{merge, Conflict, Send, Side, Single};
use crate::people_icloud::map::{self as card_map, Group};
use crate::people_icloud::{plan, untouched};

/// How a card's lists read while it is merged for sending: not at all.
fn labels_apart() -> LabelMap {
    LabelMap {
        off: true,
        ..LabelMap::default()
    }
}

/// Whether the account is sending and owes iCloud anything, asked once as a book's turn begins: the
/// cards read for the pass are read after the sends, or an older copy of one would be applied over
/// what was just sent.
pub(super) fn owes(conn: &Connection, acct: Acct, ctl: &Ctl) -> Result<bool> {
    let scope = ctl.scope.as_deref();
    Ok(outbound::has_work(conn, acct, scope, &ctl.held)?
        || outbound::sending_now(conn, acct, scope)? && lists::owes(conn, acct, &ctl.held)?)
}

/// Whether PM has something for iCloud on this marked link, by what the two last agreed on: what the
/// question before sending is turned on counts, and what is asked of a link before Apple is.
pub(super) fn owes_something(conn: &Connection, source_id: i64, person_id: i64) -> Result<bool> {
    let row = matching::source_by_row(conn, source_id)?;
    let Some(row) = row else {
        return Ok(false);
    };
    let Some(agreed) = row.snapshot.as_deref().and_then(Snap::parse) else {
        return Ok(true);
    };
    // A write nobody answered: only the card says what the two agree on.
    if agreed.sent.is_some() {
        return Ok(true);
    }
    let open: Vec<Conflict> = row
        .conflicts
        .as_deref()
        .and_then(|t| serde_json::from_str(t).ok())
        .unwrap_or_default();
    let pm = apply::load_pm(conn, person_id, Some(source_id))?;
    let theirs = Side {
        card: &agreed.card,
        starred: agreed.starred,
        src_keys: &[],
    };
    let mine = Side {
        card: &pm.card,
        starred: pm.starred,
        src_keys: &pm.src_keys,
    };
    let changes = merge(Some(&theirs), &mine, &theirs, &open, "").send;
    let known = known(
        conn,
        source_id,
        person_id,
        &changes,
        &agreed.card,
        agreed.starred,
    )?;
    Ok(plan::would_change(&agreed.card, &changes, &known))
}

/// What PM knows of the person besides `changes`, for the plan of what to send: its name for them,
/// what it called them before, and what the user has said stays in PM.
fn known(
    conn: &Connection,
    source_id: i64,
    person_id: i64,
    changes: &[Send],
    theirs: &Card,
    starred: bool,
) -> Result<plan::Known> {
    Ok(plan::Known {
        shown: apply::load_pm(conn, person_id, Some(source_id))?
            .card
            .display_name,
        former: outbox::former_names(conn, source_id)?,
        kept: outbound::kept_in_pm(conn, source_id, person_id, changes, theirs, starred)?,
    })
}

/// Which of the account's books a send belongs to: the one its card is in, and the first for a new
/// card. `None` for a card in none of them.
fn book_of(books: &[Url], cand: &Cand) -> Option<usize> {
    let Some(path) = &cand.resource else {
        return Some(0);
    };
    let path = std::slice::from_ref(path);
    let holds = |book: &Url| !items::items_in(book, path).is_empty();
    books.iter().position(holds)
}

/// One book's sends.
struct Turn<'a, S, T> {
    store: &'a S,
    sender: Sender<'a, T>,
    acct: Acct<'a>,
    ctl: &'a Ctl,
    began: &'a ListsChoice,
    book: &'a Url,
    /// The cards this pass's listing said had gone.
    went: &'a [String],
}

/// The book `books[at]` of an account whose sends are asked for. `began` is the Lists choice the pass
/// began with.
pub(super) struct Sends<'a, S, T> {
    pub(super) store: &'a S,
    pub(super) client: &'a Client<T>,
    pub(super) acct: Acct<'a>,
    pub(super) ctl: &'a Ctl,
    pub(super) began: &'a ListsChoice,
    pub(super) books: &'a [Url],
    pub(super) at: usize,
}

impl<'a, S: Store, T: Transport> Sends<'a, S, T> {
    fn turn(&self, went: &'a [String]) -> Res<Turn<'a, S, T>> {
        let gate = self.store.with(|c| Gate::for_account(c, self.acct))?;
        let book = &self.books[self.at];
        Ok(Turn {
            store: self.store,
            sender: Sender::new(self.client, book, gate),
            acct: self.acct,
            ctl: self.ctl,
            began: self.began,
            book,
            went,
        })
    }

    /// Send the deletes of lists whose label the user deleted, before the book's lists are read.
    pub(super) async fn delete_lists(&self, report: &mut Report) -> Res<()> {
        if !outbound::may_send(self.store, self.acct, self.ctl, self.began)? {
            return Ok(());
        }
        self.turn(&[])?.delete_lists(self.books, report).await
    }

    /// Send the rest of what PM owes the book: its people, then its lists. `went` are the cards the
    /// pass's listing said had gone, `known` the lists as the pass read them (and as PM leaves them), and
    /// `unread` the cards it couldn't read. Stops (with a [`Stop`]) on what stops the whole account; what
    /// is wrong with one card is counted in `report`, and the others are still sent.
    pub(super) async fn run(
        &self,
        went: &'a [String],
        known: &mut Vec<Group>,
        unread: &[Unread],
        report: &mut Report,
    ) -> Res<()> {
        if !outbound::may_send(self.store, self.acct, self.ctl, self.began)? {
            return Ok(());
        }
        let turn = self.turn(went)?;
        if turn.send_people(self.books, self.at, report).await? {
            turn.send_lists(self.books, known, unread, report).await?;
        }
        Ok(())
    }
}

impl<S: Store, T: Transport> Turn<'_, S, T> {
    /// Take in how one item ended. `false`: enough of them were met with silence that the rest wait for
    /// another pass, and this one goes on to read. (So much of it isn't the cards' own trouble, and each
    /// silence can last half a minute.)
    async fn count(&self, ended: Asked<Item>, report: &mut Report) -> Res<bool> {
        let refusal = self.sender.refusal();
        let item = match ended {
            Ok(item) => item,
            Err(Trouble::Stop(stop)) => outbound::one_item(self.store, Err(stop))?,
            Err(Trouble::Silent) => {
                self.sender.answers().await?;
                Item::Failed
            }
        };
        let item = match (item, refusal) {
            (Item::Failed, Some(status)) => Item::Refused(status),
            (item, _) => item,
        };
        outbound::tally(report, item);
        Ok(self.sender.silences() <= items::FEW)
    }

    /// The deletes the user asked for, then each marked link, then the new people. `false`: the sends are
    /// over for this pass.
    async fn send_people(&self, books: &[Url], at: usize, report: &mut Report) -> Res<bool> {
        if !self.check_last_writes(books, at).await? {
            return Ok(false);
        }
        let mut in_vain = None;
        let ended = self.send_each(books, at, report, &mut in_vain).await;
        if let Some(id) = in_vain {
            // Those behind it weren't taken apart because of it: next time they go first.
            let last = |c: &Connection| outbound::goes_last(c, self.acct, id);
            let _ = self.store.with(last);
        }
        ended
    }

    /// Read the cards an earlier pass wrote and couldn't read again ([`Snap::unchecked`]) before anything else
    /// goes: one that has lost something ends the sends. One that still can't be had is left for the
    /// next listing, and holds nobody up. `false`: too many were met with silence for this pass to send.
    async fn check_last_writes(&self, books: &[Url], at: usize) -> Res<bool> {
        let waiting = self.store.with(|c| {
            let mut all = c.prepare(
                "SELECT id, external_id FROM person_sources \
                  WHERE provider = ?1 AND account = ?2 AND state = ?3 AND person_id IS NOT NULL \
                    AND etag IS NULL AND external_id IS NOT NULL \
                    AND snapshot LIKE '%\"unchecked\":{%'",
            )?;
            let linked = params![self.acct.provider, self.acct.email, STATE_LINKED];
            let rows = all.query_map(linked, |r| Ok((r.get(0)?, r.get(1)?)))?;
            Ok(rows.collect::<std::result::Result<Vec<(i64, String)>, _>>()?)
        })?;
        for (link, path) in waiting {
            let here = std::slice::from_ref(&path);
            if items::items_in(&books[at], here).is_empty() {
                continue;
            }
            match self.read_again(link, &path, false).await {
                Ok(()) => {}
                Err(Trouble::Silent) => {}
                Err(Trouble::Stop(stop)) => return Err(stop),
            }
            if self.sender.silences() > items::FEW {
                return Ok(false);
            }
        }
        // What Apple said of these is no answer to what goes next.
        self.sender.refusal();
        Ok(true)
    }

    /// `in_vain` is told whose change was the first to be taken apart for nothing.
    async fn send_each(
        &self,
        books: &[Url],
        at: usize,
        report: &mut Report,
        in_vain: &mut Option<i64>,
    ) -> Res<bool> {
        let (acct, ctl) = (self.acct, self.ctl);
        let work = self
            .store
            .with(|c| outbound::candidates(c, acct, &ctl.held))?;
        for cand in &work {
            match book_of(books, cand) {
                Some(its) if its == at => {}
                // Its book is gone, or somewhere else: a 404 there would say nothing of the card, so nothing
                // is asked. Counted once, so the account waits out its ladder instead of trying every minute.
                None if at == 0 => {
                    outbound::tally(report, Item::Failed);
                    continue;
                }
                _ => continue,
            }
            if !outbound::may_send(self.store, acct, ctl, self.began)? {
                return Ok(false);
            }
            // A merge made since the list was read has its Undo strip showing: this one stays marked for a
            // later pass. So does the delete of somebody just moved to Trash.
            let waits = if cand.state == STATE_PENDING_DELETE {
                outbound::is_undo_open(self.store, cand)?
            } else {
                outbound::is_held_now(self.store, cand)?
            };
            if waits {
                continue;
            }
            let (failed_before, vain_before) = (report.send_failed, report.apart_in_vain);
            let ended = match cand.state.as_str() {
                STATE_PENDING_DELETE => self.delete_one(cand).await,
                STATE_PENDING_CREATE => self.create_one(cand).await,
                _ => self.update_one(cand, report).await,
            };
            if report.apart_in_vain && !vain_before {
                *in_vain = Some(cand.id);
            }
            let go_on = self.count(ended, report).await?;
            if report.send_failed > failed_before {
                // A store that can't take even this stops at the next item's own questions.
                let _ = self.store.with(|c| outbound::tried(c, cand.id));
            }
            if !go_on {
                return Ok(false);
            }
        }
        Ok(true)
    }
}

/// What a create is built from.
struct Prep {
    labels: Vec<String>,
    card: plan::NewCard,
    /// PM's mapped fields as they were when the card was built.
    digest: String,
}

impl<S: Store, T: Transport> Turn<'_, S, T> {
    /// A card as the person it is. `None` for one PM can't read as somebody (a list has the path now, a
    /// card with no name): PM neither writes nor deletes it.
    fn person(path: &str, fresh: &Fresh) -> Option<Mapped> {
        if card_map::is_group_card(&fresh.text) {
            return None;
        }
        let person = card_map::read_person(path, Some(fresh.version.as_str()), &fresh.text)?;
        person.card.is_some().then_some(person)
    }

    /// Merge a freshly read card into PM in one transaction, and say what is left to send.
    /// [`Took::Nobody`] when sending was turned off, too.
    ///
    /// The merge knows nothing of the person's lists. A link PM held no version for (`versioned` is
    /// false) is therefore left without one, so the pass still reads the card with its lists: they may
    /// have changed while PM wasn't reading it, and only that says so.
    fn stage(
        &self,
        source_id: i64,
        m: &Mapped,
        versioned: bool,
    ) -> Res<Took<(Taken, Vec<Send>, plan::Known)>> {
        let stage = self.store.with(|c| {
            if !choices::still_wanted(c, self.acct, self.began)? {
                return Ok(None);
            }
            if !outbound::sending_now(c, self.acct, self.ctl.scope.as_deref())? {
                return Ok(Some(Took::Nobody));
            }
            let tx = c.unchecked_transaction()?;
            let taken = match outbound::take_in(&tx, self.acct, source_id, m, &labels_apart())? {
                Took::In(taken) => taken,
                Took::Nobody => return Ok(Some(Took::Nobody)),
                Took::NoRoom => return Ok(Some(Took::NoRoom)),
            };
            if !versioned {
                forget_version(&tx, source_id)?;
            }
            if !outbound::sending_now(&tx, self.acct, self.ctl.scope.as_deref())? {
                // What this card has lost since PM's last write has just ended the sends.
                tx.commit()?;
                return Ok(Some(Took::Nobody));
            }
            let pm_only = outbox::pm_only_fields(&tx, source_id)?;
            let owed = |s: &&Send| !pm_only.contains(&field_word(s));
            let sends: Vec<Send> = taken.merged.send.iter().filter(owed).cloned().collect();
            let (held, known) = match m.card.as_ref() {
                Some(card) => (
                    &card.details[..],
                    known(&tx, source_id, taken.person_id, &sends, card, m.starred)?,
                ),
                None => (&[][..], plan::Known::default()),
            };
            let (sends, known) = plan::going(held, sends, known);
            tx.commit()?;
            Ok(Some(Took::In((taken, sends, known))))
        })?;
        stage.ok_or(Stop::Stopped)
    }

    // --- update ---

    /// Clear the mark of a link PM has nothing for iCloud on, without a request. Everything PM changes
    /// about a person marks their links, a label or a star too, and an account whose sending has just
    /// been turned on, or whose lists are kept again, can have such marks on everyone: Apple isn't asked
    /// for a thousand cards one by one to be told nothing. One PM holds no version for is read with the
    /// rest, by the reading half.
    fn nothing_for_apple(&self, cand: &Cand) -> Res<bool> {
        self.store.with(|c| {
            let row = matching::source_by_row(c, cand.id)?;
            let Some(person_id) = row.and_then(|r| r.person_id) else {
                return Ok(false);
            };
            if owes_something(c, cand.id, person_id)? {
                return Ok(false);
            }
            c.execute(
                "UPDATE person_sources SET dirty_at = NULL WHERE id = ?1 AND state = ?2",
                params![cand.id, STATE_LINKED],
            )?;
            Ok(true)
        })
    }

    /// Send what PM changed of one person. Refused whole over what may be one value, it goes a field at a
    /// time: that value then holds back its own field, and not everything else PM changed on the card.
    async fn update_one(&self, cand: &Cand, report: &mut Report) -> Asked<Item> {
        let mut fields = Vec::new();
        let whole = self.update_with(cand, report, None, &mut fields).await?;
        let (Item::Failed, Some(status)) = (&whole, self.sender.may_be_one_value()) else {
            return Ok(whole);
        };
        if let [field] = &fields[..] {
            note_refused(report, status, field);
        }
        if fields.len() < 2 || report.apart_in_vain {
            return Ok(whole);
        }
        let (mut went, mut refused) = (false, None);
        for field in &fields {
            // The same questions [`Self::send_people`] asks before each send.
            if !outbound::may_send(self.store, self.acct, self.ctl, self.began)?
                || outbound::is_held_now(self.store, cand)?
            {
                return Ok(if went { Item::Partial } else { Item::Failed });
            }
            self.sender.refusal();
            let ended = self
                .update_with(cand, report, Some(field), &mut Vec::new())
                .await?;
            match ended {
                Item::Failed => {
                    let status = self.sender.refusal().unwrap_or(status);
                    note_refused(report, status, field);
                    refused = Some(status);
                }
                Item::Asked => report.changed = true,
                _ => went = true,
            }
        }
        match refused {
            // Nothing is left to send: this says so, and clears the mark.
            None => self.update_with(cand, report, None, &mut Vec::new()).await,
            Some(_) if went => Ok(Item::Partial),
            Some(status) => {
                report.apart_in_vain = true;
                Ok(Item::Refused(status))
            }
        }
    }

    /// [`Self::update_one`] with everything PM changed, or with `only` one field of it, which leaves the
    /// person marked for the rest. `fields` is told what was in a change Apple didn't take.
    async fn update_with(
        &self,
        cand: &Cand,
        report: &mut Report,
        only: Option<&str>,
        fields: &mut Vec<String>,
    ) -> Asked<Item> {
        let rest = only.is_some();
        let Some(path) = cand.resource.as_deref() else {
            return Ok(Item::Failed);
        };
        if self.nothing_for_apple(cand)? {
            return Ok(Item::Done);
        }
        // The version PM's first try was refused at.
        let mut refused: Option<Version> = None;
        loop {
            let fresh = match self.sender.read(path).await? {
                Got::Card(fresh) => Some(fresh),
                Got::Gone => {
                    self.store.with(|c| outbound::mark_gone(c, cand.id))?;
                    return Ok(Item::Done);
                }
                Got::Refused => None,
            };
            // The record says of one Apple won't give that the change isn't on its way.
            report.changed |= self
                .store
                .with(|c| stored_where::note_refused(c, cand.id, fresh.is_none()))?;
            let Some(fresh) = fresh else {
                return Ok(Item::Failed);
            };
            let Some(person) = Self::person(path, &fresh) else {
                self.store.with(|c| unreadable::note(c, cand.id))?;
                return Ok(Item::Asked);
            };
            let stage = self.stage(cand.id, &person, cand.versioned)?;
            let (taken, sends, known) = match stage {
                Took::In(stage) => stage,
                Took::Nobody => return Ok(Item::Done),
                Took::NoRoom => return Ok(outbound::held_back(outbound::NOT_TAKEN)),
            };
            let (sends, known) = match only {
                Some(field) => only_field(field, sends, known),
                None => (sends, known),
            };
            // A card whose bytes aren't text PM can give back is never written to.
            let planned = if fresh.exact {
                plan::update_with(&fresh.text, &sends, &known)
            } else {
                plan::ask_all(&sends, &known)
            };
            let these =
                |at: &[usize]| -> Vec<Send> { at.iter().map(|&i| sends[i].clone()).collect() };
            let ask = |about: &[Send], unwritable: bool| {
                self.store.with(|c| {
                    let person_id = taken.person_id;
                    outbound::raise_conflicts(c, cand.id, person_id, about, &person, unwritable)
                })
            };
            // What can't be written without losing something of the card is the user's to settle.
            let asks = !planned.asked.is_empty();
            ask(&these(&planned.asked), true)?;
            // The rest of them, asked about or with no place in iCloud, stay what they are edits of.
            let made = these(&planned.made);
            let Some(text) = planned.text else {
                self.store
                    .with(|c| outbound::settle(c, cand.id, &taken, rest, &made))?;
                return Ok(if asks { Item::Asked } else { Item::Done });
            };
            // What the two agree on once it arrives: the card, but for what of Apple's PM has yet to
            // learn from it.
            let meant = planned.agreed.as_deref().unwrap_or(&text);
            let unchecked = Unchecked {
                was: person.card.clone().unwrap_or_default(),
                left_alone: untouched::sent_back(&fresh.text, &text),
            };
            self.store
                .with(|c| note_sent(c, cand.id, path, meant, unchecked))?;
            let about = About::Card(person.ident.as_deref());
            let answer = self.sender.change(&fresh, &text, about).await;
            // Turned away, for whatever reason, it never happened. Kept noted, it would be weighed against
            // the card as if it might have.
            if !matches!(answer, Ok(Sent::Done(_)) | Err(Trouble::Silent)) {
                self.store.with(|c| nothing_went(c, cand.id, true))?;
            }
            match answer {
                Ok(Sent::Done(version)) => {
                    self.agree(
                        cand.id,
                        path,
                        meant,
                        version.as_ref(),
                        (&taken, rest),
                        &made,
                    )?;
                    self.read_again(cand.id, path, cand.versioned).await?;
                    return Ok(Item::Done);
                }
                Ok(Sent::Moved) if refused.is_none() => refused = Some(fresh.version),
                // It never moved: Apple won't take the change, whatever it calls the reason.
                Ok(Sent::Moved) if refused.as_ref() == Some(&fresh.version) => {
                    *fields = fields_of(&made, person.card.as_ref(), &known);
                    return Ok(Item::Failed);
                }
                // Nothing to ask about (only the name was going): it waits for another pass.
                Ok(Sent::Moved) if planned.made.is_empty() => return Ok(Item::Failed),
                Ok(Sent::Moved) => {
                    ask(&made, false)?;
                    self.store
                        .with(|c| outbound::settle(c, cand.id, &taken, rest, &[]))?;
                    return Ok(Item::Asked);
                }
                Ok(Sent::Refused) => {
                    *fields = fields_of(&made, person.card.as_ref(), &known);
                    return Ok(Item::Failed);
                }
                // Apple may have it all the same: the card says.
                Err(Trouble::Silent) => {
                    return Ok(match self.sender.read(path).await? {
                        Got::Card(now) if now.text == text => {
                            let version = Some(&now.version);
                            self.agree(cand.id, path, meant, version, (&taken, rest), &made)?;
                            self.took(cand.id, path, &now, cand.versioned)?;
                            Item::Done
                        }
                        // It answers, and the card is as it was: the change is what it can't take.
                        Got::Card(now) if now.version == fresh.version => {
                            *fields = fields_of(&made, person.card.as_ref(), &known);
                            Item::Failed
                        }
                        _ => Item::Failed,
                    });
                }
                Err(stop) => return Err(stop),
            }
        }
    }

    /// Apple has the text PM sent: it is what the two agree on now. The mark is cleared, unless PM changed
    /// the person while the request was out, or there is more of it to send (`rest`). The
    /// link's own version waits for the card to be read again ([`Self::read_again`]): without one, the next
    /// listing reads it, and either checks it against what PM sent ([`Snap::unchecked`]).
    fn agree(
        &self,
        source_id: i64,
        path: &str,
        text: &str,
        version: Option<&Version>,
        (taken, rest): (&Taken, bool),
        made: &[Send],
    ) -> Res<()> {
        self.store.with(|c| {
            let tx = c.unchecked_transaction()?;
            let noted = matching::source_by_row(&tx, source_id)?
                .and_then(|row| Snap::parse(row.snapshot.as_deref()?));
            let (labels, unchecked) = noted
                .map(|s| (s.card.labels, s.unchecked))
                .unwrap_or_default();
            // Whatever became of the link meanwhile (deleted in PM, switched off), this is what the card
            // says there: a delete is checked against it. But nothing of someone PM has deleted for
            // good is written back to it.
            tx.execute(
                "UPDATE person_sources SET etag = NULL, snapshot = ?2, synced_at = ?3 \
                  WHERE id = ?1 AND person_id IS NOT NULL AND state IN (?4, ?5, ?6)",
                params![
                    source_id,
                    snapshot_of(path, text, version, labels, unchecked),
                    iso_now(&tx)?,
                    STATE_LINKED,
                    STATE_PENDING_DELETE,
                    STATE_LOCAL_ONLY
                ],
            )?;
            outbound::settle_in(&tx, source_id, taken, rest, made)?;
            tx.commit()?;
            Ok(())
        })
    }

    /// Read a card PM has just written, and take in what it says now: its version, and anything that has
    /// changed at Apple since. A card that can't be read just now is left for the next listing.
    async fn read_again(&self, source_id: i64, path: &str, versioned: bool) -> Asked<()> {
        match self.sender.read(path).await {
            Ok(Got::Card(now)) => Ok(self.took(source_id, path, &now, versioned)?),
            Ok(Got::Gone) => Ok(self.store.with(|c| outbound::mark_gone(c, source_id))?),
            Ok(Got::Refused) | Err(Trouble::Silent) => Ok(()),
            Err(stop) => Err(stop),
        }
    }

    fn took(&self, source_id: i64, path: &str, now: &Fresh, versioned: bool) -> Res<()> {
        // What the merge finds left to send is an edit made in PM meanwhile, which has its own mark.
        if let Some(person) = Self::person(path, now) {
            self.stage(source_id, &person, versioned)?;
        }
        Ok(())
    }

    // --- create ---

    async fn create_one(&self, cand: &Cand) -> Asked<Item> {
        let mut again = false;
        if cand.sent {
            // It went out and no answer came: the card is there, or it never was.
            let Some(path) = self.store.with(|c| Ok(self.awaited(c, cand.id)))? else {
                return Ok(Item::Done);
            };
            match self.sender.read(&path).await? {
                Got::Card(card) => return self.found(cand.id, &path, &card),
                Got::Refused => return Ok(Item::Failed),
                Got::Gone if self.went.iter().any(|p| same_path(p, &path)) => {
                    // It was there, and someone has deleted it at Apple since.
                    self.store
                        .with(|c| made_and_gone(c, self.acct, cand.id, &path))?;
                    return Ok(Item::Asked);
                }
                Got::Gone => again = true,
            }
        }
        let ended = self.create_with(cand, again, false).await?;
        // Refused over what may be one value: the name goes alone, and the rest follows as a change, which
        // says what Apple doesn't take.
        if !matches!(ended, Item::Failed) || self.sender.may_be_one_value().is_none() {
            return Ok(ended);
        }
        let waits = self.store.with(|c| {
            let sql = "SELECT EXISTS(SELECT 1 FROM person_sources WHERE id = ?1 AND state = ?2)";
            Ok(
                c.query_row(sql, params![cand.id, STATE_PENDING_CREATE], |r| {
                    r.get::<_, bool>(0)
                })?,
            )
        })?;
        if !waits || outbound::is_held_now(self.store, cand)? {
            return Ok(ended);
        }
        self.create_with(cand, true, true).await
    }

    /// Make the card, with everything iCloud has a place for or (`bare`) with nothing but the name.
    async fn create_with(&self, cand: &Cand, again: bool, bare: bool) -> Asked<Item> {
        let prep = self.store.with(|c| {
            if !choices::still_wanted(c, self.acct, self.began)? {
                return Ok(None);
            }
            if !outbound::sending_now(c, self.acct, self.ctl.scope.as_deref())? {
                return Ok(Some(None));
            }
            Ok(Some(self.prepare_and_mark(c, cand.id, again, bare)?))
        })?;
        let Some(prep) = prep.ok_or(Stop::Stopped)? else {
            // With nothing but a name to them, there is nothing to leave out.
            return Ok(if bare { Item::Failed } else { Item::Done });
        };
        let path = self.path_of(&prep.card.name);
        let about = About::New(&prep.labels);
        match self
            .sender
            .create(&prep.card.name, &prep.card.text, about)
            .await
        {
            Ok(Sent::Done(version)) => {
                let made = self
                    .store
                    .with(|c| self.link_created(c, cand.id, &path, &prep, version.as_ref()))?;
                if !made {
                    return Ok(Item::Failed);
                }
                // (A list may name them already: one they were in before their last card was deleted.)
                self.read_again(cand.id, &path, false).await?;
                Ok(Item::Done)
            }
            // A card with this person's id is there already. It isn't the one just refused, so what was
            // just built says nothing about it: the two are compared as if they had never met, now or at
            // the next pass, should the card not be had yet.
            Ok(Sent::Moved) => {
                self.store.with(|c| note_not_ours(c, cand.id, &path))?;
                match self.sender.read(&path).await? {
                    Got::Card(card) => self.found(cand.id, &path, &card),
                    // Turned away for some other reason.
                    Got::Gone => {
                        self.store.with(|c| wait_again(c, cand.id))?;
                        Ok(Item::Failed)
                    }
                    Got::Refused => Ok(Item::Failed),
                }
            }
            // Turned away, so nothing is there: it waits to be sent again.
            Ok(Sent::Refused) => {
                self.store.with(|c| wait_again(c, cand.id))?;
                Ok(Item::Failed)
            }
            // It stays sent, to be looked for; but if it can be found right away, it is.
            Err(Trouble::Silent) => match self.sender.read(&path).await? {
                Got::Card(card) => self.found(cand.id, &path, &card),
                _ => Ok(Item::Failed),
            },
            // Turned away with the whole account, so nothing is there.
            Err(stop) => {
                self.store.with(|c| wait_again(c, cand.id))?;
                Err(stop)
            }
        }
    }

    fn path_of(&self, name: &str) -> String {
        format!("{}/{name}", self.book.path().trim_end_matches('/'))
    }

    /// The path of the card an unanswered create was for, while it is still awaited.
    fn awaited(&self, conn: &Connection, source_id: i64) -> Option<String> {
        let (snapshot, ident): (Option<String>, String) = conn
            .query_row(
                "SELECT s.snapshot, p.uid FROM person_sources s JOIN people p ON p.id = s.person_id \
                  WHERE s.id = ?1 AND s.state = ?2 AND s.dirty_at IS NULL AND p.trashed_at IS NULL",
                params![source_id, STATE_PENDING_CREATE],
                |r| Ok((r.get(0)?, r.get(1)?)),
            )
            .ok()?;
        let at = snapshot.as_deref().and_then(Snap::parse)?.at;
        at.or_else(|| Some(self.path_of(&plan::card_name(&ident)?)))
    }

    /// Build the new card and mark the create as sent, in one transaction and before it goes: `dirty_at`
    /// cleared, the time in `synced_at`, where it goes, and what the card says as the agreed copy, so a
    /// card found later is judged against it. Of two sends whose answers were both lost there is no telling
    /// which one is there, and where the person had a card before, that one may be back: of such a send
    /// it is only what was sent ([`Snap::sent`]), and what the card says otherwise is asked about.
    ///
    /// Sent again, it goes by the name it went by, whoever the person is by now: should the first turn up
    /// after all, it is in the way of the second. `None`: there is nothing to make, for someone who has a
    /// card here by now too.
    fn prepare_and_mark(
        &self,
        conn: &Connection,
        source_id: i64,
        again: bool,
        bare: bool,
    ) -> Result<Option<Prep>> {
        let tx = conn.unchecked_transaction()?;
        let Some(row) = matching::source_by_row(&tx, source_id)? else {
            return Ok(None);
        };
        let Some(person_id) = row.person_id else {
            return Ok(None);
        };
        if row.state != STATE_PENDING_CREATE || row.external_id.is_some() {
            return Ok(None);
        }
        let person = people::get_person_core(&tx, person_id)?;
        if person.trashed_at.is_some() {
            return Ok(None);
        }
        if outbox::drop_covered_create(&tx, source_id, person_id, self.acct)? {
            tx.commit()?;
            return Ok(None);
        }
        let all = Card::from_person(&person);
        let noted = row.snapshot.as_deref().and_then(Snap::parse);
        let went_to = noted.and_then(|s| s.at);
        // It went once, whatever has become of the link since.
        let again = again || went_to.is_some();
        let went_by = went_to.and_then(|at| ident_at(&at).map(str::to_string));
        let theirs = sources::idents_of(&tx, person_id)?.unwrap_or_default();
        let ident = went_by.filter(|ident| again && theirs.contains(ident));
        let named = Card {
            details: Vec::new(),
            notes: String::new(),
            born_on: None,
            ..all.clone()
        };
        let whole = named == all;
        if bare && whole {
            return Ok(None);
        }
        let shows = if bare { &named } else { &all };
        let made = plan::new_card(ident.as_ref().unwrap_or(&person.ident), shows);
        let Some(mut card) = made else {
            return Ok(None);
        };
        card.left_out |= bare;
        let path = self.path_of(&card.name);
        let had_one = matching::source_by_name(&tx, self.acct, &path)?.is_some();
        let noted = if again || had_one {
            sent_snap(&path, &card.text, Snap::default())
        } else {
            snap_of(&path, &card.text, None, Vec::new()).unwrap_or_default()
        };
        let noted = Snap {
            at: Some(path),
            unchecked: new_card(),
            ..noted
        };
        tx.execute(
            "UPDATE person_sources SET dirty_at = NULL, synced_at = ?2, snapshot = ?3 WHERE id = ?1",
            params![source_id, iso_now(&tx)?, noted.to_json()],
        )?;
        // What goes is the person's rows as they are: one edited before PM hears back is still an edit
        // of the item that went.
        pairs::agree(&tx, person_id, source_id, &[])?;
        let prep = Prep {
            labels: all.labels,
            card,
            digest: outbox::mapped_digest(&tx, person_id)?,
        };
        tx.commit()?;
        Ok(Some(prep))
    }

    /// Apple made the card: the source links to it. What PM changed while the request was out stays marked
    /// for the next pass. `false` when another link holds the card.
    fn link_created(
        &self,
        conn: &Connection,
        source_id: i64,
        path: &str,
        prep: &Prep,
        version: Option<&Version>,
    ) -> Result<bool> {
        let tx = conn.unchecked_transaction()?;
        // Whoever they are by now: they may have been merged into someone else while the request was out.
        let person = matching::source_by_row(&tx, source_id)?.and_then(|r| r.person_id);
        let Some(person) = person else {
            // Deleted from PM for good meanwhile: the card is nobody's here, and its id is known for theirs.
            return Ok(true);
        };
        if !claim_path(&tx, self.acct, source_id, path)? {
            return Ok(false);
        }
        let now = iso_now(&tx)?;
        let owes = prep.card.left_out || outbox::mapped_digest(&tx, person)? != prep.digest;
        tx.execute(
            "UPDATE person_sources SET state = ?2, external_id = ?3, etag = NULL, snapshot = ?4, \
                    synced_at = ?5, conflicts = NULL, dirty_at = CASE WHEN ?6 THEN ?5 END \
              WHERE id = ?1 AND state = ?7",
            params![
                source_id,
                STATE_LINKED,
                path,
                snapshot_of(path, &prep.card.text, version, Vec::new(), new_card()),
                now,
                owes,
                STATE_PENDING_CREATE
            ],
        )?;
        // A row edited meanwhile is an edit of the item that went, and stays paired with it.
        if !owes {
            pairs::agree(&tx, person, source_id, &[])?;
        }
        tx.commit()?;
        Ok(true)
    }

    /// A card with the person's name was there already: a create whose answer was lost, or one of long
    /// ago. It is linked and merged like any card PM finds a person by, against what PM noted of its own
    /// send, or against nothing where that says nothing of this card ([`note_not_ours`]).
    fn found(&self, source_id: i64, path: &str, card: &Fresh) -> Asked<Item> {
        let named_after = |m: &Mapped| match (m.ident.as_deref(), ident_at(path)) {
            (Some(ident), Some(name)) => ident.eq_ignore_ascii_case(name),
            _ => false,
        };
        let person = Self::person(path, card);
        if person.is_none() && ident_at(path).is_some_and(|ident| card.text.contains(ident)) {
            // Theirs, and into something PM can't read by now: it is their card all the same.
            let linked = self
                .store
                .with(|c| link_unreadable(c, self.acct, source_id, path))?;
            return Ok(if linked { Item::Asked } else { Item::Failed });
        }
        // The name is taken by a card about someone else: PM leaves it alone.
        let Some(person) = person.filter(named_after) else {
            return Ok(Item::Failed);
        };
        let linked = self.store.with(|c| {
            if !choices::still_wanted(c, self.acct, self.began)? {
                return Ok(None);
            }
            let tx = c.unchecked_transaction()?;
            let row = matching::source_by_row(&tx, source_id)?;
            let Some(mut row) = row.filter(|r| r.state == STATE_PENDING_CREATE) else {
                return Ok(Some(true));
            };
            let Some(person_id) = row.person_id else {
                return Ok(Some(true));
            };
            if !claim_path(&tx, self.acct, source_id, path)? {
                return Ok(Some(false));
            }
            let noted = row.snapshot.as_deref().and_then(Snap::parse);
            if !noted.is_some_and(|s| s.sent.is_some() || s.card.ident.is_some()) {
                row.snapshot = None;
            }
            let mut ctx = apply::Ctx {
                acct: self.acct,
                now: iso_now(&tx)?,
                labels: labels_apart(),
                stats: apply::Stats::default(),
                seen: Default::default(),
                seen_names: Default::default(),
            };
            if outbound::merge_or_leave(&tx, &mut ctx, &person, person_id, row)?.is_none() {
                return Ok(Some(false));
            }
            // A list may name it already: the pass reads it with them.
            forget_version(&tx, source_id)?;
            tx.commit()?;
            Ok(Some(true))
        })?;
        match linked {
            None => Err(Stop::Stopped.into()),
            Some(true) => Ok(Item::Done),
            Some(false) => Ok(Item::Failed),
        }
    }

    // --- delete ---

    async fn delete_one(&self, cand: &Cand) -> Asked<Item> {
        let Some(path) = cand.resource.as_deref() else {
            return Ok(Item::Failed);
        };
        let gone = || -> Asked<Item> {
            self.store.with(|c| outbound::confirm_deleted(c, cand.id))?;
            Ok(Item::Done)
        };
        // Read, judge, delete. Should the card move in the moment between, it is all done once more.
        for _ in 0..2 {
            let fresh = match self.sender.read(path).await? {
                Got::Card(fresh) => fresh,
                Got::Gone => return gone(),
                Got::Refused => return Ok(Item::Failed),
            };
            let person = Self::person(path, &fresh);
            let version = fresh.version.as_str();
            let (store, acct, readable) = (self.store, self.acct, person.is_some());
            let judged = outbound::judge_delete(
                store, acct, self.ctl, self.began, cand.id, version, readable,
            )?;
            match judged {
                Some(deletes::Verdict::Go) => {}
                Some(deletes::Verdict::Ask) => return Ok(Item::Asked),
                Some(deletes::Verdict::CalledOff) | None => return Ok(Item::Done),
            }
            let Some(person) = person else {
                return Ok(Item::Failed);
            };
            let about = About::Card(person.ident.as_deref());
            match self.sender.delete(&fresh, about).await {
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
}

/// The name, however much of it there is to send: half of a new name is nobody's.
const NAME: &str = "name";

/// The part of a card a change goes with when it is sent in parts.
fn part_of(change: &Send) -> String {
    match change {
        Send::Set(
            Single::GivenName
            | Single::MiddleName
            | Single::FamilyName
            | Single::NamePrefix
            | Single::NameSuffix,
            _,
        ) => NAME.to_string(),
        other => field_word(other),
    }
}

/// What a change Apple didn't take was about, each part once. The name other apps show can be all of it
/// ([`plan::would_rename`]).
fn fields_of(made: &[Send], was: Option<&Card>, known: &plan::Known) -> Vec<String> {
    let mut fields: Vec<String> = Vec::new();
    let shown = was.is_some_and(|card| plan::would_rename(card, known));
    let words = made.iter().map(part_of);
    for word in words.chain(shown.then(|| NAME.to_string())) {
        if !fields.contains(&word) {
            fields.push(word);
        }
    }
    fields
}

/// Of what PM owes a card, only what is about `field`.
fn only_field(field: &str, sends: Vec<Send>, mut known: plan::Known) -> (Vec<Send>, plan::Known) {
    let mut kept = known.kept.into_iter();
    let each = sends.into_iter().map(|s| (s, kept.next() == Some(true)));
    let (sends, kept) = each.filter(|(s, _)| part_of(s) == field).unzip();
    known.kept = kept;
    if field != NAME {
        known.former.clear();
    }
    (sends, known)
}

/// Note what Apple didn't take, for the log and for the account's sentence.
fn note_refused(report: &mut Report, status: u16, field: &str) {
    let words = match field {
        "birthday" => "the birthday",
        "notes" => "notes",
        "email" => "email addresses",
        "phone" => "phone numbers",
        "address" => "addresses",
        "web" => "websites and socials",
        "date" => "dates",
        "relation" => "relations",
        "nickname" => "nicknames",
        "work" => "work",
        _ => "the name",
    };
    eprintln!("contacts: iCloud didn't take ({status}): {words}");
    report.refused = Some(status);
    if !report.refused_fields.contains(&words) {
        report.refused_fields.push(words);
    }
}

fn same_path(a: &str, b: &str) -> bool {
    href::comparable(a) == href::comparable(b)
}

/// Leave a link without a version, which has its card read whatever a listing names
/// ([`super::pass_icloud`]). The agreed copy keeps the version it was made from.
fn forget_version(tx: &Connection, source_id: i64) -> Result<()> {
    tx.execute(
        "UPDATE person_sources SET etag = NULL WHERE id = ?1",
        params![source_id],
    )?;
    Ok(())
}

/// The id a card PM makes at `path` is named after.
fn ident_at(path: &str) -> Option<&str> {
    path.rsplit('/').next()?.strip_suffix(".vcf")
}

/// The agreed copy of a card PM wrote: what its text says, and the version Apple gave it.
fn snap_of(path: &str, text: &str, version: Option<&Version>, labels: Vec<String>) -> Option<Snap> {
    let mapped = card_map::read_person(path, version.map(Version::as_str), text)?;
    Snap::of(&mapped, labels)
}

/// [`snap_of`], as it is stored, with what the card's next reading is checked against.
fn snapshot_of(
    path: &str,
    text: &str,
    version: Option<&Version>,
    labels: Vec<String>,
    unchecked: Option<Unchecked>,
) -> Option<String> {
    let snap = snap_of(path, text, version, labels)?;
    Some(Snap { unchecked, ..snap }.to_json())
}

/// What a card PM makes is checked against: there was nothing before it.
fn new_card() -> Option<Unchecked> {
    Some(Unchecked::default())
}

/// Make `path` free for the link `source_id`. The tombstone of an earlier link of the same person to the
/// same card (deleted at Apple and added back, or let go of and switched on again) has done its work once
/// the card is theirs again. Any other link that holds the path keeps it: `false`.
fn claim_path(tx: &Connection, acct: Acct, source_id: i64, path: &str) -> Result<bool> {
    tx.execute(
        "DELETE FROM person_sources WHERE provider = ?1 AND account = ?2 AND external_id = ?3 \
            AND id <> ?4 AND state = ?5 \
            AND person_id = (SELECT person_id FROM person_sources WHERE id = ?4)",
        params![acct.provider, acct.email, path, source_id, STATE_IGNORED],
    )?;
    let held: bool = tx.query_row(
        "SELECT EXISTS(SELECT 1 FROM person_sources WHERE provider = ?1 AND account = ?2 \
            AND external_id = ?3 AND id <> ?4)",
        params![acct.provider, acct.email, path, source_id],
        |r| r.get(0),
    )?;
    Ok(!held)
}

/// `agreed` with what the card at `path` will say if `text` reaches it ([`Snap::sent`]).
fn sent_snap(path: &str, text: &str, agreed: Snap) -> Snap {
    Snap {
        sent: card_map::read_person(path, None, text).and_then(|m| m.card),
        ..agreed
    }
}

/// Note what a card will say if the change about to go reaches it, and what it is checked against.
fn note_sent(
    conn: &Connection,
    source_id: i64,
    path: &str,
    text: &str,
    unchecked: Unchecked,
) -> Result<()> {
    let row = matching::source_by_row(conn, source_id)?;
    let agreed = row.and_then(|r| Snap::parse(r.snapshot.as_deref()?));
    let Some(agreed) = agreed else {
        return Ok(());
    };
    let noted = Snap {
        unchecked: Some(unchecked),
        ..sent_snap(path, text, agreed)
    };
    conn.execute(
        "UPDATE person_sources SET snapshot = ?2 WHERE id = ?1 AND state = ?3",
        params![source_id, noted.to_json(), STATE_LINKED],
    )?;
    Ok(())
}

/// The change just noted didn't reach the contact, at either provider, and PM knows it. `lists_off`: it said
/// nothing of the labels, so what is noted of those is an earlier one's.
pub(super) fn nothing_went(conn: &Connection, source_id: i64, lists_off: bool) -> Result<()> {
    let row = matching::source_by_row(conn, source_id)?;
    if let Some(mut agreed) = row.and_then(|r| Snap::parse(r.snapshot.as_deref()?)) {
        let agreed = Snap {
            sent: None,
            sent_starred: None,
            unchecked: None,
            sent_labels: agreed.sent_labels.take().filter(|_| lists_off),
            ..agreed
        };
        conn.execute(
            "UPDATE person_sources SET snapshot = ?2 WHERE id = ?1",
            params![source_id, agreed.to_json()],
        )?;
    }
    Ok(())
}

/// A create was turned away because a card has its name already: what PM noted of its own says nothing
/// about that one, so only where it is stays noted.
fn note_not_ours(conn: &Connection, source_id: i64, path: &str) -> Result<()> {
    let only_where = Snap {
        at: Some(path.to_string()),
        ..Snap::default()
    };
    conn.execute(
        "UPDATE person_sources SET snapshot = ?2 WHERE id = ?1 AND state = ?3 AND dirty_at IS NULL",
        params![source_id, only_where.to_json(), STATE_PENDING_CREATE],
    )?;
    Ok(())
}

/// A create Apple turned away is waiting again.
fn wait_again(conn: &Connection, source_id: i64) -> Result<()> {
    conn.execute(
        "UPDATE person_sources SET dirty_at = ?2, synced_at = NULL, snapshot = NULL \
          WHERE id = ?1 AND state = ?3 AND dirty_at IS NULL",
        params![source_id, iso_now(conn)?, STATE_PENDING_CREATE],
    )?;
    Ok(())
}

/// The card a create was for is there, and PM can't read it: the link is to it, with what PM noted of the
/// create kept for when it can ([`unreadable`]). `false`: another link holds the card.
fn link_unreadable(conn: &Connection, acct: Acct, source_id: i64, path: &str) -> Result<bool> {
    let tx = conn.unchecked_transaction()?;
    if !claim_path(&tx, acct, source_id, path)? {
        return Ok(false);
    }
    let linked = tx.execute(
        "UPDATE person_sources SET state = ?2, external_id = ?3, dirty_at = ?4 \
          WHERE id = ?1 AND state = ?5",
        params![
            source_id,
            STATE_LINKED,
            path,
            iso_now(&tx)?,
            STATE_PENDING_CREATE
        ],
    )?;
    if linked > 0 {
        unreadable::note(&tx, source_id)?;
        tx.commit()?;
    }
    Ok(true)
}

/// The card a create made was deleted at Apple before PM heard that it had been made: the link is `gone`,
/// like any whose contact was deleted there, and the user says what to do. Never made again unasked.
fn made_and_gone(conn: &Connection, acct: Acct, source_id: i64, path: &str) -> Result<()> {
    let tx = conn.unchecked_transaction()?;
    // Merged with someone who has a card here, they are in iCloud all the same: there is nothing to ask.
    let person = matching::source_by_row(&tx, source_id)?.and_then(|r| r.person_id);
    let covered = match person {
        Some(person) => outbox::drop_covered_create(&tx, source_id, person, acct)?,
        None => false,
    };
    if !covered && claim_path(&tx, acct, source_id, path)? {
        tx.execute(
            "UPDATE person_sources SET state = ?2, external_id = ?3, synced_at = ?4 \
              WHERE id = ?1 AND state = ?5",
            params![
                source_id,
                STATE_GONE,
                path,
                iso_now(&tx)?,
                STATE_PENDING_CREATE
            ],
        )?;
    }
    tx.commit()?;
    Ok(())
}
