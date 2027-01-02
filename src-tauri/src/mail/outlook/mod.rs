// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

//! Outlook, through Microsoft Graph: personal accounts (outlook.com, hotmail.com) and work or school ones
//! (Microsoft 365) alike. Reading is only ever a `GET` to Graph (INVARIANTS.md I-47), with a sign-in that
//! Microsoft limits to reading mail until the person turns filing, sending or rules on.
//!
//! - Here: the sign-in, the questions PM asks, and what a refusal means.
//! - [`parse`]: Graph's answers as mails. Pure.
//! - [`sync`]: one account's pass.
//! - [`change`]: moving a mail, marking it read and making a folder, for filing and nothing else.
//! - [`rules`]: Outlook's own rules, for the ones a person has run there and nothing else.
//! - [`send`]: sending one mail, for the person's own press and nothing else.
//!
//! **Ids.** PM asks for the ids that last ([`LASTING`]): a mail keeps its id when it is moved to another
//! folder. A folder's own id always lasts.
//!
//! **How fast.** Graph lets one app ask 10,000 questions of a mailbox in ten minutes, and four at once.
//! PM asks one after another, which stays under both by itself. Where Graph still asks PM to wait a
//! moment it waits, and where it asks for longer the pass ends and a later one goes on.

pub mod change;
pub mod parse;
pub mod rules;
pub mod send;
pub mod sync;

use std::collections::{HashMap, HashSet};
use std::time::Duration;

use serde::de::DeserializeOwned;
use serde::Deserialize;

use super::imap::MailError;
use super::shape::MailFile;
use super::store::Role;
use super::text::{clean_line, Answering};
use crate::error::Error;
use crate::microsoft::{self, GraphReply};
use crate::secrets;
use parse::RawMail;

/// The id kind that stays when a mail is moved.
const LASTING: &str = "IdType=\"ImmutableId\"";
/// Asks for a mail's page as it was sent. Else Microsoft leaves out every `<script>`, and with them what a mail
/// says for machines.
const AS_SENT: &str = "outlook.allow-unsafe-html";
/// How many mails a page of changes holds.
const CHANGES_A_PAGE: &str = "odata.maxpagesize=100";
/// How many ids a page lists: the most Graph gives.
const IDS_A_PAGE: &str = "1000";
/// No mailbox has more pages than this: a list that never ends is an answer PM doesn't follow.
const MOST_PAGES: usize = 20_000;
/// The most folders PM looks through, and how deep.
const MOST_FOLDERS: usize = 5_000;
const DEEPEST: usize = 30;
/// The longest wait PM sits out within a pass.
const LONGEST_WAIT: u64 = 30;

/// What PM asks of a mail to list it.
const HEADERS: &str =
    "id,internetMessageId,conversationId,subject,from,toRecipients,ccRecipients,receivedDateTime,\
isRead,isDraft,flag";
const CONVERSATION: &str = "id,conversationId";
/// And to show it.
const WHOLE: &str = "id,conversationId,body,hasAttachments,internetMessageHeaders";

pub(super) type Answer<T> = std::result::Result<T, MailError>;

pub const DIDNT_UNDERSTAND: MailError =
    MailError::Failed("Outlook answered in a way PM didn't understand.");
/// A mail or an event attached whole, or a link to a file somewhere else.
const NOT_A_FILE: MailError = MailError::Failed("PM can't fetch this one. Open it in Outlook.");
pub const NO_MAILBOX: MailError =
    MailError::Failed("This Microsoft account has no Outlook mailbox that PM can read.");

/// Where an account's Outlook mail sign-in is kept: apart from its OneDrive and Calendar.
pub fn token_key(email: &str) -> String {
    secrets::token_key_for("microsoft", super::store::SERVICE, email)
        .expect("microsoft/mail is a token-bearing pair")
}

/// Whether PM holds a sign-in for the account's mail. The keychain, so no store guard may be held.
pub fn may_read(email: &str) -> bool {
    microsoft::require_sign_in(&token_key(email)).is_ok()
}

