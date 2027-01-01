// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

//! What goes to ElevenLabs and what comes back, against a made-up ElevenLabs on this computer.

use super::*;
use crate::error::Billing;
use crate::speech::line::News;
use crate::speech::made_up::{self, each, http, next, next_event, once};

const KEY: &str = "sk_made-up-key-for-a-test";

fn ready() -> Vec<Value> {
    vec![json!({ "message_type": "session_started", "session_id": "1", "config": {} })]
}

async fn listen_at(url: &str, language: Option<&str>) -> Result<Line> {
    let call = call_at(&line::HTTP, url, KEY, language);
    Line::open_with(&LIVE, call, language).await
}

fn class_and_billing(e: &Error) -> (FailureClass, Billing) {
    let f = e.provider_failure().unwrap();
    (f.class, f.billing)
}

#[tokio::test]
async fn a_recording_goes_as_a_form_and_its_words_come_back_priced() {
    let answer = r#"{"language_code":"eng","text":"Buy milk.","words":[
        {"text":"Buy","start":0.1,"end":0.4,"type":"word"},
        {"text":" ","start":0.4,"end":0.5,"type":"spacing"},
        {"text":"milk.","start":0.5,"end":0.9,"type":"word"}]}"#;
    let (url, asked) = once(http("200 OK", answer));
    let (done, words) = transcribe_at(&url, KEY, b"RIFFsound", 3600.0, Some("en"))
        .await
        .unwrap();
    assert_eq!(done.text, "Buy milk.");
    assert_eq!(words, [Word("Buy".into(), 0.1), Word(" milk.".into(), 0.5)]);
    assert!((done.usage.cost.unwrap() - 0.20).abs() < 1e-9);
    let asked = String::from_utf8_lossy(&asked.recv().unwrap()).into_owned();
    assert!(asked.contains(&format!("xi-api-key: {KEY}\r\n")), "{asked}");
    for part in [
        "name=\"model_id\"\r\n\r\nscribe_v3\r\n",
        "name=\"language_code\"\r\n\r\nen\r\n",
        "name=\"tag_audio_events\"\r\n\r\nfalse\r\n",
        "filename=\"speech.wav\"\r\nContent-Type: audio/wav\r\n\r\nRIFFsound\r\n--",
    ] {
        assert!(asked.contains(part), "{part:?} in {asked}");
    }
}

/// The text is what counts: times that aren't its words' own are none.
#[test]
fn a_list_that_is_not_the_text_has_no_words() {
    let list = json!([
        { "text": "你", "start": 0.1, "type": "word" },
        { "text": "好", "start": 0.3, "type": "word" },
    ]);
    let words = [Word("你".into(), 0.1), Word("好".into(), 0.3)];
    assert_eq!(words_of("你好", &list), words);
    for text in ["你", "你好吗", ""] {
        assert!(words_of(text, &list).is_empty(), "{text}");
    }
    assert!(words_of("Hi.", &Value::Null).is_empty());
}

