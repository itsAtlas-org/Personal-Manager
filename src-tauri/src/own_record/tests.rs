// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

use rusqlite::Connection;

use super::*;

const DB_KEY: &str = "00112233445566778899aabbccddeeff00112233445566778899aabbccddeeff";
const HERE: &str = "this-computer";
const DAY: i64 = 86_400;
const NOW: i64 = 1_800_000_000;
const PLAIN: report::With = report::With {
    full: false,
    actions: false,
    asked: false,
};
const FULL: report::With = report::With {
    full: true,
    ..PLAIN
};

fn open() -> (tempfile::TempDir, Connection) {
    let dir = tempfile::tempdir().unwrap();
    let conn = crate::db::open(&dir.path().join("pm.sqlite"), DB_KEY).unwrap();
    (dir, conn)
}

fn run(began: i64) -> last_run::Run {
    last_run::Run::new(began, "3.0.0", "linux x86_64".into())
}

fn entry(kind: Kind, what: &str, at: i64) -> Entry {
    Entry {
        kind,
        what: what.into(),
        place: String::new(),
        screen: "mail".into(),
        words: "no such file: /home/me/Letter to Ada.txt".into(),
        at,
        ms: 0,
    }
}

fn put(conn: &Connection, run: &last_run::Run, entries: &[Entry]) {
    store::write(conn, HERE, run, None, None, entries).unwrap();
}

fn count(conn: &Connection, table: &str) -> i64 {
    conn.query_row(&format!("SELECT COUNT(*) FROM {table}"), [], |r| r.get(0))
        .unwrap()
}

/// PM's own `eprintln!` hands on the text as the code has it, the place, and the filled-in line.
#[test]
fn a_line_for_stderr_is_recorded_with_its_text_as_the_code_has_it() {
    let who = "Ada's letters";
    eprintln!("own record test: {who} couldn't be read ({})", 7);
    let found = queue()
        .0
        .iter()
        .rev()
        .find(|e| e.what == "own record test: {who} couldn't be read ({})")
        .cloned()
        .expect("the line is in the queue");
    assert_eq!(found.kind, Kind::Line);
    assert_eq!(
        found.words,
        "own record test: Ada's letters couldn't be read (7)"
    );
    assert!(
        found.place.starts_with("src/own_record/tests.rs:"),
        "{}",
        found.place
    );
}

#[test]
fn a_place_never_names_the_folder_somebody_builds_in() {
    assert_eq!(place("src/drive.rs", 3), "src/drive.rs:3");
    assert_eq!(place("src\\mail\\mod.rs", 3), "src/mail/mod.rs:3");
    assert_eq!(place("/home/me/pm/src-tauri/src/lib.rs", 3), "src/lib.rs:3");
    assert_eq!(
        place(
            "/home/me/.cargo/registry/src/index.crates.io-1/tokio-1.0/src/a.rs",
            3
        ),
        "tokio-1.0/src/a.rs:3"
    );
    let ours = "/home/me/.cargo/git/checkouts/thing-1/abc/src/a.rs";
    assert_eq!(place(ours, 3), "a.rs:3");
    assert_eq!(place("C:\\Users\\me\\thing\\b.rs", 3), "b.rs:3");
    assert_eq!(
        place("/rustc/0f1e2d/library/core/src/option.rs", 3),
        "core/src/option.rs:3"
    );
}

#[test]
fn the_queue_drops_the_oldest_and_keeps_its_order_after_a_failed_write() {
    let mut queue = Queue::default();
    for i in 0..QUEUE_MOST + 3 {
        queue.add(entry(Kind::Failed, &i.to_string(), NOW));
    }
    let all = queue.take();
    assert_eq!((all.len(), &*all[0].what), (QUEUE_MOST, "3"));
    queue.add(entry(Kind::Failed, "meanwhile", NOW));
    queue.put_back(all);
    let all = queue.take();
    assert_eq!(all.len(), QUEUE_MOST);
    assert_eq!(all.last().unwrap().what, "meanwhile");
    assert_eq!(all[0].what, "4", "the oldest had to go");
}

#[test]
fn the_same_thing_again_soon_is_counted_and_not_written_twice() {
    let (_dir, conn) = open();
    let this = run(NOW);
    let mut slow = entry(Kind::Slow, "list_mail", NOW);
    slow.ms = 1_500;
    let mut slower = entry(Kind::Slow, "list_mail", NOW + 60);
    slower.ms = 4_500;
    put(&conn, &this, &[slow.clone(), slower]);
    assert_eq!(count(&conn, "record_events"), 1);
    slow.at = NOW + 3 * 3600;
    put(&conn, &this, &[slow]);
    assert_eq!(
        count(&conn, "record_events"),
        2,
        "hours later it is a new one"
    );
    let groups = store::groups(&conn, HERE, Kind::Slow, 0).unwrap();
    assert_eq!(groups.len(), 1);
    assert_eq!(
        (groups[0].times, groups[0].total_ms, groups[0].worst_ms),
        (3, 7_500, 4_500)
    );
    assert_eq!(count(&conn, "record_runs"), 1);
}