/// Sends PM's questions: Graph, or in the tests a made-up mailbox.
pub trait Ask {
    async fn get(&self, url: &str, prefer: &[&str]) -> Answer<GraphReply>;

    /// The same for a whole file.
    async fn file(&self, url: &str, prefer: &[&str]) -> Answer<GraphReply> {
        self.get(url, prefer).await
    }
}

/// The real one, with an account's own sign-in.
pub struct Graph {
    pub token_key: String,
}

impl Ask for Graph {
    async fn get(&self, url: &str, prefer: &[&str]) -> Answer<GraphReply> {
        microsoft::authorized_read(&self.token_key, url, prefer)
            .await
            .map_err(unasked)
    }

    async fn file(&self, url: &str, prefer: &[&str]) -> Answer<GraphReply> {
        microsoft::authorized_read_file(&self.token_key, url, prefer)
            .await
            .map_err(unasked)
    }
}

/// The question didn't get as far as an answer.
fn unasked(e: Error) -> MailError {
    match e {
        Error::Reauth(_) => MailError::SignedOut,
        Error::Http(_) => MailError::Offline,
        _ => MailError::Failed("PM couldn't ask Outlook."),
    }
}

/// Right after a consent: whether the account has a mailbox that this sign-in opens. Asked before
/// anything is saved.
pub async fn opens(token: &microsoft::Token) -> Answer<()> {
    let url = address(&["mailFolders", "inbox"], &[("$select", "id")])?;
    let reply = microsoft::read_with_token(token, &url, &[])
        .await
        .map_err(unasked)?;
    match reply.status {
        200..=299 => Ok(()),
        status => Err(refusal(status, &reply.body)),
    }
}

/// What a refusal means for the account. Microsoft's own words go no further than this.
fn refusal(status: u16, body: &str) -> MailError {
    let code = refusal_code(body);
    match status {
        401 => MailError::SignedOut,
        // An account without Exchange, or a mailbox that is still on a company's own server.
        _ if code.starts_with("mailboxnot") => NO_MAILBOX,
        // The sign-in doesn't let PM read mail (any more).
        403 => MailError::SignedOut,
        404 | 410 => MailError::Gone,
        // Graph forgot where PM stood in a folder's changes.
        400 if code.starts_with("syncstate") || code == "resyncrequired" => MailError::Gone,
        429 | 500..=599 => MailError::Busy,
        _ => DIDNT_UNDERSTAND,
    }
}

/// Graph's one-word reason, in small letters.
fn refusal_code(body: &str) -> String {
    #[derive(Deserialize)]
    struct Refusal {
        error: Reason,
    }
    #[derive(Deserialize)]
    struct Reason {
        code: String,
    }
    serde_json::from_str::<Refusal>(body)
        .map(|r| r.error.code.to_ascii_lowercase())
        .unwrap_or_default()
}

fn address(steps: &[&str], query: &[(&str, &str)]) -> Answer<String> {
    microsoft::me_address(steps, query).ok_or(DIDNT_UNDERSTAND)
}

// --- the questions ---------------------------------------------------------------------------------------

/// A folder PM reads.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Listed {
    pub id: String,
    /// With the folders it is in: `Trips/Porto`.
    pub name: String,
    pub role: Role,
    /// How many mails Outlook says are in it.
    pub mails: usize,
}

/// Where PM stands in a folder's changes, as an address Graph gave.
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum Next {
    /// More of this round.
    Page(String),
    /// The round is done: what happens from here on is behind this one.
    Since(String),
}

/// Something about a mail of a folder.
pub enum Change {
    /// It is there, new or changed. What didn't change may be left out.
    Is(Box<RawMail>),
    /// It was deleted, or moved to another folder.
    Left(String),
}

