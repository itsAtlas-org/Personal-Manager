// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

//! PM's copy of the mail: the code that reads or writes the mail tables, with `filed.rs`, which moves rows
//! from one folder to another, and the lines that take them out of a backup (`backup/strip.rs`). No network.
//! Everything in these tables is
//! somebody else's words, for the person to read: no model, mod or connected app gets any of it
//! (INVARIANTS.md I-47).
//!
//! **Where a mail stands.** `mail_messages.folder_id` is the one folder a row belongs to. For iCloud that
//! is the folder the mail is in. Gmail's mail all stands in its account's `All mail` folder, and
//! `mail_labels` holds which others it is in, the inbox among them ([`gmail`]). What asks for a folder's
//! mail looks in both.

mod bookings;
mod found;
mod gmail;
mod outlook;
mod rules;
mod stacks;
mod tags;
mod threads;
mod tidy;
mod today;
mod waiting;
mod with;

use std::collections::{HashMap, HashSet};

use rusqlite::{params, params_from_iter, Connection, OptionalExtension, Row};
use serde::{Deserialize, Serialize};

use super::gmail::sync::Standing as GmailStanding;
use super::imap::{Listed, Status};
use super::outlook::sync::Standing as OutlookStanding;
use super::server::Place;
use super::shape::{MailFile, Shape, TextPart};
use super::text::{Head, Link, Party, Text};
use crate::contacts_accounts::key_of;
use crate::error::Result;
pub use bookings::*;
pub use found::*;
pub use gmail::*;
pub use outlook::*;
pub use rules::*;
pub use stacks::talk;
pub use tags::*;
pub use threads::*;
pub use tidy::*;
pub use today::*;
pub use waiting::*;
pub use with::*;

/// Whose mailbox it is. The word is the row's `provider`.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize)]
#[serde(rename_all = "snake_case")]
pub enum Provider {
    Icloud,
    Gmail,
    Outlook,
    /// A mail server the person named (`mail/server.rs`).
    Server,
}

impl Provider {
    fn read(word: &str) -> Provider {
        match word {
            GOOGLE => Provider::Gmail,
            MICROSOFT => Provider::Outlook,
            OWN_SERVER => Provider::Server,
            _ => Provider::Icloud,
        }
    }
}

/// `connector_sources.service` of a mail account.
pub const SERVICE: &str = crate::icloud_accounts::MAIL;
/// The id prefix of an iCloud mail account's row: `icloudmail:<apple id>`. A one-way door, like the
/// other iCloud services' (`icloud_accounts`).
pub const ICLOUD_ID_PREFIX: &str = "icloudmail:";

pub fn icloud_source_id(apple_id: &str) -> String {
    format!("{ICLOUD_ID_PREFIX}{}", key_of(apple_id))
}

// --- accounts ---------------------------------------------------------------------------------------

/// `connector_sources.provider` of a Gmail account.
const GOOGLE: &str = crate::people::PROVIDER_GOOGLE;
/// The id prefix of a Gmail account's row: `gmail:<address>`. As one-way a door.
pub const GMAIL_ID_PREFIX: &str = "gmail:";

pub fn gmail_source_id(email: &str) -> String {
    format!("{GMAIL_ID_PREFIX}{}", key_of(email))
}

/// `connector_sources.provider` of an Outlook account.
const MICROSOFT: &str = "microsoft";
/// The id prefix of an Outlook account's row: `outlookmail:<address>`. As one-way a door. `outlook:` is the
/// calendar's.
pub const OUTLOOK_ID_PREFIX: &str = "outlookmail:";

pub fn outlook_source_id(email: &str) -> String {
    format!("{OUTLOOK_ID_PREFIX}{}", key_of(email))
}

/// `connector_sources.provider` of an account on a server the person named.
pub const OWN_SERVER: &str = "mail_server";
/// The id prefix of its row: `servermail:<address>`. As one-way a door.
pub const SERVER_ID_PREFIX: &str = "servermail:";

pub fn server_source_id(address: &str) -> String {
    format!("{SERVER_ID_PREFIX}{}", key_of(address))
}

/// How PM signs in to an account's mailbox, kept in its row's `cursor`. No secret.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct SignIn {
    /// The address mail comes to, which isn't always the Apple ID.
    pub address: String,
    /// The name Apple's mail server took: the address, or the part before the `@`. On a server the person
    /// named, the user name they gave. Gmail's and Outlook's are empty: PM signs in there with the
    /// provider's own sign-in.
    pub login: String,
    /// The server, where the person named it.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub server: Option<Place>,
    /// The server PM hands mail to, where the person named it: another door for the same password.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub sends_by: Option<Place>,
    /// The person turned filing on, and Google lets PM change this Gmail account's labels. On a server the
    /// person named: it can move a mail in one step, as each pass asks it. Nothing asks it of an iCloud
    /// account, whose password allows it from the start.
    #[serde(default)]
    pub files: bool,
    /// The person lets PM send from this account.
    #[serde(default)]
    pub sends: bool,
    /// They let PM make rules that run in Gmail or Outlook itself.
    #[serde(default)]
    pub rules: bool,
    /// How they last signed a mail from it: the name beside the address.
    #[serde(default)]
    pub name: String,
    /// Whether the assistant may read its mail. Nothing until they were asked.
    #[serde(default)]
    pub assistant: Option<bool>,
}

impl SignIn {
    /// Of an account whose mailbox is opened with the provider's own sign-in.
    pub(super) fn with_provider(address: String) -> SignIn {
        SignIn {
            address,
            login: String::new(),
            server: None,
            sends_by: None,
            files: false,
            sends: false,
            rules: false,
            name: String::new(),
            assistant: None,
        }
    }

    /// Whether both open the same mailbox. What PM may do there is beside the point.
    pub fn same_mailbox(&self, other: &SignIn) -> bool {
        (&self.address, &self.login, &self.server) == (&other.address, &other.login, &other.server)
    }
}

/// A mail account's row.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Account {
    pub source_id: String,
    pub provider: Provider,
    /// The Apple ID, or the address of any other account, whose sign-in opens it.
    pub owner: String,
    pub sign_in: SignIn,
    /// The sign-in was refused: nothing is asked until it is reconnected.
    pub refused: bool,
    pub last_synced_at: Option<String>,
}

pub fn accounts(conn: &Connection) -> Result<Vec<Account>> {
    let mut stmt = conn.prepare(
        "SELECT id, account_email, cursor, state, last_synced_at, provider FROM connector_sources \
          WHERE service = ?1 AND account_email IS NOT NULL ORDER BY created_at, id",
    )?;
    let rows = stmt
        .query_map([SERVICE], |r| {
            Ok((
                r.get::<_, String>(0)?,
                r.get::<_, String>(1)?,
                r.get::<_, Option<String>>(2)?,
                r.get::<_, String>(3)?,
                r.get::<_, Option<String>>(4)?,
                r.get::<_, String>(5)?,
            ))
        })?
        .collect::<std::result::Result<Vec<_>, _>>()?;
    Ok(rows
        .into_iter()
        .map(
            |(source_id, owner, cursor, state, last_synced_at, provider)| {
                let sign_in = cursor
                    .and_then(|c| serde_json::from_str(&c).ok())
                    // A row PM can't read the rest of still names its account.
                    .unwrap_or_else(|| SignIn {
                        login: owner.clone(),
                        ..SignIn::with_provider(owner.clone())
                    });
                Account {
                    source_id,
                    provider: Provider::read(&provider),
                    owner,
                    sign_in,
                    refused: state == "unreachable",
                    last_synced_at,
                }
            },
        )
        .collect())
}

