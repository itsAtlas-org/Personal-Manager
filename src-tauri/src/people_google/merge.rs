// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

//! The three-way merge (spec 7.3, "The three-way merge", and 7.4). **One engine**: it merges
//! three [`Card`]s (the base, PM's person now, and the other side's new copy), knows nothing of
//! Google, and is the engine a later file merge reuses.
//!
//! Pure: no DB, no network, and no clock (`now` comes in).
//!
//! - **Single values** (each name part, the birthday, notes, the star) compare as values.
//! - **Lists** (every detail kind, and the labels) pair items by (kind, `value_key`) as a multiset, those
//!   most alike first and then in order of appearance. A PM row with a non-empty `src_key` pairs by that
//!   instead, so a value PM edited still pairs with the item it came from. A pair is compared attribute by attribute (the
//!   value, the label, each key of `parts`, the dates and the current flag of a job or school, and
//!   whether it is the primary one). Position is never compared, only primary or not.
//! - **Outcomes.** The other side changed, PM didn't: [`Apply`] it to PM. PM changed, the other side
//!   didn't: [`Send`] it (the source is dirty, and the outbound path writes it). Both changed to the
//!   same thing: nothing. Both changed differently: a [`Conflict`], on the field or on the item's
//!   attribute. An item added on one side is added; removed on one side and untouched on the other is
//!   removed; removed on one side and edited on the other is a conflict. PM edited a to b (its
//!   `src_key` still names a) while Google edited a to c: one conflict on the item, offering
//!   Keep PM's, Use Google's or Keep both. A PM row with no `src_key` pairing is a removal plus an
//!   addition, so both new values are kept.
//! - **An open conflict freezes its field** (7.4). The engine applies neither side of it, leaves it
//!   out of [`Outcome::send`] (and so out of every `updatePersonFields` list), refreshes only the
//!   entry's `google` value, and carries the entry over. The snapshot it returns is a pure copy of
//!   the other side and may advance, because no base is needed while a field is frozen.
//!
//! Nothing here derives `Debug` for a type holding contact values (spec 8).

use std::collections::{BTreeMap, BTreeSet, HashSet};

use serde::{Deserialize, Serialize};
use serde_json::{json, Value};

use crate::people::card::{Card, CardDetail};
use crate::people::fold::{fold_key, value_key};

use super::map::{address_parts, address_with, is_year_alone, BIRTHDAY_AS_WRITTEN, MAPPED_KINDS};

/// The list kind that is the card's labels (by name).
pub const LABEL_KIND: &str = "label";

/// One side of a merge. `src_keys` is parallel to `card.details`: only PM's side has any (the
/// `person_details.src_key` of each row, empty when none); an empty slice means none.
pub struct Side<'a> {
    pub card: &'a Card,
    pub starred: bool,
    pub src_keys: &'a [String],
}

/// The values compared as a whole (spec 7.3: each name part, birthday, notes, star).
#[derive(Clone, Copy, PartialEq, Eq)]
pub enum Single {
    GivenName,
    MiddleName,
    FamilyName,
    NamePrefix,
    NameSuffix,
    BornOn,
    Notes,
    Starred,
}

impl Single {
    const ALL: [Single; 8] = [
        Single::GivenName,
        Single::MiddleName,
        Single::FamilyName,
        Single::NamePrefix,
        Single::NameSuffix,
        Single::BornOn,
        Single::Notes,
        Single::Starred,
    ];

    /// The word the field has in a stored conflict.
    pub fn word(self) -> &'static str {
        match self {
            Single::GivenName => "given_name",
            Single::MiddleName => "middle_name",
            Single::FamilyName => "family_name",
            Single::NamePrefix => "name_prefix",
            Single::NameSuffix => "name_suffix",
            Single::BornOn => "birthday",
            Single::Notes => "notes",
            Single::Starred => "starred",
        }
    }

    pub fn from_word(word: &str) -> Option<Single> {
        Single::ALL.into_iter().find(|s| s.word() == word)
    }

    /// The field's value on one side; `None` when empty. The star is `Some("1")` or nothing.
    pub fn get(self, card: &Card, starred: bool) -> Option<String> {
        let text = |s: &str| (!s.is_empty()).then(|| s.to_string());
        match self {
            Single::GivenName => text(&card.given_name),
            Single::MiddleName => text(&card.middle_name),
            Single::FamilyName => text(&card.family_name),
            Single::NamePrefix => text(&card.name_prefix),
            Single::NameSuffix => text(&card.name_suffix),
            Single::BornOn => card.born_on.clone(),
            Single::Notes => text(&card.notes),
            Single::Starred => starred.then(|| "1".to_string()),
        }
    }

    /// Put a value on a card, which has no star.
    fn set(self, card: &mut Card, value: Option<String>) {
        let text = match self {
            Single::GivenName => &mut card.given_name,
            Single::MiddleName => &mut card.middle_name,
            Single::FamilyName => &mut card.family_name,
            Single::NamePrefix => &mut card.name_prefix,
            Single::NameSuffix => &mut card.name_suffix,
            Single::Notes => &mut card.notes,
            Single::BornOn => {
                card.born_on = value;
                return;
            }
            Single::Starred => return,
        };
        *text = value.unwrap_or_default();
    }
}

/// The base to merge against when PM's last write went unanswered. `sent` is what the contact says if
/// it arrived, `agreed` what the two agreed on before it, `now` what the contact says, `pm` what PM does.
///
/// It is judged field by field (a kind of detail is one field), because the contact may have changed at
/// the provider since as well:
///
/// - **What says there what PM sent is agreed on.** Against the older copy it would read as a change
///   somebody made there: a question about PM's own words once PM edits the field again, and PM's
///   edit undone without a word when it goes back to what the field said before.
/// - **What says something else again** can't be told apart from a write that never arrived, and both
///   sides may have spoken: the older copy stays the base, so a difference is a question. Where PM
///   has gone back to that copy it would read as PM having nothing to say, so there what was sent is
///   the base.
///
/// With it come the items of the agreed copy that are, in this base, the ones PM sent in their place: PM's
/// rows are still paired with what they were, and are the caller's to pair anew.
pub fn base_after(agreed: &Card, sent: &Card, now: &Card, pm: &Card) -> (Card, Vec<Renamed>) {
    let mut base = agreed.clone();
    let mut renamed = Vec::new();
    if now.display_name == sent.display_name {
        base.display_name.clone_from(&sent.display_name);
    }
    for f in Single::ALL.into_iter().filter(|f| *f != Single::Starred) {
        let of = |card: &Card| f.get(card, false);
        let (was, put, there) = (of(agreed), of(sent), of(now));
        if there == put || (there != was && of(pm) == was) {
            f.set(&mut base, put);
        }
    }
    let kinds: BTreeSet<&str> = [agreed, sent]
        .iter()
        .flat_map(|c| c.details.iter().map(|d| d.kind.as_str()))
        .collect();
    let of = |card: &Card, kind: &str| -> Vec<CardDetail> {
        let details = card.details.iter().filter(|d| d.kind == kind);
        details.cloned().collect()
    };
    base.details.clear();
    for kind in kinds {
        let (was, put, there, mine) = (
            of(agreed, kind),
            of(sent, kind),
            of(now, kind),
            of(pm, kind),
        );
        let (new, old) = (less(&put, &was), less(&was, &put));
        let arrived = match (new.is_empty(), old.is_empty()) {
            // At most their order was changed, and which comes first is part of what they say.
            (true, true) => there == put,
            _ => less(&new, &there).is_empty() && !old.iter().any(|d| there.contains(d)),
        };
        let key = |d: &CardDetail| value_key(kind, &d.value, d.parts.as_ref());
        // One item changed into another: the only case where which became which is plain.
        let edited = match (&old[..], &new[..]) {
            ([was], [put]) if key(was) != key(put) => Some(Renamed {
                kind: kind.to_string(),
                was: key(was),
                now: key(put),
            }),
            _ => None,
        };
        if arrived {
            base.details.extend(put);
            renamed.extend(edited);
            continue;
        }
        // Something PM took out, or changed, and has again.
        let back = |d: &CardDetail| {
            old.contains(d) && !there.contains(d) && mine.iter().any(|m| key(m) == key(d))
        };
        if edited.is_some() && back(&old[0]) {
            base.details.push(new[0].clone());
            renamed.extend(edited);
        }
        base.details.extend(was.into_iter().filter(|d| !back(d)));
    }
    (base, renamed)
}

