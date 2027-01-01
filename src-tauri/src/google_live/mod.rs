// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

//! Searching Google Drive itself for one question, through Google's own MCP server, beside what PM has
//! indexed. It finds what was never chosen for PM's sync, and what changed since.
//!
//! It is off until the person links an account for it. The question's own naming words go to Google and
//! nothing else does ([`drive::words_of`]); what comes back is used for that answer and dropped. Nothing
//! here is filed, indexed or embedded: what stays of a file is its title and its link among the answer's
//! sources. PM calls reading tools only ([`mcp::Tool`]).
//!
//! Every way this can fail leaves the answer what it would have been without it.

mod drive;
mod mcp;

use std::collections::HashSet;
use std::time::Duration;

use rusqlite::{params, Connection, OptionalExtension};
use tokio::time::Instant;

use crate::connector_text::{by_words, Passage};
use crate::error::{Error, Result};
use crate::retrieval::{RetrievedChunk, SOURCE_TYPE_ONLINE};
use crate::splitter::{ChunkKind, TokenCounter};
use crate::{db, ingest, secrets};
use drive::FileFound;

pub(crate) const PROVIDER: &str = "google";
/// What such an account's row is called among a Google account's services.
pub(crate) const SERVICE: &str = "live";

/// The setting behind the switch. Linking an account turns it on.
const SWITCH: &str = "google_live_search";

/// Where a file is, as an answer's sources say it.
const PLACE: &str = "Google Drive";

/// How many passages of one file an answer may get.
const PASSAGES: usize = 3;

/// The ids of what has no row in PM begin here and go down, clear of the web results' ([`RetrievedChunk`]).
const STAND_INS: i64 = -1_000_000;

// --- accounts ---

/// An account PM may search.
#[derive(Clone, Debug, PartialEq, Eq, serde::Serialize)]
pub struct LiveAccount {
    pub email: String,
    /// 'ok', 'unreachable' when the sign-in has to be made anew, 'error' when Google refused the last
    /// search for another reason.
    pub state: String,
}

pub(crate) fn row_id(email: &str) -> String {
    format!("glive:{}", email.to_lowercase())
}

pub(crate) fn token_key(email: &str) -> String {
    secrets::token_key_for(PROVIDER, SERVICE, &email.to_lowercase())
        .expect("google/live is a token-bearing pair")
}

pub(crate) fn accounts(conn: &Connection) -> Result<Vec<LiveAccount>> {
    let mut stmt = conn.prepare(
        "SELECT account_email, state FROM connector_sources \
         WHERE provider = ?1 AND service = ?2 AND account_email IS NOT NULL ORDER BY created_at, id",
    )?;
    let rows = stmt.query_map(params![PROVIDER, SERVICE], |r| {
        Ok(LiveAccount {
            email: r.get(0)?,
            state: r.get(1)?,
        })
    })?;
    Ok(rows.collect::<std::result::Result<_, _>>()?)
}

pub(crate) fn link(conn: &Connection, email: &str) -> Result<()> {
    let email = email.to_lowercase();
    conn.execute(
        "INSERT INTO connector_sources(id, provider, service, label, account_email) \
         VALUES (?1, ?2, ?3, ?4, ?4) ON CONFLICT(id) DO UPDATE SET state = 'ok'",
        params![row_id(&email), PROVIDER, SERVICE, email],
    )?;
    Ok(())
}

pub(crate) fn unlink(conn: &Connection, email: &str) -> Result<()> {
    conn.execute(
        "DELETE FROM connector_sources WHERE id = ?1",
        [row_id(email)],
    )?;
    Ok(())
}

/// Keep what became of a search, for Settings. Being offline says nothing of an account.
pub(crate) fn note(conn: &Connection, email: &str, outcome: &Result<()>) -> Result<()> {
    let state = match outcome {
        Ok(()) => "ok",
        Err(Error::Reauth(_)) => "unreachable",
        Err(Error::Google(_)) => "error",
        Err(_) => return Ok(()),
    };
    conn.execute(
        "UPDATE connector_sources SET state = ?2 WHERE id = ?1 AND state <> ?2",
        params![row_id(email), state],
    )?;
    Ok(())
}

