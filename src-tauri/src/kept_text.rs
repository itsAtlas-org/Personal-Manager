// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

//! What PM keeps of a connected file's text, as the person chose it (Settings, Search): nothing but the
//! short summary, the words of every passage, or the whole text.
//!
//! - **The words** are an index without a text (`chunk_words`, FTS5 with `content=''`), one row for each
//!   passage on its `chunks.id`. It holds which words stand where, because without the places the order
//!   of the results is as good as random: the same twenty first results in 1 of 100 searches, against
//!   all of them with the places. So it can't be read, but the text could be pieced together from it.
//! - **The whole text** is one packed field for each document (`document_texts.text`), and the words
//!   beside it. The passages are cut out of it where `chunks` says they are, so nothing is there twice.
//!   Packed and with the words it takes half of what an ordinary full-text table does.
//!
//! A photo's text is kept with the words: it is a few lines, and getting it again from the picture takes a
//! second or more, which an answer from several photos can't wait for.
//!
//! A document has its summary in `chunks_fts` exactly when its passages aren't in `chunk_words`. Both go
//! with the document ([`forget`]), and `chunks.content` stays the placeholder whatever was chosen (I-10).

use rusqlite::{params, Connection, OptionalExtension};
use serde::{Deserialize, Serialize};

use crate::db;
use crate::error::Result;
use crate::readers::{self, Describing, Pictures};

const SCANS_KEY: &str = "read_scans";
const PHOTOS_KEY: &str = "read_photos";
const DESCRIBE_KEY: &str = "describe_photos";
const SHEET_ROWS_KEY: &str = "read_sheet_rows";
const KEEP_KEY: &str = "keep_of_connected";

/// What PM keeps of a connected file, beside its vectors and its summary.
#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum Keep {
    Nothing,
    Words,
    Text,
}

impl Keep {
    fn as_str(self) -> &'static str {
        match self {
            Self::Nothing => "nothing",
            Self::Words => "words",
            Self::Text => "text",
        }
    }

    fn from_db(stored: &str) -> Option<Self> {
        [Self::Nothing, Self::Words, Self::Text]
            .into_iter()
            .find(|k| k.as_str() == stored)
    }
}

/// How PM reads files, and what it keeps of the connected ones.
#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Deserialize)]
pub struct Choices {
    /// Read the pages of a PDF that are pictures of text.
    pub scans: bool,
    /// Read the text in photos that are in a connected account or a watched folder.
    pub photos: bool,
    /// Say what a photo shows, with a model on this computer.
    pub describe: Describing,
    /// Read the rows of a Google Sheet, and not only the names of its tabs and columns.
    pub sheet_rows: bool,
    pub keep: Keep,
}

impl Default for Choices {
    fn default() -> Self {
        Self {
            scans: true,
            photos: true,
            describe: Describing::Off,
            sheet_rows: true,
            keep: Keep::Words,
        }
    }
}

impl Choices {
    pub fn read(conn: &Connection) -> Result<Self> {
        let unset = Self::default();
        Ok(Self {
            scans: db::get_bool(conn, SCANS_KEY, unset.scans)?,
            photos: db::get_bool(conn, PHOTOS_KEY, unset.photos)?,
            describe: match db::get_setting(conn, DESCRIBE_KEY)?.as_deref() {
                Some("new") => Describing::New,
                Some("all") => Describing::All,
                _ => unset.describe,
            },
            sheet_rows: db::get_bool(conn, SHEET_ROWS_KEY, unset.sheet_rows)?,
            keep: db::get_setting(conn, KEEP_KEY)?
                .and_then(|k| Keep::from_db(&k))
                .unwrap_or(unset.keep),
        })
    }

    /// Store the choices, and let go at once of what is no longer to be kept. What has to be read again
    /// for them is `file_reading`'s.
    pub fn write(self, conn: &Connection) -> Result<()> {
        let tx = conn.unchecked_transaction()?;
        db::set_bool(&tx, SCANS_KEY, self.scans)?;
        db::set_bool(&tx, PHOTOS_KEY, self.photos)?;
        let describe = match self.describe {
            Describing::Off => "off",
            Describing::New => "new",
            Describing::All => "all",
        };
        db::set_setting(&tx, DESCRIBE_KEY, describe)?;
        db::set_bool(&tx, SHEET_ROWS_KEY, self.sheet_rows)?;
        db::set_setting(&tx, KEEP_KEY, self.keep.as_str())?;
        keep_no_more_than(&tx, self.keep)?;
        tx.commit()?;
        Ok(())
    }
}

