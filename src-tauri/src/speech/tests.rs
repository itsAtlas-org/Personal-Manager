// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

//! The speech state on an engine that is made up (`SidecarManager::answer_with`), and, asked for by name,
//! on the real one.

use super::*;

type Asked = Arc<Mutex<Vec<(String, Value)>>>;

/// A state in an empty folder, with an engine that answers `reply` to everything it is asked.
fn speech(
    reply: impl Fn(&str, &Value) -> Value + Send + 'static,
) -> (Speech, Asked, tempfile::TempDir) {
    let tmp = tempfile::tempdir().unwrap();
    let speech = Speech::new(tmp.path().join("no-sidecar"), tmp.path().to_path_buf());
    let asked = Asked::default();
    let heard = asked.clone();
    speech.manager().answer_with(move |method, params| {
        heard.lock().unwrap().push((method.into(), params.clone()));
        reply(method, params)
    });
    (speech, asked, tmp)
}

fn fine(method: &str, _: &Value) -> Value {
    match method {
        "feed" => json!({ "done": [{ "text": "One.", "start": 0.1, "end": 0.9 }], "text": "two" }),
        "finish" => json!({ "done": [{ "text": "Two.", "start": 1.5, "end": 2.0 }], "text": "" }),
        _ => json!({}),
    }
}

fn methods(asked: &Asked) -> Vec<String> {
    asked
        .lock()
        .unwrap()
        .iter()
        .map(|(m, _)| m.clone())
        .collect()
}

/// Wait until the job that runs has ended.
fn settle(speech: &Speech) {
    let job = speech.0.job.lock().unwrap();
    let (job, waited) = speech
        .0
        .job_ended
        .wait_timeout_while(job, Duration::from_secs(20), |job| job.is_some())
        .unwrap();
    assert!(job.is_none() && !waited.timed_out(), "the job never ended");
}

impl Heard {
    pub fn saying(text: &str) -> Self {
        Self {
            text: text.into(),
            ..Self::default()
        }
    }
}

impl Passage {
    pub fn of(text: &str) -> Self {
        Self {
            text: text.into(),
            end: 1.0,
            ..Self::default()
        }
    }
}

#[test]
fn with_nothing_here_the_page_is_shown_what_there_is_to_download() {
    let (speech, asked, _tmp) = speech(fine);
    let shown = serde_json::to_value(speech.status()).unwrap();
    assert_eq!(shown["ready"], false);
    assert_eq!(shown["language"], "auto");
    assert_eq!(shown["model"], catalogue::first().id);
    assert_eq!(shown["models"][0]["here"], 0);
    assert_eq!(shown["models"][0]["whole"], false);
    assert!(shown["models"][0]["bytes"].as_u64().unwrap() > 600_000_000);
    assert!(shown["job"].is_null() && shown["trial"].is_null() && shown["trouble"].is_null());
    // Neither looking nor asking to listen starts anything.
    assert_eq!(speech.listen().err(), Some(Trouble::NotHere));
    assert!(asked.lock().unwrap().is_empty());
}

#[test]
fn what_was_chosen_is_kept_on_this_computer() {
    let (speech, _, tmp) = speech(fine);
    speech.choose_language("de-DE").unwrap();
    assert!(speech.choose_language("tlh").is_err());
    assert!(speech.choose_model("no-such-model").is_err());
    let again = Speech::new(tmp.path().join("x"), tmp.path().to_path_buf());
    assert_eq!(again.language(catalogue::first()), "de-DE");

    // One that no model on the list knows, and a file that isn't one.
    std::fs::write(
        tmp.path().join(SETTINGS_FILE),
        br#"{"language":"tlh","model":"gone","x":1}"#,
    )
    .unwrap();
    let again = Speech::new(tmp.path().join("x"), tmp.path().to_path_buf());
    assert_eq!(again.language(again.model()), AUTO);
    std::fs::write(tmp.path().join(SETTINGS_FILE), b"\0\0").unwrap();
    let again = Speech::new(tmp.path().join("x"), tmp.path().to_path_buf());
    assert_eq!(again.model().id, catalogue::first().id);
}

