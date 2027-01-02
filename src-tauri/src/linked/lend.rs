// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

//! The computer's own model, answering for the phone's assistant (INVARIANTS.md I-56).
//!
//! A phone is too small for a good model, and the computer has one (`local_ai`). So the phone sends what it
//! would have sent to a model server, and this side hands it to the one set up here and sends the answer back
//! as it comes. Nothing of it is kept or written down. It goes to the model that runs here and never on to a
//! company: without one, the phone is told that there is none.
//!
//! These words have the fast way to themselves, so that an answer doesn't wait behind what is being synced.

use std::collections::HashMap;

use base64::engine::general_purpose::STANDARD;
use base64::Engine as _;
use rusqlite::Connection;
use serde::{Deserialize, Serialize};
use tauri::{AppHandle, Manager};
use tokio::sync::mpsc;
use tokio::task::AbortHandle;

use crate::error::{Error, Result};
use crate::llm_gateway::{self, Role};
use crate::local_slot::LocalRuntime;
use crate::openai_compat;
use crate::secret::Secret;
use crate::{db, AppState};

/// Whether this computer's model answers for the phone. A row of `settings`.
pub(crate) const LENDS: &str = "link_lends_model";
/// What a phone says in its hello when it knows these words ([`super::say::Hello::takes`]).
pub(super) const KIND: &str = "model";
/// As many questions of one phone are answered at a time. The model takes them one after another anyway.
const MOST: usize = 8;

const CHAT: &str = "/v1/chat/completions";
/// What a phone may ask the model server. Nothing that loads, changes or deletes one.
const LOOKS: [&str; 5] = [
    "/api/version",
    "/api/ps",
    "/api/tags",
    "/v1/models",
    "/slots",
];

/// What the two say on the fast way.
#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
#[serde(tag = "say", rename_all = "snake_case")]
pub(super) enum Word {
    /// The computer: the model it answers with, or that it has none to lend. Said again when that changes.
    Lends { model: Option<String> },
    /// The phone: one request to the model server.
    Ask {
        id: u64,
        path: String,
        #[serde(default, skip_serializing_if = "Option::is_none")]
        body: Option<String>,
    },
    /// The phone: nobody waits for that answer any more.
    Drop { id: u64 },
    /// The computer: an answer begins.
    Answer { id: u64, status: u16, kind: String },
    /// A piece of it, in base64.
    Piece { id: u64, bytes: String },
    /// That was all of it. Without `whole` it broke off.
    End { id: u64, whole: bool },
    /// Something a newer device says.
    #[serde(other)]
    Unknown,
}

impl Word {
    pub fn bytes(&self) -> Vec<u8> {
        serde_json::to_vec(self).unwrap_or_default()
    }

    pub fn read(message: &[u8]) -> Word {
        serde_json::from_slice(message).unwrap_or(Word::Unknown)
    }
}

/// The model server of this computer.
pub(super) struct Server {
    base_url: String,
    model: String,
    token: Option<Secret>,
}

/// Who has one: PM, or a test.
pub(super) trait Lender: Clone + Send + Sync + 'static {
    fn server(&self) -> Result<Server>;
    fn runtime(&self) -> &LocalRuntime;
}

impl Lender for AppHandle {
    fn server(&self) -> Result<Server> {
        let state = self.state::<AppState>();
        let chosen = chosen(&*state.conn()?)?;
        let Some((base_url, model)) = chosen else {
            return Err(Error::Other(
                "Your computer has no model of its own to answer with.".into(),
            ));
        };
        Ok(Server {
            base_url,
            model,
            token: crate::secrets::get_local_llm_endpoint_token()?,
        })
    }

    fn runtime(&self) -> &LocalRuntime {
        &self.state::<AppState>().inner().local_ai
    }
}

/// The server's address and the model it answers the phone with: the assistant's own, else the one for
/// background work, else the one chats use.
fn chosen(conn: &Connection) -> Result<Option<(String, String)>> {
    if !db::get_bool(conn, LENDS, true)? || !crate::local_ai_switch::read(conn)? {
        return Ok(None);
    }
    let there = |key| -> Result<Option<String>> {
        let value = db::get_setting(conn, key)?.map(|v| v.trim().to_owned());
        Ok(value.filter(|v| !v.is_empty()))
    };
    let Some(base_url) = there(llm_gateway::LOCAL_BASE_URL_KEY)? else {
        return Ok(None);
    };
    for role in [Role::Assistant, Role::Background, Role::Chat] {
        if let Some(model) = there(llm_gateway::local_model_keys(role).0)? {
            // One that runs in Ollama's cloud isn't this computer's.
            if !openai_compat::names_a_cloud_model(&model) {
                return Ok(Some((base_url, model)));
            }
        }
    }
    Ok(None)
}

/// The model this computer answers the phone with, if it does.
pub(super) fn model(conn: &Connection) -> Result<Option<String>> {
    Ok(chosen(conn)?.map(|(_, model)| model))
}

/// The answers under way for one phone. They end with the connection.
pub(super) struct Lending {
    under_way: HashMap<u64, AbortHandle>,
    out: mpsc::Sender<Word>,
    /// What [`Word::Lends`] said last.
    pub said: Option<Option<String>>,
}

