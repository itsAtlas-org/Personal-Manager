// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

//! Speech to words by ElevenLabs (Scribe), with the user's own key: a recording as one request, or words
//! while somebody still speaks, over one WebSocket. And words to speech, a sentence at a time. `speech/cloud.rs`
//! and `speech/online_voice.rs` decide what is sent when; this file only knows how ElevenLabs wants it, as its
//! own kits of December 2026 do it.
//!
//! ElevenLabs answers no chat, so its key has a place of its own in Settings, under Voice. What it does with
//! the sound is up to the account: only an enterprise one can ask for zero retention, and the others say in
//! their account there whether it may learn from what they send. Settings says so where it is chosen.

use reqwest::header::HeaderValue;
use reqwest::{RequestBuilder, StatusCode};
use serde_json::{json, Value};

use crate::cloud_openai;
use crate::error::{Error, FailureClass, Result};
use crate::llm_gateway::{attempt_on, CloudProvider};
use crate::openrouter::{AloudModel, AloudVoice, Completion, Usage};
use crate::speech::line::{self, Event, Line, Protocol};
use crate::speech::online_voice::Coming;
use crate::speech::Word;

const FILES_ENDPOINT: &str = "https://api.elevenlabs.io/v1/speech-to-text";
const LIVE_ENDPOINT: &str = "https://api.elevenlabs.io/v1/speech-to-text/realtime";

pub(crate) const FILES_MODEL: &str = "scribe_v3";
pub(crate) const LIVE_MODEL: &str = "scribe_v3_live";
/// Dollars for a second of sound: $0.20 and $0.22 an hour on 30-12-2026.
const FILES_PRICE: f64 = 0.20 / 3600.0;
const LIVE_PRICE: f64 = 0.22 / 3600.0;

fn usage(price: f64, seconds: f64) -> Usage {
    Usage {
        cost: Some(seconds.max(0.0) * price),
        ..Usage::default()
    }
}

fn with_key(request: RequestBuilder, key: &str) -> RequestBuilder {
    // A key that can't be a header is refused before it is kept ([`well_formed`]).
    let mut key = HeaderValue::from_str(key).unwrap_or_else(|_| HeaderValue::from_static(""));
    key.set_sensitive(true);
    request.header("xi-api-key", key)
}

/// Whether a pasted key is the right shape to try: 20 to 300 visible characters, and not plainly another
/// company's.
pub(crate) fn well_formed(key: &str) -> bool {
    (20..=300).contains(&key.len())
        && key.chars().all(|c| c.is_ascii_graphic())
        && !crate::direct_providers::looks_like_another_providers_key(
            CloudProvider::ElevenLabs,
            key,
        )
}

/// Whether ElevenLabs lets this key turn speech into words, by opening a line and saying nothing: that costs
/// nothing, and asks for no other permission than the one PM needs.
pub(crate) async fn check(key: &str) -> Result<()> {
    let line = Line::open(&LIVE, key, None);
    attempt_on(CloudProvider::ElevenLabs, Some(LIVE_MODEL), line)
        .await
        .map(drop)
}

/// The words in a recording of `seconds`, and when each was said. ONE request; the caller has asked the daily
/// limit.
pub(crate) async fn transcribe(
    key: &str,
    wav: &[u8],
    seconds: f64,
    language: Option<&str>,
) -> Result<(Completion, Vec<Word>)> {
    transcribe_at(FILES_ENDPOINT, key, wav, seconds, language).await
}

async fn transcribe_at(
    url: &str,
    key: &str,
    wav: &[u8],
    seconds: f64,
    language: Option<&str>,
) -> Result<(Completion, Vec<Word>)> {
    let mut settings = vec![
        ("model_id", FILES_MODEL),
        // The words, and not "(laughter)".
        ("tag_audio_events", "false"),
        ("timestamps_granularity", "word"),
    ];
    settings.extend(language.map(|l| ("language_code", l)));
    let (kind, body) = line::form(&settings, wav);
    let request = line::HTTP
        .post(url)
        .timeout(std::time::Duration::from_secs(120))
        .header(reqwest::header::CONTENT_TYPE, kind)
        .body(body);
    let response = crate::wire_mark::send(with_key(request, key)).await?;
    let status = response.status();
    if !status.is_success() {
        let detail = cloud_openai::bounded_error_body(&response.text().await.unwrap_or_default());
        return Err(refused(status, &detail).with_response_status(status.as_u16()));
    }
    let value: Value = response.json().await?;
    let text = value["text"]
        .as_str()
        .ok_or_else(|| Error::Other("ElevenLabs' answer had no words in it".into()))?;
    let words = words_of(text, &value["words"]);
    let answer = Completion {
        text: text.to_owned(),
        model: Some(FILES_MODEL.to_owned()),
        usage: usage(
            FILES_PRICE,
            value["audio_duration_secs"].as_f64().unwrap_or(seconds),
        ),
        truncated: false,
    };
    Ok((answer, words))
}

