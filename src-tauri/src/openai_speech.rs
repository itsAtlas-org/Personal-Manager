// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

//! Speech to words by OpenAI, with the user's own key: a recording as one request, or words while somebody
//! still speaks, over one WebSocket (`gpt-live-transcribe`). `speech/cloud.rs` decides what is sent when;
//! this file only knows how OpenAI wants it.
//!
//! The same terms as OpenAI's chat (`openai_direct.rs`): not zero data retention. Settings says so where it
//! is chosen.

use reqwest::{RequestBuilder, StatusCode};
use serde_json::{json, Value};

use crate::cloud_openai;
use crate::error::{Error, Result};
use crate::llm_gateway::CloudProvider;
use crate::openai_direct;
use crate::openrouter::{Completion, Usage};
use crate::speech::line::{self, Event, Protocol, Tokens};

const FILES_ENDPOINT: &str = "https://api.openai.com/v1/audio/transcriptions";
const LIVE_ENDPOINT: &str = "https://api.openai.com/v1/realtime?intent=transcription";

/// The models OpenAI names for each in its own kit of 30-12-2026: the ones before them end on 26-02-2027.
pub(crate) const FILES_MODEL: &str = "gpt-transcribe";
pub(crate) const LIVE_MODEL: &str = "gpt-live-transcribe";
/// Dollars for a second of sound: $0.0045 and $0.017 a minute on 30-12-2026.
const FILES_PRICE: f64 = 0.0045 / 60.0;
const LIVE_PRICE: f64 = 0.017 / 60.0;

/// What `seconds` of sound cost, as PM logs it.
fn usage(model: &str, seconds: f64, tokens: Tokens) -> Usage {
    let price = if model == LIVE_MODEL {
        LIVE_PRICE
    } else {
        FILES_PRICE
    };
    Usage {
        prompt_tokens: tokens.0,
        completion_tokens: tokens.1,
        cost: Some(seconds.max(0.0) * price),
        ..Usage::default()
    }
}

/// The words in a recording of `seconds`. ONE request; the caller has asked the daily limit.
pub(crate) async fn transcribe(
    key: &str,
    wav: &[u8],
    seconds: f64,
    language: Option<&str>,
) -> Result<Completion> {
    transcribe_at(FILES_ENDPOINT, key, wav, seconds, language).await
}

async fn transcribe_at(
    url: &str,
    key: &str,
    wav: &[u8],
    seconds: f64,
    language: Option<&str>,
) -> Result<Completion> {
    let mut settings = vec![("model", FILES_MODEL), ("response_format", "json")];
    settings.extend(language.map(|l| ("languages[]", l)));
    let (kind, body) = line::form(&settings, wav);
    let request = cloud_openai::http()
        .post(url)
        .timeout(std::time::Duration::from_secs(120))
        .header(reqwest::header::CONTENT_TYPE, kind)
        .body(body);
    let response = crate::wire_mark::send(cloud_openai::bearer(request, key)).await?;
    if !response.status().is_success() {
        let status = response.status();
        let detail = cloud_openai::bounded_error_body(&response.text().await.unwrap_or_default());
        return Err(
            openai_direct::request_error(status, &detail).with_response_status(status.as_u16())
        );
    }
    let value: Value = response.json().await?;
    let text = value["text"]
        .as_str()
        .ok_or_else(|| Error::Other("OpenAI's answer had no words in it".into()))?;
    let told = &value["usage"];
    Ok(Completion {
        text: text.to_owned(),
        model: Some(FILES_MODEL.to_owned()),
        usage: usage(
            FILES_MODEL,
            told["seconds"].as_f64().unwrap_or(seconds),
            (
                told["input_tokens"].as_i64(),
                told["output_tokens"].as_i64(),
            ),
        ),
        truncated: false,
    })
}

// ---- Words while somebody speaks ------------------------------------------------------------------

pub(crate) static LIVE: Protocol = Protocol {
    by: CloudProvider::OpenAi,
    model: LIVE_MODEL,
    rate: 24_000,
    longest: 60,
    call: |http, key, _| call_at(http, LIVE_ENDPOINT, key),
    greeting: Some(session),
    says_ready: false,
    sound: |sound| json!({ "type": "input_audio_buffer.append", "audio": line::in_text(sound) }),
    close: || json!({ "type": "input_audio_buffer.commit" }),
    read,
    refused: |status: StatusCode, detail| openai_direct::request_error(status, detail),
    usage: |seconds, tokens| usage(LIVE_MODEL, seconds, tokens),
};

fn call_at(http: &reqwest::Client, url: &str, key: &str) -> RequestBuilder {
    cloud_openai::bearer(http.get(url), key)
}

/// How OpenAI is to listen: words only, and PM says itself where a passage ends, because this model
/// doesn't look for pauses.
fn session(language: Option<&str>) -> Value {
    let mut transcription = json!({ "model": LIVE_MODEL });
    if let Some(language) = language {
        transcription["languages"] = json!([language]);
    }
    json!({
        "type": "session.update",
        "session": {
            "type": "transcription",
            "audio": { "input": {
                "format": { "type": "audio/pcm", "rate": LIVE.rate },
                "transcription": transcription,
                "turn_detection": null,
            } },
        },
    })
}

fn read(text: &str) -> Result<Option<Event>> {
    let event: Value = serde_json::from_str(text)
        .map_err(|_| Error::Other("OpenAI answered in a way PM doesn't know.".into()))?;
    let word = |of: &Value| of.as_str().unwrap_or_default().to_owned();
    let id = word(&event["item_id"]);
    Ok(Some(match event["type"].as_str().unwrap_or_default() {
        // A passage with too little in it to be one: nothing was said, and nothing is lost.
        "error" if event["error"]["code"] == "input_audio_buffer_commit_empty" => Event::Empty,
        "error" | "conversation.item.input_audio_transcription.failed" => {
            return Err(openai_direct::stream_error(&event["error"]))
        }
        "input_audio_buffer.committed" => Event::Begun { id },
        "conversation.item.input_audio_transcription.delta" => Event::More {
            id,
            text: word(&event["delta"]),
        },
        "conversation.item.input_audio_transcription.completed" => {
            let usage = &event["usage"];
            Event::Whole {
                id,
                text: event["transcript"].as_str().map(str::to_owned),
                seconds: usage["seconds"].as_f64().unwrap_or(0.0).max(0.0),
                tokens: (
                    usage["input_tokens"].as_i64(),
                    usage["output_tokens"].as_i64(),
                ),
            }
        }
        _ => return Ok(None),
    }))
}

#[cfg(test)]
#[path = "openai_speech_tests.rs"]
mod tests;