/// [`base_after`] for the star, or for one label. That is a yes or a no, so where the write changed it, what
/// the contact says now is one of the two PM knows of, and agreed on either way: the write arrived, or it
/// didn't. What PM says that is different is then PM's to send.
pub fn yes_after(agreed: bool, sent: bool, now: bool) -> bool {
    if agreed == sent {
        agreed
    } else {
        now
    }
}

/// [`yes_after`] for each of the labels.
pub fn labels_after(agreed: &[String], sent: &[String], now: &[String]) -> Vec<String> {
    let on = |of: &[String], key: &str| of.iter().any(|l| fold_key(l) == key);
    let mut seen = HashSet::new();
    let base = agreed.iter().chain(sent).filter(|name| {
        let key = fold_key(name);
        yes_after(on(agreed, &key), on(sent, &key), on(now, &key)) && seen.insert(key)
    });
    base.cloned().collect()
}

/// An item PM sent without hearing back that isn't there, and the one that is instead ([`changed_unheard`]).
pub struct Instead {
    pub kind: String,
    /// The key of PM's item, as it was sent.
    pub key: String,
    pub theirs: CardDetail,
}

impl Instead {
    /// The question about it. `pm` is what PM's item says now, if PM still has it.
    pub fn question(&self, pm: Option<&CardDetail>, now: &str) -> Conflict {
        Conflict {
            field: self.kind.clone(),
            item_key: Some(self.key.clone()),
            attribute: None,
            pm: pm.map_or(Value::Null, item_json),
            google: item_json(&self.theirs),
            seen_at: now.to_string(),
            unwritable: false,
        }
    }
}

/// The items PM's unanswered write (`sent`) added that the contact has with their value edited. `agreed`,
/// `now` and `pm` are as for [`base_after`]. Nothing was ever agreed about such an item, so the merge would
/// take it for two, one added on each side; and nobody can tell an edit made there from an older item that
/// is back. Both sides have spoken, as with a single value: the caller asks.
pub fn changed_unheard(agreed: &Card, sent: &Card, now: &Card, pm: &Card) -> Vec<Instead> {
    let mut out = Vec::new();
    for kind in MAPPED_KINDS {
        let of = |card: &'_ Card| -> Vec<(String, CardDetail)> {
            let details = card.details.iter();
            let details = details.filter(|d| d.kind == *kind && !is_as_written(d));
            details
                .map(|d| (value_key(kind, &d.value, d.parts.as_ref()), d.clone()))
                .collect()
        };
        let (was, put, there, mine) = (of(agreed), of(sent), of(now), of(pm));
        let has = |items: &[(String, CardDetail)], key: &str| items.iter().any(|(k, _)| k == key);
        // An agreed item that has gone from either could be what the new one was, and the agreed copy
        // tells what became of it.
        if !was.iter().all(|(k, _)| has(&put, k) && has(&there, k)) {
            continue;
        }
        let lost: Vec<_> = put.iter().filter(|(k, _)| !has(&there, k)).collect();
        let new = there
            .iter()
            .filter(|(k, _)| !has(&put, k) && !has(&mine, k));
        let new: Vec<&CardDetail> = new.map(|(_, d)| d).collect();
        let was_sent: Vec<&CardDetail> = lost.iter().map(|(_, d)| d).collect();
        let edits = edits_of(kind, &was_sent, &new);
        for ((key, _), at) in lost.iter().zip(edits) {
            out.extend(at.map(|at| Instead {
                kind: kind.to_string(),
                key: key.clone(),
                theirs: new[at].clone(),
            }));
        }
    }
    out
}

