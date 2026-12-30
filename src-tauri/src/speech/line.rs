// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

//! An open line to a company that gives words back while somebody still speaks: one WebSocket, over PM's own
//! HTTP client. What is said on it is each company's own affair, in a [`Protocol`]
//! (`openai_speech.rs`, `elevenlabs_speech.rs`); `cloud.rs` decides what is sent when.

use std::time::Duration;

use futures_util::{SinkExt, StreamExt};
use reqwest::{RequestBuilder, StatusCode};
use serde_json::Value;
use tokio::sync::mpsc;
use tokio_tungstenite::tungstenite::handshake::{client::generate_key, derive_accept_key};
use tokio_tungstenite::tungstenite::protocol::{Role, WebSocketConfig};
use tokio_tungstenite::tungstenite::Message;
use tokio_tungstenite::WebSocketStream;

use crate::error::{Error, FailureClass, Result};
use crate::llm_gateway::CloudProvider;
use crate::openrouter::Usage;

/// How long a company may take to answer the first call.
const CONNECT: Duration = Duration::from_secs(20);
/// The most one answer may be. Far above any words, and a bound for a service that has gone wrong.
const MOST: usize = 1 << 20;
/// How much sound may wait for a slow connection, in pieces of about a tenth of a second.
const WAITING: usize = 300;

/// The words' tokens, for a company that counts them: what went in, and what came out.
pub(crate) type Tokens = (Option<i64>, Option<i64>);

/// How one company wants it.
pub(crate) struct Protocol {
    pub by: CloudProvider,
    pub model: &'static str,
    /// Samples a second it takes.
    pub rate: u32,
    /// How many seconds a passage may last before PM looks for a place to end it.
    pub longest: usize,
    /// The request that opens the line, with the key, in the language named or whichever it hears.
    pub call: fn(&reqwest::Client, &str, Option<&str>) -> RequestBuilder,
    /// Said first, once the line is open.
    pub greeting: Option<fn(Option<&str>) -> Value>,
    /// Whether it says that it is ready, and why not, before it takes any sound.
    pub says_ready: bool,
    /// These samples, as a message.
    pub sound: fn(&[i16]) -> Value,
    /// What was sent since the last time is one passage.
    pub close: fn() -> Value,
    /// One message of the company's: an event that matters, `None` for one that doesn't, or why it is over.
    pub read: fn(&str) -> Result<Option<Event>>,
    /// Why it wouldn't open the line, from the status and what came with it.
    pub refused: fn(StatusCode, &str) -> Error,
    /// What this many seconds of sound cost.
    pub usage: fn(f64, Tokens) -> Usage,
}

/// What a company says about a passage. One without names for them calls each `""`, and is told apart by
/// their order.
#[derive(Debug, Clone, PartialEq)]
pub(crate) enum Event {
    /// The line takes sound from now on.
    Ready,
    /// A passage has its place, before any words of it.
    Begun { id: String },
    /// Words that follow those it had.
    More { id: String, text: String },
    /// All its words so far. They may differ from what came before.
    SoFar { id: String, text: String },
    /// It is whole: these are its words, or those that came are.
    Whole {
        id: String,
        text: Option<String>,
        /// The sound the company has charged for, when it says so.
        seconds: f64,
        tokens: Tokens,
    },
    /// The passage PM closed had nothing in it.
    Empty,
}

/// What comes back over the line. After `Over` there is nothing more.
#[derive(Debug)]
pub(crate) enum News {
    Event(Event),
    Over(Error),
}

/// An open line. Dropping it hangs up.
pub(crate) struct Line {
    pub protocol: &'static Protocol,
    to: mpsc::Sender<String>,
    pub news: std::sync::mpsc::Receiver<News>,
}

impl Line {
    /// Open a line, ready for sound. The caller has asked the daily limit.
    pub async fn open(
        protocol: &'static Protocol,
        key: &str,
        language: Option<&str>,
    ) -> Result<Self> {
        Self::open_with(protocol, (protocol.call)(&HTTP, key, language), language).await
    }

