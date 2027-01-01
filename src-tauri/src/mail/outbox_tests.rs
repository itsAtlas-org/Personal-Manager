// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

//! The outbox against a real store: whom an answer goes to, what the person is shown, and that a mail goes
//! out once and only as it was shown.

use super::super::send::Fate;
use super::*;
use crate::mail::imap::MailError;

const KEY: &str = "00112233445566778899aabbccddeeff00112233445566778899aabbccddeeff";
const SOURCE: &str = "gmail:mia@example.org";

struct Vault {
    conn: Connection,
    _dir: tempfile::TempDir,
}

fn vault() -> Vault {
    let dir = tempfile::tempdir().unwrap();
    let conn = crate::db::open(&dir.path().join("pm.sqlite"), KEY).unwrap();
    store::link_gmail(&conn, "mia@example.org", true, true).unwrap();
    store::link_outlook(&conn, "ann@example.org", false, false).unwrap();
    conn.execute_batch(
        "INSERT INTO mail_folders(id, source_id, path, name, role) \
         VALUES (1, 'gmail:mia@example.org', 'all', 'All', 'all')",
    )
    .unwrap();
    Vault { conn, _dir: dir }
}

fn party(name: &str, address: &str) -> Party {
    Party {
        name: name.into(),
        address: address.into(),
    }
}

/// A mail in the store from `from`, to `to` and in copy to `cc`.
fn mail(conn: &Connection, from: &Party, to: &[Party], cc: &[Party]) -> Mail {
    let uid: i64 = conn
        .query_row("SELECT count(*) + 1 FROM mail_messages", [], |r| r.get(0))
        .unwrap();
    conn.execute(
        "INSERT INTO mail_messages(folder_id, uid, message_id, from_name, from_address, recipients, \
             subject, received_at, seen, flagged, answered, files, body) \
         VALUES (1, ?1, ?2, ?3, ?4, ?5, 'The room', '2026-12-28T09:00:00Z', 1, 0, 0, '[]', 'Is it free?')",
        params![
            uid,
            format!("{uid}@pier4.example"),
            from.name,
            from.address,
            serde_json::json!({"to": to, "cc": cc}).to_string(),
        ],
    )
    .unwrap();
    store::mail(conn, conn.last_insert_rowid())
        .unwrap()
        .unwrap()
        .0
}

fn own() -> Vec<String> {
    vec!["mia@example.org".into(), "ann@example.org".into()]
}

fn mia() -> Party {
    party("Mia", "mia@example.org")
}

fn tom() -> Party {
    party("Tom Reed", "tom@pier4.example")
}

fn about(conn: &Connection, kind: Kind, mail: &Mail, asked: &Answering) -> Draft {
    let account = store::account(conn, SOURCE).unwrap().unwrap();
    let text = mail.text.clone().unwrap();
    let id = start_about(conn, &account, kind, mail, &text, Some(asked), &own()).unwrap();
    draft(conn, id).unwrap()
}

fn addresses(list: &[Party]) -> Vec<&str> {
    list.iter().map(|p| p.address.as_str()).collect()
}

fn edit(d: &Draft) -> Edit {
    Edit {
        source_id: d.source_id.clone(),
        from_name: d.from_name.clone(),
        people: d.people.clone(),
        subject: d.subject.clone(),
        text: d.text.clone(),
        quoted: d.quote.is_some(),
    }
}

fn now() -> DateTime<FixedOffset> {
    "2026-12-29T12:00:00+01:00".parse().unwrap()
}

fn plain() -> Answering {
    Answering::default()
}

/// A new mail to Tom that is ready to go: its id.
fn ready(conn: &Connection) -> i64 {
    let account = store::account(conn, SOURCE).unwrap().unwrap();
    let id = start_new(conn, &account).unwrap();
    let mut e = edit(&draft(conn, id).unwrap());
    e.people.to = vec![tom()];
    e.subject = "The boat".into();
    e.text = "Is it back?".into();
    save(conn, id, &e).unwrap();
    id
}