/// What a provider didn't keep of a write it took. `was` is the contact as it was before, `sent` what PM made
/// of it and `now` what it says when it is first read again: a value PM had just put there that is missing,
/// cut short, or what it was before, was dropped by the provider and not by a person, and so is a removal of
/// PM's that hasn't happened. Against what PM sent, each would read as a change made there, and PM would
/// follow it. The agreed copy for those fields is therefore what the contact says now, and their words come
/// with it: they are PM's own.
///
/// An item PM sent that isn't there, with one that is new to both in its place, is left to the merge: that
/// one can be PM's in other words, or somebody's change.
pub fn not_kept(was: &Card, sent: &Card, now: &Card) -> Option<(Card, Vec<String>)> {
    let cut = |left: &str, text: &str| {
        text.starts_with(left) && left.trim_end().len() < text.trim_end().len()
    };
    let mut agreed = sent.clone();
    let mut fields = Vec::new();
    // The name shown has no word of its own: it goes with the parts, where there are any.
    let (before, put, there) = (&was.display_name, &sent.display_name, &now.display_name);
    let renamed_back = put != before && put != there && (there == before || cut(there, put));
    if renamed_back {
        agreed.display_name.clone_from(there);
    }
    for f in Single::ALL.into_iter().filter(|f| *f != Single::Starred) {
        let of = |card: &Card| f.get(card, false);
        let (before, put, there) = (of(was), of(sent), of(now));
        if put == before || put == there {
            continue;
        }
        let text = |of: &Option<String>| of.clone().unwrap_or_default();
        if there == before || cut(&text(&there), &text(&put)) {
            f.set(&mut agreed, there);
            fields.push(f.word().to_string());
        }
    }
    for kind in MAPPED_KINDS {
        let of = |card: &Card| -> Vec<CardDetail> {
            let details = card.details.iter().filter(|d| d.kind == *kind);
            details.cloned().collect()
        };
        let (before, put, there) = (of(was), of(sent), of(now));
        let key = |d: &CardDetail| value_key(kind, &d.value, d.parts.as_ref());
        let has = |items: &[CardDetail], d: &CardDetail| items.iter().any(|x| key(x) == key(d));
        let made = less(&put, &before);
        let missing: Vec<_> = made.iter().filter(|d| !has(&there, d)).collect();
        let new = there.iter().filter(|d| !has(&before, d) && !has(&put, d));
        let new: Vec<_> = new.collect();
        // What is there of a value that was cut short.
        let of_it: Vec<_> = new
            .iter()
            .filter(|n| missing.iter().any(|d| cut(&n.value, &d.value)))
            .map(|n| (*n).clone())
            .collect();
        let dropped = missing.len() > new.len() || !of_it.is_empty();
        // One that is there without what PM changed of it.
        let undone = |d: &CardDetail| {
            let says = |d: &CardDetail| attrs_for(kind, d, false);
            let mine = says(d);
            let old = before.iter().find(|b| key(b) == key(d)).map(says);
            let lost = |t: &CardDetail| {
                let theirs = says(t);
                let mut words = mine.iter().chain(old.iter().flatten()).map(|(k, _)| k);
                words.any(|k| {
                    let (put, left) = (attr_text(&mine, k), attr_text(&theirs, k));
                    let back = old.as_ref().map(|old| attr_text(old, k));
                    let none = attr_text(&BTreeMap::new(), k);
                    put != left
                        && ((back.is_some()
                            && back != Some(put.clone())
                            && back == Some(left.clone()))
                            || (put != none && left == none)
                            || cut(&left, &put))
                })
            };
            let mut same = there.iter().filter(|t| key(t) == key(d)).peekable();
            same.peek().is_some() && same.all(lost)
        };
        let removed = less(&before, &put);
        let still_there: Vec<_> = removed
            .into_iter()
            .filter(|d| !has(&put, d) && there.contains(d))
            .collect();
        if !dropped && still_there.is_empty() && !made.iter().any(undone) {
            continue;
        }
        // Only what PM's write did is taken back. An item it left alone that has gone since, and one that
        // is new there, are somebody's doing, and PM still has to hear of them.
        let mut kept: Vec<CardDetail> = Vec::new();
        for d in &put {
            let same = there.iter().find(|t| key(t) == key(d));
            match same {
                _ if !made.contains(d) => kept.push(d.clone()),
                Some(t) if undone(d) => kept.push(t.clone()),
                Some(_) => kept.push(d.clone()),
                None => {}
            }
        }
        kept.extend(still_there);
        kept.extend(of_it);
        kept.sort_by_key(|d| there.iter().position(|t| t == d).unwrap_or(usize::MAX));
        agreed.details.retain(|d| d.kind != *kind);
        agreed.details.extend(kept);
        fields.push((*kind).to_string());
    }
    (renamed_back || !fields.is_empty()).then_some((agreed, fields))
}

/// An item of the agreed copy, by its key, that is now the item with another ([`base_after`]).
pub struct Renamed {
    pub kind: String,
    pub was: String,
    pub now: String,
}

/// `a` without the items of `b`, each taken away once.
fn less(a: &[CardDetail], b: &[CardDetail]) -> Vec<CardDetail> {
    let mut b: Vec<&CardDetail> = b.iter().collect();
    let mut left = a.to_vec();
    left.retain(|d| match b.iter().position(|x| *x == d) {
        Some(at) => {
            b.swap_remove(at);
            false
        }
        None => true,
    });
    left
}

/// One question the merge could not answer: both sides changed a field or an item differently.
/// JSON: `{ field, item_key?, attribute?, pm, google, seen_at }` (spec 7.4). `field` is a
/// [`Single::word`], a detail kind, or `"label"`; an item's `pm` and `google` are the item as an
/// object (or null where that side has none), an attribute's are its two texts.
#[derive(Clone, PartialEq, Serialize, Deserialize)]
pub struct Conflict {
    pub field: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub item_key: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub attribute: Option<String>,
    pub pm: Value,
    pub google: Value,
    pub seen_at: String,
    /// Not two edits, but a change of PM's that can't be written without losing something at the
    /// provider: kept in PM, it stays there ([`crate::people::outbox::kept_in_pm`]).
    #[serde(default, skip_serializing_if = "std::ops::Not::not")]
    pub unwritable: bool,
}

impl Conflict {
    /// Whether two questions are about the same change to the same thing: PM's side and the
    /// provider's both say what they did.
    pub fn same_question(&self, other: &Conflict) -> bool {
        // Nothing and an empty text are one answer: a single field is written either way.
        let said = |v: &Value| match v.as_str() {
            Some("") => Value::Null,
            _ => v.clone(),
        };
        self.field == other.field
            && self.item_key == other.item_key
            && self.attribute == other.attribute
            && said(&self.pm) == said(&other.pm)
            && said(&self.google) == said(&other.google)
    }
}

/// A change to make to PM's person.
#[derive(Clone)]
pub enum Apply {
    /// Set a single value (`None` clears it).
    Set(Single, Option<String>),
    /// Add a detail; `primary` puts it first of its kind.
    AddItem {
        detail: CardDetail,
        primary: bool,
    },
    /// Change PM's row number `row` (an index into the card's details): `to` is the row as it
    /// should read, `attrs` the attributes that changed; `primary` is the new primary flag when
    /// `attrs` has `"primary"`.
    EditItem {
        row: usize,
        attrs: Vec<String>,
        to: CardDetail,
        primary: bool,
    },
    /// Remove PM's row number `row`.
    RemoveItem {
        row: usize,
    },
    AddLabel(String),
    RemoveLabel(String),
}

/// A change PM made that the other side doesn't have yet.
#[derive(Clone)]
pub enum Send {
    Set(Single, Option<String>),
    /// A row PM added (`row` is its index in the card's details).
    AddItem {
        row: usize,
        detail: CardDetail,
        primary: bool,
    },
    /// PM changed `attrs` of a row that pairs with the other side's item `google_key`. `nth` is
    /// that item's place among the other side's items of the kind with the same key (0 for the
    /// first): several items can share a key (two stints at one company, one address under two
    /// labels) and the edit must reach the one the merge paired, not the first.
    EditItem {
        row: usize,
        kind: String,
        google_key: String,
        nth: usize,
        attrs: Vec<String>,
        to: CardDetail,
        primary: bool,
    },
    /// PM removed the row the other side's item `google_key` (the `nth` with that key) pairs with.
    RemoveItem {
        kind: String,
        google_key: String,
        nth: usize,
    },
    AddLabel(String),
    RemoveLabel(String),
}

