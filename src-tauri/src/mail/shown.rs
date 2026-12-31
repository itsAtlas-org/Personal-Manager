// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

//! How a mail looks: its page, asked of the server when somebody opens the mail and made safe by
//! [`super::page`], with the pictures that came in it.
//!
//! None of it is stored. PM holds the pages of the last few mails in memory while it is unlocked, so
//! that going back to one is quick, and so that a picture is asked for by its number and never by an
//! address the window names. **A picture on the web is fetched only because the person asked**: for this
//! mail, or once for everything a sender writes ([`PICTURES_FROM`]). Never for a mail in Spam.

use std::collections::{HashMap, VecDeque};
use std::sync::{Arc, Mutex};

use base64::{engine::general_purpose::STANDARD, Engine};
use rusqlite::Connection;
use tauri::{AppHandle, Manager};
use tokio::io::{AsyncRead, AsyncWrite};

use super::gmail::{self, parse as gmail_mail, Asked};
use super::imap::{Client, MailError};
use super::outlook;
use super::page::{self, Page, Picture};
use super::store::{self, AtServer, Provider};
use super::{shape, text};
use crate::error::Result;
use crate::web_picture;
use crate::AppState;

type Answer<T> = std::result::Result<T, MailError>;

/// The senders whose web pictures the person wants to see: a list of addresses, in the encrypted store
/// and in no backup.
pub const PICTURES_FROM: &str = "mail_pictures_from";
const MOST_SENDERS: usize = 5000;

/// How many pages PM holds.
const HELD: usize = 12;
/// The most of a page PM asks for.
pub(super) const PAGE_LIMIT: usize = 2 * 1024 * 1024;
/// The most pictures of one mail PM fetches with it, and what they may weigh together.
const MOST_PICTURES: usize = 40;
const PICTURES_LIMIT: usize = 24 * 1024 * 1024;

/// A mail's page with the pictures sent in it, each as a `data:` address under the name the page has
/// for it.
#[derive(Debug, Default, PartialEq)]
pub struct Shown {
    pub page: Page,
    pub sent: HashMap<String, String>,
}

impl Shown {
    /// The picture of this number, when it came with the mail.
    pub fn picture(&self, number: usize) -> Option<String> {
        match self.page.pictures.get(number)? {
            Picture::Sent(name) => self.sent.get(name).cloned(),
            Picture::Written(letters) => web_picture::as_address(&STANDARD.decode(letters).ok()?),
            Picture::Web(_) => None,
        }
    }

    /// Where the picture of this number is, when it is on the web.
    pub fn on_the_web(&self, number: usize) -> Option<&str> {
        match self.page.pictures.get(number)? {
            Picture::Web(address) => Some(address),
            _ => None,
        }
    }
}

/// The pages of the mails opened last, with the store each is of.
#[derive(Default)]
pub struct Pages(Mutex<VecDeque<Held>>);

struct Held {
    epoch: u64,
    mail: i64,
    shown: Option<Arc<Shown>>,
}

impl Pages {
    /// What PM holds of a mail: its page, that it has none (`Some(None)`), or nothing.
    fn get(&self, epoch: u64, mail: i64) -> Option<Option<Arc<Shown>>> {
        let held = self.0.lock().ok()?;
        let found = held.iter().find(|h| (h.epoch, h.mail) == (epoch, mail))?;
        Some(found.shown.clone())
    }

    fn put(&self, epoch: u64, mail: i64, shown: Option<Arc<Shown>>) {
        if let Ok(mut held) = self.0.lock() {
            held.retain(|h| h.epoch == epoch && h.mail != mail);
            held.truncate(HELD - 1);
            held.push_front(Held { epoch, mail, shown });
        }
    }

    pub fn forget(&self) {
        if let Ok(mut held) = self.0.lock() {
            held.clear();
        }
    }
}