pub(crate) fn is_on(conn: &Connection) -> Result<bool> {
    db::get_bool(conn, SWITCH, false)
}

pub(crate) fn turn(conn: &Connection, on: bool) -> Result<()> {
    db::set_bool(conn, SWITCH, on)
}

/// Ask Google for one file as `email`, for the person to see whether searching works.
pub(crate) async fn check(email: &str) -> Result<()> {
    let one = serde_json::json!({ "pageSize": 1, "excludeContentSnippets": true });
    let wait = Duration::from_secs(20);
    mcp::call(&token_key(email), mcp::Tool::SearchFiles, one, wait)
        .await
        .map(drop)
}

// --- one answer ---

/// A search that runs while PM looks through its own index.
pub(crate) struct Looking(tauri::async_runtime::JoinHandle<Found>);

type Found = (Vec<FileFound>, Vec<(String, Result<()>)>);

/// Start looking for `question`, if the switch is on and the question names anything to look for.
pub(crate) fn begin(conn: &Connection, question: &str) -> Result<Option<Looking>> {
    if !is_on(conn)? || crate::retrieval::is_small_talk(question) {
        return Ok(None);
    }
    let emails: Vec<String> = accounts(conn)?.into_iter().map(|a| a.email).collect();
    let words = drive::words_of(question);
    if emails.is_empty() || words.is_empty() {
        return Ok(None);
    }
    Ok(Some(Looking(tauri::async_runtime::spawn(async move {
        let until = Instant::now() + drive::TIME_LIMIT;
        let ask = |email: String, tool, about| async move {
            mcp::call(&token_key(&email), tool, about, drive::TIME_LIMIT).await
        };
        drive::look(&emails, &words, until, ask).await
    }))))
}

impl Looking {
    /// Put what was found among `pool`, for the reranker to judge. Blocking, like its caller.
    pub(crate) fn join<C: std::ops::Deref<Target = Connection>>(
        self,
        conn: impl Fn() -> Result<C>,
        counter: &dyn TokenCounter,
        question: &str,
        pool: Vec<RetrievedChunk>,
        k: usize,
    ) -> Result<Vec<RetrievedChunk>> {
        let Ok((files, outcomes)) = tauri::async_runtime::block_on(self.0) else {
            return Ok(pool);
        };
        {
            let conn = conn()?;
            for (email, outcome) in &outcomes {
                if let Err(Error::Google(refusal)) = outcome {
                    // Google's codes, and none of its words: they can repeat the question's.
                    eprintln!("google-live: {}", refusal.log_line());
                }
                note(&conn, email, outcome)?;
            }
        }
        let mut found: Vec<Vec<RetrievedChunk>> = Vec::new();
        for (n, file) in (0i64..).zip(&files) {
            let passages = passages_of(counter, question, file);
            let chunks = as_chunks(&*conn()?, n, file, passages, &pool)?;
            found.push(chunks);
        }
        Ok(among(pool, found, k))
    }
}

