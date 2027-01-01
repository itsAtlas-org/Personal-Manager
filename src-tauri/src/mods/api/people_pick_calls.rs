// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

//! The person's own pick of people (API 1.20): `ui.pickPeople` and the event `people.picked`, for a mod that helps them
//! remember who somebody is before they meet.
//!
//! **A mod reads no address book for this.** By the same rule as `ui.pickBookings` ([`super::booking_calls`]) it asks PM
//! for the list, for an event of `calendar.agenda` or for none, and learns only that the list opened. Who is at that
//! event, and what PM knows of them, the person sees and the mod isn't told.
//!
//! **What a person tells**: a name, and each thing that was ticked of them (INVARIANTS.md I-40 says which there can be).
//! Nothing here looks anybody up: the commands that may name the address book hand the words over
//! (`commands/mod_people.rs`), and this file only passes them to the one frame that asked.

use serde::{Deserialize, Serialize};
use serde_json::{json, Value};

use super::calendar_calls::{TIME_MAX_CHARS, UID_MAX_CHARS};
use super::events::{emit_with, Emitted, PEOPLE_PICKED};
use super::handlers::parse_object;
use super::limits::MAX_EVENT_BYTES;
use super::{Host, ModError, PageAction, Reply};
use crate::mods::runtime::Audience;

/// The most one press hands over. PM's list holds to it too (`PEOPLE_MAX` in `modPageHooks.ts`; a test holds them
/// equal).
pub const PEOPLE_MAX: usize = 60;
/// A message is full from this size on. One more person, however much PM knows of them, still fits.
const FULL_BYTES: usize = MAX_EVENT_BYTES / 4;

#[derive(Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
struct Event {
    uid: String,
    start: String,
}

#[derive(Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
struct PickArgs {
    #[serde(default)]
    event: Option<Event>,
}

/// `ui.pickPeople({event?: {uid, start}})`: PM's own list of the people at that event, and of the address book.
pub(super) fn pick(args: &Value) -> Result<Reply, ModError> {
    let wanted: PickArgs = parse_object(args)?;
    if let Some(event) = &wanted.event {
        let within = |text: &str, most: usize| !text.is_empty() && text.chars().nth(most).is_none();
        if !within(&event.uid, UID_MAX_CHARS) || !within(&event.start, TIME_MAX_CHARS) {
            return Err(ModError::bad_args(
                "An event is named by its uid and its start, as calendar.agenda gives them.",
            ));
        }
    }
    Ok(Reply::Page {
        action: PageAction::UiPickPeople,
        args: json!(wanted),
    })
}

/// One thing that was ticked.
#[derive(Serialize)]
pub struct ToldFact {
    pub kind: &'static str,
    pub label: String,
    pub value: String,
    pub title: Option<String>,
    pub on: Option<String>,
}

/// Somebody who was ticked. Without a key it is a guest who isn't in the address book.
#[derive(Serialize)]
pub struct ToldPerson {
    pub key: Option<String>,
    pub name: String,
    pub facts: Vec<ToldFact>,
}

/// The person pressed the button in PM's list: tell the frame of `session`, if its mod may still hear it.
pub fn hand_people<H: Host>(host: &H, session: &str, people: &[ToldPerson]) -> Emitted {
    if !(1..=PEOPLE_MAX).contains(&people.len()) {
        return Emitted::default();
    }
    emit_with(
        host,
        PEOPLE_PICKED,
        &Audience::Session(session.to_owned()),
        |_| {
            let mut messages: Vec<Vec<Value>> = vec![Vec::new()];
            let mut bytes = 0;
            for person in people.iter().map(|p| json!(p)) {
                if bytes >= FULL_BYTES {
                    messages.push(Vec::new());
                    bytes = 0;
                }
                bytes += person.to_string().len();
                messages.last_mut().expect("there is one").push(person);
            }
            let all = messages.len();
            Ok(messages
                .into_iter()
                .enumerate()
                .map(|(n, some)| json!({ "people": some, "last": n + 1 == all }))
                .collect())
        },
    )
}
