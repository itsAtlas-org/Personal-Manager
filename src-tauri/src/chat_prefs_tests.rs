// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

//! Everything here is invented.

use super::*;
use crate::assistant::changes::Entry;

struct Store {
    _dir: tempfile::TempDir,
    conn: Connection,
}

impl std::ops::Deref for Store {
    type Target = Connection;
    fn deref(&self) -> &Connection {
        &self.conn
    }
}

fn store() -> Store {
    let dir = tempfile::tempdir().unwrap();
    let conn = crate::db::open(&dir.path().join("pm.sqlite"), &"00".repeat(32)).unwrap();
    Store { _dir: dir, conn }
}

/// A chat with these questions, each answered, the last one `ago` minutes ago.
fn chat_with(conn: &Connection, lines: &[&str], ago: i64) -> i64 {
    conn.execute("INSERT INTO conversations(title) VALUES ('c')", [])
        .unwrap();
    let chat = conn.last_insert_rowid();
    let sql = "INSERT INTO chat_sessions(conversation_id, scope) VALUES (?1, 'general')";
    conn.execute(sql, [chat]).unwrap();
    for line in lines {
        say(conn, chat, "user", line, ago);
        say(conn, chat, "assistant", "I live in Paris, by the way.", ago);
    }
    chat
}

fn say(conn: &Connection, chat: i64, role: &str, words: &str, ago: i64) -> i64 {
    conn.execute(
        "INSERT INTO messages(conversation_id, role, content, created_at) \
         VALUES (?1, ?2, ?3, datetime('now', ?4))",
        params![chat, role, words, format!("-{ago} minutes")],
    )
    .unwrap();
    conn.last_insert_rowid()
}

fn read_to(conn: &Connection, chat: i64) -> Option<i64> {
    let sql = "SELECT prefs_covers_up_to_turn_id FROM chat_sessions WHERE conversation_id = ?1";
    conn.query_row(sql, [chat], |r| r.get(0)).unwrap()
}

fn words(lines: &[Line]) -> Vec<&str> {
    lines.iter().map(|l| l.words.as_str()).collect()
}

fn found(value: &str, sure: bool) -> Found {
    Found {
        draft: DraftPreference {
            scope: "global".into(),
            value: value.into(),
            kind: Some("fact".into()),
            ..DraftPreference::default()
        },
        line: 0,
        old: None,
        sure,
    }
}

fn until(value: &str, ends_on: Option<&str>) -> Found {
    let mut one = found(value, false);
    one.draft.ends_on = ends_on.map(str::to_owned);
    one
}

fn put(conn: &Connection, place: Place, found: Vec<Found>) -> usize {
    put_away(conn, place, found, 2, Some("a/model")).unwrap()
}

fn kept(conn: &Connection) -> Vec<String> {
    let all = preferences::list_preferences(conn).unwrap();
    all.into_iter().map(|p| p.value).collect()
}

fn about(entries: Vec<Entry>) -> Vec<String> {
    entries.into_iter().map(|e| e.about).collect()
}

const LEEDS: &str = "I live in Leeds these days.";

// --- what is read, and when -------------------------------------------------------------------------------------

#[test]
fn a_chat_is_read_once_it_has_been_quiet_and_only_what_is_new() {
    let conn = store();
    let chat = chat_with(&conn, &[LEEDS, "I work at the library."], 30);
    let busy = chat_with(&conn, &[LEEDS], 3);
    assert_eq!(quiet_chats(&conn).unwrap(), [chat]);
    let lines = chat_lines(&conn, chat).unwrap();
    assert_eq!(words(&lines), [LEEDS, "I work at the library."]);

    read_up_to(&conn, Place::Chat(chat), lines[1].read_to).unwrap();
    assert!(quiet_chats(&conn).unwrap().is_empty());
    assert!(chat_lines(&conn, chat).unwrap().is_empty());

    say(&conn, chat, "user", "I have two cats.", 20);
    assert!(quiet_chats(&conn).unwrap().is_empty(), "no answer yet");
    say(&conn, chat, "assistant", "Nice.", 20);
    assert_eq!(quiet_chats(&conn).unwrap(), [chat]);
    assert_eq!(
        words(&chat_lines(&conn, chat).unwrap()),
        ["I have two cats."]
    );
    assert_ne!(chat, busy);
}

#[test]
fn a_line_that_is_not_the_persons_is_never_read() {
    let conn = store();
    let chat = chat_with(&conn, &[LEEDS], 30);
    let reply = read_last(&conn, chat);
    came_from_focus(&conn, chat, reply).unwrap();
    assert!(quiet_chats(&conn).unwrap().is_empty());
}

fn read_last(conn: &Connection, chat: i64) -> i64 {
    let sql = "SELECT MAX(id) FROM messages WHERE conversation_id = ?1";
    conn.query_row(sql, [chat], |r| r.get(0)).unwrap()
}

