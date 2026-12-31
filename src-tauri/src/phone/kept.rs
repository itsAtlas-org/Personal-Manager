// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

//! What the phone's page keeps in PM's store: how it looks and is set up (`ui`), and its quick notes, a row
//! for each (`note.<id>`), so that two notes never overwrite one another. The page writes the words; the
//! engine only sees that nothing but these rows can be reached (INVARIANTS.md I-04).
//!
//! On the desktop notes are the Pinboard's, which is a mod with a storage of its own. Mods don't run on the
//! phone. Once the two are linked, these rows are what goes over.

use rusqlite::{params, Connection, OptionalExtension};

use crate::error::{Error, Result};

const PLACE: &str = "phone.";
/// The longest a row may be. A note is a few words; this is for one that somebody pasted a book into.
const MOST: usize = 1024 * 1024;

fn allowed(key: &str) -> bool {
    let note = |id: &str| {
        (1..=40).contains(&id.len()) && id.bytes().all(|b| b.is_ascii_alphanumeric() || b == b'-')
    };
    key == "ui" || key.strip_prefix("note.").is_some_and(note)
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

/// PM's own number for a mail that a notification names. Gmail's id is in hex there, as in Gmail's own links.
/// `None` when PM hasn't read that mail yet, or its provider has no ids (iCloud).
fn mail(conn: &Connection, account: &str, id: &str) -> Result<Option<i64>> {
    let found = conn
        .query_row(
            "SELECT m.id FROM mail_messages m JOIN mail_folders f ON f.id = m.folder_id \
               JOIN connector_sources s ON s.id = f.source_id \
              WHERE m.remote_id = ?1 AND lower(s.account_email) = lower(?2)",
            [id, account],
            |r| r.get(0),
        )
        .optional()?;
    Ok(found)
}

#[cfg(mobile)]
#[tauri::command]
pub fn phone_mail(
    state: tauri::State<'_, crate::AppState>,
    account: String,
    id: String,
) -> Result<Option<i64>> {
    mail(&*state.conn()?, &account, &id)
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
    fn a_row_for_each_note_and_none_of_anybody_elses() {
        let conn = store();
        conn.execute("INSERT INTO settings VALUES ('google_token', 'x')", [])
            .expect("a row");
        keep(&conn, "ui", Some("{}")).expect("kept");
        keep(&conn, "note.a1", Some("one")).expect("kept");
        keep(&conn, "note.b2", Some("two")).expect("kept");
        keep(&conn, "note.a1", Some("one more")).expect("kept");
        keep(&conn, "note.b2", None).expect("gone");
        let mut rows = all(&conn).expect("rows");
        rows.sort();
        let row = |k: &str, v: &str| (k.to_string(), v.to_string());
        assert_eq!(rows, [row("note.a1", "one more"), row("ui", "{}")]);
        for key in ["", "ui2", "note.", "note.a b", "note.a%", "../ui", "google_token"] {
            assert!(keep(&conn, key, Some("x")).is_err(), "{key}");
            assert!(keep(&conn, key, None).is_err(), "{key}");
        }
    }

    #[test]
    fn a_mail_is_found_by_the_id_its_notification_has() {
        let conn = store();
        conn.execute_batch(
            "CREATE TABLE connector_sources (id TEXT, account_email TEXT);
             CREATE TABLE mail_folders (id INTEGER, source_id TEXT);
             CREATE TABLE mail_messages (id INTEGER, folder_id INTEGER, remote_id TEXT);
             INSERT INTO connector_sources VALUES ('g1', 'Sam@example.com'), ('g2', 'sail@example.com');
             INSERT INTO mail_folders VALUES (1, 'g1'), (2, 'g2');
             INSERT INTO mail_messages VALUES (10, 1, '1f'), (11, 2, '1f'), (12, 2, NULL);",
        )
        .expect("mails");
        assert_eq!(mail(&conn, "sam@example.com", "1f").expect("read"), Some(10));
        assert_eq!(mail(&conn, "sail@example.com", "1f").expect("read"), Some(11));
        assert_eq!(mail(&conn, "sam@example.com", "2f").expect("read"), None);
    }

    #[test]
    fn a_row_has_an_end() {
        let long = "a".repeat(MOST + 1);
        assert!(keep(&store(), "note.a", Some(&long)).is_err());
    }
}