#[test]
fn whose_voice_it_is_matters_only_when_the_user_wants_it() {
    let (speech, _, tmp) = speech(fine);
    let shown = |speech: &Speech| serde_json::to_value(speech.status()).unwrap();
    let first = shown(&speech);
    assert_eq!(first["ownVoice"]["whole"], false);
    assert!(first["knowsVoice"] == false && first["onlyMe"] == false);
    speech.choose_only_me(true).unwrap();
    // It stays on without the voice, or PM would listen to everybody again and not say so.
    let again = Speech::new(tmp.path().join("x"), tmp.path().to_path_buf());
    let after = shown(&again);
    assert!(after["knowsVoice"] == false && after["onlyMe"] == true);

    // Nor does it go off with a file that is gone or can't be read, while PM knows the voice.
    let file = tmp.path().join(SETTINGS_FILE);
    std::fs::write(tmp.path().join(crate::voice_profile::FILENAME), b"sealed").unwrap();
    let only_me = || Speech::new(tmp.path().join("x"), tmp.path().to_path_buf()).only_me();
    std::fs::write(&file, b"{}").unwrap();
    assert!(!only_me(), "it was never switched on");
    std::fs::write(&file, b"\0\0").unwrap();
    assert!(only_me());
    std::fs::remove_file(&file).unwrap();
    assert!(only_me());
}

#[test]
fn a_session_hears_and_says() {
    let (speech, asked, _tmp) = speech(fine);
    let model = catalogue::first();
    let mut session = speech.listen_in(model, "en-GB").unwrap();
    let heard = session.hear(&[1, -2]).unwrap();
    assert_eq!(
        (heard.done[0].text.as_str(), heard.text.as_str()),
        ("One.", "two")
    );
    assert_eq!(session.finish().unwrap().done[0].start, 1.5);
    drop(session);
    let asked = asked.lock().unwrap();
    assert_eq!(asked[0].0, "start");
    assert_eq!(asked[0].1["language"], "en-GB");
    assert_eq!(asked[0].1["model"], model.id);
    assert_eq!(asked[1].1["audio"], "AQD+/w==");
    assert_eq!(asked[1].1["session"], asked[0].1["session"]);
    // It was finished, so there is nothing to cancel.
    assert_eq!(asked.len(), 3);
}

#[test]
fn a_session_that_is_dropped_is_cancelled_and_one_that_failed_is_left_alone() {
    let (speech, asked, _tmp) = speech(|method, params| match method {
        "feed" => json!({ "error": "gone", "error_kind": "no_session" }),
        _ => fine(method, params),
    });
    let model = catalogue::first();
    drop(speech.listen_in(model, AUTO).unwrap());
    assert_eq!(methods(&asked), ["start", "cancel"]);

    let mut session = speech.listen_in(model, AUTO).unwrap();
    assert_eq!(session.hear(&[0]), Err(Trouble::Lost));
    assert_eq!(session.hear(&[0]), Err(Trouble::Lost));
    drop(session);
    assert_eq!(methods(&asked), ["start", "cancel", "start", "feed"]);
    assert!(speech.0.listening.lock().unwrap().sessions.is_empty());
}

#[test]
fn the_engine_rests_only_once_nobody_has_listened_for_a_while() {
    let (speech, _, _tmp) = speech(fine);
    let moves = |s: &Speech| s.0.listening.lock().unwrap().moves;
    let session = speech.listen_in(catalogue::first(), AUTO).unwrap();
    assert!(!speech.rest(moves(&speech)), "somebody is speaking");
    drop(session);
    let planned = moves(&speech);
    drop(speech.listen_in(catalogue::first(), AUTO).unwrap());
    assert!(!speech.rest(planned), "somebody spoke since");
    assert!(speech.rest(moves(&speech)));
}

#[test]
fn an_engine_that_cannot_be_set_up_says_why_and_a_second_press_is_refused_meanwhile() {
    let (speech, _, _tmp) = speech(fine);
    let id = &catalogue::first().id;
    {
        // The job waits for its turn at the engine's settings, which this holds.
        let _busy = speech.0.settings.lock().unwrap();
        speech.remove(id).unwrap();
        assert!(speech.install(id).is_err());
    }
    settle(&speech);
    // The folder with the engine's own files isn't there.
    speech.install(id).unwrap();
    settle(&speech);
    let shown = speech.status();
    let why = shown.trouble.unwrap();
    assert!(why.contains("sidecar"), "{why}");
    assert_eq!(shown.trouble_with, Some(id.as_str()));
    // The next one begins with a clean slate.
    speech.remove(id).unwrap();
    settle(&speech);
    assert_eq!(speech.status().trouble, None);
}

