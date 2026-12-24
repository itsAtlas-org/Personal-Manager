// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

//! What PM sends to iCloud for one person, built without sending it: the text of a changed card
//! ([`update_with`]), the name and text of a new one ([`new_card`]), and whether a change is one iCloud
//! could take at all ([`could_send`]).
//!
//! Lists aren't here. An iCloud list is a card of its own that names its members, so a person's card
//! says nothing of the lists they are in, and a label PM puts on or takes off changes no person's card.
//!
//! Pure, like [`super::patch`], which does the editing.

use crate::people::card::{Card, CardDetail};
use crate::people::fold::{fold_key, value_key};
use crate::people::vcard::parse_vcf;
use crate::people_google::merge::{Send, Single};

use super::patch::{as_apple_holds, blank_card, has_place, holds, takes_order, Cant, Editor};

/// A card with PM's changes made on it.
#[derive(Default)]
pub struct Planned {
    /// The text to send, or `None` when nothing of the card changes.
    pub text: Option<String>,
    /// What PM and iCloud agree on once that text is there, when it isn't the text itself
    /// ([`Editor::agreed`]).
    pub agreed: Option<String>,
    /// The changes that text makes, by their place in what was asked.
    pub made: Vec<usize>,
    /// Those that can't be made without losing something of the card: the user decides about each.
    pub asked: Vec<usize>,
}

/// What PM knows of the person besides the changes.
#[derive(Default)]
pub struct Known {
    /// PM's name for them.
    pub shown: String,
    /// What PM called them before the user renamed them.
    pub former: Vec<String>,
    /// Which changes, by their place, the user has said stay in PM only (it may be shorter than them).
    pub kept: Vec<bool>,
}

impl Known {
    fn keeps(&self, at: usize) -> bool {
        self.kept.get(at) == Some(&true)
    }
}

/// [`update_with`] nothing known.
#[cfg(test)]
pub fn update(fresh: &str, changes: &[Send]) -> Planned {
    update_with(fresh, changes, &Known::default())
}

/// The changes to plan with, of all that PM owes a card holding `held`: those iCloud could take, and
/// the end of a job another is taking the place of, which says nothing to iCloud on its own.
/// `known.kept` is by place in `changes`, and comes back by place in what is returned.
pub fn going(held: &[CardDetail], changes: Vec<Send>, mut known: Known) -> (Vec<Send>, Known) {
    let ended = job_replaced(held, &changes, &known).map_or(Vec::new(), |job| job.ended);
    let goes: Vec<bool> = (0..changes.len())
        .map(|at| could_send(&changes[at]) || ended.contains(&at))
        .collect();
    known.kept = (0..changes.len())
        .filter(|&at| goes[at])
        .map(|at| known.keeps(at))
        .collect();
    let changes = changes.into_iter().zip(goes);
    let changes = changes.filter_map(|(change, goes)| goes.then_some(change));
    (changes.collect(), known)
}

/// Make `changes` on the card `fresh`, as PM has just read it. A change iCloud has no place for is left
/// out and stays PM's, as is one the user has said stays there.
pub fn update_with(fresh: &str, changes: &[Send], known: &Known) -> Planned {
    let Some(mut card) = Editor::open(fresh) else {
        // A card PM doesn't edit: everything iCloud could take is a question.
        return ask_all(changes, known);
    };
    let held = parse_vcf(fresh.as_bytes()).cards;
    let held = held.first().map_or(&[][..], |c| &c.details);
    let job = job_replaced(held, changes, known);
    let (mut made, mut asked) = (Vec::new(), Vec::new());
    for (at, change) in changes.iter().enumerate() {
        if known.keeps(at) {
            continue;
        }
        let done = match (&job, change) {
            // The job that ended makes way for the other: it is told of below.
            (Some(job), _) if job.ended.contains(&at) => continue,
            (Some(job), Send::AddItem { detail, .. }) if job.added == at => card
                .replace_job(&job.old, &as_apple_holds(detail))
                .or_else(|cant| match cant {
                    Cant::NoPlace => make(&mut card, change),
                    Cant::Lossy => Err(cant),
                }),
            _ => make(&mut card, change),
        };
        match done {
            Ok(()) => made.push(at),
            Err(Cant::Lossy) => asked.push(at),
            Err(Cant::NoPlace) => {}
        }
    }
    // With the other job on the card, the end of the old one has been made too.
    if let Some(job) = job.filter(|job| made.contains(&job.added)) {
        made.extend(job.ended);
        made.sort_unstable();
    }
    // A name that can't be written is left as it is.
    let _ = card.finish_name(&known.shown, &known.former);
    let text = card.text();
    let text = (text != fresh).then_some(text);
    Planned {
        agreed: text.as_ref().and_then(|_| card.agreed()),
        text,
        made,
        asked,
    }
}

/// Every change iCloud could take, as a question, and nothing written: a card PM won't edit.
pub fn ask_all(changes: &[Send], known: &Known) -> Planned {
    let asked = (0..changes.len()).filter(|&i| !known.keeps(i) && could_send(&changes[i]));
    Planned {
        asked: asked.collect(),
        ..Planned::default()
    }
}

/// A job of the card's that has ended in PM, with exactly one current one to take its place.
struct JobReplaced {
    /// The key of the card's job.
    old: String,
    /// The changes that say it ended.
    ended: Vec<usize>,
    /// The change that adds the current one.
    added: usize,
}

