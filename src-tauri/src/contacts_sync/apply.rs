// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

//! Applying a Google contact to PM (spec 7.3), in the caller's transaction: the three-way merge of
//! the stored snapshot, the person now and Google's new copy, and then what it decided written
//! together with the new snapshot, etag, conflicts and `synced_at`.
//!
//! - **Google changes apply to PM without setting `dirty_at`** on the link they came by: this path writes
//!   the person's rows itself and never goes through the PM writes that mark a source for sending. The
//!   two cases that do set it are the two the spec names: a `gone` contact that shows up again, and a
//!   contact found again by its `pm.uid` while PM has changes of its own that Google lacks.
//! - **They go on to the person's other links** ([`outbox::mark_elsewhere`]): someone in Google and in
//!   iCloud has the iCloud link marked by a change that came from Google, and the other way round; so
//!   has someone with two contacts on one account (two people merged in PM). Each link is merged against
//!   what it alone last agreed, so a field changed in both places is one question per link.
//! - **A Google delete never deletes a person.** A `linked` source becomes `gone`; the record keeps
//!   everything and the item joins "Changes to check".
//! - **Trashed people still receive changes.**
//! - **A contact PM can't take** (a value it refuses, a clash on a link) is skipped on its own
//!   savepoint, counted, and never stops the page or leaves half a person behind.
//!
//! No value from a contact reaches an error, a log or an assert message.

use std::collections::{HashMap, HashSet};

use rusqlite::{params, Connection, OptionalExtension};

use super::groups::LabelMap;
use super::matching::{self, Index, Match, SourceRow};
use super::sending_stopped;
use crate::contacts_accounts::Acct;
use crate::error::{Error, Result};
use crate::ingest::iso_now;
use crate::people::card::{Card, CardDetail};
use crate::people::fold::{fold_key, value_key};
use crate::people::{
    self, deletes, outbox, pairs, partial_date, sources, unreadable, LeapDay, DETAILS_MAX,
    LABELS_PER_PERSON_MAX, STATE_GONE, STATE_LINKED, STATE_PENDING_DELETE,
};
use crate::people_google::map::{Mapped, Snap};
use crate::people_google::merge::{
    base_after, changed_unheard, labels_after, merge, not_kept, yes_after, Apply, Conflict,
    Instead, Outcome, Renamed, Send, Side, Single, LABEL_KIND,
};
use crate::people_icloud::untouched;

/// Why a contact is skipped when the person has no room for one more detail or label. Fixed words.
const NO_ROOM: &str = "That person has no room for more.";

/// What one pass has done so far. Counts only.
#[derive(Default, Clone, Copy)]
pub struct Stats {
    pub created: usize,
    pub updated: usize,
    pub gone: usize,
    pub skipped: usize,
}

impl Stats {
    /// Whether anything in PM changed.
    pub fn changed(&self) -> bool {
        self.created + self.updated + self.gone > 0
    }
}

/// What a pass carries from one page to the next.
pub struct Ctx<'a> {
    pub acct: Acct<'a>,
    /// An instant for the rows this pass writes (`ingest::iso_now`'s shape).
    pub now: String,
    /// This account's groups by resource name, to the name of the PM label each is (and the labels
    /// whose group Google deleted). Owned: a pass that meets a group made after its group listing
    /// reads the groups again and swaps the map.
    pub labels: LabelMap,
    pub stats: Stats,
    /// Every link a listing reached. A complete full listing marks the rest `gone`.
    pub seen: HashSet<i64>,
    /// Resource names of contacts the listing showed but PM did not read this pass (a contact it
    /// could not fetch whole): present in Google, so never taken for absent.
    pub seen_names: HashSet<String>,
}

enum Effect {
    Nothing,
    Created,
    Updated,
    Gone,
}

/// Apply one listed contact, on a savepoint of its own: whatever goes wrong with it leaves nothing
/// behind and is counted as skipped.
pub fn apply_entry(tx: &Connection, ctx: &mut Ctx<'_>, idx: &mut Index, m: &Mapped) -> Result<()> {
    // A contact Google listed is present in Google, whatever becomes of it here: one PM can't take
    // (or can't even look up) must never be read as absent by the complete full listing it is in.
    if !m.deleted {
        ctx.seen_names.insert(m.resource_name.clone());
        ctx.seen_names.extend(m.previous_names.iter().cloned());
    }
    tx.execute_batch("SAVEPOINT pm_contact")?;
    match apply_one(tx, ctx, idx, m) {
        Ok(effect) => {
            tx.execute_batch("RELEASE pm_contact")?;
            match effect {
                Effect::Nothing => {}
                Effect::Created => ctx.stats.created += 1,
                Effect::Updated => ctx.stats.updated += 1,
                Effect::Gone => ctx.stats.gone += 1,
            }
        }
        Err(_) => {
            tx.execute_batch("ROLLBACK TO pm_contact; RELEASE pm_contact")?;
            ctx.stats.skipped += 1;
        }
    }
    Ok(())
}

