// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

//! Gmail, through its API, at the one address below (INVARIANTS.md I-47). Everything here is a `GET`, with
//! a sign-in that Google limits to reading mail and label names until the person turns filing, sending or rules
//! on.
//!
//! - Here: the sign-in, the questions PM asks, and what a refusal means.
//! - [`parse`]: Gmail's answers as mails. Pure.
//! - [`odd`]: an answer PM can't use, and the code that says so.
//! - [`sync`]: one account's pass.
//! - [`change`]: the three questions that change something, for filing and nothing else.
//! - [`filters`]: Gmail's own filters, for the rules a person has run there and nothing else.
//! - [`send`]: sending one mail, for the person's own press and nothing else.
//!
//! **How fast.** Google counts every question against a budget per account and minute, and a whole mail
//! costs three times as much as its headers. [`Pace`] keeps PM under it, so a large mailbox takes its
//! time and nothing else that reads the account is turned away.

pub mod change;
pub mod filters;
pub mod odd;
pub mod parse;
pub mod send;
pub mod sync;

use std::collections::HashMap;
use std::time::Duration;

use serde::de::DeserializeOwned;
use serde::Deserialize;
use tokio::time::Instant;

use super::imap::MailError;
use super::text::Answering;
use crate::error::Error;
use crate::google_refusal::{names_a_usage_limit, says_api_disabled};
use crate::{google, secrets};
pub use odd::{Asked, How, Odd};
use parse::RawMail;

/// The one address PM asks. Every question is a path under it.
const API: &str = "https://gmail.googleapis.com/gmail/v1/users/me/";
/// The most bytes PM takes of one answer.
const MOST: usize = 24 * 1024 * 1024;
/// And of a file, which comes as letters: Gmail takes no mail over 50 MB, and hardly any over 25.
const MOST_FILE: usize = 72 * 1024 * 1024;
/// How long Gmail gets for an answer, and for a file on a slow line.
const WAIT: Duration = Duration::from_secs(30);
const FILE_WAIT: Duration = Duration::from_secs(600);
/// How many ids one page lists: the most Gmail gives.
const PAGE: &str = "500";
/// No mailbox has more pages than this: a list that never ends is an answer PM doesn't follow.
const MOST_PAGES: usize = 20_000;

pub(super) type Answer<T> = std::result::Result<T, MailError>;

impl From<Odd> for MailError {
    fn from(odd: Odd) -> Self {
        MailError::Odd(odd)
    }
}

fn odd(asked: Asked, how: How) -> MailError {
    Odd { asked, how }.into()
}

/// The page looks for "isn't turned on" to put the link to Google's page beside it (`gmailApiOff`).
pub const API_OFF: MailError = MailError::Failed(
    "The Gmail API isn't turned on in your Google Cloud project. Turn it on, wait a minute, then check again.",
);

/// Where an account's Gmail sign-in is kept: apart from its Calendar, Contacts and Drive.
pub fn token_key(email: &str) -> String {
    secrets::token_key_for("google", super::store::SERVICE, email)
        .expect("google/mail is a token-bearing pair")
}

/// Whether PM holds a sign-in that lets it read the account's mail. The keychain, so no store guard may
/// be held.
pub fn may_read(email: &str) -> bool {
    google::token_has_scope(&token_key(email), google::GMAIL_READ_SCOPE).unwrap_or(false)
}

/// Sends PM's questions: Gmail, or in the tests a made-up mailbox.
pub trait Ask {
    /// The status and the body of `GET <API><path>?<query>`.
    async fn get(&self, path: &str, query: &[(&str, &str)]) -> Answer<(u16, String)>;
}

/// The real one, with an account's own sign-in.
pub struct Google {
    pub token_key: String,
}

impl Ask for Google {
    async fn get(&self, path: &str, query: &[(&str, &str)]) -> Answer<(u16, String)> {
        let (most, wait) = match path.contains("/attachments/") {
            true => (MOST_FILE, FILE_WAIT),
            false => (MOST, WAIT),
        };
        let url = format!("{API}{path}");
        google::authorized_get_text(&self.token_key, &url, query, most, wait)
            .await
            .map_err(no_answer)
    }
}

fn no_answer(e: Error) -> MailError {
    match e {
        Error::Reauth(_) => MailError::SignedOut,
        Error::Http(_) => MailError::Offline,
        _ => MailError::Failed("PM couldn't ask Gmail."),
    }
}