/// The key is in a header of ElevenLabs' own, which would go along to another host. Neither a recording, a
/// line, which the key check opens too, a sentence nor anything about voices goes where a redirect points.
#[tokio::test]
async fn a_redirect_is_not_followed() {
    for what in [
        "recording",
        "line",
        "sentence",
        "voices",
        "library",
        "added voice",
    ] {
        let (elsewhere, reached) = once(http("200 OK", r#"{"text":"Hi."}"#));
        let there = format!("307 Temporary Redirect\r\nlocation: {elsewhere}");
        let (url, asked) = once(http(&there, ""));
        let e = match what {
            "line" => listen_at(&url, None).await.err(),
            "sentence" => say_at(&url, "Hi.", &ANN).await.err(),
            "voices" => voices_at(&url, KEY).await.err(),
            "library" => library_at(&url, KEY, &Wanted::default()).await.err(),
            "added voice" => add_at(&url, KEY, "o9", "v1", "Ben").await.err(),
            _ => transcribe_at(&url, KEY, b"RIFF", 1.0, None).await.err(),
        };
        assert!(e.is_some(), "{what}");
        let asked = String::from_utf8_lossy(&asked.recv().unwrap()).into_owned();
        assert!(asked.contains(KEY), "{asked}");
        let a_moment = std::time::Duration::from_millis(500);
        assert!(reached.recv_timeout(a_moment).is_err(), "{what}");
    }
}

const ANN: How = How {
    voice: "Ann1",
    language: "de",
    before: "",
};

async fn say_at(url: &str, text: &str, how: &How<'_>) -> Result<Coming> {
    speak_at(url, KEY, text, how, &AtomicBool::new(false)).await
}

#[tokio::test]
async fn a_sentence_goes_with_its_voice_and_comes_back_as_plain_sound() {
    let (url, asked) = once(http("200 OK", "abcd"));
    let how = How {
        before: "Guten Morgen. ",
        ..ANN
    };
    let coming = say_at(&url, "[calm] Zwei Termine.", &how).await.unwrap();
    assert_eq!((coming.rate, coming.channels), (24_000, 1));
    assert_eq!(&coming.response.bytes().await.unwrap()[..], b"abcd");
    let asked = String::from_utf8_lossy(&asked.recv().unwrap()).into_owned();
    let (head, body) = asked.split_once("\r\n\r\n").unwrap();
    assert!(
        head.contains("/Ann1/stream?output_format=pcm_24000 "),
        "{head}"
    );
    assert!(head.contains(&format!("xi-api-key: {KEY}")), "{head}");
    assert_eq!(
        serde_json::from_str::<Value>(body).unwrap(),
        json!({
            "text": "[calm] Zwei Termine.",
            "model_id": ALOUD_MODEL,
            "language_code": "de",
            "previous_text": "Guten Morgen.",
        })
    );
}

/// Nobody has said which of it a new model takes, so one that refuses is asked with the words alone, and from
/// then on at once.
#[tokio::test]
async fn what_a_model_does_not_take_is_left_out() {
    let no =
        r#"{"detail":{"status":"unsupported_model","message":"previous_text is not supported"}}"#;
    let how = How {
        before: "Guten Morgen.",
        ..ANN
    };
    let bare = AtomicBool::new(false);
    let (url, asked) = each(vec![
        http("400 Bad Request", no),
        http("200 OK", "ab"),
        http("200 OK", "cd"),
    ]);
    for sound in ["ab", "cd"] {
        let coming = speak_at(&url, KEY, "Hi.", &how, &bare).await.unwrap();
        assert_eq!(
            &coming.response.bytes().await.unwrap()[..],
            sound.as_bytes()
        );
    }
    let asked: Vec<String> = (0..3)
        .map(|_| String::from_utf8_lossy(&asked.recv().unwrap()).into_owned())
        .collect();
    let helped = asked.iter().map(|a| a.contains("previous_text"));
    assert_eq!(helped.collect::<Vec<_>>(), [true, false, false]);

    // Where it isn't that, the first reason is told, and the next sentence is asked for as before.
    let bare = AtomicBool::new(false);
    let odd = r#"{"detail":{"status":"odd","message":"the first"}}"#;
    let (url, _asked) = each(vec![
        http("400 Bad Request", odd),
        http("400 Bad Request", "{}"),
    ]);
    let e = speak_at(&url, KEY, "Hi.", &how, &bare).await.err().unwrap();
    assert!(e.to_string().contains("the first"), "{e}");
    assert!(!bare.load(Ordering::Relaxed));

    // A voice that is gone is gone without the help too, so that isn't asked.
    let gone = r#"{"detail":{"status":"voice_not_found","message":"no"}}"#;
    let (url, asked) = each(vec![http("400 Bad Request", gone), http("200 OK", "ab")]);
    let e = speak_at(&url, KEY, "Hi.", &how, &bare).await.err().unwrap();
    assert_eq!(e.provider_failure().unwrap().class, FailureClass::ModelGone);
    assert!(asked.recv().is_ok());
    assert!(asked.try_recv().is_err());
    assert!(!bare.load(Ordering::Relaxed));
}

#[test]
fn only_the_last_words_from_before_go_along() {
    assert_eq!(last_of("", 10), "");
    assert_eq!(last_of("one two", 10), "one two");
    assert_eq!(last_of("one two three", 10), "two three");
    assert_eq!(last_of("one two three", 9), "three");
    assert_eq!(last_of("eins zwei überübermorgen", 5), "orgen");
    assert_eq!(last_of("明天有两个会议", 3), "个会议");
}

/// An id is part of the address.
#[tokio::test]
async fn a_voice_that_is_no_id_is_not_asked_for() {
    for voice in ["", "../../user", "a/b", "a?b"] {
        let (url, asked) = once(http("200 OK", ""));
        let e = say_at(&url, "Hi.", &How { voice, ..ANN }).await.err();
        let class = e.unwrap().provider_failure().unwrap().class;
        assert_eq!(class, FailureClass::ModelGone, "{voice}");
        assert!(asked.try_recv().is_err());
    }
}

#[tokio::test]
async fn a_voice_that_is_refused_says_what_to_do() {
    for (status, word, class, says) in [
        ("404 Not Found", "", FailureClass::ModelGone, "another one"),
        (
            "400 Bad Request",
            "voice_not_found",
            FailureClass::ModelGone,
            "another one",
        ),
        (
            "402 Payment Required",
            "paid_plan_required",
            FailureClass::NoCredit,
            "accounts that pay",
        ),
        (
            "401 Unauthorized",
            "missing_permissions",
            FailureClass::KeyBad,
            "Text to Speech",
        ),
        (
            "401 Unauthorized",
            "invalid_api_key",
            FailureClass::KeyBad,
            "under Voice",
        ),
    ] {
        let detail = format!(r#"{{"detail":{{"status":"{word}","message":"no"}}}}"#);
        let (url, _asked) = once(http(status, &detail));
        let e = say_at(&url, "Hi.", &ANN).await.err().unwrap();
        assert_eq!(e.provider_failure().unwrap().class, class, "{word}");
        assert!(e.to_string().contains(says), "{word}: {e}");
    }
}

#[tokio::test]
async fn the_accounts_voices_are_listed_with_what_is_said_of_them() {
    let first = r#"{"voices":[
        {"voice_id":"a1","name":" Ann ","description":"Made for stories.",
         "labels":{"gender":"female","age":"middle_aged","accent":"british","descriptive":"calm",
            "use_case":"narrative_story","language":"en"},
         "preview_url":"https://storage.googleapis.com/eleven-public-prod/a1.mp3",
         "verified_languages":[
            {"language":"en","accent":"british"},{"language":"en","accent":"american"},{"language":"de"}]},
        {"voice_id":"b2","name":"Old","is_legacy":true},
        {"name":"Nobody"}],"has_more":true,"next_page_token":"two"}"#;
    let second = r#"{"voices":[
        {"voice_id":"c3","preview_url":"https://example.com/c3.mp3"}],"has_more":false}"#;
    let (url, asked) = each(vec![http("200 OK", first), http("200 OK", second)]);
    let found = voices_at(&url, KEY).await.unwrap();
    assert_eq!(found.id, ALOUD_MODEL);
    let some = |word: &str| Some(word.to_owned());
    assert_eq!(
        found.voices,
        [
            AloudVoice {
                id: "a1".into(),
                name: "Ann".into(),
                languages: vec!["en".into(), "de".into()],
                gender: some("female"),
                age: some("middle_aged"),
                accent: some("british"),
                style: some("calm"),
                good_for: some("narrative_story"),
                about: some("Made for stories."),
                recording: some("https://storage.googleapis.com/eleven-public-prod/a1.mp3"),
                owner: None,
            },
            // PM asks nobody but ElevenLabs for a recording.
            AloudVoice {
                id: "c3".into(),
                name: "c3".into(),
                ..AloudVoice::default()
            },
        ]
    );
    let mut asked = (0..2).map(|_| String::from_utf8_lossy(&asked.recv().unwrap()).into_owned());
    let (one, two) = (asked.next().unwrap(), asked.next().unwrap());
    assert!(one.starts_with("GET /?page_size=100 "), "{one}");
    assert!(
        two.starts_with("GET /?page_size=100&next_page_token=two "),
        "{two}"
    );
}

