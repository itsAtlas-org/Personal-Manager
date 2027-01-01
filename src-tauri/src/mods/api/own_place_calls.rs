// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

//! `places.read` (API 1.25): the person's own places for the World Map, by name and with where they are. The shape is
//! promised in `src/kit/mapData.ts` and held to `tests/map-data-fixtures.json` on both sides.
//!
//! **A place says where somebody lives**, so this is held as `people.places` is (INVARIANTS.md I-44, I-60): first
//! party's alone, beside a short list of permissions of which none takes it further
//! (`package::BESIDE_PLACES_READ`), and whoever asks is marked before one is read as a page that shows people, so
//! that PM streams it nothing nearer than a town until it says `places.done`.
//!
//! Only places the person said yes to are told, and nothing of who offered one.

use serde_json::{json, Value};

use super::handlers::{no_args, within_call_timeout};
use super::place_calls::note;
use super::{blocking, people_mark, recheck, still_current, Authorised, Host, ModError, Reply};
use crate::your_places;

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
            let conn = host.store().conn().map_err(|_| ModError::locked())?;
            recheck(&host, &conn, &auth)?;
            people_mark::keep(&conn, &auth.ticket.mod_id)
                .map_err(|_| ModError::internal("the mark couldn't be written"))?;
            // Again, under the guard: a "done" may have come in between.
            note(&host, &auth, true)?;
            let places = your_places::all(&conn)
                .map_err(|_| ModError::internal("the places couldn't be read"))?;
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