fn apply_one(tx: &Connection, ctx: &mut Ctx<'_>, idx: &mut Index, m: &Mapped) -> Result<Effect> {
    let found = matching::find(tx, ctx.acct, m, idx)?;
    if let Some(id) = found.source_id() {
        ctx.seen.insert(id);
    }
    match found {
        Match::Tombstone => Ok(Effect::Nothing),
        Match::Source(row) => on_source(tx, ctx, m, row),
        Match::FillLocal(row) => {
            // The contact PM sent while the row was switched off: remember its id, link nothing,
            // apply nothing (spec 7.5, "switching off a pending create").
            tx.execute(
                "UPDATE person_sources SET external_id = ?2 WHERE id = ?1",
                params![row.id, m.resource_name],
            )?;
            Ok(Effect::Nothing)
        }
        Match::LinkPending(row) => {
            let Some(person) = row.person_id else {
                return Ok(Effect::Nothing);
            };
            merge_contact(tx, ctx, m, person, Some(row), Mode::Found)
        }
        Match::AddTo(person) => merge_contact(tx, ctx, m, person, None, Mode::Found),
        Match::New => {
            if m.deleted {
                // A deletion for a contact PM never had: nobody is created.
                return Ok(Effect::Nothing);
            }
            create_person(tx, ctx, m)
        }
    }
}

/// What a link found by name, previous name or source id means for this entry.
fn on_source(tx: &Connection, ctx: &mut Ctx<'_>, m: &Mapped, row: SourceRow) -> Result<Effect> {
    if m.deleted {
        // Only a live link turns `gone`: an entry for a tombstone, a link switched off or one already
        // gone is the echo of something PM did (or knows), and changes nothing. Nor does one for a
        // pending delete, which finds out for itself, unless it is waiting for an answer.
        if row.state == STATE_LINKED {
            tx.execute(
                "UPDATE person_sources SET state = ?2, dirty_at = NULL, synced_at = ?3 WHERE id = ?1",
                params![row.id, STATE_GONE, ctx.now],
            )?;
            return Ok(Effect::Gone);
        }
        // There is nothing left to ask about.
        if row.state == STATE_PENDING_DELETE && deletes::asked(row.conflicts.as_deref()).is_some() {
            sources::confirm_delete(tx, row.id, &ctx.now)?;
            return Ok(Effect::Updated);
        }
        return Ok(Effect::Nothing);
    }
    let Some(person) = row.person_id else {
        return Ok(Effect::Nothing);
    };
    match row.state.as_str() {
        s if s == STATE_LINKED => {
            // PM's own write coming back late (writes can take minutes to reach the feed), or a
            // contact that did not change: its etag is the one the snapshot was made from. Google's
            // etag moves with its groups, and Outlook's with its categories, so that is all those
            // two need. An Apple card's doesn't (its
            // lists are cards of their own), so there it must also be in the lists the snapshot
            // says: a person added to a list gets past this check on a card whose own etag is the
            // one stored.
            let snap = row.snapshot.as_deref().and_then(Snap::parse);
            let held = snap.as_ref().is_some_and(|s| {
                ctx.acct.provider != crate::people::PROVIDER_ICLOUD
                    || ctx.labels.off
                    || same_labels(&s.card.labels, &label_names_of(ctx, m))
            });
            if held
                && m.etag.is_some()
                && row.etag == m.etag
                && row.external_id.as_deref() == Some(m.resource_name.as_str())
            {
                return Ok(Effect::Nothing);
            }
            merge_contact(tx, ctx, m, person, Some(row), Mode::Found)
        }
        // Undeleted in Google: back to linked, merged against what PM last agreed with, and marked
        // so PM's own changes made meanwhile are sent.
        s if s == STATE_GONE => merge_contact(tx, ctx, m, person, Some(row), Mode::Reappeared),
        _ => Ok(Effect::Nothing),
    }
}

#[derive(Clone, Copy, PartialEq, Eq)]
enum Mode {
    Found,
    Reappeared,
}

// --- the merge --------------------------------------------------------------------------------------

/// PM's side of one merge: the person as a card, their star, and the row id of each detail and the
/// item of the link's it is ([`pairs`]), in the card's order.
pub(super) struct PmSide {
    pub(super) card: Card,
    pub(super) starred: bool,
    pub(super) ids: Vec<i64>,
    pub(super) src_keys: Vec<String>,
}

impl PmSide {
    /// The row that was one item of the link's is another now, unless some row is that one already.
    fn pair_anew(
        &mut self,
        tx: &Connection,
        person_id: i64,
        link: i64,
        item: &Renamed,
    ) -> Result<()> {
        let row_of = |key: &str| {
            let mut kinds = self.card.details.iter().zip(&self.src_keys);
            kinds.position(|(d, src)| d.kind == item.kind && src == key)
        };
        if let (Some(at), None) = (row_of(&item.was), row_of(&item.now)) {
            self.src_keys[at].clone_from(&item.now);
            pairs::set(tx, person_id, self.ids[at], link, Some(&item.now))?;
        }
        Ok(())
    }

    /// The row of an item PM sent, by its place: paired with it from now on, so a question about the item
    /// finds the row whatever the user makes of it. `None`: PM doesn't have it any more.
    fn pair_sent(
        &mut self,
        tx: &Connection,
        person_id: i64,
        link: i64,
        item: &Instead,
    ) -> Result<Option<usize>> {
        let of_kind = |d: &CardDetail| d.kind == item.kind;
        let mut rows = self.card.details.iter().zip(&self.src_keys);
        let paired = rows.position(|(d, src)| of_kind(d) && *src == item.key);
        let says_it = |d: &CardDetail| value_key(&d.kind, &d.value, d.parts.as_ref()) == item.key;
        let mut rows = self.card.details.iter();
        let at = paired.or_else(|| rows.position(|d| of_kind(d) && says_it(d)));
        if let Some(at) = at.filter(|at| Some(*at) != paired) {
            self.src_keys[at].clone_from(&item.key);
            pairs::set(tx, person_id, self.ids[at], link, Some(&item.key))?;
        }
        Ok(at)
    }
}

