// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

//! What PM may remember about the person, on its way to being kept (INVARIANTS.md I-61): a draft that a model read
//! out of a chat, a line in the Focus box or another AI's memory becomes a [`Change`] here. It is asked about,
//! kept, logged and undone by [`super::changes`] like any other change. What goes against something PM keeps takes
//! its place ([`super::against`]), and always asks. Only what the person typed in the Focus box is kept without
//! asking ([`said_in_focus`]), and shown as saved.

use rusqlite::Connection;

use crate::entities;
use crate::error::Result;
use crate::preferences::{self, DraftPreference};

use super::changes::{self, Change, Draft, From, Memory, Now, Origin, Outcome, Proposed};
use super::Small;
use crate::people::for_assistant::about_whom;
use crate::people::for_assistant::About;

/// What `draft` would change of what PM keeps; `None` where that says it already.
///
/// A project it names that isn't there is left out: PM makes none from a name in a text. One said again with another
/// end changes the end of the one PM keeps, and without an end it changes nothing.
pub fn change_for(conn: &Connection, draft: &DraftPreference) -> Result<Option<Change>> {
    let named = draft.project_name.as_deref().unwrap_or_default();
    let entity = match draft.scope == preferences::SCOPE_PROJECT {
        true => entities::resolve_project(conn, named, false)?,
        false => None,
    };
    let condition = draft.condition.as_deref().map(str::trim);
    let condition = condition.filter(|c| !c.is_empty());
    let scope = match entity {
        Some(_) => preferences::SCOPE_PROJECT,
        None if condition.is_some() => preferences::SCOPE_CONTEXT,
        None => preferences::SCOPE_GLOBAL,
    };
    let kept = preferences::live_twins(conn, scope, entity, condition, &draft.value)?;
    Ok(match (kept.first(), &draft.ends_on) {
        (None, _) => {
            let (person, which) = match about_whom(conn, &draft.value)? {
                About::Nobody => (None, Vec::new()),
                About::One(id) => (Some(id), Vec::new()),
                About::Which(ids) => (None, ids),
            };
            Some(Change::AddMemory(Memory {
                value: draft.value.trim().to_owned(),
                project: entity
                    .map(|id| entities::canonical_name(conn, id))
                    .transpose()?,
                condition: condition.map(str::to_owned),
                what: draft.kind.clone(),
                person,
                which,
                ends_on: draft.ends_on.clone(),
                ..Memory::default()
            }))
        }
        (Some(twin), Some(end)) if twin.ends_on.as_ref() != Some(end) => Some(Change::EditMemory {
            id: twin.id,
            value: None,
            ends_on: Some(end.clone()),
        }),
        _ => None,
    })
}

/// [`change_for`] each, as drafts with nothing to add: what they are is said by where they come from.
pub fn drafts(conn: &Connection, found: &[DraftPreference]) -> Result<Vec<Draft>> {
    let mut drafts = Vec::new();
    for draft in found {
        drafts.extend(change_for(conn, draft)?.map(plain));
    }
    Ok(drafts)
}

/// Where a chat said it: the chat, and the message with it where that is known.
#[derive(Clone, Copy)]
pub struct Said {
    pub chat: i64,
    pub message: Option<i64>,
}

/// `change`, in the place of what PM keeps as `old`, and with where it was said.
pub fn placed(change: Change, old: Option<i64>, said: Option<Said>) -> Change {
    let Change::AddMemory(mut by) = change else {
        return change;
    };
    if let Some(said) = said {
        (by.chat, by.message) = (Some(said.chat), said.message);
    }
    match old {
        Some(id) => Change::ReplaceMemory { id, by },
        None => Change::AddMemory(by),
    }
}

/// Keep what the person said of themselves in the Focus box, or ask about it. `old` is what it goes against, where
/// that could be looked up. Something new is kept at once, in their own words: where the model put it in others,
/// their whole line is. It asks where something PM keeps would change, where PM can't tell whom it is about, and
/// `aloud`, as what was heard isn't sure to be what was said.
pub fn said_in_focus(
    conn: &Connection,
    line: &str,
    draft: &DraftPreference,
    old: Result<Option<i64>>,
    aloud: bool,
    now: &Now,
) -> Result<Proposed> {
    let change = change_for(conn, draft)?;
    let looked = old.is_ok();
    let change = change.map(|change| match placed(change, old.ok().flatten(), None) {
        Change::AddMemory(m) if !Change::AddMemory(m.clone()).in_the_words_of(line) => {
            Change::AddMemory(Memory {
                value: line.trim().to_owned(),
                condition: None,
                ..m
            })
        }
        other => other,
    });
    let at_once =
        looked && !aloud && matches!(&change, Some(Change::AddMemory(m)) if m.which.is_empty());
    let drafts = change.map(plain).into_iter().collect();
    let origin = Origin::of(From::Focus);
    let mut proposed = changes::propose(conn, origin, line, drafts, Small::Ask, now, None)?;
    let ids: Vec<i64> = proposed.entries.iter().map(|e| e.id).collect();
    if at_once && !ids.is_empty() {
        let (outcomes, _) = changes::decide(conn, &ids, true, false, now)?;
        if matches!(outcomes[..], [Outcome::Done { .. }]) {
            proposed.entries = changes::entries(conn, &ids)?;
        }
    }
    Ok(proposed)
}

