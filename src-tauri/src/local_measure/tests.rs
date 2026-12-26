// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

use super::*;
use std::future::Future;
use std::sync::atomic::AtomicUsize;
use std::sync::{Arc, Mutex};

use serde_json::Value;
use tokio::time::{sleep, sleep_until, Instant};

use crate::openai_compat::{ResidentModel, TokenSource};

const BASE: &str = "http://127.0.0.1:11434";
const MODEL: &str = "hf.co/unsloth/gemma-4-12b-it-GGUF:Q3_K_M";
const CHATS_OWN: &str = "llama3.2:1b";
const KEY: &str = "00112233445566778899aabbccddeeff00112233445566778899aabbccddeeff";

/// An open store with Local AI on.
fn world() -> (tempfile::TempDir, AppState) {
    let dir = tempfile::tempdir().unwrap();
    let state = AppState::for_tests(dir.path(), KEY);
    state.local_ai.set_local_ai_on(true);
    (dir, state)
}

/// How the pretend server answers `/api/ps`.
#[derive(Clone, Copy)]
enum Ps {
    /// With what it has loaded.
    Lists,
    NoRoute,
    Silent,
}

type Reply = (Duration, LocalResult<BenchSample>);

/// The world a job runs in: a server that takes [`LOAD`] to load the model and [`REPLY`] for a reply,
/// a power supply, and the real store.
struct Fake<'a> {
    state: &'a AppState,
    ps: Mutex<Ps>,
    loaded: Mutex<Vec<String>>,
    /// How long reply number `n` takes and what it is. The warm-up is 0.
    replies: Box<dyn Fn(usize) -> Reply + Send + Sync + 'a>,
    /// What reading number `n` of the power supply says.
    power: Box<dyn Fn(usize) -> PowerSource + Send + Sync + 'a>,
    powered: AtomicUsize,
    can_be_kept: bool,
    /// The length of every reply that was asked for.
    asked: Mutex<Vec<u32>>,
}

const LOAD: Duration = Duration::from_secs(5);
const REPLY: Duration = Duration::from_secs(10);
/// With nothing in the way: the load, the warm-up, and three rests and replies.
const ALL_OF_IT: Duration = Duration::from_secs(5 + 10 + 3 * (45 + 10));

/// A moment in each thing a measurement does once it has the lane, in seconds from its start.
const LOADING: u64 = 3;
const FIRST_REST: u64 = 30;
const FIRST_RUN: u64 = 65;
const SECOND_REST: u64 = 90;
const LAST_RUN: u64 = 175;
const MOMENTS: [u64; 5] = [LOADING, FIRST_REST, FIRST_RUN, SECOND_REST, LAST_RUN];

fn sample(tokens: u32) -> BenchSample {
    BenchSample {
        tokens,
        token_source: TokenSource::Usage,
        pieces: Some(tokens),
        gen_time: REPLY,
        thought: false,
        cut: false,
    }
}

fn failure(kind: LocalFailKind) -> LocalResult<BenchSample> {
    Err(LocalFailure {
        kind,
        detail: String::new(),
    })
}

impl<'a> Fake<'a> {
    fn new(state: &'a AppState) -> Self {
        Fake {
            state,
            ps: Mutex::new(Ps::Lists),
            loaded: Mutex::new(vec!["someone-elses:latest".to_string()]),
            replies: Box::new(|_| (REPLY, Ok(sample(301)))),
            power: Box::new(|_| PowerSource::Ac),
            powered: AtomicUsize::new(0),
            can_be_kept: true,
            asked: Mutex::new(Vec::new()),
        }
    }

    fn asked(&self) -> Vec<u32> {
        self.asked.lock().unwrap().clone()
    }
}

impl Outside for Fake<'_> {
    async fn known(&self) -> Option<Known> {
        self.can_be_kept.then(|| Known {
            device: "this-computer".to_string(),
            hw: Hardware {
                gpu_name: Some("Some Card".to_string()),
                vram_gb: Some(8.0),
                gpu_bandwidth_gbps: Some(384.0),
                ..Hardware::default()
            },
            gpu_driver: None,
            version: Some("0.33.0".to_string()),
        })
    }

    async fn loaded(&self) -> PsAnswer {
        let row = |model: &String| ResidentModel {
            model: model.clone(),
            size_gb: 7.0,
            size_vram_gb: 7.0,
            context_length: None,
        };
        match *self.ps.lock().unwrap() {
            Ps::NoRoute => PsAnswer::NoRoute,
            Ps::Silent => PsAnswer::Unknown,
            Ps::Lists => PsAnswer::Resident(self.loaded.lock().unwrap().iter().map(row).collect()),
        }
    }

    async fn window(&self) -> Option<WindowInfo> {
        None
    }

    async fn reply(&self, max_tokens: u32) -> LocalResult<BenchSample> {
        let number = {
            let mut asked = self.asked.lock().unwrap();
            asked.push(max_tokens);
            asked.len() - 1
        };
        let (takes, reply) = (self.replies)(number);
        if number == 0 && reply.is_ok() {
            sleep(LOAD).await;
            self.loaded.lock().unwrap().push(MODEL.to_string());
        }
        sleep(takes).await;
        reply
    }

    async fn power(&self) -> PowerSource {
        (self.power)(self.powered.fetch_add(1, Ordering::SeqCst))
    }

    fn with_store(&self, write: impl FnOnce(&Connection) -> Ending) -> Option<Ending> {
        let conn = self.state.conn().ok()?;
        Some(write(&conn))
    }
}

fn job() -> Job {
    Job {
        base_url: BASE.to_string(),
        model: MODEL.to_string(),
        tag: Some(tag(MODEL)),
        chat_model: None,
    }
}