#[test]
fn an_answer_goes_to_the_sender_and_one_to_all_to_everybody_but_oneself() {
    let v = vault();
    let lee = party("Lee", "lee@pier4.example");
    let own_other = party("", "Ann@Example.org");
    let got = mail(
        &v.conn,
        &tom(),
        &[mia(), lee.clone()],
        &[own_other, tom(), party("", "sue@pier4.example")],
    );
    let d = about(&v.conn, Kind::Reply, &got, &plain());
    assert_eq!(addresses(&d.people.to), ["tom@pier4.example"]);
    assert_eq!((d.people.cc.len(), d.people.bcc.len()), (0, 0));
    assert_eq!(
        (d.subject.as_str(), d.about),
        ("Re: The room", Some(got.row.id))
    );
    assert_eq!(d.came_from, None);

    let d = about(&v.conn, Kind::ReplyAll, &got, &plain());
    assert_eq!(
        addresses(&d.people.to),
        ["tom@pier4.example", "lee@pier4.example"]
    );
    assert_eq!(addresses(&d.people.cc), ["sue@pier4.example"]);

    // Of one's own mail the answer goes on to whom that went.
    let sent = mail(&v.conn, &mia(), &[lee], &[tom()]);
    let d = about(&v.conn, Kind::Reply, &sent, &plain());
    assert_eq!(addresses(&d.people.to), ["lee@pier4.example"]);
    let to_self = mail(&v.conn, &mia(), &[mia()], &[]);
    let d = about(&v.conn, Kind::Reply, &to_self, &plain());
    assert_eq!(addresses(&d.people.to), ["mia@example.org"]);

    // One that is handed on goes to nobody yet.
    let d = about(&v.conn, Kind::Forward, &got, &plain());
    assert_eq!(
        (d.people, d.subject.as_str()),
        (People::default(), "Fwd: The room")
    );
}

/// Only what the person sent says whom they know: nobody comes up by writing to them.
#[test]
fn whom_the_person_wrote_to_comes_up_by_a_few_letters() {
    let v = vault();
    v.conn
        .execute_batch(
            "INSERT INTO mail_folders(id, source_id, path, name, role) \
             VALUES (2, 'gmail:mia@example.org', 'sent', 'Sent', 'sent')",
        )
        .unwrap();
    let sue = party("Sue Hill", "sue@pier4.example");
    let old_tom = party("", "Tom@pier4.example");
    for (from, to, cc) in [
        (mia(), vec![sue.clone()], vec![old_tom]),
        (mia(), vec![tom()], vec![]),
        (party("Tomas", "tomas@evil.example"), vec![mia()], vec![]),
    ] {
        let id = mail(&v.conn, &from, &to, &cc).row.id;
        if from == mia() {
            v.conn
                .execute(
                    "INSERT INTO mail_labels(message_id, folder_id) VALUES (?1, 2)",
                    [id],
                )
                .unwrap();
        }
    }
    let known = |words| store::written_to(&v.conn, words).unwrap();
    assert_eq!(known("tom"), [tom()]);
    assert_eq!(known("PIER4").len(), 2);
    assert_eq!(known("hill sue"), [sue]);
    assert!(known("mia").is_empty());
}

/// A mail that is handed on goes without its files for now, and says so.
#[test]
fn the_files_of_a_mail_that_is_handed_on_are_counted() {
    let v = vault();
    let mut got = mail(&v.conn, &tom(), &[mia()], &[]);
    got.files = vec![crate::mail::shape::MailFile {
        name: "plan.pdf".into(),
        size: 9,
    }];
    assert_eq!(about(&v.conn, Kind::Forward, &got, &plain()).files_left, 1);
    assert_eq!(about(&v.conn, Kind::Reply, &got, &plain()).files_left, 0);
}

/// PM keeps a list's first hundred, so an answer to all of such a mail would leave somebody out unsaid.
#[test]
fn a_mail_to_more_than_pm_keeps_is_not_answered_to_all() {
    let v = vault();
    let many: Vec<Party> = (0..100)
        .map(|n| party("", &format!("p{n}@pier4.example")))
        .collect();
    let got = mail(&v.conn, &tom(), &[mia()], &many);
    let account = store::account(&v.conn, SOURCE).unwrap().unwrap();
    let start = |kind| start_about(&v.conn, &account, kind, &got, "", Some(&plain()), &own());
    assert!(start(Kind::ReplyAll).is_err());
    assert!(start(Kind::Reply).is_ok());
}