fn job_replaced(held: &[CardDetail], changes: &[Send], known: &Known) -> Option<JobReplaced> {
    let mut jobs = held.iter().filter(|d| d.kind == "work");
    let (job, None) = (jobs.next()?, jobs.next()) else {
        return None;
    };
    let old = value_key("work", &job.value, job.parts.as_ref());
    let live = |at: &usize| !known.keeps(*at);
    let ended: Vec<usize> = (0..changes.len())
        .filter(live)
        .filter(|&at| {
            matches!(&changes[at], Send::EditItem { kind, google_key, to, .. }
                if kind == "work" && *google_key == old && (to.to_date.is_some() || !to.is_current))
        })
        .collect();
    let mut current = (0..changes.len()).filter(live).filter(|&at| {
        matches!(&changes[at], Send::AddItem { detail, .. }
            if detail.kind == "work" && detail.is_current && holds(detail))
    });
    match (ended.is_empty(), current.next(), current.next()) {
        (false, Some(added), None) => Some(JobReplaced { old, ended, added }),
        _ => None,
    }
}

fn make(card: &mut Editor, change: &Send) -> Result<(), Cant> {
    match change {
        Send::AddItem {
            row,
            detail,
            primary,
        } => card.make(&Send::AddItem {
            row: *row,
            detail: as_apple_holds(detail),
            primary: *primary,
        }),
        other => card.make(other),
    }
}

/// Whether iCloud could take this change, as far as that can be told without the card. What it says of
/// a change it lets through is settled by [`update_with`].
pub fn could_send(change: &Send) -> bool {
    match change {
        Send::Set(field, _) => *field != Single::Starred,
        Send::AddItem { detail, .. } => holds(detail),
        Send::RemoveItem { kind, .. } => has_place(kind, "value"),
        Send::EditItem {
            kind,
            attrs,
            primary,
            ..
        } => attrs
            .iter()
            .any(|a| has_place(kind, a) || (a == "primary" && *primary && takes_order(kind))),
        Send::AddLabel(_) | Send::RemoveLabel(_) => false,
    }
}

/// Whether any of `changes`, or a rename, would reach a card that says what `held` does: for telling
/// the user how many contacts wait, with nothing read from Apple.
pub fn would_change(held: &Card, changes: &[Send], known: &Known) -> bool {
    would_rename(held, known) || would_reach(held, changes, known).contains(&true)
}

/// Whether PM's name for someone would take the place of the one a card with no name parts has
/// ([`Editor::finish_name`]).
pub fn would_rename(held: &Card, known: &Known) -> bool {
    let nameless = [
        &held.given_name,
        &held.middle_name,
        &held.family_name,
        &held.name_prefix,
        &held.name_suffix,
    ]
    .iter()
    .all(|part| part.is_empty());
    let called = fold_key(&held.display_name);
    nameless
        && !known.shown.is_empty()
        && known.shown != held.display_name
        && known.former.iter().any(|name| fold_key(name) == called)
}

/// Which of `changes`, by place, would reach a card that says what `held` does. (iCloud keeps one
/// company and one nickname, so one more of either goes nowhere unless the one it has goes.)
pub fn would_reach(held: &Card, changes: &[Send], known: &Known) -> Vec<bool> {
    let job = job_replaced(&held.details, changes, known);
    let reaches = changes.iter().enumerate().map(|(at, change)| {
        let taken = match change {
            Send::AddItem { detail, .. } if matches!(detail.kind.as_str(), "work" | "nickname") => {
                let has_one = held.details.iter().any(|d| d.kind == detail.kind);
                let makes_way =
                    |c: &Send| matches!(c, Send::RemoveItem { kind, .. } if *kind == detail.kind);
                let replaces = job.as_ref().is_some_and(|job| job.added == at);
                has_one && !replaces && !changes.iter().any(makes_way)
            }
            _ => false,
        };
        !known.keeps(at) && could_send(change) && !taken
    });
    reaches.collect()
}

/// A card PM makes for a person.
pub struct NewCard {
    /// Its name in the address book: the person's own id, so a create whose answer was lost is found
    /// by asking for it. A one-way door: cards already in people's iCloud are named so.
    pub name: String,
    pub text: String,
    /// Something of the person couldn't be written: it is owed once the card is there, when the
    /// user is asked about it.
    pub left_out: bool,
}

/// The name of the card PM makes for the person with this id, or `None` for an id that can't be one.
pub fn card_name(ident: &str) -> Option<String> {
    let plain = |b: u8| b.is_ascii_alphanumeric() || b == b'-';
    let fits = (1..=64).contains(&ident.len()) && ident.bytes().all(plain);
    fits.then(|| format!("{ident}.vcf"))
}

/// The card for a person who isn't in iCloud yet: what iCloud has a place for, and nothing PM keeps to
/// itself (where you met them, where they are now, their labels).
pub fn new_card(ident: &str, person: &Card) -> Option<NewCard> {
    let name = card_name(ident)?;
    let mut card = Editor::open(&blank_card(ident, person))?;
    let mut left_out = false;
    let mut put = |change: Send| left_out |= make(&mut card, &change) == Err(Cant::Lossy);
    if person.born_on.is_some() {
        put(Send::Set(Single::BornOn, person.born_on.clone()));
    }
    if !person.notes.is_empty() {
        put(Send::Set(Single::Notes, Some(person.notes.clone())));
    }
    // Of several jobs iCloud gets one, the first they still have.
    let mut details: Vec<&CardDetail> = person.details.iter().collect();
    details.sort_by_key(|d| d.kind == "work" && !d.is_current);
    for (row, detail) in details.into_iter().enumerate() {
        put(Send::AddItem {
            row,
            detail: detail.clone(),
            primary: false,
        });
    }
    Some(NewCard {
        name,
        text: card.text(),
        left_out,
    })
}

#[cfg(test)]
#[path = "plan_tests.rs"]
mod tests;