/// What a refusal means for the account. Google's own words go no further than this.
fn refusal(asked: Asked, status: u16, body: &str) -> MailError {
    match status {
        400 if body.contains("Mail service not enabled") => MailError::NoMailbox,
        401 => MailError::SignedOut,
        403 if says_api_disabled(body) => API_OFF,
        403 if names_a_usage_limit(body) => MailError::Busy,
        // The sign-in doesn't let PM read mail (any more).
        403 => MailError::SignedOut,
        404 | 410 => MailError::Gone,
        429 | 500..=599 => MailError::Busy,
        _ => odd(asked, How::status(status, body)),
    }
}

// --- how fast ------------------------------------------------------------------------------------------

/// What each question costs, in Google's units (developers.google.com/workspace/gmail/api/guides/quotas,
/// read 2026-12-29). An account has 6,000 a minute in the person's own project.
mod cost {
    pub const LIST: f64 = 5.0;
    pub const HISTORY: f64 = 2.0;
    pub const LABELS: f64 = 1.0;
    pub const HEADERS: f64 = 20.0;
    pub const WHOLE: f64 = 60.0;
    pub const ATTACHED: f64 = 20.0;
    pub const CHANGE: f64 = 5.0;
    pub const CHANGE_MANY: f64 = 50.0;
    pub const NEW_LABEL: f64 = 5.0;
    pub const SEND: f64 = 100.0;
    pub const FILTERS: f64 = 5.0;
}

/// What may be spent at once, and what comes back each second: together under the minute's budget, with
/// room for a mail the person opens meanwhile.
const AT_ONCE: f64 = 1_000.0;
const PER_SECOND: f64 = 78.0;

struct Pace {
    left: f64,
    at: Instant,
}

impl Pace {
    fn new() -> Pace {
        Pace {
            left: AT_ONCE,
            at: Instant::now(),
        }
    }

    /// Take `units`, and say how long to wait first.
    fn spend(&mut self, units: f64, now: Instant) -> Duration {
        let back = now.duration_since(self.at).as_secs_f64() * PER_SECOND;
        self.left = (self.left + back).min(AT_ONCE) - units;
        self.at = now;
        Duration::from_secs_f64((-self.left / PER_SECOND).max(0.0))
    }
}

// --- the questions ---------------------------------------------------------------------------------------

/// A label, or one of the folders Gmail makes out of labels (Inbox, Sent).
#[derive(Debug, Clone, PartialEq, Eq, Deserialize)]
pub struct Label {
    pub id: String,
    #[serde(default)]
    pub name: String,
    /// `system` for Gmail's own.
    #[serde(default, rename = "type")]
    pub kind: String,
}

/// Something that happened in the mailbox since PM last looked, in the order it happened.
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum Event {
    Added(String),
    Deleted(String),
    Labels {
        id: String,
        added: Vec<String>,
        removed: Vec<String>,
    },
}

/// Which mails to list.
#[derive(Debug, Clone, Copy)]
pub enum Which<'a> {
    All,
    Label(&'a str),
    /// Received since this moment, in seconds.
    Since(i64),
}

/// How much of a mail to ask for.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Much {
    /// Who, what and when.
    Headers,
    Whole,
}

pub struct Client<A> {
    ask: A,
    pace: Pace,
}

impl<A> Client<A> {
    pub fn new(ask: A) -> Client<A> {
        Client {
            ask,
            pace: Pace::new(),
        }
    }

    async fn wait_for(&mut self, units: f64) {
        let wait = self.pace.spend(units, Instant::now());
        if !wait.is_zero() {
            tokio::time::sleep(wait).await;
        }
    }
}

impl<A: Ask> Client<A> {
    async fn get<T: DeserializeOwned + Default>(
        &mut self,
        asked: Asked,
        units: f64,
        path: &str,
        query: &[(&str, &str)],
    ) -> Answer<T> {
        self.wait_for(units).await;
        let (status, body) = self.ask.get(path, query).await?;
        if !(200..300).contains(&status) {
            eprintln!("{}", odd::log_line(asked, query, status, &body));
            return Err(refusal(asked, status, &body));
        }
        // An empty page (a label without mail, a history where nothing happened) comes as status 204 and
        // nothing at all.
        if body.trim().is_empty() {
            return Ok(T::default());
        }
        let read = match serde_json::from_str(&body) {
            Err(e) => match odd::with_whole_letters(&body) {
                Some(mended) => serde_json::from_str(&mended),
                None => Err(e),
            },
            read => read,
        };
        read.map_err(|e| {
            let odd = Odd {
                asked,
                how: How::json(&e),
            };
            eprintln!("mail: Gmail's answer can't be read: {}", odd.code());
            odd.into()
        })
    }