pub fn account(conn: &Connection, source_id: &str) -> Result<Option<Account>> {
    Ok(accounts(conn)?
        .into_iter()
        .find(|a| a.source_id == source_id))
}

/// Turning mail on, in the caller's one guard. On again keeps what is here, and what the person lets PM do
/// with it, unless it is now another mailbox: then nothing of the first one stays under its name.
pub fn link(conn: &Connection, apple_id: &str, sign_in: &SignIn) -> Result<()> {
    let (id, email) = (icloud_source_id(apple_id), key_of(apple_id));
    let mut sign_in = sign_in.clone();
    if let Some(now) = account(conn, &id)? {
        if now.sign_in.address == sign_in.address {
            sign_in.sends = now.sign_in.sends;
            sign_in.name = now.sign_in.name;
            sign_in.assistant = now.sign_in.assistant;
        } else {
            unlink(conn, apple_id)?;
        }
    }
    put_row(
        conn,
        &id,
        crate::icloud_accounts::PROVIDER,
        &email,
        &sign_in,
    )
}

/// The same for Gmail, whose address is the account itself. Linked again, what is here stays. `files` and
/// `sends`: this sign-in may change labels too, and send.
pub fn link_gmail(conn: &Connection, email: &str, files: bool, sends: bool) -> Result<()> {
    let (id, email) = (gmail_source_id(email), key_of(email));
    let sign_in = SignIn {
        files,
        sends,
        ..as_it_was(conn, &id, &email)?
    };
    put_row(conn, &id, GOOGLE, &email, &sign_in)
}

/// What the person said of an account whose sign-in is made anew, but for what that sign-in itself allows.
fn as_it_was(conn: &Connection, source_id: &str, email: &str) -> Result<SignIn> {
    let fresh = SignIn::with_provider(email.to_string());
    Ok(match account(conn, source_id)? {
        Some(now) => SignIn {
            name: now.sign_in.name,
            assistant: now.sign_in.assistant,
            ..fresh
        },
        None => fresh,
    })
}

/// Google or Microsoft doesn't let PM move this account's mail any more: filing is off until it is turned on again.
pub fn stop_filing(conn: &Connection, source_id: &str) -> Result<()> {
    conn.execute(
        "UPDATE connector_sources SET cursor = json_set(cursor, '$.files', json('false')) \
          WHERE id = ?1 AND json_valid(cursor)",
        [source_id],
    )?;
    Ok(())
}

/// Whether the server the person named can move a mail.
pub fn can_move(conn: &Connection, source_id: &str, moves: bool) -> Result<()> {
    put_yes(conn, source_id, "$.files", moves)
}

/// The person lets PM send from an account on a server they named, by this server.
pub fn let_send_by(conn: &Connection, source_id: &str, by: &Place) -> Result<()> {
    let by = serde_json::to_string(by)
        .map_err(|_| crate::error::Error::Other("PM couldn't save the mail account.".into()))?;
    conn.execute(
        "UPDATE connector_sources SET cursor = json_set(cursor, '$.sends_by', json(?2)) \
          WHERE id = ?1 AND json_valid(cursor)",
        [source_id, &by],
    )?;
    let_send(conn, source_id, true)
}

/// Whether the person lets PM send from an account.
pub fn let_send(conn: &Connection, source_id: &str, sends: bool) -> Result<()> {
    put_yes(conn, source_id, "$.sends", sends)
}

/// Whether they let PM make rules at its provider.
pub fn let_rules(conn: &Connection, source_id: &str, rules: bool) -> Result<()> {
    put_yes(conn, source_id, "$.rules", rules)
}

/// Whether they let the assistant read its mail.
pub fn let_assistant(conn: &Connection, source_id: &str, reads: bool) -> Result<()> {
    put_yes(conn, source_id, "$.assistant", reads)
}

fn put_yes(conn: &Connection, source_id: &str, what: &str, yes: bool) -> Result<()> {
    conn.execute(
        "UPDATE connector_sources SET cursor = json_set(cursor, ?2, json(?3)) \
          WHERE id = ?1 AND json_valid(cursor)",
        params![source_id, what, if yes { "true" } else { "false" }],
    )?;
    Ok(())
}

/// The name beside the address, for the next mail from this account.
pub fn put_name(conn: &Connection, source_id: &str, name: &str) -> Result<()> {
    conn.execute(
        "UPDATE connector_sources SET cursor = json_set(cursor, '$.name', ?2) \
          WHERE id = ?1 AND json_valid(cursor)",
        [source_id, name],
    )?;
    Ok(())
}

/// The same for Outlook. `files` and `sends`: this sign-in may move mail too, and send.
pub fn link_outlook(conn: &Connection, email: &str, files: bool, sends: bool) -> Result<()> {
    let (id, email) = (outlook_source_id(email), key_of(email));
    let sign_in = SignIn {
        files,
        sends,
        ..as_it_was(conn, &id, &email)?
    };
    put_row(conn, &id, MICROSOFT, &email, &sign_in)
}

fn put_row(
    conn: &Connection,
    id: &str,
    provider: &str,
    email: &str,
    sign_in: &SignIn,
) -> Result<()> {
    let cursor = serde_json::to_string(sign_in)
        .map_err(|_| crate::error::Error::Other("PM couldn't save the mail account.".into()))?;
    conn.execute(
        "INSERT INTO connector_sources(id, provider, service, label, account_email, cursor) \
         VALUES (?1, ?2, ?3, ?4, ?5, ?6) \
         ON CONFLICT(id) DO UPDATE SET label = excluded.label, cursor = excluded.cursor, state = 'ok'",
        params![id, provider, SERVICE, sign_in.address, email, cursor],
    )?;
    Ok(())
}

/// The same for a mailbox on a server the person named. Another server or user name is another mailbox, and
/// nothing of the first one stays. `moves`: the server can move a mail. `sends_by`: the server for sending the
/// password was given for as well, without which nothing is sent.
pub fn link_server(
    conn: &Connection,
    address: &str,
    login: &str,
    place: &Place,
    moves: bool,
    sends_by: Option<&Place>,
) -> Result<()> {
    let (id, address) = (server_source_id(address), key_of(address));
    let mut sign_in = SignIn {
        login: login.to_string(),
        server: Some(place.clone()),
        ..SignIn::with_provider(address.clone())
    };
    if let Some(now) = account(conn, &id)? {
        if now.sign_in.same_mailbox(&sign_in) {
            sign_in = now.sign_in;
        } else {
            unlink_server(conn, &address)?;
        }
    }
    sign_in.files = moves;
    sign_in.sends &= sends_by.is_some() && sign_in.sends_by.as_ref() == sends_by;
    put_row(conn, &id, OWN_SERVER, &address, &sign_in)
}