fn tag(name: &str) -> OllamaTag {
    OllamaTag {
        name: name.to_string(),
        size_bytes: 5_690_831_667,
        quant: None,
        parameter_size_b: Some(11.91),
        remote: false,
    }
}

/// Take a measurement as the command's own task does, with `meanwhile` going on beside it. Answers
/// with how it ended and how long it took.
async fn take(fake: &Fake<'_>, job: Job, meanwhile: impl Future<Output = ()>) -> (End, Duration) {
    let rt = &fake.state.local_ai;
    let guard = rt.begin_measure("gemma").expect("nothing else is running");
    let guard = guard.started();
    let start = Instant::now();
    let measured = async {
        let end = run(rt, &guard, &job, fake).await;
        (end, start.elapsed())
    };
    let ((end, took), ()) = tokio::join!(measured, meanwhile);
    guard.finish(end.ending, end.detail.clone());

    let snap = rt.active_measure().expect("how it ended");
    assert!(!snap.running);
    assert_eq!(snap.ending, Some(end.ending));
    assert_eq!(rt.slot.in_flight(), 0, "the model is free again");
    (end, took)
}

async fn nothing() {}

async fn after(secs: u64) {
    sleep(Duration::from_secs(secs)).await;
}

fn stored(state: &AppState) -> Option<String> {
    db::get_setting(&state.conn().unwrap(), SPEED_MEASUREMENTS_KEY).unwrap()
}

/// How many measurements the store has.
fn kept(state: &AppState) -> usize {
    stored(state).map_or(0, |row| {
        let row: Value = serde_json::from_str(&row).unwrap();
        row["sessions"].as_array().unwrap().len()
    })
}

/// A finished one, for what happens to it next.
fn session() -> Session {
    let hw = Hardware::default();
    local_bench::session(&Facts {
        measured_at: chrono::Utc::now(),
        device: Some("this-computer".to_string()),
        hw: &hw,
        fit_hw: &local_ai::fit_hardware(&hw),
        gpu_driver: None,
        base_url: BASE,
        version: None,
        model: MODEL,
        tag: None,
        loaded: &PsAnswer::Unknown,
        loaded_after: &PsAnswer::Unknown,
        window: None,
        samples: &[sample(301), sample(301), sample(301)],
        power: &[PowerSource::Ac],
    })
    .expect("long enough to time")
}

// --- the protocol ------------------------------------------------------------------------------

#[tokio::test(start_paused = true)]
async fn one_load_and_three_rested_runs_make_one_result() {
    let (_dir, state) = world();
    let fake = Fake::new(&state);
    let rt = &state.local_ai;
    let watch = async {
        let start = Instant::now();
        for (at, phase, run) in [
            (LOADING, Phase::Loading, 0),
            (FIRST_REST, Phase::Resting, 1),
            (FIRST_RUN, Phase::Running, 1),
            (SECOND_REST, Phase::Resting, 2),
            (LAST_RUN, Phase::Running, 3),
        ] {
            sleep_until(start + Duration::from_secs(at)).await;
            let snap = rt.active_measure().unwrap();
            assert!(snap.running && snap.ending.is_none());
            assert_eq!((snap.phase, snap.run, snap.runs), (phase, run, 3), "{at}");
            assert_eq!(rt.slot.in_flight(), 1, "one claim on the lane, rests too");
        }
    };
    let (end, took) = take(&fake, job(), watch).await;

    assert_eq!(end.ending, Ending::Done);
    // Nothing had run since the launch, so there was nothing to wait for either.
    assert_eq!(took, ALL_OF_IT);
    assert_eq!(fake.asked(), [16, 300, 300, 300]);
    assert_eq!(fake.powered.load(Ordering::SeqCst), 5);
    let row: Value = serde_json::from_str(&stored(&state).unwrap()).unwrap();
    assert_eq!(row["v"], 1);
    let session = &row["sessions"][0];
    assert_eq!(session["runs"].as_array().unwrap().len(), 3);
    assert_eq!(session["median_tps"], 30.0);
    assert_eq!(session["residency"], "resident");
    assert_eq!(session["device"], "this-computer");
}

#[tokio::test(start_paused = true)]
async fn it_waits_for_pms_other_work_and_gives_up_after_five_minutes() {
    let (_dir, state) = world();
    let slot = &state.local_ai.slot;

    // It looks once a second, so each of these ends between two looks.
    let almost = |secs| sleep(Duration::from_secs(secs) - Duration::from_millis(500));

    // A reply that is being written.
    let fake = Fake::new(&state);
    let (_, (end, took)) = tokio::join!(
        slot.run_background(Lane::Background, almost(20)),
        take(&fake, job(), nothing())
    );
    assert_eq!(end.ending, Ending::Done);
    assert_eq!(took, Duration::from_secs(20) + ALL_OF_IT);

    // Work that is on its way to the model.
    let fake = Fake::new(&state);
    let hold = slot.hold();
    let (end, took) = take(&fake, job(), async {
        almost(50).await;
        assert!(fake.asked().is_empty(), "still waiting");
        let snap = state.local_ai.active_measure().unwrap();
        assert_eq!((snap.phase, snap.run), (Phase::Waiting, 0));
        drop(hold);
    })
    .await;
    assert_eq!(end.ending, Ending::Done);
    assert_eq!(took, Duration::from_secs(50) + ALL_OF_IT);

    let fake = Fake::new(&state);
    let hold = slot.hold();
    let (end, took) = take(&fake, job(), nothing()).await;
    drop(hold);
    assert_eq!(end.ending, Ending::WaitTimeout);
    assert_eq!(took, MEASURE_WAIT_TIMEOUT);
    assert!(fake.asked().is_empty());
    assert_eq!(kept(&state), 2, "only the first two");
}

