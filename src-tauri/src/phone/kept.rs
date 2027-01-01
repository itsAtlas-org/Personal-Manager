// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

//! What the phone's page keeps in PM's store of how it looks and is set up (`ui`). The page writes the words;
//! the engine only sees that nothing but this row can be reached (INVARIANTS.md I-04). The Pinboard's cards
//! are in `board.rs`.

use rusqlite::{params, Connection};

use crate::error::{Error, Result};

const PLACE: &str = "phone.";
/// The longest a row may be.
const MOST: usize = 1024 * 1024;

fn allowed(key: &str) -> bool {
    key == "ui"
}

/// Every row, by its key without the place in front.
fn all(conn: &Connection) -> Result<Vec<(String, String)>> {
    let mut rows = conn.prepare("SELECT key, value FROM settings WHERE substr(key, 1, ?1) = ?2")?;
    let found = rows
        .query_map(params![PLACE.len() as i64, PLACE], |r| {
            Ok((r.get::<_, String>(0)?, r.get(1)?))
        })?
        .collect::<rusqlite::Result<Vec<_>>>()?;
    Ok(found
        .into_iter()
        .map(|(key, value)| (key[PLACE.len()..].to_string(), value))
        .filter(|(key, _)| allowed(key))
        .collect())
}

/// Write a row, or with no value take it away.
fn keep(conn: &Connection, key: &str, value: Option<&str>) -> Result<()> {
    if !allowed(key) || value.is_some_and(|v| v.len() > MOST) {
        return Err(Error::Other("PM can't keep that on the phone.".into()));
    }
    let key = format!("{PLACE}{key}");
    match value {
        Some(value) => crate::db::set_setting(conn, &key, value),
        None => {
            conn.execute("DELETE FROM settings WHERE key = ?1", [key])?;
            Ok(())
        }
    }
}

#[cfg(mobile)]
#[tauri::command]
pub fn phone_kept(state: tauri::State<'_, crate::AppState>) -> Result<Vec<(String, String)>> {
    all(&*state.conn()?)
}

#[cfg(mobile)]
#[tauri::command]
pub fn phone_keep(
    state: tauri::State<'_, crate::AppState>,
    key: String,
    value: Option<String>,
) -> Result<()> {
    keep(&*state.conn()?, &key, value.as_deref())
}

#[cfg(test)]
mod tests {
    use super::*;

    fn store() -> Connection {
        let conn = Connection::open_in_memory().expect("a store");
        conn.execute_batch("CREATE TABLE settings (key TEXT PRIMARY KEY, value TEXT NOT NULL)")
            .expect("a table");
        conn
    }

    #[test]
    fn its_own_row_and_none_of_anybody_elses() {
        let conn = store();
        conn.execute("INSERT INTO settings VALUES ('google_token', 'x')", [])
            .expect("a row");
        keep(&conn, "ui", Some("{}")).expect("kept");
        keep(&conn, "ui", Some("{1}")).expect("kept");
        let row = |k: &str, v: &str| (k.to_string(), v.to_string());
        assert_eq!(all(&conn).expect("rows"), [row("ui", "{1}")]);
        for key in ["", "ui2", "note.a", "card.a", "../ui", "google_token"] {
            assert!(keep(&conn, key, Some("x")).is_err(), "{key}");
            assert!(keep(&conn, key, None).is_err(), "{key}");
        }
    }

    #[test]
    fn a_row_has_an_end() {
        let long = "a".repeat(MOST + 1);
        assert!(keep(&store(), "ui", Some(&long)).is_err());
    }
}
