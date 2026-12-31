// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

//! The bookings in the person's mail, for PM's own list of flights, trains and stays (INVARIANTS.md I-47).
//! As with every mail command, only PM's main window and the vault's owner.
//!
//! Two presses of the person's: one to look, a few mails for each call, and one to hand what they ticked to the
//! mod that asked for the list. The window names a booking by PM's own id for it, and what goes to the mod is
//! put together here, field by field: a mail's sender, subject and words aren't among them, nor that there are
//! others.

use std::collections::HashSet;

use serde::Serialize;
use tauri::{AppHandle, Manager};

use crate::calendar_bookings::{Kind, Moment};
use crate::error::Result;
use crate::mail::bookings::{Reservation, Stop};
use crate::mail::looking::{self, Booked};
use crate::mail::store::{self, Account};
use crate::mods::api::{hand_bookings, Booked as Given, BookedAbout, BookedStop};
use crate::AppState;

use super::mail::require_own_mail;

/// One line of the list.
#[derive(Debug, Serialize)]
pub struct MailBooking {
    pub id: String,
    pub kind: Kind,
    pub title: String,
    pub place: Option<String>,
    pub from: Moment,
    pub to: Moment,
    pub number: Option<String>,
    /// The person's own address the mail came to.
    pub account: String,
}

/// An account that didn't answer.
#[derive(Debug, Serialize)]
pub struct Stopped {
    /// Its row, for the next call to leave it out.
    pub source: String,
    pub account: String,
    pub why: String,
}

#[derive(Debug, Serialize)]
pub struct LookedForBookings {
    /// All that was found up to now, the latest journey first.
    pub found: Vec<MailBooking>,
    /// How many mails PM looked into, and how many there are to look into.
    pub looked: usize,
    pub of: usize,
    pub stopped: Vec<Stopped>,
    /// Whether any mail is linked at all.
    pub has_mail: bool,
}

/// Look into the next few of the mails that may hold a booking. The page asks again until all were looked
/// into, or the person has enough. `without` are the accounts that didn't answer.
#[tauri::command]
pub async fn mail_look_for_bookings(
    window: tauri::Window,
    app: AppHandle,
    without: Vec<String>,
) -> Result<LookedForBookings> {
    require_own_mail(&window, &app)?;
    let look = looking::look(&app, &without).await?;
    let accounts = store::accounts(&*app.state::<AppState>().conn()?)?;
    let account = |source: &str| {
        let found = accounts.iter().find(|a| a.source_id == source);
        found.map_or_else(String::new, |a| a.sign_in.address.clone())
    };
    Ok(LookedForBookings {
        found: found(&app, &accounts)
            .into_iter()
            .map(|b| MailBooking {
                account: account(&b.source_id),
                title: title(&b.said),
                place: place(&b.said),
                kind: b.said.kind,
                from: b.said.from,
                to: b.said.to,
                number: b.said.number,
                id: b.id,
            })
            .collect(),
        looked: look.looked,
        of: look.of,
        stopped: look
            .stopped
            .into_iter()
            .map(|(source, why)| Stopped {
                account: account(&source),
                why: why.words().into_owned(),
                source,
            })
            .collect(),
        has_mail: !accounts.is_empty(),
    })
}

/// What stands in PM's list, of the accounts that are still linked.
fn found(app: &AppHandle, accounts: &[Account]) -> Vec<Booked> {
    let state = app.state::<AppState>();
    let mut found = state.mail.booked.found(state.store_epoch());
    found.retain(|b| accounts.iter().any(|a| a.source_id == b.source_id));
    found
}

/// The person ticked these in PM's list and pressed the button: hand them to `session`'s frame, which asked for
/// it. `ids` are the calendar's and `mailed` the mail's. Answers whether it was told.
#[tauri::command]
pub async fn mail_hand_bookings(
    window: tauri::Window,
    app: AppHandle,
    session: String,
    ids: Vec<String>,
    mailed: Vec<String>,
) -> Result<bool> {
    require_own_mail(&window, &app)?;
    let ticked: HashSet<String> = mailed.into_iter().collect();
    let accounts = store::accounts(&*app.state::<AppState>().conn()?)?;
    let given: Vec<Given> = found(&app, &accounts)
        .into_iter()
        .filter(|b| ticked.contains(&b.id))
        .map(|b| given(b.said))
        .collect();
    let app = app.clone();
    tauri::async_runtime::spawn_blocking(move || {
        hand_bookings(&app, &session, &ids, &given).sent > 0
    })
    .await
    .map_err(|e| crate::error::Error::Other(e.to_string()))
}