/// Folders PM calls by its own names, by the names Microsoft knows them by in every language.
const KNOWN: [(&str, &str, Role); 5] = [
    ("sentitems", "Sent", Role::Sent),
    ("archive", "Archive", Role::Archive),
    ("drafts", "Drafts", Role::Drafts),
    ("junkemail", "Spam", Role::Junk),
    ("deleteditems", "Bin", Role::Trash),
];

/// Folders whose mail PM leaves alone, by the names Microsoft knows them by in every language.
const LEFT: [&str; 4] = ["outbox", "conversationhistory", "syncissues", "scheduled"];

pub struct Client<A> {
    ask: A,
}

impl<A: Ask> Client<A> {
    pub fn new(ask: A) -> Client<A> {
        Client { ask }
    }

    async fn get<T: DeserializeOwned>(&self, url: &str, prefer: &[&str]) -> Answer<T> {
        let mut reply = self.ask.get(url, prefer).await?;
        if matches!(reply.status, 429 | 503) {
            if let Some(wait) = reply.retry_after.filter(|s| *s <= LONGEST_WAIT) {
                tokio::time::sleep(Duration::from_secs(wait)).await;
                reply = self.ask.get(url, prefer).await?;
            }
        }
        if !(200..300).contains(&reply.status) {
            return Err(refusal(reply.status, &reply.body));
        }
        // A list with nothing in it may come as nothing at all (status 204).
        let body = match reply.body.trim() {
            "" => "{}",
            body => body,
        };
        serde_json::from_str(body).map_err(|_| DIDNT_UNDERSTAND)
    }

    /// The id of a folder Microsoft knows by name. `None` where the mailbox has none.
    async fn known(&self, name: &str) -> Answer<Option<String>> {
        let url = address(&["mailFolders", name], &[("$select", "id")])?;
        match self.get::<Id>(&url, &[LASTING]).await {
            Ok(folder) => Ok(Some(folder.id)),
            // A mailbox needn't have each, and Microsoft answers for a name it doesn't know in two ways.
            Err(MailError::Gone) => Ok(None),
            Err(e) if e == DIDNT_UNDERSTAND && name != "inbox" => Ok(None),
            Err(e) => Err(e),
        }
    }

    /// The folders PM reads, a folder before the ones in it.
    pub async fn folders(&self) -> Answer<Vec<Listed>> {
        // Without an inbox there is no mailbox.
        let inbox = self.known("inbox").await?.ok_or(NO_MAILBOX)?;
        let mut ours = HashMap::from([(inbox, ("Inbox", Role::Inbox))]);
        for (name, called, role) in KNOWN {
            if let Some(id) = self.known(name).await? {
                ours.insert(id, (called, role));
            }
        }
        let mut left = HashSet::new();
        for name in LEFT {
            left.extend(self.known(name).await?);
        }
        let mut out: Vec<Listed> = Vec::new();
        // The folders to look into: the id (none for the mailbox itself), the name so far, how deep.
        let mut into: Vec<(Option<String>, String, usize)> = vec![(None, String::new(), 0)];
        while let Some((id, above, depth)) = into.pop() {
            let steps: Vec<&str> = match &id {
                None => vec!["mailFolders"],
                Some(id) => vec!["mailFolders", id, "childFolders"],
            };
            let first = address(
                &steps,
                &[
                    ("$top", "100"),
                    ("$select", "id,displayName,childFolderCount,totalItemCount"),
                ],
            )?;
            for f in self.all::<RawFolder>(first, &[LASTING]).await? {
                // A search folder shows mail of the others.
                let found = f
                    .kind
                    .as_deref()
                    .is_some_and(|k| k.ends_with("SearchFolder"));
                if found || left.contains(&f.id) || out.iter().any(|l| l.id == f.id) {
                    continue;
                }
                let own = clean_line(f.display_name.as_deref().unwrap_or_default());
                let (name, role) = match ours.get(&f.id) {
                    Some((called, role)) => (called.to_string(), *role),
                    None => (format!("{above}{own}"), Role::Other),
                };
                // A folder that was thrown away isn't one of the account's any more.
                let away = matches!(role, Role::Trash | Role::Junk | Role::Drafts);
                if f.child_folder_count.unwrap_or(0) > 0 && depth < DEEPEST && !away {
                    into.push((Some(f.id.clone()), format!("{name}/"), depth + 1));
                }
                out.push(Listed {
                    id: f.id,
                    name,
                    role,
                    mails: usize::try_from(f.total_item_count.unwrap_or(0)).unwrap_or(0),
                });
                if out.len() > MOST_FOLDERS {
                    return Err(DIDNT_UNDERSTAND);
                }
            }
        }
        Ok(out)
    }

