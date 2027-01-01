// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

//! The mails the person is writing: the only code that reads or writes `mail_drafts` and `mail_draft_files`. What an answer starts
//! with, what the person is shown before a mail goes out, and what became of it. No network.
//!
//! **A mail goes out once.** [`claim`] turns a draft into one that is being sent, in one step that only one
//! press can win, and only when the person saw exactly what would go: what they were shown has a
//! [`Look::seal`], and a draft that changed since has another. A mail that surely didn't go is a draft again
//! and says why. Where nobody knows, because the line went dead or PM was closed on the way, it stays
//! [`State::Unsure`] until the person says which it was.
//!
//! **Later, only when the person said so.** Instead of sending a mail at once they can have it wait ([`hold`]):
//! for a time they choose, or for a connection, or to be asked again once there is one. It is kept with the
//! seal of what they saw and can't be changed while it waits. [`due`] says which may go now, and one that would
//! go out much later than they meant asks first.
//!
//! **A stranger's mail decides nothing.** What somebody wrote stands in the quote as text. Whom an answer
//! goes to comes from that mail's headers, as in every mail program, and the page says so where that
//! isn't the address it came from ([`Draft::came_from`]).

use std::collections::HashSet;

use chrono::{DateTime, Duration, FixedOffset, Local, Utc};
use rusqlite::{params, Connection, OptionalExtension, Row};
use serde::{Deserialize, Serialize};
use sha2::{Digest, Sha256};

use super::imap::MailError;
use super::letter::{is_address, words, Along, Letter, Quote};
use super::store::{self, Account, Mail, Provider};
use super::sync::stamp;
use super::text::{Answering, Party, MAX_PEOPLE};
use crate::error::{Error, Result};

/// The most people one mail goes to. Apple takes 500, Google 500, Microsoft 500 or fewer.
const MOST_PEOPLE: usize = 100;
/// The most letters a person's own text and what is quoted under it may have.
const MOST_TEXT: usize = 200_000;
const MOST_QUOTE: usize = 60_000;
const MOST_SUBJECT: usize = 500;
/// The most files a mail takes along.
const MOST_FILES: usize = 50;

/// What the files of one mail may weigh together, by who sends it, and that in words. As letters they are over
/// a third larger. Google takes 25 MB of files. Apple takes a mail of 20 MB, and few other servers take less.
/// Microsoft Graph takes a request of 4 MB, in which PM's mail is written as letters a second time.
pub fn most_of_files(provider: Provider) -> (u64, &'static str) {
    const MB: u64 = 1_000_000;
    match provider {
        Provider::Gmail => (25 * MB, "Gmail takes 25 MB of files with one mail."),
        Provider::Icloud => (14 * MB, "iCloud Mail takes 14 MB of files with one mail."),
        Provider::Outlook => (2 * MB, "PM can send 2 MB of files with one Outlook mail."),
        Provider::Server => (
            14 * MB,
            "PM can send 14 MB of files with one mail from this account.",
        ),
    }
}

/// What a mail is to another one.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum Kind {
    New,
    Reply,
    ReplyAll,
    Forward,
}

impl Kind {
    const EVERY: [Kind; 4] = [Kind::New, Kind::Reply, Kind::ReplyAll, Kind::Forward];

    fn word(self) -> &'static str {
        match self {
            Kind::New => "new",
            Kind::Reply => "reply",
            Kind::ReplyAll => "reply_all",
            Kind::Forward => "forward",
        }
    }

    pub fn answers(self) -> bool {
        matches!(self, Kind::Reply | Kind::ReplyAll)
    }
}

/// Where a mail stands. The owner of `mail_drafts.state`'s values (INVARIANTS.md I-12).
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize)]
#[serde(rename_all = "snake_case")]
pub enum State {
    Draft,
    Sending,
    /// It may have gone out. Only the person can say.
    Unsure,
    /// It goes out later, as the person said ([`Goes`]).
    Waits,
}

impl State {
    fn word(self) -> &'static str {
        match self {
            State::Draft => "draft",
            State::Sending => "sending",
            State::Unsure => "unsure",
            State::Waits => "waits",
        }
    }
}

/// When a mail that waits goes out. The owner of `mail_drafts.goes`' values (INVARIANTS.md I-12).
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum Goes {
    /// Once there is a connection.
    Online,
    /// At the time the person chose.
    At,
    /// When they say so once more.
    Ask,
}

impl Goes {
    fn word(self) -> &'static str {
        match self {
            Goes::Online => "online",
            Goes::At => "at",
            Goes::Ask => "ask",
        }
    }

    fn read(word: &str) -> Goes {
        // A word PM doesn't know is no reason to send anything.
        [Goes::Online, Goes::At]
            .into_iter()
            .find(|g| g.word() == word)
            .unwrap_or(Goes::Ask)
    }
}