/// A question in Focus, asked `ago` minutes ago.
fn ask_in_focus(conn: &Connection, question: &str, typed: bool, health: bool, ago: i64) {
    let asked_at = Utc::now() - chrono::Duration::minutes(ago);
    let new = focus::New {
        question,
        answer: "I live in Paris.",
        model: "a/model",
        local: true,
        asked_at,
        about_pm: None,
        web: None,
        health,
        typed,
    };
    focus::keep(conn, &new, asked_at).unwrap();
}

#[test]
fn of_focus_only_what_was_typed_from_now_on_is_read() {
    let conn = store();
    ask_in_focus(&conn, "I was born in Hull.", true, false, 90);
    let now = Utc::now();
    assert!(
        focus_lines(&conn, now).unwrap().is_empty(),
        "the first look"
    );
    ask_in_focus(&conn, LEEDS, true, false, 30);
    ask_in_focus(&conn, "I live on the moon.", false, false, 29);
    ask_in_focus(&conn, "I sleep badly these days.", true, true, 28);
    let lines = focus_lines(&conn, now).unwrap();
    assert_eq!(words(&lines), [LEEDS, "", ""], "said aloud, and of health");
    assert_eq!(talk_of(&lines).numbered().len(), 1);

    ask_in_focus(&conn, "And now?", true, false, 2);
    assert!(focus_lines(&conn, now).unwrap().is_empty(), "still at it");
    let later = now + chrono::Duration::minutes(QUIET_MINUTES);
    let lines = focus_lines(&conn, later).unwrap();
    read_up_to(&conn, Place::Focus, lines[3].read_to).unwrap();
    assert!(focus_lines(&conn, later).unwrap().is_empty());
}

/// What the person typed in Focus may go to the assistant's model only, whoever the Background one belongs to.
#[test]
fn each_place_has_its_own_model() {
    assert_eq!(Place::Focus.role(), Role::Assistant);
    assert_eq!(Place::Chat(1).role(), Role::Background);
}

fn line(words: &str, read_to: i64, at: &str) -> Line {
    Line {
        words: words.into(),
        read_to,
        written: at.parse().unwrap(),
    }
}

/// "Until Friday" counts from the person's day the newest line was written on: late on the 25th UTC is the 26th in
/// Auckland. A closing "thanks!" days later isn't asked about, so it mustn't date the rest.
#[test]
fn what_is_read_is_dated_by_its_newest_line_in_the_persons_zone() {
    let lines = [
        line(LEEDS, 2, "2026-12-20T09:00:00Z"),
        line("I'm in Lisbon until Friday.", 4, "2026-12-25T23:30:00Z"),
        line("Thanks!", 6, "2026-12-29T09:00:00Z"),
    ];
    let day = |zone| written_on(&lines, zone).to_string();
    assert_eq!(day(chrono_tz::Pacific::Auckland), "2026-12-26");
    assert_eq!(day(chrono_tz::America::Los_Angeles), "2026-12-25");
}

#[test]
fn no_more_lines_than_fit_the_model_and_one_request() {
    let day = NaiveDate::from_ymd_opt(2026, 12, 25).unwrap();
    let lines: Vec<Line> = (0..80)
        .map(|n| line(LEEDS, n, "2026-12-20T09:00:00Z"))
        .collect();
    assert_eq!(that_fit(&lines, None, day), noticed::MOST);
    let fit: Vec<usize> = (100..3_000)
        .step_by(100)
        .map(|ceiling| that_fit(&lines, Some(ceiling), day))
        .collect();
    assert!(fit.is_sorted(), "{fit:?}");
    assert!(
        fit.iter().any(|n| (1..noticed::MOST).contains(n)),
        "{fit:?}"
    );
    assert_eq!(that_fit(&lines, Some(100), day), 0);
}

// --- what becomes of it -----------------------------------------------------------------------------------------

#[test]
fn what_is_sure_is_kept_and_shown_the_rest_waits() {
    let conn = store();
    let chat = chat_with(&conn, &[LEEDS], 30);
    let all = vec![found(LEEDS, true), found("I like olives a lot.", false)];
    assert_eq!(put(&conn, Place::Chat(chat), all), 2);
    assert_eq!(kept(&conn), [LEEDS]);
    let shown = changes::unseen(&conn).unwrap();
    assert_eq!(shown[0].origin.from, From::Noticed);
    assert_eq!(shown[0].origin.conversation, Some(chat));
    let id = shown[0].id;
    assert_eq!(about(shown), [LEEDS]);
    assert_eq!(
        about(changes::waiting(&conn).unwrap()),
        ["I like olives a lot."]
    );
    assert_eq!(read_to(&conn, chat), Some(2));

    changes::saw(&conn, id).unwrap();
    assert!(changes::unseen(&conn).unwrap().is_empty());
    assert_eq!(kept(&conn), [LEEDS], "seen isn't undone");
}

