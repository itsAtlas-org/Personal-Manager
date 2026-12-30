// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

//! The question before a reply, against a scripted server on loopback: what counts as a decision, what
//! is asked, what it costs, and that a failed one leaves no mark. That nothing private is in the question
//! is tested where private things are at hand, in `commands/conversations.rs`.

use std::sync::atomic::{AtomicUsize, Ordering};
use std::sync::Arc;

use super::*;
use crate::direct_test_support::{serve, Reply};
use crate::llm_gateway::{
    ask_once, first_asked, CloudArm, CloudProvider, FirstAsked, LocalArm, RoutePlan, Rung,
};
use crate::local_slot::LocalRuntime;
use crate::secret::Secret;

const PATIENCE: Duration = Duration::from_secs(5);

#[test]
fn only_one_line_of_search_with_words_is_a_decision() {
    for (reply, words) in [
        ("SEARCH: cup final winner", "cup final winner"),
        (
            "  SEARCH: Öffnungszeiten Zürich HB\n",
            "Öffnungszeiten Zürich HB",
        ),
        ("SEARCH:   two   spaces\u{200b} ", "two spaces"),
        ("SEARCH: 2026", "2026"),
        ("SEARCH:cats", "cats"),
        ("search: cats", "cats"),
        ("Search:Cats", "Cats"),
    ] {
        assert_eq!(parse(reply).unwrap().words(), words, "{reply:?}");
    }
    for reply in [
        "",
        "NO",
        "no",
        "SEARCH:",
        "SEARCH: ",
        "SEARCH: ?!",
        "SEARCH cats",
        "éééé",
        "\"SEARCH: cats\"",
        "`SEARCH: cats`",
        "**SEARCH:** cats",
        "Yes. SEARCH: cats",
        "NO\nSEARCH: cats",
        "SEARCH: cats\nSEARCH: dogs",
        "SEARCH: cats\nBecause it is recent.",
        "<think>news</think>\nSEARCH: cats",
    ] {
        assert!(parse(reply).is_none(), "{reply:?}");
    }
}

#[test]
fn the_question_holds_the_last_few_typed_messages_and_no_reply() {
    let turn = |role: &str, content: &str| ChatMessage {
        role: role.into(),
        content: content.into(),
    };
    let long = "x".repeat(EARLIER_CHARS + 50);
    let history = [
        turn("user", "first, too old"),
        turn("user", "second"),
        turn("assistant", "A REPLY"),
        turn("user", &long),
        turn("system", "A SYSTEM LINE"),
        turn("user", "fourth"),
        turn("assistant", "ANOTHER REPLY"),
        turn("user", "and now?"),
    ];
    let messages = Question::of(&history, "and now?", None, "2026-12-27").messages();
    assert_eq!(messages.len(), 2);
    assert_eq!(
        (messages[0].role.as_str(), messages[0].content.as_str()),
        ("system", SYSTEM)
    );
    let asked = &messages[1].content;
    assert_eq!(
        asked,
        &format!(
            "{DAYS}\nAn earlier message:\nsecond\n\nAn earlier message:\n\
             {}\n\nAn earlier message:\nfourth\n\nThe message to judge:\nand now?\n\n{ASK}",
            "x".repeat(EARLIER_CHARS)
        )
    );
}

const DAYS: &str = "Today's date: Sunday 2026-12-27\nThe days after it: Monday 2026-12-28, \
    Tuesday 2026-12-29, Wednesday 2026-12-30, Thursday 2026-12-31, Friday 2027-01-01, \
    Saturday 2027-01-02, Sunday 2027-01-03\n";

/// Between the earlier messages and the one to judge, so that a follow-up keeps its year (#1395).
#[test]
fn what_was_last_searched_for_is_in_the_question() {
    let history = [
        ChatMessage {
            role: "user".into(),
            content: "Who won the last final?".into(),
        },
        ChatMessage {
            role: "user".into(),
            content: "and who trained them?".into(),
        },
    ];
    let last = Some("2025-26 final winner");
    let messages = Question::of(&history, "and who trained them?", last, "2026-12-27").messages();
    assert_eq!(
        messages[1].content,
        format!(
            "{DAYS}\nAn earlier message:\nWho won the last final?\n\n\
             {LAST_SEARCH}\n2025-26 final winner\n\n\
             The message to judge:\nand who trained them?\n\n{ASK}"
        )
    );
}

