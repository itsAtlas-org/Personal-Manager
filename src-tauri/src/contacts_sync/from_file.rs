// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

//! A contact file brought in again (#1725): the card it has of somebody is merged into them by the very
//! merge the linked address books use ([`merge`]), against the copy of the card PM kept the last time
//! (`person_sources.snapshot` of their `vcard` row). So what changed in the file changes in PM, what the
//! user changed in PM stays, and where both changed the same thing it is asked about ("Changes to check").
//!
//! A file is not an address book kept in step, and the merge is told so:
//!
//! - **What a file leaves out it says nothing of.** Another program may not have written it, or not know
//!   it, so nothing is taken away from a person and no question is about a blank. The kept copy keeps
//!   those items, so a later file that has them again isn't read as having new ones.
//! - **Which item comes first, and whether a job is a current one, is PM's to say:** programs write these in
//!   an order of their own, or not at all.
//! - **Labels** only join, in the import itself, and the star is no part of a file.
//!
//! Nothing is sent to a file, so what only PM has just stays. The caller is the vCard import
//! (`people/import.rs`), in its transaction. Holds contact values: no `Debug`.

use rusqlite::{params, Connection, OptionalExtension};

use super::apply::{load_pm, no_parts, unstructured_rename, write_outcome, PmSide};
use crate::error::{Error, Result};
use crate::ingest::iso_now;
use crate::people::card::{flat_parts, Card, CardDetail};
use crate::people::fold::value_key;
use crate::people::{
    self, outbox, pairs, partial_date, vcard, DETAILS_MAX, PROVIDER_VCARD, STATE_LINKED,
};
use crate::people_google::merge::{
    attrs_for, copy_attr, merge, Apply, Conflict, Outcome, Send, Side,
};

/// What bringing a card in again did.
#[derive(Default)]
pub struct Again {
    pub changed: bool,
    /// How many questions are open about this card.
    pub asked: usize,
    /// The file has a name PM can neither take nor ask about: PM's isn't in parts, or the file's isn't.
    pub other_name: bool,
    /// A detail of the file's had no room.
    pub no_room: bool,
}

/// The person's `vcard` row for this card.
struct Link {
    id: i64,
    base: Option<Card>,
    open: Vec<Conflict>,
}

fn link_of(tx: &Connection, person: i64, ident: &str) -> Result<Option<Link>> {
    let row: Option<(i64, Option<String>, Option<String>)> = tx
        .query_row(
            "SELECT id, snapshot, conflicts FROM person_sources \
              WHERE provider = ?1 AND account = '' AND external_id = ?2 AND person_id = ?3",
            params![PROVIDER_VCARD, ident, person],
            |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?)),
        )
        .optional()?;
    Ok(row.map(|(id, snapshot, open)| Link {
        id,
        base: snapshot.and_then(|t| serde_json::from_str(&t).ok()),
        open: open
            .and_then(|t| serde_json::from_str(&t).ok())
            .unwrap_or_default(),
    }))
}