impl Send {
    /// Whether all it would change is a date Google can't keep: that is PM's own, and no sign that Google
    /// dropped the entry it is in.
    pub fn is_a_date_google_lacks(&self) -> bool {
        match self {
            Send::AddItem { detail, .. } => date_google_lacks(detail, "value"),
            Send::EditItem { attrs, to, .. } => {
                attrs.iter().all(|attr| date_google_lacks(to, attr))
            }
            _ => false,
        }
    }

    /// Whether it is about a date Google can't keep, whatever else it changes: the date itself doesn't go.
    pub fn keeps_a_date_back(&self) -> bool {
        match self {
            Send::AddItem { detail, .. } => date_google_lacks(detail, "value"),
            Send::EditItem { attrs, to, .. } => {
                attrs.iter().any(|a| a == "value") && date_google_lacks(to, "value")
            }
            _ => false,
        }
    }
}

/// Whether this attribute of a detail is a date Google can't keep ([`is_year_alone`]).
pub fn date_google_lacks(d: &CardDetail, attr: &str) -> bool {
    match attr {
        "from" => is_year_alone(d.from_date.as_deref()),
        "to" => is_year_alone(d.to_date.as_deref()),
        "value" => d.kind == "date" && is_year_alone(Some(&d.value)),
        _ => false,
    }
}

/// What a merge decided.
pub struct Outcome {
    /// Changes to make to PM.
    pub apply: Vec<Apply>,
    /// What PM changed and the other side lacks (frozen fields left out).
    pub send: Vec<Send>,
    /// Every open conflict: the ones carried over (their `google` refreshed) and the new ones.
    pub conflicts: Vec<Conflict>,
    /// PM rows (indices into the card's details) held by an open item conflict: leave their
    /// `src_key` as it is. This is not the whole reset exception: see [`Outcome::keep_src_rows`].
    pub frozen_rows: Vec<usize>,
    /// The other side's copy as the merge saw it. Neither pass stores this: the read side stores
    /// `Snap::of` the mapped contact, and a send stores Google's reply (R3), never PM's merge. Kept
    /// for the merge's own tests.
    #[allow(dead_code)] // read by the merge tests only
    pub snapshot: Card,
    #[allow(dead_code)] // as `snapshot`
    pub snapshot_starred: bool,
}

impl Outcome {
    /// The PM rows whose `src_key` must stay as it is after this merge: those held by an open item
    /// conflict, and those with an edit not yet written to Google. Resetting a pending edit's `src_key`
    /// to its new value would stop it pairing with the Google item it came from, and the next merge
    /// would send a removal plus an addition, which drops every attribute of the Google item PM does not
    /// model. Every other row's `src_key` becomes its current `value_key` after the agreement. So does
    /// that of a row still to be added, which is no item of Google's: an older `src_key` left on it for as
    /// long as it isn't sent (for good, for what a provider has no place for) would one day pair it with
    /// another item that has come to say what it once did. Sorted, without repeats.
    pub fn keep_src_rows(&self) -> Vec<usize> {
        let mut rows: BTreeSet<usize> = self.frozen_rows.iter().copied().collect();
        for s in &self.send {
            if let Send::EditItem { row, .. } = s {
                rows.insert(*row);
            }
        }
        rows.into_iter().collect()
    }

    /// The fields PM changed and the other side lacks, as [`Single::word`]s and detail kinds
    /// (`"label"` for the labels), sorted and without repeats.
    pub fn changed_fields(&self) -> Vec<String> {
        let mut out = BTreeSet::new();
        for s in &self.send {
            out.insert(match s {
                Send::Set(f, _) => f.word().to_string(),
                Send::AddItem { detail, .. } => detail.kind.clone(),
                Send::EditItem { kind, .. } | Send::RemoveItem { kind, .. } => kind.clone(),
                Send::AddLabel(_) | Send::RemoveLabel(_) => LABEL_KIND.to_string(),
            });
        }
        out.into_iter().collect()
    }
}

// --- items -------------------------------------------------------------------------------------

/// One list item on one side.
struct Item {
    /// Its index in the card's details (or labels).
    row: usize,
    key: String,
    d: CardDetail,
    primary: bool,
    src: String,
    /// Its place among the same side's items of this kind with the same key, not counting the
    /// receive-only ones (they have no slot in a Google Person). Google's items are found by it.
    nth: usize,
    /// A detail PM shows but Google cannot hold (the birthday kept as written text): it flows to
    /// PM and is never sent, edited or removed on the other side.
    receive_only: bool,
}

/// Whether a detail is the one a birthday PM can't read as a full day becomes.
fn is_as_written(d: &CardDetail) -> bool {
    d.kind == "custom" && d.label == BIRTHDAY_AS_WRITTEN
}

impl Item {
    /// The key it pairs with a base item by: `src_key` when it has one.
    fn pair_key(&self) -> &str {
        if self.src.is_empty() {
            &self.key
        } else {
            &self.src
        }
    }
}

fn items_of(side: &Side<'_>, kind: &str) -> Vec<Item> {
    if kind == LABEL_KIND {
        return side
            .card
            .labels
            .iter()
            .enumerate()
            .map(|(row, name)| Item {
                row,
                key: fold_key(name),
                d: CardDetail {
                    kind: LABEL_KIND.into(),
                    value: name.clone(),
                    ..Default::default()
                },
                primary: false,
                src: String::new(),
                nth: 0,
                receive_only: false,
            })
            .collect();
    }
    let mut out: Vec<Item> = side
        .card
        .details
        .iter()
        .enumerate()
        .filter(|(_, d)| d.kind == kind)
        .map(|(row, d)| Item {
            row,
            key: value_key(kind, &d.value, d.parts.as_ref()),
            d: d.clone(),
            primary: false,
            src: side.src_keys.get(row).cloned().unwrap_or_default(),
            nth: 0,
            receive_only: is_as_written(d),
        })
        .collect();
    for i in 0..out.len() {
        out[i].nth = out[..i]
            .iter()
            .filter(|x| !x.receive_only && x.key == out[i].key)
            .count();
    }
    // The first of a kind is the primary one; with one item there is nothing to choose.
    if out.len() >= 2 {
        out[0].primary = true;
    }
    out
}

/// An item's attributes as comparable text (absent reads as empty).
fn attrs_of(kind: &str, it: &Item) -> BTreeMap<String, String> {
    attrs_for(kind, &it.d, it.primary)
}

