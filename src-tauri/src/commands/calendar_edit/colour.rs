// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

//! Another colour for a calendar that isn't Google's ([`super::manage`] has Google's). An Outlook or iCloud
//! calendar gets it at its service, where it is the account's own and changes nothing for anybody else, and
//! PM then shows what the service says it has. A subscription has no account behind it: its colour is only
//! PM's.

use std::future::Future;

use serde_json::{json, Value};

use super::icloud_events::IcloudWire;
use super::manage::{came, told, Came, GONE, NO_COLOUR, UNREADABLE};
use super::outlook_io::{done, Graph, OutlookWire};
use super::service::AccountWire;
use super::{refused_here, Host, Sent};
use crate::calendar;
use crate::calendar_colours;
use crate::dav::client::Transport;
use crate::error::Result;

/// The service did as asked and shows another colour all the same.
const NOT_TAKEN: &str =
    "Google kept another colour for this calendar. Change it in Google Calendar.";
/// Nobody can tell whether it was changed.
pub(super) const NOT_KNOWN: &str =
    "PM lost touch with Google and doesn't know if the colour was changed. \
                                    The next sync shows it.";

/// What a service can do with a calendar's colour.
pub(super) trait Coloured: Sync {
    /// The colour as this service is told it, or `None` for one it doesn't have.
    fn word(&self, colour: &str) -> Option<String>;
    fn set_colour(&self, calendar: &str, word: &str) -> impl Future<Output = Sent> + Send;
    /// The colour it has now ([`now`] makes the answer).
    fn colour(&self, calendar: &str) -> impl Future<Output = Sent> + Send;
}

/// A calendar's colour in the service's word for it, and as PM shows it.
pub(super) fn now(word: Option<&str>, shown: Option<String>) -> Sent {
    done(json!({ "word": word, "shown": shown }), None)
}

impl<G: Graph> Coloured for OutlookWire<G> {
    fn word(&self, colour: &str) -> Option<String> {
        let known = calendar_colours::OUTLOOK.iter().any(|(n, _)| *n == colour);
        known.then(|| colour.to_string())
    }

    async fn set_colour(&self, calendar: &str, word: &str) -> Sent {
        self.put_colour(calendar, word).await
    }

    async fn colour(&self, calendar: &str) -> Sent {
        self.get_colour(calendar).await
    }
}

impl<H: Host, T: Transport> Coloured for IcloudWire<'_, H, T> {
    fn word(&self, colour: &str) -> Option<String> {
        calendar_colours::hex(colour)
    }

    async fn set_colour(&self, calendar: &str, word: &str) -> Sent {
        self.put_colour(calendar, word).await
    }

    async fn colour(&self, calendar: &str) -> Sent {
        self.get_colour(calendar).await
    }
}

impl Coloured for AccountWire<'_> {
    fn word(&self, colour: &str) -> Option<String> {
        match self {
            AccountWire::Google(_) => None,
            AccountWire::Outlook(wire) => wire.word(colour),
            AccountWire::Icloud(wire) => wire.word(colour),
        }
    }

    async fn set_colour(&self, calendar: &str, word: &str) -> Sent {
        match self {
            AccountWire::Google(_) => refused_here(),
            AccountWire::Outlook(wire) => wire.set_colour(calendar, word).await,
            AccountWire::Icloud(wire) => wire.set_colour(calendar, word).await,
        }
    }

    async fn colour(&self, calendar: &str) -> Sent {
        match self {
            AccountWire::Google(_) => refused_here(),
            AccountWire::Outlook(wire) => wire.colour(calendar).await,
            AccountWire::Icloud(wire) => wire.colour(calendar).await,
        }
    }
}

/// Read the colour the service has for PM's calendar `id` and show that. Comes back in the service's word.
pub(super) async fn look<W: Coloured, H: Host>(
    wire: &W,
    host: &H,
    id: &str,
    remote: &str,
) -> Result<Option<String>> {
    let is = match came(wire.colour(remote).await)? {
        Came::Done(is) => is,
        Came::Unsure => return told(UNREADABLE),
        Came::Gone => return told(GONE),
    };
    let text = |key: &str| is.get(key).and_then(Value::as_str);
    host.with_conn(|conn| calendar::set_calendar_color(conn, id, text("shown")))?;
    Ok(text("word").map(str::to_string))
}

/// Give PM's calendar `id` another colour at its service.
pub(super) async fn change<W: Coloured, H: Host>(
    wire: &W,
    host: &H,
    id: &str,
    remote: &str,
    colour: &str,
) -> Result<()> {
    let Some(word) = wire.word(colour) else {
        return told(NO_COLOUR);
    };
    let sure = match came(wire.set_colour(remote, &word).await)? {
        Came::Done(_) => true,
        Came::Unsure => false,
        Came::Gone => return told(GONE),
    };
    match (look(wire, host, id, remote).await, sure) {
        (Ok(is), _) if is.as_deref() == Some(word.as_str()) => Ok(()),
        (Ok(_), true) => told(NOT_TAKEN),
        (Ok(_), false) => told(super::manage::NOT_MADE),
        // Made, whether or not PM could read it back: the next sync does.
        (Err(_), true) => Ok(()),
        (Err(_), false) => told(NOT_KNOWN),
    }
}

/// The colour of a subscription, which only PM has.
pub(super) fn keep<H: Host>(host: &H, id: &str, colour: &str) -> Result<()> {
    let Some(colour) = calendar_colours::hex(colour) else {
        return told(NO_COLOUR);
    };
    host.with_conn(|conn| calendar::set_calendar_color(conn, id, Some(&colour)))
}
