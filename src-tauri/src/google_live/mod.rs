// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

//! Searching Google itself for one question, through Google's own MCP servers, beside what PM has synced:
//! Google Drive, Gmail and Google Calendar, those the person ticks. It finds what was never chosen for PM's
//! sync, what is older than that, and what changed since.
//!
//! It is off until the person links an account for it. The question's own naming words and the days it
//! names go to Google and nothing else does ([`drive::as_typed`]); what comes back is used for that answer
//! and dropped. Nothing here is filed, indexed or embedded: what stays is a title and a link. PM calls
//! reading tools only ([`mcp::Tool`]).
//!
//! Files join the search of the person's own ([`Looking::join`]). Mail and events join what is looked up in
//! PM for the message, where `assistant/for_chat.rs` has checked that they may be seen and says what to look
//! for ([`Wanted`]).
//!
//! Every way this can fail leaves the answer what it would have been without it.

pub(crate) mod calendar;
mod drive;
pub(crate) mod gmail;
mod mcp;

use std::collections::HashSet;
use std::time::Duration;

use rusqlite::{params, Connection, OptionalExtension};
use tokio::time::Instant;

use crate::connector_text::{by_words, Passage};
use crate::error::{Error, Result};
use crate::retrieval::{RetrievedChunk, SOURCE_TYPE_ONLINE};
use crate::splitter::{ChunkKind, TokenCounter};
use crate::{db, google, ingest, secrets};
use drive::FileFound;

pub(crate) use drive::as_typed;

pub(crate) const PROVIDER: &str = "google";

/// How long Google may hold up an answer.
const TIME_LIMIT: Duration = Duration::from_secs(6);

/// What of an account may be searched. Each has a row of its own among the account's services, since Google
/// turns each on, and refuses it, by itself. The sign-in is one.
#[derive(Clone, Copy, Debug, PartialEq, Eq, serde::Serialize, serde::Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum Part {
    Drive,
    Gmail,
    Calendar,
}

impl Part {
    pub(crate) const ALL: [Part; 3] = [Part::Drive, Part::Gmail, Part::Calendar];

    /// What its row is called (`connector_sources.service`).
    pub(crate) fn service(self) -> &'static str {
        match self {
            Part::Drive => "live",
            Part::Gmail => "live_mail",
            Part::Calendar => "live_calendar",
        }
    }

    pub(crate) fn of(service: &str) -> Option<Part> {
        Self::ALL.into_iter().find(|p| p.service() == service)
    }

    /// What its sign-in asks for: reading, and nothing else.
    pub(crate) fn scopes(self) -> &'static [&'static str] {
        match self {
            Part::Drive => &[google::DRIVE_SCOPE],
            Part::Gmail => &[google::GMAIL_LIVE_SCOPE],
            Part::Calendar => &[
                google::CALENDAR_EVENTS_READ_SCOPE,
                google::CALENDAR_LIST_READ_SCOPE,
            ],
        }
    }

    pub(crate) fn title(self) -> &'static str {
        match self {
            Part::Drive => "Google Drive",
            Part::Gmail => "Gmail",
            Part::Calendar => "Google Calendar",
        }
    }
}

/// The setting behind the switch. Linking an account turns it on.
const SWITCH: &str = "google_live_search";

/// How many passages of one file an answer may get.
const PASSAGES: usize = 3;

/// The ids of what has no row in PM begin here and go down, clear of the web results' ([`RetrievedChunk`]).
const STAND_INS: i64 = -1_000_000;

// --- accounts ---

/// An account PM may search, and what of it.
#[derive(Clone, Debug, PartialEq, Eq, serde::Serialize)]
pub struct LiveAccount {
    pub email: String,
    pub parts: Vec<LivePart>,
}

#[derive(Clone, Debug, PartialEq, Eq, serde::Serialize)]
pub struct LivePart {
    pub part: Part,
    /// 'ok', 'unreachable' when the sign-in has to be made anew, 'error' when Google refused the last
    /// search for another reason.
    pub state: String,
}