    pub async fn labels(&mut self) -> Answer<Vec<Label>> {
        #[derive(Default, Deserialize)]
        #[serde(default)]
        struct Labels {
            labels: Vec<Label>,
        }
        let found: Labels = self.get(Asked::Labels, cost::LABELS, "labels", &[]).await?;
        Ok(found.labels)
    }

    /// The ids of the mails asked for, newest first. Without spam and deleted mail, but for a label's.
    pub async fn ids(&mut self, which: Which<'_>) -> Answer<Vec<String>> {
        let found = self.listed(which, "messages/id,nextPageToken").await?;
        Ok(found.into_iter().map(|m| m.id).collect())
    }

    /// The conversation of every mail but spam and deleted ones, by the mail's id.
    pub async fn conversations(&mut self) -> Answer<HashMap<String, String>> {
        let fields = "messages(id,threadId),nextPageToken";
        let found = self.listed(Which::All, fields).await?;
        Ok(found
            .into_iter()
            .filter_map(|m| Some((m.id, m.thread_id?)))
            .collect())
    }

    async fn listed(&mut self, which: Which<'_>, fields: &str) -> Answer<Vec<Id>> {
        let since;
        let mut query = vec![("maxResults", PAGE), ("fields", fields)];
        match which {
            Which::All => {}
            Which::Label(id) => {
                query.extend([("labelIds", id), ("includeSpamTrash", "true")]);
            }
            Which::Since(at) => {
                since = format!("after:{at}");
                query.push(("q", &since));
            }
        }
        let mut out = Vec::new();
        let mut token: Option<String> = None;
        for _ in 0..MOST_PAGES {
            let mut query = query.clone();
            if let Some(token) = &token {
                query.push(("pageToken", token));
            }
            let page: Ids = self
                .get(Asked::List, cost::LIST, "messages", &query)
                .await?;
            out.extend(page.messages);
            token = page.next_page_token;
            if token.is_none() {
                return Ok(out);
            }
        }
        Err(odd(Asked::List, How::Endless))
    }

    /// Where the mailbox's history stands now, by its newest mail. `None` for an empty mailbox. Where
    /// Gmail says it of the newest one in a way PM can't use, by one of the next.
    pub async fn standing(&mut self) -> Answer<Option<String>> {
        let query = [("maxResults", "5"), ("fields", "messages/id")];
        let newest: Ids = self
            .get(Asked::Newest, cost::LIST, "messages", &query)
            .await?;
        let mut end = Ok(None);
        for mail in newest.messages {
            end = self.history_at(&mail.id).await.map(Some);
            if !matches!(end, Err(MailError::Odd(_) | MailError::Gone)) {
                break;
            }
        }
        end
    }

    async fn history_at(&mut self, id: &str) -> Answer<String> {
        #[derive(Default, Deserialize)]
        #[serde(default, rename_all = "camelCase")]
        struct Standing {
            history_id: Option<String>,
        }
        let path = message_path(Asked::Newest, id)?;
        let query = [("format", "minimal"), ("fields", "historyId")];
        let at: Standing = self
            .get(Asked::Newest, cost::HEADERS, &path, &query)
            .await?;
        at.history_id
            .ok_or_else(|| odd(Asked::Newest, How::Missing))
    }

    /// What happened since `from`, oldest first, and where the history stands now. [`MailError::Gone`]
    /// when Gmail doesn't reach back that far.
    pub async fn events(&mut self, from: &str) -> Answer<(Vec<Event>, String)> {
        let mut out = Vec::new();
        let mut now = from.to_string();
        let mut token: Option<String> = None;
        for _ in 0..MOST_PAGES {
            let mut query = vec![("startHistoryId", from), ("maxResults", PAGE)];
            if let Some(token) = &token {
                query.push(("pageToken", token));
            }
            let page: History = self
                .get(Asked::History, cost::HISTORY, "history", &query)
                .await?;
            for h in page.history {
                out.extend(
                    h.messages_added
                        .into_iter()
                        .map(|m| Event::Added(m.message.id)),
                );
                for (changes, added) in [(h.labels_added, true), (h.labels_removed, false)] {
                    out.extend(changes.into_iter().map(|c| {
                        let (on, off) = if added {
                            (c.label_ids, Vec::new())
                        } else {
                            (Vec::new(), c.label_ids)
                        };
                        Event::Labels {
                            id: c.message.id,
                            added: on,
                            removed: off,
                        }
                    }));
                }
                out.extend(
                    h.messages_deleted
                        .into_iter()
                        .map(|m| Event::Deleted(m.message.id)),
                );
            }
            if let Some(at) = page.history_id {
                now = at;
            }
            token = page.next_page_token;
            if token.is_none() {
                return Ok((out, now));
            }
        }
        Err(odd(Asked::History, How::Endless))
    }