/// How long after its time a mail still goes out without another question, and how long one waits for a
/// connection without one.
const LATE_MINUTES: i64 = 60;
const WAITS_HOURS: i64 = 24;
/// How far ahead a mail can be given a time.
const MOST_DAYS_AHEAD: i64 = 366;

#[derive(Debug, Clone, Default, PartialEq, Eq, Serialize, Deserialize)]
#[serde(default)]
pub struct People {
    pub to: Vec<Party>,
    pub cc: Vec<Party>,
    pub bcc: Vec<Party>,
}

impl People {
    fn all(&self) -> impl Iterator<Item = &Party> {
        self.to.iter().chain(&self.cc).chain(&self.bcc)
    }
}

/// What a draft remembers of the mail it answers or hands on.
#[derive(Debug, Clone, Default, PartialEq, Eq, Serialize, Deserialize)]
#[serde(default)]
struct Origin {
    /// That mail's own id, and those of the conversation before it.
    id: Option<String>,
    before: Vec<String>,
    /// Gmail's id of the conversation.
    thread: Option<String>,
    from: Option<String>,
    /// Everybody who had that mail, its sender too.
    had_it: Vec<String>,
    /// How many files that mail has that PM hasn't fetched for this one.
    files: usize,
    /// There was no connection when the answer was begun, so PM doesn't know yet where that mail's sender wants
    /// answers. It is asked before this goes out ([`asked_now`]).
    unasked: bool,
}

/// A file that goes along, as the page shows it.
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
pub struct DraftFile {
    pub id: i64,
    pub name: String,
    pub size: u64,
    /// The person added it. Otherwise it came with the mail they hand on.
    pub own: bool,
}

/// A mail being written, as the page shows it.
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
pub struct Draft {
    pub id: i64,
    pub source_id: String,
    pub kind: Kind,
    /// The mail it answers or hands on, while PM has it.
    pub about: Option<i64>,
    pub from_name: String,
    #[serde(flatten)]
    pub people: People,
    pub subject: String,
    pub text: String,
    pub quote: Option<Quote>,
    pub state: State,
    /// Why it didn't go out.
    pub said: Option<String>,
    /// The address the answered mail came from, when an answer doesn't go there.
    pub came_from: Option<String>,
    pub files: Vec<DraftFile>,
    /// How many files of a mail that is handed on PM hasn't fetched yet: they don't go along.
    pub files_left: usize,
    pub changed_at: String,
    /// Of one that waits: when it goes, and the time the person chose.
    pub goes: Option<Goes>,
    pub goes_at: Option<String>,
}

/// What the person changes in a draft.
#[derive(Debug, Clone, Deserialize)]
pub struct Edit {
    pub source_id: String,
    pub from_name: String,
    #[serde(flatten)]
    pub people: People,
    pub subject: String,
    pub text: String,
    /// Whether what is quoted stays. Its words can't be changed here.
    pub quoted: bool,
}

/// A mail as it would go out: what the person is asked about.
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
pub struct Look {
    pub from: Party,
    pub to: Vec<Party>,
    pub cc: Vec<Party>,
    pub bcc: Vec<Party>,
    /// Of an answer: who gets it that wasn't on the mail it answers.
    pub added: Vec<String>,
    pub subject: String,
    /// All of it, with what is quoted.
    pub words: String,
    pub files: Vec<DraftFile>,
    /// What this look is worth: sending asks for it, and one changed letter makes another.
    pub seal: String,
}

fn said(words: &str) -> Error {
    Error::Other(words.into())
}

fn gone() -> Error {
    said("This draft isn't in PM any more.")
}

// --- starting -------------------------------------------------------------------------------------------

/// Start a new mail.
pub fn start_new(conn: &Connection, account: &Account) -> Result<i64> {
    put_new(
        conn,
        account,
        Kind::New,
        None,
        &People::default(),
        "",
        None,
        &Origin::default(),
    )
}