pub(crate) fn row_id(part: Part, email: &str) -> String {
    let what = match part {
        Part::Drive => "glive",
        Part::Gmail => "glive-mail",
        Part::Calendar => "glive-calendar",
    };
    format!("{what}:{}", email.to_lowercase())
}

pub(crate) fn token_key(email: &str) -> String {
    secrets::token_key_for(PROVIDER, Part::Drive.service(), &email.to_lowercase())
        .expect("google/live is a token-bearing pair")
}

pub(crate) fn accounts(conn: &Connection) -> Result<Vec<LiveAccount>> {
    let mut stmt = conn.prepare(
        "SELECT account_email, service, state FROM connector_sources \
         WHERE provider = ?1 AND account_email IS NOT NULL ORDER BY created_at, id",
    )?;
    let rows = stmt.query_map([PROVIDER], |r| {
        Ok((
            r.get::<_, String>(0)?,
            r.get::<_, String>(1)?,
            r.get::<_, String>(2)?,
        ))
    })?;
    let mut all: Vec<LiveAccount> = Vec::new();
    for row in rows {
        let (email, service, state) = row?;
        let Some(part) = Part::of(&service) else {
            continue;
        };
        let part = LivePart { part, state };
        match all.iter_mut().find(|a| a.email == email) {
            Some(account) => account.parts.push(part),
            None => all.push(LiveAccount {
                email,
                parts: vec![part],
            }),
        }
    }
    for account in &mut all {
        let place = |p: &LivePart| Part::ALL.iter().position(|q| *q == p.part);
        account.parts.sort_by_key(place);
    }
    Ok(all)
}

/// The accounts whose `part` an answer may search now: none while the switch is off.
pub(crate) fn searched(conn: &Connection, part: Part) -> Result<Vec<String>> {
    if !is_on(conn)? {
        return Ok(Vec::new());
    }
    let has = |a: &LiveAccount| a.parts.iter().any(|p| p.part == part);
    let all = accounts(conn)?.into_iter();
    Ok(all.filter(has).map(|a| a.email).collect())
}

pub(crate) fn link(conn: &Connection, part: Part, email: &str) -> Result<()> {
    let email = email.to_lowercase();
    conn.execute(
        "INSERT INTO connector_sources(id, provider, service, label, account_email) \
         VALUES (?1, ?2, ?3, ?4, ?4) ON CONFLICT(id) DO UPDATE SET state = 'ok'",
        params![row_id(part, &email), PROVIDER, part.service(), email],
    )?;
    Ok(())
}

pub(crate) fn unlink(conn: &Connection, part: Part, email: &str) -> Result<()> {
    conn.execute(
        "DELETE FROM connector_sources WHERE id = ?1",
        [row_id(part, email)],
    )?;
    Ok(())
}

/// Keep what became of a search, for Settings. Being offline says nothing of an account.
pub(crate) fn note(conn: &Connection, part: Part, email: &str, outcome: &Result<()>) -> Result<()> {
    let state = match outcome {
        Ok(()) => "ok",
        Err(Error::Reauth(_)) => "unreachable",
        Err(Error::Google(_)) => "error",
        Err(_) => return Ok(()),
    };
    conn.execute(
        "UPDATE connector_sources SET state = ?2 WHERE id = ?1 AND state <> ?2",
        params![row_id(part, email), state],
    )?;
    Ok(())
}

/// Keep what became of an answer's searches, and log a refusal: Google's codes, and none of its words,
/// which can repeat the question's.
fn note_all(conn: &Connection, part: Part, outcomes: &mcp::Outcomes) -> Result<()> {
    for (email, outcome) in outcomes {
        if let Err(Error::Google(refusal)) = outcome {
            eprintln!("google-live: {}: {}", part.service(), refusal.log_line());
        }
        note(conn, part, email, outcome)?;
    }
    Ok(())
}

/// An address at Google that a press may open: https, and at one of `places`, a host with the beginning of
/// a path where that matters.
fn page_at(url: &str, places: &[&str]) -> Option<String> {
    let page = reqwest::Url::parse(url).ok()?;
    let is_there = places.iter().any(|place| {
        let (host, path) = place.split_once('/').unwrap_or((place, ""));
        page.host_str() == Some(host) && page.path()[1..].starts_with(path)
    });
    (page.scheme() == "https" && is_there && page.username().is_empty() && page.port().is_none())
        .then(|| page.to_string())
}