#[tokio::test]
async fn the_library_is_asked_for_the_kind_that_is_wanted() {
    let list = r#"{"voices":[
        {"public_owner_id":"o9","voice_id":"v1","name":"Ben","gender":"male","age":"old",
         "accent":"scottish","descriptive":"wise","use_case":"conversational","language":"en",
         "description":"A grandfather."},
        {"voice_id":"v2","name":"Of nobody"},
        {"public_owner_id":"../x","voice_id":"v3","name":"Of somewhere else"}],"has_more":true}"#;
    let (url, asked) = once(http("200 OK", list));
    let wanted: Wanted = serde_json::from_value(json!({
        "search": " warm & kind ", "gender": "male", "goodFor": "conversational", "accent": "", "page": 2,
    }))
    .unwrap();
    let shelf = library_at(&url, KEY, &wanted).await.unwrap();
    assert!(shelf.more);
    assert_eq!(shelf.voices.len(), 1);
    let ben = &shelf.voices[0];
    assert_eq!((ben.id.as_str(), ben.owner.as_deref()), ("v1", Some("o9")));
    assert_eq!(ben.languages, ["en"]);
    assert_eq!(ben.style.as_deref(), Some("wise"));
    let asked = String::from_utf8_lossy(&asked.recv().unwrap()).into_owned();
    let line = asked.lines().next().unwrap();
    for part in [
        "page=2",
        "search=warm+%26+kind",
        "gender=male",
        "use_cases=conversational",
        // A dearer voice would get past the daily limit.
        "include_custom_rates=false",
    ] {
        assert!(line.contains(part), "{part}: {line}");
    }
    assert!(!line.contains("accent"), "{line}");
}

