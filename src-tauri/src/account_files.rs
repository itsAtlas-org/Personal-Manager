// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

//! A search limited to the files of one connected account (#1700): `@anna@example.com` in a message.
//!
//! An account is the address, so Google Drive and OneDrive under the same one are searched together. It
//! travels with the message's tags as a [`PinnedTag`] of [`KIND_ACCOUNT`], and does the opposite of one:
//! a tag adds its files or puts them first, an account takes every other file out.
//!
//! Which files an account has is read from the places each file is kept (`document_locations`) and not
//! from `documents.source_account`. That column has room for one account only, and none for a file in a
//! shared drive, which several accounts reach.

use std::collections::HashSet;

use rusqlite::{params, Connection};
use serde::Serialize;

use crate::error::Result;
use crate::tags::{normalize, PinnedTag};

/// Beside `tags::KIND_PROJECT` and `"group"`, but never in the registry of tags.
pub const KIND_ACCOUNT: &str = "account";

/// A connected account as the composer's `@` menu offers it.
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
pub struct AccountMention {
    /// The address, which is also what goes after the `@`.
    pub name: String,
    pub google: bool,
    pub microsoft: bool,
}

/// Every address whose Google Drive or OneDrive is connected, in the order they were.
pub fn list(conn: &Connection) -> Result<Vec<AccountMention>> {
    let mut stmt = conn.prepare(
        "SELECT account_email, service FROM connector_sources \
         WHERE service IN (?1, ?2) AND account_email IS NOT NULL AND account_email <> '' \
         ORDER BY created_at, id",
    )?;
    let drive = crate::drive::SERVICE;
    let rows = stmt.query_map(params![drive, crate::onedrive::SERVICE], |r| {
        Ok((r.get::<_, String>(0)?, r.get::<_, String>(1)?))
    })?;
    let mut all: Vec<AccountMention> = Vec::new();
    for row in rows {
        let (name, service) = row?;
        let known = all
            .iter()
            .position(|a| normalize(&a.name) == normalize(&name));
        let at = known.unwrap_or_else(|| {
            all.push(AccountMention {
                name,
                google: false,
                microsoft: false,
            });
            all.len() - 1
        });
        match service == drive {
            true => all[at].google = true,
            false => all[at].microsoft = true,
        }
    }
    Ok(all)
}

/// The connected account a mention names, as a pin.
pub fn named(conn: &Connection, mention: &str) -> Result<Option<PinnedTag>> {
    // Nearly every mention is a tag's: an address has an `@` of its own.
    if !mention.contains('@') {
        return Ok(None);
    }
    let found = list(conn)?
        .into_iter()
        .find(|a| normalize(&a.name) == normalize(mention));
    Ok(found.map(|account| PinnedTag {
        id: 0,
        name: account.name,
        kind: KIND_ACCOUNT.into(),
    }))
}

