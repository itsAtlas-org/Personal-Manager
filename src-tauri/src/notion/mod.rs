// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

//! Notion's own export file, brought into PM as documents (issue #1728).
//!
//! The person exports their pages at Notion as HTML and chooses the file here. PM asks Notion nothing and has no
//! key to it. [`archive`] finds the files, [`html`] reads a page into the blocks of [`page`], [`export`] says
//! which page lies in which, and [`bring`] makes a document of each that the person ticked ([`markdown`],
//! [`inline`], [`files`]), as the one job of [`run`].
//!
//! **Which page is which document needs no record:** a page's document is named after its id at Notion
//! ([`id::document_of`]). So links between pages are right whatever comes first, and the same file chosen again
//! brings only what isn't in PM.
//!
//! HTML, and not the Markdown Notion also exports, because only HTML has the colours, the underlining, columns,
//! toggles, callouts and what a property is.

mod archive;
mod bring;
mod export;
mod files;
mod html;
mod id;
mod inline;
mod markdown;
mod page;
pub mod run;

pub(crate) use markdown::{plain_tables, plain_words};