    /// Every page of a list.
    async fn all<T: DeserializeOwned>(&self, first: String, prefer: &[&str]) -> Answer<Vec<T>> {
        let mut out = Vec::new();
        let mut url = first;
        for _ in 0..MOST_PAGES {
            let page: Page<T> = self.get(&url, prefer).await?;
            out.extend(page.value);
            match page.next_link {
                Some(next) if next != url => url = next,
                Some(_) => break,
                None => return Ok(out),
            }
        }
        Err(DIDNT_UNDERSTAND)
    }

    /// A page of what happened in a folder: from where PM stands, or with `None` everything that is in it,
    /// newest first. [`MailError::Gone`] when Graph no longer knows where PM stood, or the folder.
    pub async fn changes(&self, folder: &str, from: Option<&str>) -> Answer<(Vec<Change>, Next)> {
        let url = match from {
            Some(link) => link.to_string(),
            None => address(
                &["mailFolders", folder, "messages", "delta"],
                &[("$select", HEADERS), ("$orderby", "receivedDateTime desc")],
            )?,
        };
        let page: Page<RawChange> = self.get(&url, &[LASTING, CHANGES_A_PAGE]).await?;
        let next = match (page.next_link, page.delta_link) {
            // The same page again would never end.
            (Some(next), _) if next != url => Next::Page(next),
            (None, Some(since)) => Next::Since(since),
            _ => return Err(DIDNT_UNDERSTAND),
        };
        let changes = page
            .value
            .into_iter()
            .map(|c| match c.removed {
                Some(_) => Change::Left(c.mail.id),
                None => Change::Is(Box::new(c.mail)),
            })
            .collect();
        Ok((changes, next))
    }

    /// The ids of all mail in a folder.
    pub async fn ids(&self, folder: &str) -> Answer<HashSet<String>> {
        let first = address(
            &["mailFolders", folder, "messages"],
            &[("$select", "id"), ("$top", IDS_A_PAGE)],
        )?;
        let all = self.all::<Id>(first, &[LASTING]).await?;
        Ok(all.into_iter().map(|m| m.id).collect())
    }

    /// The conversation of every mail there is, by the mail's id.
    pub async fn conversations(&self) -> Answer<HashMap<String, String>> {
        let first = address(
            &["messages"],
            &[("$select", CONVERSATION), ("$top", IDS_A_PAGE)],
        )?;
        let all = self.all::<RawMail>(first, &[LASTING]).await?;
        Ok(all
            .into_iter()
            .filter_map(|m| Some((m.id, m.conversation_id?)))
            .collect())
    }

    /// And of one.
    pub async fn conversation(&self, id: &str) -> Answer<Option<String>> {
        Ok(self.mail(id, CONVERSATION).await?.conversation_id)
    }

    /// Who, what and when of one mail.
    pub async fn headers(&self, id: &str) -> Answer<RawMail> {
        self.mail(id, HEADERS).await
    }

    /// The text of one mail, and the names of its files.
    pub async fn whole(&self, id: &str) -> Answer<RawMail> {
        let mut mail = self.mail(id, WHOLE).await?;
        if mail.has_files() {
            let url = address(
                &["messages", id, "attachments"],
                &[("$select", "name,size,isInline")],
            )?;
            mail.put_files(self.all(url, &[LASTING]).await?);
        }
        Ok(mail)
    }

