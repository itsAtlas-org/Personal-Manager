// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

//! Settings > Search's half of web search (#593): the Brave key and the switch. The search itself is made
//! in one place, `conversations::send`, and none of these commands sends anything anywhere.
//!
//! The page learns whether there is a key, never the key (AGENTS rule 5). Only the switch is a `set_*`,
//! so a refused key never claims "Saved".

use rusqlite::Connection;
use serde::Serialize;
use tauri::{AppHandle, State};

use crate::error::{Error, Result};
use crate::llm_gateway::{is_a_stored_key_of_another_provider, CloudProvider, KeyPresence};
use crate::location::commands::this_device;
use crate::location::opt_in;
use crate::{db, secrets, websearch, AppState};

/// What Settings and the composer's toggle go by. The toggle is there when `key` is `present` and
/// `enabled` is true.
#[derive(Serialize)]
pub struct WebSearchState {
    pub key: KeyPresence,
    pub enabled: bool,
    /// "Let PM decide when to search" ([`websearch::decides_on_its_own`]).
    pub auto: bool,
}

#[tauri::command]
pub fn web_search_state(app: AppHandle, state: State<'_, AppState>) -> Result<WebSearchState> {
    // The keychain before the database guard. One that can't be read never fails the command.
    let key = match secrets::get_brave_search_key() {
        Ok(Some(_)) => KeyPresence::Present,
        Ok(None) => KeyPresence::Absent,
        Err(_) => KeyPresence::Unreadable,
    };
    let device = this_device(&app).ok();
    let conn = state.conn()?;
    let (enabled, auto) = web_switches(&conn, device.as_deref())?;
    Ok(WebSearchState { key, enabled, auto })
}

/// Whether web search is on, and whether PM decides when to search. Also what the Focus box says about
/// them (`assistant_about_pm`), which can't name the search's own module.
pub(super) fn web_switches(conn: &Connection, device: Option<&str>) -> Result<(bool, bool)> {
    Ok((
        db::get_bool(conn, websearch::ENABLED_KEY, true)?,
        websearch::decides_on_its_own(conn, device)?,
    ))
}

/// Whether a search can be made here at all: it is on, and there is a key. Reads the keychain, so never under
/// the database guard.
pub(super) fn has_a_key() -> bool {
    matches!(secrets::get_brave_search_key(), Ok(Some(_)))
}

/// Words the assistant wrote for a search, as they are shown before they leave: one line, nothing invisible in
/// it, and no more than a search takes, so what the person reads is what is sent.
pub(super) fn plain_words(words: &str) -> String {
    websearch::Query::typed(&websearch::plain(words)).into_words()
}

/// Let PM decide, before each answer, whether to search the web, or don't, on this computer.
#[tauri::command]
pub fn set_web_search_auto(app: AppHandle, state: State<'_, AppState>, auto: bool) -> Result<()> {
    let device = this_device(&app)?;
    let conn = state.conn()?;
    opt_in::WEB_SEARCH_AUTO.switch(&conn, &device, auto)?;
    Ok(())
}

/// Show or hide the composer's toggle. The key is kept.
#[tauri::command]
pub fn set_web_search_enabled(state: State<'_, AppState>, enabled: bool) -> Result<()> {
    let conn = state.conn()?;
    db::set_bool(&conn, websearch::ENABLED_KEY, enabled)
}

/// Keep a Brave key. It isn't tried first: a try is a search, which Brave charges for and which would
/// send Brave words the person never typed. A key that doesn't work says so under the first answer.
#[tauri::command]
pub fn save_web_search_key(key: String) -> Result<()> {
    let key = key.trim();
    refuse_a_wrong_key(key, is_a_stored_model_key)?;
    secrets::set_brave_search_key(key)
}

/// Whether PM holds this very key for a company that answers chats. Each call leaves out the provider it
/// names (saving the same key again is fine there), so two of them cover them all.
fn is_a_stored_model_key(key: &str) -> bool {
    [CloudProvider::OpenRouter, CloudProvider::OpenAi]
        .into_iter()
        .any(|own| is_a_stored_key_of_another_provider(own, key))
}

/// Refused before anything is kept: what can't be a key, and a key that belongs to another company, which
/// the first search would hand to Brave. PURE over its arguments.
fn refuse_a_wrong_key(key: &str, held_for_a_model: impl FnOnce(&str) -> bool) -> Result<()> {
    if !websearch::well_formed(key) || held_for_a_model(key) {
        return Err(Error::Other(
            "Not saved. That doesn't look like a Brave Search key. Copy it again from your Brave Search API dashboard."
                .into(),
        ));
    }
    Ok(())
}

/// Forget the Brave key. An error, never a quiet success, when PM can't tell that it is gone.
#[tauri::command]
pub fn clear_web_search_key() -> Result<()> {
    secrets::clear_brave_search_key()
}

#[cfg(test)]
mod tests {
    use super::*;

    /// What the person reads is what is sent: the words come back the same from a second cleaning, which is
    /// what a search does to them.
    #[test]
    fn words_shown_are_the_words_searched_for() {
        let long = "word ".repeat(200);
        for (written, shown) in [
            ("weather\n in  Porto\u{202e}", "weather in Porto"),
            ("  \u{200b} ", ""),
            (long.as_str(), long.trim()),
        ] {
            let words = plain_words(written);
            assert!(shown.starts_with(&words), "{words}");
            assert_eq!(websearch::Query::typed(&words).into_words(), words);
        }
        assert!(plain_words(&long).chars().count() <= 400);
    }

    #[test]
    fn a_wrong_key_is_refused_and_never_repeated() {
        let held = |k: &str| k == "a-key-pm-holds-for-a-model";
        for wrong in [
            "",
            "short",
            "a key with spaces in it 0123",
            "sk-or-v1-abcdefghijklmnop",
            "sk_abcdefghijklmnopqrstuvwx",
            "AIzaSyAbcdefghijklmnopqrstuvwxyz0123456",
            "a-key-pm-holds-for-a-model",
        ] {
            let said = refuse_a_wrong_key(wrong, held).unwrap_err().to_string();
            assert!(said.starts_with("Not saved. "), "{said}");
            assert!(wrong.is_empty() || !said.contains(wrong), "{said}");
        }
        assert!(refuse_a_wrong_key("BSAabcdefghijklmnop0123456789", held).is_ok());
    }
}