    /// The same, wherever `call` goes.
    pub(crate) async fn open_with(
        protocol: &'static Protocol,
        call: RequestBuilder,
        language: Option<&str>,
    ) -> Result<Self> {
        let ours = generate_key();
        let request = call
            .header(reqwest::header::CONNECTION, "Upgrade")
            .header(reqwest::header::UPGRADE, "websocket")
            .header(reqwest::header::SEC_WEBSOCKET_VERSION, "13")
            .header(reqwest::header::SEC_WEBSOCKET_KEY, &ours);
        let request = crate::wire_mark::send(request);
        let no_answer = || {
            let company = protocol.by.display_name();
            protocol.partway(format!("{company} didn't answer. Try again in a moment."))
        };
        let response = tokio::time::timeout(CONNECT, request)
            .await
            .map_err(|_| no_answer())??;
        let status = response.status();
        if status != StatusCode::SWITCHING_PROTOCOLS {
            let detail =
                crate::cloud_openai::bounded_error_body(&response.text().await.unwrap_or_default());
            return Err((protocol.refused)(status, &detail).with_response_status(status.as_u16()));
        }
        let theirs = response
            .headers()
            .get(reqwest::header::SEC_WEBSOCKET_ACCEPT)
            .and_then(|v| v.to_str().ok());
        if theirs != Some(derive_accept_key(ours.as_bytes()).as_str()) {
            return Err(protocol.hung_up());
        }
        let config = WebSocketConfig::default()
            .max_message_size(Some(MOST))
            .max_frame_size(Some(MOST));
        let mut socket =
            WebSocketStream::from_raw_socket(response.upgrade().await?, Role::Client, Some(config))
                .await;
        if let Some(greeting) = protocol.greeting {
            socket
                .send(Message::text(greeting(language).to_string()))
                .await
                .map_err(|_| protocol.hung_up())?;
        }
        if protocol.says_ready {
            let ready = async {
                loop {
                    match next(&mut socket, protocol).await? {
                        Some(Event::Ready) => return Ok(()),
                        _ => continue,
                    }
                }
            };
            tokio::time::timeout(CONNECT, ready)
                .await
                .map_err(|_| no_answer())?
                // No sound has gone out, so nothing was charged.
                .map_err(|e: Error| e.with_response_status(StatusCode::BAD_REQUEST.as_u16()))?;
        }

        let (to, mut out) = mpsc::channel::<String>(WAITING);
        let (tell, news) = std::sync::mpsc::channel();
        tokio::spawn(async move {
            loop {
                tokio::select! {
                    said = out.recv() => {
                        let Some(said) = said else {
                            // Hung up from this end.
                            break;
                        };
                        if socket.send(Message::text(said)).await.is_err() {
                            let _ = tell.send(News::Over(protocol.hung_up()));
                            return;
                        }
                    }
                    heard = next(&mut socket, protocol) => match heard {
                        Ok(None) => {}
                        Ok(Some(event)) => {
                            if tell.send(News::Event(event)).is_err() {
                                break;
                            }
                        }
                        Err(over) => {
                            let _ = tell.send(News::Over(over));
                            break;
                        }
                    }
                }
            }
            let _ = socket.close(None).await;
        });
        Ok(Self { protocol, to, news })
    }

    /// Send 16-bit samples at the rate the company takes.
    pub fn sound(&self, sound: &[i16]) -> Result<()> {
        self.say(&(self.protocol.sound)(sound))
    }

    /// What was sent since the last time is one passage.
    pub fn close_passage(&self) -> Result<()> {
        self.say(&(self.protocol.close)())
    }

    /// One that goes nowhere: what is sent on it is there to be read.
    #[cfg(test)]
    pub fn to_nobody(protocol: &'static Protocol) -> (Self, mpsc::Receiver<String>) {
        let (to, sent) = mpsc::channel(WAITING);
        let (_, news) = std::sync::mpsc::channel();
        (Self { protocol, to, news }, sent)
    }

    /// One whose other end has hung up, and the way to say why it did.
    #[cfg(test)]
    pub fn broken(protocol: &'static Protocol) -> (Self, std::sync::mpsc::Sender<News>) {
        let (to, _) = mpsc::channel(1);
        let (tell, news) = std::sync::mpsc::channel();
        (Self { protocol, to, news }, tell)
    }

    fn say(&self, what: &Value) -> Result<()> {
        self.to.try_send(what.to_string()).map_err(|e| match e {
            mpsc::error::TrySendError::Full(_) => self.protocol.partway(format!(
                "The connection to {} is too slow for live words. PM stopped listening.",
                self.protocol.by.display_name()
            )),
            mpsc::error::TrySendError::Closed(_) => self.protocol.hung_up(),
        })
    }
}

/// The next message, read. It can be left waiting and asked again: nothing is lost.
async fn next<S>(
    socket: &mut WebSocketStream<S>,
    protocol: &'static Protocol,
) -> Result<Option<Event>>
where
    S: tokio::io::AsyncRead + tokio::io::AsyncWrite + Unpin,
{
    match socket.next().await {
        Some(Ok(Message::Text(text))) => (protocol.read)(&text),
        Some(Ok(Message::Close(_)) | Err(_)) | None => Err(protocol.hung_up()),
        // Pings are answered by the library.
        Some(Ok(_)) => Ok(None),
    }
}

impl Protocol {
    fn partway(&self, words: String) -> Error {
        Error::provider(self.by, FailureClass::StoppedPartway, words)
    }

    fn hung_up(&self) -> Error {
        self.partway(format!(
            "The connection to {} broke off. PM stopped listening.",
            self.by.display_name()
        ))
    }
}

/// 16-bit samples in the form both companies take them.
pub(crate) fn in_text(sound: &[i16]) -> String {
    use base64::Engine as _;
    let bytes: Vec<u8> = sound.iter().flat_map(|s| s.to_le_bytes()).collect();
    base64::engine::general_purpose::STANDARD.encode(bytes)
}

/// A client with no limit on silence: somebody may think for a while. It follows no redirect: a key in a header
/// of the company's own would go along to whatever host that names.
pub(crate) static HTTP: std::sync::LazyLock<reqwest::Client> = std::sync::LazyLock::new(|| {
    reqwest::Client::builder()
        .connect_timeout(CONNECT)
        .redirect(reqwest::redirect::Policy::none())
        .http1_only()
        .build()
        .expect("reqwest client with static timeouts should build")
});

/// A recording and some settings as a form, which is the one shape both companies take: the content type, and
/// the body.
pub(crate) fn form(settings: &[(&str, &str)], wav: &[u8]) -> (String, Vec<u8>) {
    let mut random = [0; 16];
    getrandom::fill(&mut random).expect("the system gives random bytes");
    // Random, so that no sound can hold it.
    let line = format!("pm-{:032x}", u128::from_le_bytes(random));
    let mut body = Vec::with_capacity(wav.len() + 1024);
    for (name, value) in settings {
        body.extend_from_slice(
            format!(
                "--{line}\r\nContent-Disposition: form-data; name=\"{name}\"\r\n\r\n{value}\r\n"
            )
            .as_bytes(),
        );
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
