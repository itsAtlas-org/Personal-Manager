// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later
#![cfg_attr(not(debug_assertions), windows_subsystem = "windows")]

//! The connection trial's window. It hands the page what the engine says and the engine what the page
//! asks, and holds nothing itself. Nothing is stored but the results a person saves.

use std::sync::Arc;

use pm_link::{Channel as Lane, Policy, Status};
use pm_link_trial::{Lab, LabConfig, Note, Summary};
use serde::Serialize;
use tauri::{
    ipc::{Channel, InvokeBody, InvokeResponseBody, Request},
    Manager, State,
};
use tokio::sync::{mpsc, Mutex};

#[derive(Default)]
struct Current(Mutex<Option<Arc<Lab>>>);

impl Current {
    async fn lab(&self) -> Result<Arc<Lab>, String> {
        self.0
            .lock()
            .await
            .clone()
            .ok_or("There is no link.".into())
    }
}

type Ears = Channel<InvokeResponseBody>;

fn config(policy: Policy) -> Result<LabConfig, String> {
    #[cfg(feature = "local")]
    let config = pm_link_trial::local::config().map_err(words)?;
    #[cfg(not(feature = "local"))]
    let config = LabConfig::default();
    Ok(LabConfig { policy, ..config })
}

fn words(err: impl Into<anyhow::Error>) -> String {
    format!("{:#}", err.into())
}

/// Text for what the page shows, bytes for what belongs to a document. One line, so they stay in order.
fn tell(mut notes: mpsc::Receiver<Note>, ears: Ears) {
    tauri::async_runtime::spawn(async move {
        while let Some(note) = notes.recv().await {
            #[cfg(feature = "local")]
            if !matches!(note, Note::Doc(_)) {
                eprintln!("{}", serde_json::to_string(&note).unwrap_or_default());
            }
            let body = match note {
                Note::Doc(bytes) => InvokeResponseBody::Raw(bytes.to_vec()),
                note => match serde_json::to_string(&note) {
                    Ok(text) => InvokeResponseBody::Json(text),
                    Err(_) => continue,
                },
            };
            if ears.send(body).is_err() {
                return;
            }
        }
    });
}

#[tauri::command]
async fn host(policy: Policy, ears: Ears, current: State<'_, Current>) -> Result<String, String> {
    let (lab, invite, notes) = Lab::host(config(policy)?).await.map_err(words)?;
    *current.0.lock().await = Some(Arc::new(lab));
    tell(notes, ears);
    #[cfg(feature = "local")]
    pm_link_trial::local::hand_over(&invite.to_string()).map_err(words)?;
    Ok(invite.to_string())
}

#[tauri::command]
async fn join(
    code: String,
    policy: Policy,
    ears: Ears,
    current: State<'_, Current>,
) -> Result<(), String> {
    let (lab, notes) = Lab::join(config(policy)?, &code).await.map_err(words)?;
    *current.0.lock().await = Some(Arc::new(lab));
    tell(notes, ears);
    Ok(())
}

#[tauri::command]
async fn send_doc(request: Request<'_>, current: State<'_, Current>) -> Result<(), String> {
    let InvokeBody::Raw(body) = request.body() else {
        return Err("bytes expected".into());
    };
    let lane = match request.headers().get("channel").map(|v| v.as_bytes()) {
        Some(b"bulk") => Lane::Bulk,
        _ => Lane::Live,
    };
    let lab = current.lab().await?;
    lab.send_doc(lane, body).await.map_err(words)
}

#[tauri::command]
async fn measure(current: State<'_, Current>) -> Result<(), String> {
    current.lab().await?.measure().await;
    Ok(())
}

#[tauri::command]
async fn set_policy(policy: Policy, current: State<'_, Current>) -> Result<(), String> {
    let lab = current.lab().await?;
    lab.set_policy(policy).await.map_err(words)
}

#[tauri::command]
async fn set_offline(offline: bool, current: State<'_, Current>) -> Result<(), String> {
    let lab = current.lab().await?;
    lab.set_offline(offline).await.map_err(words)
}

#[derive(Serialize)]
struct Now {
    status: Status,
    rtt_ms: Option<f64>,
    relayed: u64,
    held: Summary,
}

#[tauri::command]
async fn now(current: State<'_, Current>) -> Result<Now, String> {
    let lab = current.lab().await?;
    let stats = lab.stats();
    Ok(Now {
        status: lab.status(),
        rtt_ms: stats.rtt_ms,
        relayed: stats.relay_while_open.sent + stats.relay_while_open.received,
        held: lab.report().held,
    })
}

/// Into the Downloads folder, or the person's own where there is none. `stamp` is the page's date and time: digits, spaces and dashes.
#[tauri::command]
fn save(text: String, stamp: String, app: tauri::AppHandle) -> Result<String, String> {
    if stamp.is_empty()
        || !stamp
            .chars()
            .all(|c| c.is_ascii_digit() || " -".contains(c))
    {
        return Err("not a date".into());
    }
    // A plain Linux without the usual folders has no Downloads.
    let folder = app.path().download_dir();
    let folder = folder.or_else(|_| app.path().home_dir()).map_err(words)?;
    std::fs::create_dir_all(&folder).map_err(words)?;
    let path = folder.join(format!("PM link test {stamp}.json"));
    std::fs::write(&path, text).map_err(words)?;
    Ok(path.display().to_string())
}

fn main() {
    // As PM does (src-tauri/src/lib.rs): WebKitGTK's drawing on the graphics chip crashes on some
    // computers.
    #[cfg(target_os = "linux")]
    if std::env::var_os("WEBKIT_SKIA_ENABLE_CPU_RENDERING").is_none() {
        std::env::set_var("WEBKIT_SKIA_ENABLE_CPU_RENDERING", "1");
    }
    tauri::Builder::default()
        .manage(Current::default())
        .invoke_handler(tauri::generate_handler![
            host,
            join,
            send_doc,
            measure,
            set_policy,
            set_offline,
            now,
            save
        ])
        .run(tauri::generate_context!())
        .expect("the window didn't open");
}