/// A run that never closed is known at the next start, also when it never got as far as a store.
#[test]
fn a_run_that_stopped_without_closing_is_told_from_one_that_closed() {
    let (_dir, conn) = open();
    let closed = run(NOW - 300);
    put(&conn, &closed, &[]);
    store::ended(&conn, &closed.token, NOW - 200).unwrap();
    let mut cut = run(NOW - 100);
    cut.panics.push(last_run::Panic {
        at: NOW - 90,
        place: "src/lib.rs:1".into(),
    });
    let this = run(NOW);
    store::write(&conn, HERE, &this, Some(900), Some(&cut), &[]).unwrap();
    // Written again: nothing twice.
    store::write(&conn, HERE, &this, Some(900), Some(&cut), &[]).unwrap();
    let ends: Vec<String> = store::runs(&conn, HERE, 0)
        .unwrap()
        .into_iter()
        .map(|r| r.ending)
        .collect();
    assert_eq!(ends, ["open", "cut", "closed"]);
    let sums = store::sums(&conn, HERE).unwrap();
    assert_eq!((sums.runs, sums.cut, sums.failures), (3, 1, 1));
    assert_eq!(sums.since, Some(NOW - 300));
}

#[test]
fn after_three_months_only_what_a_day_came_to_is_left() {
    let (_dir, conn) = open();
    let old = run(NOW - 100 * DAY);
    put(
        &conn,
        &old,
        &[
            entry(Kind::Failed, "list_mail", NOW - 100 * DAY),
            entry(Kind::Failed, "list_mail", NOW - 100 * DAY + 3_600),
        ],
    );
    store::ended(&conn, &old.token, NOW - 99 * DAY).unwrap();
    let this = run(NOW);
    put(&conn, &this, &[entry(Kind::Failed, "list_mail", NOW)]);
    store::tidy(&conn, NOW).unwrap();
    store::tidy(&conn, NOW).unwrap();
    assert_eq!(count(&conn, "record_events"), 1);
    assert_eq!(
        count(&conn, "record_runs"),
        1,
        "an old run goes with its events"
    );
    let times: i64 = conn
        .query_row("SELECT SUM(times) FROM record_days", [], |r| r.get(0))
        .unwrap();
    assert_eq!(times, 2);
}

/// In a vault several computers open, each sees and deletes only its own.
#[test]
fn another_computers_record_is_neither_shown_nor_deleted() {
    let (_dir, conn) = open();
    put(&conn, &run(NOW), &[entry(Kind::Failed, "list_mail", NOW)]);
    let theirs = run(NOW);
    let failed = [entry(Kind::Failed, "list_tasks", NOW)];
    store::write(&conn, "another", &theirs, None, None, &failed).unwrap();
    assert_eq!(store::sums(&conn, HERE).unwrap().failures, 1);
    assert_eq!(
        store::runs(&conn, HERE, 0).unwrap()[0].ending,
        "open",
        "another computer's start doesn't cut this one's run off"
    );
    let text = report::text(&conn, HERE, 7, FULL, NOW).unwrap();
    assert!(text.contains("list_mail") && !text.contains("list_tasks"));
    store::delete(&conn, HERE).unwrap();
    assert_eq!(store::sums(&conn, HERE).unwrap(), store::Sums::default());
    assert_eq!(store::sums(&conn, "another").unwrap().failures, 1);
}

/// The promise of the Settings page: an error's own words are in a report only when they were asked for.
#[test]
fn a_report_leaves_out_what_errors_said_unless_it_is_asked_for() {
    let (_dir, conn) = open();
    let kinds = [
        Kind::Failed,
        Kind::Slow,
        Kind::Froze,
        Kind::Page,
        Kind::Panic,
        Kind::Line,
    ];
    let cut = run(NOW - 50);
    let entries: Vec<Entry> = kinds
        .iter()
        .map(|kind| entry(*kind, &format!("the_{}", kind.as_str()), NOW - 40))
        .collect();
    put(&conn, &cut, &entries);
    put(&conn, &run(NOW), &[]);
    let text = report::text(&conn, HERE, 7, PLAIN, NOW).unwrap();
    assert!(!text.contains("Ada") && !text.contains("/home"), "{text}");
    for kind in kinds {
        // In its own part, and among the last things before the stop.
        let name = format!("the_{}", kind.as_str());
        assert_eq!(text.matches(&name).count(), 2, "{name} in {text}");
    }
    assert!(text.contains("1 of them stopped without closing"));
    let full = report::text(&conn, HERE, 7, FULL, NOW).unwrap();
    assert!(full.contains("said: no such file: /home/me/Letter to Ada.txt"));
    // Out of the days asked for.
    let later = report::text(&conn, HERE, 1, PLAIN, NOW + 3 * DAY).unwrap();
    assert!(!later.contains("the_failed"), "{later}");
}