/// The person as they are to one of their links (`None`: a link that isn't made yet).
pub(super) fn load_pm(conn: &Connection, person_id: i64, link: Option<i64>) -> Result<PmSide> {
    let person = people::get_person_core(conn, person_id)?;
    let keys = match link {
        Some(link) => pairs::keys_of(conn, person_id, link)?,
        None => HashMap::new(),
    };
    let ids: Vec<i64> = person.details.iter().map(|d| d.id).collect();
    let src_keys = ids
        .iter()
        .map(|id| keys.get(id).cloned().unwrap_or_default())
        .collect();
    Ok(PmSide {
        card: Card::from_person(&person),
        starred: person.starred,
        ids,
        src_keys,
    })
}

/// The label names a contact's groups mean in this account (those PM has no label for are left
/// out: the group pass runs first, so a group the sync doesn't know is one it can't name).
fn label_names_of(ctx: &Ctx<'_>, m: &Mapped) -> Vec<String> {
    if ctx.labels.off {
        return Vec::new();
    }
    let mut seen = HashSet::new();
    m.groups
        .iter()
        .filter_map(|g| ctx.labels.names.get(g))
        .filter(|name| seen.insert(fold_key(name)))
        .cloned()
        .collect()
}

/// The version to keep on a link whose agreed copy says `agreed` of the contact's lists. A kept version
/// means PM took the contact in whole, its lists included, so an unchanged one is skipped from then
/// on: a Google contact in a list the agreed copy doesn't have, or out of one it does (the lists are
/// left alone, or a group has no label in PM), keeps none, and is merged again whenever it is listed.
/// That way no account can start reading its lists again and miss a membership that moved meanwhile,
/// whatever made it start. An Apple card's version says nothing of its lists ([`on_source`] compares
/// them itself), so it is always kept. An Outlook contact follows Google's rule while its categories are
/// read. While they are left alone its version is kept: PM reads one contact at a time there, so everyone
/// in a category would be read again at every look, and what starts reading them again (the choice, a new
/// link) lets go of every version itself.
pub(super) fn version_to_keep(
    acct: Acct,
    labels: &LabelMap,
    m: &Mapped,
    agreed: &[String],
) -> Option<String> {
    let google = acct.provider == crate::people::PROVIDER_GOOGLE;
    let outlook = acct.provider == crate::people::PROVIDER_MICROSOFT;
    if google || (outlook && !labels.off) {
        let named: Option<Vec<String>> = m
            .groups
            .iter()
            .map(|g| labels.names.get(g).cloned())
            .collect();
        if !named.is_some_and(|names| same_labels(&names, agreed)) {
            return None;
        }
    }
    m.etag.clone()
}

/// Whether two label lists name the same labels, in any order and any case.
fn same_labels(a: &[String], b: &[String]) -> bool {
    let keys =
        |names: &[String]| -> HashSet<String> { names.iter().map(|n| fold_key(n)).collect() };
    keys(a) == keys(b)
}

/// The labels a snapshot records: those the contact's groups say, and those `base` had of a list that
/// couldn't be read. Without the last, a label would read as one PM put on once its list reads again:
/// someone taken off it at Apple meanwhile would keep it, and someone PM took it off would get it back.
fn agreed_labels(labels: &LabelMap, mut said: Vec<String>, base: Option<&Snap>) -> Vec<String> {
    for name in base.iter().flat_map(|s| &s.card.labels) {
        let key = fold_key(name);
        if labels.unread.contains(&key) && !said.iter().any(|n| fold_key(n) == key) {
            said.push(name.clone());
        }
    }
    said
}

/// What a merge left for the outbound pass: what PM changed that Google lacks. The rows those changes
/// are about, and those of an open conflict, are still paired ([`pairs`]) with the item they were.
#[derive(Default)]
pub struct Merged {
    /// What PM changed and Google lacks (frozen fields left out).
    pub send: Vec<Send>,
    /// PM's rows (ids), as the sends number them.
    rows: Vec<i64>,
}

impl Merged {
    /// The rows these changes of [`Self::send`] are about, each with the key of the item it is once they
    /// have been made. A date neither provider can hold didn't go with the rest: its row is still the item
    /// it was, or the next send would remove that one.
    pub fn items_of(&self, made: &[Send]) -> Vec<(i64, String)> {
        let went = made.iter().filter(|s| !s.keeps_a_date_back());
        let items = went.filter_map(|s| match s {
            Send::EditItem { row, to, .. } => Some((row, to)),
            Send::AddItem { row, detail, .. } => Some((row, detail)),
            _ => None,
        });
        items
            .filter_map(|(row, d)| {
                let key = value_key(&d.kind, &d.value, d.parts.as_ref());
                Some((*self.rows.get(*row)?, key))
            })
            .collect()
    }
}

fn merge_contact(
    tx: &Connection,
    ctx: &mut Ctx<'_>,
    m: &Mapped,
    person_id: i64,
    row: Option<SourceRow>,
    mode: Mode,
) -> Result<Effect> {
    merge_contact_full(tx, ctx, m, person_id, row, mode).map(|(effect, _)| effect)
}

