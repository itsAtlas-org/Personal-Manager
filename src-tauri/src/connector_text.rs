// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

//! The text behind a match in a connected file, for one answer (#1451).
//!
//! Unless the person chose to keep it (`kept_text`), PM has no copy of the text of a Drive, OneDrive or
//! watched-folder document: its chunks have their vectors, and for text one summary of the whole document.
//! A search finds the right chunk, and then the reranker and
//! the model are shown the summary, where the detail asked about usually isn't. So for an answer PM reads
//! the best few of those documents again at their source and puts the passages themselves in the
//! summary's place. What is read is used for that answer and dropped: nothing here writes. Where PM keeps
//! the text, every match gets its passage from it, and nothing is fetched.
//!
//! Every way this can fail (offline, signed out, removed, too large, too slow) leaves the summary, which
//! is what the answer had before.

use std::collections::{HashMap, HashSet};
use std::time::Duration;

use rusqlite::{params, Connection, OptionalExtension};

use crate::error::{Error, Result};
use crate::file_reading::page_of;
use crate::fts_segment::fts_tokens;
use crate::index_only::{pointer_content_hash, SourceState};
use crate::ingest;
use crate::retrieval::RetrievedChunk;
use crate::splitter::{ChunkKind, TokenCounter};

/// How many documents one answer reads, all its searches together. Each is a download, and often a
/// conversion, that the person waits for; they are read at the same time, within [`TIME_LIMIT`]. An
/// unread one is judged by its opening alone, so it loses its place even where its chunk matched best.
/// Measured with the files described at `retrieval::MIN_DECAY`: four find the answer to 3 more of 100
/// questions than two.
const DOCS_READ: usize = 4;

/// How long the reading may hold up an answer, all documents together.
const TIME_LIMIT: Duration = Duration::from_secs(6);

/// The most a document may be to be read while somebody waits: its passages (about 100 pages' worth) and
/// its bytes. A conversion can't be stopped half-way, and the reranker waits behind it.
const MOST_PASSAGES: i64 = 150;
const MOST_BYTES: i64 = 10 * 1024 * 1024;

/// How many scanned pages one answer reads, all its documents together. Each takes a second or more, one
/// after the other, so more wouldn't be done within [`TIME_LIMIT`].
const PAGES_READ: usize = 3;

/// How many passages of a document are added for the question's own words. The keyword search has only
/// the summary to go on, so a name or a number deep in the text is found nowhere else.
const BY_WORDS: usize = 3;

/// Put the passages that matched in the place of the summary, for the connected documents worth reading
/// for this answer. One pool for each search the answer makes (`retrieval::searches_for`), each with its
/// text; a document that is in two of them is read once. Blocking, and off the DB lock but for short
/// reads: called where the query was embedded, before the rerank. `read` gives a document's text, of a
/// scan only the pages it is given.
pub(crate) fn read_into<F>(
    state: &crate::AppState,
    counter: &dyn TokenCounter,
    searches: &[crate::retrieval::Search],
    pools: Vec<Vec<RetrievedChunk>>,
    k: usize,
    mut read: impl FnMut(i64, Vec<usize>) -> F,
) -> Result<Vec<Vec<RetrievedChunk>>>
where
    F: std::future::Future<Output = Result<String>> + Send + 'static,
{
    let typed = searches.first().map_or("", |s| s.text.as_str());
    let pools = with_kept(&*state.conn()?, pools)?;
    let docs = worth_reading(&*state.conn()?, typed, &pools, k)?;
    if docs.is_empty() {
        return Ok(pools);
    }
    let mut pages = pages_found(&docs, &pools);
    let texts = tauri::async_runtime::block_on(read_all(&docs, |id| {
        read(id, pages.remove(&id).unwrap_or_default())
    }));
    searches
        .iter()
        .zip(pools)
        .map(|(search, pool)| with_passages(|| state.conn(), counter, &search.text, pool, &texts))
        .collect()
}