/// Of 100 questions, for how many the right passage was among the six an answer is given, for each way
/// to choose: `[scans][sheet_rows][keep]`. Measured as `retrieval::MIN_DECAY` says, on made-up files of
/// every kind, so on a person's own files it is an estimate and no more, and Settings says so.
const FOUND: [[[u8; 3]; 2]; 2] = [[[85, 88, 89], [87, 90, 90]], [[91, 95, 96], [93, 96, 96]]];

pub fn estimates() -> [[[u8; 3]; 2]; 2] {
    FOUND
}

/// zstd's level for a kept text. Measured on 299 texts of 23 KB on average: level 3 packs to 40 % in
/// 0.1 ms, 9 to 38 % in 0.6 ms, 19 to 37 % in 5 ms. Each is opened in 0.03 ms.
const PACK_LEVEL: i32 = 9;

/// The most a kept text may open to. What PM downloads is capped far below it.
const MOST_BYTES: usize = 256 << 20;

/// Write the words of one passage, cut as a question will be.
pub(crate) fn add_words(tx: &Connection, chunk: i64, text: &str) -> Result<()> {
    tx.prepare_cached("INSERT INTO chunk_words(rowid, content) VALUES (?1, ?2)")?
        .execute(params![chunk, crate::fts_segment::fts_row(text).as_ref()])?;
    Ok(())
}

/// What is kept of a document goes. Before its `chunks` do, which the words are found by.
pub(crate) fn forget(tx: &Connection, document: i64) -> Result<()> {
    tx.execute(
        "DELETE FROM chunk_words WHERE rowid IN \
           (SELECT id FROM chunks WHERE document_id = ?1 AND kind = 'leaf')",
        params![document],
    )?;
    tx.execute(
        "DELETE FROM document_texts WHERE document_id = ?1",
        params![document],
    )?;
    Ok(())
}

/// Everything kept of every document goes, when the whole index does.
pub(crate) fn forget_all(tx: &Connection) -> Result<()> {
    tx.execute_batch(
        "INSERT INTO chunk_words(chunk_words) VALUES ('delete-all'); DELETE FROM document_texts;",
    )?;
    Ok(())
}

/// Of a row of `documents`: it was read from a photo.
const IS_PHOTO: &str = "COALESCE(read_by LIKE 'photo %', 0)";

/// Note that a connected document was indexed whole from `text`, which was the `version` of it at its
/// source, and keep the text if that was chosen. In the transaction that writes its passages.
pub(crate) fn note(
    tx: &Connection,
    document: i64,
    text: &str,
    version: Option<&str>,
) -> Result<()> {
    let choices = Choices::read(tx)?;
    let keeps_text = match choices.keep {
        Keep::Text => true,
        Keep::Words => tx
            .prepare_cached(&format!("SELECT {IS_PHOTO} FROM documents WHERE id = ?1"))?
            .query_row(params![document], |r| r.get(0))?,
        Keep::Nothing => false,
    };
    let packed = keeps_text
        .then(|| zstd::bulk::compress(text.as_bytes(), PACK_LEVEL))
        .transpose()?;
    tx.execute(
        "INSERT OR REPLACE INTO document_texts(document_id, kept, text, of_version, sheet_rows, formatted) \
         VALUES (?1, ?2, ?3, ?4, ?5, 1)",
        params![
            document,
            choices.keep.as_str(),
            packed,
            version,
            choices.sheet_rows
        ],
    )?;
    Ok(())
}

/// The whole text PM keeps of a document: what its passages were cut from, to the byte.
pub(crate) fn text_of(conn: &Connection, document: i64) -> Result<Option<String>> {
    let packed: Option<Option<Vec<u8>>> = conn
        .prepare_cached("SELECT text FROM document_texts WHERE document_id = ?1")?
        .query_row(params![document], |r| r.get(0))
        .optional()?;
    let Some(packed) = packed.flatten() else {
        return Ok(None);
    };
    let size = zstd::zstd_safe::get_frame_content_size(&packed)
        .ok()
        .flatten()
        .and_then(|n| usize::try_from(n).ok())
        .unwrap_or(MOST_BYTES);
    Ok(zstd::bulk::decompress(&packed, size.min(MOST_BYTES))
        .ok()
        .and_then(|bytes| String::from_utf8(bytes).ok()))
}

