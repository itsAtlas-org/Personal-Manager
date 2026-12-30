// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

//! The background's local leg when chat takes the model from it (#787). The leg is the real one
//! ([`local_leg`]), the slot and the push are real, and the cloud is the real OpenRouter call, sent
//! to a loopback server of the test's own: "nothing left for the cloud" is read off the wire, both
//! by that server and by the mark every paid request is counted on. Only the local server's replies
//! are scripted.

use std::collections::VecDeque;
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::Mutex;

use tokio::sync::Notify;

use super::*;
use crate::direct_test_support::{serve, Reply, Seen};
use crate::local_slot::LocalRuntime;
use crate::location::opt_in::BACKGROUND_CLOUD;
use crate::openai_compat::{LocalFailure, LocalResult};

/// The raw id of the computer the job runs on.
const HERE: &str = "0123456789abcdef0123456789abcdef";

/// What the local server does with one request.
#[derive(Clone)]
enum Say {
    /// Is still working on it, until chat takes the model.
    Works,
    Fails(LocalFailKind),
    Answers,
}

struct Rig {
    rt: LocalRuntime,
    /// The store the switch is read from.
    conn: Mutex<Connection>,
    seen: Seen,
    script: Mutex<VecDeque<Say>>,
    /// Once the script is spent.
    then: Say,
    /// A request is being worked on.
    working: Notify,
    mark: crate::wire_mark::WireMark,
    /// [`Around::still_allowed`].
    still_allowed: AtomicBool,
}

