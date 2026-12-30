// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

//! Gmail, through its API, at the one address below (INVARIANTS.md I-47). Everything here is a `GET`, with
//! a sign-in that Google limits to reading mail and label names until the person turns filing on.
//!
//! - Here: the sign-in, the questions PM asks, and what a refusal means.
//! - [`parse`]: Gmail's answers as mails. Pure.
//! - [`sync`]: one account's pass.
//! - [`change`]: the three questions that change something, for filing and nothing else.
//!
//! **How fast.** Google counts every question against a budget per account and minute, and a whole mail
//! costs three times as much as its headers. [`Pace`] keeps PM under it, so a large mailbox takes its
//! time and nothing else that reads the account is turned away.

pub mod change;
pub mod parse;
pub mod sync;

use std::time::Duration;

use serde::de::DeserializeOwned;
use serde::Deserialize;
use tokio::time::Instant;

use super::imap::MailError;
use crate::error::Error;
use crate::google_refusal::{names_a_usage_limit, says_api_disabled};
use crate::{google, secrets};
use parse::RawMail;

/// The one address PM asks. Every question is a path under it.
const API: &str = "https://gmail.googleapis.com/gmail/v1/users/me/";
/// The most bytes PM takes of one answer.
const MOST: usize = 24 * 1024 * 1024;
/// How many ids one page lists: the most Gmail gives.
const PAGE: &str = "500";
/// No mailbox has more pages than this: a list that never ends is an answer PM doesn't follow.
const MOST_PAGES: usize = 20_000;

pub(super) type Answer<T> = std::result::Result<T, MailError>;