/// [`attrs_of`] a detail on its own: what the merge compares two of them by.
pub(crate) fn attrs_for(kind: &str, d: &CardDetail, primary: bool) -> BTreeMap<String, String> {
    let mut m = BTreeMap::new();
    if kind == LABEL_KIND {
        return m;
    }
    if kind == "address" {
        let parts = address_parts(d);
        if parts.is_empty() {
            m.insert("value".into(), d.value.clone());
        }
        for (k, v) in parts {
            m.insert(format!("parts.{k}"), v);
        }
    } else {
        m.insert("value".into(), d.value.clone());
        if matches!(kind, "work" | "school") {
            // A job has a title and a department; a school only its field of study (`parts.field`,
            // where PM's editor, vCard and dedupe all keep it).
            let keys: &[&str] = if kind == "school" {
                &["field"]
            } else {
                &["title", "department"]
            };
            for key in keys.iter().copied() {
                let v = d
                    .parts
                    .as_ref()
                    .and_then(|p| p.get(key))
                    .and_then(Value::as_str)
                    .unwrap_or("");
                m.insert(format!("parts.{key}"), v.to_string());
            }
            m.insert("from".into(), d.from_date.clone().unwrap_or_default());
            m.insert("to".into(), d.to_date.clone().unwrap_or_default());
            m.insert(
                "current".into(),
                if d.is_current { "1" } else { "0" }.into(),
            );
        }
    }
    // Labels are the kind of text people retype in another case; they compare folded. A nickname,
    // a former name and a school have no label in Google (`set_attr` has nowhere to write one), so
    // a label there is PM's alone and never makes the row look edited.
    if !matches!(kind, "nickname" | "former_name" | "school") {
        m.insert("label".into(), fold_key(&d.label));
    }
    m.insert("primary".into(), if primary { "1" } else { "0" }.into());
    m
}

/// Whether `b` could be `a` edited on its value alone: every other attribute is the same. Google's
/// array order carries no meaning, so this is the only sign an unmatched new item is the edited
/// twin of a lost one rather than something unrelated that happens to be new.
fn value_edit_of(kind: &str, a: &CardDetail, b: &CardDetail) -> bool {
    let (ma, mb) = (attrs_for(kind, a, false), attrs_for(kind, b, false));
    // An address is its parts: they are its value.
    let is_value = |k: &str| k == "value" || (kind == "address" && k.starts_with("parts."));
    ma.keys()
        .chain(mb.keys())
        .filter(|k| !is_value(k) && *k != "primary")
        .all(|k| says_the_same(kind, k, &attr_text(&ma, k), &attr_text(&mb, k)))
}

/// Which of `new` each of `lost` is with its value edited: the only one like it, where no other of `lost` is
/// like that one too. Of two numbers with one label, which became which would be a guess.
fn edits_of(kind: &str, lost: &[&CardDetail], new: &[&CardDetail]) -> Vec<Option<usize>> {
    // A label has no attributes to tell it by: it is always one removed and one added.
    if kind == LABEL_KIND {
        return vec![None; lost.len()];
    }
    let edit = |old: &&CardDetail| {
        let mut like = (0..new.len()).filter(|&at| value_edit_of(kind, old, new[at]));
        let at = like.next().xor(like.next())?;
        let rivals = lost.iter().filter(|l| value_edit_of(kind, l, new[at]));
        (rivals.count() == 1).then_some(at)
    };
    lost.iter().map(edit).collect()
}

/// Whether an attribute says the same on two sides. Google keeps "September 2026" as the first of that month,
/// so those two are one date: told apart, it would look as if Google never kept what PM sent.
fn says_the_same(kind: &str, attr: &str, a: &str, b: &str) -> bool {
    let first_of =
        |day: &str, month: &str| month.len() == 7 && day.strip_prefix(month) == Some("-01");
    let dated = matches!(attr, "from" | "to") || (kind == "date" && attr == "value");
    a == b || (dated && (first_of(a, b) || first_of(b, a)))
}

fn attr_text(m: &BTreeMap<String, String>, attr: &str) -> String {
    m.get(attr).cloned().unwrap_or_else(|| match attr {
        "primary" | "current" => "0".to_string(),
        _ => String::new(),
    })
}

/// Whether two items differ in anything but whether they are the primary one.
fn edited(kind: &str, a: &Item, b: &Item) -> bool {
    let (ma, mb) = (attrs_of(kind, a), attrs_of(kind, b));
    ma.keys()
        .chain(mb.keys())
        .filter(|k| *k != "primary")
        .any(|k| !says_the_same(kind, k, &attr_text(&ma, k), &attr_text(&mb, k)))
}

/// Whether PM changed its row `p` of the base's item `b` in a way Google's own edit of that item could meet.
/// A date only PM has can't: Google may have no place for it ([`date_google_lacks`]), iCloud never has.
fn edited_in_pm(kind: &str, p: &Item, b: &Item) -> bool {
    let (mp, mb) = (attrs_of(kind, p), attrs_of(kind, b));
    mp.keys()
        .chain(mb.keys())
        .filter(|k| *k != "primary")
        .filter(|k| !(matches!(k.as_str(), "from" | "to") && attr_text(&mb, k).is_empty()))
        .any(|k| !says_the_same(kind, k, &attr_text(&mp, k), &attr_text(&mb, k)))
}

/// How much alike two items must be to be taken for one: the closest first, so that of two with the same
/// key (one number under two labels) each is taken for itself, wherever the other side has put it.
const CLOSEST_FIRST: [fn(&str, &Item, &Item) -> bool; 3] = [
    |kind, a, b| !edited(kind, a, b),
    |_, a, b| fold_key(&a.d.label) == fold_key(&b.d.label),
    |_, _, _| true,
];

/// Which of `side`'s items (but those in `skip`) each of the base's is: by the key it is paired by,
/// then, for one paired by a `src_key` the base has no item for, by its own. In order of appearance
/// among those as much alike.
fn pair_with_base(
    kind: &str,
    b: &[Item],
    side: &[Item],
    skip: &HashSet<usize>,
) -> Vec<Option<usize>> {
    let mut of_base: Vec<Option<usize>> = vec![None; b.len()];
    let mut left: Vec<usize> = (0..side.len()).filter(|i| !skip.contains(i)).collect();
    for by_own_key in [false, true] {
        for alike in CLOSEST_FIRST {
            left.retain(|&i| {
                let it = &side[i];
                let key = if by_own_key { &it.key } else { it.pair_key() };
                let hit = (0..b.len()).find(|&bi| {
                    of_base[bi].is_none() && b[bi].key == *key && alike(kind, &b[bi], it)
                });
                if let Some(bi) = hit {
                    of_base[bi] = Some(i);
                }
                hit.is_none()
            });
        }
    }
    of_base
}