impl Rig {
    fn new(switch: bool, script: &[Say], then: Say) -> Self {
        let reply = r#"{"model":"some/model","choices":[{"message":{"content":"from the cloud"},
            "finish_reason":"stop"}],"usage":{"prompt_tokens":3,"completion_tokens":4}}"#;
        // Two replies ready, so a second request would be counted and not merely refused.
        let (url, seen) = serve(vec![
            Reply::Http(200, reply.into()),
            Reply::Http(200, reply.into()),
        ]);
        crate::cloud_openai::TEST_COMPLETION_URL.with(|u| *u.borrow_mut() = Some(url));
        let conn = Connection::open_in_memory().unwrap();
        conn.execute(
            "CREATE TABLE settings(key TEXT PRIMARY KEY, value TEXT)",
            [],
        )
        .unwrap();
        let rt = LocalRuntime::default();
        rt.set_local_ai_on(true);
        let rig = Rig {
            rt,
            conn: Mutex::new(conn),
            seen,
            script: Mutex::new(script.iter().cloned().collect()),
            then,
            working: Notify::new(),
            mark: crate::wire_mark::WireMark::new(),
            still_allowed: AtomicBool::new(true),
        };
        if switch {
            rig.set_switch(true);
        }
        rig
    }

    /// The switch as the command writes it, for this computer.
    fn set_switch(&self, on: bool) {
        BACKGROUND_CLOUD
            .switch(&self.conn.lock().unwrap(), HERE, on)
            .unwrap();
    }

    async fn request(&self) -> LocalResult<Completion> {
        let next = self.script.lock().unwrap().pop_front();
        let say = next.unwrap_or_else(|| self.then.clone());
        match say {
            Say::Works => {
                self.working.notify_one();
                std::future::pending().await
            }
            Say::Fails(kind) => Err(LocalFailure {
                kind,
                detail: "scripted".into(),
            }),
            Say::Answers => Ok(Completion {
                text: "from this computer".into(),
                model: Some("llama3".into()),
                usage: Default::default(),
                truncated: false,
            }),
        }
    }

    /// One background job through the real leg.
    async fn job(&self, tail: CloudTail<'_>) -> Result<LlmOutcome> {
        self.job_of(Role::Background, tail).await
    }

    /// [`Rig::job`], for the role the local model was chosen for.
    async fn job_of(&self, role: Role, tail: CloudTail<'_>) -> Result<LlmOutcome> {
        self.job_that(role, false, tail).await
    }

    /// [`Rig::job_of`], with or without somebody waiting for it on the screen.
    async fn job_that(
        &self,
        role: Role,
        waited_for: bool,
        tail: CloudTail<'_>,
    ) -> Result<LlmOutcome> {
        let local = LocalArm {
            role,
            base_url: "http://127.0.0.1:1".into(),
            model: "llama3".into(),
            token: None,
            waited_for,
        };
        let around = Around {
            cloud_when_pushed: &|| {
                let conn = self.conn.lock().unwrap();
                crate::settings::background_cloud_when_pushed_aside(&conn, HERE).unwrap()
            },
            changed: &|| {},
            probe_window: &|| {},
            still_allowed: &|| self.still_allowed.load(Ordering::SeqCst),
        };
        let messages = [ChatMessage {
            role: "user".into(),
            content: "a note".into(),
        }];
        let arm = cloud_arm();
        let leg = local_leg(
            &around,
            &self.rt,
            &local,
            &messages,
            tail,
            || self.request(),
            |reason| cloud_complete(&self.rt, &arm, &messages, reason, "llama3".into(), None),
        );
        self.mark.scope(leg).await
    }

    /// Chat takes the model once, as soon as the local server is working on the job.
    async fn push(&self) {
        self.working.notified().await;
        self.rt.slot.run_foreground(async {}).await;
    }

    /// The job, with chat taking the model from it every time it gets going.
    async fn job_pushed_every_time(&self, tail: CloudTail<'_>) -> Result<LlmOutcome> {
        let chat = async {
            loop {
                self.push().await;
            }
        };
        tokio::select! {
            out = self.job(tail) => out,
            () = chat => unreachable!("chat never stops"),
        }
    }

    /// The job, with chat taking the model from it once.
    async fn job_pushed_once(&self, tail: CloudTail<'_>) -> Result<LlmOutcome> {
        let (out, ()) = tokio::join!(self.job(tail), self.push());
        out
    }

    fn nothing_left(&self) {
        assert!(
            !self.mark.may_have_reached_the_wire(),
            "a paid request was on its way"
        );
        assert_eq!(self.seen.lock().unwrap().len(), 0, "the cloud was asked");
    }

    fn one_cloud_request(&self, out: &LlmOutcome, why: &str) {
        assert_eq!(self.seen.lock().unwrap().len(), 1);
        assert_eq!(out.completion.text, "from the cloud");
        assert_eq!(out.meta.cloud_provider, Some(CloudProvider::OpenRouter));
        assert_eq!(out.meta.displaced_local_model.as_deref(), Some("llama3"));
        assert_eq!(out.meta.fallback.as_ref().unwrap().as_log_str(), why);
    }
}

fn cloud_arm() -> CloudArm {
    CloudArm::new(
        CloudProvider::OpenRouter,
        Secret::from("fake-abcdefghijklmnop".to_string()),
        vec!["some/model".into()],
    )
}

fn busy(out: Result<LlmOutcome>) {
    let e = out.err().expect("the job gives up for now");
    assert!(e.to_string().contains("busy with a chat"), "{e}");
}

/// The error says no cloud model would have been handed this job.
fn stays_local(out: Result<LlmOutcome>) -> bool {
    matches!(out.err().expect("the job fails"), Error::NoFallback(_))
}

/// Off, and chat never lets go: the job waits out its budget and gives up for the next round.
#[tokio::test(start_paused = true)]
async fn switched_off_a_job_pushed_again_and_again_never_leaves_for_the_cloud() {
    let rig = Rig::new(false, &[], Say::Works);
    let cloud = cloud_arm();
    busy(rig.job_pushed_every_time(CloudTail::One(&cloud)).await);
    rig.nothing_left();
    assert!(rig.rt.available() && rig.rt.background_available());
}

