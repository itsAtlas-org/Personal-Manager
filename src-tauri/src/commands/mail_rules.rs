// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

//! The rules a person makes for their mail (#1495): thin commands over [`crate::mail::store`],
//! [`crate::mail::rules`] and, for those that run in Gmail or Outlook, [`crate::mail::provider_rules`]. A rule
//! is made, changed and switched on only by the person, in PM's main window, and only by the vault's owner, as
//! with every mail command (INVARIANTS.md I-47).

use serde::Serialize;
use tauri::{AppHandle, Manager};

use crate::error::Result;
use crate::mail::filing::Filed;
use crate::mail::provider_rules::{self, Theirs};
use crate::mail::rules;
use crate::mail::store::{self, Caught, Rule, RuleDraft, When};
use crate::AppState;

use super::mail::require_own_mail;

/// All rules, in the order they were made. No network.
#[tauri::command(async)]
pub fn mail_rules(window: tauri::Window, app: AppHandle) -> Result<Vec<Rule>> {
    require_own_mail(&window, &app)?;
    let state = app.state::<AppState>();
    let conn = state.conn()?;
    store::rules(&conn)
}

/// The rules an account has at its provider that weren't made in PM. To read only.
#[tauri::command]
pub async fn mail_rules_there(
    window: tauri::Window,
    app: AppHandle,
    source_id: String,
) -> Result<Vec<Theirs>> {
    require_own_mail(&window, &app)?;
    provider_rules::theirs(&app, &source_id).await
}

/// Which of the mail that is here now a rule would have caught, at its provider or in PM. No network.
#[tauri::command(async)]
pub fn mail_rule_would_catch(
    window: tauri::Window,
    app: AppHandle,
    source_id: String,
    when: When,
    at_provider: bool,
) -> Result<Caught> {
    require_own_mail(&window, &app)?;
    let state = app.state::<AppState>();
    let conn = state.conn()?;
    store::would_catch(&conn, &source_id, &when, at_provider)
}

/// A rule that was kept, and what it did at once.
#[derive(Debug, Serialize)]
pub struct Saved {
    pub id: i64,
    pub filed: Option<Filed>,
}

/// Keep a rule the person said yes to: a new one, or `id` changed. `now` also carries it out on the mail that
/// is in the inbox. The rule is kept by then, so a server that says no is told as what stopped the filing: an
/// error would have the person press again, and make it twice.
#[tauri::command]
pub async fn save_mail_rule(
    window: tauri::Window,
    app: AppHandle,
    id: Option<i64>,
    rule: RuleDraft,
    now: bool,
) -> Result<Saved> {
    require_own_mail(&window, &app)?;
    if now || !rule.at_provider {
        rules::can_do(&*app.state::<AppState>().conn()?, &rule)?;
    }
    let id = provider_rules::save(&app, id, &rule).await?;
    let filed = match now {
        true => Some(rules::run_now(&app, id).await.unwrap_or_else(|e| Filed {
            stopped: Some(e.to_string()),
            ..Filed::default()
        })),
        false => None,
    };
    Ok(Saved { id, filed })
}

/// Switch a rule on or off.
#[tauri::command]
pub async fn turn_mail_rule(
    window: tauri::Window,
    app: AppHandle,
    id: i64,
    on: bool,
) -> Result<()> {
    require_own_mail(&window, &app)?;
    provider_rules::turn(&app, id, on).await
}

/// Forget a rule. The mail it moved stays where it is.
#[tauri::command]
pub async fn delete_mail_rule(window: tauri::Window, app: AppHandle, id: i64) -> Result<()> {
    require_own_mail(&window, &app)?;
    provider_rules::delete(&app, id).await
}

#[cfg(test)]
mod tests {
    #[test]
    fn every_command_is_the_main_windows_and_the_owners() {
        let source = include_str!("mail_rules.rs");
        let shipped = source
            .split("#[cfg(test)]\nmod tests {")
            .next()
            .unwrap_or_default();
        let commands: Vec<&str> = shipped.split("#[tauri::command").skip(1).collect();
        assert_eq!(commands.len(), 6);
        for chunk in commands {
            let body = chunk.split_once("{\n").expect("a body").1;
            assert!(
                body.trim_start()
                    .starts_with("require_own_mail(&window, &app)?;"),
                "{chunk}"
            );
        }
    }

    /// The model that reads the person's words can't be shown a mail: the file that asks it names none.
    #[test]
    fn the_words_go_to_a_model_and_no_mail_does() {
        let names = regex::Regex::new(r"\bmail_\w+\b|\bmail::|\.mail\b").unwrap();
        for source in [
            include_str!("mail_rule_words.rs"),
            include_str!("../assistant/rule_words.rs"),
        ] {
            let code: Vec<&str> = source
                .lines()
                .filter(|l| !l.trim_start().starts_with("//"))
                .collect();
            for found in names.find_iter(&code.join("\n")) {
                assert!(
                    ["mail_rule_from_words", "mail_rule"].contains(&found.as_str()),
                    "{}",
                    found.as_str()
                );
            }
        }
    }
}