/// Copy one attribute from `src` onto `dst`.
pub fn copy_attr(dst: &mut CardDetail, src: &CardDetail, attr: &str) {
    match attr {
        "value" => dst.value = src.value.clone(),
        "label" => dst.label = src.label.clone(),
        "from" => dst.from_date = src.from_date.clone(),
        "to" => dst.to_date = src.to_date.clone(),
        "current" => dst.is_current = src.is_current,
        a if a.starts_with("parts.") => {
            let key = &a["parts.".len()..];
            if dst.kind == "address" {
                let v = address_parts(src).get(key).cloned().unwrap_or_default();
                *dst = address_with(dst, key, &v);
            } else {
                let v = src
                    .parts
                    .as_ref()
                    .and_then(|p| p.get(key))
                    .and_then(Value::as_str)
                    .unwrap_or("")
                    .to_string();
                let mut obj = dst
                    .parts
                    .as_ref()
                    .and_then(Value::as_object)
                    .cloned()
                    .unwrap_or_default();
                if v.is_empty() {
                    obj.remove(key);
                } else {
                    obj.insert(key.to_string(), Value::String(v));
                }
                dst.parts = (!obj.is_empty()).then_some(Value::Object(obj));
            }
        }
        _ => {}
    }
}

fn item_json(d: &CardDetail) -> Value {
    serde_json::to_value(d).unwrap_or(Value::Null)
}

fn key_of_json(kind: &str, v: &Value) -> Option<String> {
    if kind == LABEL_KIND {
        return v.get("value").and_then(Value::as_str).map(fold_key);
    }
    let d: CardDetail = serde_json::from_value(v.clone()).ok()?;
    Some(value_key(kind, &d.value, d.parts.as_ref()))
}

// --- the engine --------------------------------------------------------------------------------------

struct Ctx<'a> {
    now: &'a str,
    apply: Vec<Apply>,
    send: Vec<Send>,
    /// The open conflicts handed in, `google` refreshed as the merge goes.
    carried: Vec<Conflict>,
    new: Vec<Conflict>,
    frozen_rows: Vec<usize>,
    /// Whether the kind being merged has two or more items on every side, so "primary" can differ.
    primary_ok: bool,
    /// The text of Google's birthday as written, when it holds one PM can't read as a day.
    g_written: Option<String>,
    /// PM's own rows (indexes into its details) that carry that same as-written text: the copy of
    /// Google's partial birthday a fill-in replaces.
    p_written_rows: Vec<usize>,
}

/// Merge `pm` and `google` against `base` (`None`: no base, as if both sides had added everything).
/// `open` are the conflicts stored for the source; `now` stamps new ones.
pub fn merge(
    base: Option<&Side<'_>>,
    pm: &Side<'_>,
    google: &Side<'_>,
    open: &[Conflict],
    now: &str,
) -> Outcome {
    let empty = Card::default();
    let no_base = Side {
        card: &empty,
        starred: false,
        src_keys: &[],
    };
    let base = base.unwrap_or(&no_base);
    let g_written = google
        .card
        .details
        .iter()
        .find(|d| is_as_written(d))
        .map(|d| d.value.clone());
    let p_written_rows = match &g_written {
        Some(w) => pm
            .card
            .details
            .iter()
            .enumerate()
            .filter(|(_, d)| is_as_written(d) && d.value == *w)
            .map(|(row, _)| row)
            .collect(),
        None => Vec::new(),
    };
    let mut ctx = Ctx {
        now,
        apply: Vec::new(),
        send: Vec::new(),
        carried: open.to_vec(),
        new: Vec::new(),
        frozen_rows: Vec::new(),
        primary_ok: false,
        g_written,
        p_written_rows,
    };

    for single in Single::ALL {
        merge_single(
            &mut ctx,
            single,
            single.get(base.card, base.starred),
            single.get(pm.card, pm.starred),
            single.get(google.card, google.starred),
        );
    }
    for kind in MAPPED_KINDS.iter().copied().chain([LABEL_KIND]) {
        merge_kind(
            &mut ctx,
            kind,
            &items_of(base, kind),
            &items_of(pm, kind),
            &items_of(google, kind),
        );
    }

    let mut conflicts = ctx.carried;
    conflicts.extend(ctx.new);
    ctx.frozen_rows.sort_unstable();
    ctx.frozen_rows.dedup();
    Outcome {
        apply: ctx.apply,
        send: ctx.send,
        conflicts,
        frozen_rows: ctx.frozen_rows,
        snapshot: google.card.clone(),
        snapshot_starred: google.starred,
    }
}

fn text_value(v: &Option<String>) -> Value {
    v.as_ref().map_or(Value::Null, |s| json!(s))
}

/// Whether PM's birthday `p` may be written over what Google holds as `written` (the birthday
/// PM can't read as a day, kept as the as-written detail): always when Google holds none, and
/// otherwise only when `p` is that year, or that year and month, with the rest filled in.
fn born_may_replace(p: Option<&str>, written: Option<&str>) -> bool {
    match (p, written) {
        (Some(p), Some(w)) => {
            let partial = !w.is_empty() && w.bytes().all(|c| c.is_ascii_digit() || c == b'-');
            partial && p.len() > w.len() && p.starts_with(w) && p.as_bytes()[w.len()] == b'-'
        }
        _ => true,
    }
}

fn merge_single(
    ctx: &mut Ctx<'_>,
    f: Single,
    b: Option<String>,
    p: Option<String>,
    g: Option<String>,
) {
    // An open conflict freezes the field: only its google value moves.
    if let Some(c) = ctx
        .carried
        .iter_mut()
        .find(|c| c.field == f.word() && c.item_key.is_none() && c.attribute.is_none())
    {
        c.google = text_value(&g);
        return;
    }
    if p == g {
        return;
    }
    if g == b {
        // Google holds a birthday PM can't read as a day (a year, or text). PM's date goes over it
        // only when it fills that in (1990 -> 1990-05-01); otherwise it would silently replace what
        // Google has, so it stays PM's and Google's is kept.
        if f == Single::BornOn && !born_may_replace(p.as_deref(), ctx.g_written.as_deref()) {
            return;
        }
        // The date fills the partial one in, so Google's reply will hold the date and no as-written
        // text. PM's copy of that text goes in the same merge: left, it would sit beside the date
        // for good (the next merge sees PM's row alone and keeps it as PM's own).
        if f == Single::BornOn && p.is_some() {
            let rows = std::mem::take(&mut ctx.p_written_rows);
            ctx.apply
                .extend(rows.into_iter().map(|row| Apply::RemoveItem { row }));
        }
        ctx.send.push(Send::Set(f, p));
    } else if p == b {
        ctx.apply.push(Apply::Set(f, g));
    } else {
        ctx.new.push(Conflict {
            field: f.word().to_string(),
            item_key: None,
            attribute: None,
            pm: text_value(&p),
            google: text_value(&g),
            seen_at: ctx.now.to_string(),
            unwritable: false,
        });
    }
}