pub fn plain(change: Change) -> Draft {
    Draft {
        change,
        reason: String::new(),
        based_on: Vec::new(),
    }
}

/// Delete what PM remembers as `id`, and what the log and the waiting list say of it.
pub fn delete(tx: &Connection, id: i64) -> Result<()> {
    changes::forget_memory(tx, id)?;
    preferences::delete_preference(tx, id)
}

/// How many things PM remembers or asks about were said in this chat.
pub fn from_chat(conn: &Connection, chat: i64) -> Result<usize> {
    Ok(preferences::from_chat(conn, chat)?.len() + changes::asked_in_chat(conn, chat)?.len())
}

/// Delete those, as the person wants them gone with the chat.
pub fn delete_from_chat(tx: &Connection, chat: i64) -> Result<()> {
    for id in preferences::from_chat(tx, chat)? {
        delete(tx, id)?;
    }
    changes::withdraw(tx, &changes::asked_in_chat(tx, chat)?)
}

/// What PM keeps of the person and what waits for their yes, in words, for a model that is not to say it again.
pub fn known_values(conn: &Connection) -> Result<Vec<String>> {
    let mut known = preferences::all_preference_values(conn)?;
    known.extend(waiting(conn)?.into_iter().map(|(value, _)| value));
    Ok(known)
}

/// What PM holds to now, and what waits for their yes, in words.
pub fn held_values(conn: &Connection) -> Result<Vec<String>> {
    let held = preferences::held_now(conn)?.into_iter().map(|p| p.value);
    let waits = waiting(conn)?.into_iter().map(|(value, _)| value);
    Ok(held.chain(waits).collect())
}

/// What new things to remember wait, each with when it applies.
fn waiting(conn: &Connection) -> Result<Vec<(String, Option<String>)>> {
    let each = changes::waiting(conn)?.into_iter();
    Ok(each
        .filter_map(|entry| match entry.change {
            Change::AddMemory(m) | Change::ReplaceMemory { by: m, .. } => {
                Some((m.value, m.condition))
            }
            _ => None,
        })
        .collect())
}

/// Of `found`, what PM doesn't keep, doesn't wait, and isn't in there twice, however it is worded. For another AI's
/// memory, which a second reading words differently. Like [`preferences::near_duplicate_exists`], something said of
/// another situation is something else.
pub fn new_ones(conn: &Connection, found: Vec<DraftPreference>) -> Result<Vec<DraftPreference>> {
    let plain = |c: &Option<String>| c.as_deref().unwrap_or_default().trim().to_lowercase();
    let mut known = waiting(conn)?;
    let mut new = Vec::new();
    for draft in found {
        let condition = draft.condition.as_deref();
        let (scope, value) = (&draft.scope, &draft.value);
        let waits = known.iter().any(|(v, c)| {
            plain(c) == plain(&draft.condition) && preferences::near_duplicate(v, value)
        });
        if !waits && !preferences::near_duplicate_exists(conn, scope, None, condition, value)? {
            known.push((draft.value.clone(), draft.condition.clone()));
            new.push(draft);
        }
    }
    Ok(new)
}

/// Before #1713 what waited for a yes was a row of `preferences`. Ask about it like about anything new. At every
/// opening of a store: where there is none left it is one look at a small table, and what there is no room for
/// stays there, unused, for a later one.
pub fn move_waiting(conn: &Connection) -> Result<()> {
    let zone = crate::commands::resolve_zone(conn);
    let now = Now {
        today: crate::clock::today_sql_in(zone),
        zone,
    };
    for (source, from) in [
        (preferences::SOURCE_CHAT, From::Chat),
        (preferences::SOURCE_IMPORTED, From::Import),
        (preferences::SOURCE_INFERRED, From::Profile),
    ] {
        let room = changes::MOST.saturating_sub(changes::waiting_from(conn, from)?);
        let rows = preferences::unanswered(conn, source, room)?;
        if rows.is_empty() {
            continue;
        }
        let ids: Vec<i64> = rows.iter().map(|p| p.id).collect();
        let found: Vec<_> = rows.into_iter().map(DraftPreference::from).collect();
        let drafts = drafts(conn, &found)?;
        changes::suggest(conn, Origin::of(from), drafts, &now, None, |tx| {
            ids.iter()
                .try_for_each(|id| preferences::delete_preference(tx, *id))
        })?;
    }
    Ok(())
}

#[cfg(test)]
#[path = "memories_tests.rs"]
mod tests;