/// A new password took `sign_in` for an account that may have been taken out meanwhile: then nothing.
pub fn put_sign_in(conn: &Connection, apple_id: &str, sign_in: &SignIn) -> Result<()> {
    if account(conn, &icloud_source_id(apple_id))?.is_some() {
        link(conn, apple_id, sign_in)?;
    }
    Ok(())
}

/// The account's row and, with it, every folder and message PM has of it.
pub fn unlink(conn: &Connection, apple_id: &str) -> Result<()> {
    drop_row(conn, &icloud_source_id(apple_id))
}

pub fn unlink_gmail(conn: &Connection, email: &str) -> Result<()> {
    drop_row(conn, &gmail_source_id(email))
}

pub fn unlink_outlook(conn: &Connection, email: &str) -> Result<()> {
    drop_row(conn, &outlook_source_id(email))
}

pub fn unlink_server(conn: &Connection, address: &str) -> Result<()> {
    drop_row(conn, &server_source_id(address))
}

fn drop_row(conn: &Connection, source_id: &str) -> Result<()> {
    conn.execute("DELETE FROM connector_sources WHERE id = ?1", [source_id])?;
    if accounts(conn)?.is_empty() {
        // The last mailbox takes with it what PM knows of who writes to it.
        crate::db::delete_setting(conn, super::shown::PICTURES_FROM)?;
    }
    Ok(())
}

pub fn mark_refused(conn: &Connection, source_id: &str) -> Result<()> {
    conn.execute(
        "UPDATE connector_sources SET state = 'unreachable' WHERE id = ?1",
        [source_id],
    )?;
    Ok(())
}

pub fn mark_synced(conn: &Connection, source_id: &str) -> Result<()> {
    conn.execute(
        "UPDATE connector_sources SET last_synced_at = strftime('%Y-%m-%dT%H:%M:%fZ','now') \
          WHERE id = ?1",
        [source_id],
    )?;
    Ok(())
}

// --- folders ----------------------------------------------------------------------------------------

/// What a folder is for. The owner of `mail_folders.role`'s values (INVARIANTS.md I-12).
#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash, PartialOrd, Ord, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum Role {
    Inbox,
    Sent,
    Archive,
    Other,
    /// Gmail's All mail: every mail of the account stands here, whatever else it is in.
    All,
    Drafts,
    /// Spam, which iCloud calls Junk.
    Junk,
    /// The bin.
    Trash,
}

/// The folders whose mail is out of the way: it is in none of the lists but its folder's own, and the
/// search leaves it out.
const AWAY: &str = "('drafts', 'junk', 'trash')";

impl Role {
    pub const EVERY: [Role; 8] = [
        Role::Inbox,
        Role::Sent,
        Role::Archive,
        Role::Other,
        Role::All,
        Role::Drafts,
        Role::Junk,
        Role::Trash,
    ];

    pub fn word(self) -> &'static str {
        match self {
            Role::Inbox => "inbox",
            Role::Sent => "sent",
            Role::Archive => "archive",
            Role::Other => "other",
            Role::All => "all",
            Role::Drafts => "drafts",
            Role::Junk => "junk",
            Role::Trash => "trash",
        }
    }

    pub(super) fn read(word: &str) -> Role {
        Role::EVERY
            .into_iter()
            .find(|r| r.word() == word)
            .unwrap_or(Role::Other)
    }

    /// Whether a folder can't be opened, or only repeats the others.
    fn is_no_folder(listed: &Listed) -> bool {
        let left = ["\\Noselect", "\\NonExistent", "\\All", "\\Flagged"];
        left.iter().any(|m| listed.is_marked(m))
    }

    /// What a folder is for, as its server says.
    fn marked(listed: &Listed) -> Option<Role> {
        if listed.path.eq_ignore_ascii_case("INBOX") {
            return Some(Role::Inbox);
        }
        [
            ("\\Sent", Role::Sent),
            ("\\Archive", Role::Archive),
            ("\\Drafts", Role::Drafts),
            ("\\Junk", Role::Junk),
            ("\\Trash", Role::Trash),
        ]
        .into_iter()
        .find(|(m, _)| listed.is_marked(m))
        .map(|(_, role)| role)
    }

    /// By the names iCloud uses, where it says nothing.
    fn called_at_icloud(path: &str) -> Role {
        match path.to_ascii_lowercase().as_str() {
            "junk" => Role::Junk,
            "deleted messages" | "trash" => Role::Trash,
            "drafts" => Role::Drafts,
            "sent messages" => Role::Sent,
            "archive" => Role::Archive,
            _ => Role::Other,
        }
    }

    /// By the names other servers and mail programs give the folders they make, in the languages they most
    /// often come in.
    fn called_elsewhere(name: &str) -> Role {
        match name.to_lowercase().as_str() {
            "sent"
            | "sent items"
            | "sent mail"
            | "sent messages"
            | "sent-mail"
            | "gesendet"
            | "gesendete elemente"
            | "gesendete objekte"
            | "envoyés"
            | "éléments envoyés"
            | "messages envoyés"
            | "enviados"
            | "elementos enviados"
            | "posta inviata" => Role::Sent,
            "drafts" | "draft" | "entwürfe" | "brouillons" | "borradores" | "bozze" => {
                Role::Drafts
            }
            "junk"
            | "spam"
            | "junk mail"
            | "junk e-mail"
            | "junk email"
            | "bulk"
            | "bulk mail"
            | "spamverdacht"
            | "courrier indésirable" => Role::Junk,
            "trash"
            | "bin"
            | "deleted"
            | "deleted items"
            | "deleted messages"
            | "papierkorb"
            | "gelöschte elemente"
            | "corbeille"
            | "papelera"
            | "cestino" => Role::Trash,
            "archive" | "archives" | "archiv" => Role::Archive,
            _ => Role::Other,
        }
    }
}

/// What a folder that lies inside the inbox is called there.
fn inside(l: &Listed) -> Option<String> {
    let sep = l.separator.as_deref().filter(|s| !s.is_empty())?;
    let (inbox, rest) = l.path.split_at_checked("INBOX".len())?;
    let rest = rest.strip_prefix(sep)?;
    inbox
        .eq_ignore_ascii_case("INBOX")
        .then(|| rest.to_string())
}

/// Some servers have every folder inside the inbox, which says nothing to the person.
fn all_inside(listed: &[Listed]) -> bool {
    listed
        .iter()
        .filter(|l| !Role::is_no_folder(l))
        .all(|l| Role::marked(l) == Some(Role::Inbox) || inside(l).is_some())
}

