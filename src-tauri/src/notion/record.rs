// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

//! Which page of Notion is which document in PM (`notion_pages`). **There is one such record**, and this
//! module is the only one that reads or writes it: whatever else comes to work with Notion (a database's rows
//! as milestones, #1706; a page that is watched, #1515) asks here, so that no page is brought twice and no
//! link leads to the wrong one.
//!
//! A document is named by its lasting name (`documents.source_id`), not by its row, so a Rebuild changes
//! nothing here, and a document the person deleted is simply not found. The name is given before the
//! document is there ([`name_for`]): two pages that link to each other can both be written in one go.
//!
//! The record stays when the person disconnects, as the documents do. Connecting again then goes on from
//! here and brings nothing twice.

use rusqlite::types::{Assign, FromSql, FromSqlResult, ToSql, ValueRef};
use rusqlite::{params, Connection, OptionalExtension, Row};
use uuid::Uuid;

use super::id::PageId;
use crate::error::Result;
use crate::ingest::edit::written_source_id;

/// What a page is at Notion.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Kind {
    Page,
    /// A page in a database.
    Row,
    Database,
}

/// How a page is in PM.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum How {
    /// It only has its name yet: a page that was met, and is still to come.
    Named,
    /// A row with no text of its own. It is in the document of its database.
    Inside,
    /// Brought over once. The document is the person's own from then on.
    Imported,
    /// Kept the same on both sides. Nothing sets it yet: PM only reads from Notion.
    InStep,
}

/// A word of the table as this PM knows it.
macro_rules! words {
    ($what:ident, $other:ident, $($one:ident = $word:literal),+) => {
        impl $what {
            fn word(self) -> &'static str {
                match self { $(Self::$one => $word),+ }
            }
        }
        impl ToSql for $what {
            fn to_sql(&self, to: Assign<'_>) -> rusqlite::Result<()> {
                self.word().to_sql(to)
            }
        }
        impl FromSql for $what {
            fn column_result(value: ValueRef<'_>) -> FromSqlResult<Self> {
                Ok(match value.as_str()? {
                    $($word => Self::$one,)+
                    // A newer PM's word.
                    _ => Self::$other,
                })
            }
        }
    };
}
words!(
    Kind,
    Page,
    Page = "page",
    Row = "row",
    Database = "database"
);
// A way this PM doesn't know is one it leaves alone, as it does what is kept in step.
words!(
    How,
    InStep,
    Named = "named",
    Inside = "inside",
    Imported = "imported",
    InStep = "in_step"
);

/// One page, or one part of a page that was too long for one document.
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct Entry {
    pub page: PageId,
    /// 1, and more for the further parts of a long page.
    pub part: u32,
    pub kind: Kind,
    pub title: String,
    /// The page or the database it is in.
    pub parent: Option<PageId>,
    pub doc: Uuid,
    pub how: How,
    /// When it was last changed at Notion, as of what PM has, in Notion's words.
    pub edited: Option<String>,
    /// The text PM wrote, by the hash the editor knows it by. Another one: the person has changed it.
    pub text: Option<String>,
}

const COLUMNS: &str = "page, part, kind, title, parent, doc, how, edited, text";

fn entry(r: &Row<'_>) -> rusqlite::Result<Option<Entry>> {
    let page: String = r.get(0)?;
    let parent: Option<String> = r.get(4)?;
    let doc: String = r.get(5)?;
    // What can't be read is no entry.
    let (Some(page), Ok(doc)) = (PageId::read(&page), Uuid::parse_str(&doc)) else {
        return Ok(None);
    };
    Ok(Some(Entry {
        page,
        part: r.get(1)?,
        kind: r.get(2)?,
        title: r.get(3)?,
        parent: parent.as_deref().and_then(PageId::read),
        doc,
        how: r.get(6)?,
        edited: r.get(7)?,
        text: r.get(8)?,
    }))
}

