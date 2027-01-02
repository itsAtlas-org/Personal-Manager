// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

//! Asking the person's own model server to download a model (#786). PM fetches no weights itself.
//!
//! Ollama has always had a way ([`openai_compat::pull_ollama_model`]). LM Studio has one from 0.4.0 on, and
//! llama-server when it was started without a model. So a server is asked what it can do before a button for it
//! is shown: what runs on LM Studio's usual port need not be an LM Studio, nor a new one.
//!
//! - LM Studio: <https://lmstudio.ai/docs/developer/rest/download>. A job with a number, asked after every second.
//!   It can't be stopped from outside.
//! - llama-server: `tools/server/README.md` of llama.cpp, and what b13665 really answers, which is a little
//!   different. What happens to a download comes as events.

use std::collections::HashMap;
use std::time::{Duration, Instant};

use futures_util::StreamExt;
use serde_json::{json, Value};

use crate::local_slot::tunables;
use crate::openai_compat::{
    self, classify_http, classify_send_error, client_for, redacted_transport_detail, LocalFailKind,
    LocalFailure, LocalResult, PullProgress, MAX_SSE_LINE_BYTES,
};

/// A server that can be asked to download.
#[derive(Debug, Clone, Copy, PartialEq, Eq, serde::Serialize)]
#[serde(rename_all = "snake_case")]
pub enum DownloadsInto {
    Ollama,
    LmStudio,
    LlamaServer,
}

const LOOK_AGAIN: Duration = Duration::from_secs(1);
/// How often in a row LM Studio may not answer before the download counts as lost sight of.
const MISSED_MOST: u32 = 10;

/// What a pull's tag says (`hf.co/<repo>:<QUANT>`): the repository on Hugging Face and which file of it.
fn repo_and_quant(tag: &str) -> Option<(&str, &str)> {
    let (repo, quant) = tag.strip_prefix("hf.co/")?.rsplit_once(':')?;
    let named = |s: &str| {
        !s.is_empty()
            && s.chars()
                .all(|c| c.is_ascii_alphanumeric() || "/._-".contains(c))
    };
    (repo.split('/').count() == 2 && named(repo) && named(quant) && !quant.contains('/'))
        .then_some((repo, quant))
}

fn not_this_tag(tag: &str) -> LocalFailure {
    LocalFailure::new(
        LocalFailKind::UnrecognisedResponse,
        format!("{tag} isn't a file on Hugging Face"),
    )
}

fn stalled() -> LocalFailure {
    LocalFailure::new(
        LocalFailKind::Timeout,
        "the download stalled — no progress from the server",
    )
}

fn failed(why: &str) -> LocalFailure {
    LocalFailure::new(
        LocalFailKind::MalformedStream,
        crate::error::truncate_detail(why),
    )
}

/// One server, and how to talk to it.
#[derive(Clone, Copy)]
struct Server<'a> {
    base_url: &'a str,
    token: Option<&'a str>,
}

impl Server<'_> {
    fn request(&self, method: reqwest::Method, path: &str) -> reqwest::RequestBuilder {
        let request = client_for(self.base_url).request(method, format!("{}{path}", self.base_url));
        match self.token {
            Some(token) => request.bearer_auth(token),
            None => request,
        }
    }

    async fn send(request: reqwest::RequestBuilder) -> LocalResult<reqwest::Response> {
        let response = request.send().await.map_err(|e| {
            LocalFailure::new(classify_send_error(&e), redacted_transport_detail(e))
        })?;
        let status = response.status();
        if status.is_success() {
            return Ok(response);
        }
        let body = response.text().await.unwrap_or_default();
        // Both say what is wrong in `error.message`, which reads better than the whole of it.
        let said = serde_json::from_str::<Value>(&body)
            .ok()
            .and_then(|v| Some(v.get("error")?.get("message")?.as_str()?.to_owned()));
        Err(LocalFailure::new(
            classify_http(status.as_u16(), &body),
            crate::error::truncate_detail(said.as_deref().unwrap_or(&body)),
        ))
    }

    async fn ask(request: reqwest::RequestBuilder) -> LocalResult<Value> {
        let request = request.timeout(tunables::WINDOW_PROBE_TIMEOUT);
        Self::send(request).await?.json().await.map_err(|e| {
            LocalFailure::new(
                LocalFailKind::UnrecognisedResponse,
                redacted_transport_detail(e),
            )
        })
    }
}

/// What PM can have the server at `base_url` download with, if anything.
pub async fn downloads_into(base_url: &str, token: Option<&str>) -> Option<DownloadsInto> {
    let server = Server { base_url, token };
    let get = |path| Server::ask(server.request(reqwest::Method::GET, path));
    let (ollama, props, models) = tokio::join!(
        openai_compat::ollama_tags(base_url, token),
        get("/props"),
        get("/api/v1/models"),
    );
    if ollama.is_some() {
        return Some(DownloadsInto::Ollama);
    }
    if props.is_ok_and(|v| v.get("role").and_then(Value::as_str) == Some("router")) {
        // Older ones have several models and no downloads. Those don't have the events either.
        return events(server)
            .await
            .ok()
            .map(|_| DownloadsInto::LlamaServer);
    }
    // LM Studio answers a route it doesn't have with a 200 and an error.
    models
        .is_ok_and(|v| v.get("models").is_some_and(Value::is_array))
        .then_some(DownloadsInto::LmStudio)
}