/// The report anyone can send (Atlas, 31-12-2026): whatever is recorded, it has no word of the person's, nothing
/// they did, and no time of day. With anything ticked it is another report, and says so.
#[test]
fn the_report_to_send_has_nothing_private_in_it() {
    use super::asked;
    let (_dir, conn) = open();
    let mut time = entry(Kind::Time, "calendar", NOW - 100);
    time.ms = 60_000;
    let cut = run(NOW - 3 * 3600);
    let entries = [
        entry(Kind::Failed, "list_mail", NOW - 3600),
        entry(Kind::Did, "send_mail", NOW - 200),
        time,
    ];
    put(&conn, &cut, &entries);
    let closed = run(NOW - 60);
    put(&conn, &closed, &[]);
    store::ended(&conn, &closed.token, NOW - 10).unwrap();
    asked::begin(&conn, HERE, "call Grace", "3.0.0", NOW - 50).unwrap();

    let clock = regex::Regex::new(r"\d\d:\d\d").unwrap();
    let text = |with| report::text(&conn, HERE, 7, with, NOW).unwrap();
    let to_send = text(PLAIN);
    assert!(to_send.contains("SAFE TO SEND") && to_send.contains("list_mail"));
    assert!(to_send.contains("after 2 h 0 min: failed: 1x  list_mail"));
    for private in ["Ada", "Grace", "/home", "send_mail", "calendar"] {
        assert!(!to_send.contains(private), "{private} in {to_send}");
    }
    assert!(!clock.is_match(&to_send), "{to_send}");

    let (actions, asked) = (true, true);
    for with in [
        FULL,
        report::With { actions, ..PLAIN },
        report::With { asked, ..PLAIN },
    ] {
        let own = text(with);
        assert!(own.contains("FOR YOURSELF") && !own.contains("SAFE TO SEND"));
        assert!(clock.is_match(&own));
    }
}

#[test]
fn the_small_file_is_read_back_and_a_broken_one_counts_as_none() {
    let dir = tempfile::tempdir().unwrap();
    assert_eq!(last_run::read(dir.path()), None);
    let mut file = last_run::File::first();
    file.run = Some(run(NOW));
    last_run::save(dir.path(), &file).unwrap();
    assert_eq!(last_run::read(dir.path()), Some(file));
    std::fs::write(dir.path().join(last_run::FILENAME), "{").unwrap();
    assert_eq!(last_run::read(dir.path()), None);
}

/// What the person did is in a report only when they had it recorded and want it in there.
#[test]
fn a_report_has_what_the_person_did_only_when_it_is_ticked() {
    let (_dir, conn) = open();
    let cut = run(NOW - 9_000);
    let mut did = entry(Kind::Did, "move_mail", NOW - 5_000);
    did.ms = 400;
    let mut time = entry(Kind::Time, "calendar", NOW - 4_000);
    time.ms = 65 * 60_000;
    put(&conn, &cut, &[did, time]);
    put(&conn, &run(NOW), &[]);
    let plain = report::text(&conn, HERE, 7, FULL, NOW).unwrap();
    assert!(
        !plain.contains("move_mail") && !plain.contains("calendar"),
        "{plain}"
    );
    let with = report::With {
        actions: true,
        ..PLAIN
    };
    let text = report::text(&conn, HERE, 7, with, NOW).unwrap();
    assert!(text.contains("TIME IN EACH TAB: 1 h 5 min"), "{text}");
    assert!(text.contains("1x  move_mail  on mail  average 0.4 s, worst 0.4 s"));
    assert_eq!(
        text.matches("move_mail").count(),
        2,
        "also among the last things before the stop"
    );
    let sums = store::sums(&conn, HERE).unwrap();
    assert_eq!((sums.did, sums.minutes, sums.failures), (1, 65, 0));
}