#[test]
fn removing_the_last_model_takes_the_engine_with_it() {
    let (speech, _, _tmp) = speech(fine);
    let model = catalogue::first();
    let part = model.part_dir(&speech.models_dir());
    std::fs::create_dir_all(part.join("test_wavs")).unwrap();
    std::fs::write(part.join("tokens.txt"), b"abc").unwrap();
    std::fs::create_dir_all(speech.dir().join("venv")).unwrap();
    assert_eq!(speech.status().models[0].weights.here, 3);
    speech.choose_language("fr-FR").unwrap();
    speech.remove(&model.id).unwrap();
    settle(&speech);
    let shown = speech.status();
    assert_eq!((shown.models[0].weights.here, shown.trouble), (0, None));
    assert!(!speech.dir().exists());
    assert_eq!(shown.language, "fr-FR", "what was chosen stays");
}

#[test]
fn a_voice_goes_by_itself_and_the_engine_stays_for_the_others() {
    let (speech, _, _tmp) = speech(fine);
    let (voice, model) = (&catalogue::voices()[0], catalogue::first());
    for (part, files) in [
        (voice.part_dir(&speech.models_dir()), &voice.files),
        (model.part_dir(&speech.models_dir()), &model.files),
    ] {
        let file = part.join(&files[0].path);
        std::fs::create_dir_all(file.parent().unwrap()).unwrap();
        std::fs::write(file, b"abc").unwrap();
    }
    assert!(!speech.status().voices.is_empty());
    speech.remove(&voice.id).unwrap();
    settle(&speech);
    assert_eq!(speech.status().trouble, None);
    assert!(!voice.part_dir(&speech.models_dir()).exists());
    assert!(model.part_dir(&speech.models_dir()).exists());
    speech.remove(&model.id).unwrap();
    settle(&speech);
    assert!(!speech.dir().exists());
}

#[test]
fn nothing_is_removed_while_somebody_is_listened_to() {
    let (speech, _, _tmp) = speech(fine);
    let model = catalogue::first();
    std::fs::create_dir_all(model.part_dir(&speech.models_dir())).unwrap();
    let session = speech.listen_in(model, AUTO).unwrap();
    speech.remove(&model.id).unwrap();
    settle(&speech);
    let why = speech.status().trouble.unwrap();
    assert!(why.contains("listening"), "{why}");
    assert!(speech.dir().exists());
    drop(session);
    speech.remove(&model.id).unwrap();
    settle(&speech);
    assert!(!speech.dir().exists());
}

#[test]
fn a_try_of_what_is_not_here_says_so() {
    let (speech, asked, _tmp) = speech(fine);
    speech.try_it().unwrap();
    settle(&speech);
    assert_eq!(speech.status().trouble, Some(Trouble::NotHere.to_string()));
    assert!(asked.lock().unwrap().is_empty());
}

#[test]
fn only_a_try_of_the_chosen_model_is_shown() {
    let (speech, _, _tmp) = speech(fine);
    let tried = |model: &str| Trial {
        model: model.into(),
        day: "2026-12-30".into(),
        verdict: trial::Verdict::KeepsUp,
        load_ms: 1,
        first_word_ms: None,
        delay_ms: 1,
        longest_delay_ms: 1,
        busy_percent: 1,
        cores_tenths: 1,
        memory_bytes: None,
        words_wrong: 0,
        words: 1,
        rewrites: 0,
    };
    speech
        .change_settings(|s| s.trial = Some(tried("an older one")))
        .unwrap();
    assert!(speech.status().trial.is_none());
    speech
        .change_settings(|s| s.trial = Some(tried(&catalogue::first().id)))
        .unwrap();
    assert!(speech.status().trial.is_some());
}

