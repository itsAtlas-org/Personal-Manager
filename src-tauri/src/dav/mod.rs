// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

//! PM's own DAV client, for Apple (iCloud) Contacts and Calendar: the transport and hop loop
//! ([`client`]), the XML of WebDAV, CardDAV and CalDAV ([`xml`]), hrefs and the host rule ([`href`]),
//! finding the address books and the calendar home ([`discover`]), reading the cards and event
//! files a listing named ([`items`]) and going on without one Apple never gives ([`unread`]).
//!
//! **Reads only.** PROPFIND, REPORT and GET; sending a change to iCloud arrives later as a separately
//! named function that only the iCloud contacts sender may call, and the contacts write fence
//! (`scripts/check-contacts-write-fence.mjs`) keeps this module off every model path, a mod and the
//! MCP server (INVARIANTS.md I-40, I-42). The password reaches the network in one place, the real
//! transport in `client.rs`, and only to `https://*.icloud.com:443`.

pub mod client;
pub mod discover;
pub mod href;
pub mod items;
pub mod unread;
pub mod xml;

pub use client::{Auth, Client, DavError};