#[allow(clippy::too_many_lines)] // one pass over one kind; split by phase in the comments
fn merge_kind(ctx: &mut Ctx<'_>, kind: &str, b: &[Item], p: &[Item], g: &[Item]) {
    // With a date only PM can hold among them, which comes first there says nothing of the others.
    let pm_only_date = p.iter().any(|it| date_google_lacks(&it.d, "value"));
    ctx.primary_ok = b.len() >= 2 && p.len() >= 2 && g.len() >= 2 && !pm_only_date;
    let mut skip_p: HashSet<usize> = HashSet::new();
    let mut skip_g: HashSet<usize> = HashSet::new();
    let mut skip_attr: HashSet<(String, String)> = HashSet::new();
    let mut repoint: Vec<usize> = Vec::new();

    // 1. What an open conflict holds is out of the merge.
    let open_here: Vec<usize> = (0..ctx.carried.len())
        .filter(|i| ctx.carried[*i].field == kind)
        .collect();
    for ci in &open_here {
        let (item_key, attribute) = {
            let c = &ctx.carried[*ci];
            (c.item_key.clone(), c.attribute.clone())
        };
        match (item_key, attribute) {
            (Some(k), None) => {
                if let Some(pi) = p
                    .iter()
                    .enumerate()
                    .position(|(i, it)| !skip_p.contains(&i) && it.pair_key() == k)
                {
                    skip_p.insert(pi);
                    ctx.frozen_rows.push(p[pi].row);
                }
                if let Some(gk) = key_of_json(kind, &ctx.carried[*ci].google) {
                    match g
                        .iter()
                        .enumerate()
                        .position(|(i, it)| !skip_g.contains(&i) && it.key == gk)
                    {
                        Some(gi) => {
                            skip_g.insert(gi);
                            ctx.carried[*ci].google = item_json(&g[gi].d);
                        }
                        None => repoint.push(*ci),
                    }
                }
            }
            (Some(k), Some(a)) => {
                skip_attr.insert((k, a));
            }
            _ => {}
        }
    }

    // 2. Pair each side's items with the base's.
    let p_of_base = pair_with_base(kind, b, p, &skip_p);
    let g_of_base = pair_with_base(kind, b, g, &skip_g);

    // 3. Items on both sides that the base never had: the same new item agrees.
    let new = |side: &[Item], paired: &[Option<usize>], skip: &HashSet<usize>| -> Vec<usize> {
        let new = (0..side.len()).filter(|i| !paired.contains(&Some(*i)) && !skip.contains(i));
        new.collect()
    };
    let mut p_lonely = new(p, &p_of_base, &skip_p);
    let mut g_new = new(g, &g_of_base, &skip_g);
    let mut agreed: Vec<(usize, usize)> = Vec::new();
    for alike in CLOSEST_FIRST {
        p_lonely.retain(|&pi| {
            let same = |gi: &usize| g[*gi].key == p[pi].key && alike(kind, &p[pi], &g[*gi]);
            let hit = g_new.iter().position(same);
            agreed.extend(hit.map(|at| (pi, g_new.remove(at))));
            hit.is_none()
        });
    }

    // Google's replacement for an item it lost is offered only when it is plainly one ([`edits_of`]):
    // the new Google items PM has no match for are, one for one, the lost items with their value edited.
    // Any item Google lost while PM still has it could be the one a new item replaces, edited or not,
    // so all of them count. Anything else stays in `g_new` and reaches PM as an ordinary addition, so an
    // unrelated new Google item is never held in a conflict (and, after "Keep PM's", never read as
    // something PM removed and sent back as a deletion).
    let mut replaced: Vec<Option<usize>> = vec![None; b.len()];
    {
        let of_pm = |gi: usize| p.iter().any(|x| x.key == g[gi].key);
        let new: Vec<usize> = g_new.iter().copied().filter(|gi| !of_pm(*gi)).collect();
        let same_there = |pi: usize| g_new.iter().any(|gi| g[*gi].key == p[pi].key);
        let gone = |bi: &usize| g_of_base[*bi].is_none();
        let lost: Vec<usize> = (0..b.len())
            .filter(|bi| gone(bi) && p_of_base[*bi].is_some_and(|pi| !same_there(pi)))
            .collect();
        // Of several, one could also be what became of an item PM has no longer, or is asking about.
        let certain =
            lost.len() < 2 || !(0..b.len()).any(|bi| gone(&bi) && p_of_base[bi].is_none());
        let was: Vec<&CardDetail> = lost.iter().map(|&bi| &b[bi].d).collect();
        let is: Vec<&CardDetail> = new.iter().map(|&gi| &g[gi].d).collect();
        let edits = edits_of(kind, &was, &is);
        if certain && lost.len() == new.len() && edits.iter().all(Option::is_some) {
            for (bi, at) in lost.iter().zip(edits) {
                replaced[*bi] = at.map(|at| new[at]);
            }
        }
    }

    // 4. Each base item: both sides still have it, one lost it, or both did.
    for (bi, bitem) in b.iter().enumerate() {
        match (p_of_base[bi], g_of_base[bi]) {
            (Some(pi), Some(gi)) => merge_attrs(
                ctx,
                kind,
                &bitem.key,
                Some(bitem),
                &p[pi],
                &g[gi],
                &skip_attr,
            ),
            (Some(pi), None) => {
                // Google lost it (removed, or its value changed so it no longer pairs). Both sides
                // may have changed it to the same new value: that is an agreement.
                if let Some(at) = g_new.iter().position(|gi| g[*gi].key == p[pi].key) {
                    let gi = g_new.remove(at);
                    merge_attrs(
                        ctx,
                        kind,
                        &bitem.key,
                        Some(bitem),
                        &p[pi],
                        &g[gi],
                        &skip_attr,
                    );
                } else {
                    let replacement = replaced[bi];
                    g_new.retain(|gi| Some(*gi) != replacement);
                    let edited = match replacement {
                        Some(_) => edited_in_pm(kind, &p[pi], bitem),
                        None => edited(kind, &p[pi], bitem),
                    };
                    if !edited {
                        // PM left it alone. Google edited its key (an address's street, an
                        // e-mail's text): that is the same row edited, so PM's row (its dates and
                        // everything Google has no place for) stays and takes Google's changes.
                        // Anything else is a removal, and a new item an addition.
                        match replacement {
                            Some(gi) => merge_attrs(
                                ctx,
                                kind,
                                &bitem.key,
                                Some(bitem),
                                &p[pi],
                                &g[gi],
                                &skip_attr,
                            ),
                            None => emit_remove_apply(ctx, kind, &p[pi]),
                        }
                        continue;
                    }
                    // PM edited what Google removed or replaced: ask.
                    ctx.frozen_rows.push(p[pi].row);
                    ctx.new.push(Conflict {
                        field: kind.to_string(),
                        item_key: Some(bitem.key.clone()),
                        attribute: None,
                        pm: item_json(&p[pi].d),
                        google: replacement.map_or(Value::Null, |gi| item_json(&g[gi].d)),
                        seen_at: ctx.now.to_string(),
                        unwritable: false,
                    });
                }
            }
            (None, Some(gi)) => {
                // PM lost it. What Google can't hold (the birthday as written) was never PM's to
                // remove from Google: PM's deletion stays PM's, with nothing sent or asked.
                if g[gi].receive_only {
                } else if !edited(kind, &g[gi], bitem) {
                    emit_remove_send(ctx, kind, &g[gi]);
                } else {
                    ctx.new.push(Conflict {
                        field: kind.to_string(),
                        item_key: Some(bitem.key.clone()),
                        attribute: None,
                        pm: Value::Null,
                        google: item_json(&g[gi].d),
                        seen_at: ctx.now.to_string(),
                        unwritable: false,
                    });
                }
            }
            (None, None) => {}
        }
    }

    // 5. An open conflict whose Google item went away looks for what Google put there instead.
    // Same rule as step 4: only a lone new item that is the old Google item with its value edited.
    // Rivals: the other open conflicts looking for a replacement, and any base item Google lost
    // that PM still holds (it may be the one the new item replaces).
    let rivals = repoint.len()
        + (0..b.len())
            .filter(|j| g_of_base[*j].is_none() && p_of_base[*j].is_some())
            .count();
    for ci in repoint {
        let old: Option<CardDetail> = serde_json::from_value(ctx.carried[ci].google.clone()).ok();
        let unmatched: Vec<usize> = g_new
            .iter()
            .copied()
            .filter(|gi| !p.iter().any(|x| x.key == g[*gi].key))
            .collect();
        match (unmatched.as_slice(), old) {
            ([only], Some(old)) if rivals == 1 && value_edit_of(kind, &old, &g[*only].d) => {
                let only = *only;
                g_new.retain(|gi| *gi != only);
                ctx.carried[ci].google = item_json(&g[only].d);
            }
            _ => ctx.carried[ci].google = Value::Null,
        }
    }

    // 6. The same new item on both sides: agree, attribute by attribute against an empty base.
    for (pi, gi) in agreed {
        merge_attrs(ctx, kind, &p[pi].key, None, &p[pi], &g[gi], &skip_attr);
    }
    // 7. What only PM added is sent; what only Google added is applied.
    for pi in p_lonely {
        emit_add_send(ctx, kind, &p[pi]);
    }
    for gi in g_new {
        emit_add_apply(ctx, kind, &g[gi]);
    }

    // 8. An open attribute conflict follows Google's current value.
    for ci in open_here {
        let (key, attr) = {
            let c = &ctx.carried[ci];
            match (&c.item_key, &c.attribute) {
                (Some(k), Some(a)) => (k.clone(), a.clone()),
                _ => continue,
            }
        };
        if let Some(it) = g.iter().find(|it| it.key == key) {
            let m = attrs_of(kind, it);
            ctx.carried[ci].google = json!(attr_text(&m, &attr));
        }
    }
}