    pub async fn mail(&mut self, id: &str, much: Much) -> Answer<RawMail> {
        let asked = match much {
            Much::Whole => Asked::Mail,
            Much::Headers => Asked::Headers,
        };
        let path = message_path(asked, id)?;
        let mut mail: RawMail = match much {
            Much::Whole => {
                self.get(Asked::Mail, cost::WHOLE, &path, &[("format", "full")])
                    .await?
            }
            Much::Headers => {
                let mut query = vec![("format", "metadata")];
                query.extend(parse::HEADERS.iter().map(|h| ("metadataHeaders", *h)));
                self.get(Asked::Headers, cost::HEADERS, &path, &query)
                    .await?
            }
        };
        if mail.id != id {
            return Err(odd(asked, How::Missing));
        }
        // Gmail keeps a very long text apart from its mail.
        if let Some(attached) = mail.text_apart() {
            let text = self.kept_apart(Asked::LongText, id, &attached).await?;
            mail.put_text(text);
        }
        Ok(mail)
    }

    /// What an answer to a mail needs of it.
    pub async fn answering(&mut self, id: &str) -> Answer<Answering> {
        let path = message_path(Asked::Answering, id)?;
        let mut query = vec![("format", "metadata")];
        query.extend(parse::ANSWERING.iter().map(|h| ("metadataHeaders", *h)));
        let mail: RawMail = self
            .get(Asked::Answering, cost::HEADERS, &path, &query)
            .await?;
        if mail.id != id {
            return Err(odd(Asked::Answering, How::Missing));
        }
        Ok(mail.answering())
    }

    /// What Gmail keeps apart from its mail, as it writes it: a long text, a picture, a file.
    pub async fn kept_apart(&mut self, asked: Asked, id: &str, piece: &str) -> Answer<String> {
        #[derive(Default, Deserialize)]
        #[serde(default)]
        struct Body {
            data: String,
        }
        let mail = message_path(asked, id)?;
        let path = format!("{mail}/attachments/{}", segment(asked, piece)?);
        let body: Body =
            self.get(asked, cost::ATTACHED, &path, &[])
                .await
                .map_err(|e| match e {
                    // The mail itself is there.
                    MailError::Gone => odd(asked, How::Status(404, None)),
                    e => e,
                })?;
        Ok(body.data)
    }
}

fn message_path(asked: Asked, id: &str) -> Answer<String> {
    Ok(format!("messages/{}", segment(asked, id)?))
}

/// An id that Gmail gave, as one step of a path. One made of anything else would ask another question.
fn segment(asked: Asked, id: &str) -> Answer<&str> {
    let plain = |c: char| c.is_ascii_alphanumeric() || matches!(c, '-' | '_' | '=');
    (!id.is_empty() && id.chars().all(plain))
        .then_some(id)
        .ok_or_else(|| odd(asked, How::Id))
}

#[derive(Default, Deserialize)]
struct Id {
    id: String,
    #[serde(default, rename = "threadId")]
    thread_id: Option<String>,
}

#[derive(Default, Deserialize)]
#[serde(default, rename_all = "camelCase")]
struct Ids {
    messages: Vec<Id>,
    next_page_token: Option<String>,
}

#[derive(Default, Deserialize)]
#[serde(default, rename_all = "camelCase")]
struct History {
    history: Vec<Happened>,
    next_page_token: Option<String>,
    history_id: Option<String>,
}

#[derive(Default, Deserialize)]
#[serde(default, rename_all = "camelCase")]
struct Happened {
    messages_added: Vec<OfMail>,
    messages_deleted: Vec<OfMail>,
    labels_added: Vec<OfLabels>,
    labels_removed: Vec<OfLabels>,
}