/// The three-way merge of a contact Google has just answered with, for the outbound pass: Google's
/// changes apply to PM or become conflicts exactly as a pull would, the snapshot, etag and conflicts
/// are those of Google's fresh copy, `dirty_at` stays as it is, and what PM changed that Google
/// lacks comes back for the request (spec 7.5, Update: R1 and R2).
pub fn merge_for_send(
    tx: &Connection,
    ctx: &mut Ctx<'_>,
    m: &Mapped,
    person_id: i64,
    row: SourceRow,
) -> Result<Merged> {
    merge_contact_full(tx, ctx, m, person_id, Some(row), Mode::Found).map(|(_, merged)| merged)
}

/// The first time a contact is read since PM wrote it (Apple's): what of the write it doesn't say stays PM's
/// own, and if it has lost something PM can't put back, the account sends nothing more.
fn check_last_write(
    tx: &Connection,
    acct: Acct,
    row: &SourceRow,
    snap: &mut Snap,
    now: &Card,
    m: &Mapped,
) -> Result<()> {
    let Some(unchecked) = snap.unchecked.take() else {
        return Ok(());
    };
    // Of a write nobody answered, [`base_after`] weighs what arrived.
    if snap.sent.is_none() {
        if let Some((agreed, fields)) = not_kept(&unchecked.was, &snap.card, now) {
            snap.card = agreed;
            outbox::add_pm_only(tx, row.id, &fields)?;
            eprintln!("contacts: iCloud didn't keep: {}", fields.join(", "));
        }
    }
    if let Some(what) = untouched::lost(&unchecked.left_alone, &m.left_alone) {
        eprintln!("contacts: iCloud lost {what} of a card: sending is paused");
        sending_stopped::stop(tx, acct, row.person_id.unwrap_or_default(), what)?;
    }
    Ok(())
}