    /// What an answer to a mail needs of it.
    pub async fn answering(&self, id: &str) -> Answer<Answering> {
        let mail = self.mail(id, "id,replyTo,internetMessageHeaders").await?;
        Ok(mail.answering())
    }

    /// One mail with its page, when it is opened.
    pub async fn page(&self, id: &str) -> Answer<RawMail> {
        self.mail(id, "id,body").await
    }

    /// The same with all that its sender put in the page. It is only read for what it says and never shown
    /// (`mail/bookings.rs`).
    pub async fn page_as_sent(&self, id: &str) -> Answer<RawMail> {
        self.mail_with(id, "id,body", &[LASTING, AS_SENT]).await
    }

    /// The pictures attached to a mail, those that belong to its page first.
    pub async fn pictures(&self, id: &str) -> Answer<Vec<parse::Listed>> {
        let url = address(
            &["messages", id, "attachments"],
            &[("$select", "id,size,contentType,isInline")],
        )?;
        let mut all: Vec<parse::Listed> = self.all(url, &[LASTING]).await?;
        all.retain(parse::Listed::is_picture);
        all.sort_by_key(|a| !a.is_inline());
        Ok(all)
    }

    /// The files of a mail, the same ones and in the same order as [`Client::whole`] names them.
    pub async fn files(&self, id: &str) -> Answer<Vec<(MailFile, String)>> {
        let url = address(
            &["messages", id, "attachments"],
            &[("$select", "id,name,size,isInline")],
        )?;
        Ok(parse::placed(self.all(url, &[LASTING]).await?))
    }

    /// What is in one of them.
    pub async fn file(&self, id: &str, attachment: &str) -> Answer<Vec<u8>> {
        let url = address(&["messages", id, "attachments", attachment], &[])?;
        let reply = self.ask.file(&url, &[LASTING]).await?;
        if !(200..300).contains(&reply.status) {
            return Err(refusal(reply.status, &reply.body));
        }
        let file: parse::Attached =
            serde_json::from_str(&reply.body).map_err(|_| DIDNT_UNDERSTAND)?;
        file.bytes().ok_or(NOT_A_FILE)
    }

    pub async fn attached(&self, id: &str, attachment: &str) -> Answer<parse::Attached> {
        let url = address(&["messages", id, "attachments", attachment], &[])?;
        self.get(&url, &[LASTING]).await
    }

    async fn mail(&self, id: &str, what: &str) -> Answer<RawMail> {
        self.mail_with(id, what, &[LASTING]).await
    }

    async fn mail_with(&self, id: &str, what: &str, prefer: &[&str]) -> Answer<RawMail> {
        let url = address(&["messages", id], &[("$select", what)])?;
        let mail: RawMail = self.get(&url, prefer).await?;
        if mail.id != id {
            return Err(DIDNT_UNDERSTAND);
        }
        Ok(mail)
    }
}

#[derive(Deserialize)]
struct Page<T> {
    #[serde(default = "Vec::new")]
    value: Vec<T>,
    #[serde(rename = "@odata.nextLink")]
    next_link: Option<String>,
    #[serde(rename = "@odata.deltaLink")]
    delta_link: Option<String>,
}

