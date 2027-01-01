// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

//! Sending: the one place where a mail leaves PM (INVARIANTS.md I-47). `commands/mail_send.rs` calls this for
//! the person's own press on what they were just shown. A mail they told PM to send later goes by
//! [`send_due`], which the clock and a pass that got through start, and which knows of no other mail. No model,
//! mod or connected app calls any of it.
//!
//! [`outbox`] says what goes out and keeps it from going twice. Here is the way: Gmail's and Microsoft's own
//! APIs, Apple's mail server, or the one of a mailbox on a server the person named. Google and Microsoft put
//! a copy in Sent themselves; for the others PM does.

use chrono::{Local, Utc};
use tauri::{AppHandle, Manager};

use super::imap::{Client, MailError, Wire};
use super::letter::Letter;
use super::outbox::{self, Claimed};
use super::store::{self, Account, AtServer, Provider, Role};
use super::text::Answering;
use super::{announce, gmail_client, outlook_client, server, signed_in, smtp};
use crate::error::{Error, Result};
use crate::AppState;
use crate::{icloud_accounts, oauth_loopback};

type Step<T> = std::result::Result<T, MailError>;

/// What became of a mail that was handed over.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Fate {
    Sent,
    /// Nobody got it.
    No(MailError),
    /// The line went dead at the end: it may have gone out.
    Unsure,
}

pub const NOT_ALLOWED: MailError =
    MailError::Failed("PM may not send from this account any more. Turn on sending for it again.");
pub const NOT_TAKEN: MailError =
    MailError::Failed("The mail server didn't take this mail. Check the addresses and try again.");
pub const TOO_MANY: MailError = MailError::Failed(
    "The mail server takes no more mail from this account for now. Try again later.",
);

/// Reading goes by another server, which may still take the password: so this isn't a refused account.
const NO_LONGER_LET_IN: MailError = MailError::Failed(
    "The server for sending didn't take this mailbox's password. Turn on sending for it again.",
);
/// How long a provider that puts its own copy in Sent gets for it.
const OWN_COPY_WAIT: std::time::Duration = std::time::Duration::from_secs(5);

/// How sending came out, for the page.
#[derive(Debug, Clone, Copy, PartialEq, Eq, serde::Serialize)]
#[serde(rename_all = "snake_case")]
pub enum Outcome {
    Sent,
    /// It went out, and there is no copy of it in Sent.
    SentWithoutCopy,
    /// It is a draft again, which says why.
    NotSent,
    Unsure,
}

/// What an answer to a mail needs of it, from the server.
pub async fn answering(app: &AppHandle, at: &AtServer) -> Step<Answering> {
    let account = {
        let state = app.state::<AppState>();
        let conn = state.conn().map_err(|_| MailError::StoreChanged)?;
        let account = store::account(&conn, &at.source_id).ok().flatten();
        account.ok_or(MailError::Gone)?
    };
    if account.refused {
        return Err(MailError::SignedOut);
    }
    match (account.provider, &at.remote_id) {
        (Provider::Gmail, Some(id)) => gmail_client(&account).answering(id).await,
        (Provider::Outlook, Some(id)) => outlook_client(&account).answering(id).await,
        (Provider::Gmail | Provider::Outlook, None) => Err(MailError::Gone),
        (Provider::Icloud | Provider::Server, _) => {
            let mut client = signed_in(&account).await?;
            let found = from_folder(&mut client, at).await?;
            client.logout().await;
            Ok(found)
        }
    }
}

async fn from_folder<W: Wire>(client: &mut Client<W>, at: &AtServer) -> Step<Answering> {
    // In another life of the folder the number is another mail's.
    if Some(client.examine(&at.path).await?) != at.uid_validity {
        return Err(MailError::Gone);
    }
    client.answering(at.uid).await?.ok_or(MailError::Gone)
}

/// Turn sending on for an iCloud account: its password allows it from the start, so this only asks Apple's
/// server whether it does. Gmail's and Outlook's take a new sign-in (`commands::mail_google`,
/// `commands::mail_outlook`).
pub async fn turn_on_for_icloud(app: &AppHandle, source_id: &str) -> Result<()> {
    let state = app.state::<AppState>();
    let epoch = state.store_epoch();
    let account = store::account(&*state.conn()?, source_id)?
        .filter(|a| a.provider == Provider::Icloud)
        .ok_or_else(|| Error::Other("This mail account isn't in PM any more.".into()))?;
    let password = password_of(&account)?;
    smtp::lets_in(&apples(), &account.sign_in.address, &password)
        .await
        .map_err(MailError::from)?;
    let conn = state.conn()?;
    state.check_same_vault(epoch)?;
    store::let_send(&conn, source_id, true)
}