/// A yes given on another computer sharing the vault is that computer's, not this one's.
#[tokio::test(start_paused = true)]
async fn a_yes_given_on_another_computer_sends_nothing_from_this_one() {
    let rig = Rig::new(false, &[Say::Works], Say::Answers);
    BACKGROUND_CLOUD
        .switch(&rig.conn.lock().unwrap(), &"f".repeat(32), true)
        .unwrap();
    let cloud = cloud_arm();
    let out = rig.job_pushed_once(CloudTail::One(&cloud)).await;
    assert_eq!(out.expect("local answers").meta.provider, Provider::Local);
    rig.nothing_left();
}

/// Off: a job chat pushed aside that then runs out of time stays off the cloud. The failure is said
/// as what it is but not counted: a rest would send the next job to the cloud.
#[tokio::test(start_paused = true)]
async fn switched_off_a_timeout_after_a_push_is_reported_and_stays_off_the_cloud() {
    let rig = Rig::new(false, &[], Say::Fails(LocalFailKind::Timeout));
    let cloud = cloud_arm();
    for _ in 0..tunables::COOLDOWN_FAILURE_THRESHOLD {
        rig.script.lock().unwrap().push_back(Say::Works);
        let out = rig.job_pushed_once(CloudTail::One(&cloud)).await;
        let e = out.err().expect("the job fails for now").to_string();
        assert!(e.contains("didn't respond in time"), "{e}");
    }
    // Counted, that many would rest the model, and the next job would go to the cloud unasked.
    assert!(rig.rt.background_available());
    rig.script.lock().unwrap().push_back(Say::Works);
    assert!(rig.job_pushed_once(CloudTail::One(&cloud)).await.is_err());
    rig.nothing_left();
}

/// Turned on between the push and the timeout, the switch lets that job go. On the real clock: a
/// paused one runs the cloud call's own deadline out while the loopback server is still answering.
#[tokio::test]
async fn turned_on_after_the_push_a_timeout_falls_back() {
    let script = [Say::Works, Say::Fails(LocalFailKind::Timeout)];
    let rig = Rig::new(false, &script, Say::Answers);
    let cloud = cloud_arm();
    let push_then_turn_on = async {
        rig.push().await;
        rig.set_switch(true);
    };
    let (out, ()) = tokio::join!(rig.job(CloudTail::One(&cloud)), push_then_turn_on);
    rig.one_cloud_request(&out.expect("the cloud answers"), "hard_failure:timeout");
}

/// Off: the same for a load that never finishes after a push.
#[tokio::test(start_paused = true)]
async fn switched_off_a_load_that_never_ends_after_a_push_never_leaves() {
    let rig = Rig::new(
        false,
        &[Say::Works],
        Say::Fails(LocalFailKind::ModelLoading),
    );
    let cloud = cloud_arm();
    let out = rig.job_pushed_once(CloudTail::One(&cloud)).await;
    let e = out.err().expect("the job fails for now").to_string();
    assert!(e.contains("still loading"), "{e}");
    rig.nothing_left();
}

/// The yes was given for background work: an assistant with a list of its own waits its turn.
#[tokio::test(start_paused = true)]
async fn switched_on_the_assistants_own_job_still_waits_for_its_local_model() {
    let rig = Rig::new(true, &[Say::Works], Say::Answers);
    let cloud = cloud_arm();
    let (out, ()) = tokio::join!(
        rig.job_of(Role::Assistant, CloudTail::One(&cloud)),
        rig.push()
    );
    assert_eq!(out.expect("local answers").meta.provider, Provider::Local);
    rig.nothing_left();
}

/// A line typed in the Focus box takes the model from a background job, as a chat does, and the job goes
/// again afterwards (#1446).
#[tokio::test(start_paused = true)]
async fn what_somebody_waits_for_goes_before_a_background_job() {
    let rig = Rig::new(false, &[Say::Works], Say::Answers);
    let cloud = cloud_arm();
    let typed = async {
        rig.working.notified().await;
        rig.job_that(Role::Assistant, true, CloudTail::One(&cloud))
            .await
    };
    let (job, typed) = tokio::join!(rig.job(CloudTail::One(&cloud)), typed);
    assert_eq!(typed.expect("answers").meta.provider, Provider::Local);
    assert_eq!(job.expect("goes again").meta.provider, Provider::Local);
    rig.nothing_left();
}