/// Start an answer to a mail, or one that hands it on. `text` is the mail's own, `asked` what its headers say
/// about answers (`None` when it couldn't be asked now), and `own` every address of the person's that PM knows: nobody answers themselves.
pub fn start_about(
    conn: &Connection,
    account: &Account,
    kind: Kind,
    mail: &Mail,
    text: &str,
    asked: Option<&Answering>,
    own: &[String],
) -> Result<i64> {
    let unasked = asked.is_none() && kind.answers();
    let nothing = Answering::default();
    let asked = asked.unwrap_or(&nothing);
    let row = &mail.row;
    let is_own = |p: &Party| own.iter().any(|o| o.eq_ignore_ascii_case(&p.address));
    let mut people = People::default();
    if kind == Kind::ReplyAll && [&mail.to, &mail.cc].iter().any(|l| l.len() >= MAX_PEOPLE) {
        // PM keeps no more of a list, so somebody would be left out without a word.
        return Err(said(
            "This mail went to more people than PM can answer at once.",
        ));
    }
    if kind.answers() {
        let others = |list: &[Party]| -> Vec<Party> {
            list.iter()
                .filter(|p| !p.address.is_empty() && !is_own(p))
                .cloned()
                .collect()
        };
        people.to = if is_own(&row.from) {
            // One's own mail: the answer goes on to whom that went.
            others(&mail.to)
        } else if asked.reply_to.is_empty() {
            vec![row.from.clone()]
        } else {
            asked.reply_to.clone()
        };
        if kind == Kind::ReplyAll {
            if !is_own(&row.from) {
                people.to.extend(others(&mail.to));
            }
            people.cc = others(&mail.cc);
        }
        // A mail to oneself is answered to oneself.
        if people.to.is_empty() && people.cc.is_empty() {
            people.to = vec![row.from.clone()];
        }
        once_each(&mut people);
    }
    let origin = Origin {
        id: message_id(conn, row.id)?,
        before: asked.before.clone(),
        thread: asked.thread.clone().filter(|_| kind.answers()),
        from: Some(row.from.address.clone()).filter(|a| !a.is_empty() && !is_own(&row.from)),
        files: mail.files.len(),
        unasked,
        had_it: [&row.from]
            .into_iter()
            .chain(&mail.to)
            .chain(&mail.cc)
            .chain(&asked.reply_to)
            .map(|p| p.address.to_lowercase())
            .filter(|a| !a.is_empty())
            .collect(),
    };
    let subject = subject_about(&row.subject, kind);
    let quote = quote_of(mail, text, kind == Kind::Forward);
    put_new(
        conn,
        account,
        kind,
        Some(row.id),
        &people,
        &subject,
        Some(&quote),
        &origin,
    )
}

#[allow(clippy::too_many_arguments)]
fn put_new(
    conn: &Connection,
    account: &Account,
    kind: Kind,
    about: Option<i64>,
    people: &People,
    subject: &str,
    quote: Option<&Quote>,
    origin: &Origin,
) -> Result<i64> {
    let name = match account.sign_in.name.trim() {
        "" => name_in_sent(conn, &account.source_id)?,
        name => name.to_string(),
    };
    conn.execute(
        "INSERT INTO mail_drafts(source_id, kind, about, from_name, people, subject, text, quote, origin) \
         VALUES (?1, ?2, ?3, ?4, ?5, ?6, '', ?7, ?8)",
        params![
            account.source_id,
            kind.word(),
            about,
            name,
            json(people)?,
            subject,
            quote.map(json).transpose()?,
            json(origin)?,
        ],
    )?;
    Ok(conn.last_insert_rowid())
}

/// How the person signed the newest mail they sent from an account.
fn name_in_sent(conn: &Connection, source_id: &str) -> Result<String> {
    store::sent_name(conn, source_id).map(Option::unwrap_or_default)
}

fn message_id(conn: &Connection, mail: i64) -> Result<Option<String>> {
    store::message_id(conn, mail)
}

/// `Re: ` or `Fwd: ` before a subject that hasn't one, in the few ways programs write them.
fn subject_about(subject: &str, kind: Kind) -> String {
    let (put, known): (&str, &[&str]) = match kind {
        Kind::Forward => ("Fwd: ", &["fwd:", "fw:"]),
        _ => ("Re: ", &["re:", "aw:", "sv:", "antw:"]),
    };
    let low = subject.trim_start().to_lowercase();
    if known.iter().any(|k| low.starts_with(k)) {
        return subject.trim().to_string();
    }
    format!("{put}{}", subject.trim()).trim_end().to_string()
}

fn quote_of(mail: &Mail, text: &str, forwarded: bool) -> Quote {
    let row = &mail.row;
    let when = DateTime::parse_from_rfc3339(&row.received_at)
        .map(|t| {
            t.with_timezone(&Local)
                .format("%-d %B %Y at %H:%M")
                .to_string()
        })
        .unwrap_or_default();
    let who = |p: &Party| match (p.name.as_str(), p.address.as_str()) {
        ("", address) => address.to_string(),
        (name, "") => name.to_string(),
        (name, address) => format!("{name} <{address}>"),
    };
    let head = if forwarded {
        let list = |l: &[Party]| l.iter().map(who).collect::<Vec<_>>().join(", ");
        let mut lines = vec![
            "---------- Forwarded mail ----------".to_string(),
            format!("From: {}", who(&row.from)),
            format!("Date: {when}"),
            format!("Subject: {}", row.subject),
            format!("To: {}", list(&mail.to)),
        ];
        if !mail.cc.is_empty() {
            lines.push(format!("Cc: {}", list(&mail.cc)));
        }
        lines.join("\n")
    } else {
        format!("On {when}, {} wrote:", who(&row.from))
    };
    let mut text = text.to_string();
    let long = text.char_indices().nth(MOST_QUOTE);
    if let Some((end, _)) = long {
        text.truncate(end);
    }
    if long.is_some() || mail.cut {
        text.push_str("\n[...]");
    }
    Quote {
        head,
        text,
        forwarded,
    }
}

