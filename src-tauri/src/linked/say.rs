// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

//! What two devices say to each other.
//!
//! Every message goes the same way and in order, so that an answer is heard before what was done after it.
//! A device that is older doesn't know all kinds and fields: each says in [`Hello`] which it takes, and gets
//! nothing else. When that list grows, what was left out is sent then.

use std::collections::BTreeMap;

use serde::{Deserialize, Serialize};
use serde_json::{json, Value};

use super::health::{Have, TheMonth, Want};
use super::voice::TheVoice;

/// Goes up when an older device can no longer follow.
pub(super) const VERSION: u32 = 1;
/// A part of a round is closed once it has this many bytes. One thing can be larger.
pub(super) const PART: usize = 512 * 1024;

#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
#[serde(tag = "say", rename_all = "snake_case")]
pub(super) enum Say {
    Hello(Hello),
    Part(Part),
    Took(Took),
    Have(Have),
    Want(Want),
    Month(TheMonth),
    /// Whether the speaker wants to know the same voice as the other device.
    SharesVoice {
        on: bool,
    },
    /// What it knows of the person's voice. Only to a device that wants it.
    Voice(TheVoice),
    /// The person ended the link on the speaker's device. With `give_back`, the other one deletes what the two
    /// had in common ([`super::leave`]) and says so.
    Bye {
        #[serde(default)]
        give_back: bool,
    },
    GaveBack,
    /// Another device was linked with the speaker, by this name.
    Joined {
        name: String,
    },
    /// The person will be told of it.
    Heard {
        name: String,
    },
    /// Something a newer device says. Nobody answers it.
    #[serde(other)]
    Unknown,
}

/// The first word on every new connection.
#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
pub(super) struct Hello {
    pub version: u32,
    /// The speaker's store among the person's devices.
    pub device: String,
    /// What the person calls it.
    pub name: String,
    /// The kinds the speaker takes, and their fields.
    pub takes: BTreeMap<String, Vec<String>>,
    /// The last turn that the speaker has of the store `had_of`, for each kind.
    pub had_of: Option<String>,
    pub had: BTreeMap<String, i64>,
    /// What the speaker asked for and didn't get yet.
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub again: Vec<Again>,
}

/// A piece of what changed since the other side last answered. The next round comes after the answer.
#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
pub(super) struct Part {
    pub round: u64,
    /// Kinds of which the other side gets everything, so that there was nothing both could have known.
    pub first: Vec<String>,
    pub things: Vec<Thing>,
    /// In the last part: how far it goes.
    pub upto: Option<Upto>,
}

#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
pub(super) struct Upto {
    pub turn: i64,
    pub kinds: Vec<String>,
}

/// The answer to a whole round: it is in the store.
#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
pub(super) struct Took {
    pub round: u64,
    pub upto: Upto,
    /// Things of which the speaker needs all.
    pub again: Vec<Again>,
}

#[derive(Clone, Debug, PartialEq, Eq, PartialOrd, Ord, Serialize, Deserialize)]
pub(super) struct Again {
    pub kind: String,
    pub uid: String,
    /// When the speaker had deleted it: it lives on only as something later.
    pub than: String,
}

#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
pub(super) struct Thing {
    pub kind: String,
    pub uid: String,
    /// When it was made, brought back or deleted.
    pub at: String,
    #[serde(default, skip_serializing_if = "is_false")]
    pub gone: bool,
    /// All its fields are here, and not only those that changed.
    #[serde(default, skip_serializing_if = "is_false")]
    pub whole: bool,
    #[serde(default, skip_serializing_if = "BTreeMap::is_empty")]
    pub fields: BTreeMap<String, Field>,
    /// Other ids it had: made on two devices under one name, it became one thing.
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub also: Vec<String>,
    /// What is said once, when it is made.
    #[serde(default, skip_serializing_if = "BTreeMap::is_empty")]
    pub once: BTreeMap<String, Value>,
}

impl Thing {
    /// Its last change.
    pub fn latest(&self) -> &str {
        let fields = self.fields.values().map(|f| f.at.as_str()).max();
        fields.unwrap_or_default().max(&self.at)
    }
}

#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
pub(super) struct Field {
    pub at: String,
    /// A card's property can be missing, which is not the same as nothing (`null`).
    #[serde(
        default,
        skip_serializing_if = "Option::is_none",
        deserialize_with = "there"
    )]
    pub value: Option<Value>,
}

fn is_false(x: &bool) -> bool {
    !x
}

fn there<'de, D: serde::Deserializer<'de>>(from: D) -> Result<Option<Value>, D::Error> {
    Value::deserialize(from).map(Some)
}

/// The name of another thing, in a field: its id on every device.
pub(super) fn names(uid: &str) -> Value {
    json!({ "is": uid })
}

pub(super) fn named(value: &Value) -> Option<&str> {
    value.as_object()?.get("is")?.as_str()
}

/// Whether `at` is a time as the marks have it. Times are compared as text, so no other form may come in.
pub(super) fn is_time(at: &str) -> bool {
    at.len() == 24
        && at
            .bytes()
            .zip(b"dddd-dd-ddTdd:dd:dd.dddZ")
            .all(|(b, shape)| match shape {
                b'd' => b.is_ascii_digit(),
                _ => b == *shape,
            })
}