/// Let go of what goes beyond `keep`. Needs nothing but the store, so it is done at once.
fn keep_no_more_than(tx: &Connection, keep: Keep) -> Result<()> {
    if keep == Keep::Text {
        return Ok(());
    }
    let of_photos = format!("document_id IN (SELECT id FROM documents WHERE {IS_PHOTO})");
    let texts = tx.execute(
        &format!(
            "UPDATE document_texts SET text = CASE WHEN ?1 AND {of_photos} THEN text END, \
                    kept = 'words' \
              WHERE kept = 'text' OR (NOT ?1 AND text IS NOT NULL)"
        ),
        params![keep == Keep::Words],
    )?;
    if keep == Keep::Words {
        return Ok(());
    }
    // The summary is what the words of these documents are found by again.
    let bare: Vec<(i64, String)> = tx
        .prepare(
            "SELECT f.id, d.stored_summary FROM documents d \
               JOIN chunks f ON f.id = (SELECT id FROM chunks WHERE document_id = d.id \
                                         AND kind = 'leaf' ORDER BY ordinal LIMIT 1) \
              WHERE d.source_type = 'index_only' AND trim(COALESCE(d.stored_summary, '')) <> '' \
                AND NOT EXISTS (SELECT 1 FROM chunks_fts WHERE rowid = f.id)",
        )?
        .query_map([], |r| Ok((r.get(0)?, r.get(1)?)))?
        .collect::<std::result::Result<_, _>>()?;
    for (chunk, summary) in &bare {
        crate::ingest::insert_fts_row(tx, *chunk, summary)?;
    }
    tx.execute_batch(
        "INSERT INTO chunk_words(chunk_words) VALUES ('delete-all'); \
         UPDATE document_texts SET kept = 'nothing';",
    )?;
    if texts > 0 || !bare.is_empty() {
        db::sweep_again(tx)?;
    }
    Ok(())
}

/// A connected document as PM has it that isn't as the choices want it, and has to be read again at its
/// source: more is to be kept of it than is, or PM reads its kind differently now. Only those PM can
/// reach. What a reader that has got better read is added in Rust ([`readers::has_got_better`]). `?1` is what to keep and `?2` whether the rows of a Google Sheet are read.
///
/// Google says in a file's address what it is. An Office file in Drive has one of the same kind, and is
/// read again once for nothing.
const TO_READ_AGAIN: &str = "\
      (?1 = 'words' AND COALESCE(t.kept, 'nothing') = 'nothing') \
      OR (?1 = 'text' AND COALESCE(t.kept, 'nothing') <> 'text') \
      OR (d.external_ref LIKE 'https://docs.google.com/spreadsheets/%' \
          AND COALESCE(t.sheet_rows, 0) <> ?2) \
      OR (d.external_ref LIKE 'https://docs.google.com/document/%' \
          AND COALESCE(t.formatted, 0) = 0)";

/// `seen`: in which pictures the text can be read, and is wanted.
pub(crate) fn to_read_again(conn: &Connection, seen: Pictures) -> Result<Vec<i64>> {
    let choices = Choices::read(conn)?;
    let ids = conn
        .prepare(&format!(
            "SELECT d.id, {TO_READ_AGAIN}, d.read_by \
               FROM documents d LEFT JOIN document_texts t ON t.document_id = d.id \
              WHERE d.source_type = 'index_only' AND d.source_state = 'ok' \
              ORDER BY COALESCE(d.source_modified_at, '') DESC, d.id"
        ))?
        .query_map(params![choices.keep.as_str(), choices.sheet_rows], |r| {
            Ok((r.get(0)?, is_wanted(r, seen)?))
        })?
        .filter_map(|row| match row {
            Ok((id, wanted)) => wanted.then_some(Ok(id)),
            Err(e) => Some(Err(e)),
        })
        .collect::<std::result::Result<_, _>>()?;
    Ok(ids)
}

/// Of a row with [`TO_READ_AGAIN`] and `documents.read_by` after its first column.
fn is_wanted(row: &rusqlite::Row<'_>, seen: Pictures) -> rusqlite::Result<bool> {
    let read_by: Option<String> = row.get(2)?;
    Ok(row.get(1)? || readers::has_got_better(read_by.as_deref(), seen))
}