/// A page's first part.
pub fn of(conn: &Connection, page: &PageId) -> Result<Option<Entry>> {
    Ok(parts(conn, page)?.into_iter().next())
}

/// Every part of a page, in order.
pub fn parts(conn: &Connection, page: &PageId) -> Result<Vec<Entry>> {
    let sql = format!("SELECT {COLUMNS} FROM notion_pages WHERE page = ?1 ORDER BY part");
    let mut find = conn.prepare_cached(&sql)?;
    let found = find.query_map([page.as_str()], entry)?;
    Ok(found
        .collect::<rusqlite::Result<Vec<_>>>()?
        .into_iter()
        .flatten()
        .collect())
}

pub fn all(conn: &Connection) -> Result<Vec<Entry>> {
    let sql = format!("SELECT {COLUMNS} FROM notion_pages ORDER BY page, part");
    let mut find = conn.prepare(&sql)?;
    let found = find.query_map([], entry)?;
    Ok(found
        .collect::<rusqlite::Result<Vec<_>>>()?
        .into_iter()
        .flatten()
        .collect())
}

/// The name a page's document has or will have. One that is new is written down at once.
pub fn name_for(
    conn: &Connection,
    page: &PageId,
    kind: Kind,
    title: &str,
    parent: Option<&PageId>,
) -> Result<Uuid> {
    if let Some(known) = of(conn, page)? {
        return Ok(known.doc);
    }
    let doc = Uuid::new_v4();
    put(
        conn,
        &Entry {
            page: page.clone(),
            part: 1,
            kind,
            title: title.to_string(),
            parent: parent.cloned(),
            doc,
            how: How::Named,
            edited: None,
            text: None,
        },
    )?;
    Ok(doc)
}

/// Write an entry, over the one of the same page and part.
pub fn put(conn: &Connection, e: &Entry) -> Result<()> {
    conn.execute(
        "INSERT INTO notion_pages(page, part, kind, title, parent, doc, how, edited, text) \
         VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9) \
         ON CONFLICT(page, part) DO UPDATE SET kind = excluded.kind, title = excluded.title, \
             parent = excluded.parent, doc = excluded.doc, how = excluded.how, \
             edited = excluded.edited, text = excluded.text, \
             brought_at = strftime('%Y-%m-%dT%H:%M:%fZ','now')",
        params![
            e.page.as_str(),
            e.part,
            e.kind,
            e.title,
            e.parent.as_ref().map(PageId::as_str),
            e.doc.to_string(),
            e.how,
            e.edited,
            e.text,
        ],
    )?;
    Ok(())
}

/// The text of a document is another one now, by PM's own hand.
pub fn rewritten(conn: &Connection, doc: &Uuid, text: &str) -> Result<()> {
    conn.execute(
        "UPDATE notion_pages SET text = ?2 WHERE doc = ?1",
        params![doc.to_string(), text],
    )?;
    Ok(())
}

/// The row of a document that is there. None: it isn't written yet, or the person deleted it.
pub fn document(conn: &Connection, doc: &Uuid) -> Result<Option<i64>> {
    Ok(conn
        .query_row(
            "SELECT id FROM documents WHERE source_id = ?1",
            [written_source_id(doc)],
            |r| r.get(0),
        )
        .optional()?)
}

/// The document a link names. A row that has none of its own is in its database's.
pub fn document_behind(conn: &Connection, doc: &Uuid) -> Result<Option<i64>> {
    if let Some(id) = document(conn, doc)? {
        return Ok(Some(id));
    }
    let sql = format!("SELECT {COLUMNS} FROM notion_pages WHERE doc = ?1");
    let found = conn.query_row(&sql, [doc.to_string()], entry).optional()?;
    let Some(Entry {
        how: How::Inside,
        parent: Some(parent),
        ..
    }) = found.flatten()
    else {
        return Ok(None);
    };
    match of(conn, &parent)? {
        Some(database) => document(conn, &database.doc),
        None => Ok(None),
    }
}