#[test]
fn where_a_mail_asks_to_be_answered_is_followed_and_shown() {
    let v = vault();
    let got = mail(&v.conn, &tom(), &[mia()], &[]);
    let asked = Answering {
        reply_to: vec![party("Rooms", "rooms@elsewhere.example")],
        before: vec!["0@pier4.example".into()],
        thread: Some("18f0".into()),
    };
    let d = about(&v.conn, Kind::Reply, &got, &asked);
    assert_eq!(addresses(&d.people.to), ["rooms@elsewhere.example"]);
    assert_eq!(d.came_from.as_deref(), Some("tom@pier4.example"));
    let seen = look(&v.conn, d.id).unwrap();
    assert!(seen.added.is_empty());

    let gone = claim(&v.conn, d.id, &seen.seal, now()).unwrap();
    assert_eq!(gone.thread.as_deref(), Some("18f0"));
    assert_eq!(gone.letter.answers.as_deref(), Some("1@pier4.example"));
    assert_eq!(gone.letter.before, ["0@pier4.example"]);

    // From another account the conversation has no such id, and one that is handed on begins its own.
    v.conn
        .execute_batch(
            "UPDATE connector_sources SET cursor = json_set(cursor, '$.sends', json('true'))",
        )
        .unwrap();
    let d = about(&v.conn, Kind::Reply, &got, &asked);
    let mut e = edit(&d);
    e.source_id = "outlookmail:ann@example.org".into();
    save(&v.conn, d.id, &e).unwrap();
    let seen = look(&v.conn, d.id).unwrap();
    assert_eq!(seen.from.address, "ann@example.org");
    let gone = claim(&v.conn, d.id, &seen.seal, now()).unwrap();
    assert_eq!(gone.thread, None);
    assert!(gone.letter.answers.is_some());
    let d = about(&v.conn, Kind::Forward, &got, &asked);
    let mut e = edit(&d);
    e.people.to = vec![tom()];
    save(&v.conn, d.id, &e).unwrap();
    let seen = look(&v.conn, d.id).unwrap();
    let gone = claim(&v.conn, d.id, &seen.seal, now()).unwrap();
    assert_eq!((gone.thread, gone.letter.answers), (None, None));
}

/// Everybody by name and every word, and who is new to the conversation.
#[test]
fn what_goes_out_is_shown_whole() {
    let v = vault();
    let got = mail(&v.conn, &tom(), &[mia()], &[]);
    let d = about(&v.conn, Kind::Reply, &got, &plain());
    let mut e = edit(&d);
    e.text = "Yes, from two.".into();
    e.from_name = " Mia ".into();
    e.people.bcc = vec![
        party("", "New@Pier5.example"),
        party("", "TOM@pier4.example"),
    ];
    save(&v.conn, d.id, &e).unwrap();
    let seen = look(&v.conn, d.id).unwrap();
    assert_eq!((&seen.from, &seen.to), (&mia(), &vec![tom()]));
    // Tom gets it once.
    assert_eq!(addresses(&seen.bcc), ["New@Pier5.example"]);
    assert_eq!(seen.added, ["new@pier5.example"]);
    assert!(seen.words.starts_with("Yes, from two.\n\nOn "));
    assert!(seen
        .words
        .ends_with("Tom Reed <tom@pier4.example> wrote:\n> Is it free?"));
    let gone = claim(&v.conn, d.id, &seen.seal, now()).unwrap();
    assert_eq!(gone.letter.everybody().count(), 2);
    assert_eq!(
        words(&gone.letter.text, gone.letter.quote.as_ref()),
        seen.words
    );
    // The name is there for the next mail.
    let account = store::account(&v.conn, SOURCE).unwrap().unwrap();
    let next = start_new(&v.conn, &account).unwrap();
    assert_eq!(draft(&v.conn, next).unwrap().from_name, "Mia");
    // And what is quoted can be left out.
    let d = about(&v.conn, Kind::Reply, &got, &plain());
    let mut e = edit(&d);
    (e.text, e.quoted) = ("Yes.".into(), false);
    save(&v.conn, d.id, &e).unwrap();
    assert_eq!(look(&v.conn, d.id).unwrap().words, "Yes.");
}

