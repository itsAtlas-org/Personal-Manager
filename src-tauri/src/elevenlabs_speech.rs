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

use std::sync::atomic::{AtomicBool, Ordering};

use reqwest::header::HeaderValue;
use reqwest::{RequestBuilder, StatusCode};
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};

use crate::cloud_openai;
use crate::error::{Error, FailureClass, Result};
use crate::llm_gateway::{attempt_on, CloudProvider};
use crate::openrouter::{AloudModel, AloudVoice, Completion, Usage};
use crate::speech::choice::CloudVoice;
use crate::speech::line::{self, Event, Line, Protocol};
use crate::speech::online_voice::Coming;
use crate::speech::recording;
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
const LIBRARY_ENDPOINT: &str = "https://api.elevenlabs.io/v1/shared-voices";
const ADD_ENDPOINT: &str = "https://api.elevenlabs.io/v1/voices/add";
/// The one it has for conversations: quick, and it says a sentence in the tone in front of it
/// (`speech/tone.rs`).
pub(crate) const ALOUD_MODEL: &str = "eleven_v4_turbo";
/// Dollars for a thousand letters. Its pages of December 2026 name $0.04 and $0.05 for its quick models, and
/// the daily limit is better off with the higher one.
const ALOUD_PRICE: f64 = 0.05;
const ALOUD_RATE: u32 = 24_000;
/// The languages PM tells it. It knows more, and finds out by itself.
const ALOUD_LANGUAGES: &[&str] = &[
    "en", "de", "hi", "zh", "ar", "bg", "cs", "da", "el", "es", "fi", "fr", "hr", "hu", "id", "it",
    "ja", "ko", "ms", "nl", "no", "pl", "pt", "ro", "ru", "sk", "sv", "ta", "tr", "uk", "vi",
];
/// So much of what was read before goes along, in letters.
const BEFORE: usize = 100;

/// How something is to be read.
pub(crate) struct How<'a> {
    /// ElevenLabs' id for it, which is the account's own ([`voices`]).
    pub voice: &'a str,
    /// In two letters.
    pub language: &'a str,
    /// What was read before it.
    pub before: &'a str,
}

/// `voice` with the model PM uses now. One that was chosen with an earlier model of ElevenLabs' goes on with
/// this one: its voices are the account's, whatever the model.
pub(crate) fn of_today(voice: CloudVoice) -> CloudVoice {
    CloudVoice {
        model: ALOUD_MODEL.into(),
        usd_per_thousand: Some(ALOUD_PRICE),
        speeds: None,
        ..voice
    }
}

/// An id is letters and digits. Anything else would be another address.
fn is_an_id(id: &str) -> bool {
    !id.is_empty() && id.chars().all(|c| c.is_ascii_alphanumeric())
}

/// Have `text` read aloud, as plain sound that comes while it is made. The caller has asked the daily limit.
pub(crate) async fn speak(key: &str, text: &str, how: &How<'_>) -> Result<Coming> {
    /// ElevenLabs refuses what helps the model, so PM no longer sends it along.
    static BARE: AtomicBool = AtomicBool::new(false);
    speak_at(ALOUD_ENDPOINT, key, text, how, &BARE).await
}

async fn speak_at(
    url: &str,
    key: &str,
    text: &str,
    how: &How<'_>,
    bare: &AtomicBool,
) -> Result<Coming> {
    if !is_an_id(how.voice) {
        return Err(voice_gone());
    }
    let words = json!({ "text": text, "model_id": ALOUD_MODEL });
    let mut with_help = words.clone();
    if ALOUD_LANGUAGES.contains(&how.language) {
        with_help["language_code"] = how.language.into();
    }
    let before = last_of(how.before.trim(), BEFORE);
    if !before.is_empty() {
        with_help["previous_text"] = before.into();
    }
    let ask = async |body: &Value| {
        let request = line::HTTP
            .post(format!("{url}/{}/stream", how.voice))
            .query(&[("output_format", "pcm_24000")])
            .json(body);
        let sending = crate::wire_mark::send(with_key(request, key));
        tokio::time::timeout(std::time::Duration::from_secs(20), sending)
            .await
            .map_err(|_| Error::Other("ElevenLabs took too long to answer.".into()))?
            .map_err(Error::from)
    };
    let helps = with_help != words && !bare.load(Ordering::Relaxed);
    let first = or_refused(ask(if helps { &with_help } else { &words }).await?).await;
    let response = match first {
        // Not every model takes all of it. A request that is refused costs nothing, so PM asks again without the
        // help, unless ElevenLabs said what it was, such as a voice that is gone.
        Err(why)
            if helps
                && why
                    .provider_failure()
                    .is_some_and(|f| f.class == FailureClass::Other) =>
        {
            let Ok(response) = or_refused(ask(&words).await?).await else {
                return Err(why);
            };
            bare.store(true, Ordering::Relaxed);
            response
        }
        first => first?,
    };
    Ok(Coming {
        response,
        rate: ALOUD_RATE,
        channels: 1,
    })
}