fn merge_contact_full(
    tx: &Connection,
    ctx: &mut Ctx<'_>,
    m: &Mapped,
    person_id: i64,
    row: Option<SourceRow>,
    mode: Mode,
) -> Result<(Effect, Merged)> {
    // A contact with nothing to call it by has no card: there is nothing to merge.
    let Some(card) = m.card.clone() else {
        return Ok((Effect::Nothing, Merged::default()));
    };
    let names = label_names_of(ctx, m);

    let mut base_snap = row
        .as_ref()
        .and_then(|r| r.snapshot.as_deref())
        .and_then(Snap::parse);
    let mut open: Vec<Conflict> = row
        .as_ref()
        .and_then(|r| r.conflicts.as_deref())
        .and_then(|t| serde_json::from_str(t).ok())
        .unwrap_or_default();
    // PM can read it again: what waited for that goes now, and the page stops saying otherwise.
    let read_again = open.iter().any(unreadable::is_it);
    open.retain(|c| !unreadable::is_it(c));

    let mut pm = load_pm(tx, person_id, row.as_ref().map(|r| r.id))?;
    let mut unheard = None;
    if let Some(snap) = &mut base_snap {
        // PM's last write had no answer: whether it arrived is what the contact's groups say now.
        if let Some(put) = snap.sent_starred.take() {
            snap.starred = yes_after(snap.starred, put, m.starred);
        }
        match snap.sent_labels.take() {
            // With the lists left alone they aren't read, and nobody knows yet.
            put if ctx.labels.off => unheard = put,
            Some(put) => snap.card.labels = labels_after(&snap.card.labels, &put, &names),
            None => {}
        }
    }
    if let (Some(row), Some(snap)) = (&row, &mut base_snap) {
        check_last_write(tx, ctx.acct, row, snap, &card, m)?;
    }
    if let Some(row) = &row {
        let sent = base_snap.as_mut().and_then(|snap| snap.sent.take());
        let nothing = Card::default();
        let agreed = base_snap.as_ref().map_or(&nothing, |snap| &snap.card);
        // Of a create PM noted nothing of (Google's), or that was turned away for a card already there, the
        // most that is known is what PM says now.
        let put = sent
            .as_ref()
            .or_else(|| (*agreed == nothing).then_some(&pm.card));
        let changed = put.map_or(Vec::new(), |put| {
            changed_unheard(agreed, put, &card, &pm.card)
        });
        if let (Some(snap), Some(sent)) = (&mut base_snap, sent) {
            // PM's last write had no answer PM could keep: what the contact says now tells what arrived.
            let (base, renamed) = base_after(&snap.card, &sent, &card, &pm.card);
            snap.card = base;
            for item in renamed {
                pm.pair_anew(tx, person_id, row.id, &item)?;
            }
        }
        for item in changed {
            let at = pm.pair_sent(tx, person_id, row.id, &item)?;
            let mine = at.map(|at| &pm.card.details[at]);
            let question = item.question(mine, &ctx.now);
            let asked = |c: &Conflict| c.field == question.field && c.item_key == question.item_key;
            if !open.iter().any(asked) {
                open.push(question);
            }
        }
    }
    // A label whose group Google deleted no longer appears in any membership, which the merge would
    // read as "Google took it off everyone". It waits for the user's answer (Changes to check) with
    // PM's labelling untouched, so on Google's side of the merge it stays as PM has it. The
    // snapshot records what Google said, so the label is PM's own until the user answers.
    let mut google = card;
    google.labels = names.clone();
    for label in &pm.card.labels {
        let key = fold_key(label);
        if ctx.labels.held.contains(&key) && !google.labels.iter().any(|n| fold_key(n) == key) {
            google.labels.push(label.clone());
        }
    }
    let followed = people::display_follows_parts(tx, person_id)?;
    let mut outcome = {
        // Lists left alone: labels are on no side of the merge, so none is applied, sent or asked
        // about, and an open question about one waits as it is.
        let unlisted = |card: &Card| {
            let mut card = card.clone();
            if ctx.labels.off {
                card.labels.clear();
            }
            card
        };
        let base_card = base_snap.as_ref().map(|s| unlisted(&s.card));
        let pm_card = unlisted(&pm.card);
        let google_card = unlisted(&google);
        let base = base_snap
            .as_ref()
            .zip(base_card.as_ref())
            .map(|(s, card)| Side {
                card,
                starred: s.starred,
                src_keys: &[],
            });
        let pm_side = Side {
            card: &pm_card,
            starred: pm.starred,
            src_keys: &pm.src_keys,
        };
        let google_side = Side {
            card: &google_card,
            starred: m.starred,
            src_keys: &[],
        };
        let asked: Vec<Conflict> = open
            .iter()
            .filter(|c| !(ctx.labels.off && c.field == LABEL_KIND))
            .cloned()
            .collect();
        merge(base.as_ref(), &pm_side, &google_side, &asked, &ctx.now)
    };
    if ctx.labels.off {
        outcome
            .conflicts
            .extend(open.iter().filter(|c| c.field == LABEL_KIND).cloned());
    }

    let link = row.as_ref().map(|r| r.id);
    let changed = write_outcome(tx, person_id, &pm, &outcome)?;
    let renamed = match unstructured_rename(&google, base_snap.as_ref().map(|s| &s.card), &pm.card)
    {
        // Their name was in parts and is one text there now: PM, which followed the parts, is left with
        // none and would call them by an email or a number.
        None if followed && !no_parts(&pm.card) && !google.display_name.is_empty() => {
            let now = people::get_person_core(tx, person_id)?;
            no_parts(&Card::from_person(&now)).then(|| google.display_name.clone())
        }
        renamed => renamed,
    };
    let changed = changed || renamed.is_some();
    if changed {
        if let Some(display) = renamed {
            tx.execute(
                "UPDATE people SET display_name = ?2 WHERE id = ?1",
                params![person_id, display],
            )?;
        } else if followed {
            people::recompose_display_name(tx, person_id)?;
        }
        // After the display name moved, not before: the sort and search keys are built from it.
        people::rekey_person(tx, person_id)?;
        people::touch_people(tx, &[person_id])?;
        // What came by this link goes on to the person's others.
        people::note_former_name(tx, person_id, &pm.card.display_name, link)?;
        outbox::mark_elsewhere(tx, person_id, ctx.acct, link)?;
    }

    let agreed = if ctx.labels.off {
        base_snap.map(|s| s.card.labels).unwrap_or_default()
    } else {
        agreed_labels(&ctx.labels, names, base_snap.as_ref())
    };
    let version = version_to_keep(ctx.acct, &ctx.labels, m, &agreed);
    let snapshot = Snap::of(m, agreed).map(|s| {
        let sent_labels = unheard;
        Snap { sent_labels, ..s }.to_json()
    });
    let conflicts = (!outcome.conflicts.is_empty())
        .then(|| serde_json::to_string(&outcome.conflicts).unwrap_or_default());
    // Only the two cases the spec names set `dirty_at`; every other Google change leaves it be.
    let owes_send = mode == Mode::Reappeared
        || (row.as_ref().is_none_or(|r| r.state != STATE_LINKED) && !outcome.send.is_empty());
    let link = match row {
        Some(r) => {
            tx.execute(
                "UPDATE person_sources SET external_id = ?2, etag = ?3, snapshot = ?4, \
                        conflicts = ?5, state = ?6, synced_at = ?7, \
                        dirty_at = CASE WHEN ?8 THEN ?7 ELSE dirty_at END \
                  WHERE id = ?1",
                params![
                    r.id,
                    m.resource_name,
                    version,
                    snapshot,
                    conflicts,
                    STATE_LINKED,
                    ctx.now,
                    owes_send
                ],
            )?;
            r.id
        }
        None => {
            tx.execute(
                "INSERT INTO person_sources(person_id, provider, account, external_id, etag, \
                        snapshot, conflicts, state, dirty_at, synced_at) \
                 VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, CASE WHEN ?9 THEN ?10 END, ?10)",
                params![
                    person_id,
                    ctx.acct.provider,
                    ctx.acct.email,
                    m.resource_name,
                    version,
                    snapshot,
                    conflicts,
                    STATE_LINKED,
                    owes_send,
                    ctx.now
                ],
            )?;
            let made = tx.last_insert_rowid();
            ctx.seen.insert(made);
            made
        }
    };
    // Everything but what is still to be sent, or asked about, is agreed on here.
    let keep = outcome.keep_src_rows().into_iter();
    let keep: Vec<i64> = keep.filter_map(|i| pm.ids.get(i).copied()).collect();
    pairs::agree(tx, person_id, link, &keep)?;
    // One with a change still to be sent is the item as the provider says it now, which may be another key
    // than before: renamed there, while a date it has no place for keeps the row waiting for good.
    for change in &outcome.send {
        if let Send::EditItem {
            row, google_key, ..
        } = change
        {
            if let Some(id) = pm.ids.get(*row) {
                pairs::set(tx, person_id, *id, link, Some(google_key))?;
            }
        }
    }
    let merged = Merged {
        rows: pm.ids,
        send: outcome.send,
    };
    let effect = if changed || read_again || !outcome.conflicts.is_empty() {
        Effect::Updated
    } else {
        Effect::Nothing
    };
    Ok((effect, merged))
}