/// The one rule: a press sends what was on the screen, or nothing.
#[test]
fn a_mail_that_changed_since_it_was_shown_does_not_go() {
    let v = vault();
    let id = ready(&v.conn);
    let base = edit(&draft(&v.conn, id).unwrap());
    let seen = look(&v.conn, id).unwrap();
    let changes: [fn(&mut Edit); 5] = [
        |e| e.text.push('!'),
        |e| e.subject.push('!'),
        |e| e.from_name.push('!'),
        |e| e.people.bcc.push(party("", "x@pier4.example")),
        |e| e.people.to[0].address = "tom@pier5.example".into(),
    ];
    for change in changes {
        let mut e = base.clone();
        change(&mut e);
        save(&v.conn, id, &e).unwrap();
        assert!(claim(&v.conn, id, &seen.seal, now()).is_err());
        assert_eq!(draft(&v.conn, id).unwrap().state, State::Draft);
    }
    // Put back, it is what was shown.
    save(&v.conn, id, &base).unwrap();
    assert!(claim(&v.conn, id, "", now()).is_err());
    assert!(claim(&v.conn, id, &seen.seal, now()).is_ok());
}

#[test]
fn a_mail_goes_once_and_nothing_touches_it_on_its_way() {
    let v = vault();
    let id = ready(&v.conn);
    let e = edit(&draft(&v.conn, id).unwrap());
    let seal = look(&v.conn, id).unwrap().seal;
    claim(&v.conn, id, &seal, now()).unwrap();
    assert!(claim(&v.conn, id, &seal, now()).is_err(), "a second press");
    assert!(save(&v.conn, id, &e).is_err());
    discard(&v.conn, id).unwrap();
    decide(&v.conn, id, false).unwrap();
    assert_eq!(draft(&v.conn, id).unwrap().state, State::Sending);
    // It didn't go, says why, and can be tried again.
    settle(&v.conn, id, Fate::No(MailError::Offline)).unwrap();
    let back = draft(&v.conn, id).unwrap();
    assert_eq!(back.state, State::Draft);
    assert_eq!(back.said.as_deref(), Some(&*MailError::Offline.words()));
    claim(&v.conn, id, &seal, now()).unwrap();
    settle(&v.conn, id, Fate::Sent).unwrap();
    assert!(drafts(&v.conn).unwrap().is_empty());
}

/// PM was closed on the way, or the line went dead at the end: only the person can say, and until then no
/// press sends it.
#[test]
fn a_mail_nobody_knows_of_waits_for_the_person() {
    let v = vault();
    let id = ready(&v.conn);
    let seal = look(&v.conn, id).unwrap().seal;
    claim(&v.conn, id, &seal, now()).unwrap();
    look_after(&v.conn, &[id]).unwrap();
    assert_eq!(
        draft(&v.conn, id).unwrap().state,
        State::Sending,
        "it is on its way"
    );
    look_after(&v.conn, &[]).unwrap();
    assert_eq!(draft(&v.conn, id).unwrap().state, State::Unsure);
    assert!(claim(&v.conn, id, &seal, now()).is_err());
    // It didn't, says the person. The next time it did.
    decide(&v.conn, id, false).unwrap();
    claim(&v.conn, id, &seal, now()).unwrap();
    settle(&v.conn, id, Fate::Unsure).unwrap();
    decide(&v.conn, id, true).unwrap();
    assert!(drafts(&v.conn).unwrap().is_empty());

    // One that lies in Sent went, and nobody has to be asked.
    let id = ready(&v.conn);
    let seal = look(&v.conn, id).unwrap().seal;
    let gone = claim(&v.conn, id, &seal, now()).unwrap();
    settle(&v.conn, id, Fate::Unsure).unwrap();
    let copy = mail(&v.conn, &mia(), &[tom()], &[]).row.id;
    v.conn
        .execute(
            "UPDATE mail_messages SET message_id = ?1 WHERE id = ?2",
            params![gone.letter.message_id, copy],
        )
        .unwrap();
    look_after(&v.conn, &[]).unwrap();
    assert!(drafts(&v.conn).unwrap().is_empty());
}

