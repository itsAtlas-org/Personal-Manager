// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

//! The command surface exposed to the frontend. DB access locks the shared
//! connection only for quick synchronous work — never across an `.await` — so
//! the streaming chat command stays responsive.
//!
//! Split by surface area. `lib.rs`'s `generate_handler!` still names everything as
//! `commands::<name>`, which the glob re-exports below keep resolving — including the
//! `__cmd__*` macros `#[tauri::command]` generates alongside each fn. Submodules stay
//! private so there is exactly one public path to every item.

mod adds_up;
mod app_language;
mod archivist;
mod assistant;
mod assistant_about_pm;
mod assistant_apps;
mod assistant_bundle;
mod assistant_changes;
mod assistant_focus;
mod assistant_lookup;
mod assistant_orders;
mod assistant_report;
mod backup_folder;
mod backups;
mod calendar_edit;
mod calendar_repeat;
mod calendars;
mod canon;
mod chat_access;
mod chat_documents;
mod connected_edit;
mod connectors;
mod contacts_google;
mod contacts_microsoft;
mod conversations;
mod event_people;
// `pub(crate)`: the entry gate (`gate_entry`, `gate_entry_now`) is the one rule for putting a provider
// in front of a reply, and the not-working card (`crate::offers`) asks it too.
pub(crate) mod direct_keys;
mod document_drafts;
mod document_view;
mod entry_filing;
mod everything;
mod export;
mod file_choices;
mod file_copies;
mod focus_line;
mod google_live;
mod health;
mod health_files;
mod icloud;
mod kept_edits;
mod keys;
mod linked;
mod linked_documents;
mod mail;
mod mail_bookings;
mod mail_files;
mod mail_filing;
mod mail_google;
mod mail_lookalikes;
mod mail_outlook;
mod mail_page;
mod mail_people;
mod mail_rule_words;
mod mail_rules;
mod mail_send;
mod mail_server;
mod mail_tidy;
mod mail_today;
mod mail_writing;
mod map_data;
mod meetings;
mod mod_people;
mod mood_diary;
mod mood_reminder;
mod network_export;
mod notion;
mod open_anywhere;
mod organise;
mod own_record;
mod own_voice;
mod people;
mod prefs;
mod read_at_source;
mod reader;
mod review_undo;
mod routes;
mod safety;
mod saved_links;
mod shared;
mod snapchat;
mod spend;
mod task_people;
mod tasks;
mod tracked;
// Not re-exported: the DB-transaction ⊕ vault-file tail is machinery for the
// modules above, never a command, and `super::vault_writes::…` is how they name it.
// `pub(crate)`: a save in the document editor (`crate::ingest::edit`) ends in the same tail.
pub(crate) mod vault_writes;
mod vaults;
mod voice;
mod watch;
mod web_search;
mod whatsapp;
mod windows;
mod work_log;
mod your_places;

pub use adds_up::*;
pub use app_language::*;
pub use archivist::*;
pub use assistant::*;
pub use assistant_about_pm::*;
pub use assistant_apps::*;
pub use assistant_bundle::*;
pub use assistant_changes::*;
pub use assistant_focus::*;
pub use assistant_lookup::*;
pub use assistant_orders::*;
pub use assistant_report::*;
pub use backup_folder::*;
pub use backups::*;
pub use calendar_edit::*;
pub use calendar_repeat::*;
pub use calendars::*;
pub use canon::*;
pub use chat_access::*;
pub use connected_edit::*;
pub use connectors::*;
pub use contacts_google::*;
pub use contacts_microsoft::*;
pub use conversations::*;
pub use direct_keys::*;
pub use document_drafts::*;
pub use document_view::*;
pub use entry_filing::*;
pub use event_people::*;
pub use everything::*;
pub use export::*;
pub use file_choices::*;
pub use file_copies::*;
pub use focus_line::*;
pub use google_live::*;
pub use health::*;
pub use health_files::*;
pub use icloud::*;
pub use kept_edits::*;
pub use keys::*;
pub use linked::*;
pub use linked_documents::*;
pub use mail::*;
pub use mail_bookings::*;
pub use mail_files::*;
pub use mail_filing::*;
pub use mail_google::*;
pub use mail_lookalikes::*;
pub use mail_outlook::*;
pub use mail_page::*;
pub use mail_people::*;
pub use mail_rule_words::*;
pub use mail_rules::*;
pub use mail_send::*;
pub use mail_server::*;
pub use mail_tidy::*;
pub use mail_today::*;
pub use mail_writing::*;
pub use map_data::*;
pub use meetings::*;
pub use mod_people::*;
pub use mood_diary::*;
pub use mood_reminder::*;
pub use network_export::*;
pub use notion::*;
pub use open_anywhere::*;
pub use organise::*;
pub use own_record::*;
pub use own_voice::*;
pub use people::*;
pub use prefs::*;
pub(crate) use read_at_source::*;
pub use reader::*;
pub use review_undo::*;
pub use routes::*;
pub use safety::*;
pub use saved_links::*;
pub use snapchat::*;
pub use spend::*;
pub use task_people::*;
pub use tasks::*;
pub use tracked::*;
pub use vaults::*;
pub use voice::*;
pub use watch::*;
pub use web_search::*;
pub use whatsapp::*;
pub use windows::*;
pub use work_log::*;
pub use your_places::*;

// `resolve_zone` is called from `flags`, `milestones` and `projects` as
// `crate::commands::resolve_zone`, so `shared` is re-exported too — at `pub(crate)`, which is
// as wide as anything in it goes.
pub(crate) use shared::*;