#[derive(Deserialize)]
struct Id {
    id: String,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct RawFolder {
    id: String,
    #[serde(rename = "@odata.type")]
    kind: Option<String>,
    display_name: Option<String>,
    child_folder_count: Option<i64>,
    total_item_count: Option<i64>,
}

#[derive(Deserialize)]
struct RawChange {
    #[serde(rename = "@removed")]
    removed: Option<serde::de::IgnoredAny>,
    #[serde(flatten)]
    mail: RawMail,
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_refusal_says_what_to_do_about_it() {
        let coded =
            |code: &str| format!(r#"{{"error":{{"code":"{code}","message":"mia@example.org"}}}}"#);
        assert_eq!(refusal(401, ""), MailError::SignedOut);
        assert_eq!(
            refusal(403, &coded("ErrorAccessDenied")),
            MailError::SignedOut
        );
        for status in [403, 404] {
            assert_eq!(
                refusal(status, &coded("MailboxNotEnabledForRESTAPI")),
                NO_MAILBOX
            );
        }
        assert_eq!(refusal(404, &coded("ErrorItemNotFound")), MailError::Gone);
        assert_eq!(refusal(410, &coded("SyncStateNotFound")), MailError::Gone);
        assert_eq!(refusal(400, &coded("SyncStateInvalid")), MailError::Gone);
        assert_eq!(refusal(429, ""), MailError::Busy);
        assert_eq!(refusal(503, ""), MailError::Busy);
        assert_eq!(refusal(400, "mia@example.org"), DIDNT_UNDERSTAND);
    }

    /// Reading an Outlook mailbox does nothing to it: the functions of `microsoft.rs` that are named
    /// here can only `GET`, and only from Graph. One other, in `change.rs`, files mail, one, in `send.rs`, sends
    /// a mail of the person's, and one, in `rules.rs`, makes and deletes rules.
    #[test]
    fn outlook_is_only_ever_asked_outside_filing_sending_and_rules() {
        let (mut calls, mut files, mut sends) = (0, 0, 0);
        for (name, source) in crate::mail::sources() {
            if !name.starts_with("outlook/") {
                continue;
            }
            calls += source.matches("microsoft::authorized_read(").count();
            calls += source.matches("microsoft::read_with_token(").count();
            files += source.matches("microsoft::authorized_read_file(").count();
            sends += source.matches("authorized_send").count();
            assert!(name == "outlook/send.rs" || !source.contains("authorized_send"));
            let rules = source.matches("authorized_rules(").count();
            assert_eq!(rules, usize::from(name == "outlook/rules.rs"), "{name}");
            let files = source.matches("authorized_filing(").count();
            assert_eq!(files, usize::from(name == "outlook/change.rs"), "{name}");
            for other in [
                "authorized_get",
                "get_json_with_token",
                "access_token",
                ".post(",
                ".put(",
                ".patch(",
                ".delete(",
                "http://",
                "https://",
            ] {
                assert!(!source.contains(other), "{name} names {other}");
            }
        }
        assert_eq!((calls, files, sends), (2, 1, 1));
        let microsoft = include_str!("../../microsoft.rs");
        let read = microsoft
            .split("async fn say_get(")
            .nth(1)
            .unwrap()
            .split("\n}")
            .next()
            .unwrap();
        assert!(read.contains("only_graph(url)?;") && read.contains(".get(url)"));
        // Every one of them goes through it.
        for name in ["read_with_token", "read_within"] {
            let one = microsoft.split(&format!("fn {name}(")).nth(1).unwrap();
            assert!(
                one.split("\n}").next().unwrap().contains("say_get("),
                "{name}"
            );
        }
        // The one that sends has one address, and it isn't its caller's to choose.
        let send = microsoft
            .split("pub async fn authorized_send_mail(")
            .nth(1)
            .unwrap();
        let (takes, does) = send.split_once('{').unwrap();
        assert!(!takes.contains("url"));
        assert!(does.split("\n}").next().unwrap().contains("/me/sendMail"));
        // The one that files takes its steps, each of which has its own (`microsoft.rs` tests them).
        let filing = microsoft
            .split("pub async fn authorized_filing(")
            .nth(1)
            .unwrap();
        assert!(!filing.split_once('{').unwrap().0.contains("url"));
        // Nor is the one that changes rules asked for another setting.
        let rules = microsoft
            .split("pub async fn authorized_rules(")
            .nth(1)
            .unwrap();
        let (takes, does) = rules.split_once('{').unwrap();
        assert!(!takes.contains("url"));
        assert!(does.contains(r#"vec!["mailFolders", "inbox", "messageRules"]"#));
    }
}