#[test]
fn a_long_message_is_judged_by_its_two_ends() {
    let judged = |message: &str| {
        let asked = Question::of(&[], message, None, "not a date").messages();
        let asked = asked[1].content.clone();
        let asked = asked
            .strip_prefix("Today's date: not a date\n\nThe message to judge:\n")
            .unwrap();
        asked
            .strip_suffix(&format!("\n\n{ASK}"))
            .unwrap()
            .to_string()
    };
    let whole = "é".repeat(2 * JUDGED_END_CHARS);
    assert_eq!(judged(&whole), whole);
    let (head, tail) = ("é".repeat(JUDGED_END_CHARS), "ü".repeat(JUDGED_END_CHARS));
    assert_eq!(
        judged(&format!("{head}a pasted middle{tail}")),
        format!("{head}\n[…]\n{tail}")
    );
}

/// `decide` needs a running app, so that it looks at the vault after the wait is read.
#[test]
fn nothing_is_logged_or_searched_for_once_another_vault_is_open() {
    let src = include_str!("web_decide.rs");
    let decide = src.split("pub async fn decide(").nth(1).unwrap();
    let at = |what: &str| decide.find(what).unwrap_or_else(|| panic!("{what}"));
    let check = at("state.check_same_vault(epoch).ok()?;");
    assert!(at("llm_gateway::ask_once(") < check && check < at("book(&conn, &outcome)"));
    assert!(at("!refused && state.check_same_vault(epoch).is_ok()") > check);
}

/// `/api/ps` with the model loaded, and with nothing loaded.
const LOADED: &str = r#"{"models":[{"name":"gemma","model":"gemma"}]}"#;
const NOT_LOADED: &str = r#"{"models":[]}"#;

fn completion(reply: &str) -> String {
    serde_json::json!({
        "model": "gemma",
        "choices": [{"message": {"content": reply}, "finish_reason": "stop"}],
        "usage": {"prompt_tokens": 40, "completion_tokens": 6},
    })
    .to_string()
}

/// An Ollama on loopback that answers one question with `last`: first what it has loaded, then its
/// version, which is how PM learns it can switch thinking off.
fn ollama_that(ps: &str, last: Reply) -> (String, crate::direct_test_support::Seen) {
    serve(vec![
        Reply::Http(200, ps.into()),
        Reply::Http(200, r#"{"version":"0.33.0"}"#.into()),
        last,
    ])
}

fn ollama(reply: &str) -> (String, crate::direct_test_support::Seen) {
    ollama_that(LOADED, Reply::Http(200, completion(reply)))
}

fn local(base_url: &str) -> LocalArm {
    LocalArm {
        role: crate::llm_gateway::Role::Chat,
        base_url: base_url.into(),
        model: "gemma".into(),
        token: None,
        waited_for: false,
    }
}

fn cloud() -> CloudArm {
    CloudArm::new(
        CloudProvider::OpenRouter,
        Secret::from("k"),
        vec!["a/b".into()],
    )
}

/// Local AI switched on, and nothing learned about any server yet.
fn runtime() -> LocalRuntime {
    let rt = LocalRuntime::default();
    rt.set_local_ai_on(true);
    rt
}

fn question() -> Vec<ChatMessage> {
    Question::of(&[], "Who won?", None, "2026-12-27").messages()
}

/// The daily limit as a tripwire: counts every time a cloud model would be asked, and lets nothing
/// leave.
fn no_cloud() -> (crate::daily_limit::TestGateGuard, Arc<AtomicUsize>) {
    let asked = Arc::new(AtomicUsize::new(0));
    let count = asked.clone();
    let guard = crate::daily_limit::test_gate(move |p| {
        count.fetch_add(1, Ordering::SeqCst);
        Err(crate::daily_limit::test_refusal(p))
    });
    (guard, asked)
}

fn temp_db() -> (tempfile::TempDir, Connection) {
    let dir = tempfile::tempdir().unwrap();
    let conn = crate::db::open(&dir.path().join("pm.sqlite"), &"ab".repeat(32)).unwrap();
    (dir, conn)
}

#[tokio::test]
async fn a_local_model_is_asked_once_without_thinking_and_its_cost_is_logged() {
    let (url, seen) = ollama("SEARCH: cup final");
    let rt = runtime();
    let plan = Plan::Route(RoutePlan::LocalOnly(local(&url)));
    let outcome = ask_once(&plan, &rt, &question(), PATIENCE).await.unwrap();
    {
        let seen = seen.lock().unwrap();
        assert_eq!(
            seen.len(),
            3,
            "what is loaded, the version, then one question"
        );
        assert_eq!(seen[2].json()["reasoning_effort"], "none");
        assert_eq!(seen[2].json()["max_tokens"], 64);
    }

    let (_dir, conn) = temp_db();
    assert_eq!(book(&conn, &outcome).unwrap().words(), "cup final");
    let row: (String, String, i64, i64) = conn
        .query_row(
            "SELECT kind, model, prompt_tokens, completion_tokens FROM usage_log",
            [],
            |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?, r.get(3)?)),
        )
        .unwrap();
    assert_eq!(row, ("web_decide".into(), "gemma".into(), 40, 6));
}