fn apples() -> server::Place {
    server::Place {
        host: smtp::HOST.into(),
        port: smtp::PORT,
    }
}

/// Turn sending on for a mailbox on a server the person named, by the server for sending they were shown and
/// pressed on (`typed`). The mailbox's password goes there, so it is saved as given for that server too.
pub async fn turn_on_for_server(app: &AppHandle, source_id: &str, typed: &str) -> Result<()> {
    let state = app.state::<AppState>();
    let epoch = state.store_epoch();
    let find = || -> Result<Account> {
        let found = store::account(&*state.conn()?, source_id)?;
        found
            .filter(|a| a.provider == Provider::Server)
            .ok_or_else(|| Error::Other("This mail account isn't in PM any more.".into()))
    };
    let account = find()?;
    let password = server::password_of(&account)?;
    let by = server::opens_to_send(&account, typed, &password).await?;
    // Under the key's refresh lock to the end, so that no Remove and no new password lands in between.
    let _refresh = oauth_loopback::refresh_lock(&server::password_key(&account.owner)).await;
    state.check_same_vault(epoch)?;
    let now = find()?;
    if !now.sign_in.same_mailbox(&account.sign_in) {
        return Err(Error::Other(
            "This mail account isn't in PM any more.".into(),
        ));
    }
    server::let_send_by(&now, &by, &password)?;
    let conn = state.conn()?;
    state.check_same_vault(epoch)?;
    store::let_send_by(&conn, source_id, &by)
}

fn password_of(account: &Account) -> Step<crate::secret::Secret> {
    icloud_accounts::read_password(&account.owner)
        .map_err(|_| MailError::Failed("PM couldn't read the app-specific password."))?
        .ok_or(MailError::SignedOut)
}

/// Send the mails that were to go out by now, and those that waited for the account that was just `reached`.
/// Needs no page, and called twice at once it sends each only once.
pub async fn send_due(app: &AppHandle, reached: Option<&str>) {
    let state = app.state::<AppState>();
    let _one_at_a_time = state.mail.going.lock().await;
    let (epoch, due) = {
        let Ok(conn) = state.conn() else { return };
        let epoch = state.store_epoch();
        let due = outbox::due(&conn, reached, Utc::now()).unwrap_or_default();
        let can_go = |id: &i64| {
            let of = outbox::draft(&conn, *id)
                .map(|d| d.source_id)
                .unwrap_or_default();
            // The next pass that gets through sends it.
            reached == Some(of.as_str()) || !state.mail.is_offline(&of, epoch)
        };
        let due: Vec<i64> = due.into_iter().filter(can_go).collect();
        (epoch, due)
    };
    for id in due {
        if send_held(app, epoch, id).await.is_err() {
            return;
        }
    }
}

/// Send mails that wait, by the person's press on them: what goes is what they saw when they had it wait.
pub async fn send_these(app: &AppHandle, ids: &[i64]) -> Result<()> {
    let state = app.state::<AppState>();
    let epoch = state.store_epoch();
    let _one_at_a_time = state.mail.going.lock().await;
    for id in ids {
        send_held(app, epoch, *id).await?;
    }
    Ok(())
}

/// Send one that waits. What can't go as it is becomes a draft again and says why.
async fn send_held(app: &AppHandle, epoch: u64, id: i64) -> Result<()> {
    let state = app.state::<AppState>();
    let seal = {
        let conn = state.conn()?;
        state.check_same_vault(epoch)?;
        outbox::held(&conn, id)?
    };
    // Taken back a moment ago.
    let Some(seal) = seal else { return Ok(()) };
    if let Err(why) = send(app, id, &seal).await {
        let conn = state.conn()?;
        state.check_same_vault(epoch)?;
        outbox::not_as_it_was(&conn, id, &why.to_string())?;
        drop(conn);
        announce(app);
    }
    Ok(())
}

/// Ask what the headers of an answered mail say, where that wasn't possible when the answer was begun. `false`
/// when this answer doesn't go now: it says why itself.
async fn ask_first(app: &AppHandle, epoch: u64, id: i64) -> Result<bool> {
    let state = app.state::<AppState>();
    let at = {
        let conn = state.conn()?;
        match outbox::unasked(&conn, id)? {
            None => return Ok(true),
            Some(mail) => store::mail(&conn, mail)?.and_then(|(_, at)| at),
        }
    };
    let asked = match at {
        Some(at) => answering(app, &at).await,
        None => Err(MailError::Gone),
    };
    let conn = state.conn()?;
    state.check_same_vault(epoch)?;
    let goes = match asked {
        Ok(asked) => outbox::asked_now(&conn, id, &asked)?,
        // Nobody can say any more: the sender's own address is as good as in any mail program.
        Err(MailError::Gone) => outbox::asked_now(&conn, id, &Answering::default())?,
        Err(why) => {
            outbox::not_now(&conn, id, why)?;
            false
        }
    };
    Ok(goes)
}