/// The snapshot of a contact as Google answered it: its card, its star, and the labels its groups are
/// in this account. With the lists left alone the labels are the ones `prior`, the snapshot it
/// replaces, held, and those it had sent unheard. `None` for a contact with no card.
pub(super) fn snapshot_of(labels: &LabelMap, m: &Mapped, prior: Option<&str>) -> Option<Snap> {
    if labels.off {
        let prior = prior.and_then(Snap::parse).unwrap_or_default();
        return Some(Snap {
            sent_labels: prior.sent_labels,
            ..Snap::of(m, prior.card.labels)?
        });
    }
    let mut seen = HashSet::new();
    let names = m.groups.iter().filter_map(|g| labels.names.get(g));
    let names = names.filter(|name| seen.insert(fold_key(name)));
    Snap::of(m, names.cloned().collect())
}

/// What a link keeps of Google's answer to a write: the version ([`version_to_keep`]) and the
/// snapshot (JSON), which replaces `prior`.
pub fn reply_kept(
    acct: Acct,
    labels: &LabelMap,
    m: &Mapped,
    prior: Option<&str>,
) -> (Option<String>, Option<String>) {
    match snapshot_of(labels, m, prior) {
        Some(snap) => (
            version_to_keep(acct, labels, m, &snap.card.labels),
            Some(snap.to_json()),
        ),
        None => (m.etag.clone(), None),
    }
}

/// The fields PM holds that Google's answer `m` lacks, once `m` is the base: what a write Google
/// partly ignored (a read-only source field) left behind. Field words only, never values; labels
/// are left out (a label with no group is PM's own by choice).
pub fn unkept_fields(
    tx: &Connection,
    person_id: i64,
    link: i64,
    m: &Mapped,
    labels: &LabelMap,
    now: &str,
) -> Result<Vec<String>> {
    let Some(snap) = snapshot_of(labels, m, None) else {
        return Ok(Vec::new());
    };
    let pm = load_pm(tx, person_id, Some(link))?;
    let base = Side {
        card: &snap.card,
        starred: snap.starred,
        src_keys: &[],
    };
    let pm_side = Side {
        card: &pm.card,
        starred: pm.starred,
        src_keys: &pm.src_keys,
    };
    let mut outcome = merge(Some(&base), &pm_side, &base, &[], now);
    outcome.send.retain(|s| !s.is_a_date_google_lacks());
    Ok(outcome
        .changed_fields()
        .into_iter()
        .filter(|f| f != crate::people_google::merge::LABEL_KIND)
        .collect())
}

/// A new person from a contact PM has no link for.
fn create_person(tx: &Connection, ctx: &mut Ctx<'_>, m: &Mapped) -> Result<Effect> {
    let Some(mut card) = m.card.clone() else {
        return Ok(Effect::Nothing);
    };
    let names = label_names_of(ctx, m);
    card.labels = names.clone();
    let mut draft = card.to_draft();
    draft.starred = m.starred;
    let id = people::create_person_in(tx, &draft)?;
    for name in &names {
        add_label(tx, id, name)?;
    }
    let version = version_to_keep(ctx.acct, &ctx.labels, m, &names);
    let snapshot = Snap::of(m, names).map(|s| s.to_json());
    tx.execute(
        "INSERT INTO person_sources(person_id, provider, account, external_id, etag, snapshot, \
                state, synced_at) VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8)",
        params![
            id,
            ctx.acct.provider,
            ctx.acct.email,
            m.resource_name,
            version,
            snapshot,
            STATE_LINKED,
            ctx.now
        ],
    )?;
    let link = tx.last_insert_rowid();
    pairs::agree(tx, id, link, &[])?;
    ctx.seen.insert(link);
    Ok(Effect::Created)
}

// --- writing what the merge decided -------------------------------------------------------------------

/// Apply the merge's changes to PM's rows. Returns whether anything changed.
pub(super) fn write_outcome(
    tx: &Connection,
    person_id: i64,
    pm: &PmSide,
    outcome: &Outcome,
) -> Result<bool> {
    if outcome.apply.is_empty() {
        return Ok(false);
    }
    let stamp = iso_now(tx)?;
    for op in &outcome.apply {
        match op {
            Apply::Set(single, v) => set_single(tx, person_id, *single, v.as_deref())?,
            Apply::AddItem { detail, primary } => {
                insert_item(tx, person_id, detail, *primary, &stamp)?;
            }
            Apply::EditItem {
                row,
                attrs,
                to,
                primary,
            } => {
                if let Some(&id) = pm.ids.get(*row) {
                    edit_item(
                        tx,
                        person_id,
                        id,
                        to,
                        *primary && attrs.iter().any(|a| a == "primary"),
                        &stamp,
                    )?;
                }
            }
            Apply::RemoveItem { row } => {
                if let Some(&id) = pm.ids.get(*row) {
                    tx.execute(
                        "DELETE FROM person_details WHERE id = ?1 AND person_id = ?2",
                        params![id, person_id],
                    )?;
                }
            }
            Apply::AddLabel(name) => add_label(tx, person_id, name)?,
            Apply::RemoveLabel(name) => remove_label(tx, person_id, name)?,
        }
    }
    // The caller rekeys once the display name has settled.
    Ok(true)
}

