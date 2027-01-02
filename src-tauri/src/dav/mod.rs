// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

//! PM's own DAV client, for Apple (iCloud) Contacts and Calendar: the transport and hop loop
//! ([`client`]), the XML of WebDAV, CardDAV and CalDAV ([`xml`]), hrefs and the host rule ([`href`]),
//! finding the address books and the calendar home ([`discover`]), reading the cards and event
//! files a listing named ([`items`]) and going on without one Apple never gives ([`unread`]).
//!
//! **Three functions change anything**: [`Client::write_to_icloud`] (PUT and DELETE), which only the
//! iCloud contacts sender (`contacts_sync/icloud_io.rs`) may name, and
//! [`Client::save_to_icloud_calendar`] (the same) and [`Client::move_icloud_event`] (MOVE), which only the
//! iCloud event sender (`commands/calendar_edit/icloud_events.rs`) may. Everything else here reads (PROPFIND, REPORT and
//! GET). The write fences (`scripts/check-contacts-write-fence.mjs`,
//! `scripts/check-calendar-write-fence.mjs`) hold them, and keep this module off every model path, a mod
//! and the MCP server (INVARIANTS.md I-22, I-40, I-42). The password reaches the network in one place, the real transport in `client.rs`, and only to
//! `https://*.icloud.com:443`.

pub mod client;
pub mod discover;
pub mod href;
pub mod items;
pub mod unread;
pub mod xml;

pub use client::{Auth, Client, DavError};