#[test]
fn what_was_taken_back_is_not_shown_and_not_learned_again() {
    let conn = store();
    put(&conn, Place::Focus, vec![found(LEEDS, true)]);
    let id = changes::unseen(&conn).unwrap()[0].id;
    let _ = changes::undo(&conn, &[id], false).unwrap();
    assert!(kept(&conn).is_empty());
    assert!(changes::unseen(&conn).unwrap().is_empty());
}

/// PM never changes what it holds by itself, however sure the model is.
#[test]
fn what_goes_against_something_kept_is_asked_about() {
    let conn = store();
    let add = |value| {
        let source = preferences::SOURCE_USER;
        preferences::add_preference(&conn, "global", None, None, value, source, 1.0, true).unwrap()
    };
    let york = add("I live in York");
    let paris = add("I'm in Paris this winter");
    let against = Found {
        old: Some(york),
        ..found(LEEDS, true)
    };
    let mut longer = until("I'm in Paris this winter", Some("9999-01-05"));
    longer.sure = true;
    assert_eq!(put(&conn, Place::Focus, vec![against, longer]), 2);
    assert!(changes::unseen(&conn).unwrap().is_empty());
    assert_eq!(changes::waiting(&conn).unwrap().len(), 2);
    let ends = preferences::stored(&conn, paris).unwrap().unwrap().ends_on;
    assert_eq!(ends, None, "the old one holds until the yes");
}

#[test]
fn the_same_in_other_words_is_nothing_new() {
    let conn = store();
    put(&conn, Place::Focus, vec![found(LEEDS, true)]);
    let again = vec![found("i live in leeds these days", true)];
    assert_eq!(put(&conn, Place::Focus, again), 0);
    let twice = vec![
        found("I like olives a lot.", false),
        found("I like olives a lot!", true),
    ];
    assert_eq!(put(&conn, Place::Focus, twice), 1);
    let trip = |day| format!("I'm in Lisbon with my sister and both of the children until {day}");
    let another = vec![found(&trip("Friday"), false), found(&trip("Sunday"), false)];
    assert_eq!(put(&conn, Place::Focus, another), 2);
    assert_eq!(kept(&conn), [LEEDS]);
}

#[test]
fn what_is_over_already_is_left_out() {
    let conn = store();
    let over = vec![until(
        "I'm in Lisbon until 14 February.",
        Some("2020-02-14"),
    )];
    assert_eq!(put(&conn, Place::Focus, over), 0);
}

#[test]
fn a_waiting_one_takes_the_end_it_is_said_again_with() {
    let conn = store();
    let say = |ends_on| put(&conn, Place::Focus, vec![until("I am in Paris", ends_on)]);
    assert_eq!(say(None), 1);
    assert_eq!(say(Some("9999-01-01")), 0);
    assert_eq!(say(None), 0, "saying less takes no end away");
    let waiting = changes::waiting(&conn).unwrap();
    assert_eq!(waiting.len(), 1);
    let change = serde_json::to_string(&waiting[0].change).unwrap();
    assert!(change.contains("9999-01-01"), "{change}");
}

/// It names the very message, and deleted it isn't learned from there again: no message is read twice.
#[test]
fn a_memory_points_to_its_message_and_a_deleted_one_is_not_read_again() {
    let conn = store();
    let chat = chat_with(&conn, &["What is due this week?"], 40);
    let message = say(&conn, chat, "user", LEEDS, 30);
    let reply = say(&conn, chat, "assistant", "Noted.", 30);
    let one = Found {
        line: reply,
        ..found(LEEDS, true)
    };
    put_away(&conn, Place::Chat(chat), vec![one], reply, None).unwrap();
    let memory = preferences::list_preferences(&conn).unwrap().remove(0);
    assert_eq!(
        (memory.conversation_id, memory.message_id),
        (Some(chat), Some(message))
    );
    memories::delete(&conn, memory.id).unwrap();
    assert!(quiet_chats(&conn).unwrap().is_empty());
}

#[test]
fn a_rule_that_names_a_project_is_kept_for_that_one() {
    let projects = ["Atlas".to_owned(), "PM".to_owned(), "Garden".to_owned()];
    let of = |is, words: &str| {
        let one = noticed::one(is, words);
        draft_of(&one, &projects).project_name
    };
    use noticed::Is;
    let rule = "Always answer in German about Atlas.";
    assert_eq!(of(Is::Preference, rule).as_deref(), Some("Atlas"));
    assert_eq!(of(Is::Fact, "I work on Atlas on Mondays."), None);
    assert_eq!(of(Is::Preference, "Put the Gardening tips first."), None);
    assert_eq!(
        of(Is::Preference, "Atlas and Garden get short notes."),
        None
    );
}