/// The words of `text` as [`Passage`](crate::speech::Passage) has them, each with the space before it. Its
/// list has the spaces between them too. None when the list isn't the text.
fn words_of(text: &str, list: &Value) -> Vec<Word> {
    let mut words: Vec<Word> = Vec::new();
    let mut gap = "";
    for item in list.as_array().into_iter().flatten() {
        match (item["type"].as_str(), item["start"].as_f64()) {
            (Some("word"), Some(start)) => {
                let piece = item["text"].as_str().unwrap_or_default();
                words.push(Word(format!("{}{piece}", std::mem::take(&mut gap)), start));
            }
            (Some("spacing"), _) if !words.is_empty() => gap = " ",
            _ => {}
        }
    }
    let letters = |text: &str| text.split_whitespace().collect::<String>();
    let joined: String = words.iter().map(|w| w.0.as_str()).collect();
    if letters(&joined) == letters(text) {
        words
    } else {
        Vec::new()
    }
}

// ---- Words while somebody speaks ------------------------------------------------------------------

pub(crate) static LIVE: Protocol = Protocol {
    by: CloudProvider::ElevenLabs,
    model: LIVE_MODEL,
    rate: 16_000,
    // It ends a passage by itself when PM hasn't for a while, at least once a minute, and nothing tells that
    // from the answer to PM's own. So PM is always first.
    longest: 25,
    call: |http, key, language| call_at(http, LIVE_ENDPOINT, key, language),
    greeting: None,
    says_ready: true,
    sound: |sound| chunk(sound, false),
    close: || chunk(&[], true),
    read,
    refused,
    usage: |seconds, _| usage(LIVE_PRICE, seconds),
};

/// Everything ElevenLabs needs to know is in the address. PM says itself where a passage ends, as with every
/// other way to listen.
fn call_at(http: &reqwest::Client, url: &str, key: &str, language: Option<&str>) -> RequestBuilder {
    let request = http.get(url).query(&[
        ("model_id", LIVE_MODEL),
        ("audio_format", "pcm_16000"),
        ("commit_strategy", "manual"),
    ]);
    with_key(request, key).query(&language.map(|l| [("language_code", l)]))
}

fn chunk(sound: &[i16], commit: bool) -> Value {
    json!({
        "message_type": "input_audio_chunk",
        "audio_base_64": line::in_text(sound),
        "commit": commit,
        "sample_rate": LIVE.rate,
    })
}

fn read(text: &str) -> Result<Option<Event>> {
    let event: Value = serde_json::from_str(text)
        .map_err(|_| Error::Other("ElevenLabs answered in a way PM doesn't know.".into()))?;
    let id = String::new;
    let words = || event["text"].as_str().unwrap_or_default().to_owned();
    Ok(Some(
        match event["message_type"].as_str().unwrap_or_default() {
            "session_started" => Event::Ready,
            "partial_transcript" => Event::SoFar {
                id: id(),
                text: words(),
            },
            "committed_transcript" => Event::Whole {
                id: id(),
                text: Some(words()),
                seconds: 0.0,
                tokens: (None, None),
            },
            // Nothing came of what PM sent. After a message it couldn't use the line goes on. After a passage
            // with too little in it to be one, it hangs up, and that ends the line. If that was the last
            // passage, every word is there and nothing went wrong.
            "commit_throttled" | "input_error" => Event::Empty,
            kind => match event["error"].as_str() {
                Some(told) => return Err(failure(None, kind, told)),
                None => return Ok(None),
            },
        },
    ))
}

// ---- Words to speech -------------------------------------------------------------------------------

