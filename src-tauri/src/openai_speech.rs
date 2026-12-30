// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

//! Speech to words by OpenAI, with the user's own key: a recording as one request, or words while somebody
//! still speaks, over one WebSocket (`gpt-live-transcribe`). `speech/cloud.rs` decides what is sent when;
//! this file only knows how OpenAI wants it.
//!
//! The same terms as OpenAI's chat (`openai_direct.rs`): not zero data retention. Settings says so where it
//! is chosen.

use base64::Engine as _;
use futures_util::{SinkExt, StreamExt};
use serde_json::{json, Value};
use tokio::sync::mpsc;
use tokio_tungstenite::tungstenite::handshake::{client::generate_key, derive_accept_key};
use tokio_tungstenite::tungstenite::protocol::{Role, WebSocketConfig};
use tokio_tungstenite::tungstenite::Message;
use tokio_tungstenite::WebSocketStream;

use crate::cloud_openai;
use crate::error::{Error, FailureClass, Result};
use crate::llm_gateway::CloudProvider;
use crate::openai_direct;
use crate::openrouter::{Completion, Usage};

const FILES_ENDPOINT: &str = "https://api.openai.com/v1/audio/transcriptions";
const LIVE_ENDPOINT: &str = "https://api.openai.com/v1/realtime?intent=transcription";

/// The models OpenAI names for each in its own kit of 30-12-2026: the ones before them end on 26-02-2027.
pub(crate) const FILES_MODEL: &str = "gpt-transcribe";
pub(crate) const LIVE_MODEL: &str = "gpt-live-transcribe";
/// Dollars for a second of sound: $0.0045 and $0.017 a minute on 30-12-2026.
const FILES_PRICE: f64 = 0.0045 / 60.0;
const LIVE_PRICE: f64 = 0.017 / 60.0;

/// The one rate the live service takes.
pub(crate) const LIVE_RATE: u32 = 24_000;
/// How long OpenAI may take to answer the first call.
const CONNECT: std::time::Duration = std::time::Duration::from_secs(20);
/// The most one answer may be. Far above any words, and a bound for a service that has gone wrong.
const MOST: usize = 1 << 20;
/// How much sound may wait for a slow connection, in pieces of about a tenth of a second.
const WAITING: usize = 300;