#[tokio::test]
async fn switched_on_a_pushed_job_makes_exactly_one_cloud_request() {
    let rig = Rig::new(true, &[Say::Works], Say::Answers);
    let cloud = cloud_arm();
    let out = rig
        .job_pushed_once(CloudTail::One(&cloud))
        .await
        .expect("the cloud answers");
    rig.one_cloud_request(&out, "pushed_aside");
    assert!(
        out.meta.failure_fallback().is_none(),
        "a choice, not a failure"
    );
}

/// The switch is read when the job is pushed, not when it starts.
#[tokio::test]
async fn turned_on_while_the_job_is_running_it_applies_to_that_job() {
    let rig = Rig::new(false, &[Say::Works], Say::Answers);
    let cloud = cloud_arm();
    let turn_on_then_push = async {
        rig.working.notified().await;
        rig.set_switch(true);
        rig.rt.slot.run_foreground(async {}).await;
    };
    let (out, ()) = tokio::join!(rig.job(CloudTail::One(&cloud)), turn_on_then_push);
    rig.one_cloud_request(&out.expect("the cloud answers"), "pushed_aside");
}

#[tokio::test(start_paused = true)]
async fn turned_off_while_the_job_is_running_nothing_leaves() {
    let rig = Rig::new(true, &[Say::Works], Say::Answers);
    let cloud = cloud_arm();
    let turn_off_then_push = async {
        rig.working.notified().await;
        rig.set_switch(false);
        rig.rt.slot.run_foreground(async {}).await;
    };
    let (out, ()) = tokio::join!(rig.job(CloudTail::One(&cloud)), turn_off_then_push);
    assert_eq!(out.expect("local answers").meta.provider, Provider::Local);
    rig.nothing_left();
}

/// A local-only list has no cloud row to go to, whatever the switch says.
#[tokio::test(start_paused = true)]
async fn switched_on_a_local_only_job_never_falls_back() {
    let rig = Rig::new(true, &[Say::Works], Say::Answers);
    let out = rig.job_pushed_once(CloudTail::None).await;
    assert_eq!(out.expect("local answers").meta.provider, Provider::Local);
    rig.nothing_left();

    let rig = Rig::new(true, &[], Say::Works);
    busy(rig.job_pushed_every_time(CloudTail::None).await);
    rig.nothing_left();
}

/// What a mod is asked about turns on this mark. Its key is left out of its plan until a yes, so the
/// leg has no cloud row and goes by the switch alone: would a job like this have left?
#[tokio::test(start_paused = true)]
async fn a_failure_no_cloud_model_would_be_handed_is_marked_as_one() {
    for switch in [false, true] {
        let rig = Rig::new(switch, &[], Say::Works);
        let out = rig.job_pushed_every_time(CloudTail::None).await;
        assert_eq!(stays_local(out), !switch, "pushed aside, switch {switch}");

        for kind in [LocalFailKind::Timeout, LocalFailKind::ModelLoading] {
            let rig = Rig::new(switch, &[Say::Works], Say::Fails(kind));
            let out = rig.job_pushed_once(CloudTail::None).await;
            assert_eq!(stays_local(out), !switch, "after a push, switch {switch}");
        }
    }
    // With no chat in the way, a cloud model would have taken it over.
    let rig = Rig::new(false, &[], Say::Fails(LocalFailKind::Timeout));
    assert!(!stays_local(rig.job(CloudTail::None).await));

    let rig = Rig::new(false, &[], Say::Works);
    let switch_off = async {
        rig.working.notified().await;
        rig.rt.set_local_ai_on(false);
    };
    let (out, ()) = tokio::join!(rig.job(CloudTail::None), switch_off);
    assert!(stays_local(out), "switched off during the call");
    assert!(stays_local(rig.job(CloudTail::None).await), "off before it");
}