/// How a mail looks. `None` for one that is only words.
pub async fn shown(app: &AppHandle, at: &AtServer) -> Answer<Option<Arc<Shown>>> {
    let state = app.state::<AppState>();
    let (epoch, account) = {
        let conn = state.conn().map_err(|_| MailError::StoreChanged)?;
        let account = store::account(&conn, &at.source_id).ok().flatten();
        (state.store_epoch(), account.ok_or(MailError::Gone)?)
    };
    if let Some(held) = state.mail.pages.get(epoch, at.id) {
        return Ok(held);
    }
    if account.refused {
        return Err(MailError::SignedOut);
    }
    let got = match (account.provider, &at.remote_id) {
        (Provider::Gmail, Some(id)) => of_gmail(&mut super::gmail_client(&account), id).await?,
        (Provider::Outlook, Some(id)) => of_outlook(&super::outlook_client(&account), id).await?,
        (Provider::Gmail | Provider::Outlook, None) => return Err(MailError::Gone),
        (Provider::Icloud | Provider::Server, _) => {
            let mut client = super::signed_in(&account).await?;
            let got = of_icloud(&mut client, at).await?;
            client.logout().await;
            got
        }
    };
    let got = got.filter(|s| !s.page.is_empty()).map(Arc::new);
    // The store may have been closed while the server answered: what is another store's isn't held.
    let _guard = state.conn().map_err(|_| MailError::StoreChanged)?;
    if state.store_epoch() != epoch {
        return Err(MailError::StoreChanged);
    }
    state.mail.pages.put(epoch, at.id, got.clone());
    Ok(got)
}

/// A Gmail mail and its page's markup, as its sender wrote it. `None` for one that is only words.
pub(super) async fn gmail_markup<A: gmail::Ask>(
    client: &mut gmail::Client<A>,
    id: &str,
) -> Answer<Option<(gmail_mail::RawMail, String)>> {
    let mail = client.mail(id, gmail::Much::Whole).await?;
    let Some((mut part, piece)) = mail.page() else {
        return Ok(None);
    };
    let markup = whole(client, id, Asked::LongText, piece).await?;
    let markup = gmail_mail::as_said(&mut part, &markup, PAGE_LIMIT);
    let markup = text::written(&part, &markup).unwrap_or_default();
    Ok(Some((mail, markup)))
}

async fn of_gmail<A: gmail::Ask>(client: &mut gmail::Client<A>, id: &str) -> Answer<Option<Shown>> {
    let Some((mail, markup)) = gmail_markup(client, id).await? else {
        return Ok(None);
    };
    let mut shown = Shown {
        page: page::read(&markup),
        ..Shown::default()
    };
    let mut room = PICTURES_LIMIT;
    for (name, piece) in wanted(&shown.page, mail.pictures(), |(name, _)| name) {
        // One that doesn't come is missing in the page. The mail is there all the same.
        let bytes = match whole(client, id, Asked::Picture, piece).await {
            Ok(data) => gmail_mail::decoded(&data),
            Err(MailError::Odd(_)) => continue,
            Err(_) => break,
        };
        if !keep(&mut shown.sent, name, &bytes, &mut room) {
            break;
        }
    }
    Ok(Some(shown))
}

pub(super) async fn whole<A: gmail::Ask>(
    client: &mut gmail::Client<A>,
    id: &str,
    asked: Asked,
    piece: gmail_mail::Piece,
) -> Answer<String> {
    match piece {
        gmail_mail::Piece::Here(data) => Ok(data),
        gmail_mail::Piece::Apart(piece) => client.kept_apart(asked, id, &piece).await,
    }
}

async fn of_outlook<A: outlook::Ask>(
    client: &outlook::Client<A>,
    id: &str,
) -> Answer<Option<Shown>> {
    let mail = client.page(id).await?;
    let Some(markup) = mail.page(PAGE_LIMIT) else {
        return Ok(None);
    };
    let mut shown = Shown {
        page: page::read(markup),
        ..Shown::default()
    };
    // Outlook says what a picture is called only with the picture itself, so each is fetched until the
    // page has all of its own.
    let is_missing = |shown: &Shown, name: &str| {
        let shows = |p: &Picture| matches!(p, Picture::Sent(n) if n == name);
        shown.page.pictures.iter().any(shows) && !shown.sent.contains_key(name)
    };
    let all_there = |shown: &Shown| {
        let there = |p: &Picture| !matches!(p, Picture::Sent(n) if !shown.sent.contains_key(n));
        shown.page.pictures.iter().all(there)
    };
    if all_there(&shown) {
        return Ok(Some(shown));
    }
    let listed = client.pictures(id).await.unwrap_or_default();
    let mut room = PICTURES_LIMIT;
    for picture in listed.iter().take(MOST_PICTURES) {
        if all_there(&shown) {
            break;
        }
        if picture.size.unwrap_or(0) > web_picture::MAX_BYTES as u64 / 2 * 3 {
            continue;
        }
        let got = match client.attached(id, &picture.id).await {
            Ok(got) => got.picture(),
            Err(MailError::Gone | MailError::Failed(_)) => None,
            Err(_) => break,
        };
        let Some((name, bytes)) = got.filter(|(name, _)| is_missing(&shown, name)) else {
            continue;
        };
        if !keep(&mut shown.sent, name, &bytes, &mut room) {
            break;
        }
    }
    Ok(Some(shown))
}