/// Merge the card a file has of `person` into them. `ident` is the card's own id, by which they were found.
pub fn bring_in_again(tx: &Connection, person: i64, ident: &str, card: &Card) -> Result<Again> {
    people::require_transaction(tx)?;
    let stamp = iso_now(tx)?;
    let link = link_of(tx, person, ident)?;
    let mut pm = load_pm(tx, person, link.as_ref().map(|l| l.id))?;
    for d in &mut pm.card.details {
        d.parts = flat_parts(&d.kind, d.parts.as_ref());
    }
    let (held, open) = match &link {
        Some(l) => (l.base.clone(), l.open.clone()),
        None => (None, Vec::new()),
    };
    let (mut base, file) = on_equal_terms(held.as_ref(), &pm.card, card);

    let said = {
        let side = |card| Side {
            card,
            starred: pm.starred,
            src_keys: &[],
        };
        // Labels are on no side: the import adds the file's by itself.
        let unlabelled = |card: &Card| Card {
            labels: Vec::new(),
            ..card.clone()
        };
        let (file, mine) = (unlabelled(&file), unlabelled(&pm.card));
        let old = base.as_ref().map(unlabelled);
        let mine = Side {
            card: &mine,
            starred: pm.starred,
            src_keys: &pm.src_keys,
        };
        merge(
            old.as_ref().map(side).as_ref(),
            &mine,
            &side(&file),
            &open,
            &stamp,
        )
    };
    let mut keeps = Vec::new();
    let (outcome, no_room) = without_blanks(said, &pm, base.as_mut(), &open, &mut keeps);

    let followed = people::display_follows_parts(tx, person)?;
    let changed = write_outcome(tx, person, &pm, &outcome)?;
    let renamed = unstructured_rename(&file, held.as_ref(), &pm.card);
    let changed = changed || renamed.is_some();
    if changed {
        match renamed {
            Some(name) => {
                tx.execute(
                    "UPDATE people SET display_name = ?2 WHERE id = ?1",
                    params![person, name],
                )?;
            }
            None if followed => people::recompose_display_name(tx, person)?,
            None => {}
        }
        people::rekey_person(tx, person)?;
        people::touch_people(tx, &[person])?;
        people::note_former_name(
            tx,
            person,
            &pm.card.display_name,
            link.as_ref().map(|l| l.id),
        )?;
        outbox::mark_dirty(tx, &[person])?;
    }

    let asked = outcome.conflicts.len();
    let about_the_name = |c: &Conflict| c.field.ends_with("_name") || c.field.starts_with("name_");
    let other_name = held.is_none_or(|h| h.display_name != card.display_name)
        && !outcome.conflicts.iter().any(about_the_name)
        && !card.display_name.is_empty()
        && people::get_person_core(tx, person)?.display_name != card.display_name;
    let did = Again {
        changed,
        asked,
        other_name,
        no_room,
    };
    // A card that says what PM says, of somebody PM kept no card of, leaves nothing behind.
    if link.is_none() && !changed && asked == 0 {
        return Ok(did);
    }
    let mut copy = Card {
        labels: card.labels.clone(),
        ..file
    };
    copy.details.extend(keeps);
    let copy = serde_json::to_string(&copy)
        .map_err(|_| Error::Other("PM couldn't keep a copy of that contact.".into()))?;
    let open = (asked > 0).then(|| serde_json::to_string(&outcome.conflicts).unwrap_or_default());
    let link = match link {
        Some(l) => {
            tx.execute(
                "UPDATE person_sources SET snapshot = ?2, conflicts = ?3, synced_at = ?4 WHERE id = ?1",
                params![l.id, copy, open, stamp],
            )?;
            l.id
        }
        None => {
            tx.execute(
                "INSERT INTO person_sources(person_id, provider, account, external_id, snapshot, \
                                            conflicts, state, synced_at) \
                 VALUES (?1, ?2, '', ?3, ?4, ?5, ?6, ?7)",
                params![
                    person,
                    PROVIDER_VCARD,
                    ident,
                    copy,
                    open,
                    STATE_LINKED,
                    stamp
                ],
            )?;
            tx.last_insert_rowid()
        }
    };
    agree(tx, person, link, &pm, &outcome)?;
    Ok(did)
}

/// Which item of the file's each detail is from now on ([`pairs`]): a detail the user changed stays the item
/// it was, so that the next file is asked about and doesn't bring the old one back.
fn agree(tx: &Connection, person: i64, link: i64, pm: &PmSide, outcome: &Outcome) -> Result<()> {
    let keep = outcome.keep_src_rows().into_iter();
    let keep: Vec<i64> = keep.filter_map(|i| pm.ids.get(i).copied()).collect();
    pairs::agree(tx, person, link, &keep)?;
    for change in &outcome.send {
        if let Send::EditItem {
            row, google_key, ..
        } = change
        {
            if let Some(id) = pm.ids.get(*row) {
                pairs::set(tx, person, *id, link, Some(google_key))?;
            }
        }
    }
    Ok(())
}