/// Have the server download `tag`, and say how it goes.
pub async fn download<F>(
    into: DownloadsInto,
    base_url: &str,
    tag: &str,
    token: Option<&str>,
    on_progress: F,
) -> LocalResult<()>
where
    F: FnMut(PullProgress),
{
    let server = Server { base_url, token };
    match into {
        DownloadsInto::Ollama => {
            openai_compat::pull_ollama_model(base_url, tag, token, on_progress).await
        }
        DownloadsInto::LmStudio => lm_studio(server, tag, on_progress).await,
        DownloadsInto::LlamaServer => llama_server(server, tag, on_progress).await,
    }
}

/// Stop one that PM no longer waits for. Ollama stops by itself when nobody listens, and LM Studio can only be
/// stopped in LM Studio. What was fetched stays there, for the next time.
pub async fn stop(into: DownloadsInto, base_url: &str, tag: &str, token: Option<&str>) {
    let (DownloadsInto::LlamaServer, Some((repo, quant))) = (into, repo_and_quant(tag)) else {
        return;
    };
    let server = Server { base_url, token };
    let request = server.request(reqwest::Method::POST, "/models/unload");
    let _ = Server::ask(request.json(&json!({ "model": format!("{repo}:{quant}") }))).await;
}

fn progress(status: &str, completed: Option<u64>, total: Option<u64>) -> PullProgress {
    PullProgress {
        status: status.to_owned(),
        completed_bytes: completed,
        total_bytes: total.filter(|t| *t > 0),
        done: status == "success",
    }
}

/// What LM Studio says about a download: `None` when it isn't a sentence PM knows.
fn lm_studio_says(answer: &Value) -> Option<PullProgress> {
    let bytes = |key| answer.get(key).and_then(Value::as_u64);
    let status = match answer.get("status")?.as_str()? {
        "completed" | "already_downloaded" => "success",
        "downloading" => "downloading",
        "paused" => "paused",
        "failed" => "failed",
        _ => return None,
    };
    Some(progress(
        status,
        bytes("downloaded_bytes"),
        bytes("total_size_bytes"),
    ))
}