/// Each match in a document whose text PM keeps gets its own passage.
fn with_kept(
    conn: &Connection,
    mut pools: Vec<Vec<RetrievedChunk>>,
) -> Result<Vec<Vec<RetrievedChunk>>> {
    let mut passages: HashMap<i64, HashMap<i64, Passage>> = HashMap::new();
    for chunk in pools.iter_mut().flatten().filter(|c| c.summary_only) {
        let doc = chunk.document_id;
        if let std::collections::hash_map::Entry::Vacant(unread) = passages.entry(doc) {
            let stored = match crate::kept_text::text_of(conn, doc)? {
                Some(text) => stored_passages(conn, doc, &text)?.unwrap_or_default(),
                None => Vec::new(),
            };
            unread.insert(
                stored
                    .into_iter()
                    .filter_map(|p| Some((p.chunk?, p)))
                    .collect(),
            );
        }
        if let Some(own) = passages[&doc].get(&chunk.chunk_id) {
            chunk.content.clone_from(&own.text);
            chunk.summary_only = false;
        }
    }
    Ok(pools)
}

/// The scanned pages to read of each of `docs`: those the best matches are on, [`PAGES_READ`] in all.
fn pages_found(docs: &[i64], pools: &[Vec<RetrievedChunk>]) -> HashMap<i64, Vec<usize>> {
    let longest = pools.iter().map(Vec::len).max().unwrap_or(0);
    let in_turns =
        (0..longest).flat_map(|place| pools.iter().filter_map(move |pool| pool.get(place)));
    let mut pages: HashMap<i64, Vec<usize>> = HashMap::new();
    let mut left = PAGES_READ;
    for chunk in in_turns.filter(|c| docs.contains(&c.document_id)) {
        let Some(page) = chunk.heading.as_deref().and_then(page_of) else {
            continue;
        };
        let of_doc = pages.entry(chunk.document_id).or_default();
        if left > 0 && !of_doc.contains(&page) {
            of_doc.push(page);
            left -= 1;
        }
    }
    pages
}

/// Read each document at the same time, and keep what came back in time.
async fn read_all<F>(docs: &[i64], mut read: impl FnMut(i64) -> F) -> HashMap<i64, String>
where
    F: std::future::Future<Output = Result<String>> + Send + 'static,
{
    let until = tokio::time::Instant::now() + TIME_LIMIT;
    let reading: Vec<_> = docs
        .iter()
        .map(|&id| (id, tokio::spawn(read(id))))
        .collect();
    let mut texts = HashMap::new();
    for (id, mut task) in reading {
        match tokio::time::timeout_at(until, &mut task).await {
            Ok(Ok(Ok(text))) => {
                texts.insert(id, text);
            }
            // The reason stays out of the log: it can name the file.
            Ok(_) => eprintln!("connector-text: document {id} couldn't be read; using its summary"),
            Err(_) => {
                // Before it gets to the conversion, which would hold up the rerank.
                task.abort();
                eprintln!("connector-text: document {id} took too long; using its summary");
            }
        }
    }
    texts
}

/// The connected documents to read for an answer: the best ones by each search's own order, in turns,
/// and only if one of their chunks came in its first `k`, so a document that will hardly be used isn't
/// downloaded.
fn worth_reading(
    conn: &Connection,
    typed: &str,
    pools: &[Vec<RetrievedChunk>],
    k: usize,
) -> Result<Vec<i64>> {
    // Sent with no files at all while the confidence gate is on.
    if crate::retrieval::is_small_talk(typed) {
        return Ok(Vec::new());
    }
    let mut docs: Vec<i64> = Vec::new();
    let in_turns = (0..k).flat_map(|place| pools.iter().filter_map(move |pool| pool.get(place)));
    for chunk in in_turns.filter(|c| c.summary_only) {
        if docs.len() == DOCS_READ {
            break;
        }
        if !docs.contains(&chunk.document_id) && can_be_read(conn, chunk.document_id)? {
            docs.push(chunk.document_id);
        }
    }
    Ok(docs)
}

