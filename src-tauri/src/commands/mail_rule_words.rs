// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

//! A rule for mail in the person's own words, read once by a model ([`crate::assistant::rule_words`]). It is
//! in a file of its own because it can't reach the mail: the model sees what was typed and nothing else
//! (INVARIANTS.md I-47). What comes back fills in a form, and only the person's press on that keeps a rule.

use tauri::{AppHandle, Manager};

use crate::assistant::rule_words::{self, RuleWords};
use crate::error::{Error, Result};
use crate::llm_gateway::{self, LlmOutcome, Role};
use crate::AppState;

use super::shared::main_window_ok;
use super::spend::log_usage;

/// What the person typed, as the lines of a rule.
#[tauri::command]
pub async fn mail_rule_from_words(
    window: tauri::Window,
    app: AppHandle,
    words: String,
) -> Result<RuleWords> {
    if !main_window_ok(window.label()) {
        return Err(Error::Other(
            "Rules can only be made in PM's main window.".into(),
        ));
    }
    let typed = rule_words::typed(&words)?;
    let plan = llm_gateway::resolve_plan(&app, Role::Assistant)?
        .ok_or_else(|| Error::Other(llm_gateway::no_provider_message_for(&app, Role::Assistant)))?
        .while_somebody_waits();
    let LlmOutcome { completion, meta } = llm_gateway::complete(
        &app,
        &plan,
        &rule_words::messages(&typed),
        false,
        Some(&rule_words::reply_shape()),
    )
    .await?;
    let model = completion
        .model
        .clone()
        .unwrap_or_else(|| plan.primary_model_id().to_owned());
    {
        let state = app.state::<AppState>();
        let _hold = state.hold_vault_async().await?;
        let conn = state.conn()?;
        log_usage(&conn, "background", Some(&model), &completion.usage, &meta);
    }
    completion
        .usable_text()
        .and_then(rule_words::read_reply)
        .ok_or_else(|| {
            Error::Other(
                "PM couldn't make a rule of that. Say it another way, or fill it in below.".into(),
            )
        })
}
