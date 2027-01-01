// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

//! The switches for what PM does with the microphone: a mod that declares `voice.input` is the one for its
//! text boxes (#1268), and one that declares `voice.meetings` the one for its meeting recorder (#1271).
//! Without either PM never opens it.
//!
//! **The switch is all such a mod is.** The microphone, the engine and the words are PM's own, and none of
//! them reaches the mod: it declares nothing it could be given, and its page is never even loaded. A mod that
//! has text boxes of its own asks PM for words another way (`api::voice_calls`), while this switch is on.

use rusqlite::{params, Connection};
use tauri::{AppHandle, Emitter, Manager};

use super::package::{MANIFEST_CAP, VOICE_INPUT, VOICE_MEETINGS};
use super::store;
use crate::error::{Error, Result};
use crate::speech::aloud::Aloud;
use crate::speech::dictation::Dictation;
use crate::speech::hang_up;
use crate::speech::recorder::Recorder;
use crate::AppState;

/// Sent to every window when [`is_on`] may answer differently.
pub const VOICE_CHANGED: &str = "voice://changed";

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Switch {
    TextBoxes,
    Meetings,
}

impl Switch {
    fn contribution(self) -> &'static str {
        match self {
            Self::TextBoxes => VOICE_INPUT,
            Self::Meetings => VOICE_MEETINGS,
        }
    }
}

/// Whether an Atlas mod that is this switch is installed, was agreed to, and isn't paused or parked. A test
/// folder's row says third party, whoever made it; one with such a contribution was only loaded because it is
/// Atlas's own, in a development build (`package::verify_folder`).
pub fn is_on(conn: &Connection, switch: Switch) -> Result<bool> {
    let path = format!("$.contributions.\"{}\"", switch.contribution());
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
pub fn require_on(state: &AppState, switch: Switch) -> Result<()> {
    if crate::settings::app_locked_for_mods(state)? {
        return Err(Error::Other("PM is locked.".into()));
    }
    if is_on(&*state.conn()?, switch)? {
        return Ok(());
    }
    Err(Error::Other(match switch {
        Switch::TextBoxes => "Voice input is off. Turn the Voice mod on in the Mods tab.".into(),
        Switch::Meetings => {
            "The meeting recorder is off. Turn the Meetings mod on in the Mods tab.".into()
        }
    }))
}

/// The same for what both need, the speech engine: one of them is enough.
pub fn require_either(state: &AppState) -> Result<()> {
    require_on(state, Switch::Meetings).or_else(|_| require_on(state, Switch::TextBoxes))
}

/// Tell every window and every mod that may have words, and close the microphone and be quiet if the switch
/// went off meanwhile. What was recorded of a meeting until then is still written down.
pub fn announce_changed(app: &AppHandle) {
    let _ = app.emit(VOICE_CHANGED, ());
    let frames = app.clone();
    drop(tauri::async_runtime::spawn_blocking(move || {
        super::api::voice_changed(&frames);
    }));
    let (talking, recording) = (
        app.state::<Dictation>().is_on() || app.state::<Aloud>().is_on(),
        app.state::<Recorder>().is_on(),
    );
    if !talking && !recording {
        return;
    }
    let app = app.clone();
    tauri::async_runtime::spawn_blocking(move || {
        let state = app.state::<AppState>();
        if talking && require_on(&state, Switch::TextBoxes).is_err() {
            hang_up(&app);
        }
        if recording && require_on(&state, Switch::Meetings).is_err() {
            app.state::<Recorder>().stop();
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
        assert!(!is_on(&conn, Switch::TextBoxes).unwrap());
        let voice = json!({ VOICE_INPUT: {} }).to_string();
        put(
            &conn,
            "atlas.news",
            "first",
            r#"{"nav.tab":{"label":"News"}}"#,
        );
        put(&conn, "acme.voice", "second", &voice);
        assert!(!is_on(&conn, Switch::TextBoxes).unwrap());
        put(&conn, "atlas.voice", "first", &voice);
        assert!(is_on(&conn, Switch::TextBoxes).unwrap());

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
            assert!(!is_on(&conn, Switch::TextBoxes).unwrap(), "{off}");
            set(on).unwrap();
            assert!(is_on(&conn, Switch::TextBoxes).unwrap(), "{on}");
        }
        // One switch isn't the other.
        assert!(!is_on(&conn, Switch::Meetings).unwrap());
        let meetings = json!({ VOICE_MEETINGS: {} }).to_string();
        put(&conn, "atlas.meetings", "first", &meetings);
        assert!(is_on(&conn, Switch::Meetings).unwrap());
        set("manifest = 'not json'").unwrap();
        assert!(!is_on(&conn, Switch::TextBoxes).unwrap());
    }
}