/// The chunks of every file the accounts among `pinned` have, or `None` when it names no account.
pub fn chunk_ids(conn: &Connection, pinned: &[PinnedTag]) -> Result<Option<HashSet<i64>>> {
    let mut accounts = pinned.iter().filter(|p| p.kind == KIND_ACCOUNT).peekable();
    if accounts.peek().is_none() {
        return Ok(None);
    }
    // A file made PM's own by "import fully" has no place any more, but keeps the id it came with.
    let mut stmt = conn.prepare(
        "WITH account(id) AS ( \
             SELECT id FROM connector_sources \
             WHERE service IN (?2, ?3) AND lower(account_email) = lower(?1) \
         ), reached(prefix) AS ( \
             SELECT id || ':' FROM account \
             UNION SELECT 'gdrive:sd:' || drive_id || ':' FROM shared_drive_access \
                   WHERE account_id IN (SELECT id FROM account) \
             UNION SELECT 'gdrive:swm:' || root_id || ':' FROM shared_with_me_access \
                   WHERE account_id IN (SELECT id FROM account) \
         ), place(document_id, source_id) AS ( \
             SELECT document_id, source_id FROM document_locations \
             UNION SELECT id, source_id FROM documents WHERE source_id IS NOT NULL \
         ) \
         SELECT c.id FROM chunks c WHERE c.document_id IN ( \
             SELECT p.document_id FROM place p JOIN reached r \
             ON substr(p.source_id, 1, length(r.prefix)) = r.prefix \
         )",
    )?;
    let mut ids = HashSet::new();
    for account in accounts {
        let services = (crate::drive::SERVICE, crate::onedrive::SERVICE);
        let rows = stmt.query_map(params![account.name, services.0, services.1], |r| r.get(0))?;
        for id in rows {
            ids.insert(id?);
        }
    }
    Ok(Some(ids))
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::tags::{parse_mentions, resolve_mentions, strip_mentions};

    const KEY: &str = "00112233445566778899aabbccddeeff00112233445566778899aabbccddeeff";

    fn store() -> (tempfile::TempDir, Connection) {
        let dir = tempfile::tempdir().unwrap();
        let conn = crate::db::open(&dir.path().join("t.sqlite"), KEY).unwrap();
        for (id, provider, service, email) in [
            (
                "gdrive:anna@example.com",
                "google",
                "drive",
                "anna@example.com",
            ),
            (
                "onedrive:Anna@example.com",
                "microsoft",
                "onedrive",
                "Anna@example.com",
            ),
            (
                "gdrive:ben@example.com",
                "google",
                "drive",
                "ben@example.com",
            ),
            (
                "gcal:carla@example.com",
                "google",
                "calendar",
                "carla@example.com",
            ),
        ] {
            conn.execute(
                "INSERT INTO connector_sources(id, provider, service, label, account_email) \
                 VALUES (?1, ?2, ?3, ?4, ?4)",
                params![id, provider, service, email],
            )
            .unwrap();
        }
        (dir, conn)
    }

    /// A file with one chunk of the same id, at each of `places`.
    fn file(conn: &Connection, id: i64, places: &[&str]) {
        conn.execute(
            "INSERT INTO documents(id, title, content_hash, vault_path, source_type, source_id) \
             VALUES (?1, 'Note', ?1, ?1, 'index_only', ?2)",
            params![id, places.first()],
        )
        .unwrap();
        for place in places {
            conn.execute(
                "INSERT INTO document_locations(document_id, source_id) VALUES (?1, ?2)",
                params![id, place],
            )
            .unwrap();
        }
        conn.execute(
            "INSERT INTO chunks(id, document_id, ordinal, content, char_count) VALUES (?1, ?1, 0, 'x', 1)",
            params![id],
        )
        .unwrap();
    }

    fn of(conn: &Connection, text: &str) -> Option<Vec<i64>> {
        let pinned = resolve_mentions(conn, &parse_mentions(text)).unwrap();
        let ids = chunk_ids(conn, &pinned).unwrap()?;
        let mut ids: Vec<i64> = ids.into_iter().collect();
        ids.sort_unstable();
        Some(ids)
    }

    #[test]
    fn an_account_has_its_own_files_and_the_shared_ones_it_reaches() {
        let (_dir, conn) = store();
        conn.execute_batch(
            "INSERT INTO shared_drive_access(drive_id, account_id) VALUES \
                 ('D1', 'gdrive:anna@example.com'), ('D1', 'gdrive:ben@example.com'); \
             INSERT INTO shared_with_me_access(root_id, account_id) VALUES \
                 ('R1', 'gdrive:ben@example.com');",
        )
        .unwrap();
        file(&conn, 1, &["gdrive:anna@example.com:F1"]);
        file(&conn, 2, &["gdrive:ben@example.com:F2"]);
        file(&conn, 3, &["onedrive:Anna@example.com:F3"]);
        file(&conn, 4, &["gdrive:sd:D1:F4"]);
        file(&conn, 5, &["gdrive:swm:R1:F5"]);
        file(&conn, 6, &["gdrive:sd:D2:F6"]);
        // In both accounts, and first found in Ben's.
        file(
            &conn,
            7,
            &["gdrive:ben@example.com:F7", "gdrive:anna@example.com:F7"],
        );
        file(&conn, 8, &["local:folder:F8"]);

        assert_eq!(
            of(&conn, "@anna@example.com the rent?"),
            Some(vec![1, 3, 4, 7])
        );
        assert_eq!(
            of(&conn, "the rent, @BEN@example.com?"),
            Some(vec![2, 4, 5, 7])
        );
        assert_eq!(
            of(&conn, "@anna@example.com and @ben@example.com"),
            Some(vec![1, 2, 3, 4, 5, 7])
        );
        assert_eq!(of(&conn, "the rent?"), None);
    }

    /// An account that isn't connected takes nothing out: the words stay words.
    #[test]
    fn an_address_that_is_no_connected_drive_is_only_text() {
        let (_dir, conn) = store();
        file(&conn, 1, &["gdrive:anna@example.com:F1"]);
        for text in [
            "@dora@example.com the rent?",
            // Connected for the calendar only.
            "@carla@example.com the rent?",
            "write to anna@example.com",
        ] {
            assert_eq!(of(&conn, text), None, "{text}");
        }
    }

    #[test]
    fn an_account_without_files_leaves_nothing_rather_than_everything() {
        let (_dir, conn) = store();
        file(&conn, 1, &["gdrive:ben@example.com:F1"]);
        assert_eq!(of(&conn, "@anna@example.com the rent?"), Some(Vec::new()));
    }

    #[test]
    fn the_address_is_not_searched_for() {
        let (_dir, conn) = store();
        let text = "@anna@example.com what is the rent?";
        let pinned = resolve_mentions(&conn, &parse_mentions(text)).unwrap();
        assert_eq!(strip_mentions(text, &pinned).trim(), "what is the rent?");
    }

    #[test]
    fn one_address_at_two_companies_is_offered_once() {
        let (_dir, conn) = store();
        let listed = list(&conn).unwrap();
        let named: Vec<_> = listed
            .iter()
            .map(|a| (a.name.as_str(), a.google, a.microsoft))
            .collect();
        assert_eq!(
            named,
            [
                ("anna@example.com", true, true),
                ("ben@example.com", true, false)
            ]
        );
    }
}