/// Where a server the person named has a folder of this name, or would: with what it puts between two
/// folders, and inside the inbox where all of them are. `None` for a name it would read as another one.
pub fn path_for(listed: &[Listed], name: &str) -> Option<String> {
    let sep = listed
        .iter()
        .find_map(|l| l.separator.as_deref().filter(|s| !s.is_empty()));
    let sep = sep.unwrap_or("/");
    let parts: Vec<String> = name
        .split('/')
        .map(super::imap::parse::folder_path)
        .collect();
    if sep != "/" && parts.iter().any(|p| p.contains(sep)) {
        return None;
    }
    let path = parts.join(sep);
    // The inbox as this server writes it.
    let inbox = listed
        .iter()
        .find(|l| inside(l).is_some())
        .filter(|_| all_inside(listed))
        .and_then(|l| l.path.get(.."INBOX".len()));
    Some(match inbox {
        Some(inbox) => format!("{inbox}{sep}{path}"),
        None => path,
    })
}

/// The folders of an account PM keeps a copy of, each with what it is for and what it is called in PM.
fn placed<'l>(source_id: &str, listed: &'l [Listed]) -> Vec<(&'l Listed, Role, String)> {
    let folders = || listed.iter().filter(|l| !Role::is_no_folder(l));
    if !source_id.starts_with(SERVER_ID_PREFIX) {
        return folders()
            .map(|l| {
                let role = Role::marked(l).unwrap_or_else(|| Role::called_at_icloud(&l.path));
                (l, role, shown_name(l, role))
            })
            .collect();
    }
    let all_inside = all_inside(listed);
    // A name says what a folder is for where the server marks none for that, and one folder only.
    let mut taken: HashSet<Role> = folders().filter_map(Role::marked).collect();
    folders()
        .map(|l| {
            let bare = Listed {
                path: match inside(l).filter(|_| all_inside) {
                    Some(path) => path,
                    None => l.path.clone(),
                },
                ..l.clone()
            };
            let role = Role::marked(l).unwrap_or_else(|| {
                let role = Role::called_elsewhere(&shown_name(&bare, Role::Other));
                match role == Role::Other || taken.insert(role) {
                    true => role,
                    false => Role::Other,
                }
            });
            (l, role, shown_name(&bare, role))
        })
        .collect()
}

/// A folder PM keeps a copy of.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Folder {
    pub id: i64,
    pub path: String,
    pub role: Role,
    pub uid_validity: Option<u64>,
    pub seen_status: Option<String>,
}

/// What a folder is called in PM.
fn shown_name(listed: &Listed, role: Role) -> String {
    match role {
        Role::Inbox => "Inbox".into(),
        Role::Sent => "Sent".into(),
        Role::Archive => "Archive".into(),
        Role::Drafts => "Drafts".into(),
        Role::Junk => "Spam".into(),
        Role::Trash => "Bin".into(),
        // IMAP's own folders are never this one.
        Role::Other | Role::All => {
            let name = super::imap::parse::folder_name(&listed.path);
            let name = match listed.separator.as_deref() {
                Some(s) if !s.is_empty() && s != "/" => name.replace(s, "/"),
                _ => name,
            };
            super::text::clean_line(&name)
        }
    }
}

/// Bring the account's folders to what the server lists, and give them back in the order PM reads them:
/// the inbox first. A folder that is gone there goes here, with its mail. The list is never empty (every
/// mailbox has an inbox), so one without an inbox is an answer PM doesn't act on.
pub fn put_folders(conn: &Connection, source_id: &str, listed: &[Listed]) -> Result<Vec<Folder>> {
    let kept = placed(source_id, listed);
    if kept.iter().any(|(_, role, _)| *role == Role::Inbox) {
        let tx = conn.unchecked_transaction()?;
        let names: HashSet<&str> = kept.iter().map(|(l, ..)| l.path.as_str()).collect();
        for folder in folders(&tx, source_id)? {
            if !names.contains(folder.path.as_str()) {
                tx.execute("DELETE FROM mail_folders WHERE id = ?1", [folder.id])?;
            }
        }
        for (l, role, name) in &kept {
            tx.execute(
                "INSERT INTO mail_folders(source_id, path, name, role) VALUES (?1, ?2, ?3, ?4) \
                 ON CONFLICT(source_id, path) DO UPDATE SET name = excluded.name, role = excluded.role",
                params![source_id, l.path, name, role.word()],
            )?;
        }
        tx.commit()?;
    }
    folders(conn, source_id)
}

pub(super) fn folders(conn: &Connection, source_id: &str) -> Result<Vec<Folder>> {
    let mut stmt = conn.prepare(
        "SELECT id, path, role, uid_validity, seen_status FROM mail_folders \
          WHERE source_id = ?1 ORDER BY name COLLATE NOCASE, id",
    )?;
    let mut found = stmt
        .query_map([source_id], |r| {
            Ok(Folder {
                id: r.get(0)?,
                path: r.get(1)?,
                role: Role::read(&r.get::<_, String>(2)?),
                uid_validity: r.get::<_, Option<i64>>(3)?.map(|n| n as u64),
                seen_status: r.get(4)?,
            })
        })?
        .collect::<std::result::Result<Vec<_>, _>>()?;
    found.sort_by_key(|f| f.role);
    Ok(found)
}

/// A folder's numbers as one word, to tell later whether anything moved.
pub fn status_word(s: &Status) -> String {
    format!(
        "{}:{}:{}:{}",
        s.uid_validity, s.uid_next, s.messages, s.unseen
    )
}

/// How many mails PM has of an account.
pub fn how_many(conn: &Connection, source_id: &str) -> Result<usize> {
    let n: i64 = conn.query_row(
        "SELECT COUNT(*) FROM mail_messages \
          WHERE folder_id IN (SELECT id FROM mail_folders WHERE source_id = ?1)",
        [source_id],
        |r| r.get(0),
    )?;
    Ok(n as usize)
}

/// Note that PM has all of the folder as it was at `status`, or (`None`) that it hasn't.
pub fn put_seen_status(conn: &Connection, folder: i64, status: Option<&Status>) -> Result<()> {
    conn.execute(
        "UPDATE mail_folders SET seen_status = ?2 WHERE id = ?1",
        params![folder, status.map(status_word)],
    )?;
    Ok(())
}

/// Take in which life of the folder the server is on. In a new one every number means another message,
/// so what PM had under the old numbers goes and is read again.
pub fn put_validity(conn: &Connection, folder: i64, validity: u64) -> Result<()> {
    let tx = conn.unchecked_transaction()?;
    let had: Option<i64> = tx.query_row(
        "SELECT uid_validity FROM mail_folders WHERE id = ?1",
        [folder],
        |r| r.get(0),
    )?;
    if had != Some(validity as i64) {
        tx.execute("DELETE FROM mail_messages WHERE folder_id = ?1", [folder])?;
        tx.execute(
            "UPDATE mail_folders SET uid_validity = ?2, seen_status = NULL WHERE id = ?1",
            params![folder, validity as i64],
        )?;
        // And so do the numbers filed mail had and has.
        tx.execute(
            "UPDATE mail_filings SET from_uid = NULL WHERE from_folder_id = ?1",
            [folder],
        )?;
        tx.execute(
            "UPDATE mail_filings SET uid = NULL WHERE folder_id = ?1",
            [folder],
        )?;
    }
    tx.commit()?;
    Ok(())
}