pub(crate) fn is_to_be_read_again(
    conn: &Connection,
    document: i64,
    seen: Pictures,
) -> Result<bool> {
    let choices = Choices::read(conn)?;
    Ok(conn
        .prepare_cached(&format!(
            "SELECT d.id, {TO_READ_AGAIN}, d.read_by \
               FROM documents d LEFT JOIN document_texts t ON t.document_id = d.id \
              WHERE d.id = ?3 AND d.source_type = 'index_only' AND d.source_state = 'ok'"
        ))?
        .query_row(
            params![choices.keep.as_str(), choices.sheet_rows, document],
            |r| is_wanted(r, seen),
        )
        .optional()?
        .unwrap_or(false))
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::ingest;
    use crate::splitter::{ChunkKind, TokenCounter};

    const KEY: &str = "00112233445566778899aabbccddeeff00112233445566778899aabbccddeeff";
    const SUMMARY: &str = "A handbook for a workshop.";
    const ALL: Pictures = Pictures {
        scans: true,
        photos: true,
        describe: Describing::Off,
    };

    struct Fours;
    impl TokenCounter for Fours {
        fn count(&self, texts: &[&str]) -> Result<Vec<usize>> {
            Ok(texts.iter().map(|t| t.len() / 4 + 1).collect())
        }
    }

    fn store() -> (tempfile::TempDir, Connection) {
        let dir = tempfile::tempdir().unwrap();
        let conn = db::open(&dir.path().join("t.sqlite"), KEY).unwrap();
        (dir, conn)
    }

    fn keeping(conn: &Connection, keep: Keep) {
        let choices = Choices::read(conn).unwrap();
        Choices { keep, ..choices }.write(conn).unwrap();
    }

    fn handbook() -> String {
        format!(
            "# Hours\n\n{}\n\n# Money\n\n{}The deposit is 45 euros.",
            "Open on weekdays and shut on holidays. ".repeat(20),
            "Fees are paid by the month. ".repeat(20)
        )
    }

    /// A connected document without any passages yet.
    fn document(conn: &Connection, address: &str) -> i64 {
        conn.execute(
            "INSERT INTO documents(vault_path, title, content_hash, source_type, source_state, \
                                   source_id, external_ref, stored_summary) \
             VALUES (?1, 'Handbook', ?1, 'index_only', 'ok', ?1, ?1, ?2)",
            params![address, SUMMARY],
        )
        .unwrap();
        conn.last_insert_rowid()
    }

    /// Index `text` as its whole text, as `index_only` does.
    fn read(conn: &Connection, doc: i64, text: &str) {
        let chunks = ingest::split_document(&Fours, text, "Handbook", "seed").unwrap();
        let leaves = chunks.iter().filter(|c| c.kind == ChunkKind::Leaf).count();
        let vectors = vec![vec![0.5; 384]; leaves];
        ingest::replace_chunks(conn, doc, &chunks, &vectors, true, Some(SUMMARY)).unwrap();
        note(conn, doc, text, Some("version 1")).unwrap();
    }

    fn holding(conn: &Connection, index: &str, word: &str) -> usize {
        conn.prepare(&format!(
            "SELECT c.document_id FROM {index} f JOIN chunks c ON c.id = f.rowid WHERE {index} MATCH ?1"
        ))
        .unwrap()
        .query_map(params![word], |r| r.get::<_, i64>(0))
        .unwrap()
        .count()
    }

    fn rows(conn: &Connection, table: &str) -> i64 {
        conn.query_row(&format!("SELECT count(*) FROM {table}"), [], |r| r.get(0))
            .unwrap()
    }

    #[test]
    fn the_choices_stay_as_they_were_made() {
        let (_dir, conn) = store();
        assert_eq!(Choices::read(&conn).unwrap(), Choices::default());
        let chosen = Choices {
            scans: false,
            photos: false,
            describe: Describing::New,
            sheet_rows: false,
            keep: Keep::Text,
        };
        chosen.write(&conn).unwrap();
        assert_eq!(Choices::read(&conn).unwrap(), chosen);
        // A word a newer PM wrote.
        db::set_setting(&conn, KEEP_KEY, "pictures").unwrap();
        assert_eq!(
            Choices::read(&conn).unwrap().keep,
            Choices::default().keep,
            "what this PM doesn't know reads as not chosen"
        );
    }

    #[test]
    fn reading_and_keeping_more_is_never_estimated_to_find_less() {
        for (scans, sheet_rows, keep) in
            (0..2).flat_map(|a| (0..2).flat_map(move |b| (0..3).map(move |c| (a, b, c))))
        {
            let found = FOUND[scans][sheet_rows][keep];
            assert!(found <= 100);
            assert!(found <= FOUND[1][sheet_rows][keep]);
            assert!(found <= FOUND[scans][1][keep]);
            assert!(found <= FOUND[scans][sheet_rows][2]);
        }
    }

    #[test]
    fn each_choice_keeps_what_it_says_and_no_more() {
        for keep in [Keep::Nothing, Keep::Words, Keep::Text] {
            let (_dir, conn) = store();
            keeping(&conn, keep);
            let doc = document(&conn, "gdrive:a@example.com:1");
            read(&conn, doc, &handbook());

            let words = usize::from(keep != Keep::Nothing);
            assert_eq!(holding(&conn, "chunk_words", "deposit"), words, "{keep:?}");
            assert_eq!(holding(&conn, "chunks_fts", "workshop"), 1 - words);
            assert_eq!(holding(&conn, "chunks_fts", "deposit"), 0);
            let text = text_of(&conn, doc).unwrap();
            assert_eq!(text, (keep == Keep::Text).then(handbook));
            // Nothing that can be read anywhere else.
            let readable: i64 = conn
                .query_row(
                    "SELECT count(*) FROM chunks WHERE content LIKE '%deposit%' \
                       OR content LIKE '%weekdays%'",
                    [],
                    |r| r.get(0),
                )
                .unwrap();
            assert_eq!(readable, 0);
            let from_words: Option<String> = conn
                .query_row("SELECT content FROM chunk_words LIMIT 1", [], |r| r.get(0))
                .optional()
                .unwrap()
                .flatten();
            assert_eq!(from_words, None, "the index of words gives no text back");
            assert!(to_read_again(&conn, ALL).unwrap().is_empty());
        }
    }

    #[test]
    fn a_photo_s_text_is_kept_with_its_words() {
        let (_dir, conn) = store();
        let receipt = "## Text\n\nThe deposit is 45 euros.";
        let photo = document(&conn, "gdrive:a@example.com:photo");
        let file = document(&conn, "gdrive:a@example.com:file");
        for (doc, by) in [(photo, "photo 1, ocr 1"), (file, "convert 1, ocr 1")] {
            conn.execute(
                "UPDATE documents SET read_by = ?2 WHERE id = ?1",
                params![doc, by],
            )
            .unwrap();
        }
        let kept = |doc| text_of(&conn, doc).unwrap().is_some();
        let read_both = || {
            read(&conn, photo, receipt);
            read(&conn, file, &handbook());
        };
        keeping(&conn, Keep::Words);
        read_both();
        assert_eq!((kept(photo), kept(file)), (true, false));
        assert!(to_read_again(&conn, ALL).unwrap().is_empty());
        keeping(&conn, Keep::Text);
        read_both();
        assert_eq!((kept(photo), kept(file)), (true, true));
        keeping(&conn, Keep::Words);
        assert_eq!((kept(photo), kept(file)), (true, false));
        // Only a summary means just that.
        keeping(&conn, Keep::Nothing);
        assert_eq!((kept(photo), kept(file)), (false, false));
    }

    #[test]
    fn what_is_no_longer_to_be_kept_goes_at_once() {
        let (_dir, conn) = store();
        keeping(&conn, Keep::Text);
        let doc = document(&conn, "gdrive:a@example.com:1");
        read(&conn, doc, &handbook());

        keeping(&conn, Keep::Words);
        assert_eq!(text_of(&conn, doc).unwrap(), None);
        assert_eq!(holding(&conn, "chunk_words", "deposit"), 1);
        assert!(to_read_again(&conn, ALL).unwrap().is_empty());

        keeping(&conn, Keep::Nothing);
        assert_eq!(rows(&conn, "chunk_words"), 0);
        assert_eq!(
            holding(&conn, "chunks_fts", "workshop"),
            1,
            "found by its summary again"
        );
        assert!(to_read_again(&conn, ALL).unwrap().is_empty());
        // Once more changes nothing: the summary isn't there twice.
        keeping(&conn, Keep::Nothing);
        assert_eq!(rows(&conn, "chunks_fts"), 1);
    }

    #[test]
    fn what_is_to_be_kept_now_is_read_again_and_then_not_any_more() {
        let (_dir, conn) = store();
        keeping(&conn, Keep::Nothing);
        let doc = document(&conn, "gdrive:a@example.com:1");
        read(&conn, doc, &handbook());
        for keep in [Keep::Words, Keep::Text] {
            keeping(&conn, keep);
            assert_eq!(to_read_again(&conn, ALL).unwrap(), [doc], "{keep:?}");
            assert!(is_to_be_read_again(&conn, doc, ALL).unwrap());
            read(&conn, doc, &handbook());
            assert!(!is_to_be_read_again(&conn, doc, ALL).unwrap());
        }
        // One that is gone at its source can't be read.
        keeping(&conn, Keep::Nothing);
        keeping(&conn, Keep::Words);
        conn.execute("UPDATE documents SET source_state = 'source_missing'", [])
            .unwrap();
        assert!(to_read_again(&conn, ALL).unwrap().is_empty());
    }

    #[test]
    fn a_google_sheet_is_read_again_when_its_rows_are_wanted_or_not() {
        let (_dir, conn) = store();
        let sheet = document(
            &conn,
            "https://docs.google.com/spreadsheets/d/1/edit?usp=drivesdk",
        );
        let other = document(&conn, "https://drive.google.com/file/d/2/view");
        read(&conn, sheet, &handbook());
        read(&conn, other, &handbook());
        assert!(to_read_again(&conn, ALL).unwrap().is_empty());
        let without = Choices {
            sheet_rows: false,
            ..Choices::default()
        };
        without.write(&conn).unwrap();
        assert_eq!(to_read_again(&conn, ALL).unwrap(), [sheet]);
    }

    /// What an older PM indexed: a summary, and no note of how it was read.
    #[test]
    fn a_document_of_an_older_pm_is_read_again() {
        let (_dir, conn) = store();
        keeping(&conn, Keep::Nothing);
        let doc = document(&conn, "https://docs.google.com/document/d/1/edit");
        let plain = document(&conn, "https://drive.google.com/file/d/2/view");
        assert_eq!(
            to_read_again(&conn, ALL).unwrap(),
            [doc],
            "for its headings"
        );
        keeping(&conn, Keep::Words);
        assert_eq!(to_read_again(&conn, ALL).unwrap(), [doc, plain]);
    }

    #[test]
    fn what_is_kept_goes_with_the_document() {
        let (_dir, conn) = store();
        keeping(&conn, Keep::Text);
        let gone = document(&conn, "gdrive:a@example.com:1");
        let stays = document(&conn, "gdrive:a@example.com:2");
        read(&conn, gone, &handbook());
        read(&conn, stays, &handbook());
        ingest::delete_document(&conn, gone).unwrap();
        assert_eq!(rows(&conn, "document_texts"), 1);
        assert_eq!(
            rows(&conn, "chunk_words"),
            rows(&conn, "chunks WHERE kind = 'leaf'")
        );
        assert_eq!(text_of(&conn, stays).unwrap(), Some(handbook()));

        // And what it said before goes when it is read again.
        read(&conn, stays, "# New\n\nNothing about money.");
        assert_eq!(holding(&conn, "chunk_words", "deposit"), 0);
        assert_eq!(rows(&conn, "document_texts"), 1);

        forget_all(&conn).unwrap();
        assert_eq!(
            rows(&conn, "chunk_words") + rows(&conn, "document_texts"),
            0
        );
    }

    /// Every place that deletes a document's chunks by itself has to let go of its words first: they are
    /// found by the chunks, and nothing else would ever take them out.
    #[test]
    fn nothing_deletes_the_chunks_of_a_connected_file_and_leaves_its_words() {
        let sources = [
            ("ingest.rs", include_str!("ingest.rs")),
            ("index_only.rs", include_str!("index_only.rs")),
            ("drive.rs", include_str!("drive.rs")),
            ("onedrive.rs", include_str!("onedrive.rs")),
            ("localfolder.rs", include_str!("localfolder.rs")),
        ];
        for (name, source) in sources {
            let code = source.split("#[cfg(test)]\nmod ").next().unwrap();
            for (at, _) in code.match_indices("DELETE FROM chunks") {
                let before = code[..at]
                    .rfind("\npub")
                    .max(code[..at].rfind("\nfn "))
                    .unwrap();
                let after = code[at..].find("\n}\n").map_or(code.len(), |n| at + n);
                assert!(
                    code[before..after].contains("kept_text::forget"),
                    "{name}: {}",
                    code[before..].lines().nth(1).unwrap_or_default()
                );
            }
        }
    }
}