/// The daily limit holds here as it does anywhere: a job it would stop keeps waiting for the local
/// model, which costs nothing.
#[tokio::test(start_paused = true)]
async fn switched_on_a_job_the_daily_limit_would_stop_waits_instead() {
    let _gate = crate::daily_limit::test_gate(|p| Err(crate::daily_limit::test_refusal(p)));
    let rig = Rig::new(true, &[Say::Works], Say::Answers);
    let cloud = cloud_arm();
    let out = rig.job_pushed_once(CloudTail::One(&cloud)).await;
    assert_eq!(out.expect("local answers").meta.provider, Provider::Local);
    rig.nothing_left();
}

/// A timeout with no chat in the way is a failure like any other: "Local, fall back to cloud" does
/// what it says, and the switch has no part in it.
#[tokio::test]
async fn a_timeout_with_no_chat_in_the_way_still_falls_back() {
    let rig = Rig::new(false, &[], Say::Fails(LocalFailKind::Timeout));
    let cloud = cloud_arm();
    let out = rig.job(CloudTail::One(&cloud)).await.expect("the cloud");
    rig.one_cloud_request(&out, "hard_failure:timeout");
}

/// Background timeouts rest the model for background work and leave chat's alone.
#[tokio::test]
async fn background_timeouts_never_cool_the_model_down_for_chat() {
    let rig = Rig::new(false, &[], Say::Fails(LocalFailKind::Timeout));
    for _ in 0..tunables::COOLDOWN_FAILURE_THRESHOLD {
        assert!(rig.job(CloudTail::None).await.is_err());
    }
    assert!(rig.rt.available(), "chat may still use it");
    assert_ne!(rig.rt.last_reachable(), Some(false));
    assert!(!rig.rt.background_available());
    // Chat answering doesn't say a background reply can finish in time.
    rig.rt.record(CallOutcome::Ok);
    let e = rig.job(CloudTail::None).await.err().expect("resting");
    assert!(e.to_string().contains("resting"), "{e}");
    // An answer to a background call does.
    rig.rt.record_background(CallOutcome::Ok);
    assert!(rig.rt.background_available());
}

/// Every other background failure is the server's, and chat's too.
#[tokio::test]
async fn a_server_that_refuses_background_calls_is_resting_for_chat_as_well() {
    let rig = Rig::new(false, &[], Say::Fails(LocalFailKind::Refused));
    for _ in 0..tunables::COOLDOWN_FAILURE_THRESHOLD {
        assert!(rig.job(CloudTail::None).await.is_err());
    }
    assert!(!rig.rt.available());
    assert!(!rig.rt.background_available());
}

/// A Local row further down a list: the walk goes on to the next cloud row only if the switch says
/// so.
#[tokio::test(start_paused = true)]
async fn switched_off_a_pushed_row_further_down_the_list_stops_the_list() {
    let rig = Rig::new(false, &[], Say::Works);
    let below = [Rung::Cloud(cloud_arm())];
    let stay = AtomicBool::new(false);
    let tail = CloudTail::Walk {
        after: &below,
        stay: &stay,
    };
    busy(rig.job_pushed_every_time(tail).await);
    assert!(stay.load(Ordering::SeqCst), "the walk is told to stop");
    let failure = local_row_failure(Error::Other("busy".into()), &stay, true);
    assert!(!failure.walks());
    rig.nothing_left();
}

/// Off: a timeout after the push stops the list too, and says it timed out.
#[tokio::test(start_paused = true)]
async fn switched_off_a_timeout_after_a_push_further_down_the_list_stops_the_list() {
    let script = [Say::Works];
    let rig = Rig::new(false, &script, Say::Fails(LocalFailKind::Timeout));
    let below = [Rung::Cloud(cloud_arm())];
    let stay = AtomicBool::new(false);
    let tail = CloudTail::Walk {
        after: &below,
        stay: &stay,
    };
    let out = rig.job_pushed_once(tail).await;
    let e = out.err().expect("the job fails for now").to_string();
    assert!(e.contains("didn't respond in time"), "{e}");
    assert!(stay.load(Ordering::SeqCst), "the walk is told to stop");
    rig.nothing_left();
}