const ALOUD_ENDPOINT: &str = "https://api.elevenlabs.io/v1/text-to-speech";
const VOICES_ENDPOINT: &str = "https://api.elevenlabs.io/v2/voices";
/// The quick one, which knows [`ALOUD_LANGUAGES`].
pub(crate) const ALOUD_MODEL: &str = "eleven_flash_v2_5";
/// Dollars for a thousand letters, on 01-01-2027 by its API prices.
const ALOUD_PRICE: f64 = 0.05;
const ALOUD_RATE: u32 = 24_000;
/// It refuses any other.
const ALOUD_LANGUAGES: &[&str] = &[
    "en", "de", "hi", "zh", "ar", "bg", "cs", "da", "el", "es", "fi", "fr", "hr", "hu", "id", "it",
    "ja", "ko", "ms", "nl", "no", "pl", "pt", "ro", "ru", "sk", "sv", "ta", "tr", "uk", "vi",
];

/// How a sentence is to be read.
pub(crate) struct How<'a> {
    /// ElevenLabs' id for it, which is the account's own ([`voices`]).
    pub voice: &'a str,
    /// In two letters.
    pub language: &'a str,
    pub speed: f32,
    /// What was read before it.
    pub before: &'a str,
}

/// Have `text` read aloud, as plain sound that comes while it is made. ONE request; the caller has asked the
/// daily limit.
pub(crate) async fn speak(key: &str, text: &str, how: &How<'_>) -> Result<Coming> {
    speak_at(ALOUD_ENDPOINT, key, text, how).await
}

async fn speak_at(url: &str, key: &str, text: &str, how: &How<'_>) -> Result<Coming> {
    // An id is letters and digits. Anything else would be another address.
    if how.voice.is_empty() || !how.voice.chars().all(|c| c.is_ascii_alphanumeric()) {
        return Err(voice_gone());
    }
    let mut body = json!({
        "text": text,
        "model_id": ALOUD_MODEL,
        "voice_settings": { "speed": f64::from((how.speed.clamp(0.7, 1.2) * 100.0).round()) / 100.0 },
    });
    if ALOUD_LANGUAGES.contains(&how.language) {
        body["language_code"] = how.language.into();
    }
    let before: Vec<char> = how.before.trim().chars().collect();
    if !before.is_empty() {
        let last = before.len().saturating_sub(300);
        body["previous_text"] = before[last..].iter().collect::<String>().into();
    }
    let request = line::HTTP
        .post(format!("{url}/{}/stream", how.voice))
        .query(&[("output_format", "pcm_24000")])
        .json(&body);
    let sending = crate::wire_mark::send(with_key(request, key));
    let response = tokio::time::timeout(std::time::Duration::from_secs(20), sending)
        .await
        .map_err(|_| Error::Other("ElevenLabs took too long to answer.".into()))??;
    let response = or_refused(response).await?;
    Ok(Coming {
        response,
        rate: ALOUD_RATE,
        channels: 1,
    })
}

/// The account's own voices, as the one model PM uses them with. Nothing is sent but the key.
pub(crate) async fn voices(key: &str) -> Result<AloudModel> {
    voices_at(VOICES_ENDPOINT, key).await
}

async fn voices_at(url: &str, key: &str) -> Result<AloudModel> {
    let request = line::HTTP
        .get(url)
        .query(&[("page_size", "100")])
        .timeout(std::time::Duration::from_secs(20));
    let response = or_refused(with_key(request, key).send().await?).await?;
    let list: Value = response.json().await?;
    let voices = list["voices"]
        .as_array()
        .into_iter()
        .flatten()
        .filter(|v| v["is_legacy"] != true)
        .filter_map(|v| {
            let id = v["voice_id"].as_str()?.to_owned();
            let home = v["verified_languages"].as_array().into_iter().flatten();
            let mut languages: Vec<String> = home
                .filter_map(|l| l["language"].as_str().map(str::to_owned))
                .collect();
            languages.dedup();
            Some(AloudVoice {
                name: v["name"].as_str().unwrap_or(&id).trim().to_owned(),
                id,
                languages,
            })
        })
        .collect();
    Ok(AloudModel {
        id: ALOUD_MODEL.into(),
        name: "Flash 2.5".into(),
        maker: Some("ElevenLabs".into()),
        voices,
        languages: ALOUD_LANGUAGES.iter().map(|l| (*l).into()).collect(),
        speeds: Some((0.7, 1.2)),
        usd_per_thousand: Some(ALOUD_PRICE),
        ends: None,
    })
}

async fn or_refused(response: reqwest::Response) -> Result<reqwest::Response> {
    let status = response.status();
    if status.is_success() {
        return Ok(response);
    }
    let detail = cloud_openai::bounded_error_body(&response.text().await.unwrap_or_default());
    Err(refused_aloud(status, &detail).with_response_status(status.as_u16()))
}