/// Each reply has a limit, the first a longer one, since the model may have to be loaded for it.
#[tokio::test(start_paused = true)]
async fn a_server_that_fails_leaves_no_result() {
    let (_dir, state) = world();
    let hangs = || (Duration::from_secs(3600), Ok(sample(301)));
    let good = || (REPLY, Ok(sample(301)));
    let refuses = || (Duration::ZERO, failure(LocalFailKind::Refused));

    let first = |reply: Reply| {
        let reply = Mutex::new(Some(reply));
        Fake {
            replies: Box::new(move |_| reply.lock().unwrap().take().unwrap()),
            ..Fake::new(&state)
        }
    };
    let (end, took) = take(&first(hangs()), job(), nothing()).await;
    assert_eq!(end.ending, Ending::ServerFailed);
    assert_eq!(took, tunables::LOCAL_TEST_TOTAL_TIMEOUT);
    let why = end.detail.expect("why it never loaded");
    assert!(why.contains("didn't respond in time"), "{why}");

    let (end, _) = take(&first(refuses()), job(), nothing()).await;
    assert_eq!(end.ending, Ending::ServerFailed);
    let why = end.detail.expect("why it never loaded");
    assert!(why.contains("is the server running?"), "{why}");
    assert_eq!(state.local_ai.active_measure().unwrap().detail, Some(why));

    // It ran the model a moment ago, so what went wrong since is no reason it can't.
    let fake = Fake {
        replies: Box::new(move |n| if n == 2 { hangs() } else { good() }),
        ..Fake::new(&state)
    };
    let (end, took) = take(&fake, job(), nothing()).await;
    assert_eq!((end.ending, end.detail), (Ending::ServerFailed, None));
    assert_eq!(
        took,
        LOAD + REPLY + (REST + REPLY) + (REST + local_bench::RUN_TIMEOUT)
    );
    assert_eq!(kept(&state), 0);
}

#[tokio::test(start_paused = true)]
async fn a_reply_too_short_to_time_ends_it_at_once() {
    let (_dir, state) = world();
    let fake = Fake {
        replies: Box::new(|_| (REPLY, Ok(sample(40)))),
        ..Fake::new(&state)
    };
    let (end, _) = take(&fake, job(), nothing()).await;
    assert_eq!(end.ending, Ending::TooShort);
    assert_eq!(
        fake.asked(),
        [16, 300],
        "the other two would change nothing"
    );
    assert_eq!(kept(&state), 0);
}

/// The page can only grey its button out for a battery it knows about, and it may be unplugged later.
#[tokio::test(start_paused = true)]
async fn the_battery_stops_it_and_not_knowing_does_not() {
    let (_dir, state) = world();
    let on_battery_at = |reading: usize| Fake {
        power: Box::new(move |n| {
            if n == reading {
                PowerSource::Battery
            } else {
                PowerSource::Ac
            }
        }),
        ..Fake::new(&state)
    };
    // Before the load, before each run, and after the last one.
    for (reading, replies) in [(0, 0), (1, 1), (2, 2), (3, 3), (4, 4)] {
        let fake = on_battery_at(reading);
        let (end, _) = take(&fake, job(), nothing()).await;
        assert_eq!(end.ending, Ending::Unplugged, "{reading}");
        assert_eq!(fake.asked().len(), replies, "{reading}");
    }
    assert_eq!(kept(&state), 0);

    let fake = Fake {
        power: Box::new(|_| PowerSource::Unknown),
        ..Fake::new(&state)
    };
    assert_eq!(
        take(&fake, job(), nothing()).await.0.ending,
        Ending::Done,
        "a desktop computer may have nothing to ask"
    );
    let row: Value = serde_json::from_str(&stored(&state).unwrap()).unwrap();
    assert_eq!(row["sessions"][0]["power"]["worst"], "unknown");
}

// --- what stops it -----------------------------------------------------------------------------

#[tokio::test(start_paused = true)]
async fn a_chat_takes_the_model_at_once_and_nothing_is_kept() {
    let (_dir, state) = world();
    for at in MOMENTS {
        let fake = Fake::new(&state);
        let chat = async {
            after(at).await;
            let asked = Instant::now();
            state
                .local_ai
                .slot
                .run_foreground(async {
                    assert_eq!(asked.elapsed(), Duration::ZERO, "the chat waited, {at}");
                    after(20).await;
                })
                .await;
        };
        let (end, took) = take(&fake, job(), chat).await;
        assert_eq!(end.ending, Ending::Chat, "{at}");
        assert_eq!(took, Duration::from_secs(at));
        assert_eq!(kept(&state), 0, "{at}");
    }
}

#[tokio::test(start_paused = true)]
async fn whatever_stops_it_stops_it_where_it_stands() {
    let (_dir, state) = world();
    let rt = &state.local_ai;
    let stops: [(&str, &dyn Fn(), Ending); 6] = [
        (
            "cancel",
            &|| assert!(rt.stop_measure(StopReason::Cancelled)),
            Ending::Cancelled,
        ),
        (
            "another server",
            &|| assert!(rt.stop_measure(StopReason::ServerChanged)),
            Ending::ServerChanged,
        ),
        (
            "release now",
            &|| assert!(rt.stop_measure(StopReason::Released)),
            Ending::Released,
        ),
        (
            "the switch",
            &|| assert!(rt.set_local_ai_on(false)),
            Ending::SwitchedOff,
        ),
        // Off and on again before the job had looked, with what `set_local_ai_enabled` does between.
        (
            "the switch, twice",
            &|| {
                rt.set_local_ai_on(false);
                rt.forget_measure(StopReason::SwitchedOff);
                rt.set_local_ai_on(true);
            },
            Ending::SwitchedOff,
        ),
        // The first to stop it is the one that is told of.
        (
            "two of them",
            &|| {
                rt.stop_measure(StopReason::Released);
                rt.forget_measure(StopReason::ServerChanged);
            },
            Ending::Released,
        ),
    ];
    for (what, stop, ending) in stops {
        // Waiting for the lane, and everywhere in it.
        for (at, waiting) in MOMENTS
            .map(|at| (at, false))
            .into_iter()
            .chain([(40, true)])
        {
            let fake = Fake::new(&state);
            let hold = waiting.then(|| rt.slot.hold());
            let (end, took) = take(&fake, job(), async {
                after(at).await;
                stop();
            })
            .await;
            drop(hold);
            rt.set_local_ai_on(true);
            assert_eq!(end.ending, ending, "{what} at {at}");
            assert_eq!(took, Duration::from_secs(at), "{what}");
            assert_eq!(kept(&state), 0, "{what} at {at}");
        }
    }
}