/// Send a draft, if what the person saw (`seen`) is what goes out.
pub async fn send(app: &AppHandle, id: i64, seen: &str) -> Result<Outcome> {
    let state = app.state::<AppState>();
    if !ask_first(app, state.store_epoch(), id).await? {
        announce(app);
        return Ok(Outcome::NotSent);
    }
    let (epoch, on_its_way, claimed) = {
        let conn = state.conn()?;
        let on_its_way = state.mail.sending(id);
        let now = Local::now().fixed_offset();
        let claimed = outbox::claim(&conn, id, seen, now)?;
        (state.store_epoch(), on_its_way, claimed)
    };
    announce(app);
    let (fate, copy) = hand_over(&claimed).await;
    let source_id = claimed.account.source_id;
    {
        let conn = state.conn()?;
        // In another vault this number is another draft's. In its own the mail is found on its way, which
        // PM then asks the person about.
        state.check_same_vault(epoch)?;
        outbox::settle(&conn, id, fate)?;
        match fate {
            Fate::No(NOT_ALLOWED | NO_LONGER_LET_IN) => store::let_send(&conn, &source_id, false)?,
            Fate::No(MailError::SignedOut) => store::mark_refused(&conn, &source_id)?,
            // The page then offers to send it later.
            Fate::No(MailError::Offline) => state.mail.went_offline(&source_id, epoch),
            _ => {}
        }
    }
    drop(on_its_way);
    announce(app);
    if !matches!(fate, Fate::No(_)) {
        // Sent has it now, or shows that it hasn't.
        super::start(app, Some(source_id));
    }
    Ok(match fate {
        Fate::Sent if copy => Outcome::Sent,
        Fate::Sent => Outcome::SentWithoutCopy,
        Fate::No(e) => {
            // Fixed words, no address.
            eprintln!("mail: a mail wasn't sent: {}", e.words());
            Outcome::NotSent
        }
        Fate::Unsure => {
            eprintln!("mail: nobody said whether a mail was sent");
            Outcome::Unsure
        }
    })
}

/// Hand a mail to its account's server, and say whether Sent has a copy.
async fn hand_over(claimed: &Claimed) -> (Fate, bool) {
    let Claimed {
        account,
        letter,
        thread,
    } = claimed;
    match account.provider {
        Provider::Gmail => {
            let mail = letter.written(true);
            let mut client = gmail_client(account);
            (client.send(&mail, thread.as_deref()).await, true)
        }
        Provider::Outlook => {
            let mail = letter.written(true);
            (outlook_client(account).send(&mail).await, true)
        }
        Provider::Icloud | Provider::Server => {
            let (at, name, password) = match by_smtp(account) {
                Ok(way) => way,
                Err(e) => return (Fate::No(e), false),
            };
            let to: Vec<String> = letter.everybody().map(|p| p.address.clone()).collect();
            let (from, mail) = (&account.sign_in.address, letter.written(false));
            let fate = match smtp::send(&at, name, &password, from, &to, &mail).await {
                Fate::No(MailError::SignedOut) if account.provider == Provider::Server => {
                    Fate::No(NO_LONGER_LET_IN)
                }
                fate => fate,
            };
            if fate == Fate::Sent && server::keeps_its_own_copy(&at) {
                tokio::time::sleep(OWN_COPY_WAIT).await;
            }
            let copy = fate == Fate::Sent && copy_in_sent(account, letter).await.is_ok();
            (fate, copy)
        }
    }
}

/// The server PM hands an account's mail to, and what lets PM in there.
fn by_smtp(account: &Account) -> Step<(server::Place, &str, crate::secret::Secret)> {
    match account.provider {
        Provider::Server => {
            let (at, password) = server::to_send(account)?.ok_or(NOT_ALLOWED)?;
            Ok((at, &account.sign_in.login, password))
        }
        _ => Ok((apples(), &account.sign_in.address, password_of(account)?)),
    }
}

/// These servers only pass mail on: the copy in Sent is the sender's own to make.
async fn copy_in_sent(account: &Account, letter: &Letter) -> Step<()> {
    let mut client = signed_in(account).await?;
    keep(&mut client, &account.source_id, letter).await?;
    client.logout().await;
    Ok(())
}

async fn keep<W: Wire>(client: &mut Client<W>, source_id: &str, letter: &Letter) -> Step<()> {
    let listed = client.folders().await?;
    let sent = store::folder_for(source_id, &listed, Role::Sent).ok_or(MailError::Gone)?;
    let mail = letter.written(true);
    client.keep_sent(&sent, &letter.message_id, &mail).await
}

#[cfg(test)]
#[path = "send_tests.rs"]
mod tests;