struct RealClock;

impl crate::entry_health::Clock for RealClock {
    fn now(&self) -> Instant {
        Instant::now()
    }
    fn wall(&self) -> std::time::SystemTime {
        std::time::SystemTime::now()
    }
}

/// A Local row is only ever reached below a row that did not answer, so a reply that came after
/// chat pushed the job off it is tagged by that higher row's own part, never by the Local row's.
#[tokio::test]
async fn a_reply_past_a_pushed_row_is_tagged_by_the_row_that_failed_above_it() {
    let rig = Rig::new(true, &[Say::Works], Say::Answers);
    let rungs = [
        Rung::Cloud(cloud_arm()),
        Rung::Local(LocalArm {
            role: Role::Background,
            base_url: "http://127.0.0.1:1".into(),
            model: "llama3".into(),
            token: None,
            waited_for: false,
        }),
        Rung::Cloud(cloud_arm()),
    ];
    let messages = [ChatMessage {
        role: "user".into(),
        content: "a note".into(),
    }];
    let health = crate::entry_health::Health::with_clock(std::sync::Arc::new(RealClock));
    let walk = walk_ladder(
        Checks {
            health: &health,
            estimate: 1,
            windows: &[None, None, None],
            paused: &|_| false,
            limit: &|_| None,
        },
        &rungs,
        Start::default(),
        |i, rung| {
            let (rig, rungs, messages) = (&rig, &rungs, &messages);
            async move {
                match (i, rung) {
                    // The first row is busy, and bills nothing.
                    (0, _) => Err(RungFailure::of(Error::Provider(Box::new(
                        crate::error::ProviderFailure {
                            class: crate::error::FailureClass::Busy,
                            billing: crate::error::Billing::Rejected,
                            provider: CloudProvider::OpenRouter,
                            model: None,
                            message: "busy".into(),
                        },
                    )))),
                    (_, Rung::Local(_)) => {
                        let stay = AtomicBool::new(false);
                        let tail = CloudTail::Walk {
                            after: &rungs[i + 1..],
                            stay: &stay,
                        };
                        let ran = rig.job(tail).await;
                        ran.map_err(|e| local_row_failure(e, &stay, true))
                    }
                    _ => attempt_complete_cloud(rung, messages, false, None).await,
                }
            }
        },
    );
    let ((out, _), ()) = tokio::join!(walk, rig.push());
    let out = out.expect("the third row answers");
    assert_eq!(rig.seen.lock().unwrap().len(), 1);
    assert_eq!(out.meta.fallback.unwrap().as_log_str(), "list_busy");
}

#[tokio::test]
async fn switched_on_a_pushed_row_further_down_the_list_hands_the_job_to_the_walk() {
    let rig = Rig::new(true, &[Say::Works], Say::Answers);
    let below = [Rung::Cloud(cloud_arm())];
    let stay = AtomicBool::new(false);
    let tail = CloudTail::Walk {
        after: &below,
        stay: &stay,
    };
    busy(rig.job_pushed_once(tail).await);
    assert!(!stay.load(Ordering::SeqCst));
    assert!(local_row_failure(Error::Other("busy".into()), &stay, true).walks());
    rig.nothing_left();
}

/// What a caller has withdrawn while the local model ran is not handed to the cloud: nothing is
/// sent. With it still standing, the cloud leg goes.
#[tokio::test]
async fn a_job_is_handed_over_only_while_it_still_may_be() {
    for allowed in [false, true] {
        let rig = Rig::new(false, &[], Say::Fails(LocalFailKind::Timeout));
        rig.still_allowed.store(allowed, Ordering::SeqCst);
        let out = rig.job(CloudTail::One(&cloud_arm())).await;
        if allowed {
            rig.one_cloud_request(&out.expect("handed over"), "hard_failure:timeout");
        } else {
            assert!(out.is_err(), "withheld");
            rig.nothing_left();
        }
    }
}
