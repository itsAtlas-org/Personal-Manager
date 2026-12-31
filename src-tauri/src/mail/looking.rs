// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

//! Looking for bookings in the person's mail, when they press the button for it and at no other time.
//!
//! PM keeps a mail's words and not its page, and a booking is in the page. So the pages of the mails that look
//! like one by their subject (`store/bookings.rs`) are asked of the mailbox, a few for each call, with nothing
//! but reading, as when a mail is opened. The page is read (`bookings.rs`) and dropped.
//!
//! What was found is in memory while PM is unlocked, and nowhere else. It is the person's own list to tick
//! from; `commands/mail_bookings.rs` says who gets what they ticked.

use std::collections::{HashMap, HashSet};
use std::sync::{Arc, Mutex};
use std::time::{Duration, Instant};

use tauri::{AppHandle, Manager};

use super::bookings::{self, Reservation};
use super::imap::{Line, MailError, DIDNT_UNDERSTAND};
use super::store::{self, Account, Provider, ToLook};
use super::{outlook, shown};
use crate::error::{Error, Result};
use crate::AppState;

type Answer<T> = std::result::Result<T, MailError>;

/// How many mails one call looks into: some seconds' worth, so that the page can say how far it is and stop.
const AT_ONCE: usize = 15;

/// How long the list of them is good for. To make it PM goes through every subject it has, which is too much
/// to do again for each few mails of one look.
const LIST_FOR: Duration = Duration::from_secs(60);

/// A booking with the mail it was in.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Booked {
    /// PM's name for it, which means nothing outside of this list.
    pub id: String,
    /// The account's row.
    pub source_id: String,
    pub said: Reservation,
    received_at: String,
}

/// What was found since PM was unlocked, and in which mails PM looked for it.
#[derive(Default)]
pub struct Kept(Mutex<Held>);

#[derive(Default)]
struct Held {
    epoch: u64,
    /// The mails to look into, and when a look last went through them.
    all: Option<(Instant, Arc<Vec<ToLook>>)>,
    looked: HashSet<i64>,
    found: Vec<Booked>,
}

impl Held {
    /// The list, while it is young. A look that goes on keeps it so.
    fn list(&mut self, now: Instant) -> Option<Arc<Vec<ToLook>>> {
        let (when, all) = self.all.as_mut()?;
        if now.duration_since(*when) > LIST_FOR {
            return None;
        }
        *when = now;
        Some(all.clone())
    }
}

impl Kept {
    /// What is held of the store in this life, after `change` had its way with it.
    fn with<T>(&self, epoch: u64, change: impl FnOnce(&mut Held) -> T) -> T {
        let mut held = self.0.lock().unwrap_or_else(|e| e.into_inner());
        if held.epoch != epoch {
            *held = Held {
                epoch,
                ..Held::default()
            };
        }
        change(&mut held)
    }

    pub fn forget(&self) {
        self.with(0, |held| *held = Held::default());
    }

    /// The bookings as they stand now.
    pub fn found(&self, epoch: u64) -> Vec<Booked> {
        self.with(epoch, |held| standing(&held.found))
    }
}

/// Which booking it is, whatever a later mail says of its hours: the flight of that number under that
/// reference, or the stay under that one.
fn which(said: &Reservation) -> String {
    let Reservation {
        kind,
        number,
        reference,
        from,
        start,
        end,
        hotel,
        ..
    } = said;
    let of = |stop: &bookings::Stop| stop.code.clone().unwrap_or_else(|| stop.name.clone());
    let place = format!("{}>{}|{hotel}", of(start), of(end));
    match (reference, number) {
        (Some(reference), number) => format!("{kind:?}|{reference}|{number:?}|{place}"),
        (None, Some(number)) => format!("{kind:?}|{number}|{}", from.day),
        (None, None) => format!("{kind:?}|{}|{:?}|{place}", from.day, from.time),
    }
}

/// One line for each booking: a second mail on the same one counts only when it is the newer, and one that a
/// newer mail calls off is gone. Two of the same in one mail are two. The latest journey first.
fn standing(found: &[Booked]) -> Vec<Booked> {
    let mut all: Vec<&Booked> = found.iter().collect();
    // Within a mail they stay in its order, since the sort is stable.
    all.sort_by(|a, b| b.received_at.cmp(&a.received_at));
    let mut from_mail: HashMap<String, &str> = HashMap::new();
    let mut standing: Vec<Booked> = all
        .into_iter()
        .filter(|one| {
            let mail = one.id.split('.').next().unwrap_or_default();
            *from_mail.entry(which(&one.said)).or_insert(mail) == mail && !one.said.cancelled
        })
        .cloned()
        .collect();
    standing.sort_by(|a, b| b.said.from.cmp(&a.said.from));
    standing
}

/// How far a look is.
pub struct Look {
    /// How many mails PM looked into, and how many there are that look like a booking.
    pub looked: usize,
    pub of: usize,
    /// The accounts that didn't answer, by their rows, and why.
    pub stopped: Vec<(String, MailError)>,
}