/// Everybody once: who is in To isn't in Cc too.
fn once_each(people: &mut People) {
    let mut seen = HashSet::new();
    for list in [&mut people.to, &mut people.cc, &mut people.bcc] {
        list.retain(|p| seen.insert(p.address.to_lowercase()));
    }
}

// --- reading and changing --------------------------------------------------------------------------------

const ROW: &str =
    "SELECT id, source_id, kind, about, from_name, people, subject, text, quote, state, said, \
                          changed_at, origin, goes, goes_at FROM mail_drafts";

fn row(r: &Row<'_>) -> rusqlite::Result<(Draft, Origin)> {
    let read = |n: usize| -> rusqlite::Result<String> { r.get(n) };
    let kind = read(2)?;
    let state = read(9)?;
    let quote: Option<String> = r.get(8)?;
    let origin: Origin = serde_json::from_str(&read(12)?).unwrap_or_default();
    let mut draft = Draft {
        id: r.get(0)?,
        source_id: r.get(1)?,
        kind: Kind::EVERY
            .into_iter()
            .find(|k| k.word() == kind)
            .unwrap_or(Kind::New),
        about: r.get(3)?,
        from_name: r.get(4)?,
        people: serde_json::from_str(&read(5)?).unwrap_or_default(),
        subject: r.get(6)?,
        text: r.get(7)?,
        quote: quote.and_then(|q| serde_json::from_str(&q).ok()),
        // A word PM doesn't know is no reason to send something again.
        state: [State::Draft, State::Sending, State::Waits]
            .into_iter()
            .find(|s| s.word() == state)
            .unwrap_or(State::Unsure),
        said: r.get(10)?,
        came_from: None,
        files: Vec::new(),
        files_left: 0,
        changed_at: r.get(11)?,
        goes: r.get::<_, Option<String>>(13)?.map(|w| Goes::read(&w)),
        goes_at: r.get(14)?,
    };
    if draft.kind == Kind::Forward {
        draft.files_left = origin.files;
    }
    draft.came_from = origin.from.clone().filter(|from| {
        draft.kind.answers()
            && !draft
                .people
                .all()
                .any(|p| p.address.eq_ignore_ascii_case(from))
    });
    Ok((draft, origin))
}

/// Every mail being written, the one changed last first.
pub fn drafts(conn: &Connection) -> Result<Vec<Draft>> {
    let mut stmt = conn.prepare(&format!("{ROW} ORDER BY changed_at DESC, id DESC"))?;
    let rows = stmt.query_map([], |r| Ok(row(r)?.0))?;
    let mut all = rows.collect::<std::result::Result<Vec<_>, _>>()?;
    for draft in &mut all {
        draft.files = files(conn, draft.id)?;
    }
    Ok(all)
}

fn read(conn: &Connection, id: i64) -> Result<(Draft, Origin)> {
    let (mut draft, origin) = conn
        .query_row(&format!("{ROW} WHERE id = ?1"), [id], row)
        .optional()?
        .ok_or_else(gone)?;
    draft.files = files(conn, id)?;
    Ok((draft, origin))
}

fn files(conn: &Connection, id: i64) -> Result<Vec<DraftFile>> {
    let mut stmt = conn.prepare(
        "SELECT id, name, size, own FROM mail_draft_files WHERE draft_id = ?1 ORDER BY id",
    )?;
    let rows = stmt.query_map([id], |r| {
        Ok(DraftFile {
            id: r.get(0)?,
            name: r.get(1)?,
            size: r.get::<_, i64>(2)?.unsigned_abs(),
            own: r.get(3)?,
        })
    })?;
    Ok(rows.collect::<std::result::Result<_, _>>()?)
}

pub fn draft(conn: &Connection, id: i64) -> Result<Draft> {
    Ok(read(conn, id)?.0)
}

/// Keep what the person changed. Only a draft can change: not one that is on its way, or may have gone.
pub fn save(conn: &Connection, id: i64, edit: &Edit) -> Result<Draft> {
    if edit.text.chars().count() > MOST_TEXT || edit.subject.chars().count() > MOST_SUBJECT {
        return Err(said("This is too long for a mail."));
    }
    if edit.people.all().count() > MOST_PEOPLE {
        return Err(said("PM sends a mail to at most 100 people."));
    }
    let (now, mut origin) = read(conn, id)?;
    still_a_draft(&now)?;
    if store::account(conn, &edit.source_id)?.is_none() {
        return Err(said("This mail account isn't in PM any more."));
    }
    if now.source_id != edit.source_id {
        // The conversation's id at Gmail is that of one mailbox.
        origin.thread = None;
    }
    let changed = conn.execute(
        "UPDATE mail_drafts SET source_id = ?2, from_name = ?3, people = ?4, subject = ?5, text = ?6, \
                quote = CASE WHEN ?7 THEN quote END, origin = ?8, said = NULL, \
                changed_at = strftime('%Y-%m-%dT%H:%M:%fZ','now') \
          WHERE id = ?1 AND state = 'draft'",
        params![
            id,
            edit.source_id,
            edit.from_name,
            json(&edit.people)?,
            edit.subject,
            edit.text,
            edit.quoted,
            json(&origin)?,
        ],
    )?;
    if changed == 0 {
        return Err(said(ON_ITS_WAY));
    }
    draft(conn, id)
}