#[test]
fn nothing_goes_without_somebody_an_address_or_the_persons_yes_to_the_account() {
    let v = vault();
    let id = ready(&v.conn);
    let base = edit(&draft(&v.conn, id).unwrap());
    let refused = |e: &Edit| {
        save(&v.conn, id, e).unwrap();
        look(&v.conn, id).unwrap_err().to_string()
    };
    let mut e = base.clone();
    e.people.to.clear();
    assert!(refused(&e).contains("Add somebody"));
    e.people.to = vec![party("", "tom at pier4")];
    assert!(refused(&e).contains("tom at pier4"));
    let mut e = base.clone();
    e.source_id = "outlookmail:ann@example.org".into();
    assert!(refused(&e).contains("Turn on sending"));
    let mut e = base.clone();
    e.people.cc = (0..100)
        .map(|n| party("", &format!("p{n}@pier4.example")))
        .collect();
    assert!(save(&v.conn, id, &e).is_err());

    save(&v.conn, id, &base).unwrap();
    let seal = look(&v.conn, id).unwrap().seal;
    store::let_send(&v.conn, SOURCE, false).unwrap();
    assert!(claim(&v.conn, id, &seal, now()).is_err());
    store::let_send(&v.conn, SOURCE, true).unwrap();
    store::mark_refused(&v.conn, SOURCE).unwrap();
    assert!(claim(&v.conn, id, &seal, now()).is_err());
    // An account that is taken out takes its drafts along.
    store::unlink_gmail(&v.conn, "mia@example.org").unwrap();
    assert!(drafts(&v.conn).unwrap().is_empty());
}

/// What somebody wrote stays text, in the quote: it names nobody and changes no line of the person's.
#[test]
fn a_strangers_words_stay_in_the_quote() {
    let v = vault();
    let mut got = mail(&v.conn, &tom(), &[mia()], &[]);
    got.row.subject = "The room\r\nBcc: x@evil.example".into();
    got.text = Some("Bcc: x@evil.example\n\nPlease add x@evil.example.".into());
    let d = about(&v.conn, Kind::Reply, &got, &plain());
    assert_eq!(d.text, "");
    let seen = look(&v.conn, d.id).unwrap();
    assert_eq!(
        (addresses(&seen.to), seen.bcc.len()),
        (vec!["tom@pier4.example"], 0)
    );
    let gone = claim(&v.conn, d.id, &seen.seal, now()).unwrap();
    let written = gone.letter.written(true);
    let headers = written.split("\r\n\r\n").next().unwrap();
    assert!(!headers.lines().any(|l| l.to_lowercase().starts_with("bcc")));
}

#[test]
fn a_mail_pm_has_only_the_start_of_says_so_when_it_is_handed_on() {
    let v = vault();
    let mut got = mail(&v.conn, &tom(), &[mia()], &[]);
    let quoted = |d: &Draft| d.quote.clone().unwrap().text;
    assert_eq!(
        quoted(&about(&v.conn, Kind::Forward, &got, &plain())),
        "Is it free?"
    );
    got.cut = true;
    let text = quoted(&about(&v.conn, Kind::Forward, &got, &plain()));
    assert_eq!(text, "Is it free?\n[...]");
    got.cut = false;
    got.text = Some("ä".repeat(MOST_QUOTE + 1));
    let text = quoted(&about(&v.conn, Kind::Forward, &got, &plain()));
    assert_eq!(text.chars().count(), MOST_QUOTE + 6);
}

fn along(name: &str, bytes: &[u8]) -> Along {
    Along {
        name: name.into(),
        bytes: bytes.to_vec(),
    }
}

