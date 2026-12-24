// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

//! PM's own DAV client, for Apple (iCloud) Contacts: the transport and hop loop ([`client`]), the XML of
//! WebDAV and CardDAV ([`xml`]), hrefs and the host rule ([`href`]), finding the address books
//! ([`discover`]) and reading the cards a listing named ([`items`]).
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
pub mod xml;

pub use client::{Auth, Client, DavError};