/// The real engine on this computer, from the install to the sandbox. `#[ignore]` because it installs the
/// speech engine's packages. With `PM_SPEECH_SMOKE_MODEL=1` it also downloads the model (680 MB) unless the
/// folder has it, and tries it, as the button in Settings does. `PM_SPEECH_SMOKE_ID` names another model of
/// the list than the first:
///   PM_SPEECH_SMOKE_DATA=/some/empty/folder cargo test --manifest-path src-tauri/Cargo.toml --lib \
///     the_real_engine -- --ignored --nocapture
#[test]
#[ignore = "installs the speech engine's packages; run by rust-os.yml and by hand"]
fn the_real_engine_installs_runs_confined_and_keeps_to_itself() {
    // A panic and not a return, which would pass having proved nothing.
    let data = PathBuf::from(
        std::env::var("PM_SPEECH_SMOKE_DATA").expect("set PM_SPEECH_SMOKE_DATA to a folder for it"),
    );
    let sidecar = Path::new(env!("CARGO_MANIFEST_DIR")).join("../sidecar");
    let speech = Speech::new(sidecar.canonicalize().unwrap(), data);
    speech.set_up().unwrap();
    assert!(speech.manager().is_ready());

    let ok = speech.call("worker_selftest", json!({})).unwrap();
    assert_eq!(ok["ok"], true);
    let confined = serde_json::to_string(&speech.manager().sandbox_report()).unwrap();
    println!("sandbox: {confined}");
    assert!(!confined.contains("\"unconfined\""), "{confined}");
    let net = speech.manager().net_selftest().unwrap();
    println!("network: {net}");
    assert_eq!(net["blocked"], true, "{net}");
    println!("used: {}", speech.call("stats", json!({})).unwrap());

    if std::env::var("PM_SPEECH_SMOKE_MODEL").as_deref() != Ok("1") {
        return;
    }
    let watch = |what: &str| {
        let mut last = String::new();
        while let Some(job) = speech.status().job {
            let now = format!("{:?} {}%", job.phase, 100 * job.here / job.of.max(1));
            if now != last && !now.ends_with(['1', '2', '3', '4', '6', '7', '8', '9']) {
                println!("{what}: {now} {}", job.heard);
                last = now;
            }
            std::thread::sleep(Duration::from_millis(100));
        }
        speech.status().trouble
    };
    if let Ok(id) = std::env::var("PM_SPEECH_SMOKE_ID") {
        speech.choose_model(&id).unwrap();
    }
    let install = || {
        speech.install(&speech.model().id).unwrap();
        watch("install")
    };
    let mut trouble = install();
    // Computers in a data centre share an address, and so the number of files it may ask for.
    for _ in 0..5 {
        if trouble != Some(download::Fault::Busy.to_string()) {
            break;
        }
        std::thread::sleep(Duration::from_secs(60));
        trouble = install();
    }
    assert_eq!(trouble, None);
    speech.try_it().unwrap();
    assert_eq!(watch("try"), None);
    let trial = speech.status().trial.unwrap();
    println!("{}", serde_json::to_string_pretty(&trial).unwrap());
    assert_ne!(trial.verdict, trial::Verdict::WrongWords);
    speech.end_everything();
}

/// From a microphone to words, as a text box gets them: speak for some seconds once it says "Open". By hand
/// (`rust-os.yml` leaves out what is called so), on a data folder that has the engine and the model
/// (`the_real_engine…` above makes one):
///   PM_SPEECH_SMOKE_DATA=/that/folder cargo test … by_hand_spoken -- --ignored --nocapture
#[test]
#[ignore = "needs a microphone, somebody who speaks, and the real engine"]
fn by_hand_spoken_into_a_microphone_becomes_words() {
    use super::dictation::{Dictation, Event};
    let data =
        PathBuf::from(std::env::var("PM_SPEECH_SMOKE_DATA").expect("set PM_SPEECH_SMOKE_DATA"));
    let sidecar = Path::new(env!("CARGO_MANIFEST_DIR")).join("../sidecar");
    let speech = Speech::new(sidecar.canonicalize().unwrap(), data);
    let dictation = Dictation::default();
    let (tell, told) = std::sync::mpsc::channel();
    let began = Instant::now();
    let listener = speech.clone();
    let id = dictation.begin(
        super::microphone::Microphone::open,
        move || listener.listen(),
        None,
        move |event| tell.send((began.elapsed(), event)).is_ok(),
    );
    let mut words = Vec::new();
    let mut stopped = false;
    for (at, event) in told {
        if !matches!(event, Event::Level { .. }) {
            println!("{:>6} ms {event:?}", at.as_millis());
        }
        match event {
            Event::Words { done, .. } => words.extend(done),
            Event::Over { why, .. } => {
                assert_eq!(why, None);
                break;
            }
            _ => {}
        }
        if !stopped && began.elapsed() > Duration::from_secs(20) {
            stopped = true;
            dictation.stop(id);
        }
    }
    println!("{}", words.join(" "));
    assert!(!words.is_empty());
    assert!(!dictation.is_on());
    speech.end_everything();
}
