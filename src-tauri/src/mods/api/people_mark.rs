// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

//! The mark that a mod shows people on its map, where the person was (`layer_calls`) or where their own places are
//! (`own_place_calls`; #1269, INVARIANTS.md I-44): from then on PM streams it nothing nearer than a town, until its
//! page says that it shows none of them any more (`people.done`, `map.layersDone`, `places.done`).
//!
//! **It is kept twice.** The session has it, for the squares that are on their way (`runtime`), and the vault
//! has it for the mod, because a page doesn't start afresh: a map opened again goes back to where it was,
//! which can be the street of somebody it showed, before it has asked for anyone. So a session of a mod that
//! has the mark starts with it ([`open_frame`]).
//!
//! It is one row of the mod's own storage, under a key no mod can name (`package::is_data_key` has no
//! colon), and with nothing in it. So it goes with the mod's row, and into a backup where the mod's own
//! data does, a map's last view included. Taking away the last of `people.places`, `map.layers` and
//! `places.read` takes it away (`grants::set_decision`).

use std::sync::Arc;

use rusqlite::{params, Connection};

use crate::mods::ids::ModId;
use crate::mods::outbox::Outbox;
use crate::mods::runtime::{FrameError, FrameOpened, ModRuntime};
use crate::mods::store;
use crate::AppState;

const KEY: &str = "pm:shows-people";

/// Whether `id` has the mark in this vault.
pub(super) fn is_kept(conn: &Connection, id: &ModId) -> rusqlite::Result<bool> {
    conn.query_row(
        "SELECT EXISTS(SELECT 1 FROM mod_kv WHERE mod_id = ?1 AND key = ?2)",
        [id.as_str(), KEY],
        |r| r.get(0),
    )
}

/// Write the mark down, unless it is there.
pub(super) fn keep(conn: &Connection, id: &ModId) -> rusqlite::Result<()> {
    if is_kept(conn, id)? {
        return Ok(());
    }
    conn.execute(
        "INSERT OR IGNORE INTO mod_kv(mod_id, key, class, value) VALUES (?1, ?2, ?3, '')",
        params![id.as_str(), KEY, store::KV_CONTENT],
    )?;
    Ok(())
}

pub(super) fn drop_it(conn: &Connection, id: &ModId) -> rusqlite::Result<()> {
    conn.execute(
        "DELETE FROM mod_kv WHERE mod_id = ?1 AND key = ?2",
        [id.as_str(), KEY],
    )?;
    Ok(())
}

/// Open a frame of `id` over the store that is open now, marked from the start where the mod is. One whose
/// mark can't be read is marked too.
pub fn open_frame(
    state: &AppState,
    runtime: &ModRuntime,
    id: &ModId,
    outbox: Arc<Outbox>,
) -> Result<FrameOpened, FrameError> {
    let (epoch, shows_people) = {
        // The epoch under the same guard, so that both are of one store.
        let conn = state.conn().ok();
        let marked = conn.as_ref().and_then(|conn| is_kept(conn, id).ok());
        (state.store_epoch(), marked.unwrap_or(true))
    };
    runtime.open_frame_over(id, epoch, outbox, shows_people)
}
