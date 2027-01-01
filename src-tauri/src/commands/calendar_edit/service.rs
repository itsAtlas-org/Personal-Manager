// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

//! Which service an account's calendars are at, and what differs by it for the write commands: whose
//! switch says editing is on, where a request goes, the zones an event may be saved in, and the name
//! the user reads. Everything else about a change is the same code for every service.

use std::time::Duration;

use chrono_tz::Tz;
use rusqlite::Connection;
use tauri::AppHandle;

use super::file_import::FileBroughtIn;
use super::icloud_events::IcloudWire;
use super::outlook_io::{Account, OutlookWire};
use super::{GoogleWire, Sent, Wire, MEET_NOT_OFFERED, MEET_NOT_OFFERED_CREATE};
use crate::calendar::CalendarFacts;
use crate::calendar_editing::{self, Choice, EditingStatus};
use crate::calendar_write::dto::{
    DeleteStart, EditLoad, EventPatchDraft, NewEventDraft, Notify, ScopeRow, SeriesChoices,
    TimeDraft, WriteOutcome,
};
use crate::calendar_write::outlook::event::{settled_zone, Reader};
use crate::calendar_write::plan::RequestPlan;
use crate::dav::client::ReqwestTransport;
use crate::error::{Error, Result};
use crate::outlook_calendar::whose_copy;
use crate::{google, icloud_editing, outlook_editing};

/// An account's service, with what reading it takes.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub(super) enum Service {
    Google,
    /// `here`: this computer's zone, which one of the many a Windows zone name covers is meant.
    Outlook {
        here: Tz,
    },
    /// `here`: this computer's zone, which a time with no zone is read in.
    Icloud {
        here: Tz,
    },
}

impl Service {
    /// The user's stored choice for the account, from its own service's switches.
    pub fn choice(self, conn: &Connection, email: &str) -> Result<Option<Choice>> {
        match self {
            Service::Google => calendar_editing::choice(conn, email),
            Service::Outlook { .. } => outlook_editing::choice(conn, email),
            Service::Icloud { .. } => icloud_editing::choice(conn, email),
        }
    }

    /// The account's editing status: its stored choice and its calendar token's scope (a keychain
    /// read, so called with no DB lock held).
    pub fn editing(self, choice: Option<Choice>, token_key: &str) -> EditingStatus {
        match self {
            Service::Google => {
                let scope = choice
                    .and_then(|_| google::token_scope(token_key).ok())
                    .flatten();
                calendar_editing::status(choice, scope.as_deref())
            }
            Service::Outlook { .. } => outlook_editing::status_of(choice, token_key),
            Service::Icloud { .. } => icloud_editing::status(choice),
        }
    }

    pub fn wire<'a>(
        self,
        app: &'a AppHandle,
        email: &str,
        facts: &CalendarFacts,
        token_key: &str,
    ) -> AccountWire<'a> {
        match self {
            Service::Google => AccountWire::Google(token_key.to_string()),
            Service::Outlook { here } => AccountWire::Outlook(OutlookWire::new(
                Account(token_key.to_string()),
                Reader {
                    me: whose_copy(email, facts).to_string(),
                    here,
                },
            )),
            Service::Icloud { here } => {
                AccountWire::Icloud(IcloudWire::signed_in(app, email, here))
            }
        }
    }

    /// The user's Send or Don't send, where the service leaves it to them. Outlook emails the guests
    /// whatever PM asks, so "don't" is no answer there: the user is asked again, and may cancel.
    pub fn answer(self, notify: Option<Notify>) -> Option<Notify> {
        match self {
            Service::Google | Service::Icloud { .. } => notify,
            Service::Outlook { .. } => notify.filter(|n| *n != Notify::None),
        }
    }

    /// `zone` as the service will hand it back. Outlook keeps only Windows' zones, of which there are
    /// far fewer: saved under one it keeps, a time reads the same afterwards.
    pub fn zone(self, zone: &str) -> String {
        match self {
            Service::Google | Service::Icloud { .. } => zone.to_string(),
            Service::Outlook { here } => settled_zone(zone, here),
        }
    }

    fn settle(self, time: &mut TimeDraft) {
        if let TimeDraft::Timed {
            start_zone,
            end_zone,
            ..
        } = time
        {
            *start_zone = self.zone(start_zone);
            *end_zone = self.zone(end_zone);
        }
    }

    pub fn settle_patch(self, draft: &mut EventPatchDraft) {
        if let Some(time) = &mut draft.time {
            self.settle(time);
        }
    }

    pub fn settle_new(self, draft: &mut NewEventDraft) {
        self.settle(&mut draft.time);
    }

    /// What a command answers, in words that name the service it's about. The rules every service
    /// shares are worded for Google Calendar.
    pub fn say<T: Worded>(self, mut answer: T) -> T {
        match self {
            Service::Google => {}
            Service::Outlook { .. } => answer.words(&mut |text| *text = in_outlook(text)),
            Service::Icloud { .. } => answer.words(&mut |text| *text = in_icloud(text)),
        }
        answer
    }
}