/// Take files along: the person's `own`, or those of the mail that is handed on, which come all at once.
/// Copies: what happens to a file on the disk later changes nothing here.
pub fn add_files(conn: &Connection, id: i64, new: &[Along], own: bool) -> Result<Draft> {
    let tx = conn.unchecked_transaction()?;
    let (draft, mut origin) = read(&tx, id)?;
    still_a_draft(&draft)?;
    if !own && origin.files == 0 {
        // They are here already: two presses, or two windows.
        return Ok(draft);
    }
    if draft.files.len() + new.len() > MOST_FILES {
        return Err(said("PM sends at most 50 files with one mail."));
    }
    // What the account takes is asked when the mail goes out, since the person may still change the account.
    let (most, _) = most_of_files(Provider::Gmail);
    let all = draft.files.iter().map(|f| f.size);
    if all
        .chain(new.iter().map(|f| f.bytes.len() as u64))
        .sum::<u64>()
        > most
    {
        return Err(said(
            "These files are too large for a mail. 25 MB together is the most.",
        ));
    }
    for file in new {
        tx.execute(
            "INSERT INTO mail_draft_files(draft_id, name, size, own, sum, bytes) \
             VALUES (?1, ?2, ?3, ?4, ?5, ?6)",
            params![
                id,
                crate::pathguard::plain_file_name(&file.name),
                file.bytes.len() as i64,
                own,
                sum(&file.bytes),
                file.bytes
            ],
        )?;
    }
    if !own {
        origin.files = 0;
        tx.execute(
            "UPDATE mail_drafts SET origin = ?2 WHERE id = ?1",
            params![id, json(&origin)?],
        )?;
    }
    touch(&tx, id)?;
    let draft = read(&tx, id)?.0;
    tx.commit()?;
    Ok(draft)
}

/// Leave one file out again.
pub fn drop_file(conn: &Connection, id: i64, file: i64) -> Result<Draft> {
    still_a_draft(&draft(conn, id)?)?;
    conn.execute(
        "DELETE FROM mail_draft_files WHERE id = ?1 AND draft_id = ?2",
        [file, id],
    )?;
    touch(conn, id)?;
    draft(conn, id)
}

fn touch(conn: &Connection, id: i64) -> Result<()> {
    conn.execute(
        "UPDATE mail_drafts SET said = NULL, changed_at = strftime('%Y-%m-%dT%H:%M:%fZ','now') \
          WHERE id = ?1",
        [id],
    )?;
    Ok(())
}

fn still_a_draft(draft: &Draft) -> Result<()> {
    if draft.state == State::Waits {
        return Err(said(IT_WAITS));
    }
    if draft.state != State::Draft {
        return Err(said(ON_ITS_WAY));
    }
    Ok(())
}

const IT_WAITS: &str = "This mail waits to go out. Take it back first to change it.";
const ON_ITS_WAY: &str = "This mail is on its way, so it can't be changed any more.";

fn sum(bytes: &[u8]) -> String {
    let digest = Sha256::digest(bytes);
    digest.iter().map(|b| format!("{b:02x}")).collect()
}

/// Throw a draft away. Not one that is on its way.
pub fn discard(conn: &Connection, id: i64) -> Result<()> {
    conn.execute(
        "DELETE FROM mail_drafts WHERE id = ?1 AND state != 'sending'",
        [id],
    )?;
    Ok(())
}

// --- going out -------------------------------------------------------------------------------------------