/// The same of a mailbox that is read by IMAP, with where the mail's pictures are: the mail of number `uid` in
/// the folder `path`, while that folder is in the life `validity`.
pub(super) async fn server_markup<W>(
    client: &mut Client<W>,
    (path, validity, uid): (&str, Option<u64>, u32),
) -> Answer<Option<(Vec<shape::Sent>, String)>>
where
    W: AsyncRead + AsyncWrite + Unpin + Send,
{
    // In another life of the folder the number is another mail's.
    if Some(client.examine(path).await?) != validity {
        return Err(MailError::Gone);
    }
    let heads = client.heads(&[uid]).await?;
    let look = heads
        .iter()
        .find(|f| f.uid() == Some(uid))
        .and_then(|f| f.get("BODYSTRUCTURE"))
        .map(shape::look)
        .ok_or(MailError::Gone)?;
    let Some(part) = look.page else {
        return Ok(None);
    };
    let markup = client.part(uid, &part.part, PAGE_LIMIT).await?;
    let markup = text::written(&part, &markup.unwrap_or_default()).unwrap_or_default();
    Ok(Some((look.pictures, markup)))
}

async fn of_icloud<W>(client: &mut Client<W>, at: &AtServer) -> Answer<Option<Shown>>
where
    W: AsyncRead + AsyncWrite + Unpin + Send,
{
    let place = (at.path.as_str(), at.uid_validity, at.uid);
    let Some((pictures, markup)) = server_markup(client, place).await? else {
        return Ok(None);
    };
    let mut shown = Shown {
        page: page::read(&markup),
        ..Shown::default()
    };
    let mut room = PICTURES_LIMIT;
    for sent in wanted(&shown.page, pictures, |s| &s.name) {
        // As letters a picture is a third larger, and has line ends.
        let most = web_picture::MAX_BYTES / 2 * 3;
        if sent.size > most as u64 {
            continue;
        }
        let Some(bytes) = client.part(at.uid, &sent.part, most).await? else {
            continue;
        };
        let bytes = match sent.encoding.as_str() {
            "base64" => {
                let letters: Vec<u8> = bytes
                    .into_iter()
                    .filter(|b| !b.is_ascii_whitespace())
                    .collect();
                STANDARD.decode(letters).unwrap_or_default()
            }
            _ => bytes,
        };
        if !keep(&mut shown.sent, sent.name, &bytes, &mut room) {
            break;
        }
    }
    Ok(Some(shown))
}

/// The pictures of a mail that its page shows.
fn wanted<T>(page: &Page, sent: Vec<T>, name: impl Fn(&T) -> &str) -> Vec<T> {
    sent.into_iter()
        .filter(|s| {
            let shows = |p: &Picture| matches!(p, Picture::Sent(n) if n == name(s));
            page.pictures.iter().any(shows)
        })
        .take(MOST_PICTURES)
        .collect()
}

/// Keep a picture that is one. Says whether there is room for another.
fn keep(sent: &mut HashMap<String, String>, name: String, bytes: &[u8], room: &mut usize) -> bool {
    if bytes.len() > *room {
        return false;
    }
    if let Some(address) = web_picture::as_address(bytes) {
        *room -= bytes.len();
        sent.insert(name, address);
    }
    true
}

/// Whether the person said once that this sender's web pictures may always be fetched.
pub fn always_from(conn: &Connection, address: &str) -> Result<bool> {
    Ok(!address.is_empty() && senders(conn)?.iter().any(|a| a == address))
}

/// Say it, or take it back.
pub fn put_always_from(conn: &Connection, address: &str, always: bool) -> Result<()> {
    if address.is_empty() {
        return Ok(());
    }
    let mut all = senders(conn)?;
    all.retain(|a| a != address);
    if always {
        all.push(address.to_string());
        let too_many = all.len().saturating_sub(MOST_SENDERS);
        all.drain(..too_many);
    }
    if all.is_empty() {
        return crate::db::delete_setting(conn, PICTURES_FROM);
    }
    let all = serde_json::to_string(&all).unwrap_or_default();
    crate::db::set_setting(conn, PICTURES_FROM, &all)
}

fn senders(conn: &Connection) -> Result<Vec<String>> {
    let kept = crate::db::get_setting(conn, PICTURES_FROM)?;
    Ok(kept
        .and_then(|s| serde_json::from_str(&s).ok())
        .unwrap_or_default())
}

#[cfg(test)]
#[path = "shown_tests.rs"]
mod tests;
