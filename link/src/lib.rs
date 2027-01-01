// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

//! A private, encrypted connection between two devices that know each other.
//!
//! Two devices pair once with an [`Invite`], then find each other again by key wherever they are.
//! A small public relay helps them meet. What they say to each other goes straight from one to the
//! other: with [`Policy::DirectOnly`], the default, nothing but the meeting itself may pass the relay,
//! and the [`valve`] holds that physically, by cutting this device's only line to the relay before the
//! first byte of content is accepted.
//!
//! This crate knows nothing about documents, mail or any other content. It takes the device's key from
//! its caller and keeps nothing on disk.

mod around;
mod frame;
mod invite;
mod key;
mod link;
mod net;
mod status;
pub mod valve;

pub use around::{around, Around};
pub use frame::{Channel, MAX_MESSAGE};
pub use invite::{Invite, InviteError};
pub use key::{DeviceKey, LinkId, PeerKey};
pub use link::{Event, Link, LinkConfig, LinkError, Peer, Stats};
pub use net::{checkup, known_relays, Checkup, Net};
pub use status::{Family, Phase, Policy, Route, Status, Why};