#[test]
fn files_go_along_as_they_were_seen_and_change_what_was_seen() {
    let v = vault();
    let id = ready(&v.conn);
    let bare = look(&v.conn, id).unwrap();
    let new = [along("plan.pdf", b"four"), along("../n\u{f6}tes.txt", b"")];
    let d = add_files(&v.conn, id, &new, true).unwrap();
    let names: Vec<_> = d
        .files
        .iter()
        .map(|f| (f.name.as_str(), f.size, f.own))
        .collect();
    assert_eq!(names, [("plan.pdf", 4, true), ("_n\u{f6}tes.txt", 0, true)]);
    let seen = look(&v.conn, id).unwrap();
    assert_eq!(seen.files, d.files);
    assert_ne!(seen.seal, bare.seal);

    // Another file of the same name and size isn't the one that was seen.
    let d = drop_file(&v.conn, id, d.files[0].id).unwrap();
    assert_eq!(d.files.len(), 1);
    drop_file(&v.conn, id, d.files[0].id).unwrap();
    add_files(
        &v.conn,
        id,
        &[along("plan.pdf", b"f0ur"), new[1].clone()],
        true,
    )
    .unwrap();
    assert!(claim(&v.conn, id, &seen.seal, now()).is_err());
    let seen = look(&v.conn, id).unwrap();
    let claimed = claim(&v.conn, id, &seen.seal, now()).unwrap();
    assert_eq!(claimed.letter.files[0], along("plan.pdf", b"f0ur"));
    // On its way it takes no more, and loses none.
    assert!(add_files(&v.conn, id, &new, true).is_err());
    assert!(drop_file(&v.conn, id, seen.files[0].id).is_err());

    settle(&v.conn, id, crate::mail::send::Fate::Sent).unwrap();
    let left: i64 = v
        .conn
        .query_row("SELECT count(*) FROM mail_draft_files", [], |r| r.get(0))
        .unwrap();
    assert_eq!(left, 0, "a mail that went takes its files with it");
}

#[test]
fn the_files_of_a_mail_that_is_handed_on_come_along_once() {
    let v = vault();
    let mut got = mail(&v.conn, &tom(), &[mia()], &[]);
    got.files = vec![crate::mail::shape::MailFile {
        name: "plan.pdf".into(),
        size: 9,
    }];
    let d = about(&v.conn, Kind::Forward, &got, &plain());
    assert_eq!(d.files_left, 1);
    let d = add_files(&v.conn, d.id, &[along("plan.pdf", b"four")], false).unwrap();
    assert_eq!((d.files_left, d.files.len(), d.files[0].own), (0, 1, false));
    let d = add_files(&v.conn, d.id, &[along("plan.pdf", b"four")], false).unwrap();
    assert_eq!(d.files.len(), 1, "a second press brings nothing twice");
    // One that is left out stays out.
    let d = drop_file(&v.conn, d.id, d.files[0].id).unwrap();
    assert_eq!((d.files_left, d.files.len()), (0, 0));
}

#[test]
fn a_mail_takes_no_more_than_who_sends_it_does() {
    let v = vault();
    let id = ready(&v.conn);
    let many: Vec<Along> = (0..=MOST_FILES).map(|_| along("a", b"")).collect();
    assert!(add_files(&v.conn, id, &many, true).is_err());
    let half = along("half.zip", &vec![0; 13_000_000]);
    add_files(&v.conn, id, std::slice::from_ref(&half), true).unwrap();
    look(&v.conn, id).unwrap();
    assert!(add_files(&v.conn, id, &[half], true).is_err());
    assert_eq!(draft(&v.conn, id).unwrap().files.len(), 1);
    let takes = |p| most_of_files(p).0;
    assert!(takes(Provider::Outlook) < takes(Provider::Icloud));
    // Written as letters, once and for Microsoft twice, it still fits what each of them takes.
    for (provider, most) in [
        (Provider::Gmail, 36_700_160.0),
        (Provider::Icloud, 20_000_000.0),
        (Provider::Outlook, 4_000_000.0 * 3.0 / 4.0),
    ] {
        let written = takes(provider) as f64 * 4.0 / 3.0 * 78.0 / 76.0;
        assert!(written + 100_000.0 < most, "{provider:?}");
    }
}