/// A name part, the birthday, the notes or the star.
pub(super) fn set_single(
    tx: &Connection,
    person_id: i64,
    single: Single,
    v: Option<&str>,
) -> Result<()> {
    let text = |column: &'static str| -> Result<()> {
        tx.execute(
            &format!("UPDATE people SET {column} = ?2 WHERE id = ?1"),
            params![person_id, v],
        )?;
        Ok(())
    };
    match single {
        Single::GivenName => text("given_name"),
        Single::MiddleName => text("middle_name"),
        Single::FamilyName => text("family_name"),
        Single::NamePrefix => text("name_prefix"),
        Single::NameSuffix => text("name_suffix"),
        Single::BornOn => {
            // The 29 February answer is PM's own: kept only while the birthday still means it (E22).
            let stored: Option<String> = tx.query_row(
                "SELECT leap_day FROM people WHERE id = ?1",
                params![person_id],
                |r| r.get(0),
            )?;
            let leap =
                partial_date::kept_leap_day(v, stored.as_deref().and_then(LeapDay::from_word));
            tx.execute(
                "UPDATE people SET birthday = ?2, leap_day = ?3 WHERE id = ?1",
                params![person_id, v, leap.map(LeapDay::word)],
            )?;
            Ok(())
        }
        Single::Notes => {
            tx.execute(
                "UPDATE people SET notes = ?2 WHERE id = ?1",
                params![person_id, v.unwrap_or("")],
            )?;
            Ok(())
        }
        Single::Starred => {
            tx.execute(
                "UPDATE people SET starred = ?2 WHERE id = ?1",
                params![person_id, v.is_some()],
            )?;
            Ok(())
        }
    }
}

/// Add a detail to a person. Returns its row's id.
pub(super) fn insert_item(
    tx: &Connection,
    person_id: i64,
    d: &CardDetail,
    primary: bool,
    stamp: &str,
) -> Result<i64> {
    let held: i64 = tx.query_row(
        "SELECT COUNT(*) FROM person_details WHERE person_id = ?1",
        params![person_id],
        |r| r.get(0),
    )?;
    if held >= DETAILS_MAX as i64 {
        // Not stored, so not recorded either: the contact is skipped whole, or the next merge
        // would read the value PM never had room for as one PM removed.
        return Err(Error::Other(NO_ROOM.into()));
    }
    let position = if primary {
        tx.execute(
            "UPDATE person_details SET position = position + 1 WHERE person_id = ?1 AND kind = ?2",
            params![person_id, d.kind],
        )?;
        0
    } else {
        let last: Option<i64> = tx.query_row(
            "SELECT MAX(position) FROM person_details WHERE person_id = ?1 AND kind = ?2",
            params![person_id, d.kind],
            |r| r.get(0),
        )?;
        last.map_or(0, |p| p + 1)
    };
    tx.execute(
        "INSERT INTO person_details(person_id, kind, label, value, parts, from_date, to_date, \
                                    is_current, position, value_key, created_at, updated_at) \
         VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10, ?11, ?11)",
        params![
            person_id,
            d.kind,
            d.label,
            d.value,
            d.parts.as_ref().map(serde_json::Value::to_string),
            d.from_date,
            d.to_date,
            d.is_current,
            position,
            value_key(&d.kind, &d.value, d.parts.as_ref()),
            stamp
        ],
    )?;
    Ok(tx.last_insert_rowid())
}

/// One row changed to read as `to`, and moved first of its kind when Google made it the primary.
pub(super) fn edit_item(
    tx: &Connection,
    person_id: i64,
    id: i64,
    to: &CardDetail,
    make_primary: bool,
    stamp: &str,
) -> Result<()> {
    // The pin (PM's own column, never sent) goes with any change of the text or the parts but a
    // change of the flat alone. A change to the other fields of the row (its label, dates) keeps it.
    let held: Option<(String, Option<String>, Option<String>)> = tx
        .query_row(
            "SELECT value, parts, place FROM person_details WHERE id = ?1 AND person_id = ?2",
            params![id, person_id],
            |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?)),
        )
        .optional()?;
    let pin = held.and_then(|(value, parts, place)| {
        let parts: Option<serde_json::Value> = parts.and_then(|t| serde_json::from_str(&t).ok());
        let pinnable = to.kind == "address" || to.kind == "location";
        (pinnable && people::place::survives(&value, parts.as_ref(), &to.value, to.parts.as_ref()))
            .then_some(place)
            .flatten()
    });
    tx.execute(
        "UPDATE person_details SET label = ?3, value = ?4, parts = ?5, from_date = ?6, \
                to_date = ?7, is_current = ?8, updated_at = ?9, place = ?10 \
          WHERE id = ?1 AND person_id = ?2",
        params![
            id,
            person_id,
            to.label,
            to.value,
            to.parts.as_ref().map(serde_json::Value::to_string),
            to.from_date,
            to.to_date,
            to.is_current,
            stamp,
            pin
        ],
    )?;
    if make_primary {
        tx.execute(
            "UPDATE person_details SET position = position + 1 \
              WHERE person_id = ?1 AND kind = ?2 AND id <> ?3",
            params![person_id, to.kind, id],
        )?;
        tx.execute(
            "UPDATE person_details SET position = 0 WHERE id = ?1",
            params![id],
        )?;
    }
    Ok(())
}