/// A stop that comes before the job has begun, while the command was still asking the server.
#[tokio::test(start_paused = true)]
async fn a_measurement_stopped_before_it_began_asks_for_nothing() {
    let (_dir, state) = world();
    let rt = &state.local_ai;
    let guard = rt.begin_measure("gemma").unwrap();
    rt.forget_measure(StopReason::ServerChanged);
    let guard = guard.started();
    let fake = Fake::new(&state);
    let end = run(rt, &guard, &job(), &fake).await;
    assert_eq!(end.ending, Ending::ServerChanged);
    assert!(fake.asked().is_empty());
    assert_eq!(fake.powered.load(Ordering::SeqCst), 0);
}

#[tokio::test(start_paused = true)]
async fn a_panic_in_the_job_leaves_nothing_running() {
    let (_dir, state) = world();
    let state = Arc::new(state);
    let job_of = Arc::clone(&state);
    let task = tokio::spawn(async move {
        let guard = job_of.local_ai.begin_measure("gemma").unwrap().started();
        let fake = Fake {
            replies: Box::new(|_| panic!("on purpose, in the job")),
            ..Fake::new(&job_of)
        };
        let end = run(&job_of.local_ai, &guard, &job(), &fake).await;
        guard.finish(end.ending, end.detail);
    });
    assert!(task.await.unwrap_err().is_panic());

    let snap = state.local_ai.active_measure().unwrap();
    assert!(!snap.running);
    assert_eq!(snap.ending, Some(Ending::ServerFailed));
    let (end, _) = take(&Fake::new(&state), job(), nothing()).await;
    assert_eq!(end.ending, Ending::Done, "and the next one runs");
}

// --- the breakers ------------------------------------------------------------------------------

