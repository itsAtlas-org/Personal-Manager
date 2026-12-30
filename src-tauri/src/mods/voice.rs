// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

//! The switch for PM's voice input (#1268): a mod that declares `voice.input`. While one runs, PM's text
//! boxes have a microphone; without one PM never opens it.
//!
//! **The switch is all the mod is.** The microphone, the engine and the words are PM's own, and none of
//! them reaches the mod: it declares nothing it could be given, and its page is never even loaded.

use rusqlite::{params, Connection};
use tauri::{AppHandle, Emitter, Manager};

use super::package::{MANIFEST_CAP, VOICE_INPUT};
use super::store;
use crate::error::{Error, Result};
use crate::speech::dictation::Dictation;
use crate::AppState;

/// Sent to every window when [`is_on`] may answer differently.
pub const VOICE_CHANGED: &str = "voice://changed";

/// Whether an Atlas mod that is the switch is installed, was agreed to, and isn't paused or parked. A test
/// folder's row says third party, whoever made it; one with this contribution was only loaded because it is
/// Atlas's own, in a development build (`package::verify_folder`).
pub fn is_on(conn: &Connection) -> Result<bool> {
    let path = format!("$.contributions.\"{VOICE_INPUT}\"");
    Ok(conn.query_row(
        "SELECT EXISTS (SELECT 1 FROM mods
             WHERE (tier = 'first' OR installed_from = 'folder') AND state = ?1 AND consented_at IS NOT NULL
               AND CASE WHEN typeof(manifest) = 'text' AND length(manifest) <= ?2
                        THEN CASE WHEN json_valid(manifest)
                                  THEN json_type(manifest, ?3) = 'object' END END)",
        params![store::STATE_ACTIVE, MANIFEST_CAP as i64, path],
        |r| r.get(0),
    )?)
}

/// Refuses while the switch is off, or PM is locked.
pub fn require_on(state: &AppState) -> Result<()> {
    if crate::settings::app_locked_for_mods(state)? {
        return Err(Error::Other("PM is locked.".into()));
    }
    if is_on(&*state.conn()?)? {
        return Ok(());
    }
    Err(Error::Other(
        "Voice input is off. Turn the Voice mod on in the Mods tab.".into(),
    ))
}

/// Tell every window, and close the microphone if the switch went off while it was open.
pub fn announce_changed(app: &AppHandle) {
    let _ = app.emit(VOICE_CHANGED, ());
    if !app.state::<Dictation>().is_on() {
        return;
    }
    let app = app.clone();
    tauri::async_runtime::spawn_blocking(move || {
        if require_on(&app.state::<AppState>()).is_err() {
            app.state::<Dictation>().drop_any();
        }
    });
}

#[cfg(test)]
mod tests {
    use serde_json::json;

    use super::*;
    use crate::mods::api::test_support::{insert_mod, store as open_store, ModRow};

    fn put(conn: &Connection, id: &'static str, tier: &'static str, contributions: &str) {
        insert_mod(conn, &ModRow::signed(id, tier, &[]));
        conn.execute(
            "UPDATE mods SET manifest = json_set(manifest, '$.contributions', json(?2)) WHERE id = ?1",
            [id, contributions],
        )
        .unwrap();
    }

    #[test]
    fn it_is_on_while_the_atlas_mod_that_says_so_runs() {
        let (_dir, conn) = open_store();
        assert!(!is_on(&conn).unwrap());
        let voice = json!({ VOICE_INPUT: {} }).to_string();
        put(
            &conn,
            "atlas.news",
            "first",
            r#"{"nav.tab":{"label":"News"}}"#,
        );
        put(&conn, "acme.voice", "second", &voice);
        assert!(!is_on(&conn).unwrap());
        put(&conn, "atlas.voice", "first", &voice);
        assert!(is_on(&conn).unwrap());

        let set = |sql: &str| {
            conn.execute(
                &format!("UPDATE mods SET {sql} WHERE id = 'atlas.voice'"),
                [],
            )
        };
        for (off, on) in [
            ("state = 'paused'", "state = 'active'"),
            ("state = 'parked'", "state = 'active'"),
            (
                "consented_at = NULL",
                "consented_at = '2026-12-01T09:00:00Z'",
            ),
        ] {
            set(off).unwrap();
            assert!(!is_on(&conn).unwrap(), "{off}");
            set(on).unwrap();
            assert!(is_on(&conn).unwrap(), "{on}");
        }
        set("manifest = 'not json'").unwrap();
        assert!(!is_on(&conn).unwrap());
    }
}
