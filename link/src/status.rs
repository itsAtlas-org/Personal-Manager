// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

//! What a link can say about itself, so that a page never has to show "not connected" and no reason.

use serde::{Deserialize, Serialize};

/// Which way content may go.
#[derive(Clone, Copy, Debug, Default, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum Policy {
    /// Straight from device to device, or not at all. The relay only helps the two to meet.
    #[default]
    DirectOnly,
    /// Straight when that works, otherwise through the relay, which sees nothing but encrypted bytes.
    RelayAllowed,
}

impl Policy {
    /// The stricter of two: one device that wants direct only decides for both.
    pub fn and(self, other: Policy) -> Policy {
        match (self, other) {
            (Policy::RelayAllowed, Policy::RelayAllowed) => Policy::RelayAllowed,
            _ => Policy::DirectOnly,
        }
    }
}

#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum Phase {
    /// Told to rest. Nothing is sent; a call from the other device waits for an answer.
    Paused,
    /// Looking for the other device.
    Looking,
    /// The two have met, and have no way yet that the policy allows. No content moves.
    Met,
    /// Content moves.
    Open,
    /// This link can't work until a person does something.
    Stopped,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum Route {
    Direct,
    Relay,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum Family {
    V4,
    V6,
}

/// Why content isn't moving.
#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum Why {
    /// The helper that lets the two meet can't be reached: most likely this device is offline.
    HelperUnreachable,
    /// The helper answers, the other device doesn't.
    OtherAway,
    /// Both are there, and neither router lets the other through.
    NoDirectPath,
    /// The direct path went away. Nothing was sent another way.
    DirectPathLost,
    /// The connection ended.
    Dropped,
    /// The other device paused the link.
    OtherPaused,
    /// The other device speaks a newer version of this protocol, or an older one.
    Version,
    /// The other device didn't prove that it has the invite, or is not the one this link belongs to.
    Refused,
    InviteExpired,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Deserialize)]
pub struct Status {
    pub phase: Phase,
    /// How content goes, while it does.
    pub route: Option<Route>,
    pub family: Option<Family>,
    pub why: Option<Why>,
    /// What both devices agreed on, once they have met: the stricter wish of the two.
    pub policy: Option<Policy>,
}

impl Status {
    pub(crate) fn new(phase: Phase, why: Option<Why>) -> Self {
        Self {
            phase,
            route: None,
            family: None,
            why,
            policy: None,
        }
    }
}