/// "London Heathrow (LHR)".
fn stop_words(stop: &Stop) -> Option<String> {
    match (&stop.code, stop.name.as_str()) {
        (Some(code), "") => Some(code.clone()),
        (Some(code), name) if !name.contains(code.as_str()) => Some(format!("{name} ({code})")),
        (_, "") => None,
        (_, name) => Some(name.to_string()),
    }
}

fn title(said: &Reservation) -> String {
    let word = match said.kind {
        Kind::Flight => "Flight",
        Kind::Train => "Train",
        Kind::Stay if said.hotel.is_empty() => return "Stay".into(),
        Kind::Stay => return said.hotel.clone(),
    };
    let (from, to) = (stop_words(&said.start), stop_words(&said.end));
    // Nearly every booking says both. Whole sentences, which the page can say in PM's language.
    if let (Some(from), Some(to)) = (&from, &to) {
        return match (said.kind, &said.number) {
            (Kind::Train, Some(number)) => format!("Train {number} from {from} to {to}"),
            (Kind::Train, None) => format!("Train from {from} to {to}"),
            (_, Some(number)) => format!("Flight {number} from {from} to {to}"),
            (_, None) => format!("Flight from {from} to {to}"),
        };
    }
    let mut title = word.to_string();
    if let Some(number) = &said.number {
        title.push_str(&format!(" {number}"));
    }
    if let Some(from) = from {
        title.push_str(&format!(" from {from}"));
    }
    if let Some(to) = to {
        title.push_str(&format!(" to {to}"));
    }
    title
}

/// Where a stay is. A journey's places are in its title.
fn place(said: &Reservation) -> Option<String> {
    said.address.clone().or_else(|| said.town.clone())
}

fn given(said: Reservation) -> Given {
    let is_way = said.kind != Kind::Stay;
    let stop = |s: Stop| {
        is_way.then_some(BookedStop {
            name: s.name,
            code: s.code,
        })
    };
    Given {
        title: title(&said),
        place: place(&said),
        kind: said.kind,
        from: said.from,
        to: said.to,
        about: BookedAbout {
            number: said.number,
            reference: said.reference,
            start: stop(said.start),
            end: stop(said.end),
            hotel: Some(said.hotel).filter(|h| !h.is_empty()),
            town: said.town,
            country: said.country,
        },
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    /// As in `mail.rs`: the one guard first.
    #[test]
    fn every_command_is_the_main_windows_and_the_owners() {
        let source = include_str!("mail_bookings.rs");
        let shipped = source.split("#[cfg(test)]\nmod tests {").next().unwrap();
        let mut found = 0;
        for chunk in shipped.split("#[tauri::command").skip(1) {
            let body = chunk.split_once("{\n").expect("a body").1;
            let guard = "require_own_mail(&window, &app)?;";
            assert!(body.trim_start().starts_with(guard), "{chunk}");
            found += 1;
        }
        assert_eq!(found, 2);
        // Nothing of the mail itself is in reach here.
        for other in [
            "subject",
            "snippet",
            "from_address",
            "store::mail(",
            "body:",
        ] {
            assert!(
                !shipped.replace("subject and words", "").contains(other),
                "{other}"
            );
        }
    }

    fn a_flight() -> Reservation {
        let stop = |name: &str, code: &str| Stop {
            name: name.into(),
            code: Some(code.into()),
        };
        let at = |time: &str| Moment {
            day: "2026-07-01".into(),
            time: Some(time.into()),
        };
        Reservation {
            kind: Kind::Flight,
            cancelled: false,
            number: Some("XY 304".into()),
            reference: Some("QX7RTZ".into()),
            from: at("09:00"),
            to: at("14:40"),
            start: stop("London Heathrow", "LHR"),
            end: stop("Athens ATH", "ATH"),
            hotel: String::new(),
            address: None,
            town: None,
            country: None,
        }
    }

    #[test]
    fn a_line_says_which_journey_it_is() {
        let mut flight = a_flight();
        assert_eq!(
            title(&flight),
            "Flight XY 304 from London Heathrow (LHR) to Athens ATH"
        );
        flight.number = None;
        flight.start = Stop::default();
        flight.end.name = String::new();
        assert_eq!(title(&flight), "Flight to ATH");
        let stay = Reservation {
            kind: Kind::Stay,
            hotel: "The Olive Yard".into(),
            town: Some("Athens".into()),
            ..a_flight()
        };
        assert_eq!(
            (title(&stay), place(&stay)),
            ("The Olive Yard".into(), Some("Athens".into()))
        );
        assert_eq!(
            (given(stay.clone()).about.start, given(stay).about.hotel),
            (None, Some("The Olive Yard".into()))
        );
        let told = given(a_flight());
        assert_eq!(told.about.start.unwrap().code.as_deref(), Some("LHR"));
        assert_eq!(
            (told.about.hotel, told.about.reference.as_deref()),
            (None, Some("QX7RTZ"))
        );
    }
}