// --- messages, as the sync writes them ----------------------------------------------------------------

/// The server's marks on the open folder's messages.
#[derive(Default)]
pub struct Marks {
    pub all: HashSet<u32>,
    pub unseen: HashSet<u32>,
    pub flagged: HashSet<u32>,
    pub answered: HashSet<u32>,
    /// The number the next mail was going to get when PM began to ask. A mail with this one or a higher
    /// came after the question, so its missing from the answer says nothing.
    pub next: Option<u32>,
}

/// Bring what PM has of a folder to what is in it now: what left goes, and the marks are the server's.
/// Returns whether anything changed, and the numbers PM has nothing of yet, newest first.
pub fn reconcile(conn: &Connection, folder: i64, marks: &Marks) -> Result<(bool, Vec<u32>)> {
    let tx = conn.unchecked_transaction()?;
    let had: Vec<(i64, u32, bool, bool, bool)> = tx
        .prepare("SELECT id, uid, seen, flagged, answered FROM mail_messages WHERE folder_id = ?1")?
        .query_map([folder], |r| {
            Ok((r.get(0)?, r.get(1)?, r.get(2)?, r.get(3)?, r.get(4)?))
        })?
        .collect::<std::result::Result<_, _>>()?;
    let mut changed = false;
    let mut known = HashSet::with_capacity(had.len());
    for (id, uid, seen, flagged, answered) in had {
        if !marks.all.contains(&uid) && marks.next.is_some_and(|next| uid >= next) {
            // Filed here while PM was reading.
            continue;
        }
        if !marks.all.contains(&uid) {
            tx.execute("DELETE FROM mail_messages WHERE id = ?1", [id])?;
            changed = true;
            continue;
        }
        known.insert(uid);
        let now = (
            !marks.unseen.contains(&uid),
            marks.flagged.contains(&uid),
            marks.answered.contains(&uid),
        );
        if now != (seen, flagged, answered) {
            // Marked unread somewhere else after it had been read: unread here too.
            tx.execute(
                "UPDATE mail_messages SET seen = ?2, flagged = ?3, answered = ?4, \
                        opened_at = CASE WHEN seen = 1 AND ?2 = 0 THEN NULL ELSE opened_at END \
                  WHERE id = ?1",
                params![id, now.0, now.1, now.2],
            )?;
            changed = true;
        }
    }
    tx.commit()?;
    let mut missing: Vec<u32> = marks.all.difference(&known).copied().collect();
    missing.sort_unstable_by(|a, b| b.cmp(a));
    Ok((changed, missing))
}

/// A message as the server describes it, before its text.
pub struct NewMessage {
    pub uid: u32,
    /// Gmail's or Outlook's id of it.
    pub remote_id: Option<String>,
    pub received_at: String,
    pub seen: bool,
    pub flagged: bool,
    pub answered: bool,
    pub head: Head,
    pub shape: Shape,
}

#[derive(Default, Serialize, Deserialize)]
#[serde(default)]
struct Recipients {
    to: Vec<Party>,
    cc: Vec<Party>,
}

fn json<T: Serialize>(value: &T) -> Result<String> {
    serde_json::to_string(value)
        .map_err(|_| crate::error::Error::Other("PM couldn't save a mail.".into()))
}

/// One the person filed somewhere else while PM was reading it isn't brought back: the server never gives
/// its number to another mail.
pub fn put_messages(conn: &Connection, folder: i64, messages: Vec<NewMessage>) -> Result<()> {
    let tx = conn.unchecked_transaction()?;
    for m in messages {
        insert(&tx, folder, m)?;
    }
    tx.commit()?;
    Ok(())
}

fn insert(conn: &Connection, folder: i64, m: NewMessage) -> Result<()> {
    let thread = thread_of(conn, folder, m.head.message_id.as_deref(), &m.head.talk)?;
    conn.prepare_cached(
        "INSERT INTO mail_messages(folder_id, uid, message_id, list_id, from_name, from_address, \
             recipients, subject, received_at, seen, flagged, answered, text_part, files, body, remote_id, \
             thread) \
         SELECT ?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10, ?11, ?12, ?13, ?14, ?15, ?16, ?17 \
          WHERE NOT EXISTS (SELECT 1 FROM mail_filings WHERE from_folder_id = ?1 AND from_uid = ?2) \
         ON CONFLICT(folder_id, uid) DO NOTHING",
    )?
    .execute(params![
        folder,
        m.uid,
        m.head.message_id,
        m.head.list,
        m.head.from.name,
        m.head.from.address,
        json(&Recipients {
            to: m.head.to,
            cc: m.head.cc
        })?,
        m.head.subject,
        m.received_at,
        m.seen,
        m.flagged,
        m.answered,
        m.shape.text.as_ref().map(json).transpose()?,
        json(&m.shape.files)?,
        // No text to fetch: said now, so it isn't asked for.
        m.shape.text.is_none().then_some(""),
        m.remote_id,
        thread,
    ])?;
    Ok(())
}

/// The newest messages of a folder whose text PM keeps and hasn't got: received since `since`.
pub fn texts_owed(
    conn: &Connection,
    folder: i64,
    since: &str,
    limit: usize,
) -> Result<Vec<(u32, TextPart)>> {
    let mut stmt = conn.prepare(
        "SELECT uid, text_part FROM mail_messages \
          WHERE folder_id = ?1 AND body IS NULL AND received_at >= ?2 \
          ORDER BY received_at DESC, id DESC LIMIT ?3",
    )?;
    let rows = stmt
        .query_map(params![folder, since, limit as i64], |r| {
            Ok((r.get::<_, u32>(0)?, r.get::<_, Option<String>>(1)?))
        })?
        .collect::<std::result::Result<Vec<_>, _>>()?;
    Ok(rows
        .into_iter()
        .filter_map(|(uid, part)| Some((uid, serde_json::from_str(&part?).ok()?)))
        .collect())
}

pub fn put_text(conn: &Connection, folder: i64, uid: u32, text: &Text) -> Result<()> {
    conn.execute(
        "UPDATE mail_messages SET body = ?3, links = ?4, snippet = ?5 \
          WHERE folder_id = ?1 AND uid = ?2",
        params![
            folder,
            uid,
            text.text,
            json(&text.links)?,
            super::text::snippet(&text.text)
        ],
    )?;
    Ok(())
}

