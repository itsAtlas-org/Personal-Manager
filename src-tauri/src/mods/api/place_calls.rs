// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

//! Where the people in the address book are, for a map of Atlas's own (#1269, API 1.3): `people.places`,
//! `people.done` and `ui.openPerson`, and the event that says which of their places the person asked to see
//! (`map.showPlace`, API 1.4). The shapes are promised in `src/kit/mapData.ts` and held to
//! `tests/map-data-fixtures.json` on both sides.
//!
//! **This is one of the two files of the mod API that may name the address book** (the other is
//! `relation_calls.rs`), and only the one read in `people/for_mods.rs` (`scripts/check-contacts-write-fence.mjs`, rules 4 and 9; INVARIANTS.md I-40). It has
//! both a person's address and the lists that say where one is, so it has no way to the network: the lists
//! are looked in through `map_data::geo`, on this computer.
//!
//! **`people.places`, step by step:**
//! 1. The page is marked as one that shows people, before anything of them is read. From then on its squares
//!    are streamed to town level only, unless the person said otherwise (`map_calls`), until it says that it
//!    shows nobody any more ([`done`]): which street is looked at would say where somebody lives. The mark
//!    goes on however the call ends.
//! 2. Under the store's guard, and after the call is checked again under it, the mark is written down for the
//!    next time the mod's page is opened ([`people_mark`]). Where it can't be, nobody is read.
//!    Then the people are.
//! 3. The guard is dropped, and each address is looked up in the lists that are here. Where it is stays in
//!    the answer: nothing keeps it.
//!
//! No refusal here repeats a word of an argument or of the address book, and nothing is logged.

use serde::Deserialize;
use serde_json::{json, Value};

use super::events::{emit_with, Emitted, MAP_SHOW_PLACE};
use super::handlers::{no_args, within_call_timeout};
use super::{
    blocking, events, people_mark, recheck, still_current, Authorised, Host, ModError, PageAction,
    Reply,
};
use crate::mods::runtime::Audience;
use crate::people::for_mods::Cursor;

#[derive(Default, Deserialize)]
#[serde(deny_unknown_fields)]
struct PlacesArgs {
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
    let PlacesArgs { cursor } = Some(args)
        .filter(|args| args.is_object())
        .and_then(|args| PlacesArgs::deserialize(args).ok())
        .ok_or_else(refused)?;
    cursor
        .map(|text| Cursor::read(&text).ok_or_else(refused))
        .transpose()
}

/// Mark the call's page as one that shows people, or as one that doesn't any more, and tell the frames when
/// how near PM streams to it changes with that: the status it read before is out of date then.
pub(super) fn note<H: Host>(
    host: &H,
    auth: &Authorised,
    shows_people: bool,
) -> Result<(), ModError> {
    let changed = host
        .runtime()
        .note_shows_people(&auth.ticket, shows_people)
        .map_err(|_| ModError::session_ended())?;
    if changed && !*host.map().streets().borrow() {
        events::map_changed(host);
    }
    Ok(())
}

/// `people.done()`: the page shows nobody any more, so PM may stream it streets again, now and when it is
/// opened again. The kept mark goes first, so that a page told "done" is never the only one that knows.
pub(super) async fn done<H: Host>(
    host: &H,
    auth: &Authorised,
    args: &Value,
) -> Result<Reply, ModError> {
    no_args(args)?;
    let work = {
        let (host, auth) = (host.clone(), auth.clone());
        blocking(move || {
            #[cfg(test)]
            host.at(super::Point::BeforeData);
            let conn = host.store().conn().map_err(|_| ModError::locked())?;
            recheck(&host, &conn, &auth)?;
            people_mark::drop_it(&conn, &auth.ticket.mod_id)
                .map_err(|_| ModError::internal("the mark couldn't be taken away"))?;
            note(&host, &auth, false)
        })
    };
    within_call_timeout(work).await?;
    still_current(host, auth)?;
    Ok(Reply::value(json!({ "done": true })))
}

