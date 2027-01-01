// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

//! What PM may remember about the person, on its way to their yes (#1713): a draft that a model read out of a chat,
//! a line in the Focus box or another AI's memory becomes a [`Change`] here. It is asked about, kept, logged and
//! undone by [`super::changes`] like any other change.

use rusqlite::Connection;

use crate::entities;
use crate::error::Result;
use crate::preferences::{self, DraftPreference};

use super::changes::{self, Change, Draft, From, Now, Origin};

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
        (None, _) => Some(Change::AddMemory {
            value: draft.value.trim().to_owned(),
            project: entity
                .map(|id| entities::canonical_name(conn, id))
                .transpose()?,
            condition: condition.map(str::to_owned),
            ends_on: draft.ends_on.clone(),
        }),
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

pub fn plain(change: Change) -> Draft {
    Draft {
        change,
        reason: String::new(),
        based_on: Vec::new(),
    }
}

/// What PM keeps of the person and what waits for their yes, in words, for a model that is not to say it again.
pub fn known_values(conn: &Connection) -> Result<Vec<String>> {
    let mut known = preferences::all_preference_values(conn)?;
    known.extend(waiting(conn)?.into_iter().map(|(value, _)| value));
    Ok(known)
}

/// What new things to remember wait, each with when it applies.
fn waiting(conn: &Connection) -> Result<Vec<(String, Option<String>)>> {
    let each = changes::waiting(conn)?.into_iter();
    Ok(each
        .filter_map(|entry| match entry.change {
            Change::AddMemory {
                value, condition, ..
            } => Some((value, condition)),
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