/// Let go of the text of an account's mail from before `since`. What it was, from whom and when stays.
pub fn drop_old_texts(conn: &Connection, source_id: &str, since: &str) -> Result<()> {
    conn.execute(
        "UPDATE mail_messages SET body = NULL, links = NULL, snippet = NULL \
          WHERE received_at < ?2 AND text_part IS NOT NULL AND body IS NOT NULL \
            AND folder_id IN (SELECT id FROM mail_folders WHERE source_id = ?1)",
        params![source_id, since],
    )?;
    Ok(())
}

// --- what the Mail tab reads --------------------------------------------------------------------------

/// A folder in the Mail tab's list.
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
pub struct FolderRow {
    pub id: i64,
    pub name: String,
    pub role: Role,
    pub unread: i64,
    /// PM hasn't had all of it yet, so with nothing in it here there may be something there.
    pub coming: bool,
}

/// What the person said of a mail in PM stands over the server's mark until the server was told it
/// ([`read_marks`](super::read_marks)). `opened_at` has it: when the mail was read here, or an empty word once
/// it was marked unread here after it had been read.
const UNREAD: &str = "(m.opened_at IS '' OR m.seen = 0 AND m.opened_at IS NULL)";

/// Each account's folders, by its row's id. The unread mails are looked up once for all folders: by the
/// folder, every mail with a label was read on its own, 0.26 s for 20,000 of them, and the page asks after
/// every few mails that come.
pub fn folder_rows(conn: &Connection) -> Result<HashMap<String, Vec<FolderRow>>> {
    let mut stmt = conn.prepare(&format!(
        "WITH unread AS MATERIALIZED (SELECT m.id, m.folder_id FROM mail_messages m WHERE {UNREAD}), \
              many AS (SELECT folder_id, COUNT(*) AS unread \
                         FROM (SELECT folder_id FROM unread \
                               UNION ALL \
                               SELECT l.folder_id FROM unread u CROSS JOIN mail_labels l ON l.message_id = u.id) \
                        GROUP BY folder_id) \
         SELECT f.source_id, f.id, f.name, f.role, f.seen_status, s.provider, COALESCE(many.unread, 0) \
           FROM mail_folders f JOIN connector_sources s ON s.id = f.source_id \
           LEFT JOIN many ON many.folder_id = f.id \
          ORDER BY f.name COLLATE NOCASE, f.id"
    ))?;
    let mut out: HashMap<String, Vec<FolderRow>> = HashMap::new();
    let mut gmail: HashMap<String, GmailStanding> = HashMap::new();
    let rows = stmt.query_map([], |r| {
        let (role, seen) = (
            Role::read(&r.get::<_, String>(3)?),
            r.get::<_, Option<String>>(4)?,
        );
        let provider = Provider::read(&r.get::<_, String>(5)?);
        Ok((
            r.get::<_, String>(0)?,
            FolderRow {
                id: r.get(1)?,
                name: r.get(2)?,
                role,
                unread: r.get(6)?,
                coming: match provider {
                    Provider::Outlook => !kept::<OutlookStanding>(seen.as_deref()).whole,
                    // Said below: one folder knows it for all of them.
                    Provider::Gmail => false,
                    Provider::Icloud | Provider::Server => seen.is_none(),
                },
            },
            (provider == Provider::Gmail && role == Role::All)
                .then(|| kept::<GmailStanding>(seen.as_deref())),
        ))
    })?;
    for row in rows {
        let (source, folder, standing) = row?;
        if let Some(standing) = standing {
            gmail.insert(source.clone(), standing);
        }
        out.entry(source).or_default().push(folder);
    }
    for (source, folders) in &mut out {
        if let Some(standing) = gmail.get(source) {
            for f in folders.iter_mut() {
                let away = matches!(f.role, Role::Drafts | Role::Junk | Role::Trash);
                f.coming = !(standing.whole || away && standing.away);
            }
        }
        folders.sort_by_key(|f| f.role);
    }
    Ok(out)
}

fn kept<T: Default + serde::de::DeserializeOwned>(word: Option<&str>) -> T {
    word.and_then(|w| serde_json::from_str(w).ok())
        .unwrap_or_default()
}

/// Which mail to list.
#[derive(Debug, Clone, Deserialize)]
#[serde(tag = "kind", rename_all = "snake_case")]
pub enum Scope {
    /// Every account's inbox, together.
    Inboxes,
    /// Every folder of every account, but for spam, the bin and drafts.
    Everything,
    /// An account's mail with a star, or a flag as iCloud calls it. Without an account, every one's.
    Flagged {
        #[serde(default)]
        source_id: Option<String>,
    },
    /// The folders every account has for the same thing, together: Sent, Drafts, Spam.
    Role {
        role: Role,
    },
    Folder {
        id: i64,
    },
    /// The conversations in which somebody waits, by the last mail of each.
    Waiting {
        list: Waiting,
    },
    /// What came through a mailing list.
    Newsletters,
    /// What has a tag of the person's.
    Tag {
        id: i64,
    },
}

/// Where the last page ended.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct After {
    pub received_at: String,
    pub id: i64,
}

#[derive(Debug, Clone, Deserialize)]
pub struct Wanted {
    pub scope: Scope,
    /// Words to look for in the sender, the subject and the text PM has. Never leaves the computer.
    #[serde(default)]
    pub words: String,
    #[serde(default)]
    pub unread_only: bool,
    /// The mails of one conversation in one row.
    #[serde(default)]
    pub stacked: bool,
    #[serde(default)]
    pub after: Option<After>,
}

/// A mail in a list.
#[derive(Clone, PartialEq, Eq, Serialize)]
pub struct MailRow {
    pub id: i64,
    pub source_id: String,
    /// The folder it is in. Of a Gmail mail in several, the one that says most: the inbox first.
    pub folder: String,
    /// The person's own Gmail labels on it.
    pub labels: Vec<String>,
    /// And their tags, which are PM's own.
    pub tags: Vec<Tag>,
    pub from: Party,
    /// Of what the person sent or has a draft of, whom it is to: the first few. Of other mail, nobody.
    pub to: Vec<Party>,
    pub subject: String,
    pub snippet: String,
    pub received_at: String,
    pub unread: bool,
    pub flagged: bool,
    pub answered: bool,
    pub files: usize,
    /// In a stacked list, the older mails of its conversation that the list has too, the newest first.
    #[serde(skip_serializing_if = "Vec::is_empty")]
    pub rest: Vec<MailRow>,
}

#[derive(Clone, Serialize)]
pub struct Page {
    pub rows: Vec<MailRow>,
    /// Where the next page starts; none after the last.
    pub next: Option<After>,
}

/// How many mails a page holds.
pub const PAGE: usize = 60;

/// A mail `m` in its folder `f`, as [`mail_row`] reads it.
static ROW: std::sync::LazyLock<String> =
    std::sync::LazyLock::new(|| format!("{WHAT}, {UNREAD}, {} {FROM}", of_a_mail()));