/// The model took a friend for somebody famous: nothing is searched for, and the question was paid for.
#[tokio::test]
async fn words_with_a_contact_s_name_are_no_decision() {
    let (url, _) = ollama("SEARCH: Ramit Sethi birthday");
    let rt = runtime();
    let plan = Plan::Route(RoutePlan::LocalOnly(local(&url)));
    let outcome = ask_once(&plan, &rt, &question(), PATIENCE).await.unwrap();
    let (_dir, conn) = temp_db();
    assert!(book(&conn, &outcome).is_some(), "not a contact yet");
    conn.execute(
        "INSERT INTO people(uid, display_name, given_name) VALUES ('u', 'Ramit Example', 'Ramit')",
        [],
    )
    .unwrap();
    assert!(book(&conn, &outcome).is_none());
    let rows: i64 = conn
        .query_row("SELECT count(*) FROM usage_log", [], |r| r.get(0))
        .unwrap();
    assert_eq!(rows, 2);
}

#[tokio::test]
async fn a_no_is_paid_for_and_logged_too() {
    let (url, _) = ollama("NO");
    let rt = runtime();
    let plan = Plan::Route(RoutePlan::LocalOnly(local(&url)));
    let outcome = ask_once(&plan, &rt, &question(), PATIENCE).await.unwrap();
    let (_dir, conn) = temp_db();
    assert!(book(&conn, &outcome).is_none());
    let rows: i64 = conn
        .query_row("SELECT count(*) FROM usage_log", [], |r| r.get(0))
        .unwrap();
    assert_eq!(rows, 1);
}

/// A failure is silent, asks no second model, and leaves the server as fit for the reply as it was.
#[tokio::test]
async fn a_failed_question_marks_nothing_and_goes_nowhere_else() {
    let (_gate, asked_cloud) = no_cloud();
    let rt = runtime();
    // More failures than it takes to rest a server.
    for _ in 0..5 {
        let (url, seen) = ollama_that(LOADED, Reply::Http(500, "{}".into()));
        let plan = Plan::Route(RoutePlan::LocalThenCloud {
            local: local(&url),
            cloud: cloud(),
        });
        assert!(ask_once(&plan, &rt, &question(), PATIENCE).await.is_none());
        assert_eq!(seen.lock().unwrap().len(), 3, "one try");
    }
    assert!(rt.available() && rt.background_available());
    assert_eq!(asked_cloud.load(Ordering::SeqCst), 0);
}

#[tokio::test]
async fn a_question_that_takes_too_long_is_dropped_and_marks_nothing() {
    // Accepts the connection and never answers.
    let listener = std::net::TcpListener::bind("127.0.0.1:0").unwrap();
    let url = format!("http://{}", listener.local_addr().unwrap());
    let rt = runtime();
    let plan = Plan::Route(RoutePlan::LocalOnly(local(&url)));
    let soon = Duration::from_millis(300);
    for _ in 0..4 {
        assert!(ask_once(&plan, &rt, &question(), soon).await.is_none());
    }
    assert!(rt.available() && rt.background_available());
}

/// The reply needs a cold model's load anyway, and a question dropped during it would give it up.
#[tokio::test]
async fn a_model_not_loaded_yet_is_waited_for_and_a_loaded_one_is_not() {
    let soon = Duration::from_millis(500);
    for (ps, answered) in [(NOT_LOADED, true), (LOADED, false)] {
        let slow = Reply::Late(soon * 3, completion("NO"));
        let (url, _) = ollama_that(ps, slow);
        let plan = Plan::Route(RoutePlan::LocalOnly(local(&url)));
        let outcome = ask_once(&plan, &runtime(), &question(), soon).await;
        assert_eq!(outcome.is_some(), answered, "{ps}");
    }
}