/// What `seconds` of sound cost, as PM logs it.
pub(crate) fn usage(model: &str, seconds: f64, tokens: (Option<i64>, Option<i64>)) -> Usage {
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
    let (kind, body) = form(wav, language);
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

/// The recording and the settings as a form, which is the one shape this endpoint takes.
fn form(wav: &[u8], language: Option<&str>) -> (String, Vec<u8>) {
    // Random, so that no sound can hold it.
    let line = format!("pm-{:032x}", u128::from_le_bytes(rand_bytes()));
    let mut body = Vec::with_capacity(wav.len() + 1024);
    let mut field = |name: &str, value: &str| {
        body.extend_from_slice(
            format!(
                "--{line}\r\nContent-Disposition: form-data; name=\"{name}\"\r\n\r\n{value}\r\n"
            )
            .as_bytes(),
        );
    };
    field("model", FILES_MODEL);
    field("response_format", "json");
    if let Some(language) = language {
        field("languages[]", language);
    }
    body.extend_from_slice(
        format!(
            "--{line}\r\nContent-Disposition: form-data; name=\"file\"; filename=\"speech.wav\"\r\n\
             Content-Type: audio/wav\r\n\r\n"
        )
        .as_bytes(),
    );
    body.extend_from_slice(wav);
    body.extend_from_slice(format!("\r\n--{line}--\r\n").as_bytes());
    (format!("multipart/form-data; boundary={line}"), body)
}

fn rand_bytes() -> [u8; 16] {
    let mut bytes = [0; 16];
    getrandom::fill(&mut bytes).expect("the system gives random bytes");
    bytes
}

// ---- Words while somebody speaks ------------------------------------------------------------------

/// What comes back over the line. After `Over` there is nothing more.
#[derive(Debug)]
pub(crate) enum News {
    Event(Value),
    Over(Error),
}

/// An open line to OpenAI. Dropping it hangs up.
pub(crate) struct Line {
    to: mpsc::Sender<String>,
    pub news: std::sync::mpsc::Receiver<News>,
}

impl Line {
    /// Send 16-bit samples at [`LIVE_RATE`].
    pub fn sound(&self, sound: &[i16]) -> Result<()> {
        let bytes: Vec<u8> = sound.iter().flat_map(|s| s.to_le_bytes()).collect();
        let audio = base64::engine::general_purpose::STANDARD.encode(bytes);
        self.say(&json!({ "type": "input_audio_buffer.append", "audio": audio }))
    }

    /// What was sent since the last time is one passage.
    pub fn close_passage(&self) -> Result<()> {
        self.say(&json!({ "type": "input_audio_buffer.commit" }))
    }

    /// One whose other end has hung up, and the way to say why it did.
    #[cfg(test)]
    pub fn broken() -> (Self, std::sync::mpsc::Sender<News>) {
        let (to, _) = mpsc::channel(1);
        let (tell, news) = std::sync::mpsc::channel();
        (Self { to, news }, tell)
    }

    fn say(&self, what: &Value) -> Result<()> {
        self.to.try_send(what.to_string()).map_err(|e| match e {
            mpsc::error::TrySendError::Full(_) => partway(
                "The connection to OpenAI is too slow for live words. PM stopped listening.",
            ),
            mpsc::error::TrySendError::Closed(_) => hung_up(),
        })
    }
}

fn partway(words: &str) -> Error {
    Error::provider(
        CloudProvider::OpenAi,
        FailureClass::StoppedPartway,
        words.into(),
    )
}

fn hung_up() -> Error {
    partway("The connection to OpenAI broke off. PM stopped listening.")
}

/// A client with no limit on silence: somebody may think for a while.
static HTTP: std::sync::LazyLock<reqwest::Client> = std::sync::LazyLock::new(|| {
    reqwest::Client::builder()
        .connect_timeout(CONNECT)
        .http1_only()
        .build()
        .expect("reqwest client with static timeouts should build")
});

/// Open a line, ready for sound. The caller has asked the daily limit.
pub(crate) async fn listen(key: &str, language: Option<&str>) -> Result<Line> {
    listen_at(LIVE_ENDPOINT, key, language).await
}

async fn listen_at(url: &str, key: &str, language: Option<&str>) -> Result<Line> {
    let ours = generate_key();
    let request = HTTP
        .get(url)
        .header(reqwest::header::CONNECTION, "Upgrade")
        .header(reqwest::header::UPGRADE, "websocket")
        .header(reqwest::header::SEC_WEBSOCKET_VERSION, "13")
        .header(reqwest::header::SEC_WEBSOCKET_KEY, &ours);
    let request = crate::wire_mark::send(cloud_openai::bearer(request, key));
    let response = tokio::time::timeout(CONNECT, request)
        .await
        .map_err(|_| partway("OpenAI didn't answer. Try again in a moment."))??;
    let status = response.status();
    if status != reqwest::StatusCode::SWITCHING_PROTOCOLS {
        let detail = cloud_openai::bounded_error_body(&response.text().await.unwrap_or_default());
        return Err(
            openai_direct::request_error(status, &detail).with_response_status(status.as_u16())
        );
    }
    let theirs = response
        .headers()
        .get(reqwest::header::SEC_WEBSOCKET_ACCEPT)
        .and_then(|v| v.to_str().ok());
    if theirs != Some(derive_accept_key(ours.as_bytes()).as_str()) {
        return Err(hung_up());
    }
    let config = WebSocketConfig::default()
        .max_message_size(Some(MOST))
        .max_frame_size(Some(MOST));
    let mut socket =
        WebSocketStream::from_raw_socket(response.upgrade().await?, Role::Client, Some(config))
            .await;
    socket
        .send(Message::text(session(language).to_string()))
        .await
        .map_err(|_| hung_up())?;

    let (to, mut out) = mpsc::channel::<String>(WAITING);
    let (tell, news) = std::sync::mpsc::channel();
    tokio::spawn(async move {
        loop {
            tokio::select! {
                said = out.recv() => {
                    let Some(said) = said else {
                        // Hung up from this end.
                        let _ = socket.close(None).await;
                        return;
                    };
                    if socket.send(Message::text(said)).await.is_err() {
                        let _ = tell.send(News::Over(hung_up()));
                        return;
                    }
                }
                heard = socket.next() => {
                    let over = match heard {
                        Some(Ok(Message::Text(text))) => match read(&text) {
                            Ok(Some(event)) => {
                                if tell.send(News::Event(event)).is_err() {
                                    let _ = socket.close(None).await;
                                    return;
                                }
                                continue;
                            }
                            Ok(None) => continue,
                            Err(e) => e,
                        },
                        // Pings are answered by the library.
                        Some(Ok(Message::Close(_)) | Err(_)) | None => hung_up(),
                        Some(Ok(_)) => continue,
                    };
                    let _ = tell.send(News::Over(over));
                    let _ = socket.close(None).await;
                    return;
                }
            }
        }
    });
    Ok(Line { to, news })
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
                "format": { "type": "audio/pcm", "rate": LIVE_RATE },
                "transcription": transcription,
                "turn_detection": null,
            } },
        },
    })
}

/// One message: an event that matters, `None` for one that doesn't, or why it is over.
fn read(text: &str) -> Result<Option<Value>> {
    let event: Value = serde_json::from_str(text)
        .map_err(|_| Error::Other("OpenAI answered in a way PM doesn't know.".into()))?;
    match event["type"].as_str().unwrap_or_default() {
        "error" => {
            // A passage with too little in it to be one: nothing was said, and nothing is lost.
            if event["error"]["code"] == "input_audio_buffer_commit_empty" {
                return Ok(Some(event));
            }
            Err(openai_direct::stream_error(&event["error"]))
        }
        "conversation.item.input_audio_transcription.failed" => {
            Err(openai_direct::stream_error(&event["error"]))
        }
        "input_audio_buffer.committed"
        | "conversation.item.input_audio_transcription.delta"
        | "conversation.item.input_audio_transcription.completed" => Ok(Some(event)),
        _ => Ok(None),
    }
}

#[cfg(test)]
#[path = "openai_speech_tests.rs"]
mod tests;