const FROM: &str = "FROM mail_messages m JOIN mail_folders f ON f.id = m.folder_id";
const WHAT: &str = "SELECT m.id, f.source_id, \
     COALESCE((SELECT g.name FROM mail_labels l JOIN mail_folders g ON g.id = l.folder_id \
                WHERE l.message_id = m.id \
                ORDER BY g.role = 'inbox' DESC, g.role = 'sent' DESC, g.name COLLATE NOCASE LIMIT 1), \
              f.name), \
     m.from_name, m.from_address, m.subject, \
     m.snippet, m.received_at, m.flagged, m.answered, \
     json_array_length(m.files), \
     (SELECT json_group_array(name) FROM \
        (SELECT g.name FROM mail_labels l JOIN mail_folders g ON g.id = l.folder_id \
          WHERE l.message_id = m.id AND g.role = 'other' ORDER BY g.name COLLATE NOCASE)), \
     CASE WHEN f.role IN ('sent', 'drafts') OR EXISTS \
        (SELECT 1 FROM mail_labels l JOIN mail_folders g ON g.id = l.folder_id \
          WHERE l.message_id = m.id AND g.role IN ('sent', 'drafts')) THEN m.recipients ELSE '{}' END";

/// A mail stands in one of the folders `which` names, or wears its label.
fn stands_in(which: &str) -> String {
    format!(
        "(m.folder_id IN ({which}) \
          OR m.id IN (SELECT message_id FROM mail_labels WHERE folder_id IN ({which})))"
    )
}

fn mail_row(r: &Row<'_>) -> rusqlite::Result<MailRow> {
    Ok(MailRow {
        id: r.get(0)?,
        source_id: r.get(1)?,
        folder: r.get(2)?,
        from: Party {
            name: r.get(3)?,
            address: r.get(4)?,
        },
        subject: r.get(5)?,
        snippet: r.get::<_, Option<String>>(6)?.unwrap_or_default(),
        received_at: r.get(7)?,
        unread: r.get(13)?,
        flagged: r.get(8)?,
        answered: r.get(9)?,
        files: r.get::<_, i64>(10)? as usize,
        labels: serde_json::from_str(&r.get::<_, String>(11)?).unwrap_or_default(),
        to: first_few(&r.get::<_, String>(12)?),
        tags: serde_json::from_str(&r.get::<_, String>(14)?).unwrap_or_default(),
        rest: Vec::new(),
    })
}

fn first_few(recipients: &str) -> Vec<Party> {
    let Recipients { to, cc } = serde_json::from_str(recipients).unwrap_or_default();
    to.into_iter().chain(cc).take(4).collect()
}

/// What a list asks of a mail `m` in its folder `f`, but for where the page starts.
fn asked(conn: &Connection, wanted: &Wanted) -> Result<(String, Vec<rusqlite::types::Value>)> {
    let mut sql = String::new();
    let mut with: Vec<rusqlite::types::Value> = Vec::new();
    match &wanted.scope {
        Scope::Everything => sql.push_str(&format!("f.role NOT IN {AWAY}")),
        Scope::Flagged { source_id } => {
            sql.push_str(&format!("m.flagged = 1 AND f.role NOT IN {AWAY}"));
            if let Some(source_id) = source_id {
                sql.push_str(" AND f.source_id = ?");
                with.push(source_id.clone().into());
            }
        }
        Scope::Inboxes => {
            sql.push_str(&stands_in("SELECT id FROM mail_folders WHERE role = ?"));
            with.extend((0..2).map(|_| Role::Inbox.word().to_string().into()));
        }
        Scope::Role { role } => {
            sql.push_str(&stands_in("SELECT id FROM mail_folders WHERE role = ?"));
            with.extend((0..2).map(|_| role.word().to_string().into()));
        }
        Scope::Waiting { list } => {
            let ids: Vec<String> = ids(conn, *list, chrono::Utc::now())?
                .iter()
                .map(i64::to_string)
                .collect();
            sql.push_str(&format!("m.id IN ({})", ids.join(", ")));
        }
        Scope::Newsletters => {
            sql.push_str(&format!("m.list_id IS NOT NULL AND f.role NOT IN {AWAY}"));
        }
        Scope::Tag { id } => {
            sql.push_str(&format!(
                "m.id IN (SELECT mail FROM ({TAGGED}) WHERE tag = ?) AND f.role NOT IN {AWAY}"
            ));
            with.push((*id).into());
        }
        Scope::Folder { id } => {
            sql.push_str(&stands_in("?"));
            with.extend((0..2).map(|_| rusqlite::types::Value::from(*id)));
        }
    }
    if wanted.unread_only {
        sql.push_str(&format!(" AND {UNREAD}"));
    }
    // Every word has to be somewhere in the mail.
    for word in wanted.words.split_whitespace().take(8) {
        let like = format!(
            "%{}%",
            word.replace('\\', "\\\\")
                .replace('%', "\\%")
                .replace('_', "\\_")
        );
        sql.push_str(
            " AND (m.subject LIKE ? ESCAPE '\\' OR m.from_name LIKE ? ESCAPE '\\' \
               OR m.from_address LIKE ? ESCAPE '\\' OR m.body LIKE ? ESCAPE '\\')",
        );
        with.extend((0..4).map(|_| rusqlite::types::Value::from(like.clone())));
    }
    Ok((sql, with))
}

pub fn list(conn: &Connection, wanted: &Wanted) -> Result<Page> {
    let (which, mut with) = asked(conn, wanted)?;
    if wanted.stacked {
        return stacks::page(conn, &which, &with, wanted.after.as_ref());
    }
    let mut sql = format!("{} WHERE {which}", *ROW);
    if let Some(after) = &wanted.after {
        sql.push_str(" AND (m.received_at, m.id) < (?, ?)");
        with.push(after.received_at.clone().into());
        with.push(after.id.into());
    }
    sql.push_str(&format!(
        " ORDER BY m.received_at DESC, m.id DESC LIMIT {}",
        PAGE + 1
    ));
    let mut rows = conn
        .prepare(&sql)?
        .query_map(params_from_iter(with), mail_row)?
        .collect::<std::result::Result<Vec<_>, _>>()?;
    let more = rows.len() > PAGE;
    rows.truncate(PAGE);
    let next = rows.last().filter(|_| more).map(|r| After {
        received_at: r.received_at.clone(),
        id: r.id,
    });
    Ok(Page { rows, next })
}

/// A mail as the reading pane shows it.
#[derive(Clone, Serialize)]
pub struct Mail {
    pub row: MailRow,
    pub to: Vec<Party>,
    pub cc: Vec<Party>,
    pub files: Vec<MailFile>,
    /// None while PM hasn't the text: it is older than PM keeps, or the sync hasn't got to it.
    pub text: Option<String>,
    pub links: Vec<Link>,
    /// PM shows the start of a very long mail.
    pub cut: bool,
}

/// What is needed to ask the server for one mail's text.
pub struct AtServer {
    pub source_id: String,
    /// The mail's row in PM.
    pub id: i64,
    /// Gmail's or Outlook's own id: then the number and the folder's life say nothing.
    pub remote_id: Option<String>,
    pub folder_id: i64,
    pub path: String,
    pub uid_validity: Option<u64>,
    pub uid: u32,
    pub part: TextPart,
}