/// The last words of `text`, at most `most` letters.
fn last_of(text: &str, most: usize) -> &str {
    let Some((from, _)) = text.char_indices().rev().nth(most.saturating_sub(1)) else {
        return text;
    };
    let end = &text[from..];
    match end.split_once(char::is_whitespace) {
        Some((_, words)) if from > 0 => words,
        _ => end,
    }
}

/// Open a connection that the next sentence can use, which then doesn't wait for one. Nothing is sent, not
/// even the key, and whatever comes back is no matter.
pub(crate) async fn warm_up() {
    let request = line::HTTP
        .head("https://api.elevenlabs.io/")
        .timeout(std::time::Duration::from_secs(5));
    let _ = request.send().await;
}

// ---- Its voices -----------------------------------------------------------------------------------

/// So many pages of a hundred voices are asked for. More than that nobody looks through.
const PAGES: usize = 10;

/// The account's own voices, as the one model PM uses them with. Nothing is sent but the key.
pub(crate) async fn voices(key: &str) -> Result<AloudModel> {
    voices_at(VOICES_ENDPOINT, key).await
}

async fn voices_at(url: &str, key: &str) -> Result<AloudModel> {
    let (mut voices, mut page) = (Vec::new(), None::<String>);
    for _ in 0..PAGES {
        let request = line::HTTP.get(url).query(&[("page_size", "100")]);
        let request = request.query(&page.as_ref().map(|p| [("next_page_token", p)]));
        let list = asked(with_key(request, key)).await?;
        let found = list["voices"].as_array().into_iter().flatten();
        voices.extend(
            found
                .filter(|v| v["is_legacy"] != true)
                .filter_map(|v| voice_of(v, &v["labels"])),
        );
        page = list["next_page_token"].as_str().map(str::to_owned);
        if list["has_more"] != true || page.is_none() {
            break;
        }
    }
    Ok(AloudModel {
        id: ALOUD_MODEL.into(),
        name: "v4 Turbo".into(),
        maker: Some("ElevenLabs".into()),
        voices,
        languages: ALOUD_LANGUAGES.iter().map(|l| (*l).into()).collect(),
        speeds: None,
        usd_per_thousand: Some(ALOUD_PRICE),
        ends: None,
    })
}

/// What kind of voice somebody looks for in ElevenLabs' library, in its own words.
#[derive(Debug, Default, Clone, Deserialize)]
#[serde(rename_all = "camelCase", default, deny_unknown_fields)]
pub struct Wanted {
    search: Option<String>,
    language: Option<String>,
    gender: Option<String>,
    age: Option<String>,
    accent: Option<String>,
    style: Option<String>,
    good_for: Option<String>,
    page: u32,
}

/// Some of the library's voices, and whether there are more.
#[derive(Debug, Serialize)]
pub struct Shelf {
    voices: Vec<AloudVoice>,
    more: bool,
}

/// The voices people share at ElevenLabs, the ones that are used most first.
pub(crate) async fn library(key: &str, wanted: &Wanted) -> Result<Shelf> {
    library_at(LIBRARY_ENDPOINT, key, wanted).await
}