/// The mail as it would go out now, or what is missing.
pub fn look(conn: &Connection, id: i64) -> Result<Look> {
    let (draft, origin) = read(conn, id)?;
    let account = sender(conn, &draft)?;
    let mut people = draft.people.clone();
    once_each(&mut people);
    if people.all().next().is_none() {
        return Err(said("Add somebody to send this to."));
    }
    if people.all().count() > MOST_PEOPLE {
        return Err(said("PM sends a mail to at most 100 people."));
    }
    if let Some(bad) = people.all().find(|p| !is_address(&p.address)) {
        // On the person's own screen, about what they typed there.
        return Err(Error::Other(format!(
            "PM can't send to \u{201c}{}\u{201d}. Check how it is written.",
            if bad.address.is_empty() {
                &bad.name
            } else {
                &bad.address
            }
        )));
    }
    let (most, words_for_it) = most_of_files(account.provider);
    if draft.files.iter().map(|f| f.size).sum::<u64>() > most {
        return Err(Error::Other(format!(
            "{words_for_it} Leave one out, or send it from another account."
        )));
    }
    let added = if draft.kind.answers() {
        people
            .all()
            .map(|p| p.address.to_lowercase())
            .filter(|a| !origin.had_it.contains(a))
            .collect()
    } else {
        Vec::new()
    };
    let from = Party {
        name: draft.from_name.trim().to_string(),
        address: account.sign_in.address,
    };
    let words = words(&draft.text, draft.quote.as_ref());
    let subject = draft.subject.trim().to_string();
    let mut look = Look {
        from,
        to: people.to,
        cc: people.cc,
        bcc: people.bcc,
        added,
        subject,
        words,
        files: draft.files,
        seal: String::new(),
    };
    look.seal = seal(&draft.source_id, &look, &sums(conn, id)?)?;
    Ok(look)
}

/// The account a draft goes from, if the person lets PM send from it.
fn sender(conn: &Connection, draft: &Draft) -> Result<Account> {
    let account = store::account(conn, &draft.source_id)?.ok_or_else(gone)?;
    if !account.sign_in.sends {
        return Err(said("Turn on sending for this account first."));
    }
    if account.refused {
        return Err(said(
            "PM is signed out of this mailbox. Sign in again in Settings \u{203a} Connectors.",
        ));
    }
    Ok(account)
}

/// What is in each file, as a number that no other file has.
fn sums(conn: &Connection, id: i64) -> Result<Vec<(String, String)>> {
    let mut stmt =
        conn.prepare("SELECT name, sum FROM mail_draft_files WHERE draft_id = ?1 ORDER BY id")?;
    let rows = stmt.query_map([id], |r| Ok((r.get(0)?, r.get(1)?)))?;
    Ok(rows.collect::<std::result::Result<_, _>>()?)
}

fn seal(source_id: &str, look: &Look, files: &[(String, String)]) -> Result<String> {
    let all = json(&(
        source_id,
        &look.from,
        &look.to,
        &look.cc,
        &look.bcc,
        &look.subject,
        &look.words,
        files,
    ))?;
    Ok(sum(all.as_bytes()))
}

const CHANGED: &str = "This mail changed since you looked at it. Look at it again before it goes.";

/// A mail that is on its way.
#[derive(Debug)]
pub struct Claimed {
    pub account: Account,
    pub letter: Letter,
    pub thread: Option<String>,
}

/// Take a draft to send it, if the person saw what goes out. From here on it is no draft until
/// [`settle`] says so.
pub fn claim(
    conn: &Connection,
    id: i64,
    seen: &str,
    date: DateTime<FixedOffset>,
) -> Result<Claimed> {
    let tx = conn.unchecked_transaction()?;
    let (draft, origin) = read(&tx, id)?;
    let look = look(&tx, id)?;
    if look.seal != seen {
        return Err(said(CHANGED));
    }
    let account = sender(&tx, &draft)?;
    let host = account.sign_in.address.rsplit('@').next().unwrap_or("pm");
    let message_id = format!("{}@{host}", uuid::Uuid::new_v4());
    let taken = tx.execute(
        "UPDATE mail_drafts SET state = 'sending', said = NULL, message_id = ?2, \
                changed_at = strftime('%Y-%m-%dT%H:%M:%fZ','now') \
          WHERE id = ?1 AND state IN ('draft', 'waits')",
        params![id, message_id],
    )?;
    if taken != 1 {
        return Err(said("This mail is on its way already."));
    }
    store::put_name(&tx, &account.source_id, &look.from.name)?;
    let files = whole_files(&tx, id)?;
    tx.commit()?;
    let answers = origin.id.filter(|_| draft.kind.answers());
    Ok(Claimed {
        account,
        letter: Letter {
            from: look.from,
            to: look.to,
            cc: look.cc,
            bcc: look.bcc,
            subject: look.subject,
            text: draft.text,
            quote: draft.quote,
            files,
            message_id,
            before: if answers.is_some() {
                origin.before
            } else {
                Vec::new()
            },
            answers,
            date,
        },
        thread: origin.thread,
    })
}

fn whole_files(conn: &Connection, id: i64) -> Result<Vec<Along>> {
    let mut stmt =
        conn.prepare("SELECT name, bytes FROM mail_draft_files WHERE draft_id = ?1 ORDER BY id")?;
    let rows = stmt.query_map([id], |r| {
        Ok(Along {
            name: r.get(0)?,
            bytes: r.get(1)?,
        })
    })?;
    Ok(rows.collect::<std::result::Result<_, _>>()?)
}