pub const DIDNT_UNDERSTAND: MailError =
    MailError::Failed("Gmail answered in a way PM didn't understand.");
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
        google::authorized_get_text(&self.token_key, &format!("{API}{path}"), query, MOST)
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
fn refusal(status: u16, body: &str) -> MailError {
    match status {
        401 => MailError::SignedOut,
        403 if says_api_disabled(body) => API_OFF,
        403 if names_a_usage_limit(body) => MailError::Busy,
        // The sign-in doesn't let PM read mail (any more).
        403 => MailError::SignedOut,
        404 | 410 => MailError::Gone,
        429 | 500..=599 => MailError::Busy,
        _ => DIDNT_UNDERSTAND,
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

impl<A: Ask> Client<A> {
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

    async fn get<T: DeserializeOwned + Default>(
        &mut self,
        units: f64,
        path: &str,
        query: &[(&str, &str)],
    ) -> Answer<T> {
        self.wait_for(units).await;
        let (status, body) = self.ask.get(path, query).await?;
        if status != 200 {
            return Err(refusal(status, &body));
        }
        // Gmail sends an empty page as nothing at all.
        if body.trim().is_empty() {
            return Ok(T::default());
        }
        serde_json::from_str(&body).map_err(|_| DIDNT_UNDERSTAND)
    }

    pub async fn labels(&mut self) -> Answer<Vec<Label>> {
        #[derive(Default, Deserialize)]
        #[serde(default)]
        struct Labels {
            labels: Vec<Label>,
        }
        let found: Labels = self.get(cost::LABELS, "labels", &[]).await?;
        Ok(found.labels)
    }

    /// The ids of the mails asked for, newest first. Without spam and deleted mail.
    pub async fn ids(&mut self, which: Which<'_>) -> Answer<Vec<String>> {
        let since;
        let mut query = vec![
            ("maxResults", PAGE),
            ("fields", "messages/id,nextPageToken"),
        ];
        match which {
            Which::All => {}
            Which::Label(id) => query.push(("labelIds", id)),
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
            let page: Ids = self.get(cost::LIST, "messages", &query).await?;
            out.extend(page.messages.into_iter().map(|m| m.id));
            token = page.next_page_token;
            if token.is_none() {
                return Ok(out);
            }
        }
        Err(DIDNT_UNDERSTAND)
    }

    /// Where the mailbox's history stands now, by its newest mail. `None` for an empty mailbox.
    pub async fn standing(&mut self) -> Answer<Option<String>> {
        let newest: Ids = self
            .get(
                cost::LIST,
                "messages",
                &[("maxResults", "1"), ("fields", "messages/id")],
            )
            .await?;
        let Some(newest) = newest.messages.into_iter().next() else {
            return Ok(None);
        };
        #[derive(Default, Deserialize)]
        #[serde(default, rename_all = "camelCase")]
        struct Standing {
            history_id: Option<String>,
        }
        let at: Standing = self
            .get(
                cost::HEADERS,
                &message_path(&newest.id)?,
                &[("format", "minimal"), ("fields", "historyId")],
            )
            .await?;
        at.history_id.map(Some).ok_or(DIDNT_UNDERSTAND)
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
            let page: History = self.get(cost::HISTORY, "history", &query).await?;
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
        Err(DIDNT_UNDERSTAND)
    }

    pub async fn mail(&mut self, id: &str, much: Much) -> Answer<RawMail> {
        let path = message_path(id)?;
        let mut mail: RawMail = match much {
            Much::Whole => self.get(cost::WHOLE, &path, &[("format", "full")]).await?,
            Much::Headers => {
                let mut query = vec![("format", "metadata")];
                query.extend(parse::HEADERS.iter().map(|h| ("metadataHeaders", *h)));
                self.get(cost::HEADERS, &path, &query).await?
            }
        };
        if mail.id != id {
            return Err(DIDNT_UNDERSTAND);
        }
        // Gmail keeps a very long text apart from its mail.
        if let Some(attached) = mail.text_apart() {
            #[derive(Default, Deserialize)]
            #[serde(default)]
            struct Body {
                data: String,
            }
            let path = format!("{path}/attachments/{}", segment(&attached)?);
            let body: Body = self.get(cost::ATTACHED, &path, &[]).await?;
            mail.put_text(body.data);
        }
        Ok(mail)
    }
}

fn message_path(id: &str) -> Answer<String> {
    Ok(format!("messages/{}", segment(id)?))
}

/// An id that Gmail gave, as one step of a path. One made of anything else would ask another question.
fn segment(id: &str) -> Answer<&str> {
    let plain = |c: char| c.is_ascii_alphanumeric() || matches!(c, '-' | '_');
    (!id.is_empty() && id.chars().all(plain))
        .then_some(id)
        .ok_or(DIDNT_UNDERSTAND)
}

#[derive(Default, Deserialize)]
struct Id {
    id: String,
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
        assert_eq!(refusal(400, "mia@example.org"), DIDNT_UNDERSTAND);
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
        assert!(segment("19b2f0c4d1e5a6b7").is_ok() && segment("ANGjdJ_x-9").is_ok());
        for bad in ["", "..", "a/b", "a?b=c", "a%2Fb", "a b"] {
            assert_eq!(segment(bad), Err(DIDNT_UNDERSTAND), "{bad}");
        }
    }

    /// Reading a Gmail mailbox does nothing to it: one function speaks to Google for that, and it can only
    /// `GET`. One other, in `change.rs`, can `POST`, for filing. Both only to Gmail's API.
    #[test]
    fn gmail_is_only_ever_asked_outside_filing() {
        let (mut calls, mut changes) = (0, 0);
        for (name, source) in crate::mail::sources() {
            if !name.starts_with("gmail/") {
                continue;
            }
            calls += source.matches("google::authorized_get_text(").count();
            changes += source.matches("authorized_post").count();
            if name != "gmail/change.rs" {
                for other in ["authorized_post", "Change", "relabel", "make_label"] {
                    assert!(!source.contains(other), "{name} names {other}");
                }
            }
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
                assert!(
                    source[at..].starts_with(API),
                    "{name} names another address"
                );
            }
        }
        assert_eq!((calls, changes), (1, 1));
        assert!(API.starts_with("https://gmail.googleapis.com/"));
    }
}