async fn library_at(url: &str, key: &str, wanted: &Wanted) -> Result<Shelf> {
    let chosen = [
        ("search", &wanted.search),
        ("language", &wanted.language),
        ("gender", &wanted.gender),
        ("age", &wanted.age),
        ("accent", &wanted.accent),
        ("descriptives", &wanted.style),
        ("use_cases", &wanted.good_for),
    ];
    let chosen: Vec<_> = chosen
        .into_iter()
        .filter_map(|(name, value)| Some((name, value.as_deref()?.trim())))
        .filter(|(_, value)| !value.is_empty())
        .collect();
    let request = line::HTTP
        .get(url)
        .query(&[
            ("page_size", "30"),
            ("sort", "usage_character_count_1y"),
            // Its owner asks more for it than PM would count.
            ("include_custom_rates", "false"),
        ])
        .query(&[("page", wanted.page)])
        .query(&chosen);
    let list = asked(with_key(request, key)).await?;
    let voices = list["voices"].as_array().into_iter().flatten();
    Ok(Shelf {
        voices: voices
            .filter_map(|v| {
                let owner = v["public_owner_id"].as_str().filter(|o| is_an_id(o))?;
                Some(AloudVoice {
                    owner: Some(owner.to_owned()),
                    ..voice_of(v, v)?
                })
            })
            .collect(),
        more: list["has_more"] == true,
    })
}

/// Put a voice of the library among the account's own, and say its id there. PM can only speak with those.
pub(crate) async fn add(key: &str, owner: &str, voice: &str, name: &str) -> Result<String> {
    add_at(ADD_ENDPOINT, key, owner, voice, name).await
}

async fn add_at(url: &str, key: &str, owner: &str, voice: &str, name: &str) -> Result<String> {
    if !is_an_id(owner) || !is_an_id(voice) {
        return Err(voice_gone());
    }
    let request = line::HTTP
        .post(format!("{url}/{owner}/{voice}"))
        .json(&json!({ "new_name": name }));
    let response = with_key(request, key)
        .timeout(std::time::Duration::from_secs(20))
        .send()
        .await?;
    let status = response.status();
    if status.is_success() {
        let answer: Value = response.json().await.unwrap_or_default();
        return Ok(answer["voice_id"].as_str().unwrap_or(voice).to_owned());
    }
    let detail = cloud_openai::bounded_error_body(&response.text().await.unwrap_or_default());
    let word = word_of(&detail);
    Err(match (word.as_str(), status.as_u16()) {
        ("missing_permissions", _) | (_, 403) => Error::provider(
            CloudProvider::ElevenLabs,
            FailureClass::KeyBad,
            "Your ElevenLabs key isn't allowed to add a voice. Allow it to write Voices at elevenlabs.io, \
             under API keys, or add the voice there yourself."
                .into(),
        ),
        _ => refused_aloud(status, &detail),
    }
    .with_response_status(status.as_u16()))
}

/// One voice of a list. `kind` holds what is said of it there. Not one whose id is none.
fn voice_of(voice: &Value, kind: &Value) -> Option<AloudVoice> {
    let id = voice["voice_id"].as_str()?.to_owned();
    let said = |of: &Value, name: &str| {
        let word = of[name].as_str().map(str::trim);
        word.filter(|w| !w.is_empty()).map(str::to_owned)
    };
    let first = |names: [&str; 2]| names.iter().find_map(|n| said(kind, n));
    let mut languages: Vec<String> = Vec::new();
    let home = voice["verified_languages"].as_array().into_iter().flatten();
    let home = home.filter_map(|l| said(l, "language"));
    for language in home.chain(said(kind, "language")) {
        if !languages.contains(&language) {
            languages.push(language);
        }
    }
    Some(AloudVoice {
        name: said(voice, "name").unwrap_or_else(|| id.clone()),
        languages,
        gender: said(kind, "gender"),
        age: said(kind, "age"),
        accent: said(kind, "accent"),
        style: first(["descriptive", "description"]),
        good_for: first(["use_case", "use case"]),
        about: said(voice, "description"),
        recording: said(voice, "preview_url").filter(|url| recording::is_one(url)),
        owner: None,
        id,
    })
}

async fn asked(request: RequestBuilder) -> Result<Value> {
    let request = request.timeout(std::time::Duration::from_secs(20));
    Ok(or_refused(request.send().await?).await?.json().await?)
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

/// The word ElevenLabs has for what went wrong.
fn word_of(body: &str) -> String {
    let body: Value = serde_json::from_str(body).unwrap_or_default();
    let detail = &body["detail"];
    let word = detail["status"].as_str().or(detail["code"].as_str());
    word.unwrap_or_default().to_owned()
}

/// The same as [`refused`], where it is about reading aloud.
fn refused_aloud(status: StatusCode, body: &str) -> Error {
    let (class, words) = match (word_of(body).as_str(), status.as_u16()) {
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