#[tokio::test]
async fn a_voice_of_the_library_is_added_under_its_name() {
    let (url, asked) = once(http("200 OK", r#"{"voice_id":"mine1"}"#));
    assert_eq!(add_at(&url, KEY, "o9", "v1", "Ben").await.unwrap(), "mine1");
    let asked = String::from_utf8_lossy(&asked.recv().unwrap()).into_owned();
    assert!(asked.starts_with("POST //o9/v1 "), "{asked}");
    assert!(asked.ends_with(r#"{"new_name":"Ben"}"#), "{asked}");

    for (owner, voice) in [("../voices", "v1"), ("o9", "v1/edit"), ("", "v1")] {
        let (url, asked) = once(http("200 OK", "{}"));
        assert!(add_at(&url, KEY, owner, voice, "Ben").await.is_err());
        assert!(asked.try_recv().is_err());
    }

    let no = r#"{"detail":{"status":"missing_permissions","message":"no"}}"#;
    let (url, _asked) = once(http("401 Unauthorized", no));
    let e = add_at(&url, KEY, "o9", "v1", "Ben").await.unwrap_err();
    assert!(e.to_string().contains("write Voices"), "{e}");
}

/// The word in the answer says more than its status, and neither it nor PM says the key.
#[tokio::test]
async fn a_failure_is_told_in_words_and_cost_nothing() {
    let detail = |status: &str| {
        format!(r#"{{"detail":{{"status":"{status}","message":"{KEY}-0123456789abcdef no"}}}}"#)
    };
    for (status, word, class, says) in [
        (
            "401 Unauthorized",
            "invalid_api_key",
            FailureClass::KeyBad,
            "under Voice",
        ),
        (
            "401 Unauthorized",
            "missing_permissions",
            FailureClass::KeyBad,
            "Allow it",
        ),
        (
            "401 Unauthorized",
            "quota_exceeded",
            FailureClass::NoCredit,
            "no credits",
        ),
        (
            "429 Too Many Requests",
            "anything",
            FailureClass::RateLimited,
            "in a moment",
        ),
        (
            "503 Service Unavailable",
            "",
            FailureClass::Busy,
            "too busy",
        ),
        ("400 Bad Request", "odd", FailureClass::Other, "[key] no"),
    ] {
        let (url, _asked) = once(http(status, &detail(word)));
        let e = transcribe_at(&url, KEY, b"RIFF", 1.0, None)
            .await
            .err()
            .unwrap();
        assert_eq!(e.provider_failure().unwrap().class, class, "{word}");
        let text = e.to_string();
        assert!(text.contains(says) && !text.contains(KEY), "{word}: {text}");
    }
}

#[tokio::test(flavor = "multi_thread")]
async fn a_line_sends_sound_and_brings_words() {
    let (url, told) = made_up::line(ready(), |said| {
        if said["commit"] == true {
            vec![
                json!({ "message_type": "something_new" }),
                json!({ "message_type": "partial_transcript", "text": "Hi" }),
                json!({ "message_type": "committed_transcript", "text": "Hi." }),
            ]
        } else {
            vec![]
        }
    })
    .await;
    let line = listen_at(&url, Some("de")).await.unwrap();
    line.sound(&[1, -2]).unwrap();
    line.close_passage().unwrap();
    let hi = Event::SoFar {
        id: String::new(),
        text: "Hi".into(),
    };
    assert_eq!(next_event(&line), hi, "what doesn't matter was left out");
    assert!(matches!(next_event(&line), Event::Whole { text: Some(t), .. } if t == "Hi."));
    let sound = told.recv().unwrap();
    let is = json!({
        "message_type": "input_audio_chunk", "audio_base_64": "AQD+/w==", "commit": false,
        "sample_rate": 16000,
    });
    assert_eq!(sound, is);
    let end = told.recv().unwrap();
    assert_eq!(
        (&end["audio_base_64"], &end["commit"]),
        (&json!(""), &json!(true))
    );
}

/// The address says all that ElevenLabs needs to know, and the key isn't in it.
#[test]
fn the_call_says_what_pm_wants() {
    let http = reqwest::Client::new();
    let call = |language| {
        let request = (LIVE.call)(&http, KEY, language).build().unwrap();
        assert!(request.headers()["xi-api-key"].is_sensitive());
        request.url().as_str().to_owned()
    };
    let url = "https://api.elevenlabs.io/v1/speech-to-text/realtime?model_id=scribe_v3_live\
               &audio_format=pcm_16000&commit_strategy=manual";
    assert_eq!(call(None), url);
    assert_eq!(call(Some("de")), format!("{url}&language_code=de"));
    assert!(FILES_ENDPOINT.starts_with("https://api.elevenlabs.io/v1/"));
}

/// ElevenLabs takes the line first and looks at the key then. Nobody has said anything yet, so it cost nothing.
#[tokio::test(flavor = "multi_thread")]
async fn a_key_that_isnt_allowed_is_told_before_any_sound() {
    let no = json!({ "message_type": "auth_error", "error": "You must be authenticated" });
    let (url, _told) = made_up::line(vec![no], |_| vec![]).await;
    let e = listen_at(&url, None).await.err().unwrap();
    assert_eq!(
        class_and_billing(&e),
        (FailureClass::KeyBad, Billing::Rejected)
    );
    // Or it doesn't take the line at all.
    let body = r#"{"detail":{"status":"invalid_api_key","message":"Invalid API key"}}"#;
    let (url, _asked) = once(http("403 Forbidden", body));
    let e = listen_at(&url, None).await.err().unwrap();
    assert_eq!(
        class_and_billing(&e),
        (FailureClass::KeyBad, Billing::Rejected)
    );
}

#[tokio::test(flavor = "multi_thread")]
async fn a_failure_on_the_line_ends_it_in_words() {
    let (url, _told) = made_up::line(ready(), |said| {
        let kind = if said["commit"] == true {
            "quota_exceeded"
        } else {
            "input_error"
        };
        vec![json!({ "message_type": kind, "error": "no" })]
    })
    .await;
    let line = listen_at(&url, None).await.unwrap();
    line.sound(&[0]).unwrap();
    assert_eq!(
        next_event(&line),
        Event::Empty,
        "that one is no reason to stop"
    );
    line.close_passage().unwrap();
    let News::Over(e) = next(&line) else {
        panic!("it is over")
    };
    assert_eq!(e.provider_failure().unwrap().class, FailureClass::NoCredit);
}

#[test]
fn a_key_of_another_company_is_never_tried() {
    assert!(well_formed(KEY));
    assert!(well_formed("0123456789abcdef0123456789abcdef"));
    for wrong in [
        "",
        "too short",
        "sk-proj-0123456789abcdef",
        "sk-ant-0123456789abcdef",
        "AIza0123456789abcdef0123",
        "sk_with a space in it 0123",
        "sk_with\na line in it 0123",
    ] {
        assert!(!well_formed(wrong), "{wrong}");
    }
}
