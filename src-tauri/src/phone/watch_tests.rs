// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

use super::*;
use tokio::io::{split, DuplexStream};

fn account(kind: Kind) -> Account {
    Account {
        kind,
        name: "mira@example.com".into(),
    }
}

fn password() -> Pass {
    Pass::Password(Zeroizing::new("not \"a\" real one".into()))
}

/// A mail server that reads what it expects and says what it is given.
async fn play(server: DuplexStream, script: Vec<(&'static str, String)>) -> DuplexStream {
    let (read, mut write) = split(server);
    let mut read = BufReader::new(read);
    write.write_all(b"* OK ready\r\n").await.unwrap();
    for (wants, says) in script {
        let mut line = String::new();
        read.read_line(&mut line).await.unwrap();
        let (tag, said) = line
            .trim_end()
            .split_once(' ')
            .unwrap_or(("", line.trim_end()));
        assert!(
            said.starts_with(wants) || line.trim_end() == wants,
            "{line:?} for {wants:?}"
        );
        // In two parts, so that a line that arrives in halves is read whole.
        let says = says.replace("TAG", tag);
        let (a, b) = says.as_bytes().split_at(says.len() / 2);
        write.write_all(a).await.unwrap();
        tokio::task::yield_now().await;
        write.write_all(b).await.unwrap();
    }
    read.into_inner().unsplit(write)
}

fn hello(next: u32) -> Vec<(&'static str, String)> {
    vec![
        ("LOGIN \"mira@example.com\" \"not \\\"a\\\" real one\"", "TAG OK in\r\n".into()),
        ("CAPABILITY", "* CAPABILITY IMAP4rev1 IDLE UIDPLUS\r\nTAG OK\r\n".into()),
        (
            "EXAMINE INBOX",
            format!("* 3 EXISTS\r\n* OK [UIDVALIDITY 7] ok\r\n* OK [UIDNEXT {next}] ok\r\nTAG OK [READ-ONLY]\r\n"),
        ),
    ]
}

fn one(uid: u32, subject: &str) -> String {
    let head = format!("From: Juno Park <juno@example.com>\r\nSubject: {subject}\r\n\r\n");
    format!(
        "* 4 FETCH (UID {uid} INTERNALDATE \"12-Jan-2027 12:20:05 +0100\" BODY[HEADER.FIELDS (FROM SUBJECT)] {{{}}}\r\n{head})\r\n",
        head.len()
    )
}

async fn go(
    script: Vec<(&'static str, String)>,
    knocks: Vec<Knock>,
    place: &mut Option<Place>,
) -> (Fault, Vec<Event>) {
    go_as(Kind::Icloud, password(), script, knocks, place).await
}

async fn go_as(
    kind: Kind,
    pass: Pass,
    script: Vec<(&'static str, String)>,
    knocks: Vec<Knock>,
    place: &mut Option<Place>,
) -> (Fault, Vec<Event>) {
    let (ours, theirs) = tokio::io::duplex(64);
    let server = tokio::spawn(play(theirs, script));
    let (tell, mut hear) = unbounded_channel();
    for k in knocks {
        tell.send(k).unwrap();
    }
    let mut events = Vec::new();
    let ended = stay(ours, (&account(kind), &pass), &mut hear, place, &mut |e| {
        events.push(e)
    })
    .await;
    server.await.unwrap();
    (ended, events)
}

#[tokio::test]
async fn a_mail_that_arrives_is_told_with_its_time() {
    let mut script = hello(41);
    script.push(("IDLE", "+ idling\r\n* 3 RECENT\r\n* 4 EXISTS\r\n".into()));
    script.push(("DONE", "p4 OK done\r\n".into()));
    script.push((
        "UID FETCH 41:*",
        format!("{}TAG OK\r\n", one(41, "=?utf-8?q?Lunch_=E2=98=95?=")),
    ));
    script.push(("IDLE", "+ idling\r\n* BYE\r\n".into()));
    let mut place = None;
    let (ended, events) = go(script, vec![], &mut place).await;
    assert_eq!(ended, GONE);
    let mail = Mail {
        from: "Juno Park".into(),
        subject: "Lunch ☕".into(),
        id: None,
        arrived: Some(1_799_752_805),
    };
    assert_eq!(
        events,
        vec![
            Event::Listening,
            Event::Rest,
            Event::Mail(mail),
            Event::Rest
        ]
    );
    assert_eq!(place, Some(Place { life: 7, next: 42 }));
}

#[tokio::test]
async fn what_came_while_the_connection_was_away_is_told_once() {
    let mut script = hello(43);
    // The server gives the last mail again when none is new, and that isn't news.
    script.push((
        "UID FETCH 42:*",
        format!("{}{}TAG OK\r\n", one(41, "Old"), one(42, "New")),
    ));
    script.push(("IDLE", "+ idling\r\n* BYE\r\n".into()));
    let mut place = Some(Place { life: 7, next: 42 });
    let (_, events) = go(script, vec![], &mut place).await;
    let told: Vec<_> = events
        .iter()
        .filter_map(|e| match e {
            Event::Mail(m) => Some(m.subject.as_str()),
            _ => None,
        })
        .collect();
    assert_eq!(told, vec!["New"]);
}

#[tokio::test]
async fn a_new_life_of_the_inbox_starts_afresh() {
    let mut script = hello(5);
    script.push(("IDLE", "+ idling\r\n* BYE\r\n".into()));
    let mut place = Some(Place { life: 6, next: 900 });
    let (_, events) = go(script, vec![], &mut place).await;
    assert_eq!(events, vec![Event::Listening, Event::Rest]);
    assert_eq!(place, Some(Place { life: 7, next: 5 }));
}

#[tokio::test]
async fn a_knock_proves_the_connection_and_stop_ends_it() {
    let mut script = hello(41);
    script.push(("IDLE", "+ idling\r\n".into()));
    script.push(("DONE", "p4 OK done\r\n".into()));
    script.push(("IDLE", "+ idling\r\n".into()));
    script.push(("DONE", "p5 OK done\r\n".into()));
    script.push(("LOGOUT", String::new()));
    let (ended, events) = go(script, vec![Knock::Now, Knock::Stop], &mut None).await;
    assert_eq!(ended, Fault::Stop);
    assert_eq!(
        events,
        vec![Event::Listening, Event::Rest, Event::Alive, Event::Rest]
    );
}

#[tokio::test]
async fn a_mail_that_comes_as_the_wait_ends_is_not_missed() {
    let mut script = hello(41);
    script.push(("IDLE", "+ idling\r\n".into()));
    script.push(("DONE", "* 4 EXISTS\r\np4 OK done\r\n".into()));
    script.push((
        "UID FETCH 41:*",
        format!("{}TAG OK\r\n", one(41, "Just now")),
    ));
    script.push(("IDLE", "+ idling\r\n* BYE\r\n".into()));
    let (_, events) = go(script, vec![Knock::Now], &mut None).await;
    assert!(events
        .iter()
        .any(|e| matches!(e, Event::Mail(m) if m.subject == "Just now")));
}

#[tokio::test]
async fn a_refused_password_stops_and_a_busy_server_doesnt() {
    let refusal = |says: &str| vec![("LOGIN", format!("TAG NO {says}\r\n"))];
    let (ended, _) = go(refusal("[AUTHENTICATIONFAILED] no"), vec![], &mut None).await;
    assert!(matches!(ended, Fault::Final(_)));
    let (ended, _) = go(refusal("[UNAVAILABLE] later"), vec![], &mut None).await;
    assert!(matches!(ended, Fault::Lost(_)));
}

#[tokio::test]
async fn gmail_signs_in_with_a_pass_and_gives_its_own_number() {
    let mut script = hello(41);
    // "user=mira@example.com^Aauth=Bearer pass^A^A"
    script[0].0 = "AUTHENTICATE XOAUTH2 dXNlcj1taXJhQGV4YW1wbGUuY29tAWF1dGg9QmVhcmVyIHBhc3MBAQ==";
    script.push(("IDLE", "+ idling\r\n* 4 EXISTS\r\n".into()));
    script.push(("DONE", "p4 OK done\r\n".into()));
    let mail = one(41, "Hello").replace("(UID 41", "(X-GM-MSGID 1278455344230334865 UID 41");
    script.push((
        "UID FETCH 41:* (UID X-GM-MSGID",
        format!("{mail}TAG OK\r\n"),
    ));
    script.push(("IDLE", "+ idling\r\n* BYE\r\n".into()));
    let pass = Pass::Bearer(Zeroizing::new("pass".into()));
    let (_, events) = go_as(Kind::Gmail, pass, script, vec![], &mut None).await;
    assert!(
        events
            .iter()
            .any(|e| matches!(e, Event::Mail(m) if m.id.as_deref() == Some("11bdfc5cae0c8191"))),
        "{events:?}"
    );
}

#[tokio::test]
async fn a_refused_pass_is_answered_and_ends_it() {
    let script = vec![
        ("AUTHENTICATE", "+ eyJzdGF0dXMiOiI0MDAifQ==\r\n".into()),
        (
            "",
            "p1 NO [AUTHENTICATIONFAILED] Invalid credentials\r\n".into(),
        ),
    ];
    let pass = Pass::Bearer(Zeroizing::new("old".into()));
    let (ended, _) = go_as(Kind::Gmail, pass, script, vec![], &mut None).await;
    assert_eq!(ended, Fault::Final(Kind::Gmail.refused()));
}

#[test]
fn the_service_is_told_whose_mail_it_is() {
    let mail = Event::Mail(Mail {
        from: "Juno".into(),
        subject: "Hi \"you\"".into(),
        id: Some("1f".into()),
        arrived: None,
    });
    assert_eq!(
        line_for("a@example.com", &mail).unwrap(),
        r#"{"account":"a@example.com","kind":"mail","from":"Juno","text":"Hi \"you\"","id":"1f"}"#
    );
    assert_eq!(line_for("a", &Event::Rest), None);
}

#[tokio::test]
async fn a_mailbox_without_an_open_connection_says_so() {
    let mut script = hello(41);
    script.truncate(2);
    script[1].1 = "* CAPABILITY IMAP4rev1\r\nTAG OK\r\n".into();
    let (ended, _) = go(script, vec![], &mut None).await;
    assert!(matches!(ended, Fault::Final(_)));
}

#[test]
fn an_answer_is_whole_only_with_its_pieces() {
    assert_eq!(shape(b"* 4 EXISTS"), Shape::Line);
    assert_eq!(shape(b"* 4 EXISTS\r\n"), Shape::Whole);
    assert_eq!(shape(b"* X {4}\r\nab"), Shape::Piece { until: 13 });
    // A piece that ends like a line isn't the end of the answer.
    assert_eq!(shape(b"* X {4}\r\nab\r\n"), Shape::Line);
    assert_eq!(shape(b"* X {4}\r\nab\r\n)\r\n"), Shape::Whole);
}

#[test]
fn times_are_read_with_their_zone() {
    assert_eq!(when(" 1-Jan-1970 00:00:00 +0000"), Some(0));
    assert_eq!(when("29-Feb-2028 23:59:59 -0730"), Some(1_835_508_599));
    assert_eq!(when("nonsense"), None);
}