fn can_be_read(conn: &Connection, doc: i64) -> Result<bool> {
    let Some(place) = crate::locations::fetchable(conn, doc)? else {
        return Ok(false);
    };
    if place.state != SourceState::Ok {
        return Ok(false);
    }
    // A file with no size is one made on request (a Google document), which its provider caps itself.
    Ok(conn.query_row(
        "SELECT COALESCE(source_size_bytes, 0) <= ?2 \
           AND (SELECT count(*) FROM chunks WHERE document_id = ?1 AND kind = 'leaf') <= ?3 \
         FROM documents WHERE id = ?1",
        params![doc, MOST_BYTES, MOST_PASSAGES],
        |r| r.get(0),
    )?)
}

/// One piece of a document's text, as the splitter cut it.
pub(crate) struct Passage {
    /// The stored chunk it is the text of, when the text is still the one that was indexed.
    pub(crate) chunk: Option<i64>,
    pub(crate) heading: Option<String>,
    pub(crate) text: String,
}

/// [`read_into`] once the texts are there. A chunk the search found gets its own text; passages that
/// hold the question's words join at the end, behind everything the search ranked, for the reranker to
/// judge.
fn with_passages<C: std::ops::Deref<Target = Connection>>(
    conn: impl Fn() -> Result<C>,
    counter: &dyn TokenCounter,
    query: &str,
    mut pool: Vec<RetrievedChunk>,
    texts: &HashMap<i64, String>,
) -> Result<Vec<RetrievedChunk>> {
    let mut docs: Vec<i64> = Vec::new();
    for chunk in &pool {
        if texts.contains_key(&chunk.document_id) && !docs.contains(&chunk.document_id) {
            docs.push(chunk.document_id);
        }
    }
    let mut joining: Vec<RetrievedChunk> = Vec::new();
    for doc in docs {
        let text = &texts[&doc];
        let (stored, leaves) = {
            let conn = conn()?;
            (stored_passages(&conn, doc, text)?, leaf_ids(&conn, doc)?)
        };
        let Some(like) = pool.iter().find(|c| c.document_id == doc).cloned() else {
            continue;
        };
        let as_chunk = |id: i64, ordinal: i64, passage: &Passage| RetrievedChunk {
            chunk_id: id,
            ordinal,
            heading: passage.heading.clone(),
            content: passage.text.clone(),
            summary_only: false,
            ..like.clone()
        };
        let found: HashSet<i64> = pool
            .iter()
            .filter(|c| c.document_id == doc)
            .map(|c| c.chunk_id)
            .collect();

        if let Some(passages) = stored {
            for slot in pool.iter_mut().filter(|c| c.document_id == doc) {
                let own = passages.iter().find(|p| p.chunk == Some(slot.chunk_id));
                if let Some(own) = own {
                    *slot = as_chunk(slot.chunk_id, slot.ordinal, own);
                }
            }
            for at in by_words(query, &passages) {
                let id = passages[at].chunk.filter(|id| !found.contains(id));
                if let Some((id, ordinal)) = id.and_then(|id| leaves.iter().find(|l| l.0 == id)) {
                    joining.push(as_chunk(*id, *ordinal, &passages[at]));
                }
            }
        } else {
            // The file changed since it was indexed, or is converted a little differently now, so where
            // the matched chunks were says nothing about this text. Its passages are chosen by their
            // words alone, and each borrows the number of one of the document's chunks, the ones the
            // search found first: an answer needs them to be the document's own, and different.
            let cut = match ingest::split_document(counter, text, &like.title, "") {
                Ok(cut) => cut,
                Err(e) => {
                    eprintln!(
                        "connector-text: document {doc} couldn't be split ({e}); using its summary"
                    );
                    continue;
                }
            };
            let passages: Vec<Passage> = cut
                .into_iter()
                .filter(|c| c.kind == ChunkKind::Leaf)
                .map(|c| Passage {
                    chunk: None,
                    heading: c.heading,
                    text: c.display_content,
                })
                .collect();
            let chosen = by_words(query, &passages);
            if chosen.is_empty() {
                continue;
            }
            let mut ids = leaves.clone();
            ids.sort_by_key(|(id, _)| !found.contains(id));
            let mut chosen = ids
                .into_iter()
                .zip(chosen)
                .map(|((id, ordinal), at)| as_chunk(id, ordinal, &passages[at]));
            // The first takes the document's place in the order; the search's other finds go, being
            // places in a text that is no longer there.
            let first = pool.iter().position(|c| c.document_id == doc);
            if let (Some(first), Some(best)) = (first, chosen.next()) {
                pool.retain(|c| c.document_id != doc);
                // Nothing of the document came before its first, so its place is still that one.
                pool.insert(first, best);
                joining.extend(chosen);
            }
        }
    }
    pool.extend(joining);
    Ok(pool)
}