/// The passages of a file that have the question's words: cut as PM cuts a document it indexes, or the
/// part Google said matched.
fn passages_of(counter: &dyn TokenCounter, question: &str, file: &FileFound) -> Vec<Passage> {
    let as_it_is = || {
        vec![Passage {
            chunk: None,
            heading: None,
            text: file.text.clone(),
        }]
    };
    if !file.whole {
        return as_it_is();
    }
    let Ok(cut) = ingest::split_document(counter, &file.text, &file.title, "") else {
        return Vec::new();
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
    let mut chosen = by_words(question, &passages);
    if chosen.is_empty() {
        // Google knows more forms of a word than PM does. What the file opens with says what it is.
        chosen.push(0);
    }
    chosen.truncate(PASSAGES);
    let mut passages: Vec<Option<Passage>> = passages.into_iter().map(Some).collect();
    let take = |at: usize| passages.get_mut(at).and_then(Option::take);
    chosen.into_iter().filter_map(take).collect()
}

/// The file's passages as search results. A file PM has indexed stays that document, with the numbers of
/// chunks of its own that the search didn't bring; an archived one stays out, and so does one whose text
/// PM has already read for this answer. The `n`th of the others gets stand-ins.
fn as_chunks(
    conn: &Connection,
    n: i64,
    file: &FileFound,
    passages: Vec<Passage>,
    pool: &[RetrievedChunk],
) -> Result<Vec<RetrievedChunk>> {
    let blank = RetrievedChunk {
        chunk_id: 0,
        document_id: STAND_INS - n,
        title: file.title.clone(),
        source_path: file.url.clone(),
        vault_path: PLACE.to_string(),
        heading: None,
        content: String::new(),
        ordinal: 0,
        source_type: Some(SOURCE_TYPE_ONLINE.to_string()),
        chat_turn_id: None,
        chunk_at: None,
        conversation_id: None,
        summary_only: false,
        replaced_by: None,
    };
    let (like, numbers) = match in_pm(conn, &file.id)? {
        Some(Known { archived: true, .. }) => return Ok(Vec::new()),
        Some(Known { chunk, .. }) => {
            let doc = chunk.document_id;
            let mut there = pool.iter().filter(|c| c.document_id == doc);
            if there.any(|c| !c.summary_only) {
                return Ok(Vec::new());
            }
            let taken: HashSet<i64> = pool.iter().map(|c| c.chunk_id).collect();
            let mut numbers = leaves(conn, doc)?;
            numbers.retain(|(id, _)| !taken.contains(id));
            let like = pool.iter().find(|c| c.document_id == doc).cloned();
            (like.unwrap_or(chunk), numbers)
        }
        None => {
            let first = STAND_INS - n * 100;
            let numbers = (0..PASSAGES as i64).map(|i| (first - i, i)).collect();
            (blank, numbers)
        }
    };
    Ok(numbers
        .into_iter()
        .zip(passages)
        .map(|((chunk_id, ordinal), passage)| RetrievedChunk {
            chunk_id,
            ordinal,
            heading: passage.heading,
            content: passage.text,
            summary_only: false,
            ..like.clone()
        })
        .collect())
}

/// A file that is one of PM's documents already.
struct Known {
    archived: bool,
    /// What the document's chunks say of it. The chunk's own fields are blank.
    chunk: RetrievedChunk,
}

fn in_pm(conn: &Connection, file_id: &str) -> Result<Option<Known>> {
    conn.query_row(
        "SELECT d.id, d.title, d.source_path, d.vault_path, d.source_type, \
                d.importance IS 'archive' \
         FROM document_locations l JOIN documents d ON d.id = l.document_id \
         WHERE l.provenance_key = ?1 ORDER BY d.id LIMIT 1",
        [format!("gdrive-file:{file_id}")],
        |r| {
            Ok(Known {
                archived: r.get(5)?,
                chunk: RetrievedChunk {
                    chunk_id: 0,
                    document_id: r.get(0)?,
                    title: r.get(1)?,
                    source_path: r.get(2)?,
                    vault_path: r.get(3)?,
                    heading: None,
                    content: String::new(),
                    ordinal: 0,
                    source_type: r.get(4)?,
                    chat_turn_id: None,
                    chunk_at: None,
                    conversation_id: None,
                    summary_only: false,
                    replaced_by: None,
                },
            })
        },
    )
    .optional()
    .map_err(Error::from)
}

fn leaves(conn: &Connection, doc: i64) -> Result<Vec<(i64, i64)>> {
    let mut stmt = conn.prepare(
        "SELECT id, ordinal FROM chunks WHERE document_id = ?1 AND kind = 'leaf' ORDER BY ordinal",
    )?;
    let rows = stmt.query_map([doc], |r| Ok((r.get(0)?, r.get(1)?)))?;
    Ok(rows.collect::<std::result::Result<_, _>>()?)
}

/// `pool` with what was `found`, a file in each. The reranker puts all in order. Where there is none the
/// order stays, so the best passage of the best two files takes the last places of the first `k`.
fn among(
    mut pool: Vec<RetrievedChunk>,
    found: Vec<Vec<RetrievedChunk>>,
    k: usize,
) -> Vec<RetrievedChunk> {
    const SURE_PLACES: usize = 2;
    let mut sure = Vec::new();
    let mut others = Vec::new();
    for chunks in found {
        let mut chunks = chunks.into_iter();
        if sure.len() < SURE_PLACES {
            sure.extend(chunks.next());
        }
        others.extend(chunks);
    }
    let at = k.saturating_sub(sure.len()).min(pool.len());
    pool.splice(at..at, sure);
    pool.extend(others);
    pool
}

#[cfg(test)]
mod tests {
    use super::*;

    const DB_KEY: &str = "00112233445566778899aabbccddeeff00112233445566778899aabbccddeeff";

    struct Words;
    impl TokenCounter for Words {
        fn count(&self, texts: &[&str]) -> Result<Vec<usize>> {
            Ok(texts.iter().map(|t| t.split_whitespace().count()).collect())
        }
    }

    fn open() -> (tempfile::TempDir, Connection) {
        let dir = tempfile::tempdir().unwrap();
        let conn = db::open(&dir.path().join("pm.sqlite"), DB_KEY).unwrap();
        (dir, conn)
    }

    fn file(id: &str, text: &str, whole: bool) -> FileFound {
        FileFound {
            id: id.into(),
            title: format!("File {id}"),
            url: Some(format!("https://docs.google.com/document/d/{id}/edit")),
            text: text.into(),
            whole,
        }
    }

    fn passage(text: &str) -> Passage {
        Passage {
            chunk: None,
            heading: None,
            text: text.into(),
        }
    }

    /// A document PM indexed from the Drive file `F1`, with three chunks.
    fn index_a_file(conn: &Connection) {
        conn.execute_batch(
            "INSERT INTO documents(id, vault_path, title, content_hash, source_type, source_id, \
                                   stored_summary) \
             VALUES (7, 'idx://gdrive:mia@example.org:F1', 'Lease', 'h', 'index_only', \
                     'gdrive:mia@example.org:F1', 'A lease'); \
             INSERT INTO document_locations(document_id, source_id, provenance_key) \
             VALUES (7, 'gdrive:mia@example.org:F1', 'gdrive-file:F1'); \
             INSERT INTO chunks(id, document_id, ordinal, content, char_count, kind) \
             VALUES (71, 7, 0, 'A lease', 7, 'leaf'), (72, 7, 1, 'A lease', 7, 'leaf'), \
                    (73, 7, 2, 'A lease', 7, 'leaf');",
        )
        .unwrap();
    }

    #[test]
    fn nothing_is_searched_before_it_is_turned_on() {
        let (_dir, conn) = open();
        link(&conn, "Mia@example.org").unwrap();
        assert!(!is_on(&conn).unwrap());
        assert!(begin(&conn, "what is the deposit?").unwrap().is_none());
        turn(&conn, true).unwrap();
        // Nothing to look for, and nobody to ask as.
        assert!(begin(&conn, "hello").unwrap().is_none());
        assert!(begin(&conn, "and what about that?").unwrap().is_none());
        unlink(&conn, "mia@example.org").unwrap();
        assert!(begin(&conn, "what is the deposit?").unwrap().is_none());
    }

    #[test]
    fn an_account_says_how_its_last_search_went() {
        let (_dir, conn) = open();
        link(&conn, "Mia@example.org").unwrap();
        link(&conn, "mia@example.org").unwrap();
        let state = || {
            let all = accounts(&conn).unwrap();
            assert_eq!(all.len(), 1);
            assert_eq!(all[0].email, "mia@example.org");
            all[0].state.clone()
        };
        let said = |outcome| note(&conn, "mia@example.org", &outcome).unwrap();
        assert_eq!(state(), "ok");
        said(Err(Error::Reauth("out".into())));
        assert_eq!(state(), "unreachable");
        said(Err(Error::Other("offline".into())));
        assert_eq!(state(), "unreachable");
        said(Ok(()));
        assert_eq!(state(), "ok");
        let refusal = crate::google_refusal::GoogleRefusal::new(reqwest::StatusCode::FORBIDDEN, "");
        said(Err(Error::Google(refusal)));
        assert_eq!(state(), "error");
        // The sign-in goes with "Remove PM data", which finds it by its row.
        assert_eq!(
            token_key("Mia@example.org"),
            "google_oauth_token_live::mia@example.org"
        );
    }

    /// What is in no table can't be taken for something that is.
    #[test]
    fn a_file_pm_doesnt_have_gets_stand_ins() {
        let (_dir, conn) = open();
        let mut seen = HashSet::new();
        for n in 0..3 {
            let passages = vec![passage("one"), passage("two"), passage("three")];
            let chunks = as_chunks(&conn, n, &file("F9", "", true), passages, &[]).unwrap();
            assert_eq!(chunks.len(), 3);
            for c in &chunks {
                assert!(c.chunk_id <= STAND_INS && c.document_id == STAND_INS - n);
                assert!(seen.insert(c.chunk_id));
                assert!(c.is_online() && !c.has_row());
            }
            assert_eq!(chunks[0].vault_path, "Google Drive");
        }
    }

    #[test]
    fn a_file_pm_has_is_that_document() {
        let (_dir, conn) = open();
        index_a_file(&conn);
        let lease = file("F1", "", true);
        let two = || vec![passage("one"), passage("two")];
        let chunks = as_chunks(&conn, 0, &lease, two(), &[]).unwrap();
        let ids: Vec<_> = chunks.iter().map(|c| (c.document_id, c.chunk_id)).collect();
        assert_eq!(ids, [(7, 71), (7, 72)]);
        assert!(chunks[0].has_row() && chunks[0].title == "Lease");

        // The search brought one of its chunks, as the summary: the text joins beside it.
        let mut pool = vec![chunks[0].clone()];
        pool[0].summary_only = true;
        let chunks = as_chunks(&conn, 0, &lease, two(), &pool).unwrap();
        assert_eq!(
            chunks.iter().map(|c| c.chunk_id).collect::<Vec<_>>(),
            [72, 73]
        );
        // PM read it already.
        pool[0].summary_only = false;
        assert!(as_chunks(&conn, 0, &lease, two(), &pool)
            .unwrap()
            .is_empty());
        conn.execute("UPDATE documents SET importance = 'archive'", [])
            .unwrap();
        assert!(as_chunks(&conn, 0, &lease, two(), &[]).unwrap().is_empty());
    }

    #[test]
    fn a_whole_file_gives_the_passages_with_the_questions_words() {
        let filler = "Nothing of note is said in this part of the text. ".repeat(60);
        let text = format!(
            "# Rooms\n\n{filler}\n\n# Money\n\nThe deposit is 900 euros.\n\n# End\n\n{filler}"
        );
        let found = passages_of(&Words, "what is the deposit?", &file("F1", &text, true));
        assert!(found[0].text.contains("900 euros"), "{}", found[0].text);
        assert!(found.len() <= PASSAGES);
        // None of the words: how it begins.
        let found = passages_of(&Words, "Kaution", &file("F1", &text, true));
        assert_eq!(found.len(), 1);
        let part = passages_of(&Words, "Kaution", &file("F1", "the part", false));
        assert_eq!(part[0].text, "the part");
    }

    /// Without a reranker the order is what is sent, so the best finds have to be in it.
    #[test]
    fn the_best_finds_are_in_the_first_places() {
        let (_dir, conn) = open();
        let made = |n: i64, texts: &[&str]| {
            let passages = texts.iter().map(|t| passage(t)).collect();
            as_chunks(&conn, n, &file("F", "", true), passages, &[]).unwrap()
        };
        let pool: Vec<RetrievedChunk> = (10..20).flat_map(|n| made(n, &["pm"])).collect();
        let found = vec![
            made(0, &["a1", "a2"]),
            vec![],
            made(1, &["b1"]),
            made(2, &["c1"]),
        ];
        let all = among(pool, found.clone(), 5);
        let texts: Vec<&str> = all.iter().map(|c| c.content.as_str()).collect();
        assert_eq!(texts[..5], ["pm", "pm", "pm", "a1", "b1"]);
        assert_eq!(all.len(), 14);
        let alone = among(Vec::new(), found, 5);
        assert_eq!(alone[0].content, "a1");
    }
}