/// What became of a mail that was on its way: gone out, a draft again with why, or nobody knows.
pub fn settle(conn: &Connection, id: i64, fate: super::send::Fate) -> Result<()> {
    use super::send::Fate;
    match fate {
        Fate::Sent => {
            conn.execute(
                "DELETE FROM mail_drafts WHERE id = ?1 AND state = 'sending'",
                [id],
            )?;
        }
        Fate::No(why) => {
            // Without a connection one that waits goes on waiting.
            let waits = matches!(why, MailError::Offline | MailError::Busy);
            conn.execute(
                "UPDATE mail_drafts SET said = ?2, \
                        state = CASE WHEN ?3 AND goes IS NOT NULL THEN 'waits' ELSE 'draft' END, \
                        goes = CASE WHEN ?3 THEN goes END, goes_at = CASE WHEN ?3 THEN goes_at END, \
                        seal = CASE WHEN ?3 THEN seal END \
                  WHERE id = ?1 AND state = 'sending'",
                params![id, why.words(), waits],
            )?;
        }
        Fate::Unsure => {
            conn.execute(
                "UPDATE mail_drafts SET state = 'unsure' WHERE id = ?1 AND state = 'sending'",
                [id],
            )?;
        }
    }
    Ok(())
}

/// Mails that were on their way when PM was closed: nobody knows of them any more, but for those of
/// `on_the_way`. One that lies in Sent by now went out.
pub fn look_after(conn: &Connection, on_the_way: &[i64]) -> Result<()> {
    let mut stmt = conn
        .prepare("SELECT id, message_id FROM mail_drafts WHERE state IN ('sending', 'unsure')")?;
    let found = stmt
        .query_map([], |r| {
            Ok((r.get::<_, i64>(0)?, r.get::<_, Option<String>>(1)?))
        })?
        .collect::<std::result::Result<Vec<_>, _>>()?;
    for (id, message_id) in found {
        if on_the_way.contains(&id) {
            continue;
        }
        let there = match &message_id {
            Some(m) => store::has_message(conn, m)?,
            None => false,
        };
        if there {
            conn.execute("DELETE FROM mail_drafts WHERE id = ?1", [id])?;
        } else {
            settle(conn, id, super::send::Fate::Unsure)?;
        }
    }
    Ok(())
}

/// The person looked in Sent and says whether a mail PM isn't sure of went out.
pub fn decide(conn: &Connection, id: i64, went: bool) -> Result<()> {
    let sql = if went {
        "DELETE FROM mail_drafts WHERE id = ?1 AND state = 'unsure'"
    } else {
        "UPDATE mail_drafts SET state = 'draft', said = NULL, message_id = NULL, goes = NULL, \
                goes_at = NULL, seal = NULL \
          WHERE id = ?1 AND state = 'unsure'"
    };
    conn.execute(sql, [id])?;
    Ok(())
}

// --- later ------------------------------------------------------------------------------------------------

const LATE: &str =
    "Its time passed while PM couldn't send it. Look at it and say whether it still goes.";
const OLD: &str = "It has waited for more than a day. Look at it and say whether it still goes.";
const ANOTHER_ADDRESS: &str =
    "The sender of that mail wants answers at another address, which PM has put in. Look at it again.";

/// Have a mail go out later, if the person saw what goes out (`seen`). `at` is the time they chose.
pub fn hold(
    conn: &Connection,
    id: i64,
    seen: &str,
    goes: Goes,
    at: Option<DateTime<Utc>>,
    now: DateTime<Utc>,
) -> Result<Draft> {
    if (goes == Goes::At) != at.is_some() {
        return Err(said("Choose when this mail goes out."));
    }
    if at.is_some_and(|at| at <= now) {
        return Err(said("That time has passed. Choose a later one."));
    }
    if at.is_some_and(|at| at > now + Duration::days(MOST_DAYS_AHEAD)) {
        return Err(said("PM can send a mail at most a year from now."));
    }
    let tx = conn.unchecked_transaction()?;
    still_a_draft(&draft(&tx, id)?)?;
    if look(&tx, id)?.seal != seen {
        return Err(said(CHANGED));
    }
    tx.execute(
        "UPDATE mail_drafts SET state = 'waits', said = NULL, goes = ?2, goes_at = ?3, held_at = ?4, \
                seal = ?5 \
          WHERE id = ?1 AND state = 'draft'",
        params![id, goes.word(), at.map(stamp), stamp(now), seen],
    )?;
    let draft = draft(&tx, id)?;
    tx.commit()?;
    Ok(draft)
}

/// A mail that waits is a draft again. One that is on its way already isn't.
pub fn hold_back(conn: &Connection, id: i64) -> Result<Draft> {
    conn.execute(
        "UPDATE mail_drafts SET state = 'draft', said = NULL, goes = NULL, goes_at = NULL, seal = NULL \
          WHERE id = ?1 AND state = 'waits'",
        [id],
    )?;
    let draft = draft(conn, id)?;
    if draft.state != State::Draft {
        return Err(said(ON_ITS_WAY));
    }
    Ok(draft)
}

