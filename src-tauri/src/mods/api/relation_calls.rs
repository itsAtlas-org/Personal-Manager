// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

//! Who is related to whom in the address book, for a map of Atlas's own (#1406, API 1.14):
//! `people.relations` and `ui.openContact`. The shapes are promised in `src/kit/relationData.ts`.
//!
//! **This file and `place_calls.rs` are the only ones of the mod API that may name the address book**, each
//! the one read that is written for it: here `people/relations_for_mods.rs`
//! (`scripts/check-contacts-write-fence.mjs`, rules 4 and 9; INVARIANTS.md I-40). A mod that may ask can
//! hold no other permission but its storage and its tab (`package::BESIDE_PEOPLE_RELATIONS`), and nothing
//! here can reach the network.
//!
//! No refusal here repeats a word of an argument or of the address book, and nothing is logged.

use serde::Deserialize;
use serde_json::{json, Value};

use super::handlers::within_call_timeout;
use super::{blocking, recheck, still_current, Authorised, Host, ModError, Reply};
use crate::people::relations_for_mods::Cursor;
use crate::people::relations_for_mods::To;

#[derive(Default, Deserialize)]
#[serde(deny_unknown_fields)]
struct RelationsArgs {
    #[serde(default)]
    cursor: Option<String>,
}

/// Where to go on from: `None` for the beginning.
fn read_cursor(args: &Value) -> Result<Option<Cursor>, ModError> {
    let refused = || {
        ModError::bad_args("Ask with the cursor of the page before it, or with nothing at first.")
    };
    if args.is_null() {
        return Ok(None);
    }
    // Serde's own words would repeat what was sent.
    let RelationsArgs { cursor } = Some(args)
        .filter(|args| args.is_object())
        .and_then(|args| RelationsArgs::deserialize(args).ok())
        .ok_or_else(refused)?;
    cursor
        .map(|text| Cursor::read(&text).ok_or_else(refused))
        .transpose()
}

/// `people.relations({cursor?})`: one page of the people who have a relation or are one.
pub(super) async fn relations<H: Host>(
    host: &H,
    auth: &Authorised,
    args: &Value,
) -> Result<Reply, ModError> {
    let after = read_cursor(args)?;
    let work = {
        let (host, auth) = (host.clone(), auth.clone());
        blocking(move || {
            #[cfg(test)]
            host.at(super::Point::BeforeData);
            let page = {
                let conn = host.store().conn().map_err(|_| ModError::locked())?;
                recheck(&host, &conn, &auth)?;
                crate::people::relations_for_mods::relations(&conn, after.as_ref())
                    .map_err(|_| ModError::internal("the relations couldn't be read"))?
            };
            let people = page.people.into_iter().map(|p| {
                let relations = p.relations.into_iter().map(|r| {
                    let (person, name) = match r.to {
                        To::Person(uid) => (Some(uid), None),
                        To::Name(name) => (None, Some(name)),
                    };
                    json!({ "word": r.word, "person": person, "name": name })
                });
                json!({
                    "person": p.person,
                    "name": p.name,
                    "me": p.is_me,
                    "toYou": p.to_you,
                    "labels": p.labels,
                    "relations": relations.collect::<Vec<Value>>(),
                })
            });
            Ok(json!({
                "people": people.collect::<Vec<Value>>(),
                "next": page.next.as_ref().map(Cursor::text),
                "others": page.others,
            }))
        })
    };
    let page = within_call_timeout(work).await?;
    still_current(host, auth)?;
    Ok(Reply::value(page))
}