impl Lending {
    /// What it says comes out of `out`, for the connection to send.
    pub fn new(out: mpsc::Sender<Word>) -> Lending {
        Lending {
            under_way: HashMap::new(),
            out,
            said: None,
        }
    }

    pub fn ask(&mut self, from: &impl Lender, id: u64, path: String, body: Option<String>) {
        self.under_way.retain(|_, one| !one.is_finished());
        let (from, out) = (from.clone(), self.out.clone());
        let full = self.under_way.len() >= MOST;
        let task = tokio::spawn(async move {
            let server = match full {
                true => Err(Error::Other("Your computer is busy.".into())),
                false => from.server(),
            };
            let whole = match server {
                Ok(server) => answer(from.runtime(), &server, id, &path, body, &out).await,
                Err(e) => refuse(&out, id, 502, &e.to_string()).await,
            };
            let _ = out.send(Word::End { id, whole }).await;
        });
        self.under_way.insert(id, task.abort_handle());
    }

    /// The connection broke off. The next one begins anew.
    pub fn stop(&mut self) {
        for (_, task) in self.under_way.drain() {
            task.abort();
        }
        self.said = None;
    }

    pub fn forget(&mut self, id: u64) {
        if let Some(task) = self.under_way.remove(&id) {
            task.abort();
        }
    }
}

impl Drop for Lending {
    fn drop(&mut self) {
        self.stop();
    }
}

/// Say no, in words a person can read.
async fn refuse(out: &mpsc::Sender<Word>, id: u64, status: u16, why: &str) -> bool {
    let begins = Word::Answer {
        id,
        status,
        kind: "text/plain".into(),
    };
    let words = Word::Piece {
        id,
        bytes: STANDARD.encode(why),
    };
    out.send(begins).await.is_ok() && out.send(words).await.is_ok()
}

/// A question that doesn't fit into a message, answered on the phone itself.
pub(super) fn too_long(back: &mpsc::UnboundedSender<Word>) {
    let (id, status, kind) = (0, 413, "text/plain".into());
    let _ = back.send(Word::Answer { id, status, kind });
    let bytes = STANDARD.encode("That is too much at once for your computer.");
    let _ = back.send(Word::Piece { id, bytes });
    let _ = back.send(Word::End { id, whole: true });
}

/// Ask the server and pass on what it says, piece by piece. False if it broke off.
async fn answer(
    rt: &LocalRuntime,
    server: &Server,
    id: u64,
    path: &str,
    body: Option<String>,
    out: &mpsc::Sender<Word>,
) -> bool {
    let Some(body) = body else {
        if !LOOKS.contains(&path) {
            return refuse(out, id, 404, "Your computer doesn't answer that.").await;
        }
        return pass_on(server, id, path, None, out).await;
    };
    let asked: Option<serde_json::Value> = serde_json::from_str(&body).ok();
    let asks_for = asked.as_ref().and_then(|b| b["model"].as_str());
    if path != CHAT || asks_for != Some(server.model.as_str()) {
        return refuse(out, id, 404, "Your computer doesn't answer that.").await;
    }
    let token = server.token.as_ref().map(Secret::expose);
    if crate::local_ai::endpoint_refused_now(&server.base_url).await
        || openai_compat::is_handed_on(&server.base_url, token, &server.model).await
    {
        let why = "The model on your computer hands its questions on to somebody else, so PM didn't ask it.";
        return refuse(out, id, 502, why).await;
    }
    // Somebody waits for it, as for a chat here: it goes before background work, and takes its turn with a
    // reply that is being written. What it loads is PM's to give back.
    rt.mark_pm_loaded(&server.base_url, &server.model);
    tokio::select! {
        whole = rt.slot.run_foreground(pass_on(server, id, path, Some(body), out)) => whole,
        () = rt.wait_local_ai_off() => false,
    }
}

async fn pass_on(
    server: &Server,
    id: u64,
    path: &str,
    body: Option<String>,
    out: &mpsc::Sender<Word>,
) -> bool {
    let token = server.token.as_ref().map(Secret::expose);
    let sent = openai_compat::forward(&server.base_url, path, token, body).await;
    let Ok(mut answer) = sent else {
        let why = "The model server on your computer isn't running.";
        return refuse(out, id, 502, why).await;
    };
    let kind = answer
        .headers()
        .get(reqwest::header::CONTENT_TYPE)
        .and_then(|k| k.to_str().ok())
        .unwrap_or("application/json")
        .to_owned();
    let status = answer.status().as_u16();
    if out.send(Word::Answer { id, status, kind }).await.is_err() {
        return false;
    }
    loop {
        match answer.chunk().await {
            Ok(Some(piece)) => {
                let bytes = STANDARD.encode(&piece);
                if out.send(Word::Piece { id, bytes }).await.is_err() {
                    return false;
                }
            }
            Ok(None) => return true,
            Err(_) => return false,
        }
    }
}

#[cfg(test)]
#[path = "lend_tests.rs"]
pub(super) mod tests;