fn voice_gone() -> Error {
    Error::provider(
        CloudProvider::ElevenLabs,
        FailureClass::ModelGone,
        "ElevenLabs doesn't have this voice in your account any more. Choose another one in Settings, \
         under Voice."
            .into(),
    )
}

/// The same as [`refused`], where it is about reading aloud.
fn refused_aloud(status: StatusCode, body: &str) -> Error {
    let detail: Value = serde_json::from_str(body).unwrap_or_default();
    let detail = &detail["detail"];
    let word = detail["status"].as_str().or(detail["code"].as_str());
    let (class, words) = match (word.unwrap_or_default(), status.as_u16()) {
        ("voice_not_found", _) | (_, 404) => return voice_gone(),
        ("paid_plan_required", _) => (
            FailureClass::NoCredit,
            "ElevenLabs only gives this voice to accounts that pay. Choose another one in Settings, under \
             Voice.",
        ),
        ("missing_permissions", _) | (_, 403) => (
            FailureClass::KeyBad,
            "Your ElevenLabs key isn't allowed to read aloud. Allow Text to Speech and Voices for the key at \
             elevenlabs.io, under API keys.",
        ),
        _ => return refused(status, body),
    };
    Error::provider(CloudProvider::ElevenLabs, class, words.into())
}

// ---- What went wrong ------------------------------------------------------------------------------

/// Why ElevenLabs answered with an error, whose body is `{"detail": {"status": …, "message": …}}`, or a list
/// of what was wrong with the request.
fn refused(status: StatusCode, body: &str) -> Error {
    let body: Value = serde_json::from_str(body).unwrap_or_default();
    let detail = &body["detail"];
    let first = |names: [&str; 2]| names.iter().find_map(|n| detail[*n].as_str());
    failure(
        Some(status.as_u16()),
        first(["status", "code"]).unwrap_or_default(),
        first(["message", "msg"]).unwrap_or_default(),
    )
}

/// The word it uses says more than the status: an account without credits is a 401 like a wrong key.
fn failure(status: Option<u16>, word: &str, told: &str) -> Error {
    use FailureClass::{Busy, KeyBad, ModelGone, NoCredit, Other, RateLimited, StoppedPartway};
    let (class, words) = match (word, status) {
        ("quota_exceeded" | "insufficient_credits", _) | (_, Some(402)) => (
            NoCredit,
            "Your ElevenLabs account has no credits left, or its key has reached its own limit. Look at \
             elevenlabs.io under Usage."
                .into(),
        ),
        ("missing_permissions", _) | (_, Some(403)) => (
            KeyBad,
            "Your ElevenLabs key isn't allowed to turn speech into text. Allow it for the key at \
             elevenlabs.io, under API keys."
                .into(),
        ),
        ("unaccepted_terms", _) => (
            KeyBad,
            "ElevenLabs wants you to accept its terms first. Sign in at elevenlabs.io.".into(),
        ),
        ("model_not_found" | "invalid_model_id", _) => (
            ModelGone,
            "ElevenLabs doesn't offer your account the speech model PM uses. Choose another way in \
             Settings, under Voice."
                .into(),
        ),
        ("rate_limited" | "too_many_concurrent_requests", _) | (_, Some(429)) => (
            RateLimited,
            "ElevenLabs is asked too much with your key at the moment. Try again in a moment.".into(),
        ),
        ("resource_exhausted" | "queue_overflow" | "system_busy", _) | (_, Some(500..)) => (
            Busy,
            "ElevenLabs is too busy at the moment. Try again in a moment.".into(),
        ),
        ("auth_error" | "invalid_api_key", _) | (_, Some(401)) => (
            KeyBad,
            "ElevenLabs doesn't accept your key. Look at it in Settings, under Voice.".into(),
        ),
        ("session_time_limit_exceeded", _) => (
            StoppedPartway,
            "ElevenLabs doesn't listen for longer than this at a time. Press the microphone again to go on."
                .into(),
        ),
        ("insufficient_audio_activity", _) => (
            StoppedPartway,
            "ElevenLabs stopped listening because nobody was speaking.".into(),
        ),
        _ => {
            let told: String = cloud_openai::redact_detail(told).chars().take(200).collect();
            let why = if told.is_empty() {
                "and didn't say why".to_owned()
            } else {
                format!("and said: {told}")
            };
            (Other, format!("ElevenLabs couldn't do that, {why}"))
        }
    };
    Error::provider(CloudProvider::ElevenLabs, class, words)
}

#[cfg(test)]
#[path = "elevenlabs_speech_tests.rs"]
mod tests;