pub(crate) fn is_on(conn: &Connection) -> Result<bool> {
    db::get_bool(conn, SWITCH, false)
}

pub(crate) fn turn(conn: &Connection, on: bool) -> Result<()> {
    db::set_bool(conn, SWITCH, on)
}

/// Ask Google for one thing of `part` as `email`, for the person to see whether searching works.
pub(crate) async fn check(part: Part, email: &str) -> Result<()> {
    let (tool, one) = match part {
        Part::Drive => (
            mcp::Tool::SearchFiles,
            serde_json::json!({ "pageSize": 1, "excludeContentSnippets": true }),
        ),
        Part::Gmail => (
            mcp::Tool::SearchThreads,
            serde_json::json!({ "pageSize": 1 }),
        ),
        Part::Calendar => (mcp::Tool::ListEvents, serde_json::json!({ "pageSize": 1 })),
    };
    let wait = Duration::from_secs(20);
    mcp::call(&token_key(email), tool, one, wait)
        .await
        .map(drop)
}

async fn ask(
    email: String,
    tool: mcp::Tool,
    about: serde_json::Value,
) -> Result<serde_json::Value> {
    mcp::call(&token_key(&email), tool, about, TIME_LIMIT).await
}

// --- the person's mail and calendar, for one answer ---

/// What an answer wants of them. Only `assistant/for_chat.rs` says so, which knows what may be seen.
#[derive(Clone, Debug, Default, PartialEq, Eq)]
pub(crate) struct Wanted {
    pub mail: Option<gmail::Sought>,
    pub events: Option<calendar::Sought>,
}

/// What Google gave of them: conversations, the best first, and events.
#[derive(Default)]
pub(crate) struct Own {
    pub threads: Vec<Vec<gmail::Mail>>,
    pub events: Vec<calendar::Event>,
}

/// Look for `wanted` at Google. Whatever fails is missing, and the answer goes ahead.
pub(crate) async fn look_in_own<C: std::ops::Deref<Target = Connection>>(
    conn: impl Fn() -> Result<C>,
    wanted: &Wanted,
) -> Own {
    let who = |part| conn().and_then(|c| searched(&c, part)).unwrap_or_default();
    let until = Instant::now() + TIME_LIMIT;
    let mail = async {
        let Some(sought) = &wanted.mail else {
            return Default::default();
        };
        gmail::look(&who(Part::Gmail), sought, until, &ask).await
    };
    let events = async {
        let Some(sought) = &wanted.events else {
            return Default::default();
        };
        calendar::look(&who(Part::Calendar), sought, until, &ask).await
    };
    let ((threads, of_mail), (events, of_events)) = tokio::join!(mail, events);
    if let Ok(conn) = conn() {
        // What Settings shows of it is no reason to lose what was found.
        let _ = note_all(&conn, Part::Gmail, &of_mail);
        let _ = note_all(&conn, Part::Calendar, &of_events);
    }
    Own { threads, events }
}

// --- the person's files, for one answer ---

/// A search that runs while PM looks through its own index.
pub(crate) struct Looking(tauri::async_runtime::JoinHandle<Found>);

type Found = (Vec<FileFound>, mcp::Outcomes);