/// Both of them, one strike short of resting the model: a success, a failure, a timeout, a chat and a
/// stop all leave them exactly there.
#[tokio::test(start_paused = true)]
async fn it_never_moves_a_breaker() {
    type Case = (&'static str, Reply, Option<u64>, Ending);
    let good = || (REPLY, Ok(sample(301)));
    let refused = (Duration::ZERO, failure(LocalFailKind::Refused));
    let hangs = (Duration::from_secs(3600), Ok(sample(301)));
    let cases: [Case; 5] = [
        ("done", good(), None, Ending::Done),
        ("refused", refused, None, Ending::ServerFailed),
        ("timeout", hangs, None, Ending::ServerFailed),
        ("chat", good(), Some(FIRST_REST), Ending::Chat),
        ("cancel", good(), Some(SECOND_REST), Ending::Cancelled),
    ];
    for (what, reply, stopped_at, ending) in cases {
        let (_dir, state) = world();
        let rt = &state.local_ai;
        for _ in 1..tunables::COOLDOWN_FAILURE_THRESHOLD {
            rt.record(CallOutcome::Strike);
            rt.record_background_failure(&LocalFailKind::Timeout);
        }

        let reply = Mutex::new(Some(reply));
        let fake = Fake {
            replies: Box::new(|_| reply.lock().unwrap().take().unwrap_or_else(good)),
            ..Fake::new(&state)
        };
        let (end, _) = take(&fake, job(), async {
            let Some(at) = stopped_at else { return };
            after(at).await;
            if ending == Ending::Chat {
                rt.slot.run_foreground(nothing()).await;
            } else {
                rt.stop_measure(StopReason::Cancelled);
            }
        })
        .await;
        assert_eq!(end.ending, ending, "{what}");

        // No strike more.
        assert!(rt.available() && rt.background_available(), "{what}");
        assert_eq!(rt.last_reachable(), Some(false), "{what}");
        // And none taken away: one real one each is still the last.
        rt.record_background_failure(&LocalFailKind::Timeout);
        assert!(rt.available() && !rt.background_available(), "{what}");
        rt.record(CallOutcome::Strike);
        assert!(!rt.available(), "{what}");
    }
}

// --- never the cloud, never spending -----------------------------------------------------------

/// The names after each `module::` in a source, those in a `use` list too.
fn named_from(source: &str, module: &str) -> Vec<String> {
    let word = |s: &str| -> String {
        s.chars()
            .take_while(|c| c.is_alphanumeric() || *c == '_')
            .collect()
    };
    source
        .match_indices(module)
        .flat_map(|(at, _)| {
            let rest = &source[at + module.len()..];
            match rest.strip_prefix('{') {
                Some(list) => list[..list.find('}').unwrap()]
                    .split(',')
                    .map(|name| word(name.trim()))
                    .collect(),
                None => vec![word(rest)],
            }
        })
        .filter(|name| !name.is_empty())
        .collect()
}

#[test]
fn the_job_names_nothing_that_could_reach_the_cloud_or_spend() {
    let job = include_str!("../local_measure.rs");
    let numbers = include_str!("../local_bench.rs");
    for (file, source) in [("local_measure.rs", job), ("local_bench.rs", numbers)] {
        for word in [
            "resolve",
            "complete",
            "openrouter",
            "direct_",
            "log_usage",
            "usage_log",
        ] {
            assert!(!source.contains(word), "{file} names {word}");
        }
    }
    // Of the two modules that do talk to models, only what this job is allowed. Another name here
    // needs the same question asked of it.
    let allowed = [
        (
            "llm_gateway::",
            &[
                "self",
                "Role",
                "LOCAL_CHAT_MODEL_KEY",
                "local_failure_to_error",
                "routing_word",
                "ping_status",
            ][..],
        ),
        (
            "openai_compat::",
            &[
                "self",
                "BenchSample",
                "LocalFailKind",
                "LocalFailure",
                "LocalResult",
                "OllamaTag",
                "PsAnswer",
                "WindowInfo",
                "bench_stream",
                "model_in",
                "names_a_cloud_model",
                "ollama_ps",
                "ollama_tags",
                "ollama_version",
                "probe_live",
                "server_version",
            ][..],
        ),
    ];
    for (module, allowed) in allowed {
        let named = named_from(job, module);
        assert!(named.len() > 3, "{module}: {named:?}");
        for name in named {
            assert!(allowed.contains(&name.as_str()), "{module}{name}");
        }
    }
    assert!(named_from(numbers, "llm_gateway::").is_empty());
}

/// Every way of asking, with one thing wrong each time and then with everything else wrong too.
#[test]
fn a_server_elsewhere_and_a_cloud_model_are_refused_whatever_else_is_true() {
    let local = tag(MODEL);
    let handed_on = OllamaTag {
        remote: true,
        ..tag("my-model:latest")
    };
    let fine = Asked {
        server: Server::At(BASE),
        model: MODEL,
        listing: Listing::Row(&local),
        downloading: false,
        busy: None,
        power: PowerSource::Ac,
    };
    assert_eq!(refusal(&fine), None);

    for downloading in [false, true] {
        for busy in [None, Some(Busy::Testing), Some(Busy::Measuring)] {
            for power in [PowerSource::Ac, PowerSource::Unknown, PowerSource::Battery] {
                let fine = Asked {
                    downloading,
                    busy,
                    power,
                    ..fine
                };
                for elsewhere in ["http://192.168.1.20:11434", "https://models.example.org"] {
                    let asked = Asked {
                        server: Server::At(elsewhere),
                        ..fine
                    };
                    assert_eq!(refusal(&asked), Some(ELSEWHERE));
                }
                for listing in [Listing::NotAsked, Listing::NoList, Listing::Row(&local)] {
                    let asked = Asked {
                        model: "gpt-oss:120b-cloud",
                        listing,
                        ..fine
                    };
                    assert_eq!(refusal(&asked), Some(CLOUD_MODEL));
                }
                let asked = Asked {
                    model: "my-model:latest",
                    listing: Listing::Row(&handed_on),
                    ..fine
                };
                assert_eq!(refusal(&asked), Some(CLOUD_MODEL));
                let asked = Asked {
                    listing: Listing::Missing,
                    ..fine
                };
                assert_eq!(refusal(&asked), Some(NOT_LISTED));
            }
        }
    }
}

/// What the person can do something about first comes first, and what will pass by itself last.
#[test]
fn the_refusals_come_in_order() {
    let handed_on = OllamaTag {
        remote: true,
        ..tag(MODEL)
    };
    let mut asked = Asked {
        server: Server::Unset,
        model: "nomic-embed-text:latest",
        listing: Listing::Row(&handed_on),
        downloading: true,
        busy: Some(Busy::Testing),
        power: PowerSource::Battery,
    };
    assert_eq!(refusal(&asked), Some(NO_SERVER));
    asked.server = Server::Refused;
    assert_eq!(refusal(&asked), Some(local_ai::CALL_TIME_REFUSAL));
    asked.server = Server::At("http://192.168.1.20:11434");
    assert_eq!(refusal(&asked), Some(ELSEWHERE));
    asked.server = Server::At(BASE);
    assert_eq!(refusal(&asked), Some(EMBEDDER));
    asked.model = MODEL;
    assert_eq!(refusal(&asked), Some(CLOUD_MODEL));
    asked.listing = Listing::NoList;
    assert_eq!(refusal(&asked), Some(DOWNLOADING));
    asked.downloading = false;
    assert_eq!(refusal(&asked), Some(TESTING));
    asked.busy = Some(Busy::Measuring);
    assert_eq!(refusal(&asked), Some(MEASURING));
    asked.busy = None;
    assert_eq!(refusal(&asked), Some(ON_BATTERY));
    asked.power = PowerSource::Unknown;
    assert_eq!(refusal(&asked), None);
}

/// An Ollama that answers `/api/ps` only once the warm-up is done, and never listed the model.
#[tokio::test(start_paused = true)]
async fn a_model_that_was_never_listed_gets_no_more_than_the_warm_up() {
    let (_dir, state) = world();
    let fake = Fake {
        ps: Mutex::new(Ps::Silent),
        ..Fake::new(&state)
    };
    let unlisted = Job { tag: None, ..job() };
    let (end, _) = take(&fake, unlisted, async {
        after(LOADING).await;
        *fake.ps.lock().unwrap() = Ps::Lists;
    })
    .await;
    assert_eq!(end.ending, Ending::ServerFailed);
    assert_eq!(fake.asked(), [WARMUP_TOKENS]);
}

/// An Ollama that was too busy to list its models when the button was pressed, and answers now. The one
/// that was picked may be its cloud's, so it is asked nothing.
#[tokio::test(start_paused = true)]
async fn a_model_that_was_never_listed_is_never_asked() {
    let (_dir, state) = world();
    let fake = Fake::new(&state);
    let unlisted = || Job { tag: None, ..job() };
    let (end, _) = take(&fake, unlisted(), nothing()).await;
    assert_eq!(end.ending, Ending::ServerFailed);
    assert!(fake.asked().is_empty());

    // A server with no such route has no such cloud.
    let fake = Fake {
        ps: Mutex::new(Ps::NoRoute),
        ..Fake::new(&state)
    };
    let (end, _) = take(&fake, unlisted(), nothing()).await;
    assert_eq!(end.ending, Ending::Done);
}

// --- whose load it is --------------------------------------------------------------------------

#[tokio::test(start_paused = true)]
async fn pm_owns_the_load_only_when_the_server_said_it_was_not_there() {
    for (what, ps, already, owned) in [
        ("not there", Ps::Lists, false, true),
        ("already there", Ps::Lists, true, false),
        ("no such route", Ps::NoRoute, false, false),
        ("no answer", Ps::Silent, false, false),
    ] {
        let (_dir, state) = world();
        let rt = &state.local_ai;
        let fake = Fake {
            ps: Mutex::new(ps),
            ..Fake::new(&state)
        };
        if already {
            fake.loaded.lock().unwrap().push(MODEL.to_string());
        }
        let (end, _) = take(&fake, job(), nothing()).await;
        assert_eq!(end.ending, Ending::Done, "{what}");
        assert_eq!(rt.is_pm_loaded(BASE, MODEL), owned, "{what}");
        assert_eq!(
            rt.has_no_unload_route(BASE),
            matches!(ps, Ps::NoRoute),
            "{what}"
        );
        let said = matches!(ps, Ps::Lists).then_some(true);
        assert_eq!(rt.cached_resident(BASE, MODEL), said, "{what}");
    }
}

/// A server that has answered nothing yet may be a proxy whose own server is away.
#[tokio::test(start_paused = true)]
async fn no_unload_route_is_remembered_only_of_a_server_that_answers() {
    let (_dir, state) = world();
    let fake = Fake {
        ps: Mutex::new(Ps::NoRoute),
        replies: Box::new(|_| (Duration::ZERO, failure(LocalFailKind::ClientError(404)))),
        ..Fake::new(&state)
    };
    let (end, _) = take(&fake, job(), nothing()).await;
    assert_eq!(end.ending, Ending::ServerFailed);
    assert!(!state.local_ai.has_no_unload_route(BASE));
}

#[tokio::test(start_paused = true)]
async fn a_stopped_run_gives_up_a_load_that_never_happened() {
    // While it was loading; once it had; and while it was loading, when the server then won't say.
    for (what, at, silent, owned) in [
        ("never loaded", LOADING, false, false),
        ("loaded", FIRST_REST, false, true),
        ("can't tell", LOADING, true, true),
    ] {
        let (_dir, state) = world();
        let rt = &state.local_ai;
        let fake = Fake::new(&state);
        let (end, _) = take(&fake, job(), async {
            after(at).await;
            assert!(rt.is_pm_loaded(BASE, MODEL), "claimed before it was asked");
            if silent {
                *fake.ps.lock().unwrap() = Ps::Silent;
            }
            rt.stop_measure(StopReason::Cancelled);
        })
        .await;
        assert_eq!(end.ending, Ending::Cancelled);
        assert_eq!(rt.is_pm_loaded(BASE, MODEL), owned, "{what}");
    }
}

/// A chat or a background job on the same model has just marked it for itself: the load is theirs to
/// account for now, and the mark is what lets PM free it.
#[tokio::test(start_paused = true)]
async fn a_stopped_load_leaves_the_mark_to_other_work_on_the_model() {
    let (_dir, state) = world();
    let rt = &state.local_ai;
    let fake = Fake::new(&state);
    let (end, _) = take(&fake, job(), async {
        after(LOADING).await;
        // In the slot, waiting for the lane, when the measurement lets go of it.
        tokio::join!(
            rt.slot
                .run_background(Lane::Background, sleep(Duration::from_secs(20))),
            async { rt.stop_measure(StopReason::Cancelled) },
        );
    })
    .await;
    assert_eq!(end.ending, Ending::Cancelled);
    assert!(rt.is_pm_loaded(BASE, MODEL));
}

#[tokio::test(start_paused = true)]
async fn it_warns_when_chats_own_model_may_have_to_load_again() {
    let (_dir, state) = world();
    for (what, chat_model, loaded, warns) in [
        ("chat's own, loaded", Some(CHATS_OWN), true, true),
        ("chat's own, not loaded", Some(CHATS_OWN), false, false),
        ("the one that is measured", Some(MODEL), true, false),
        ("chat uses the cloud", None, true, false),
    ] {
        let fake = Fake::new(&state);
        if loaded {
            let mut models = fake.loaded.lock().unwrap();
            models.extend([CHATS_OWN.to_string(), MODEL.to_string()]);
        }
        let job = Job {
            chat_model: chat_model.map(str::to_string),
            ..job()
        };
        take(&fake, job, async {
            after(LOADING).await;
            let snap = state.local_ai.active_measure().unwrap();
            assert_eq!(snap.chat_may_reload, warns, "{what}");
        })
        .await;
    }
}

// --- the store ---------------------------------------------------------------------------------

#[tokio::test(start_paused = true)]
async fn a_result_with_nowhere_to_go_is_not_kept() {
    let (_dir, state) = world();
    // Known before it starts.
    let fake = Fake {
        can_be_kept: false,
        ..Fake::new(&state)
    };
    let (end, took) = take(&fake, job(), nothing()).await;
    assert_eq!((end.ending, took), (Ending::NotSaved, Duration::ZERO));
    assert!(fake.asked().is_empty());

    // A later PM has the row by the time it is done.
    let theirs = r#"{"v":2,"sessions":{}}"#;
    let fake = Fake::new(&state);
    let (end, _) = take(&fake, job(), async {
        after(LAST_RUN).await;
        let conn = state.conn().unwrap();
        db::set_setting(&conn, SPEED_MEASUREMENTS_KEY, theirs).unwrap();
    })
    .await;
    assert_eq!(end.ending, Ending::NotSaved);
    assert_eq!(stored(&state).as_deref(), Some(theirs));

    // The vault has been locked since.
    let fake = Fake::new(&state);
    let (end, _) = take(&fake, job(), async {
        after(LAST_RUN).await;
        drop(state.take_conn().unwrap());
    })
    .await;
    assert_eq!(end.ending, Ending::NotSaved);
}

/// It is the vault's that was open when it began, as a sync is (I-43).
#[tokio::test(start_paused = true)]
async fn another_vault_opened_since_gets_nothing() {
    let (_dir, state) = world();
    let elsewhere = tempfile::tempdir().unwrap();
    let fake = Fake::new(&state);
    let measured = take(&fake, job(), async {
        after(LAST_RUN).await;
        let theirs = AppState::for_tests(elsewhere.path(), KEY);
        let conn = theirs.take_conn().unwrap().unwrap();
        crate::local_ai_switch::stamp_default(&conn).unwrap();
        db::set_bool(&conn, crate::local_ai_switch::LOCAL_AI_ENABLED_KEY, true).unwrap();
        let runtime = theirs.vault.lock().unwrap().take().unwrap();
        state.open_session(conn, runtime).unwrap();
        assert!(state.local_ai.local_ai_on());
    });
    let (end, _) = state.in_one_vault(measured).await;
    assert_eq!(end.ending, Ending::NotSaved);
    assert_eq!(stored(&state), None);
}

/// Nothing can be kept once the vault is closed, so the model and the lane are given back at once.
#[tokio::test(start_paused = true)]
async fn closing_the_vault_stops_it_where_it_stands() {
    for at in MOMENTS {
        let (_dir, state) = world();
        let fake = Fake::new(&state);
        let (end, took) = take(&fake, job(), async {
            after(at).await;
            drop(state.take_conn().unwrap());
        })
        .await;
        assert_eq!(
            (end.ending, took),
            (Ending::NotSaved, Duration::from_secs(at))
        );
    }
}

/// And so does opening another over it, with no close between.
#[tokio::test(start_paused = true)]
async fn opening_another_vault_stops_it_where_it_stands() {
    for at in MOMENTS {
        let (_dir, state) = world();
        let elsewhere = tempfile::tempdir().unwrap();
        let fake = Fake::new(&state);
        let (end, took) = take(&fake, job(), async {
            after(at).await;
            let theirs = AppState::for_tests(elsewhere.path(), KEY);
            let conn = theirs.take_conn().unwrap().unwrap();
            // With Local AI on there too, or that would be what stopped it.
            crate::local_ai_switch::stamp_default(&conn).unwrap();
            db::set_bool(&conn, crate::local_ai_switch::LOCAL_AI_ENABLED_KEY, true).unwrap();
            let runtime = theirs.vault.lock().unwrap().take().unwrap();
            state.open_session(conn, runtime).unwrap();
        })
        .await;
        assert_eq!(
            (end.ending, took),
            (Ending::NotSaved, Duration::from_secs(at))
        );
    }
}

#[tokio::test(start_paused = true)]
async fn a_reset_during_a_run_leaves_no_row() {
    let (_dir, state) = world();
    for at in MOMENTS {
        let fake = Fake::new(&state);
        {
            let conn = state.conn().unwrap();
            store_one(&conn, &session());
        }
        assert_eq!(kept(&state), 1);
        let (end, _) = take(&fake, job(), async {
            after(at).await;
            local_ai::reset_store(&state).unwrap();
        })
        .await;
        assert_eq!(end.ending, Ending::ServerChanged, "{at}");
        assert_eq!(stored(&state), None, "{at}");
    }
}

fn store_one(conn: &Connection, session: &Session) {
    let row = local_bench::append(None, session).unwrap();
    db::set_setting(conn, SPEED_MEASUREMENTS_KEY, &row).unwrap();
}

/// The two that meet at the store: a run that has just finished, and a Reset. Whichever gets there
/// first, the row is gone and stays gone. So a Reset has to stop the run before it waits for the
/// store: a run that waits for it too would else write into what the Reset has just emptied.
#[test]
fn a_reset_and_a_finished_run_leave_no_row_in_either_order() {
    let (_dir, state) = world();
    let rt = &state.local_ai;

    // The run is about to write, and the Reset has only just been pressed.
    let guard = rt.begin_measure("gemma").unwrap().started();
    std::thread::scope(|threads| {
        let conn = state.conn().unwrap();
        let reset = threads.spawn(|| local_ai::reset_store(&state).map(drop).unwrap());
        let stopped = tokio::runtime::Builder::new_current_thread()
            .enable_time()
            .build()
            .unwrap()
            .block_on(async {
                tokio::time::timeout(Duration::from_secs(10), guard.control().stopped()).await
            });
        assert_eq!(
            stopped,
            Ok(StopReason::ServerChanged),
            "it was still running while the Reset waited for the store"
        );
        assert!(!reset.is_finished(), "the store is taken");
        assert_eq!(
            store(&conn, rt, guard.control(), &session()),
            Ending::ServerChanged
        );
        assert_eq!(
            db::get_setting(&conn, SPEED_MEASUREMENTS_KEY).unwrap(),
            None
        );
        drop(conn);
        reset.join().unwrap();
    });
    guard.finish(Ending::ServerChanged, None);
    assert_eq!(stored(&state), None);

    // The run has written, and the Reset comes after.
    let guard = rt.begin_measure("gemma").unwrap().started();
    let ending = store(&state.conn().unwrap(), rt, guard.control(), &session());
    assert_eq!(ending, Ending::Done);
    assert_eq!(kept(&state), 1);
    assert!(
        !rt.stop_measure(StopReason::Cancelled),
        "a Cancel is told it came too late"
    );
    local_ai::reset_store(&state).unwrap();
    guard.finish(ending, None);
    assert_eq!(stored(&state), None);
}

/// The switch is asked under the store's guard as well: it goes off before its own row is written.
#[test]
fn nothing_is_written_with_local_ai_off() {
    let (_dir, state) = world();
    let rt = &state.local_ai;
    let guard = rt.begin_measure("gemma").unwrap().started();
    rt.set_local_ai_on(false);
    let ending = store(&state.conn().unwrap(), rt, guard.control(), &session());
    assert_eq!(ending, Ending::SwitchedOff);
    assert_eq!(stored(&state), None);
}

// --- the words on the wire ---------------------------------------------------------------------

/// The page's types name every phase and every ending, and no other.
#[test]
fn the_page_knows_every_word_it_is_sent() {
    let types = include_str!("../../../src/lib/types.ts");
    let union = |name: &str| -> Vec<String> {
        let start = types.find(&format!("export type {name} =")).expect(name);
        let body = &types[start..];
        let body = &body[..body.find(';').unwrap()];
        body.split('"')
            .skip(1)
            .step_by(2)
            .map(str::to_string)
            .collect()
    };
    let word = |value: Value| value.as_str().unwrap().to_string();

    let phases = [
        Phase::Waiting,
        Phase::Loading,
        Phase::Resting,
        Phase::Running,
    ];
    let phases = phases.map(|p| word(serde_json::to_value(p).unwrap()));
    assert_eq!(union("LocalMeasurePhase"), phases);

    let endings = [
        Ending::Done,
        Ending::Chat,
        Ending::Unplugged,
        Ending::Cancelled,
        Ending::ServerChanged,
        Ending::SwitchedOff,
        Ending::Released,
        Ending::WaitTimeout,
        Ending::ServerFailed,
        Ending::TooShort,
        Ending::NotSaved,
    ];
    let endings = endings.map(|e| word(serde_json::to_value(e).unwrap()));
    assert_eq!(union("LocalMeasureEnding"), endings);
}

/// The page greys its button out, and a role's test, in the words a refusal here would use.
#[test]
fn the_page_says_a_refusal_in_the_same_words() {
    let words = include_str!("../../../src/components/localai/measureWords.ts");
    let shared = [
        ("NO_SERVER", NO_SERVER),
        ("ELSEWHERE", ELSEWHERE),
        ("ON_BATTERY", ON_BATTERY),
        ("TESTING", TESTING),
        ("DOWNLOADING", DOWNLOADING),
        ("MEASURING", MEASURING),
    ];
    for (name, sentence) in shared {
        let from = words.find(&format!("export const {name} =")).expect(name);
        assert_eq!(words[from..].split('"').nth(1), Some(sentence), "{name}");
    }
}

// --- who stops one -----------------------------------------------------------------------------

/// Commands need an app to run, so what each of them stops is held by its text.
#[test]
fn everything_that_changes_what_is_measured_stops_it() {
    let server = include_str!("../local_ai.rs");
    let switch = include_str!("../local_ai_switch.rs");
    let store = include_str!("../lib.rs");
    let job = include_str!("../local_measure.rs");
    // Without the whitespace, so a call that rustfmt breaks over two lines is still found. A
    // command ends at a brace in the first column, a method at one indented once.
    let body = |source: &str, function: &str, end: &str| -> String {
        let from = &source[source.find(function).expect(function)..];
        from[..from.find(end).expect(function)]
            .split_whitespace()
            .collect()
    };
    let stop = "stop_measure(StopReason::ServerChanged)";
    let forget = "forget_measure(StopReason::ServerChanged)";
    let closed = "stop_measure(local_slot::StopReason::VaultClosed)";
    for (source, function, end, calls) in [
        (
            server,
            "pub async fn set_local_llm_endpoint(",
            "\n}\n",
            &[stop, forget][..],
        ),
        (
            server,
            "pub fn clear_local_llm_endpoint(",
            "\n}\n",
            &[stop, forget],
        ),
        (server, "pub fn set_local_llm_token(", "\n}\n", &[forget]),
        (server, "pub fn clear_local_llm_token(", "\n}\n", &[forget]),
        (
            server,
            "pub fn reset_local_ai_settings(",
            "\n}\n",
            &["reset_store(", forget],
        ),
        (server, "pub(crate) fn reset_store(", "\n}\n", &[stop]),
        (
            server,
            "pub async fn release_local_gpu(",
            "\n}\n",
            &["stop_measure(StopReason::Released)"],
        ),
        (
            switch,
            "pub fn set_local_ai_enabled(",
            "\n}\n",
            &["forget_measure(StopReason::SwitchedOff)"],
        ),
        (store, "pub fn open_session(", "\n    }\n", &[closed]),
        (store, "pub fn take_conn(", "\n    }\n", &[closed]),
    ] {
        let body = body(source, function, end);
        for call in calls {
            assert!(body.contains(call), "{function} {call}");
        }
    }
    // The claim before the server's address is read, so whoever saves another finds it to stop.
    let command = body(job, "pub async fn measure_local_speed(", "\n}\n");
    let at = |call: &str| command.find(call).expect(call);
    assert!(at("begin_measure(") < at("configured_endpoint("));
}
