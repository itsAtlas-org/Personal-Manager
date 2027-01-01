// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

//! Notion: the person's pages and databases, brought into PM as documents (issue #1728).
//!
//! One connection, with a key the person makes at Notion and gives to PM, and PM only reads with it
//! ([`api`]). What it can see is listed ([`list`]), the person ticks what they want, and each page becomes a
//! document of theirs ([`bring`], [`markdown`], [`rows`], [`files`]). Which page became which document is
//! written down in one place ([`record`]), for everything that will ever work with Notion.
//!
//! **What a connection that also writes would need** isn't here on purpose, and has its places: another kind
//! of question beside [`api::Ask`], [`record::How::InStep`] for the pages it looks after, and the edits
//! themselves through `connected_edit/` (INVARIANTS.md I-55), which keeps both sides' words.

pub mod api;
pub mod bring;
mod files;
mod id;
mod inline;
pub mod list;
mod markdown;
pub mod record;
mod rows;
pub mod run;

pub use id::PageId;