/// The document's passages cut out of `text` where the index says they are, or `None` when `text` isn't
/// the one that was indexed.
fn stored_passages(conn: &Connection, doc: i64, text: &str) -> Result<Option<Vec<Passage>>> {
    if !is_the_indexed_text(conn, doc, text)? {
        return Ok(None);
    }
    let mut stmt = conn.prepare(
        "SELECT id, heading, start_offset, end_offset FROM chunks \
         WHERE document_id = ?1 AND kind = 'leaf' ORDER BY ordinal",
    )?;
    let rows = stmt.query_map(params![doc], |r| {
        Ok((
            r.get::<_, i64>(0)?,
            r.get::<_, Option<String>>(1)?,
            r.get::<_, Option<i64>>(2)?,
            r.get::<_, Option<i64>>(3)?,
        ))
    })?;
    let mut passages = Vec::new();
    for row in rows {
        let (id, heading, start, end) = row?;
        let place = |offset: Option<i64>| offset.and_then(|o| usize::try_from(o).ok());
        let cut = place(start)
            .zip(place(end))
            .and_then(|(from, to)| text.get(from..to));
        if let Some(cut) = cut {
            passages.push(Passage {
                chunk: Some(id),
                heading,
                text: cut.trim().to_string(),
            });
        }
    }
    Ok(Some(passages))
}

/// Whether `text` is, to the byte, what this index-only document's chunks were cut from. Its
/// `content_hash` is the digest of the indexed text with its id ([`pointer_content_hash`]), so the
/// chunks' offsets mean something in `text` exactly when the two agree.
pub(crate) fn is_the_indexed_text(conn: &Connection, doc: i64, text: &str) -> Result<bool> {
    let row: Option<(Option<String>, Option<String>)> = conn
        .query_row(
            "SELECT source_id, content_hash FROM documents WHERE id = ?1",
            params![doc],
            |r| Ok((r.get(0)?, r.get(1)?)),
        )
        .optional()
        .map_err(Error::from)?;
    Ok(match row {
        Some((Some(source), Some(stored))) => pointer_content_hash(&source, text) == stored,
        _ => false,
    })
}

fn leaf_ids(conn: &Connection, doc: i64) -> Result<Vec<(i64, i64)>> {
    let mut stmt = conn.prepare(
        "SELECT id, ordinal FROM chunks WHERE document_id = ?1 AND kind = 'leaf' ORDER BY ordinal",
    )?;
    let rows = stmt.query_map(params![doc], |r| Ok((r.get(0)?, r.get(1)?)))?;
    Ok(rows.collect::<std::result::Result<_, _>>()?)
}