/// Look into the next few mails, of every account but those of `without`, which didn't answer before.
pub async fn look(app: &AppHandle, without: &[String]) -> Result<Look> {
    let app = app.clone();
    let (epoch, accounts, all) = {
        let app = app.clone();
        tauri::async_runtime::spawn_blocking(move || to_look(&app))
            .await
            .map_err(|e| Error::Other(e.to_string()))??
    };
    let all: Vec<&ToLook> = all
        .iter()
        .filter(|m| !without.contains(&m.source_id))
        .collect();
    let state = app.state::<AppState>();
    let next: Vec<&ToLook> = state.mail.booked.with(epoch, |held| {
        let is_new = |m: &&ToLook| !held.looked.contains(&m.id);
        all.iter().copied().filter(is_new).take(AT_ONCE).collect()
    });
    let mut stopped = Vec::new();
    for account in &accounts {
        let of_it: Vec<&ToLook> = next
            .iter()
            .filter(|m| m.source_id == account.source_id)
            .copied()
            .collect();
        if of_it.is_empty() {
            continue;
        }
        let mut read = Vec::new();
        let end = pages(account, &of_it, &mut read).await;
        // The store may have been closed while the server answered: what is another store's isn't held.
        let _guard = state.conn()?;
        if state.store_epoch() != epoch {
            return Err(MailError::StoreChanged.into());
        }
        state.mail.booked.with(epoch, |held| {
            for (mail, markup) in read {
                keep(held, mail, markup.as_deref());
            }
        });
        if let Err(why) = end {
            stopped.push((account.source_id.clone(), why));
        }
    }
    let looked = state.mail.booked.with(epoch, |held| {
        all.iter().filter(|m| held.looked.contains(&m.id)).count()
    });
    Ok(Look {
        looked,
        of: all.len(),
        stopped,
    })
}

/// The store's life, the accounts, and the mails that look like a booking.
fn to_look(app: &AppHandle) -> Result<(u64, Vec<Account>, Arc<Vec<ToLook>>)> {
    let state = app.state::<AppState>();
    let conn = state.conn()?;
    let epoch = state.store_epoch();
    let known = state
        .mail
        .booked
        .with(epoch, |held| held.list(Instant::now()));
    let all = match known {
        Some(all) => all,
        None => {
            let all = Arc::new(store::maybe_bookings(&conn)?);
            state.mail.booked.with(epoch, |held| {
                held.all = Some((Instant::now(), all.clone()));
            });
            all
        }
    };
    Ok((epoch, store::accounts(&conn)?, all))
}

fn keep(held: &mut Held, mail: &ToLook, markup: Option<&str>) {
    if !held.looked.insert(mail.id) {
        return;
    }
    let said = markup.map(bookings::read).unwrap_or_default();
    held.found
        .extend(said.into_iter().enumerate().map(|(n, said)| Booked {
            id: format!("{}.{n}", mail.id),
            source_id: mail.source_id.clone(),
            received_at: mail.received_at.clone(),
            said,
        }));
}

/// The mails that were read, with their pages.
type Read<'a> = Vec<(&'a ToLook, Option<String>)>;

/// So many that PM can't read, one after the other, and it is the account and not the mails.
const ODD_MOST: usize = 3;

/// The pages of some mails of one account, as far as it answers.
async fn pages<'a>(account: &Account, mails: &[&'a ToLook], read: &mut Read<'a>) -> Answer<()> {
    if account.refused {
        return Err(MailError::SignedOut);
    }
    match account.provider {
        Provider::Gmail => {
            let mut client = super::gmail_client(account);
            let mut reading = Reading::new(read);
            for mail in mails {
                let id = mail.remote_id.as_deref().unwrap_or_default();
                let got = shown::gmail_markup(&mut client, id).await;
                reading.note(mail, got.map(|m| m.map(|(_, markup)| markup)))?;
            }
        }
        Provider::Outlook => {
            let client = super::outlook_client(account);
            let mut reading = Reading::new(read);
            for mail in mails {
                reading.note(mail, of_outlook(&client, mail).await)?;
            }
        }
        Provider::Icloud | Provider::Server => {
            let mut client: Line = super::signed_in(account).await?;
            let mut reading = Reading::new(read);
            let mut end = Ok(());
            for mail in mails {
                let place = (mail.path.as_str(), mail.uid_validity, mail.uid);
                let got = shown::server_markup(&mut client, place).await;
                end = reading.note(mail, got.map(|m| m.map(|(_, markup)| markup)));
                if end.is_err() {
                    break;
                }
            }
            client.logout().await;
            end?;
        }
    }
    Ok(())
}

async fn of_outlook<A: outlook::Ask>(
    client: &outlook::Client<A>,
    mail: &ToLook,
) -> Answer<Option<String>> {
    let id = mail.remote_id.as_deref().unwrap_or_default();
    let said = client.page_as_sent(id).await?;
    Ok(said.page(shown::PAGE_LIMIT).map(str::to_string))
}

/// The reading of one account.
struct Reading<'r, 'a> {
    read: &'r mut Read<'a>,
    /// How many of the last ones PM couldn't read.
    odd: usize,
}

impl<'r, 'a> Reading<'r, 'a> {
    fn new(read: &'r mut Read<'a>) -> Self {
        Reading { read, odd: 0 }
    }

    /// Note what came of one mail. One that is gone, or that PM can't read, has no booking for the list. An
    /// account that doesn't answer isn't asked for the rest, which are looked into the next time.
    fn note(&mut self, mail: &'a ToLook, got: Answer<Option<String>>) -> Answer<()> {
        let (markup, odd) = match got {
            Ok(markup) => (markup, 0),
            Err(MailError::Gone) => (None, 0),
            Err(why) if matches!(why, MailError::Odd(_)) || why == DIDNT_UNDERSTAND => {
                if self.odd + 1 == ODD_MOST {
                    self.read.truncate(self.read.len() - self.odd);
                    return Err(why);
                }
                (None, self.odd + 1)
            }
            Err(why) => return Err(why),
        };
        self.odd = odd;
        self.read.push((mail, markup));
        Ok(())
    }
}

#[cfg(test)]
#[path = "looking_tests.rs"]
mod tests;