async fn lm_studio<F>(server: Server<'_>, tag: &str, mut on_progress: F) -> LocalResult<()>
where
    F: FnMut(PullProgress),
{
    let (repo, quant) = repo_and_quant(tag).ok_or_else(|| not_this_tag(tag))?;
    let request = server
        .request(reqwest::Method::POST, "/api/v1/models/download")
        .json(&json!({
            "model": format!("https://huggingface.co/{repo}"),
            "quantization": quant,
        }))
        // It looks the files up on Hugging Face before it answers.
        .timeout(tunables::PULL_STALL_TIMEOUT);
    let unknown = || {
        LocalFailure::new(
            LocalFailKind::UnrecognisedResponse,
            "LM Studio answered in a way PM doesn't know",
        )
    };
    let begun: Value = Server::send(request)
        .await?
        .json()
        .await
        .map_err(|_| unknown())?;
    let mut now = lm_studio_says(&begun).ok_or_else(unknown)?;
    let job = begun
        .get("job_id")
        .and_then(Value::as_str)
        // It becomes part of an address.
        .filter(|id| {
            !id.is_empty()
                && id
                    .chars()
                    .all(|c| c.is_ascii_alphanumeric() || "_-".contains(c))
        });
    let (mut had, mut moved) = (now.completed_bytes, Instant::now());
    let mut missed = 0;
    loop {
        let status = now.status.clone();
        let (done, has) = (now.done, now.completed_bytes);
        on_progress(now);
        if done {
            return Ok(());
        }
        if status == "failed" {
            return Err(failed("LM Studio says that the download failed"));
        }
        // Somebody who paused it in LM Studio is waited for.
        if has != had || status == "paused" {
            (had, moved) = (has, Instant::now());
        }
        if moved.elapsed() > tunables::PULL_STALL_TIMEOUT {
            return Err(stalled());
        }
        let job = job.ok_or_else(unknown)?;
        now = loop {
            tokio::time::sleep(LOOK_AGAIN).await;
            let path = format!("/api/v1/models/download/status/{job}");
            match Server::ask(server.request(reqwest::Method::GET, &path)).await {
                Ok(answer) => break lm_studio_says(&answer).ok_or_else(unknown)?,
                Err(e) if missed >= MISSED_MOST => return Err(e),
                Err(_) => missed += 1,
            }
        };
        missed = 0;
    }
}

/// Everything llama-server tells about its models, as it happens.
async fn events(server: Server<'_>) -> LocalResult<reqwest::Response> {
    let request = server
        .request(reqwest::Method::GET, "/models/sse")
        .header(reqwest::header::ACCEPT, "text/event-stream");
    let asked = tokio::time::timeout(tunables::WINDOW_PROBE_TIMEOUT, Server::send(request));
    let response = asked.await.map_err(|_| stalled())??;
    let kind = response.headers().get(reqwest::header::CONTENT_TYPE);
    if kind.is_some_and(|k| k.as_bytes().starts_with(b"text/event-stream")) {
        Ok(response)
    } else {
        Err(LocalFailure::new(
            LocalFailKind::UnrecognisedResponse,
            "the server has no list of what happens to its models",
        ))
    }
}

/// What one event says about the download of `model`.
#[derive(Debug, PartialEq)]
enum Event {
    /// So many bytes are here, of so many.
    Has(u64, u64),
    Finished,
    Failed(String),
}

/// `known` is the size of each file as it was last told: a file that is done drops out of the events.
fn event(line: &str, model: &str, known: &mut HashMap<String, (u64, u64)>) -> Option<Event> {
    let value: Value = serde_json::from_str(line.strip_prefix("data:")?.trim()).ok()?;
    if !value.get("model")?.as_str()?.eq_ignore_ascii_case(model) {
        return None;
    }
    let data = value.get("data");
    match value.get("event")?.as_str()? {
        "download_finished" => Some(Event::Finished),
        "download_failed" => {
            let why = data.and_then(|d| d.get("error").or_else(|| d.get("message")));
            let why = why
                .and_then(Value::as_str)
                .unwrap_or("llama-server says that the download failed");
            Some(Event::Failed(why.to_owned()))
        }
        "download_progress" => {
            for (file, of) in data?.get("progress")?.as_object()? {
                let bytes = |key| of.get(key).and_then(Value::as_u64).unwrap_or(0);
                known.insert(file.clone(), (bytes("done"), bytes("total")));
            }
            let sum = known.values().fold((0_u64, 0_u64), |sum, one| {
                (sum.0.saturating_add(one.0), sum.1.saturating_add(one.1))
            });
            Some(Event::Has(sum.0, sum.1))
        }
        _ => None,
    }
}

/// Whether llama-server is downloading `model` right now.
async fn is_coming(server: Server<'_>, model: &str) -> bool {
    let listed = Server::ask(server.request(reqwest::Method::GET, "/models")).await;
    let listed = listed.ok();
    let models = listed.as_ref().and_then(|v| v.get("data")?.as_array());
    models.into_iter().flatten().any(|m| {
        let id = m.get("id").and_then(Value::as_str);
        let status = m.get("status").and_then(|s| s.get("value")?.as_str());
        id.is_some_and(|id| id.eq_ignore_ascii_case(model)) && status == Some("downloading")
    })
}

async fn llama_server<F>(server: Server<'_>, tag: &str, mut on_progress: F) -> LocalResult<()>
where
    F: FnMut(PullProgress),
{
    let (repo, quant) = repo_and_quant(tag).ok_or_else(|| not_this_tag(tag))?;
    let model = format!("{repo}:{quant}");
    // Listened to first, so that the end of a short one isn't missed.
    let mut stream = events(server).await?.bytes_stream();
    let request = server.request(reqwest::Method::POST, "/models");
    let begun = Server::send(
        request
            .json(&json!({ "model": model }))
            .timeout(tunables::PULL_STALL_TIMEOUT),
    );
    if let Err(why) = begun.await {
        // It goes on without PM, so after a restart of PM the same one can still be on its way.
        if !is_coming(server, &model).await {
            return Err(why);
        }
    }
    on_progress(progress("downloading", None, None));

    let mut buffer: Vec<u8> = Vec::new();
    let mut known = HashMap::new();
    loop {
        let chunk = match tokio::time::timeout(tunables::PULL_STALL_TIMEOUT, stream.next()).await {
            Err(_) => return Err(stalled()),
            Ok(None) => return Err(failed("llama-server stopped telling how the download goes")),
            Ok(Some(chunk)) => chunk.map_err(|e| {
                LocalFailure::new(classify_send_error(&e), redacted_transport_detail(e))
            })?,
        };
        buffer.extend_from_slice(&chunk);
        if buffer.len() > MAX_SSE_LINE_BYTES {
            return Err(failed("the download stream sent an oversized line"));
        }
        while let Some(end) = buffer.iter().position(|b| *b == b'\n') {
            let line: Vec<u8> = buffer.drain(..=end).collect();
            match event(&String::from_utf8_lossy(&line), &model, &mut known) {
                Some(Event::Has(done, total)) => {
                    on_progress(progress("downloading", Some(done), Some(total)));
                }
                Some(Event::Finished) => {
                    on_progress(progress("success", None, None));
                    return Ok(());
                }
                Some(Event::Failed(why)) => return Err(failed(&why)),
                None => {}
            }
        }
    }
}

#[cfg(test)]
#[path = "server_downloads_tests.rs"]
mod tests;