pub fn mail(conn: &Connection, id: i64) -> Result<Option<(Mail, Option<AtServer>)>> {
    let found = conn
        .query_row(&format!("{} WHERE m.id = ?1", *ROW), [id], mail_row)
        .optional()?;
    let Some(row) = found else { return Ok(None) };
    let (recipients, files, text, links, part, folder_id, path, validity, uid, remote_id) = conn
        .query_row(
        // Where the server has it, whatever the person did with it since (`later`).
        "SELECT m.recipients, m.files, m.body, m.links, m.text_part, f.id, f.path, f.uid_validity, \
                COALESCE(w.uid, m.uid), m.remote_id \
           FROM mail_messages m LEFT JOIN mail_later_was w ON w.mail = m.id \
           JOIN mail_folders f ON f.id = COALESCE(w.folder_id, m.folder_id) WHERE m.id = ?1",
        [id],
        |r| {
            Ok((
                r.get::<_, String>(0)?,
                r.get::<_, String>(1)?,
                r.get::<_, Option<String>>(2)?,
                r.get::<_, Option<String>>(3)?,
                r.get::<_, Option<String>>(4)?,
                r.get::<_, i64>(5)?,
                r.get::<_, String>(6)?,
                r.get::<_, Option<i64>>(7)?,
                r.get::<_, u32>(8)?,
                r.get::<_, Option<String>>(9)?,
            ))
        },
    )?;
    let Recipients { to, cc } = serde_json::from_str(&recipients).unwrap_or_default();
    let part: Option<TextPart> = part.and_then(|p| serde_json::from_str(&p).ok());
    let mail = Mail {
        to,
        cc,
        files: serde_json::from_str(&files).unwrap_or_default(),
        text,
        links: links
            .and_then(|l| serde_json::from_str(&l).ok())
            .unwrap_or_default(),
        cut: part
            .as_ref()
            .is_some_and(|p| p.size > super::imap::TEXT_LIMIT as u64),
        row,
    };
    let at = part.map(|part| AtServer {
        source_id: mail.row.source_id.clone(),
        id,
        remote_id,
        folder_id,
        path,
        uid_validity: validity.map(|v| v as u64),
        uid,
        part,
    });
    Ok(Some((mail, at)))
}

/// How the person signed the newest mail they sent from an account.
pub fn sent_name(conn: &Connection, source_id: &str) -> Result<Option<String>> {
    Ok(conn
        .query_row(
            "SELECT m.from_name FROM mail_messages m \
              WHERE m.from_name != '' AND m.from_address = \
                    (SELECT lower(label) FROM connector_sources WHERE id = ?1) \
                AND (m.folder_id IN (SELECT id FROM mail_folders WHERE source_id = ?1 AND role = 'sent') \
                     OR m.id IN (SELECT l.message_id FROM mail_labels l \
                                   JOIN mail_folders f ON f.id = l.folder_id \
                                  WHERE f.source_id = ?1 AND f.role = 'sent')) \
              ORDER BY m.received_at DESC, m.id DESC LIMIT 1",
            [source_id],
            |r| r.get(0),
        )
        .optional()?)
}

/// How many people [`written_to`] names.
const MOST_KNOWN: usize = 12;

/// Whom the person wrote to before, by every word of a name or an address, the most written to first. Only
/// out of what they sent themselves, so nobody comes up by writing to them. SQLite takes a person's name and
/// address from the row that `MAX` found: the latest mail that had their name.
pub fn written_to(conn: &Connection, words: &str) -> Result<Vec<Party>> {
    let mut sql = "SELECT json_extract(p.value, '$.name'), json_extract(p.value, '$.address'), \
                          MAX((json_extract(p.value, '$.name') <> '') || m.received_at) AS best \
                     FROM mail_messages m JOIN json_each(m.recipients) l JOIN json_each(l.value) p \
                    WHERE (m.folder_id IN (SELECT id FROM mail_folders WHERE role = 'sent') \
                           OR m.id IN (SELECT w.message_id FROM mail_labels w \
                                         JOIN mail_folders f ON f.id = w.folder_id WHERE f.role = 'sent')) \
                      AND json_extract(p.value, '$.address') LIKE '%_@_%'"
        .to_string();
    let mut with = Vec::new();
    for word in words.split_whitespace().take(4) {
        sql.push_str(
            " AND instr(lower(json_extract(p.value, '$.name') || ' ' || json_extract(p.value, '$.address')), ?)",
        );
        with.push(word.to_lowercase());
    }
    sql.push_str(&format!(
        " GROUP BY lower(json_extract(p.value, '$.address')) \
          ORDER BY COUNT(*) DESC, best DESC LIMIT {MOST_KNOWN}"
    ));
    let rows = conn
        .prepare(&sql)?
        .query_map(params_from_iter(with), |r| {
            Ok(Party {
                name: r.get::<_, Option<String>>(0)?.unwrap_or_default(),
                address: r.get(1)?,
            })
        })?
        .collect::<std::result::Result<_, _>>()?;
    Ok(rows)
}

/// A mail's own id.
pub fn message_id(conn: &Connection, id: i64) -> Result<Option<String>> {
    Ok(conn
        .query_row(
            "SELECT message_id FROM mail_messages WHERE id = ?1",
            [id],
            |r| r.get(0),
        )
        .optional()?
        .flatten())
}

/// Whether PM has a mail with this id of its own.
pub fn has_message(conn: &Connection, message_id: &str) -> Result<bool> {
    Ok(conn.query_row(
        "SELECT EXISTS (SELECT 1 FROM mail_messages WHERE message_id = ?1)",
        [message_id],
        |r| r.get(0),
    )?)
}

/// The path of the folder of an account that is for `role`.
pub fn folder_for(source_id: &str, listed: &[Listed], role: Role) -> Option<String> {
    placed(source_id, listed)
        .into_iter()
        .find(|(_, r, _)| *r == role)
        .map(|(l, ..)| l.path.clone())
}

/// Whether a mail lies in Spam.
pub fn in_spam(conn: &Connection, id: i64) -> Result<bool> {
    Ok(conn.query_row(
        "SELECT EXISTS (SELECT 1 FROM mail_messages m JOIN mail_folders f ON f.id = m.folder_id \
          WHERE m.id = ?1 AND f.role = 'junk')",
        [id],
        |r| r.get(0),
    )?)
}

/// Remember that the person read a mail in PM, or (`false`) marked it unread. What the server says already
/// needs no telling.
pub fn put_opened(conn: &Connection, id: i64, opened: bool) -> Result<()> {
    conn.execute(
        "UPDATE mail_messages SET opened_at = \
             CASE WHEN ?2 THEN COALESCE(NULLIF(opened_at, ''), strftime('%Y-%m-%dT%H:%M:%fZ','now')) \
                  WHEN seen = 1 THEN '' END \
          WHERE id = ?1",
        params![id, opened],
    )?;
    Ok(())
}