/// Nothing of what a person does is taken before they said yes, and an unanswered question isn't one.
#[test]
fn what_a_person_does_needs_their_yes() {
    let there = |what: &str| queue().0.iter().any(|e| e.what == what);
    note(Kind::Did, "test_before_the_yes", "", "", "", 0);
    note(Kind::Time, "test_before_the_yes", "", "", "", 0);
    assert!(!there("test_before_the_yes"));
    assert_eq!(last_run::File::first().actions, None);
    ACTIONS.store(true, Ordering::Relaxed);
    note(Kind::Did, "test_after_the_yes", "", "", "", 0);
    ACTIONS.store(false, Ordering::Relaxed);
    assert!(there("test_after_the_yes"));
}

/// The assistant's log: a line and what came of it, for the installation it was typed on.
#[test]
fn a_line_to_the_assistant_keeps_what_came_of_it() {
    use super::asked::{self, Step};
    let (_dir, conn) = open();
    let line = "move the dentist to  Friday 3pm";
    asked::begin(&conn, HERE, line, "3.0.0", NOW).unwrap();
    asked::begin(&conn, "another", line, "3.0.0", NOW).unwrap();
    let add = |line: &str, what, said: &str| {
        asked::add(&conn, HERE, line, what, said, NOW + 5).unwrap();
    };
    add(line, Step::Reply, "{\"time\":\"03:00\"}");
    // As the assistant's list keeps a line: its spaces folded.
    add("move the dentist to Friday 3pm", Step::No, "");
    add("a line nobody typed", Step::Yes, "");

    let lines = asked::lines(&conn, HERE, 0, 10).unwrap();
    assert_eq!(lines.len(), 1);
    let steps: Vec<_> = lines[0].steps.iter().map(|s| (s.label, &*s.said)).collect();
    assert_eq!(
        steps,
        [
            ("The model wrote", "{\"time\":\"03:00\"}"),
            ("You said no", "")
        ]
    );
    assert!(lines[0].text.contains("You typed: move the dentist"));

    // The same line again is another entry, and what comes next is its own.
    asked::begin(&conn, HERE, line, "3.0.0", NOW + 60).unwrap();
    add(line, Step::Yes, "");
    let lines = asked::lines(&conn, HERE, 0, 10).unwrap();
    assert_eq!((lines[0].steps.len(), lines[1].steps.len()), (1, 2));

    asked::forget(&conn, HERE, Some(lines[0].id)).unwrap();
    assert_eq!(asked::count(&conn, HERE).unwrap(), 1);
    asked::forget(&conn, HERE, None).unwrap();
    assert_eq!(asked::count(&conn, HERE).unwrap(), 0);
    assert_eq!(asked::count(&conn, "another").unwrap(), 1);
    assert_eq!(count(&conn, "record_asked_steps"), 0);
}

#[test]
fn the_assistants_log_lets_old_lines_go() {
    use super::asked;
    let (_dir, conn) = open();
    asked::begin(&conn, HERE, "old", "3.0.0", NOW - 91 * DAY).unwrap();
    asked::begin(&conn, HERE, "new", "3.0.0", NOW).unwrap();
    asked::tidy(&conn, NOW).unwrap();
    let lines = asked::lines(&conn, HERE, 0, 10).unwrap();
    assert_eq!(lines.iter().map(|l| &*l.line).collect::<Vec<_>>(), ["new"]);
}

/// What was typed to the assistant is in a report only when the person ticks that.
#[test]
fn a_report_has_the_assistants_log_only_when_asked_to() {
    use super::asked::{self, Step};
    let (_dir, conn) = open();
    put(&conn, &run(NOW - 100), &[]);
    asked::begin(&conn, HERE, "call Ada", "3.0.0", NOW - 50).unwrap();
    asked::add(&conn, HERE, "call Ada", Step::Suggested, "a task", NOW - 40).unwrap();
    let text = |with| report::text(&conn, HERE, 7, with, NOW).unwrap();
    for with in [PLAIN, FULL] {
        assert!(!text(with).contains("Ada"));
    }
    let text = text(report::With {
        asked: true,
        ..PLAIN
    });
    assert!(text.contains("WHAT YOU ASKED THE ASSISTANT (the newest first): 1"));
    assert!(text.contains("You typed: call Ada"));
    assert!(text.contains("PM suggested: a task"));
}

/// The page tells only of presses. What PM and the model said is Rust's to write down.
#[test]
fn the_page_can_only_log_what_the_person_pressed() {
    use super::asked::Step;
    assert_eq!(Step::from_page("no"), Some(Step::No));
    for word in ["reply", "answered", "suggested", "saved", "anything"] {
        assert_eq!(Step::from_page(word), None, "{word}");
    }
}