/// Start looking for `question`, if the switch is on and the question names anything to look for.
pub(crate) fn begin(conn: &Connection, question: &str) -> Result<Option<Looking>> {
    if crate::retrieval::is_small_talk(question) {
        return Ok(None);
    }
    let emails = searched(conn, Part::Drive)?;
    let words = drive::words_of(question);
    if emails.is_empty() || words.is_empty() {
        return Ok(None);
    }
    Ok(Some(Looking(tauri::async_runtime::spawn(async move {
        let until = Instant::now() + TIME_LIMIT;
        drive::look(&emails, &words, until, &ask).await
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
        note_all(&*conn()?, Part::Drive, &outcomes)?;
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
        vault_path: Part::Drive.title().to_string(),
        heading: None,
        content: String::new(),
        ordinal: 0,
        source_type: Some(SOURCE_TYPE_ONLINE.to_string()),
        chat_turn_id: None,
        chunk_at: None,
        conversation_id: None,
        summary_only: false,
        replaced_by: None,
        written_by: crate::written_by::WrittenBy::NotKnown,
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
                    written_by: crate::written_by::WrittenBy::NotKnown,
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
        link(&conn, Part::Drive, "Mia@example.org").unwrap();
        assert!(!is_on(&conn).unwrap());
        assert!(begin(&conn, "what is the deposit?").unwrap().is_none());
        turn(&conn, true).unwrap();
        // Nothing to look for, and nobody to ask as.
        assert!(begin(&conn, "hello").unwrap().is_none());
        assert!(begin(&conn, "and what about that?").unwrap().is_none());
        unlink(&conn, Part::Drive, "mia@example.org").unwrap();
        assert!(begin(&conn, "what is the deposit?").unwrap().is_none());
    }

    #[test]
    fn an_account_says_how_its_last_search_went() {
        let (_dir, conn) = open();
        link(&conn, Part::Drive, "Mia@example.org").unwrap();
        link(&conn, Part::Drive, "mia@example.org").unwrap();
        let state = || {
            let all = accounts(&conn).unwrap();
            assert_eq!(all.len(), 1);
            assert_eq!(all[0].email, "mia@example.org");
            assert_eq!(all[0].parts.len(), 1);
            all[0].parts[0].state.clone()
        };
        let said = |outcome| note(&conn, Part::Drive, "mia@example.org", &outcome).unwrap();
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

    /// Each part is ticked, refused and searched by itself.
    #[test]
    fn an_account_has_the_parts_that_were_ticked() {
        let (_dir, conn) = open();
        for part in [Part::Calendar, Part::Drive] {
            link(&conn, part, "mia@example.org").unwrap();
        }
        link(&conn, Part::Gmail, "sam@example.org").unwrap();
        note(
            &conn,
            Part::Calendar,
            "mia@example.org",
            &Err(Error::Reauth("out".into())),
        )
        .unwrap();
        let all = accounts(&conn).unwrap();
        let parts = |at: usize| -> Vec<(Part, &str)> {
            let parts = &all[at].parts;
            parts.iter().map(|p| (p.part, p.state.as_str())).collect()
        };
        assert_eq!(
            parts(0),
            [(Part::Drive, "ok"), (Part::Calendar, "unreachable")]
        );
        assert_eq!(parts(1), [(Part::Gmail, "ok")]);
        assert!(searched(&conn, Part::Gmail).unwrap().is_empty(), "it's off");
        turn(&conn, true).unwrap();
        assert_eq!(searched(&conn, Part::Gmail).unwrap(), ["sam@example.org"]);
        unlink(&conn, Part::Gmail, "sam@example.org").unwrap();
        assert_eq!(accounts(&conn).unwrap().len(), 1);
        for part in Part::ALL {
            assert_eq!(Part::of(part.service()), Some(part));
            // "Remove PM data" finds the sign-in by any of its rows.
            assert_eq!(
                secrets::token_key_for(PROVIDER, part.service(), "mia@example.org").as_deref(),
                Some("google_oauth_token_live::mia@example.org")
            );
        }
    }

    #[test]
    fn a_page_is_at_the_place_it_says() {
        let places = ["mail.google.com", "www.google.com/calendar"];
        for good in [
            "https://mail.google.com/mail/#all/1",
            "https://www.google.com/calendar/event?eid=a",
        ] {
            assert_eq!(page_at(good, &places).as_deref(), Some(good));
        }
        for bad in [
            "https://www.google.com/url?q=https://example.org",
            "http://mail.google.com/mail",
            "https://mail.google.com:444/mail",
            "javascript:alert(1)",
            "",
        ] {
            assert_eq!(page_at(bad, &places), None, "{bad}");
        }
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