/// Where the reply would skip a resting server for the cloud, so does the question.
#[tokio::test]
async fn a_resting_server_sends_the_question_to_the_cloud() {
    let (_gate, asked_cloud) = no_cloud();
    let rt = runtime();
    for _ in 0..3 {
        rt.record(crate::local_slot::CallOutcome::Strike);
    }
    assert!(!rt.available());
    let plan = Plan::Route(RoutePlan::LocalThenCloud {
        local: local("http://127.0.0.1:9"),
        cloud: cloud(),
    });
    assert!(ask_once(&plan, &rt, &question(), PATIENCE).await.is_none());
    assert_eq!(asked_cloud.load(Ordering::SeqCst), 1);
}

/// For a question PM names the reader of beforehand: a model on this computer has none, and one in Ollama's
/// cloud or on another computer has, wherever the server for it is.
#[tokio::test]
async fn who_reads_the_question_is_known_before_it_is_asked() {
    let rt = runtime();
    let sent_to = |base: &str, model: &str| {
        let arm = LocalArm {
            model: model.into(),
            ..local(base)
        };
        FirstAsked::Local(&arm).sent_to()
    };
    assert_eq!(sent_to("http://127.0.0.1:11434", "gemma"), None);
    assert_eq!(
        sent_to("http://127.0.0.1:11434", "big:cloud"),
        Some("Ollama's cloud")
    );
    assert_eq!(
        sent_to("http://10.0.0.5:11434", "gemma"),
        Some("your Local AI server")
    );

    let plan = Plan::Route(RoutePlan::LocalThenCloud {
        local: local("http://127.0.0.1:9"),
        cloud: cloud(),
    });
    let first = first_asked(&plan, &rt, &[]).await.unwrap();
    assert_eq!((first.model(), first.sent_to()), ("gemma", None));
    for _ in 0..3 {
        rt.record(crate::local_slot::CallOutcome::Strike);
    }
    let first = first_asked(&plan, &rt, &[]).await.unwrap();
    assert_eq!(
        (first.model(), first.sent_to()),
        ("a/b", Some("OpenRouter"))
    );
}

/// A longer answer than a line, for a question that says how long.
#[tokio::test]
async fn a_question_may_ask_for_a_longer_answer() {
    let (url, seen) = ollama("Buy milk.");
    let arm = local(&url);
    let outcome = FirstAsked::Local(&arm)
        .ask(&runtime(), &question(), PATIENCE, 200)
        .await;
    assert_eq!(outcome.unwrap().completion.text, "Buy milk.");
    assert_eq!(seen.lock().unwrap()[2].json()["max_tokens"], 200);
    // One whose answer somebody waits for hears why there is none.
    let rt = runtime();
    rt.set_local_ai_on(false);
    let first = FirstAsked::Local(&arm);
    let why = first.ask(&rt, &question(), PATIENCE, 200).await;
    assert!(why.err().unwrap().to_string().contains("Local AI is off"));
    assert!(first.can_be_given_up() && first.held_back().is_none());
}

/// The question goes where the reply would go first: past a resting server to the cloud, and in a list
/// to its first row and no further. Local AI off asks nothing on this computer.
#[tokio::test]
async fn the_question_goes_to_the_row_the_reply_would_ask_first() {
    let (_gate, asked_cloud) = no_cloud();
    let (url, seen) = ollama_that(LOADED, Reply::Http(500, "{}".into()));
    let rt = runtime();
    let list = Plan::Ladder(crate::llm_gateway::Ladder::new(vec![
        Rung::Local(local(&url)),
        Rung::Cloud(cloud()),
    ]));
    assert!(ask_once(&list, &rt, &question(), PATIENCE).await.is_none());
    assert_eq!(seen.lock().unwrap().len(), 3);
    // Once is the walk looking at the limit of every row; a request to the second would ask it again.
    assert_eq!(asked_cloud.load(Ordering::SeqCst), 1, "no walk");

    rt.set_local_ai_on(false);
    let only = Plan::Route(RoutePlan::LocalOnly(local("http://127.0.0.1:9")));
    assert!(ask_once(&only, &rt, &question(), PATIENCE).await.is_none());
    assert_eq!(seen.lock().unwrap().len(), 3);
}