fn merge_attrs(
    ctx: &mut Ctx<'_>,
    kind: &str,
    key: &str,
    b: Option<&Item>,
    p: &Item,
    g: &Item,
    skip_attr: &HashSet<(String, String)>,
) {
    let bm = b.map(|b| attrs_of(kind, b)).unwrap_or_default();
    let pm = attrs_of(kind, p);
    let gm = attrs_of(kind, g);
    let names: BTreeSet<&String> = pm.keys().chain(gm.keys()).chain(bm.keys()).collect();
    let mut apply_attrs: Vec<String> = Vec::new();
    let mut send_attrs: Vec<String> = Vec::new();
    for a in names {
        // A pair neither side had before has no base to say who moved the primary flag, and a kind
        // with a lone item on some side has no choice to make: the item is the primary by being
        // alone, so a removal that leaves one must not read as the survivor being promoted.
        if a == "primary" && (b.is_none() || !ctx.primary_ok) {
            continue;
        }
        if skip_attr.contains(&(key.to_string(), a.clone())) {
            continue;
        }
        let (bv, pv, gv) = (attr_text(&bm, a), attr_text(&pm, a), attr_text(&gm, a));
        if says_the_same(kind, a, &pv, &gv) {
            continue;
        }
        if says_the_same(kind, a, &gv, &bv) {
            send_attrs.push(a.clone());
        } else if says_the_same(kind, a, &pv, &bv) {
            apply_attrs.push(a.clone());
        } else if a == "value" && p.key == g.key {
            // The same item written two ways ("(555) 0101" and "555-0101", or an e-mail in another
            // case): the key already says they agree, so there is nothing to ask.
            continue;
        } else {
            ctx.new.push(Conflict {
                field: kind.to_string(),
                item_key: Some(key.to_string()),
                attribute: Some(a.clone()),
                pm: json!(pv),
                google: json!(gv),
                seen_at: ctx.now.to_string(),
                unwritable: false,
            });
        }
    }
    if !apply_attrs.is_empty() {
        let mut to = p.d.clone();
        for a in &apply_attrs {
            copy_attr(&mut to, &g.d, a);
        }
        ctx.apply.push(Apply::EditItem {
            row: p.row,
            attrs: apply_attrs,
            to,
            primary: g.primary,
        });
    }
    // What Google can't hold is never edited there; PM keeps its own text.
    if !send_attrs.is_empty() && !g.receive_only {
        ctx.send.push(Send::EditItem {
            row: p.row,
            kind: kind.to_string(),
            google_key: g.key.clone(),
            nth: g.nth,
            attrs: send_attrs,
            to: p.d.clone(),
            primary: p.primary,
        });
    }
}

fn emit_add_apply(ctx: &mut Ctx<'_>, kind: &str, g: &Item) {
    if kind == LABEL_KIND {
        ctx.apply.push(Apply::AddLabel(g.d.value.clone()));
    } else {
        ctx.apply.push(Apply::AddItem {
            detail: g.d.clone(),
            primary: g.primary,
        });
    }
}

fn emit_remove_apply(ctx: &mut Ctx<'_>, kind: &str, p: &Item) {
    if kind == LABEL_KIND {
        ctx.apply.push(Apply::RemoveLabel(p.d.value.clone()));
    } else {
        ctx.apply.push(Apply::RemoveItem { row: p.row });
    }
}

fn emit_add_send(ctx: &mut Ctx<'_>, kind: &str, p: &Item) {
    if kind == LABEL_KIND {
        ctx.send.push(Send::AddLabel(p.d.value.clone()));
    } else if p.receive_only {
        // The birthday as written has no place in Google: it stays PM's.
    } else {
        ctx.send.push(Send::AddItem {
            row: p.row,
            detail: p.d.clone(),
            primary: p.primary,
        });
    }
}

fn emit_remove_send(ctx: &mut Ctx<'_>, kind: &str, g: &Item) {
    if kind == LABEL_KIND {
        ctx.send.push(Send::RemoveLabel(g.d.value.clone()));
    } else {
        ctx.send.push(Send::RemoveItem {
            kind: kind.to_string(),
            google_key: g.key.clone(),
            nth: g.nth,
        });
    }
}

#[cfg(test)]
#[path = "merge_tests.rs"]
mod tests;