/// How many pages are in PM, and when the last one came.
pub fn held(conn: &Connection) -> Result<(usize, Option<String>)> {
    Ok(conn.query_row(
        "SELECT COUNT(*), MAX(brought_at) FROM notion_pages p \
         WHERE part = 1 AND how IN (?1, ?2) \
           AND EXISTS(SELECT 1 FROM documents d WHERE d.source_id = 'doc:' || p.doc)",
        params![How::Imported, How::InStep],
        |r| Ok((r.get::<_, i64>(0)? as usize, r.get(1)?)),
    )?)
}

#[cfg(test)]
mod tests {
    use super::*;

    const KEY: &str = "00112233445566778899aabbccddeeff00112233445566778899aabbccddeeff";

    fn id(n: u8) -> PageId {
        PageId::read(&format!("{n:032x}")).unwrap()
    }

    fn store() -> (tempfile::TempDir, Connection) {
        let dir = tempfile::tempdir().unwrap();
        let conn = crate::db::open(&dir.path().join("t.sqlite"), KEY).unwrap();
        (dir, conn)
    }

    fn a_document(conn: &Connection, doc: &Uuid) -> i64 {
        conn.execute(
            "INSERT INTO documents(title, vault_path, content_hash, source_id) VALUES ('x', ?1, ?1, ?1)",
            [written_source_id(doc)],
        )
        .unwrap();
        conn.last_insert_rowid()
    }

    #[test]
    fn a_page_keeps_the_name_it_was_first_given() {
        let (_dir, conn) = store();
        let first = name_for(&conn, &id(1), Kind::Page, "Camping", None).unwrap();
        let again = name_for(&conn, &id(1), Kind::Row, "Other", Some(&id(2))).unwrap();
        assert_eq!(first, again);
        let kept = of(&conn, &id(1)).unwrap().unwrap();
        assert_eq!((kept.kind, kept.how), (Kind::Page, How::Named));
        assert_eq!(
            held(&conn).unwrap().0,
            0,
            "a name alone is nothing that came over"
        );
    }

    #[test]
    fn a_link_to_a_row_without_a_text_leads_to_its_database() {
        let (_dir, conn) = store();
        let table = name_for(&conn, &id(1), Kind::Database, "Gear", None).unwrap();
        let row = name_for(&conn, &id(2), Kind::Row, "Tent", Some(&id(1))).unwrap();
        let there = a_document(&conn, &table);
        assert_eq!(document_behind(&conn, &row).unwrap(), None);
        let mut entry = of(&conn, &id(2)).unwrap().unwrap();
        entry.how = How::Inside;
        put(&conn, &entry).unwrap();
        assert_eq!(document_behind(&conn, &row).unwrap(), Some(there));
        assert_eq!(document_behind(&conn, &table).unwrap(), Some(there));
        assert_eq!(document_behind(&conn, &Uuid::new_v4()).unwrap(), None);
    }

    #[test]
    fn a_word_of_a_newer_pm_is_left_alone() {
        let (_dir, conn) = store();
        name_for(&conn, &id(1), Kind::Page, "Camping", None).unwrap();
        conn.execute(
            "UPDATE notion_pages SET how = 'mirrored', kind = 'canvas'",
            [],
        )
        .unwrap();
        let kept = of(&conn, &id(1)).unwrap().unwrap();
        assert_eq!((kept.kind, kept.how), (Kind::Page, How::InStep));
    }

    #[test]
    fn only_documents_that_are_there_are_counted() {
        let (_dir, conn) = store();
        for n in 1..=3 {
            let doc = name_for(&conn, &id(n), Kind::Page, "x", None).unwrap();
            let mut entry = of(&conn, &id(n)).unwrap().unwrap();
            entry.how = How::Imported;
            put(&conn, &entry).unwrap();
            if n < 3 {
                a_document(&conn, &doc);
            }
        }
        assert_eq!(held(&conn).unwrap().0, 2);
    }
}