/// `people.places({cursor?})`: one page of the addresses, and of where people are now.
pub(super) async fn places<H: Host>(
    host: &H,
    auth: &Authorised,
    args: &Value,
) -> Result<Reply, ModError> {
    let after = read_cursor(args)?;
    note(host, auth, true)?;
    let work = {
        let (host, auth) = (host.clone(), auth.clone());
        blocking(move || {
            #[cfg(test)]
            host.at(super::Point::BeforeData);
            let page = {
                let conn = host.store().conn().map_err(|_| ModError::locked())?;
                recheck(&host, &conn, &auth)?;
                people_mark::keep(&conn, &auth.ticket.mod_id)
                    .map_err(|_| ModError::internal("the mark couldn't be written"))?;
                // Again, under the guard: a `people.done` may have come in between.
                note(&host, &auth, true)?;
                crate::people::for_mods::places(&conn, after.as_ref())
                    .map_err(|_| ModError::internal("the places couldn't be read"))?
            };
            let places: Vec<Value> = host.map().with_lists(|lists| {
                let shown = page.places.into_iter().map(|place| {
                    let found = lists.place(&place.wanted);
                    json!({
                        "person": place.person,
                        "name": place.name,
                        "id": place.id.to_string(),
                        "kind": if place.now { "now" } else { "address" },
                        "label": place.label,
                        "text": place.text,
                        "since": place.since,
                        "position": found.position,
                        "needs": found.needs,
                    })
                });
                shown.collect()
            });
            Ok(json!({ "places": places, "next": page.next.map(|next| next.text()) }))
        })
    };
    let page = within_call_timeout(work).await?;
    still_current(host, auth)?;
    Ok(Reply::value(page))
}

/// Whether this could be a person's: 32 hex characters.
fn is_uid(uid: &str) -> bool {
    uid.len() == 32 && uid.bytes().all(|b| matches!(b, b'0'..=b'9' | b'a'..=b'f'))
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct PersonArgs {
    person: String,
}

/// `ui.openPerson({person})`, and `ui.openContact({person})` for a mod that knows who is related to whom: PM's own People tab, on that person. Whether there still is one by that uid
/// isn't said, and isn't looked up here: the tab is simply open when there isn't.
pub(super) fn open_person(args: &Value) -> Result<Reply, ModError> {
    let person = Some(args)
        .filter(|args| args.is_object())
        .and_then(|args| PersonArgs::deserialize(args).ok())
        .map(|args| args.person)
        .filter(|uid| is_uid(uid))
        .ok_or_else(|| ModError::bad_args("Name a person as PM named them."))?;
    Ok(Reply::Page {
        action: PageAction::UiOpenPerson,
        args: json!({ "person": person }),
    })
}

/// One of somebody's places, as `people.places` names it.
#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct PlaceKey {
    person: String,
    kind: PlaceKind,
    id: String,
}

#[derive(Deserialize)]
#[serde(rename_all = "lowercase")]
enum PlaceKind {
    Address,
    Now,
}

/// The keys PM's page posted, rebuilt from exactly the three the event carries, or nothing.
fn place_payload(place: &Value) -> Option<Value> {
    let PlaceKey { person, kind, id } = Some(place)
        .filter(|place| place.is_object())
        .and_then(|place| PlaceKey::deserialize(place).ok())?;
    // As `people.places` writes it and no other way.
    let number = id.parse().ok().filter(|n: &i64| *n > 0)?;
    let kind = match kind {
        PlaceKind::Address => "address",
        PlaceKind::Now => "now",
    };
    (is_uid(&person) && number.to_string() == id)
        .then(|| json!({ "person": person, "kind": kind, "id": id }))
}

/// "Show on map" was pressed on somebody's record: tell the one frame of the tab that opened, if its mod may
/// know where people are. Whether the place is still there isn't looked up: the mod asks `people.places`,
/// and opens on the plain map when it isn't in the answer. The page holds the request until the frame can
/// hear it, so nothing of it is kept here.
pub fn show_place<H: Host>(host: &H, session: &str, place: &Value) -> Emitted {
    let Some(payload) = place_payload(place) else {
        return Emitted::default();
    };
    emit_with(
        host,
        MAP_SHOW_PLACE,
        &Audience::Session(session.to_owned()),
        |_| Ok(vec![payload]),
    )
}
