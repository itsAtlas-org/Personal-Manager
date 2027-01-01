// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

//! The person's own places and the mods (#1707).
//!
//! `places.read` (API 1.25): the person's own places for the World Map, by name and with where they are. The shape is
//! promised in `src/kit/mapData.ts` and held to `tests/map-data-fixtures.json` on both sides.
//!
//! **A place says where somebody lives**, so this is held as `people.places` is (INVARIANTS.md I-44, I-60): first
//! party's alone, beside a short list of permissions of which none takes it further
//! (`package::BESIDE_PLACES_READ`), and whoever asks is marked before one is read as a page that shows people, so
//! that PM streams it nothing nearer than a town until it says `places.done`.
//!
//! Only places the person said yes to are told, and nothing of who offered one. In a vault somebody else shares they
//! are that person's, so a mod is told of none.
//!
//! `places.offer` (API 1.26) goes the other way: a mod that was given somebody's places as a file, Travel or the World
//! Map, says which of them may be worth keeping. **Nothing is kept by the call.** PM's own window lists them
//! (`OfferPlacesWindow.tsx`), the person ticks and names the ones that are theirs, and [`who_offers`] says under whose
//! name they are kept. The mod learns that the window opened, and never what was ticked or what was there already.

use serde::Deserialize;
use serde_json::{json, Value};

use super::handlers::{no_args, within_call_timeout};
use super::place_calls::note;
use super::{
    blocking, grants, people_mark, recheck, still_current, Authorised, Host, ModError, PageAction,
    Reply,
};
use crate::mods::ids::ModId;
use crate::mods::package::{plain_text_fault, PLACES_OFFER};
use crate::your_places::{self, Exact, Kind, MOST, NAME_MAX};

/// The most nights or days a mod can say somebody was at a place: more than a life has.
const TIMES_MAX: u32 = 50_000;

/// `places.read()` → `{places}`: homes first, then work, then the others.
pub(super) async fn read<H: Host>(
    host: &H,
    auth: &Authorised,
    args: &Value,
) -> Result<Reply, ModError> {
    no_args(args)?;
    note(host, auth, true)?;
    let work = {
        let (host, auth) = (host.clone(), auth.clone());
        blocking(move || {
            #[cfg(test)]
            host.at(super::Point::BeforeData);
            let owns = host.owns_vault();
            let conn = host.store().conn().map_err(|_| ModError::locked())?;
            recheck(&host, &conn, &auth)?;
            people_mark::keep(&conn, &auth.ticket.mod_id)
                .map_err(|_| ModError::internal("the mark couldn't be written"))?;
            // Again, under the guard: a "done" may have come in between.
            note(&host, &auth, true)?;
            let places = (owns.then(|| your_places::all(&conn)).transpose())
                .map_err(|_| ModError::internal("the places couldn't be read"))?
                .unwrap_or_default();
            let places: Vec<Value> = (places.iter().filter(|place| place.confirmed))
                .map(|place| {
                    json!({
                        "id": place.id.to_string(),
                        "name": place.name,
                        "kind": place.kind,
                        "at": [place.at.lon, place.at.lat],
                        "exact": place.at.exact,
                    })
                })
                .collect();
            Ok(json!({ "places": places }))
        })
    };
    let found = within_call_timeout(work).await?;
    still_current(host, auth)?;
    Ok(Reply::value(found))
}

/// A place as a mod offers it. `nights` and `days` are how many of each the person was there, where the mod knows.
#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct Offered {
    name: String,
    #[serde(rename = "kind")]
    _kind: Kind,
    /// Longitude, then latitude, in degrees.
    at: (f64, f64),
    #[serde(rename = "exact")]
    _exact: Exact,
    nights: Option<u32>,
    days: Option<u32>,
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct Offer {
    places: Vec<Offered>,
}

impl Offer {
    /// The first thing wrong with it. The sentences name the rule, never what was sent.
    fn fault(&self) -> Option<&'static str> {
        if !(1..=MOST).contains(&self.places.len()) {
            return Some("Offer one place at least, and no more than PM keeps.");
        }
        let counted = |times: Option<u32>| times.is_none_or(|n| n <= TIMES_MAX);
        let good = |place: &Offered| {
            plain_text_fault(&place.name, NAME_MAX, false, false).is_ok()
                && your_places::on_earth(place.at.1, place.at.0)
                && counted(place.nights)
                && counted(place.days)
        };
        (!self.places.iter().all(good))
            .then_some("A place that is offered has one line for a name, and is on Earth.")
    }
}

/// `places.offer({places: [{name, kind, at, exact, nights?, days?}]})`: PM's own window, for the person to tick some.
pub(super) fn offer(args: &Value) -> Result<Reply, ModError> {
    // Serde's own words could repeat what was sent.
    let offer = Some(args)
        .filter(|args| args.is_object())
        .and_then(|args| Offer::deserialize(args).ok())
        .ok_or_else(|| {
            ModError::bad_args(
                "A place is offered with its name, its kind, where it is and how exactly.",
            )
        })?;
    match offer.fault() {
        Some(fault) => Err(ModError::bad_args(fault)),
        None => Ok(Reply::Page {
            action: PageAction::PlacesOffer,
            args: args.clone(),
        }),
    }
}

/// The mod whose frame `session` is, as long as it is open, the mod may offer places and the list is this account's.
/// What the person ticked is kept under its name, and under none that the page says.
pub fn who_offers<H: Host>(host: &H, session: &str) -> Option<ModId> {
    if !matches!(host.app_locked(), Ok(false)) || !host.owns_vault() {
        return None;
    }
    let ticket = host.runtime().begin_call(session).ok()?;
    let conn = host.store().conn().ok()?;
    if ticket.store_epoch != host.store().store_epoch() {
        return None;
    }
    let facts = grants::read_mod(&conn, &ticket.mod_id).ok()??;
    facts.running().ok()?;
    grants::check(&conn, &facts, PLACES_OFFER, host.engine_sealed()).ok()?;
    Some(ticket.mod_id)
}