/// Put a label on a person by its name, making the label if PM has none of that name.
pub(super) fn add_label(tx: &Connection, person_id: i64, name: &str) -> Result<()> {
    let key = fold_key(name);
    let found: Option<i64> = tx
        .query_row(
            "SELECT id FROM contact_labels WHERE name_key = ?1",
            params![key],
            |r| r.get(0),
        )
        .optional()?;
    let label = match found {
        Some(id) => id,
        None => people::create_label_in(tx, name)?,
    };
    let (held, has): (i64, bool) = tx.query_row(
        "SELECT COUNT(*), COALESCE(SUM(label_id = ?2), 0) FROM person_labels WHERE person_id = ?1",
        params![person_id, label],
        |r| Ok((r.get(0)?, r.get::<_, i64>(1)? > 0)),
    )?;
    if has {
        return Ok(());
    }
    if held >= LABELS_PER_PERSON_MAX as i64 {
        return Err(Error::Other(NO_ROOM.into()));
    }
    tx.execute(
        "INSERT OR IGNORE INTO person_labels(person_id, label_id) VALUES (?1, ?2)",
        params![person_id, label],
    )?;
    Ok(())
}

pub(super) fn remove_label(tx: &Connection, person_id: i64, name: &str) -> Result<()> {
    tx.execute(
        "DELETE FROM person_labels WHERE person_id = ?1 \
           AND label_id IN (SELECT id FROM contact_labels WHERE name_key = ?2)",
        params![person_id, fold_key(name)],
    )?;
    Ok(())
}

// --- a name Google holds as one string ----------------------------------------------------------------

/// The single-string name Google now holds for a contact whose name has no parts, when PM should
/// follow it. The merge compares name parts only, so a rename of such a name arrives here: PM follows
/// when its own person has no parts either and still carries the name the snapshot had (nobody typed
/// another). A contact left with no name at all goes by a number or an address of its own
/// ([`Card::goes_by_a_detail`]), which nobody called them: whoever had a name keeps it.
pub(super) fn unstructured_rename(google: &Card, base: Option<&Card>, pm: &Card) -> Option<String> {
    let base = base?;
    let before = base.display_name.as_str();
    (!(google.goes_by_a_detail() && !base.goes_by_a_detail())
        && no_parts(google)
        && no_parts(pm)
        && !google.display_name.is_empty()
        && google.display_name != before
        && pm.display_name == before)
        .then(|| google.display_name.clone())
}

pub(super) fn no_parts(c: &Card) -> bool {
    [
        &c.given_name,
        &c.middle_name,
        &c.family_name,
        &c.name_prefix,
        &c.name_suffix,
    ]
    .iter()
    .all(|p| p.is_empty())
}

// --- after a complete full listing ---------------------------------------------------------------------

/// How long a link counts as fresh: one made or written (by PM, or from Google's own change) in the
/// last half hour. Longer than the 15 minutes a lost create waits, because "writes can take several
/// minutes to appear in sync requests" (spec 7.5): a listing that lacks a contact PM has only just
/// created, linked or sent a change for says nothing about it yet.
const FRESH_LINK_MINUTES: i64 = 30;

/// A complete full listing is the only deletion signal after an expired token: every `linked` source
/// the listing did not reach becomes `gone` (never a deleted person), except a fresh one (see
/// [`FRESH_LINK_MINUTES`]), which waits for the next complete listing. Returns how many.
pub fn mark_absent_gone(tx: &Connection, ctx: &mut Ctx<'_>) -> Result<usize> {
    let mut stmt = tx.prepare(
        "SELECT id, external_id, synced_at FROM person_sources \
          WHERE provider = ?1 AND account = ?2 AND state = ?3 AND person_id IS NOT NULL",
    )?;
    let linked = stmt
        .query_map(
            params![ctx.acct.provider, ctx.acct.email, STATE_LINKED],
            |r| {
                Ok((
                    r.get::<_, i64>(0)?,
                    r.get::<_, Option<String>>(1)?,
                    r.get::<_, Option<String>>(2)?,
                ))
            },
        )?
        .collect::<std::result::Result<Vec<_>, _>>()?;
    drop(stmt);
    let mut marked = 0;
    // A time PM can't read is no reason to protect a link: it reads as old.
    let now = chrono::DateTime::parse_from_rfc3339(&ctx.now).ok();
    let fresh = |synced: &Option<String>| match (now, synced) {
        (Some(now), Some(at)) => chrono::DateTime::parse_from_rfc3339(at)
            .is_ok_and(|at| now - at < chrono::Duration::minutes(FRESH_LINK_MINUTES)),
        _ => false,
    };
    let absent = linked.into_iter().filter(|(id, name, synced)| {
        !ctx.seen.contains(id)
            && !name.as_ref().is_some_and(|n| ctx.seen_names.contains(n))
            && !fresh(synced)
    });
    let absent: Vec<i64> = absent.map(|(id, _, _)| id).collect();
    for id in absent {
        marked += tx.execute(
            "UPDATE person_sources SET state = ?2, dirty_at = NULL, synced_at = ?3 WHERE id = ?1",
            params![id, STATE_GONE, ctx.now],
        )?;
    }
    ctx.stats.gone += marked;
    Ok(marked)
}