/// The passages that hold most of the question's words, at most [`BY_WORDS`], best first. A word counts
/// for more the fewer passages have it, so the words of every sentence decide nothing.
pub(crate) fn by_words(query: &str, passages: &[Passage]) -> Vec<usize> {
    let words = |text: &str| -> HashSet<String> {
        fts_tokens(text).iter().map(|w| w.to_lowercase()).collect()
    };
    let held: Vec<HashSet<String>> = passages
        .iter()
        .map(|p| {
            words(&format!(
                "{} {}",
                p.heading.as_deref().unwrap_or(""),
                p.text
            ))
        })
        .collect();
    let mut scores = vec![0.0f64; passages.len()];
    for word in words(query) {
        let with = held.iter().filter(|h| h.contains(&word)).count();
        if with == 0 {
            continue;
        }
        let worth = (1.0 + (passages.len() - with) as f64 / with as f64).ln();
        for (score, held) in scores.iter_mut().zip(&held) {
            if held.contains(&word) {
                *score += worth;
            }
        }
    }
    let mut order: Vec<usize> = (0..passages.len()).collect();
    // A text of one passage has no rare words, and is all there is to show.
    order.retain(|&i| scores[i] > 0.0 || passages.len() == 1);
    order.sort_by(|&a, &b| scores[b].total_cmp(&scores[a]).then(a.cmp(&b)));
    order.truncate(BY_WORDS);
    order
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::retrieval::{self, Filters, RetrieveQuery, Strategy};

    const KEY: &str = "00112233445566778899aabbccddeeff00112233445566778899aabbccddeeff";
    const SOURCE: &str = "gdrive:someone@example.com:FILE1";

    /// Four characters are a token.
    struct Fours;
    impl TokenCounter for Fours {
        fn count(&self, texts: &[&str]) -> Result<Vec<usize>> {
            Ok(texts.iter().map(|t| t.len() / 4 + 1).collect())
        }
    }

    /// A vector per topic, so that the search finds what a test says it finds.
    fn vector(topic: usize) -> Vec<f32> {
        let mut v = vec![0.0; 384];
        v[topic] = 1.0;
        v
    }

    fn store() -> (tempfile::TempDir, Connection) {
        let dir = tempfile::tempdir().unwrap();
        let conn = crate::db::open(&dir.path().join("t.sqlite"), KEY).unwrap();
        (dir, conn)
    }

    /// A handbook of six long sections. Only the fifth says what the deposit is.
    fn handbook() -> String {
        let section = |title: &str, line: &str| format!("# {title}\n\n{}", line.repeat(12));
        [
            section(
                "Welcome",
                "This handbook says how the workshop is run day to day. ",
            ),
            section(
                "Opening hours",
                "The doors are open on weekdays and shut on holidays. ",
            ),
            section(
                "Tools",
                "Every tool goes back on its hook when you are done. ",
            ),
            section(
                "Safety",
                "Wear glasses at the lathe and tie back loose sleeves. ",
            ),
            section(
                "Money",
                "The key deposit is 45 euros, paid back on return. ",
            ),
            section(
                "Leaving",
                "Clear your shelf in the last week you are a member. ",
            ),
        ]
        .join("\n\n")
    }

    /// Index `text` as a connected document, as PM does: the vectors of its chunks, and no text but its
    /// opening. `topic` gives each chunk's vector, by its number.
    fn connected(
        conn: &Connection,
        source: &str,
        text: &str,
        topic: impl Fn(usize) -> usize,
    ) -> i64 {
        conn.execute(
            "INSERT INTO documents(vault_path, title, content_hash, source_type, source_state, \
                                   source_id, stored_summary) \
             VALUES (?1, 'Handbook', ?2, 'index_only', 'ok', ?1, ?3)",
            params![
                source,
                pointer_content_hash(source, text),
                text.chars().take(80).collect::<String>()
            ],
        )
        .unwrap();
        let doc = conn.last_insert_rowid();
        crate::locations::record(
            conn,
            doc,
            &crate::locations::Location {
                source_id: source.into(),
                state: SourceState::Ok,
                external_ref: None,
                source_modified_at: None,
                source_content_hash: None,
                source_parent_folder_id: None,
                source_parent_folder_name: None,
                source_folder_path: None,
                anchor: true,
            },
        )
        .unwrap();
        let chunks = ingest::split_document(&Fours, text, "Handbook", "seed").unwrap();
        let leaves = chunks.into_iter().filter(|c| c.kind == ChunkKind::Leaf);
        for (n, chunk) in leaves.enumerate() {
            conn.execute(
                "INSERT INTO chunks(document_id, ordinal, heading, content, char_count, kind, \
                                    start_offset, end_offset) \
                 VALUES (?1, ?2, ?3, '(body available at the source)', 1, 'leaf', ?4, ?5)",
                params![
                    doc,
                    n as i64,
                    chunk.heading,
                    chunk.start_offset as i64,
                    chunk.end_offset as i64
                ],
            )
            .unwrap();
            conn.execute(
                "INSERT INTO chunk_vec(rowid, embedding) VALUES (last_insert_rowid(), ?1)",
                params![ingest::embedding_blob(&vector(topic(n)))],
            )
            .unwrap();
        }
        doc
    }

    fn search(conn: &Connection, text: &str, topic: usize, k: usize) -> Vec<RetrievedChunk> {
        let query = RetrieveQuery {
            text,
            embedding: &vector(topic),
            k,
            filters: Filters::default(),
            strategy: Strategy::HybridRrf,
        };
        retrieval::retrieve_fused(conn, &query).unwrap()
    }

    /// Scores a passage by the share of the question's words it holds.
    struct ByWords;
    impl retrieval::Reranker for ByWords {
        fn scores(&self, query: &str, passages: &[&str]) -> Result<Option<Vec<f32>>> {
            let asked: Vec<String> = fts_tokens(&query.to_lowercase());
            Ok(Some(
                passages
                    .iter()
                    .map(|p| {
                        let held = fts_tokens(&p.to_lowercase());
                        asked.iter().filter(|w| held.contains(w)).count() as f32
                    })
                    .collect(),
            ))
        }
    }

    fn answer(
        conn: &Connection,
        query: &str,
        pool: Vec<RetrievedChunk>,
        texts: HashMap<i64, String>,
    ) -> Vec<RetrievedChunk> {
        let pool = with_passages(|| Ok(conn), &Fours, query, pool, &texts).unwrap();
        retrieval::rerank_and_select(Some(&ByWords), query, pool, 6)
            .unwrap()
            .0
    }

    #[test]
    fn a_detail_deep_in_a_connected_file_reaches_the_answer() {
        let (_dir, conn) = store();
        let text = handbook();
        // The search's vectors find sections four and five.
        let doc = connected(&conn, SOURCE, &text, |n| {
            if n == 3 || n == 4 {
                0
            } else {
                n + 5
            }
        });
        let query = "How much is the key deposit?";
        let pool = search(&conn, query, 0, 6);
        assert_eq!(
            worth_reading(&conn, query, std::slice::from_ref(&pool), 6).unwrap(),
            [doc]
        );

        // Before, and still when the file can't be read: the opening of the file, once.
        let offline = answer(&conn, query, pool.clone(), HashMap::new());
        assert_eq!(offline.len(), 1);
        assert!(offline[0].summary_only && !offline[0].content.contains("45"));

        let read = answer(&conn, query, pool, HashMap::from([(doc, text)]));
        assert!(read[0].content.contains("The key deposit is 45 euros"));
        assert_eq!(read[0].heading.as_deref(), Some("Money"));
        assert!(read.iter().all(|c| !c.summary_only && c.document_id == doc));
        let ids: HashSet<i64> = read.iter().map(|c| c.chunk_id).collect();
        assert_eq!(ids.len(), read.len(), "no passage twice");
    }

    #[test]
    fn a_file_whose_text_is_kept_is_answered_from_it_and_not_fetched() {
        let (_dir, conn) = store();
        crate::kept_text::Choices {
            keep: crate::kept_text::Keep::Text,
            ..Default::default()
        }
        .write(&conn)
        .unwrap();
        let doc = connected(
            &conn,
            SOURCE,
            &handbook(),
            |n| if n == 4 { 0 } else { n + 5 },
        );
        let query = "How much is the key deposit?";
        let found = || vec![search(&conn, query, 0, 6)];
        let as_found = found();
        assert!(with_kept(&conn, found()).unwrap()[0]
            .iter()
            .all(|c| c.summary_only));

        crate::kept_text::note(&conn, doc, &handbook(), None).unwrap();
        let pools = with_kept(&conn, found()).unwrap();
        assert!(pools[0][0].content.contains("The key deposit is 45 euros"));
        assert!(pools[0].iter().all(|c| !c.summary_only));
        let order = |pool: &[RetrievedChunk]| pool.iter().map(|c| c.chunk_id).collect::<Vec<_>>();
        assert_eq!(order(&pools[0]), order(&as_found[0]), "nothing joins");
        assert!(worth_reading(&conn, query, &pools, 6).unwrap().is_empty());

        // A text that isn't the one the passages were cut from says nothing about where they are.
        crate::kept_text::note(&conn, doc, "Something else entirely.", None).unwrap();
        assert!(with_kept(&conn, found()).unwrap()[0]
            .iter()
            .all(|c| c.summary_only));
    }

    #[test]
    fn of_scans_only_the_pages_that_were_found_are_read_and_few() {
        let (_dir, conn) = store();
        let scan: String = (1..=6)
            .map(|n| format!("## Page {n}\n\n{}\n\n", "Words on a page. ".repeat(20)))
            .collect();
        let doc = connected(&conn, SOURCE, &scan, |_| 0);
        let written = connected(
            &conn,
            "gdrive:someone@example.com:FILE2",
            &handbook(),
            |_| 0,
        );
        let pools = vec![search(&conn, "words", 0, 20)];
        let pages = pages_found(&[doc, written], &pools);
        let of_scan = &pages[&doc];
        assert_eq!(of_scan.len(), PAGES_READ);
        assert!(of_scan.iter().all(|page| *page < 6));
        assert!(!pages.contains_key(&written));
    }

    #[test]
    fn a_passage_the_vectors_missed_is_found_by_its_words() {
        let (_dir, conn) = store();
        let text = handbook();
        // Only the first section is near the question.
        let doc = connected(&conn, SOURCE, &text, |n| n);
        let query = "key deposit";
        let pool: Vec<_> = search(&conn, query, 0, 6).into_iter().take(1).collect();
        let read = answer(&conn, query, pool, HashMap::from([(doc, text)]));
        assert!(read[0].content.contains("45 euros"));
    }

    #[test]
    fn a_file_that_changed_since_it_was_indexed_is_answered_from_what_it_says_now() {
        let (_dir, conn) = store();
        let doc = connected(&conn, SOURCE, &handbook(), |n| if n < 4 { 0 } else { n });
        let now = format!("# New\n\nA note.\n\n{}", handbook().replace("45", "60"));
        let query = "How much is the key deposit?";
        let read = answer(
            &conn,
            query,
            search(&conn, query, 0, 6),
            HashMap::from([(doc, now)]),
        );
        assert!(read[0].content.contains("60 euros"));
        let ids: HashSet<i64> = read.iter().map(|c| c.chunk_id).collect();
        assert_eq!(ids.len(), read.len());
        assert!(read.iter().all(|c| !c.summary_only));
    }

    #[test]
    fn a_connected_file_takes_one_place_and_leaves_a_stored_one_alone() {
        let (_dir, conn) = store();
        // Thirty chunks alike, more than the pool holds.
        let long = (0..30)
            .map(|n| format!("# Part {n}\n\n{}", "Words about nothing much. ".repeat(10)))
            .collect::<Vec<_>>()
            .join("\n\n");
        connected(&conn, SOURCE, &long, |_| 0);
        for n in 0..3 {
            let title = format!("Stored {n}");
            conn.execute(
                "INSERT INTO documents(vault_path, title, content_hash) VALUES (?1, ?1, ?1)",
                params![title],
            )
            .unwrap();
            let doc = conn.last_insert_rowid();
            conn.execute(
                "INSERT INTO chunks(document_id, ordinal, content, char_count) VALUES (?1, 0, ?2, 1)",
                params![doc, format!("deposit {n}")],
            )
            .unwrap();
            conn.execute(
                "INSERT INTO chunks_fts(rowid, content) VALUES (last_insert_rowid(), ?1)",
                params![format!("deposit {n}")],
            )
            .unwrap();
        }
        let pool = search(&conn, "deposit", 0, 6);
        let (found, _) = retrieval::rerank_and_select(None, "deposit", pool, 6).unwrap();
        let titles: Vec<&str> = found.iter().map(|c| c.title.as_str()).collect();
        assert_eq!(titles.iter().filter(|t| **t == "Handbook").count(), 1);
        assert_eq!(
            titles.len(),
            4,
            "every stored document is there: {titles:?}"
        );
    }

    #[test]
    fn only_a_file_worth_the_wait_is_read() {
        let (_dir, conn) = store();
        let text = handbook();
        let docs: Vec<i64> = (0..5)
            .map(|n| connected(&conn, &format!("{SOURCE}{n}"), &text, |_| 0))
            .collect();
        let query = "How much is the key deposit?";
        let pool = |conn: &Connection| vec![search(conn, query, 0, 20)];
        assert_eq!(
            worth_reading(&conn, query, &pool(&conn), 20).unwrap().len(),
            DOCS_READ
        );
        assert!(worth_reading(&conn, "thanks!", &pool(&conn), 20)
            .unwrap()
            .is_empty());
        // Not one that is gone or out of reach, and not one that is too big.
        let set = |sql: &str, doc: i64| conn.execute(sql, params![doc]).unwrap();
        set(
            "UPDATE document_locations SET source_state = 'unreachable' WHERE document_id = ?1",
            docs[0],
        );
        set(
            "UPDATE documents SET source_size_bytes = 99999999 WHERE id = ?1",
            docs[1],
        );
        let mut read = worth_reading(&conn, query, &pool(&conn), 20).unwrap();
        read.sort_unstable();
        assert_eq!(read, docs[2..]);
    }

    #[test]
    fn two_searches_of_one_message_take_turns_at_what_is_read() {
        let (_dir, conn) = store();
        let docs: Vec<i64> = (0..8)
            .map(|n| connected(&conn, &format!("{SOURCE}{n}"), &handbook(), |_| n))
            .collect();
        let chunk_of = |doc: i64| {
            let pool = search(&conn, "", usize::try_from(doc - docs[0]).unwrap(), 20);
            pool.into_iter().find(|c| c.document_id == doc).unwrap()
        };
        let pool = |of: &[usize]| of.iter().map(|n| chunk_of(docs[*n])).collect::<Vec<_>>();
        let pools = [pool(&[0, 1, 2, 3]), pool(&[4, 0, 5, 6])];
        assert_eq!(
            worth_reading(&conn, "and when does it end?", &pools, 6).unwrap(),
            [docs[0], docs[4], docs[1], docs[2]]
        );
    }

    #[tokio::test(start_paused = true)]
    async fn a_slow_file_and_a_failing_one_dont_hold_up_the_answer() {
        let started = tokio::time::Instant::now();
        let texts = read_all(&[1, 2, 3], |id| async move {
            match id {
                1 => Ok("here".to_string()),
                2 => Err(Error::Other("signed out".into())),
                _ => {
                    tokio::time::sleep(Duration::from_secs(60)).await;
                    Ok("too late".to_string())
                }
            }
        })
        .await;
        assert_eq!(texts, HashMap::from([(1, "here".to_string())]));
        assert_eq!(started.elapsed(), TIME_LIMIT);
    }
}