/// The seal of what the person saw when they had a mail wait. `None` once it doesn't.
pub fn held(conn: &Connection, id: i64) -> Result<Option<String>> {
    Ok(conn
        .query_row(
            "SELECT seal FROM mail_drafts WHERE id = ?1 AND state = 'waits'",
            [id],
            |r| r.get(0),
        )
        .optional()?
        .flatten())
}

/// The mails that may go out now without another word, the first to go first: those whose time has come, and
/// for the account that was just `reached` those that waited for a connection. What is too late for that asks
/// from now on.
pub fn due(conn: &Connection, reached: Option<&str>, now: DateTime<Utc>) -> Result<Vec<i64>> {
    for (goes, since, before, why) in [
        (
            Goes::At,
            "goes_at",
            now - Duration::minutes(LATE_MINUTES),
            LATE,
        ),
        (
            Goes::Online,
            "held_at",
            now - Duration::hours(WAITS_HOURS),
            OLD,
        ),
    ] {
        conn.execute(
            &format!(
                "UPDATE mail_drafts SET goes = 'ask', said = ?3 \
                  WHERE state = 'waits' AND goes = ?1 AND {since} < ?2"
            ),
            params![goes.word(), stamp(before), why],
        )?;
    }
    let mut stmt = conn.prepare(
        "SELECT id FROM mail_drafts WHERE state = 'waits' AND ( \
                (goes = 'at' AND goes_at <= ?1) OR (goes = 'online' AND source_id = ?2)) \
          ORDER BY COALESCE(goes_at, held_at), id",
    )?;
    let rows = stmt.query_map(params![stamp(now), reached], |r| r.get(0))?;
    Ok(rows.collect::<std::result::Result<_, _>>()?)
}

/// One that was to go doesn't, as it isn't what the person saw any more or its account can't send: it is a
/// draft again and says why.
pub fn not_as_it_was(conn: &Connection, id: i64, why: &str) -> Result<()> {
    conn.execute(
        "UPDATE mail_drafts SET state = 'draft', said = ?2, goes = NULL, goes_at = NULL, seal = NULL \
          WHERE id = ?1 AND state = 'waits'",
        params![id, why],
    )?;
    Ok(())
}

/// One that couldn't be asked about or sent now stays as it is, and says why.
pub fn not_now(conn: &Connection, id: i64, why: MailError) -> Result<()> {
    conn.execute(
        "UPDATE mail_drafts SET said = ?2 WHERE id = ?1 AND state IN ('draft', 'waits')",
        params![id, why.words()],
    )?;
    Ok(())
}

/// The mail an answer is to, when its headers are still to be asked for.
pub fn unasked(conn: &Connection, id: i64) -> Result<Option<i64>> {
    let (draft, origin) = read(conn, id)?;
    Ok(draft.about.filter(|_| origin.unasked))
}

/// Now it is known what the answered mail's headers say. `false` when its sender wants answers somewhere else
/// than where this one goes: then that is put in, and the person looks at it again.
pub fn asked_now(conn: &Connection, id: i64, asked: &Answering) -> Result<bool> {
    let (draft, mut origin) = read(conn, id)?;
    if !origin.unasked {
        return Ok(true);
    }
    origin.unasked = false;
    origin.before = asked.before.clone();
    origin.thread = asked.thread.clone();
    let wants = |p: &Party| {
        asked
            .reply_to
            .iter()
            .any(|r| r.address.eq_ignore_ascii_case(&p.address))
    };
    let their_own = |p: &Party| {
        origin
            .from
            .as_deref()
            .is_some_and(|from| p.address.eq_ignore_ascii_case(from))
    };
    let mut people = draft.people.clone();
    // Only the sender's own address makes way for it: whom else the person wrote to is theirs to say.
    let elsewhere = !asked.reply_to.is_empty()
        && !people.to.iter().any(wants)
        && people.to.iter().any(their_own);
    if elsewhere {
        let at = people.to.iter().position(their_own).unwrap_or(0);
        people.to.splice(at..=at, asked.reply_to.iter().cloned());
        once_each(&mut people);
    }
    let known = asked.reply_to.iter().map(|p| p.address.to_lowercase());
    origin.had_it.extend(known);
    conn.execute(
        "UPDATE mail_drafts SET origin = ?2, people = ?3 WHERE id = ?1",
        params![id, json(&origin)?, json(&people)?],
    )?;
    if elsewhere {
        conn.execute(
            "UPDATE mail_drafts SET state = 'draft', said = ?2, goes = NULL, goes_at = NULL, seal = NULL \
              WHERE id = ?1",
            params![id, ANOTHER_ADDRESS],
        )?;
    }
    Ok(!elsewhere)
}

fn json<T: Serialize>(value: &T) -> Result<String> {
    serde_json::to_string(value).map_err(|_| said("PM couldn't save this mail."))
}

#[cfg(test)]
#[path = "outbox_tests.rs"]
mod tests;