impl Service {
    /// An error of a command, in words that name the service it's about ([`Self::say`]).
    pub fn error(self, error: Error) -> Error {
        match (self, error) {
            (Service::Outlook { .. }, Error::Other(text)) => Error::Other(in_outlook(&text)),
            (Service::Icloud { .. }, Error::Other(text)) => Error::Other(in_icloud(&text)),
            (_, error) => error,
        }
    }
}

/// [`MEET_NOT_OFFERED`] and [`MEET_NOT_OFFERED_CREATE`] on an Outlook calendar.
pub(super) const TEAMS_NOT_OFFERED: &str =
    "This calendar doesn't offer Teams calls, so PM can't add a video call to it.";
pub(super) const TEAMS_NOT_OFFERED_CREATE: &str =
    "This calendar doesn't offer Teams calls, so PM didn't create the event. Turn the video call \
     off, or choose another calendar.";

/// `text` with Google's name as Outlook's.
pub(super) fn in_outlook(text: &str) -> String {
    match text {
        MEET_NOT_OFFERED => return TEAMS_NOT_OFFERED.to_string(),
        MEET_NOT_OFFERED_CREATE => return TEAMS_NOT_OFFERED_CREATE.to_string(),
        _ => {}
    }
    text.replace(
        "Connectors › Google Calendar",
        "Connectors › Outlook Calendar",
    )
    .replace("Google Calendar's Trash", "Outlook's Deleted Items")
    // What a guest may change on their own copy: an Outlook event's colour is its categories.
    .replace(
        "Your notifications, colour and busy or free",
        "Your notifications, categories and busy or free",
    )
    .replace("Google Calendar", "Outlook")
    .replace("Google", "Outlook")
}

/// `text` with Google's name as iCloud's.
pub(super) fn in_icloud(text: &str) -> String {
    text.replace(
        "Connectors › Google Calendar",
        "Connectors › Apple (iCloud)",
    )
    .replace("Google Calendar's Trash", "Apple's Calendar")
    .replace(
        "Your notifications, colour and busy or free",
        "Your notifications and busy or free",
    )
    .replace("Google Calendar", "iCloud")
    .replace("Google", "iCloud")
}

/// An answer that carries text for the user. Never anything an event says.
pub(super) trait Worded {
    fn words(&mut self, each: &mut dyn FnMut(&mut String));
}

impl Worded for WriteOutcome {
    fn words(&mut self, each: &mut dyn FnMut(&mut String)) {
        match self {
            WriteOutcome::Failed { message } | WriteOutcome::NotMoved { message, .. } => {
                each(message)
            }
            WriteOutcome::PartialSplit {
                note: Some(note), ..
            } => each(note),
            _ => {}
        }
    }
}

impl Worded for FileBroughtIn {
    fn words(&mut self, each: &mut dyn FnMut(&mut String)) {
        let whys = self.not_added.iter_mut().map(|not| &mut not.why);
        for text in self.problem.iter_mut().chain(whys) {
            each(text);
        }
    }
}

impl Worded for EditLoad {
    fn words(&mut self, each: &mut dyn FnMut(&mut String)) {
        if let EditLoad::Failed { message } = self {
            each(message);
        }
    }
}

impl Worded for DeleteStart {
    fn words(&mut self, each: &mut dyn FnMut(&mut String)) {
        if let DeleteStart::Refused { result } = self {
            result.words(each);
        }
    }
}

impl Worded for SeriesChoices {
    fn words(&mut self, each: &mut dyn FnMut(&mut String)) {
        match self {
            SeriesChoices::NotRepeating => {}
            SeriesChoices::Refused { result } => result.words(each),
            SeriesChoices::Ready {
                this,
                following,
                all,
                notice,
            } => {
                for row in [this, following, all] {
                    if let ScopeRow::Refused { message } = row {
                        each(message);
                    }
                }
                if let Some(notice) = notice {
                    each(notice);
                }
            }
        }
    }
}

/// Where an account's requests go.
pub(super) enum AccountWire<'a> {
    /// The keychain key of its calendar token.
    Google(String),
    Outlook(OutlookWire<Account>),
    Icloud(IcloudWire<'a, AppHandle, ReqwestTransport>),
}

impl Wire for AccountWire<'_> {
    async fn send(&self, plan: &RequestPlan) -> Sent {
        match self {
            AccountWire::Google(token_key) => GoogleWire(token_key).send(plan).await,
            AccountWire::Outlook(wire) => wire.send(plan).await,
            AccountWire::Icloud(wire) => wire.send(plan).await,
        }
    }

    fn wait(&self, pause: Duration) -> impl std::future::Future<Output = ()> + Send {
        tokio::time::sleep(pause)
    }
}