#[derive(Deserialize)]
struct OfMail {
    message: Id,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct OfLabels {
    message: Id,
    #[serde(default)]
    label_ids: Vec<String>,
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_refusal_says_what_to_do_about_it() {
        let refusal = |status, body| super::refusal(Asked::List, status, body);
        assert_eq!(refusal(401, ""), MailError::SignedOut);
        assert_eq!(
            refusal(
                403,
                r#"{"error":{"details":[{"reason":"SERVICE_DISABLED"}]}}"#
            ),
            API_OFF
        );
        assert_eq!(
            refusal(
                403,
                r#"{"error":{"errors":[{"reason":"userRateLimitExceeded"}]}}"#
            ),
            MailError::Busy
        );
        assert_eq!(
            refusal(403, r#"{"error":{"status":"PERMISSION_DENIED"}}"#),
            MailError::SignedOut
        );
        assert_eq!(refusal(404, ""), MailError::Gone);
        assert_eq!(refusal(429, ""), MailError::Busy);
        assert_eq!(refusal(503, ""), MailError::Busy);
        assert_eq!(
            refusal(400, "mia@example.org"),
            odd(Asked::List, How::Status(400, None))
        );
        assert_eq!(
            refusal(
                400,
                r#"{"error":{"message":"Mail service not enabled","errors":[{"reason":"failedPrecondition"}]}}"#
            ),
            MailError::NoMailbox
        );
        // The page finds the link to Google's page by these words.
        assert!(API_OFF.words().contains("Gmail API isn't turned on"));
    }

    #[test]
    fn a_minute_of_questions_stays_under_googles_budget() {
        let start = Instant::now();
        let mut pace = Pace {
            left: AT_ONCE,
            at: start,
        };
        let (mut now, mut spent) = (start, 0.0);
        while now.duration_since(start) < Duration::from_secs(60) {
            now += pace.spend(cost::WHOLE, now);
            spent += cost::WHOLE;
        }
        assert!((4_000.0..5_900.0).contains(&spent), "{spent}");
        // After a quiet hour no more than the first helping has come back.
        pace.spend(0.0, now + Duration::from_secs(3_600));
        assert!(pace.left <= AT_ONCE);
    }

    #[test]
    fn an_id_can_only_be_an_id() {
        let segment = |id| super::segment(Asked::Mail, id).map(str::to_string);
        for good in ["19b2f0c4d1e5a6b7", "ANGjdJ_x-9", "ANGjdJ_x-9=="] {
            assert_eq!(segment(good), Ok(good.to_string()));
        }
        for bad in ["", "..", "a/b", "a?b=c", "a%2Fb", "a b"] {
            assert_eq!(segment(bad), Err(odd(Asked::Mail, How::Id)), "{bad}");
        }
    }

    /// Reading a Gmail mailbox does nothing to it: one function speaks to Google for that, and it can only
    /// `GET`. One other can `POST`: in `change.rs` for filing, in `send.rs` for sending, and in `filters.rs` for
    /// rules, which has the only `DELETE`. All only to Gmail's API.
    #[test]
    fn gmail_is_only_ever_asked_outside_filing_sending_and_rules() {
        let (mut calls, mut changes) = (0, 0);
        for (name, source) in crate::mail::sources() {
            if !name.starts_with("gmail/") {
                continue;
            }
            calls += source.matches("google::authorized_get_text(").count();
            changes += source.matches("authorized_post").count();
            if name != "gmail/change.rs" {
                for other in ["change::", "relabel", "make_label"] {
                    assert!(!source.contains(other), "{name} names {other}");
                }
            }
            let posts = ["gmail/change.rs", "gmail/send.rs", "gmail/filters.rs"].contains(&name);
            assert!(posts || !source.contains("authorized_post"), "{name} posts");
            assert_eq!(source.contains("messages/send"), name == "gmail/send.rs");
            let filters = name == "gmail/filters.rs";
            assert_eq!(source.contains("authorized_delete"), filters, "{name}");
            assert_eq!(source.contains("settings/"), filters, "{name}");
            for other in [
                "authorized_send",
                "authorized_get(",
                "valid_access_token",
                ".post(",
                ".put(",
                ".delete(",
            ] {
                assert!(!source.contains(other), "{name} names {other}");
            }
            for (at, _) in source.match_indices("https://") {
                let large = "https://gmail.googleapis.com/upload/gmail/v1/users/me/messages/send";
                assert!(
                    source[at..].starts_with(API)
                        || (name == "gmail/send.rs" && source[at..].starts_with(large)),
                    "{name} names another address"
                );
            }
        }
        assert_eq!((calls, changes), (1, 4));
        assert!(API.starts_with("https://gmail.googleapis.com/"));
    }
}
