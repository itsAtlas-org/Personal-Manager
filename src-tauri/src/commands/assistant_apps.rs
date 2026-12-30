// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

//! What other apps on this computer asked the assistant, for the person to read (`assistant/for_app.rs`),
//! and the call to its model that answers one. `mods/mcp/to_assistant.rs` decides whether an app may ask and what
//! goes with its question: nothing here reads the person's data for it.

use rusqlite::Connection;
use tauri::{AppHandle, Emitter, Manager};

use crate::assistant::for_app::{self, Talked};
use crate::blocking::spawn_blocking_result;
use crate::error::Result;
use crate::llm_gateway::{self, LlmOutcome, Provider, Role};
use crate::mods::api::ModError;
use crate::mods::mcp::to_assistant::{no_answer, no_model, Said};
use crate::openrouter::ChatMessage;
use crate::AppState;

use super::assistant_changes::{require_changes_window, ASSISTANT_CHANGED};
use super::spend::log_usage;

/// Ask the assistant's own model what `build` makes for its room. Nobody at this computer waits for it, so on
/// a local model the person's own questions go first.
pub(crate) async fn ask_for_app(
    app: &AppHandle,
    build: impl FnOnce(Option<i64>) -> Vec<ChatMessage> + Send,
) -> std::result::Result<Said, ModError> {
    let state = app.state::<AppState>();
    let asked = state.in_one_vault(Box::pin(async {
        let Some(plan) = llm_gateway::resolve_plan(app, Role::Assistant)? else {
            return Ok(None);
        };
        let messages = build(llm_gateway::prompt_ceiling_for(app, &plan));
        let LlmOutcome { completion, meta } =
            llm_gateway::complete(app, &plan, &messages, false, None).await?;
        let model = completion
            .model
            .clone()
            .unwrap_or_else(|| plan.primary_model_id().to_owned());
        // What it cost goes into the vault as it is after a change of its key, if one is going on.
        let _hold = state.hold_vault_async().await?;
        log_usage(
            &*state.conn()?,
            "background",
            Some(&model),
            &completion.usage,
            &meta,
        );
        let mut text = match completion.usage.refused {
            true => String::new(),
            false => completion.text.trim().to_owned(),
        };
        if completion.truncated && !text.is_empty() {
            text.push_str("… (cut off: the model reached its maximum length)");
        }
        Ok::<_, crate::error::Error>(Some(Said {
            text,
            model,
            local: meta.provider == Provider::Local,
        }))
    }));
    match asked.await {
        Ok(Some(said)) => Ok(said),
        Ok(None) => Err(no_model()),
        // The app is told a fixed sentence: a provider's own may hold anything.
        Err(e) => {
            eprintln!("mcp: the assistant couldn't answer an app: {e}");
            Err(no_answer())
        }
    }
}

async fn on_store<T: Send + 'static>(
    window: tauri::Window,
    work: impl FnOnce(&Connection) -> Result<T> + Send + 'static,
) -> Result<T> {
    require_changes_window(&window)?;
    let app = window.app_handle().clone();
    spawn_blocking_result("the assistant", move || {
        work(&*app.state::<AppState>().conn()?)
    })
    .await
}

/// What apps asked and were told, the newest first.
#[tauri::command]
pub async fn assistant_app_talk(window: tauri::Window) -> Result<Vec<Talked>> {
    on_store(window, for_app::all).await
}

/// Forget it. An app's next question then goes on from nothing.
#[tauri::command]
pub async fn clear_assistant_app_talk(window: tauri::Window) -> Result<()> {
    let app = window.app_handle().clone();
    on_store(window, for_app::clear).await?;
    let _ = app.emit(ASSISTANT_CHANGED, ());
    Ok(())
}