/// The kept copy and the file's card, so that what the file leaves blank reads as unchanged and two ways
/// of writing one thing read as one.
fn on_equal_terms(held: Option<&Card>, pm: &Card, card: &Card) -> (Option<Card>, Card) {
    let mut base = held.cloned();
    let mut file = card.clone();
    let blank = Card::default();
    let was = held.unwrap_or(&blank);
    // A name is one thing: a file that has it in parts says which parts there are.
    if no_parts(&file) {
        file.given_name.clone_from(&was.given_name);
        file.middle_name.clone_from(&was.middle_name);
        file.family_name.clone_from(&was.family_name);
        file.name_prefix.clone_from(&was.name_prefix);
        file.name_suffix.clone_from(&was.name_suffix);
    }
    if file.notes.trim().is_empty() || file.notes.trim() == was.notes.trim() {
        file.notes.clone_from(&was.notes);
    }
    if file.notes.trim() == pm.notes.trim() {
        file.notes.clone_from(&pm.notes);
    }
    match (&pm.born_on, &file.born_on) {
        (_, None) => file.born_on.clone_from(&was.born_on),
        // The same day with the year left out: it knows less, it doesn't disagree.
        (Some(mine), Some(theirs)) if partial_date::same_day(mine, theirs) => {
            file.born_on.clone_from(&pm.born_on);
        }
        // And the other way round, the file fills the year in.
        (Some(mine), Some(theirs)) if partial_date::same_day(theirs, mine) => {
            base.get_or_insert_with(Card::default)
                .born_on
                .clone_from(&pm.born_on);
        }
        _ => {}
    }
    // What a link is called when the file names nothing better is no label of the user's making.
    for d in file.details.iter_mut().filter(|d| d.kind == "web") {
        let given = d.label == "Website" || d.label == vcard::unlabelled_link(&d.value);
        let unnamed = |p: &&CardDetail| p.kind == "web" && key(p) == key(d) && p.label.is_empty();
        if given && pm.details.iter().any(|p| unnamed(&p)) {
            d.label.clear();
        }
    }
    (base, file)
}

fn key(d: &CardDetail) -> String {
    value_key(&d.kind, &d.value, d.parts.as_ref())
}

/// The merge's answer without what only a file's silence would have said, or its order. `keeps` gets the
/// items of the kept copy that the file left out. Also says whether a detail had no room.
fn without_blanks(
    mut said: Outcome,
    pm: &PmSide,
    base: Option<&mut Card>,
    open: &[Conflict],
    keeps: &mut Vec<CardDetail>,
) -> (Outcome, bool) {
    let unsaid = |attr: &str| attr == "primary" || attr == "current";
    let mut room = DETAILS_MAX.saturating_sub(pm.card.details.len());
    let mut no_room = false;
    let mut apply = Vec::new();
    for op in said.apply {
        match op {
            Apply::RemoveItem { row } => keeps.extend(pm.card.details.get(row).cloned()),
            Apply::EditItem {
                row, attrs, mut to, ..
            } => {
                let Some(mine) = pm.card.details.get(row) else {
                    continue;
                };
                let address = to.kind == "address";
                let now = attrs_for(&to.kind, &to, false);
                let (drop, attrs): (Vec<String>, Vec<String>) = attrs
                    .into_iter()
                    .partition(|a| unsaid(a) || now.get(a).is_none_or(String::is_empty));
                // An address is one thing: a part the new one doesn't have isn't the old one's.
                for attr in drop.iter().filter(|a| !address || *a == "label") {
                    copy_attr(&mut to, mine, attr);
                }
                if !attrs.is_empty() {
                    apply.push(Apply::EditItem {
                        row,
                        attrs,
                        to,
                        primary: false,
                    });
                }
            }
            Apply::AddItem { .. } if room == 0 => no_room = true,
            Apply::AddItem { detail, .. } => {
                room -= 1;
                apply.push(Apply::AddItem {
                    detail,
                    primary: false,
                });
            }
            other => apply.push(other),
        }
    }
    said.apply = apply;

    let old = base
        .map(|b| std::mem::take(&mut b.details))
        .unwrap_or_default();
    let mut conflicts = Vec::new();
    for mut c in said.conflicts {
        let blank = c.google.is_null() || c.google.as_str().is_some_and(str::is_empty);
        if c.attribute.as_deref().is_some_and(unsaid) {
            continue;
        }
        if blank {
            let same = |o: &&Conflict| {
                o.field == c.field && o.item_key == c.item_key && o.attribute == c.attribute
            };
            // A question that was open already still has what the earlier file said.
            if let Some(asked) = open.iter().find(same) {
                c.google = asked.google.clone();
            } else {
                let item = old
                    .iter()
                    .find(|d| d.kind == c.field && Some(key(d)) == c.item_key);
                if c.attribute.is_none() {
                    keeps.extend(item.cloned());
                }
                continue;
            }
        }
        conflicts.push(c);
    }
    said.conflicts = conflicts;
    (said, no_room)
}
