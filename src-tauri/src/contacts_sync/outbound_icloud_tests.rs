// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

//! Sending to iCloud, on the same scripted address book the reading pass is tested on, which changes as
//! it is written to and can lose an answer, refuse a write or change under PM at any request. Each test
//! runs whole passes, so what is tested is what goes out, in what order, and what both sides hold after.

use std::collections::BTreeSet;

use serde_json::json;

use super::super::super::answers::{
    self, ChangedDeleteAnswer, ConflictAnswer, ConflictRef, DeletedAnswer,
};
use super::super::super::outbound::{waiting_counts, Waiting};
use super::super::super::status::{changes, ChangeItem};
use super::super::super::write_tests::draft_of;
use super::*;
use crate::calendar_editing::Choice;
use crate::contacts_sync::pass::UndoOpen;
use crate::people::card::Card;
use crate::people::{DetailDraft, PROVIDER_GOOGLE};
use crate::people_google::map::Snap;

/// PM's labels, as iCloud's lists.
#[path = "outbound_icloud_lists_tests.rs"]
mod of_lists;
/// Someone in Google too.
#[path = "two_accounts_tests.rs"]
mod two_accounts;
/// Writes nobody answers, and what the user does meanwhile.
#[path = "outbound_icloud_unheard_tests.rs"]
mod unheard;

/// Ramit and Dee as iCloud has them, with lines PM has no word for, and PM sending.
const ODD: &str =
    "X-ODD;a=\"b;c\":one\\, two\r\n  three\r\nPHOTO;ENCODING=b;TYPE=JPEG:/9j/4AAQ\r\n SkZJRg==\r\n";

fn odd_person(uid: &str, given: &str, email: &str) -> String {
    person(uid, given, email).replace("UID:", &format!("{ODD}UID:"))
}

async fn sending() -> (Env, Apple) {
    let env = env();
    let apple = Apple::default();
    apple.put("ramit", &odd_person(RAMIT, "Ramit", "ramit@example.org"));
    apple.put("dee", &odd_person(DEE, "Dee", "dee@example.org"));
    apple.put("book", &list("list-1", "Book Club", &[RAMIT, DEE]));
    assert!(env.pass(&apple).await.stop.is_none());
    env.choose_sending(Some(Choice::On));
    apple.clear_log();
    (env, apple)
}

impl Env {
    fn choose_sending(&self, choice: Option<Choice>) {
        self.store
            .read(|c| contacts_accounts::set_writing_choice_for(c, ACCOUNT, choice).unwrap());
    }

    fn tx(&self, f: impl FnOnce(&Connection)) {
        in_tx(&self.store, f);
    }

    /// The person whose card has this name.
    fn who(&self, name: &str) -> i64 {
        self.n(&format!(
            "SELECT person_id FROM person_sources WHERE provider = 'icloud' AND external_id = '{}'",
            path_of(name)
        ))
    }

    fn source(&self, person: i64) -> i64 {
        self.n(&format!(
            "SELECT id FROM person_sources WHERE provider = 'icloud' AND person_id = {person}"
        ))
    }

    fn note(&self, person: i64, text: &str) {
        note(&self.store, person, text);
    }

    fn save(&self, person: i64, f: impl FnOnce(&mut PersonDraft)) {
        save(&self.store, person, f);
    }

    fn notes_in_pm(&self, person: i64) -> String {
        self.names(&format!("SELECT notes FROM people WHERE id = {person}"))
            .remove(0)
    }

    fn marked(&self) -> i64 {
        self.n("SELECT COUNT(*) FROM person_sources WHERE dirty_at IS NOT NULL")
    }

    fn questions(&self) -> Vec<ChangeItem> {
        self.store.read(|c| changes(c, None).unwrap())
    }

    fn waiting(&self) -> Waiting {
        self.store.read(|c| waiting_counts(c, ACCOUNT).unwrap())
    }

    /// Delete someone in PM, asking for their contact to go too.
    fn delete_both(&self, person: i64) {
        let source = self.source(person);
        self.store
            .read(|c| people::trash_people(c, &[person], &[source]).unwrap());
    }

    fn add(&self, person: i64) {
        self.tx(|tx| assert_eq!(answers::add_people(tx, &[person], ACCOUNT).unwrap(), 1));
    }
}

fn in_tx(store: &TestStore, f: impl FnOnce(&Connection)) {
    store.read(|c| {
        let tx = c.unchecked_transaction().unwrap();
        f(&tx);
        tx.commit().unwrap();
    });
}

/// An edit in PM, as the page saves one.
fn note(store: &TestStore, person: i64, text: &str) {
    in_tx(store, |tx| {
        let watch = people::outbox::Watch::begin(tx, &[person]).unwrap();
        tx.execute(
            "UPDATE people SET notes = ?2 WHERE id = ?1",
            params![person, text],
        )
        .unwrap();
        watch.finish(tx).unwrap();
    });
}

/// The whole record as the page saves it.
fn save(store: &TestStore, person: i64, f: impl FnOnce(&mut PersonDraft)) {
    store.read(|c| {
        let now = people::get_person(c, person).unwrap();
        let mut draft = draft_of(&now);
        f(&mut draft);
        people::update_person(c, person, &draft, &now.updated_at).unwrap();
    });
}

/// Give someone at Apple a note, as a phone would: the rest of the card as it is.
fn apple_notes(book: &mut Book, name: &str, text: &str) {
    let path = path_of(name);
    let card = book.cards[&path].data.clone();
    let mut lines: Vec<&str> = card.split_inclusive("\r\n").collect();
    lines.retain(|l| !l.starts_with("NOTE:"));
    let note = format!("NOTE:{text}\r\n");
    lines.insert(lines.len() - 1, &note);
    book.set(&path, &lines.concat());
}

impl Apple {
    fn text(&self, name: &str) -> String {
        self.with(|b| b.cards[&path_of(name)].data.clone())
    }

    fn version(&self, name: &str) -> String {
        self.with(|b| b.cards[&path_of(name)].etag.clone())
    }

    fn has(&self, name: &str) -> bool {
        self.with(|b| b.cards.contains_key(&path_of(name)))
    }

    fn notes(&self, name: &str, text: &str) {
        self.with(|b| apple_notes(b, name, text));
    }

    fn fates(&self, fates: &[Fate]) {
        self.with(|b| b.fates = fates.iter().copied().collect());
    }

    /// Have something happen as each request arrives.
    fn when(&self, happens: impl Fn(&mut Book, &Seen) + Send + Sync + 'static) {
        self.with(|b| b.meanwhile = Some(Arc::new(happens)));
    }

    /// Have something happen once, as the `nth` request with this method arrives (from 1).
    fn once(
        &self,
        method: &'static str,
        nth: usize,
        happens: impl Fn(&mut Book) + Send + Sync + 'static,
    ) {
        let seen_so_far = Mutex::new(0);
        self.when(move |book, seen| {
            if seen.method == method {
                let mut n = seen_so_far.lock().unwrap();
                *n += 1;
                if *n == nth {
                    happens(book);
                }
            }
        });
    }

    /// What PM sent since the log was last cleared, which this clears.
    fn sent(&self) -> Vec<Req> {
        let mut log = self.log();
        self.clear_log();
        log.retain(|r| matches!(r, Req::Put(..) | Req::Delete(_)));
        log
    }
}

fn put(name: &str, over: &str) -> Req {
    Req::Put(path_of(name), Some(over.into()))
}

fn made(uid: &str) -> Req {
    Req::Put(path_of(uid), None)
}

// --- update ----------------------------------------------------------------------------------------------

/// One edit is one read, one conditional write of that card alone, and one read back. The card is the
/// one Apple had with a line more, and there is nothing left to do.
#[tokio::test]
async fn an_edit_in_pm_changes_its_line_of_the_card_and_nothing_else() {
    let (env, apple) = sending().await;
    let (dee, before, was) = (env.who("dee"), apple.text("dee"), apple.version("dee"));
    env.note(dee, "Likes tea; a lot");
    assert_eq!(env.waiting().changes, 1);
    let end = env.pass(&apple).await;
    assert!(end.stop.is_none());
    assert_eq!((end.report.sent, end.report.send_failed), (1, 0));
    let card = path_of("dee");
    assert_eq!(
        apple.log(),
        [
            Req::Sync(Some("t3".into())),
            Req::Get(card.clone()),
            put("dee", &was),
            Req::Get(card),
        ]
    );
    assert_eq!(
        apple.text("dee"),
        before.replace("END:VCARD", "NOTE:Likes tea\\; a lot\r\nEND:VCARD")
    );
    assert_eq!((env.marked(), env.waiting()), (0, Waiting::default()));
    // The next pass is told of the change, and knows it for PM's own.
    apple.clear_log();
    assert!(!env.pass(&apple).await.report.changed);
    assert_eq!(apple.log(), [Req::Sync(Some("t3".into()))]);
    assert!(!env.pass(&apple).await.report.changed);
}

#[tokio::test]
async fn what_changed_on_both_sides_since_is_merged_and_only_the_same_field_is_a_question() {
    let (env, apple) = sending().await;
    let dee = env.who("dee");
    // Different fields: both stand, everywhere.
    env.note(dee, "From PM");
    let changed = apple
        .text("dee")
        .replace("dee@example.org", "d@example.org");
    apple.put("dee", &changed);
    assert!(env.pass(&apple).await.stop.is_none());
    let card = apple.text("dee");
    assert!(card.contains("NOTE:From PM\r\n") && card.contains(":d@example.org\r\n"));
    assert_eq!(
        env.names("SELECT value FROM person_details WHERE value LIKE 'd@%'"),
        ["d@example.org"]
    );
    assert!(env.questions().is_empty());

    // The same field: asked, with nothing of it sent; another change made with it still goes.
    env.note(dee, "PM's words");
    env.store.read(|c| {
        c.execute(
            "UPDATE people SET birthday = '--04-15' WHERE id = ?1",
            [dee],
        )
        .unwrap()
    });
    apple.notes("dee", "Apple's words");
    assert!(env.pass(&apple).await.stop.is_none());
    let card = apple.text("dee");
    assert!(card.contains("NOTE:Apple's words\r\n") && card.contains("1604-04-15"));
    assert_eq!(env.notes_in_pm(dee), "PM's words");
    let asked = |answer: ConflictAnswer| {
        let which = ConflictRef {
            field: "notes".into(),
            item_key: None,
            attribute: None,
        };
        let source = env.source(dee);
        env.tx(|tx| answers::answer_conflict(tx, source, &which, answer).unwrap());
    };
    assert_eq!(env.questions().len(), 1);
    // Asked once, however many passes go by.
    apple.clear_log();
    env.pass(&apple).await;
    assert!(apple.sent().is_empty() && env.questions().len() == 1);
    asked(ConflictAnswer::KeepPm);
    env.pass(&apple).await;
    assert!(apple.text("dee").contains("NOTE:PM's words\r\n"));
    assert!(env.questions().is_empty());
}

/// The card moves between the read and the write: iCloud refuses the write, PM reads again and sends the
/// change over what is there now. A card that moves every time becomes a question.
#[tokio::test]
async fn a_card_that_moves_under_pm_is_read_again_once_and_then_asked_about() {
    let (env, apple) = sending().await;
    let dee = env.who("dee");
    env.note(dee, "From PM");
    apple.once("PUT", 1, |book| {
        let path = path_of("dee");
        let moved = book.cards[&path].data.replace("dee@", "d@");
        book.set(&path, &moved);
    });
    assert!(env.pass(&apple).await.stop.is_none());
    assert_eq!(apple.sent().len(), 2);
    let card = apple.text("dee");
    assert!(card.contains("NOTE:From PM\r\n") && card.contains(":d@example.org\r\n"));
    assert_eq!(env.marked(), 0);

    env.note(dee, "More");
    apple.when(|book, seen| {
        if seen.method == "PUT" {
            let card = book.cards[&seen.path()].data.clone();
            book.set(&seen.path(), &card);
        }
    });
    let end = env.pass(&apple).await;
    assert!(end.stop.is_none() && end.report.changed);
    assert_eq!(apple.sent().len(), 2);
    assert!(apple.text("dee").contains("NOTE:From PM\r\n"));
    assert_eq!((env.questions().len(), env.marked()), (1, 0));
}

/// Someone changes the card at Apple just after PM's write. What PM had read is no longer what is there,
/// but the change is theirs, not something for PM to undo.
#[tokio::test]
async fn a_change_at_apple_right_after_pms_own_comes_into_pm() {
    let (env, apple) = sending().await;
    let dee = env.who("dee");
    env.note(dee, "From PM");
    apple.once("GET", 2, |book| apple_notes(book, "dee", "From Apple"));
    assert!(env.pass(&apple).await.stop.is_none());
    assert_eq!(env.notes_in_pm(dee), "From Apple");
    assert_eq!(apple.sent().len(), 1);
    assert!(!env.pass(&apple).await.report.changed);
    assert!(apple.text("dee").contains("NOTE:From Apple\r\n"));
}

/// An edit saved in PM while the last one is on its way is sent by the next pass, as an ordinary change:
/// against what PM had just sent, and so with nothing to ask.
#[tokio::test]
async fn an_edit_made_while_a_write_is_out_goes_next() {
    for fate in [None, Some(Fate::Lost)] {
        let (env, apple) = sending().await;
        let dee = env.who("dee");
        env.note(dee, "One");
        apple.fates(&fate.into_iter().collect::<Vec<_>>());
        let pm = env.store.clone();
        apple.once("PUT", 1, move |_| note(&pm, dee, "Two"));
        env.pass(&apple).await;
        assert!(apple.text("dee").contains("NOTE:One\r\n"), "{fate:?}");
        assert_eq!((env.notes_in_pm(dee).as_str(), env.marked()), ("Two", 1));
        env.pass(&apple).await;
        assert!(apple.text("dee").contains("NOTE:Two\r\n"), "{fate:?}");
        assert!(env.questions().is_empty() && env.marked() == 0, "{fate:?}");
        assert_eq!(apple.sent().len(), 2);
    }
}

/// No answer to a write says nothing of whether it was done. PM looks: done, it is done; not done, the
/// change waits and is sent again.
#[tokio::test]
async fn a_write_with_no_answer_is_looked_up_and_never_guessed() {
    for (fate, landed) in [
        (Fate::Lost, true),
        (Fate::DoneBut(500), true),
        (Fate::DoneBut(503), true),
        (Fate::Dropped, false),
        (Fate::Refused(500), false),
        (Fate::Refused(507), false),
    ] {
        let (env, apple) = sending().await;
        env.note(env.who("dee"), "From PM");
        apple.fates(&[fate]);
        let end = env.pass(&apple).await;
        assert!(end.stop.is_none(), "{fate:?}");
        assert_eq!(env.marked(), i64::from(!landed), "{fate:?}");
        assert_eq!(end.report.send_failed, usize::from(!landed), "{fate:?}");
        env.pass(&apple).await;
        assert!(apple.text("dee").contains("NOTE:From PM\r\n"), "{fate:?}");
        assert_eq!(apple.sent().len(), if landed { 1 } else { 2 }, "{fate:?}");
        assert!(env.marked() == 0 && env.questions().is_empty(), "{fate:?}");
    }
}

/// The write lands, its answer is lost, and so is everything after it, or the vault is switched before
/// PM can note it. PM edits the same field again meanwhile. When the card is next read it says exactly
/// what PM sent, so it is PM's own write, not a change somebody made at Apple.
#[tokio::test]
async fn a_write_pm_never_heard_of_is_known_for_its_own() {
    for switched in [false, true] {
        let (env, apple) = sending().await;
        let dee = env.who("dee");
        env.note(dee, "One");
        if switched {
            let pm = env.store.clone();
            apple.once("PUT", 1, move |_| pm.switch_after(0));
        } else {
            apple.fates(&[Fate::Lost]);
            apple.once("GET", 2, |book| book.offline = true);
        }
        let end = env.pass(&apple).await;
        let stop = if switched {
            Stop::StoreChanged
        } else {
            Stop::Offline
        };
        assert!(end.stop == Some(stop));
        env.store.switch_back();
        apple.with(|b| (b.offline, b.meanwhile) = (false, None));
        assert!(apple.text("dee").contains("NOTE:One\r\n"));
        env.note(dee, "Two");
        env.pass(&apple).await;
        assert!(env.questions().is_empty(), "{switched}");
        assert!(apple.text("dee").contains("NOTE:Two\r\n"), "{switched}");
    }
}

/// What PM makes of a card as it keeps it (a value trimmed, a day read, two of a kind made one) is never
/// a change to send: a person just read owes Apple nothing, and one edit of theirs changes one line,
/// however strange the rest of the card.
#[tokio::test]
async fn a_card_read_into_pm_owes_nothing_whatever_is_on_it() {
    let strange: &[&[&str]] = &[
        &[
            "NICKNAME:Deedee,Dizzy, ,D",
            "ORG:Acme\\, Ltd;Research;Kites",
            "TITLE: Kite maker ",
            "NOTE: Two spaces  and an end \\n\\n",
        ],
        &["TITLE:Kite maker", "ORG:;;", "BDAY:1990", "NOTE:"],
        &["ORG:Acme;", "ORG:Other", "TITLE:One", "TITLE:Two"],
        &[
            "TEL;type=CELL;type=VOICE;type=pref:07700 900001",
            "TEL;type=HOME:07700900001",
            "TEL;type=IPHONE;type=CELL;type=VOICE: +44 (7700) 900002 ",
            "TEL;type=HOME;type=FAX;type=pref:020 7946 0001",
            "item1.TEL:07700 900003",
            "item1.X-ABLabel: The Boat ",
        ],
        &[
            "EMAIL;type=INTERNET;type=WORK;type=pref:Second@Example.ORG",
            "EMAIL;type=INTERNET;type=HOME:second@example.org",
            "item1.EMAIL;type=INTERNET:x@example.org",
            "item1.X-ABLabel:_$!<Other>!$_",
            "EMAIL:",
        ],
        &[
            "item2.ADR;type=HOME;type=pref:;;1 Example Road\\nFlat 2;Leeds;;LS1 4AB;United Kingdom",
            "item2.X-ABADR:gb",
            "ADR;type=WORK:PO Box 1;Suite 2;;;;;",
            "ADR;type=WORK:;;;;;;",
            "ADR;type=WORK:;;1 Example Road;Leeds;;LS1 4AB;",
        ],
        &[
            "item3.URL;type=pref:https\\://dee.example.org/a\\,b",
            "item3.X-ABLabel:_$!<HomePage>!$_",
            "URL:dee.example.org",
            "URL;type=WORK:https://linkedin.com/in/dee",
            "X-SOCIALPROFILE;type=twitter;x-user=deedee:http://twitter.com/deedee",
            "X-SOCIALPROFILE;type=weibo;x-user=d:x-apple:d",
            "IMPP;X-SERVICE-TYPE=Skype;type=HOME;type=pref:skype:deedee",
        ],
        &[
            "item4.X-ABDATE;type=pref:2010-05-01",
            "item4.X-ABLabel:_$!<Anniversary>!$_",
            "X-ABDATE;X-APPLE-OMIT-YEAR=1604:1604-02-29",
            "X-ABDATE:2011",
            "item5.X-ABRELATEDNAMES;type=pref:Cy Example",
            "item5.X-ABLabel:_$!<Brother>!$_",
            "X-ABRELATEDNAMES:Cy  Example",
        ],
        &[
            "BDAY;X-APPLE-OMIT-YEAR=1604:1604-02-29",
            "CATEGORIES:Kites,Boats",
        ],
        &["BDAY;value=date:20010203", "NOTE:One", "NOTE:Two"],
        &[
            "BDAY:1990-05-01T00:00:00Z",
            "X-PM-MET-WHERE:The lake",
            "GENDER:F",
        ],
        &[
            "NOTE:Cafe\u{301}\\, \u{feff}na\u{ef}ve\\; \u{1f1ec}\u{1f1e7}\u{200b}",
            "NICKNAME:山田",
        ],
    ];
    let (env, apple) = sending().await;
    for (i, lines) in strange.iter().enumerate() {
        let lines: String = lines.iter().map(|l| format!("{l}\r\n")).collect();
        let card = odd_person(&format!("uid-{i}"), "Ann", "ann@example.org");
        apple.put(
            &format!("s{i}"),
            &card.replace("UID:", &format!("{lines}UID:")),
        );
    }
    // Names of every kind: parts that don't make the name shown, none at all, and a company's.
    for (i, (n, name)) in [
        ("Example;Dee;Ann,Marie;Dr.;", "Dee"),
        (";;;;", "Only a name"),
        ("  Example ;Dee  ;;;", " Dee   Example "),
        ("Example", "Example"),
    ]
    .iter()
    .enumerate()
    {
        let card = person(&format!("uid-n{i}"), "Ann", "ann@example.org");
        let card = card.replace("N:Example;Ann;;;\r\n", &format!("N:{n}\r\n"));
        let card = card.replace("FN:Ann Example", &format!("FN:{name}"));
        apple.put(&format!("n{i}"), &card);
    }
    assert!(env.pass(&apple).await.stop.is_none());
    let names: Vec<String> = apple.with(|b| b.cards.keys().cloned().collect());
    let names = names
        .iter()
        .map(|p| p.trim_start_matches(BOOK).trim_end_matches(".vcf"));
    for name in names.filter(|n| *n != "book") {
        let who = env.who(name);
        env.tx(|tx| assert_eq!(people::outbox::mark_dirty(tx, &[who]).unwrap(), 1));
        assert_eq!(env.waiting(), Waiting::default(), "{name} owes nothing");
        // Read whole again, as someone live again is: still nothing.
        env.store.read(|c| {
            let sql = "UPDATE person_sources SET etag = NULL WHERE person_id = ?1";
            c.execute(sql, [who]).unwrap()
        });
        env.pass(&apple).await;
        assert_eq!((apple.sent(), env.marked()), (vec![], 0), "{name}");
        // One edit, of a birthday every card can take, is one line more or one line changed.
        let before = apple.text(name);
        env.tx(|tx| {
            let watch = people::outbox::Watch::begin(tx, &[who]).unwrap();
            let sql = "UPDATE people SET birthday = '1980-06-07' WHERE id = ?1";
            tx.execute(sql, [who]).unwrap();
            watch.finish(tx).unwrap();
        });
        env.pass(&apple).await;
        apple.clear_log();
        let (after, day) = (apple.text(name), |l: &&str| !l.starts_with("BDAY"));
        let rest = |text: &str| -> Vec<String> {
            let lines = text.split("\r\n").filter(day);
            lines.map(str::to_string).collect()
        };
        assert_eq!(rest(&after), rest(&before), "{name}");
        // (A birthday Apple holds as something else than a day stays as it is.)
        let kept = before.contains("BDAY:1990\r\n");
        assert_eq!(after.contains(":1980-06-07\r\n"), !kept, "{name}");
        assert!(env.questions().is_empty(), "{name}");
    }
}

/// A write PM never heard of, and the card changed at Apple as well before PM looks, so it isn't exactly
/// what PM sent. PM still knows its own words on it: edited again or taken back, they are PM's to
/// change, and nothing is asked. Only when the words themselves were changed at Apple is it a question, whatever PM did since.
#[tokio::test]
async fn pms_own_words_are_known_on_a_card_that_changed_since() {
    for (since, same_field, asked) in [
        ("Two", false, false),
        ("", false, false),
        ("One", true, true),
        ("Two", true, true),
        ("", true, true),
    ] {
        let what = format!("{since:?}, {same_field}");
        let (env, apple) = sending().await;
        let dee = env.who("dee");
        env.note(dee, "One");
        apple.fates(&[Fate::Lost]);
        apple.once("GET", 2, |book| book.offline = true);
        assert!(env.pass(&apple).await.stop == Some(Stop::Offline));
        apple.with(|b| (b.offline, b.meanwhile) = (false, None));
        let changed = apple.text("dee").replace("dee@", "d@");
        apple.put("dee", &changed);
        if same_field {
            apple.notes("dee", "Three");
        }
        env.note(dee, since);
        env.pass(&apple).await;
        assert_eq!(env.questions().len(), usize::from(asked), "{what}");
        assert_eq!(env.notes_in_pm(dee), since, "{what}");
        let there = if same_field { "Three" } else { since };
        let line = format!("NOTE:{there}\r\n");
        assert_eq!(
            apple.text("dee").contains(&line),
            !there.is_empty(),
            "{what}"
        );
        assert!(!apple.text("dee").contains("NOTE:One"), "{what}");
        let mail = "SELECT value FROM person_details WHERE value LIKE 'd@%'";
        assert_eq!(env.names(mail), ["d@example.org"], "{what}");
    }
}

/// Apple takes a card and loses part of it. That is nobody's deletion: PM keeps what it sent as its own,
/// sends it no more, and what else is on the card goes on as before.
#[tokio::test]
async fn what_apple_does_not_keep_of_a_write_stays_in_pm() {
    let line = |text: &str, with: &str| {
        let lines = text.split_inclusive("\r\n");
        lines.filter(|l| !l.contains(with)).collect::<String>()
    };
    let lose = move |book: &mut Book, name: &str, with: &str| {
        let left = line(&book.cards[&path_of(name)].data, with);
        book.set(&path_of(name), &left);
    };
    let phones = "SELECT group_concat(value) FROM person_details WHERE kind = 'phone'";
    // On a card that was there: a number and a note.
    let (env, apple) = sending().await;
    let dee = env.who("dee");
    let phone = |d: &mut PersonDraft| {
        d.details.push(DetailDraft {
            kind: "phone".into(),
            value: "07700 900001".into(),
            ..DetailDraft::default()
        })
    };
    env.save(dee, |d| {
        phone(d);
        d.notes = "From PM".into();
    });
    apple.once("GET", 2, move |book| {
        lose(book, "dee", "07700");
        lose(book, "dee", "NOTE");
    });
    assert!(env.pass(&apple).await.stop.is_none());
    for full in [false, true, false] {
        assert_eq!(env.names(phones), ["07700 900001"], "{full}");
        assert_eq!(env.notes_in_pm(dee), "From PM", "{full}");
        assert_eq!((env.questions().len(), env.marked()), (0, 0));
        noted_pass(&env, &apple, full).await;
    }
    assert_eq!(apple.sent().len(), 1, "it isn't sent again and again");
    // On a card PM makes.
    let (cy, uid) = pm_person(&env, "Cy");
    env.save(cy, phone);
    env.note(cy, "Met at the lake");
    env.add(cy);
    let made = uid.clone();
    apple.once("GET", 1, move |book| lose(book, &made, "NOTE"));
    env.pass(&apple).await;
    noted_pass(&env, &apple, true).await;
    assert!(!apple.text(&uid).contains("NOTE") && apple.text(&uid).contains("07700"));
    assert_eq!(env.notes_in_pm(cy), "Met at the lake");
    assert_eq!((env.questions().len(), env.marked()), (0, 0));
}

/// What Apple makes of a write that says something it can't take.
fn balks_at(apple: &Apple, word: &'static str, status: u16) {
    apple.when(move |book, seen| {
        let says = seen.body.as_deref().is_some_and(|b| b.contains(word));
        if seen.method == "PUT" && says {
            book.fates.push_front(Fate::Refused(status));
        }
    });
}

/// One value Apple can't take holds back its own field: what else PM changed on the card goes, on one that is
/// there and on a new one, and the account names the field.
#[tokio::test]
async fn one_value_apple_cannot_take_holds_back_only_its_own_field() {
    let phone = |d: &mut PersonDraft| {
        d.details.push(DetailDraft {
            kind: "phone".into(),
            value: "07700 900001".into(),
            ..DetailDraft::default()
        })
    };
    for status in [400, 403, 409, 500] {
        let (env, apple) = sending().await;
        let dee = env.who("dee");
        balks_at(&apple, "Balk", status);
        env.save(dee, |d| {
            phone(d);
            d.notes = "Balk".into();
        });
        let report = env.pass(&apple).await.report;
        assert_eq!((report.send_failed, report.refused), (1, Some(status)));
        assert_eq!(report.refused_fields, ["notes"]);
        assert!(apple.text("dee").contains("07700 900001"), "{status}");
        assert!(!apple.text("dee").contains("NOTE"), "{status}");
        assert_eq!((env.notes_in_pm(dee).as_str(), env.marked()), ("Balk", 1));
        // Only the note is owed now, and once it can be taken nothing is.
        apple.clear_log();
        env.pass(&apple).await;
        // (A 409 can mean the card has moved: it is tried twice.)
        let tries = 1 + usize::from(status == 409);
        assert_eq!(apple.sent().len(), tries, "{status}");
        env.note(dee, "Fine");
        let report = env.pass(&apple).await.report;
        assert_eq!(
            (report.send_failed, report.refused, env.marked()),
            (0, None, 0)
        );
        assert!(apple.text("dee").contains("NOTE:Fine"), "{status}");

        // Someone new: they are there by name, and then all but the note.
        let (cy, uid) = pm_person(&env, "Cy");
        env.save(cy, phone);
        env.note(cy, "Balk");
        env.add(cy);
        env.pass(&apple).await;
        assert!(apple.text(&uid).contains("FN:Cy Example"), "{status}");
        let report = env.pass(&apple).await.report;
        assert_eq!(report.refused_fields, ["notes"], "{status}");
        assert!(apple.text(&uid).contains("07700 900001"), "{status}");
        env.note(cy, "Fine");
        env.pass(&apple).await;
        assert!(apple.text(&uid).contains("NOTE:Fine") && env.marked() == 0);
        assert!(env.questions().is_empty(), "{status}");
        assert_eq!(env.n("SELECT COUNT(*) FROM people"), 3);
    }
}

/// The same when PM couldn't read the card right after: whichever pass reads it first tells what Apple dropped,
/// on a card that was there and on a new one, and what else is missing from it.
#[tokio::test]
async fn what_apple_dropped_is_known_however_late_the_card_is_read() {
    const PHOTO: &str = "PHOTO;ENCODING=b;TYPE=JPEG:/9j/4AAQ\r\n SkZJRg==\r\n";
    for photo in [false, true] {
        let (env, apple) = sending().await;
        let dee = env.who("dee");
        env.note(dee, "From PM");
        apple.once("GET", 2, move |book| {
            let card = &book.cards[&path_of("dee")].data;
            let gone = if photo { PHOTO } else { "NOTE:From PM\r\n" };
            assert!(card.contains(gone));
            let left = card.replace(gone, "");
            book.set(&path_of("dee"), &left);
            book.offline = true;
        });
        env.pass(&apple).await;
        apple.with(|b| (b.offline, b.meanwhile) = (false, None));
        env.note(env.who("ramit"), "Two");
        env.pass(&apple).await;
        assert_eq!(env.notes_in_pm(dee), "From PM", "{photo}");
        // One lost photo ends the sends; a value PM still has doesn't.
        assert_eq!(env.marked(), i64::from(photo));
        assert_eq!(apple.text("ramit").contains("NOTE:Two"), !photo);
        assert!(env.questions().is_empty());
    }
    let (env, apple) = sending().await;
    let (cy, uid) = pm_person(&env, "Cy");
    env.note(cy, "From PM");
    env.add(cy);
    let made = path_of(&uid);
    apple.once("GET", 1, move |book| {
        let left = book.cards[&made].data.replace("NOTE:From PM\r\n", "");
        book.set(&made, &left);
        book.offline = true;
    });
    env.pass(&apple).await;
    apple.with(|b| (b.offline, b.meanwhile) = (false, None));
    noted_pass(&env, &apple, true).await;
    assert!(!apple.text(&uid).contains("NOTE"));
    assert_eq!(env.notes_in_pm(cy), "From PM");
    assert_eq!((env.questions().len(), env.marked()), (0, 0));
}

/// Switched off before PM could read what became of its write, and on again: what is gone from the card by then
/// is taken for somebody's doing.
#[tokio::test]
async fn a_link_switched_on_again_is_not_checked_against_an_old_write() {
    let (env, apple) = sending().await;
    let dee = env.who("dee");
    env.note(dee, "From PM");
    apple.once("GET", 2, |book| book.offline = true);
    env.pass(&apple).await;
    apple.with(|b| (b.offline, b.meanwhile) = (false, None));
    let link = env.source(dee);
    let unchecked = "SELECT COUNT(*) FROM person_sources WHERE snapshot LIKE '%unchecked%'";
    assert_eq!(env.n(unchecked), 1);
    env.tx(|tx| crate::people::sources::live_again(tx, link).unwrap());
    assert_eq!(env.n(unchecked), 0);
    apple.notes("dee", "");
    env.pass(&apple).await;
    assert_eq!(env.notes_in_pm(dee), "");
}

/// Half of a new name is nobody's: a name Apple won't take waits whole.
#[tokio::test]
async fn a_name_goes_whole_or_not_at_all() {
    let (env, apple) = sending().await;
    let dee = env.who("dee");
    balks_at(&apple, "Balk", 400);
    env.save(dee, |d| {
        d.given_name = "Ann".into();
        d.family_name = "Balk".into();
        d.notes = "From PM".into();
    });
    let report = env.pass(&apple).await.report;
    assert_eq!(report.refused_fields, ["the name"]);
    let there = apple.text("dee");
    assert!(there.contains("NOTE:From PM\r\n"), "{there}");
    assert!(there.contains("FN:Dee Example\r\n") && !there.contains("Ann"));
}

/// Somebody Apple takes nothing of is the last to be tried next time, so whoever waits behind them gets their
/// turn to go a field at a time.
#[tokio::test]
async fn one_hopeless_contact_is_not_in_the_way_of_the_next() {
    let (env, apple) = sending().await;
    let (dee, ramit) = (env.who("dee"), env.who("ramit"));
    balks_at(&apple, "Balk", 400);
    let phone = |number: &str| DetailDraft {
        kind: "phone".into(),
        value: number.into(),
        ..DetailDraft::default()
    };
    env.save(dee, |d| {
        d.details.push(DetailDraft {
            label: "Balk".into(),
            ..phone("07700 900001")
        });
        d.notes = "Balk".into();
    });
    env.save(ramit, |d| {
        d.details.push(phone("07700 900002"));
        d.notes = "Balk".into();
    });
    for _ in 0..2 {
        env.pass(&apple).await;
    }
    assert!(apple.text("ramit").contains("07700 900002"));
    assert!(!apple.text("dee").contains("07700"));
}

/// Apple loses a photo PM had sent back as it was. PM can't put it back, so it sends nothing more, and says
/// whose it was until the user turns sending on again.
#[tokio::test]
async fn a_photo_apple_loses_ends_the_sends() {
    let (env, apple) = sending().await;
    env.note(env.who("dee"), "One");
    env.note(env.who("ramit"), "Two");
    apple.once("GET", 2, |book| {
        for name in ["dee", "ramit"] {
            let card = &book.cards[&path_of(name)];
            if card.data.contains("NOTE") {
                let bare = card
                    .data
                    .replace("PHOTO;ENCODING=b;TYPE=JPEG:/9j/4AAQ\r\n SkZJRg==\r\n", "");
                book.set(&path_of(name), &bare);
            }
        }
    });
    env.pass(&apple).await;
    env.pass(&apple).await;
    assert_eq!((apple.sent().len(), env.marked()), (1, 1));
    let said = |env: &Env| {
        env.store
            .read(|c| super::super::super::sending_stopped::sentence(c, ACCOUNT).unwrap())
    };
    let why = said(&env).unwrap();
    assert!(why.contains("in iCloud, a photo is missing there"), "{why}");
    env.choose_sending(Some(Choice::On));
    assert_eq!(said(&env), None);
    env.pass(&apple).await;
    assert_eq!((apple.sent().len(), env.marked()), (1, 0));
}

/// A card whose name was cleared at Apple goes by an address there. Nobody is called that: PM keeps its name.
#[tokio::test]
async fn a_name_cleared_at_apple_is_not_an_address() {
    let (env, apple) = sending().await;
    let shown = "SELECT display_name FROM people ORDER BY display_name";
    let dee = apple.text("dee");
    let sole = |name: &str| {
        let lines = dee.split_inclusive("\r\n").map(|line| match &line[..2] {
            "N:" => "N:;;;;\r\n".to_string(),
            "FN" => format!("FN:{name}\r\n"),
            _ => line.to_string(),
        });
        lines.collect::<String>()
    };
    apple.put(
        "sole",
        &sole("The plumber")
            .replace(DEE, "sole-1")
            .replace("dee@", "sole@"),
    );
    env.pass(&apple).await;
    assert!(env.names(shown).contains(&"The plumber".to_string()));
    let cleared = apple.text("sole").replace("FN:The plumber", "FN:");
    apple.put("sole", &cleared);
    env.pass(&apple).await;
    assert!(env.names(shown).contains(&"The plumber".to_string()));
    let renamed = apple.text("sole").replace("FN:\r\n", "FN:The roofer\r\n");
    apple.put("sole", &renamed);
    env.pass(&apple).await;
    assert!(!env.names(shown).iter().any(|n| n.contains('@')));
}

/// What Apple turned away is told with its number, the one thing a user can pass on.
#[tokio::test]
async fn a_refusal_is_told_with_its_number() {
    for status in [400, 403, 412, 500] {
        let (env, apple) = sending().await;
        env.note(env.who("dee"), "From PM");
        // (One that says the card has moved is tried twice in a pass.)
        apple.fates(&vec![Fate::Refused(status); 1 + usize::from(status == 412)]);
        let report = env.pass(&apple).await.report;
        assert_eq!((report.send_failed, report.refused), (1, Some(status)));
        // Sent since, there is nothing to tell.
        let report = env.pass(&apple).await.report;
        assert_eq!((report.send_failed, report.refused), (0, None), "{status}");
    }
}

/// Apple refuses a write as stale over the very version it has just given, twice: nothing moved, so there
/// is nothing to ask the user, and the change waits.
#[tokio::test]
async fn a_refusal_of_the_version_that_is_there_is_no_question() {
    let (env, apple) = sending().await;
    env.note(env.who("dee"), "From PM");
    apple.fates(&[Fate::Refused(412), Fate::Refused(412)]);
    let end = env.pass(&apple).await;
    assert!(end.stop.is_none() && end.report.send_failed == 1);
    assert_eq!((env.questions().len(), env.marked()), (0, 1));
    env.pass(&apple).await;
    assert!(apple.text("dee").contains("NOTE:From PM\r\n"));
}

/// An edit iCloud has no place for (here of a social profile, a line PM leaves alone) stays PM's, however
/// often the person is sent for: it never comes out as a link of its own beside the profile.
#[tokio::test]
async fn an_edit_icloud_has_no_place_for_is_never_sent_as_something_new() {
    let (env, apple) = sending().await;
    let dee = env.who("dee");
    let profile = "X-SOCIALPROFILE;type=linkedin:https://linkedin.com/in/dee\r\n";
    let with = apple.text("dee").replace("UID:", &format!("{profile}UID:"));
    apple.put("dee", &with);
    env.pass(&apple).await;
    let links = "SELECT value FROM person_details WHERE kind = 'web'";
    assert_eq!(env.names(links), ["https://linkedin.com/in/dee"]);
    env.tx(|tx| {
        let watch = people::outbox::Watch::begin(tx, &[dee]).unwrap();
        let value = "https://linkedin.com/in/dee-example";
        let key = people::fold::value_key("web", value, None);
        let sql = "UPDATE person_details SET value = ?1, value_key = ?2 WHERE kind = 'web'";
        tx.execute(sql, params![value, key]).unwrap();
        watch.finish(tx).unwrap();
    });
    apple.clear_log();
    env.pass(&apple).await;
    assert!(apple.sent().is_empty() && apple.text("dee") == with);
    for text in ["One", "Two"] {
        env.note(dee, text);
        env.pass(&apple).await;
        let want = with.replace("END:VCARD", &format!("NOTE:{text}\r\nEND:VCARD"));
        assert!(apple.text("dee") == want, "{text}");
        assert_eq!(env.names(links), ["https://linkedin.com/in/dee-example"]);
    }
    assert_eq!((env.questions().len(), env.marked()), (0, 0));
}

/// Something of a person never goes (a second nickname: iCloud keeps one). What did go is what the card
/// says all the same: a number changed, and the old one given to another line, are two items, and what
/// happens to one at Apple says nothing of the other.
#[tokio::test]
async fn a_number_used_again_is_not_the_one_it_was_whatever_else_stays_in_pm() {
    let (env, apple) = sending().await;
    let dee = env.who("dee");
    let mobile = "TEL;type=CELL;type=VOICE;X-ODD=1:07700900001\r\n";
    let more = format!("NICKNAME:Dee-Dee\r\n{mobile}END:VCARD");
    apple.put("dee", &apple.text("dee").replace("END:VCARD", &more));
    env.pass(&apple).await;
    let detail = |kind: &str, label: &str, value: &str| people::DetailDraft {
        kind: kind.into(),
        label: label.into(),
        value: value.into(),
        ..Default::default()
    };
    env.save(dee, |d| {
        d.details.push(detail("nickname", "", "Didi"));
        let phone = d.details.iter_mut().find(|d| d.kind == "phone").unwrap();
        phone.value = "07700900009".into();
        d.details.push(detail("phone", "work", "07700900001"));
    });
    assert!(env.pass(&apple).await.stop.is_none());
    let went = apple.text("dee");
    assert!(went.contains("X-ODD=1:07700900009\r\n") && went.contains(":07700900001\r\n"));
    assert!(went.contains("NICKNAME:Dee-Dee\r\n"));

    // The work number goes at Apple.
    let line = went
        .split_inclusive("\r\n")
        .find(|l| l.ends_with(":07700900001\r\n"));
    apple.put("dee", &went.replace(line.unwrap(), ""));
    let numbers = "SELECT value FROM person_details WHERE kind = 'phone'";
    env.pass(&apple).await;
    assert_eq!(env.names(numbers), ["07700900009"]);
    assert!(env.questions().is_empty(), "nobody changed the same thing");
    apple.sent();
    env.note(dee, "Tea");
    env.pass(&apple).await;
    let want = went.replace(line.unwrap(), "");
    let want = want.replace("END:VCARD", "NOTE:Tea\r\nEND:VCARD");
    assert!(apple.text("dee") == want);
    assert_eq!(env.names(numbers), ["07700900009"]);
}

/// An item edited again while its last edit was on its way is still that item: what the card says about
/// it that PM has no word for stays.
#[tokio::test]
async fn an_item_edited_again_while_a_write_is_out_is_the_same_item() {
    let (env, apple) = sending().await;
    let dee = env.who("dee");
    let odd = |mail: &str| format!("EMAIL;type=INTERNET;type=HOME;X-ODD=1:{mail}\r\n");
    let card = apple.text("dee");
    let plain = "EMAIL;type=INTERNET;type=HOME:dee@example.org\r\n";
    apple.put("dee", &card.replace(plain, &odd("dee@example.org")));
    env.pass(&apple).await;
    let mail = move |store: &TestStore, value: &str| {
        save(store, dee, |d| {
            let mail = d.details.iter_mut().find(|d| d.kind == "email");
            mail.unwrap().value = value.into();
        })
    };
    mail(&env.store, "d@example.org");
    let store = env.store.clone();
    apple.once("PUT", 1, move |_| mail(&store, "dd@example.org"));
    env.pass(&apple).await;
    env.pass(&apple).await;
    assert_eq!(
        apple.text("dee"),
        card.replace(plain, &odd("dd@example.org"))
    );
    assert_eq!((env.questions().len(), env.marked()), (0, 0));
}

/// One number under two labels, in another order on each side: each is itself, and nothing is owed.
#[tokio::test]
async fn one_number_under_two_labels_is_two_items_in_any_order() {
    let (env, apple) = sending().await;
    let dee = env.who("dee");
    let (home, work) = (
        "TEL;type=HOME;type=VOICE:07700900001\r\n",
        "TEL;type=WORK;type=VOICE:07700900001\r\n",
    );
    let card = apple.text("dee");
    let with = |lines: String| card.replace("END:VCARD", &format!("{lines}END:VCARD"));
    apple.put("dee", &with(format!("{home}{work}")));
    env.pass(&apple).await;
    apple.put("dee", &with(format!("{work}{home}")));
    env.pass(&apple).await;
    env.pass(&apple).await;
    let labels = "SELECT label FROM person_details WHERE kind = 'phone' ORDER BY label";
    assert_eq!(env.names(labels), ["home", "work"]);
    apple.sent();
    // One of the two is changed, and only that one.
    env.save(dee, |d| {
        let mut phones = d.details.iter_mut().filter(|d| d.kind == "phone");
        phones.find(|d| d.label == "home").unwrap().value = "07700900002".into();
    });
    env.pass(&apple).await;
    let changed = home.replace("900001", "900002");
    assert_eq!(apple.text("dee"), with(format!("{work}{changed}")));
    assert_eq!(apple.sent().len(), 1);
}

/// When card after card is met with silence, the sends stop after a few, whatever else Apple answers, and
/// the pass still reads. A server that stumbles over the book itself as well ends the pass.
#[tokio::test]
async fn many_silent_cards_end_the_sends_and_not_the_reading() {
    let env = env();
    let apple = Apple::default();
    let names: Vec<String> = (0..20).map(|i| format!("p{i:02}")).collect();
    for name in &names {
        apple.put(name, &person(&format!("uid-{name}"), name, "p@example.org"));
    }
    env.pass(&apple).await;
    env.choose_sending(Some(Choice::On));
    for name in &names {
        env.note(env.who(name), "From PM");
    }
    apple.with(|b| b.silent = names[..15].iter().map(|n| format!("/{n}.vcf")).collect());
    apple.put("cy", &person(CY, "Cy", "cy@example.org"));
    apple.clear_log();
    let end = env.pass(&apple).await;
    assert!(end.stop.is_none() && end.report.created == 1);
    assert_eq!((end.report.sent, end.report.send_failed), (0, 11));
    assert!(apple.sent().is_empty());
    apple.with(|b| b.silent.clear());
    env.pass(&apple).await;
    assert_eq!((apple.sent().len(), env.marked()), (20, 0));
}

/// A card whose requests go unanswered, or are answered with a server error, is left waiting: the others
/// are sent and everyone is read. When nothing is answered at all, that is an outage.
#[tokio::test]
async fn one_card_in_trouble_holds_nobody_up_and_an_outage_is_not_a_card() {
    for silent in [true, false] {
        let (env, apple) = sending().await;
        apple.with(|b| {
            if silent {
                b.silent = vec!["/ramit.vcf".into()];
            } else {
                (b.broken, b.broken_status) = (vec!["/ramit.vcf".into()], Some(503));
            }
        });
        env.note(env.who("ramit"), "Stuck");
        env.note(env.who("dee"), "Sent");
        apple.put("cy", &person(CY, "Cy", "cy@example.org"));
        let end = env.pass(&apple).await;
        assert!(end.stop.is_none(), "{silent}: stopped");
        assert_eq!((end.report.sent, end.report.send_failed), (1, 1));
        assert!(apple.text("dee").contains("NOTE:Sent"));
        assert_eq!(env.n("SELECT COUNT(*) FROM people"), 3, "Cy came in");
        assert_eq!(env.marked(), 1);
        apple.with(|b| (b.silent.clear(), b.broken.clear()));
        env.pass(&apple).await;
        assert!(apple.text("ramit").contains("NOTE:Stuck"));
    }
    let (env, apple) = sending().await;
    env.note(env.who("ramit"), "One");
    env.note(env.who("dee"), "Two");
    apple.once("GET", 1, |book| book.offline = true);
    let end = env.pass(&apple).await;
    assert!(end.stop == Some(Stop::Offline) && end.report.send_failed == 0);
    // A throttle ends the pass too, and says how long to wait.
    apple.with(|b| (b.offline, b.meanwhile) = (false, None));
    apple.once("GET", 1, |book| book.busy = Some("30"));
    let end = env.pass(&apple).await;
    assert!(end.stop == Some(Stop::Busy) && end.report.wait.is_some());
    assert_eq!((env.marked(), apple.sent().len()), (2, 0));
}

/// What Apple won't take, and what PM can't hold or doesn't edit, is never written: the change waits or
/// is asked about, and the card is as it was.
#[tokio::test]
async fn a_card_pm_cannot_read_or_apple_will_not_take_is_left_alone() {
    // Apple's refusal: it waits, and is tried again on the ladder.
    let (env, apple) = sending().await;
    let dee = env.who("dee");
    env.note(dee, "From PM");
    let before = apple.text("dee");
    apple.fates(&[Fate::Refused(403)]);
    let end = env.pass(&apple).await;
    assert!(end.stop.is_none() && end.report.send_failed == 1 && env.marked() == 1);
    assert_eq!(apple.text("dee"), before);
    // A list has the card's place now, or a text that is no card.
    for text in [list("x", "Walks", &[]), "hello\r\n".to_string()] {
        apple.put("dee", &text);
        apple.clear_log();
        assert_eq!(env.pass(&apple).await.report.send_failed, 0);
        assert!(apple.sent().is_empty() && apple.text("dee") == text);
        assert_eq!((env.questions().len(), env.marked()), (1, 1));
    }
    // A card in another version of the format is read, and asked about instead of rewritten.
    let four = before.replace("VERSION:3.0", "VERSION:4.0");
    apple.put("dee", &four);
    env.pass(&apple).await;
    env.pass(&apple).await;
    assert!(apple.sent().is_empty() && apple.text("dee") == four);
    assert_eq!((env.questions().len(), env.marked()), (1, 0));
    // Gone at Apple: nothing is made again, and the record asks.
    let (env, apple) = sending().await;
    env.note(env.who("dee"), "From PM");
    apple.remove("dee");
    env.pass(&apple).await;
    assert!(apple.sent().is_empty());
    assert_eq!(env.state_of("dee"), "gone");
    assert!(matches!(env.questions()[..], [ChangeItem::Deleted { .. }]));
}

/// A card as it is once its name, emails and numbers are gone.
fn nameless(card: &str) -> String {
    let lines = card.split_inclusive("\r\n");
    let calls = |l: &&str| ["N:", "FN:", "EMAIL"].iter().any(|p| l.starts_with(p));
    lines.filter(|l| !calls(l)).collect()
}

/// PM's change for a card it can't read as anybody (its name is gone, or a list has its place) is never
/// written. The user is told so once, however often they edit the person; the account isn't held up by it,
/// nor counts it as waiting; the others go. When the card can be read again, whatever version it
/// has by then, the change goes too.
#[tokio::test]
async fn a_change_for_a_card_pm_cannot_read_is_said_once_and_goes_when_it_can() {
    for (what, same_version) in [("nameless", false), ("nameless", true), ("a list", false)] {
        let (env, apple) = sending().await;
        let (ramit, dee) = (env.who("ramit"), env.who("dee"));
        let (before, version) = (apple.text("dee"), apple.version("dee"));
        let odd = match what {
            "nameless" => nameless(&before),
            _ => list("x", "Walks", &[]),
        };
        apple.put("dee", &odd);
        let said = |times: usize| {
            let open = env.questions();
            assert_eq!(open.len(), times, "{what}");
            for open in &open {
                let ChangeItem::Conflicts { conflicts, .. } = open else {
                    panic!("{what}: another kind of question");
                };
                assert!(conflicts.len() == 1 && conflicts[0].field == "contact");
            }
        };
        env.note(ramit, "Sent");
        env.note(dee, "First");
        for text in ["Second", "Third"] {
            let end = env.pass(&apple).await;
            assert_eq!((end.stop, end.report.send_failed), (None, 0), "{what}");
            said(1);
            assert_eq!(env.waiting(), Waiting::default(), "{what}");
            env.note(dee, text);
        }
        let source = env.source(dee);
        let which = ConflictRef {
            field: "contact".into(),
            item_key: None,
            attribute: None,
        };
        env.store.read(|c| {
            let tx = c.unchecked_transaction().unwrap();
            let theirs = ConflictAnswer::UseGoogle;
            assert!(answers::answer_conflict(&tx, source, &which, theirs).is_err());
        });
        env.tx(|tx| {
            answers::answer_conflict(tx, source, &which, ConflictAnswer::KeepPm).unwrap();
        });
        env.note(dee, "Last");
        let end = env.pass(&apple).await;
        assert_eq!((end.stop, end.report.send_failed), (None, 0), "{what}");
        said(0);
        assert!(apple.text("dee") == odd, "{what}");
        assert!(apple.text("ramit").contains("NOTE:Sent\r\n"), "{what}");

        apple.put("dee", &before);
        if same_version {
            apple.with(|b| b.cards.get_mut(&path_of("dee")).unwrap().etag = version);
        }
        // (A list that is none any more is looked for a few passes before PM goes on without it, and a few
        // more once PM's change has given the card another version.)
        for _ in 0..if what == "a list" {
            2 * GIVE_UP_AFTER
        } else {
            2
        } {
            env.pass(&apple).await;
        }
        assert_eq!(env.pass(&apple).await.stop, None, "{what}");
        assert!(apple.text("dee").contains("NOTE:Last\r\n"), "{what}");
        said(0);
        assert_eq!((env.marked(), env.waiting()), (0, Waiting::default()));
    }
}

/// The same for someone kept at Apple because their card couldn't be read, and switched on again; and for
/// a create whose answer never came, onto a card that has lost its name since.
#[tokio::test]
async fn someone_switched_on_or_made_onto_a_card_pm_cannot_read_is_said_once() {
    for create in [false, true] {
        let (env, apple) = sending().await;
        let (person, name) = if create {
            let (cy, uid) = pm_person(&env, "Cy");
            env.add(cy);
            apple.fates(&[Fate::Lost]);
            apple.once("GET", 1, |book| book.offline = true);
            env.pass(&apple).await;
            apple.with(|b| (b.offline, b.meanwhile) = (false, None));
            (cy, uid)
        } else {
            (env.who("dee"), "dee".to_string())
        };
        let before = apple.text(&name);
        let odd = nameless(&before);
        if !create {
            env.delete_both(person);
            apple.put(&name, &odd);
            env.pass(&apple).await;
            let source = env.source(person);
            let keep = ChangedDeleteAnswer::KeepThere;
            env.tx(|tx| answers::answer_changed_delete(tx, source, keep).unwrap());
            env.store
                .read(|c| people::restore_people(c, &[person]).unwrap());
            env.tx(|tx| answers::switch_person(tx, person, ACCOUNT, true, false).unwrap());
        }
        apple.put(&name, &odd);
        env.note(person, "Edited");
        apple.sent();
        for _ in 0..3 {
            let end = env.pass(&apple).await;
            assert_eq!((end.stop, end.report.send_failed), (None, 0), "{create}");
            assert_eq!(env.questions().len(), 1, "{create}");
        }
        assert!(apple.sent().is_empty() && apple.text(&name) == odd);
        apple.put(&name, &before);
        for _ in 0..3 {
            env.pass(&apple).await;
        }
        assert!(apple.text(&name).contains("NOTE:Edited\r\n"), "{create}");
        assert!(env.questions().is_empty() && env.marked() == 0, "{create}");
        assert_eq!(env.state_of(&name), "linked");
        assert_eq!(
            env.n("SELECT COUNT(*) FROM people"),
            2 + i64::from(create),
            "{create}"
        );
    }
}

/// A changed card is read after PM has sent, not before: read before, the copy without PM's change would
/// be applied over it.
#[tokio::test]
async fn a_card_changed_on_both_sides_is_read_after_pms_change_went() {
    let (env, apple) = sending().await;
    let (ramit, dee) = (env.who("ramit"), env.who("dee"));
    env.note(dee, "From PM");
    let changed = apple
        .text("dee")
        .replace("dee@example.org", "d@example.org");
    apple.put("dee", &changed);
    apple.notes("ramit", "From Apple");
    apple.put("cy", &person(CY, "Cy", "cy@example.org"));
    let end = env.pass(&apple).await;
    assert!(end.stop.is_none() && end.report.created == 1);
    assert_eq!(env.notes_in_pm(dee), "From PM");
    assert_eq!(env.notes_in_pm(ramit), "From Apple");
    // The lists and the newcomer first, then the send, then the people PM knows.
    let (cy, book) = (path_of("cy"), path_of("book"));
    let log = apple.log();
    let at = |r: &Req| log.iter().position(|x| x == r).unwrap();
    let first = Req::Multiget(vec![cy, book]);
    let last = Req::Multiget(vec![path_of("dee"), path_of("ramit")]);
    let sent = log.iter().position(|r| matches!(r, Req::Put(..))).unwrap();
    assert!(at(&first) < sent && sent < at(&last), "{log:?}");
}

// --- the gate --------------------------------------------------------------------------------------------

#[tokio::test]
async fn nothing_is_sent_unless_the_account_is_sending() {
    let (env, apple) = sending().await;
    let dee = env.who("dee");
    env.note(dee, "From PM");
    let refused = |what: &str| {
        assert!(apple.sent().is_empty(), "{what}");
        assert_eq!(env.marked(), 1, "{what}");
    };
    for choice in [None, Some(Choice::Paused)] {
        env.choose_sending(choice);
        env.pass(&apple).await;
        refused("the switch");
    }
    env.choose_sending(Some(Choice::On));
    env.store.read(|c| {
        contacts_accounts::set_sync_mode_for(c, ACCOUNT, Some(SyncMode::Once)).unwrap();
    });
    env.pass(&apple).await;
    refused("Copy once");
    env.store.read(|c| {
        contacts_accounts::set_sync_mode_for(c, ACCOUNT, Some(SyncMode::Live)).unwrap();
        contacts_accounts::set_paused_for(c, ACCOUNT, Some("2026-12-18".into())).unwrap();
    });
    assert!(env.pass(&apple).await.stop == Some(Stop::Stopped));
    refused("Sync paused");
    env.store
        .read(|c| contacts_accounts::set_paused_for(c, ACCOUNT, None).unwrap());
    // Someone whose merge can still be undone, someone in Trash, and someone switched off.
    env.store.hold_now(vec![dee]);
    env.pass(&apple).await;
    refused("an Undo strip");
    env.store.hold_now(Vec::new());
    env.store
        .read(|c| people::trash_people(c, &[dee], &[]).unwrap());
    env.pass(&apple).await;
    refused("Trash");
    env.store
        .read(|c| people::restore_people(c, &[dee]).unwrap());
    env.tx(|tx| answers::switch_person(tx, dee, ACCOUNT, false, false).unwrap());
    env.note(dee, "More");
    env.pass(&apple).await;
    assert!(apple.sent().is_empty(), "switched off");
    // Switched on again, what changed meanwhile goes.
    env.tx(|tx| answers::switch_person(tx, dee, ACCOUNT, true, false).unwrap());
    env.pass(&apple).await;
    assert!(apple.text("dee").contains("NOTE:More"));
}

/// A switch turned while a request is out stops the write that would have followed it.
#[tokio::test]
async fn a_switch_turned_mid_pass_stops_the_next_write() {
    type Turn = fn(&Connection);
    let turns: [(&str, Turn); 3] = [
        ("sending", |c| {
            contacts_accounts::set_writing_choice_for(c, ACCOUNT, Some(Choice::Paused)).unwrap();
        }),
        ("sync", |c| {
            contacts_accounts::set_paused_for(c, ACCOUNT, Some("now".into())).unwrap();
        }),
        ("the account", |c| {
            contacts_accounts::remove_source_for(c, ACCOUNT).unwrap();
        }),
    ];
    for (what, turn) in turns {
        let (env, apple) = sending().await;
        let (ramit, dee) = (env.who("ramit"), env.who("dee"));
        env.note(ramit, "One");
        env.delete_both(dee);
        let new = pm_person(&env, "Cy").0;
        env.add(new);
        // As the card about to be deleted is read.
        let pm = env.store.clone();
        apple.once("GET", 1, move |_| pm.read(turn));
        env.pass(&apple).await;
        assert!(apple.sent().is_empty(), "{what}");
        assert!(apple.has("dee"), "{what}");
    }
}

/// Before Apple could be sent to, every change to a person marked their link: stars, schools and all. The
/// question before sending is turned on counts the contacts that would really be updated.
#[tokio::test]
async fn old_marks_are_counted_for_what_would_be_sent_and_cleared_without_a_write() {
    let (env, apple) = sending().await;
    env.choose_sending(None);
    let (ramit, dee) = (env.who("ramit"), env.who("dee"));
    env.store
        .read(|c| people::star_people(c, &[ramit], true).unwrap());
    assert_eq!((env.marked(), env.waiting()), (1, Waiting::default()));
    env.note(dee, "From PM");
    let new = pm_person(&env, "Cy").0;
    env.add(new);
    let waits = Waiting {
        changes: 2,
        ..Waiting::default()
    };
    assert_eq!((env.marked(), env.waiting()), (3, waits));
    env.choose_sending(Some(Choice::On));
    apple.clear_log();
    env.pass(&apple).await;
    let ramits = path_of("ramit");
    let about = |r: &Req| matches!(r, Req::Get(p) | Req::Put(p, _) if *p == ramits);
    assert!(!apple.log().iter().any(about), "nothing to ask of Apple");
    assert_eq!(apple.sent().len(), 2);
    assert_eq!((env.marked(), env.waiting()), (0, Waiting::default()));
    // The star is still PM's, and no later pass takes it off or asks about it.
    env.pass_full(&apple).await;
    assert_eq!(env.n("SELECT COUNT(*) FROM people WHERE starred"), 1);
    assert!(env.questions().is_empty() && apple.sent().is_empty());
}

/// One address, two providers: each account sends by its own switch, and neither's changes are the
/// other's.
#[tokio::test]
async fn a_google_account_at_the_same_address_is_another_account() {
    let (env, apple) = sending().await;
    let dee = env.who("dee");
    let google = Acct::google(APPLE_ID);
    env.store.read(|c| {
        contacts_accounts::upsert_source_for(c, google).unwrap();
        contacts_accounts::set_sync_mode_for(c, google, Some(SyncMode::Live)).unwrap();
        c.execute(
            "INSERT INTO person_sources(person_id, provider, account, external_id, etag, state) \
             VALUES (?1, ?2, ?3, 'people/c1', 'g1', 'linked')",
            params![dee, PROVIDER_GOOGLE, APPLE_ID],
        )
        .unwrap();
    });
    env.note(dee, "From PM");
    assert_eq!(env.marked(), 2);
    env.pass(&apple).await;
    // iCloud has it; Google's link still waits for Google.
    assert!(apple.text("dee").contains("NOTE:From PM"));
    let waits = "SELECT provider FROM person_sources WHERE dirty_at IS NOT NULL";
    assert_eq!(env.names(waits), ["google"]);
    let on = |acct| {
        env.store
            .read(|c| super::super::super::outbound::sending_on(c, acct, None).unwrap())
    };
    assert!(on(ACCOUNT) && !on(google));
    // A delete ticked for one account leaves the other's contact alone.
    env.delete_both(dee);
    env.pass(&apple).await;
    assert!(!apple.has("dee"));
    let states = "SELECT provider || ' ' || state FROM person_sources WHERE person_id IS NOT NULL \
                    AND (external_id LIKE '%dee%' OR external_id = 'people/c1') ORDER BY 1";
    assert_eq!(env.names(states), ["google linked", "icloud ignored"]);
}

// --- create ----------------------------------------------------------------------------------------------

#[tokio::test]
async fn a_new_person_goes_once_under_their_own_id() {
    let (env, apple) = sending().await;
    let (cy, uid) = pm_person(&env, "Cy");
    env.note(cy, "Met at the lake");
    env.add(cy);
    assert_eq!(env.waiting().changes, 1);
    assert!(env.pass(&apple).await.stop.is_none());
    assert_eq!(apple.sent(), [made(&uid)]);
    let card = apple.text(&uid);
    assert!(card.contains(&format!("\r\nUID:{uid}\r\n")) && card.contains("NOTE:Met at the lake"));
    assert_eq!(env.state_of(&uid), "linked");
    assert_eq!((env.marked(), env.waiting()), (0, Waiting::default()));
    for full in [false, true, false] {
        noted_pass(&env, &apple, full).await;
    }
    assert!(apple.sent().is_empty());
    assert_eq!(env.n("SELECT COUNT(*) FROM people"), 3);
    // From then on they are like anyone else.
    env.note(cy, "Moved");
    env.pass(&apple).await;
    assert!(apple.text(&uid).contains("NOTE:Moved"));
}

/// A create whose answer was lost is looked for by its name: there, it is linked; not there, it is sent
/// again. Never twice, and what either side did meanwhile stands.
#[tokio::test]
async fn a_lost_create_is_found_by_its_name_or_sent_again() {
    // It landed, and PM could look at once.
    let (env, apple) = sending().await;
    let (cy, uid) = pm_person(&env, "Cy");
    env.add(cy);
    apple.fates(&[Fate::Lost]);
    env.pass(&apple).await;
    assert_eq!(
        (apple.sent().len(), env.state_of(&uid).as_str()),
        (1, "linked")
    );

    // It landed, and the network went with the answer. PM and Apple both change the person meanwhile.
    let (env, apple) = sending().await;
    let (cy, uid) = pm_person(&env, "Cy");
    env.add(cy);
    env.note(cy, "First");
    apple.fates(&[Fate::Lost]);
    apple.once("GET", 1, |book| book.offline = true);
    assert!(env.pass(&apple).await.stop == Some(Stop::Offline));
    apple.with(|b| (b.offline, b.meanwhile) = (false, None));
    assert!(apple.has(&uid));
    env.note(cy, "Second");
    let theirs = apple
        .text(&uid)
        .replace("END:VCARD", "TEL:07700 900001\r\nEND:VCARD");
    apple.put(&uid, &theirs);
    env.pass(&apple).await;
    env.pass(&apple).await;
    assert!(env.questions().is_empty());
    let card = apple.text(&uid);
    assert!(card.contains("NOTE:Second") && card.contains("TEL:07700 900001"));
    assert_eq!(
        env.names("SELECT value FROM person_details WHERE kind = 'phone'"),
        ["07700 900001"]
    );
    assert_eq!(env.n("SELECT COUNT(*) FROM people"), 3);

    // It never landed.
    let (env, apple) = sending().await;
    let (cy, uid) = pm_person(&env, "Cy");
    env.add(cy);
    apple.fates(&[Fate::Dropped]);
    env.pass(&apple).await;
    assert!(!apple.has(&uid));
    env.pass(&apple).await;
    assert_eq!(apple.sent(), [made(&uid), made(&uid)]);
    assert_eq!(env.state_of(&uid), "linked");
}

/// A number edited on both sides while a create was out, its answer lost or only on its way, is one number
/// edited twice: asked about, and not made into two.
#[tokio::test]
async fn an_item_edited_on_both_sides_while_its_create_is_out_is_a_question() {
    fn phone(tx: &Connection, person: i64, to: &str) {
        let sql = "UPDATE person_details SET value = ?1, value_key = ?2 WHERE person_id = ?3";
        let key = people::fold::value_key("phone", to, None);
        tx.execute(sql, params![to, key, person]).unwrap();
    }
    for lost in [true, false] {
        let (env, apple) = sending().await;
        let (cy, uid) = pm_person(&env, "Cy");
        env.tx(|tx| {
            let sql = "INSERT INTO person_details(person_id, kind, label, value, value_key, \
                         position, created_at, updated_at) \
                       VALUES (?1, 'phone', 'home', 'x', 'x', 0, 'now', 'now')";
            tx.execute(sql, [cy]).unwrap();
            phone(tx, cy, "07700 900001");
        });
        env.add(cy);
        let theirs = |card: &str| card.replace("07700 900001", "07700 900003");
        if lost {
            apple.fates(&[Fate::Lost]);
        }
        let pm = env.store.clone();
        apple.when(move |book, seen| match seen.method {
            "PUT" => in_tx(&pm, |tx| phone(tx, cy, "07700 900002")),
            "GET" if lost => book.offline = true,
            "GET" => {
                let changed = theirs(&book.cards[&seen.path()].data);
                book.set(&seen.path(), &changed);
            }
            _ => {}
        });
        env.pass(&apple).await;
        apple.with(|b| (b.offline, b.meanwhile) = (false, None));
        if lost {
            apple.put(&uid, &theirs(&apple.text(&uid)));
        }
        let there = apple.text(&uid);
        env.pass(&apple).await;
        assert_eq!(env.questions().len(), 1, "{lost}");
        let phones = "SELECT value FROM person_details WHERE kind = 'phone'";
        assert_eq!(env.names(phones), ["07700 900002"], "{lost}");
        assert!(apple.text(&uid) == there, "{lost}");
    }
}

/// Sent twice, the first lost on its way and the second made with its answer lost: the card is still known
/// for PM's own, so an edit made meanwhile goes with nothing asked. And one Apple turned away, with
/// nothing there, is waiting again like any other.
#[tokio::test]
async fn a_create_sent_again_is_known_for_pms_own_too() {
    for changed_there in [false, true] {
        let (env, apple) = sending().await;
        let (cy, uid) = pm_person(&env, "Cy");
        env.add(cy);
        env.note(cy, "First");
        apple.fates(&[Fate::Dropped, Fate::Lost]);
        env.pass(&apple).await;
        // The first pass looked and found nothing; the second looks, sends again, and loses the network.
        apple.once("GET", 2, |book| book.offline = true);
        assert!(env.pass(&apple).await.stop == Some(Stop::Offline));
        apple.with(|b| (b.offline, b.meanwhile) = (false, None));
        assert!(apple.has(&uid) && apple.sent() == [made(&uid), made(&uid)]);
        env.note(cy, "Second");
        if changed_there {
            let theirs = apple
                .text(&uid)
                .replace("END:VCARD", "TEL:07700 900001\r\nEND:VCARD");
            apple.put(&uid, &theirs);
        }
        env.pass(&apple).await;
        env.pass(&apple).await;
        assert!(env.questions().is_empty(), "{changed_there}");
        assert!(apple.text(&uid).contains("NOTE:Second\r\n"));
        assert_eq!(env.n("SELECT COUNT(*) FROM people"), 3);
    }

    let (env, apple) = sending().await;
    let (cy, uid) = pm_person(&env, "Cy");
    env.add(cy);
    apple.fates(&[Fate::Refused(403)]);
    let end = env.pass(&apple).await;
    assert!(end.stop.is_none() && end.report.send_failed == 1);
    assert_eq!((env.waiting().changes, env.marked()), (1, 1));
    env.pass(&apple).await;
    assert!(apple.has(&uid) && env.waiting() == Waiting::default());
}

/// Made, unheard of, and deleted on a phone before PM looks: PM asks, and doesn't make it again.
#[tokio::test]
async fn a_lost_create_that_was_deleted_since_is_asked_about() {
    let (env, apple) = sending().await;
    let (cy, uid) = pm_person(&env, "Cy");
    env.add(cy);
    apple.fates(&[Fate::Lost]);
    apple.once("GET", 1, |book| book.offline = true);
    env.pass(&apple).await;
    apple.with(|b| (b.offline, b.meanwhile) = (false, None));
    apple.remove(&uid);
    apple.clear_log();
    env.pass(&apple).await;
    env.pass(&apple).await;
    assert!(apple.sent().is_empty() && !apple.has(&uid));
    assert_eq!(env.state_of(&uid), "gone");
    // Added back, it is the same person under the same name again.
    let source = env.source(cy);
    env.tx(|tx| answers::answer_deleted(tx, source, DeletedAnswer::AddBack).unwrap());
    env.pass(&apple).await;
    assert_eq!(apple.sent(), [made(&uid)]);
    assert_eq!(env.state_of(&uid), "linked");
    assert!(env.questions().is_empty() && env.pass(&apple).await.stop.is_none());
}

/// A card of the person's name that PM knows nothing of: theirs, it is linked and compared; anybody
/// else's, it is left alone.
#[tokio::test]
async fn a_name_that_is_taken_is_never_written_over() {
    let (env, apple) = sending().await;
    let (cy, uid) = pm_person(&env, "Cy");
    env.note(cy, "PM's");
    let theirs = person(&uid.to_uppercase(), "Cy", "cy@example.org")
        .replace("END:VCARD", "NOTE:Apple's\r\nEND:VCARD");
    env.add(cy);
    // It appears just as PM sends its own.
    let (text, path) = (theirs.clone(), path_of(&uid));
    apple.once("PUT", 1, move |book| book.set(&path, &text));
    env.pass(&apple).await;
    assert_eq!(apple.sent().len(), 1);
    assert!(apple.text(&uid) == theirs);
    assert_eq!(env.state_of(&uid), "linked");
    assert!(matches!(
        env.questions()[..],
        [ChangeItem::Conflicts { .. }]
    ));

    let (env, apple) = sending().await;
    let (cy, uid) = pm_person(&env, "Cy");
    env.add(cy);
    let theirs = person("someone-else", "Ann", "ann@example.org");
    let (text, path) = (theirs.clone(), path_of(&uid));
    apple.once("PUT", 1, move |book| book.set(&path, &text));
    let end = env.pass(&apple).await;
    assert!(end.stop.is_none() && end.report.send_failed == 1);
    assert!(apple.text(&uid) == theirs);
}

/// Taken out of iCloud and put back, or deleted there and added back, a person PM made a card for gets
/// it under the same name, and the tombstone of the first is no obstacle.
#[tokio::test]
async fn someone_added_back_has_the_same_card_again() {
    let (env, apple) = sending().await;
    let (cy, uid) = pm_person(&env, "Cy");
    env.add(cy);
    env.pass(&apple).await;
    apple.remove(&uid);
    env.pass(&apple).await;
    assert_eq!(env.state_of(&uid), "gone");
    let source = env.source(cy);
    env.tx(|tx| answers::answer_deleted(tx, source, DeletedAnswer::KeepInPmOnly).unwrap());
    env.tx(|tx| answers::switch_person(tx, cy, ACCOUNT, true, false).unwrap());
    let end = env.pass(&apple).await;
    assert!(end.stop.is_none() && end.report.send_failed == 0);
    assert_eq!(env.state_of(&uid), "linked");
    assert_eq!(env.n("SELECT COUNT(*) FROM person_sources"), 3);
    assert!(apple.has(&uid));
}

/// With two address books, a changed card goes back to its own and a new one to the first.
#[tokio::test]
async fn each_card_goes_to_its_own_book() {
    let env = env();
    let apple = Apple::default();
    apple.with(|b| b.second_book = true);
    apple.put("dee", &person(DEE, "Dee", "dee@example.org"));
    apple.put_work("cy", &person(CY, "Cy", "cy@example.org"));
    env.pass(&apple).await;
    env.choose_sending(Some(Choice::On));
    apple.clear_log();
    let at_work = format!(
        "SELECT person_id FROM person_sources WHERE external_id = '{}'",
        work_path_of("cy")
    );
    env.note(env.n(&at_work), "At work");
    let (ann, uid) = pm_person(&env, "Ann");
    env.add(ann);
    assert!(env.pass(&apple).await.stop.is_none());
    let sent = apple.sent();
    assert_eq!(sent.len(), 2);
    assert_eq!(sent[0], made(&uid));
    assert!(matches!(&sent[1], Req::Put(p, Some(_)) if *p == work_path_of("cy")));
    // A card in neither (its book went) is counted, and nothing is asked for it.
    env.store.read(|c| {
        c.execute(
            "UPDATE person_sources SET external_id = '/9/old/card/d.vcf' WHERE person_id = ?1",
            [ann],
        )
        .unwrap()
    });
    env.note(ann, "Lost");
    let end = env.pass(&apple).await;
    assert!(end.report.send_failed == 1 && apple.sent().is_empty());
}

// --- delete ----------------------------------------------------------------------------------------------

#[tokio::test]
async fn a_ticked_delete_of_an_unchanged_card_goes_after_a_fresh_read() {
    let (env, apple) = sending().await;
    let dee = env.who("dee");
    env.delete_both(dee);
    assert_eq!(env.waiting().deletes, 1);
    let card = path_of("dee");
    let end = env.pass(&apple).await;
    assert!(end.stop.is_none() && end.report.sent == 1);
    let log = apple.log();
    assert_eq!(log[1..], [Req::Get(card.clone()), Req::Delete(card)]);
    assert!(!apple.has("dee") && env.state_of("dee") == "ignored");
    // The echo of it changes nothing, and nobody comes back.
    env.pass(&apple).await;
    env.pass_full(&apple).await;
    assert_eq!(
        env.n("SELECT COUNT(*) FROM people WHERE trashed_at IS NULL"),
        1
    );
    // Without the tick, nothing is sent.
    let ramit = env.who("ramit");
    apple.clear_log();
    env.store
        .read(|c| people::trash_people(c, &[ramit], &[]).unwrap());
    env.pass(&apple).await;
    assert!(apple.has("ramit") && apple.sent().is_empty());
}

#[tokio::test]
async fn a_ticked_delete_waits_while_its_undo_is_offered() {
    let (env, apple) = sending().await;
    let dee = env.who("dee");
    env.delete_both(dee);
    env.store.offer_undo(UndoOpen {
        people: vec![dee],
        groups: Vec::new(),
    });
    env.pass(&apple).await;
    assert!(apple.has("dee") && apple.sent().is_empty());
    env.store.offer_undo(UndoOpen::default());
    env.pass(&apple).await;
    assert!(!apple.has("dee"));
}

/// Changed at Apple since the tick, whatever changed: nothing is deleted, and the user is asked, once.
#[tokio::test]
async fn a_card_changed_since_the_tick_is_asked_about_and_the_answer_is_for_that_version() {
    let (env, apple) = sending().await;
    let dee = env.who("dee");
    env.delete_both(dee);
    // A new photo: nothing PM would even show.
    let photo = apple.text("dee").replace("SkZJRg==", "SkZJRh==");
    apple.put("dee", &photo);
    let end = env.pass(&apple).await;
    assert!(end.stop.is_none() && end.report.changed && end.report.sent == 0);
    let asked = || match &env.questions()[..] {
        [ChangeItem::DeleteChanged {
            source_id,
            person_id,
            person_name,
            ..
        }] => Some((*source_id, *person_id, person_name.clone())),
        [] => None,
        _ => panic!("another question"),
    };
    let source = env.source(dee);
    let name = Some("Dee Example".to_string());
    assert_eq!(asked(), Some((source, Some(dee), name)));
    assert_eq!(env.waiting().deletes, 0, "nothing goes until they answer");
    // No pass asks Apple, or the user, again.
    apple.clear_log();
    env.pass(&apple).await;
    assert_eq!(apple.log().len(), 1);
    assert!(apple.has("dee"));

    // Delete it anyway, but it has changed once more by the time PM reads it: asked again.
    let anyway = || {
        env.tx(|tx| {
            answers::answer_changed_delete(tx, source, ChangedDeleteAnswer::DeleteAnyway).unwrap()
        })
    };
    anyway();
    assert!(asked().is_none() && env.waiting().deletes == 1);
    apple.notes("dee", "Wait");
    env.pass(&apple).await;
    assert!(apple.has("dee") && asked().is_some());
    // Anyway, and unchanged since: it goes.
    anyway();
    env.pass(&apple).await;
    assert!(!apple.has("dee") && asked().is_none());
    assert_eq!(apple.sent(), [Req::Delete(path_of("dee"))]);
    // The question can't be answered twice.
    env.store.read(|c| {
        let tx = c.unchecked_transaction().unwrap();
        let again = answers::answer_changed_delete(&tx, source, ChangedDeleteAnswer::DeleteAnyway);
        assert!(again.is_err());
    });
}

/// Asked whether to delete a card that has changed, and it is deleted at Apple meanwhile: nothing is left to
/// ask, also about someone deleted for good.
#[tokio::test]
async fn a_question_about_a_delete_goes_once_the_card_is_gone() {
    for for_good in [false, true] {
        let (env, apple) = sending().await;
        let dee = env.who("dee");
        env.delete_both(dee);
        apple.notes("dee", "Changed");
        env.pass(&apple).await;
        assert_eq!(env.questions().len(), 1);
        if for_good {
            env.store
                .read(|c| people::delete_people_now(c, &[dee]).unwrap());
            assert_eq!(env.questions().len(), 1);
        }
        apple.remove("dee");
        let end = env.pass(&apple).await;
        assert!(end.report.changed && env.questions().is_empty());
        assert_eq!(env.state_of("dee"), "ignored");
        assert!(apple.sent().is_empty() && env.waiting().deletes == 0);
    }
}

#[tokio::test]
async fn keeping_the_contact_lets_go_of_it_and_restoring_the_person_catches_up() {
    // Keep it in iCloud.
    let (env, apple) = sending().await;
    let dee = env.who("dee");
    env.delete_both(dee);
    apple.notes("dee", "Changed");
    env.pass(&apple).await;
    let source = env.source(dee);
    env.tx(|tx| {
        answers::answer_changed_delete(tx, source, ChangedDeleteAnswer::KeepThere).unwrap()
    });
    for full in [false, true] {
        noted_pass(&env, &apple, full).await;
    }
    assert!(apple.has("dee") && apple.sent().is_empty() && env.questions().is_empty());
    assert_eq!(
        env.n("SELECT COUNT(*) FROM people"),
        2,
        "nobody came in again"
    );
    // The person is switched off, and still knows their card: back from Trash and switched on again, it is
    // the one they have, with nothing made and what it says merged.
    assert_eq!(env.state_of("dee"), "local_only");
    env.store
        .read(|c| people::restore_people(c, &[dee]).unwrap());
    env.save(dee, |d| d.born_on = Some("--04-15".into()));
    env.pass(&apple).await;
    assert!(apple.sent().is_empty(), "off still");
    env.tx(|tx| answers::switch_person(tx, dee, ACCOUNT, true, false).unwrap());
    env.pass(&apple).await;
    env.pass(&apple).await;
    assert_eq!(apple.sent().len(), 1);
    assert_eq!(apple.with(|b| b.cards.len()), 3);
    let card = apple.text("dee");
    assert!(card.contains("NOTE:Changed\r\n") && card.contains("1604-04-15"));
    assert_eq!(env.notes_in_pm(dee), "Changed");
    assert!(env.state_of("dee") == "linked" && env.questions().is_empty());

    // Of somebody gone from PM for good only ids are left, and the contact is nobody's news.
    let (env, apple) = sending().await;
    let dee = env.who("dee");
    env.delete_both(dee);
    apple.notes("dee", "Changed");
    env.pass(&apple).await;
    let source = env.source(dee);
    env.store
        .read(|c| people::delete_people_now(c, &[dee]).unwrap());
    env.tx(|tx| {
        answers::answer_changed_delete(tx, source, ChangedDeleteAnswer::KeepThere).unwrap()
    });
    env.pass_full(&apple).await;
    assert_eq!(env.state_of("dee"), "ignored");
    assert_eq!(env.n("SELECT COUNT(*) FROM people"), 1);

    // Bring the person back instead, before or after answering: the delete is off, and what changed at
    // Apple while it was waiting arrives, though no change list will ever name it again.
    for answered in [false, true] {
        let (env, apple) = sending().await;
        let dee = env.who("dee");
        env.delete_both(dee);
        apple.notes("dee", "Changed");
        env.pass(&apple).await;
        env.pass(&apple).await;
        let source = env.source(dee);
        if answered {
            env.tx(|tx| {
                answers::answer_changed_delete(tx, source, ChangedDeleteAnswer::DeleteAnyway)
                    .unwrap()
            });
        }
        env.store
            .read(|c| people::restore_people(c, &[dee]).unwrap());
        env.pass(&apple).await;
        assert!(apple.has("dee") && apple.sent().is_empty(), "{answered}");
        assert_eq!(env.notes_in_pm(dee), "Changed", "{answered}");
        assert!(env.questions().is_empty(), "{answered}");
        assert_eq!(env.state_of("dee"), "linked");
    }
}

/// The question says whether they are in Trash, where nobody can be switched on again: they aren't when it
/// came of switching them off.
#[tokio::test]
async fn a_changed_delete_says_whether_the_person_is_in_trash() {
    for trashed in [true, false] {
        let (env, apple) = sending().await;
        let dee = env.who("dee");
        if trashed {
            env.delete_both(dee);
        } else {
            env.tx(|tx| answers::switch_person(tx, dee, ACCOUNT, false, true).unwrap());
        }
        apple.notes("dee", "Changed");
        env.pass(&apple).await;
        match &env.questions()[..] {
            [ChangeItem::DeleteChanged { in_trash, .. }] => assert_eq!(*in_trash, trashed),
            _ => panic!("one question"),
        }
    }
}

/// A card that has changed into one PM can't read as anybody (its name is gone, or a list has its place):
/// that is asked about like any other change, and says why PM won't delete it. The one answer is to
/// let go of it.
#[tokio::test]
async fn a_delete_of_a_card_pm_cannot_read_is_asked_about_and_never_sent() {
    for how in 0..2 {
        let (env, apple) = sending().await;
        let dee = env.who("dee");
        env.delete_both(dee);
        let odd = match how {
            0 => nameless(&apple.text("dee")),
            _ => list("x", "Walks", &[]),
        };
        apple.put("dee", &odd);
        let end = env.pass(&apple).await;
        assert!(end.stop.is_none() && end.report.send_failed == 0, "{how}");
        assert!(apple.sent().is_empty() && apple.text("dee") == odd, "{how}");
        let source = env.source(dee);
        assert!(matches!(
            env.questions()[..],
            [ChangeItem::DeleteChanged {
                unreadable: true,
                ..
            }]
        ));
        env.store.read(|c| {
            let tx = c.unchecked_transaction().unwrap();
            let anyway = ChangedDeleteAnswer::DeleteAnyway;
            assert!(answers::answer_changed_delete(&tx, source, anyway).is_err());
        });
        env.tx(|tx| {
            answers::answer_changed_delete(tx, source, ChangedDeleteAnswer::KeepThere).unwrap()
        });
        let end = env.pass(&apple).await;
        assert!(end.stop.is_none() && end.report.send_failed == 0, "{how}");
        assert!(apple.sent().is_empty() && env.questions().is_empty());
    }
    // Agreed to as it was, and lost its name since: asked again, about what it is now.
    let (env, apple) = sending().await;
    let dee = env.who("dee");
    env.delete_both(dee);
    apple.notes("dee", "Changed");
    env.pass(&apple).await;
    let source = env.source(dee);
    env.tx(|tx| {
        answers::answer_changed_delete(tx, source, ChangedDeleteAnswer::DeleteAnyway).unwrap()
    });
    apple.put("dee", &nameless(&apple.text("dee")));
    env.pass(&apple).await;
    assert!(apple.has("dee") && apple.sent().is_empty());
    assert_eq!(env.questions().len(), 1);
}

/// A change to someone whose card PM can't read (it has lost its name, or Apple won't give it) doesn't go,
/// and the record doesn't say that it will. Once the card reads again, it goes.
#[tokio::test]
async fn a_change_that_cannot_go_is_not_called_waiting() {
    use super::super::super::stored_where::{stored_where, State};
    for refused in [false, true] {
        let (env, apple) = sending().await;
        let dee = env.who("dee");
        let card = apple.text("dee");
        if refused {
            apple.with(|b| {
                b.broken = vec!["/dee.vcf".into()];
                b.broken_status = Some(403);
            });
        } else {
            let lines = card.split_inclusive("\r\n");
            let named = |l: &&str| !["N:", "FN:", "EMAIL"].iter().any(|p| l.starts_with(p));
            apple.put("dee", &lines.filter(named).collect::<String>());
        }
        env.note(dee, "Likes tea");
        let notes = || {
            let sending = [ACCOUNT.key()];
            let stored = env.store.read(|c| stored_where(c, Some(dee), &sending));
            let mut things = stored.unwrap().things.into_iter();
            things.find(|t| t.field == "notes").map(|t| t.at[0].state)
        };
        assert_eq!(notes(), Some(State::Waiting), "nobody has tried yet");
        let first = env.pass(&apple).await;
        assert!(first.report.changed, "the page is told");
        for _ in 0..6 {
            env.pass(&apple).await;
            assert_eq!(notes(), Some(State::NotThere), "refused {refused}");
        }
        assert_eq!(apple.sent(), []);

        apple.with(|b| b.broken.clear());
        apple.put("dee", &card);
        env.settled(&apple).await;
        assert_eq!(notes(), None);
        assert!(apple.text("dee").contains("NOTE:Likes tea\r\n"));
    }
}

/// While someone is switched off, or waiting to be deleted, PM passes over what changes at Apple: on their
/// card, and in the lists they are in, which are other cards. Live again, both arrive, whether PM is
/// still sending or not, and however short the first pass is cut.
#[tokio::test]
async fn someone_live_again_catches_up_on_their_card_and_their_lists() {
    for (deleted, sends) in [(false, true), (false, false), (true, true), (true, false)] {
        let what = format!("deleted {deleted}, sends {sends}");
        let (env, apple) = sending().await;
        let dee = env.who("dee");
        if deleted {
            env.delete_both(dee);
        } else {
            env.tx(|tx| answers::switch_person(tx, dee, ACCOUNT, false, false).unwrap());
        }
        apple.notes("dee", "Changed");
        apple.put("book", &list("list-1", "Book Club", &[RAMIT]));
        apple.put("walks", &list("list-2", "Walks", &[DEE]));
        for _ in 0..2 {
            assert!(env.pass(&apple).await.stop.is_none());
        }
        assert_eq!(env.labels_of("Dee Example"), ["Book Club"], "{what}");
        if deleted {
            env.store
                .read(|c| people::restore_people(c, &[dee]).unwrap());
        } else {
            env.tx(|tx| answers::switch_person(tx, dee, ACCOUNT, true, false).unwrap());
        }
        if !sends {
            env.choose_sending(Some(Choice::Paused));
        }
        // The vault goes just after the card is read for sending.
        apple.once("GET", 1, {
            let pm = env.store.clone();
            move |_| pm.switch_after(2)
        });
        env.pass(&apple).await;
        env.store.switch_back();
        apple.with(|b| b.meanwhile = None);
        env.pass(&apple).await;
        assert_eq!(env.notes_in_pm(dee), "Changed", "{what}");
        assert_eq!(env.labels_of("Dee Example"), ["Walks"], "{what}");
        assert!(apple.sent().is_empty(), "{what}");
        assert!(env.questions().is_empty(), "{what}");
        // Read once more each, and no more after that.
        env.pass(&apple).await;
        apple.clear_log();
        env.pass(&apple).await;
        assert_eq!(apple.log().len(), 1, "{what}");
    }
}

/// Deleted from PM for good before the delete could be sent: the check still stands, on ids and a version
/// alone, and the question no longer knows whose contact it was.
#[tokio::test]
async fn a_delete_outlives_the_person_and_is_still_checked() {
    for changed in [false, true] {
        let (env, apple) = sending().await;
        let dee = env.who("dee");
        let source = env.source(dee);
        env.delete_both(dee);
        env.store
            .read(|c| people::delete_people_now(c, &[dee]).unwrap());
        if changed {
            apple.notes("dee", "Changed");
        }
        env.pass(&apple).await;
        assert_eq!(apple.has("dee"), changed);
        let kept = env.names(&format!(
            "SELECT COALESCE(snapshot, '') || COALESCE(conflicts, '') FROM person_sources WHERE id = {source}"
        ));
        assert!(!kept[0].contains("Dee") && !kept[0].contains("example.org"));
        if changed {
            let whose = env.questions();
            assert!(matches!(
                &whose[..],
                [ChangeItem::DeleteChanged {
                    person_id: None,
                    person_name: None,
                    ..
                }]
            ));
            env.tx(|tx| {
                answers::answer_changed_delete(tx, source, ChangedDeleteAnswer::DeleteAnyway)
                    .unwrap()
            });
            env.pass(&apple).await;
            assert!(!apple.has("dee"));
        }
    }
}

/// The delete is checked against what PM last agreed with, whoever wrote it: PM's own last write, and
/// one whose version was dropped so that everyone is read again.
#[tokio::test]
async fn pms_own_write_is_no_change_to_ask_about() {
    let (env, apple) = sending().await;
    let dee = env.who("dee");
    env.note(dee, "From PM");
    // PM never gets to read its own write back.
    apple.once("GET", 2, |book| book.silent = vec!["/dee.vcf".into()]);
    env.pass(&apple).await;
    apple.with(|b| (b.meanwhile = None, b.silent.clear()));
    env.delete_both(dee);
    env.pass(&apple).await;
    assert!(!apple.has("dee") && env.questions().is_empty());

    let ramit = env.who("ramit");
    choose_lists(&env, ListsMode::Off);
    choose_lists(&env, ListsMode::Keep);
    env.delete_both(ramit);
    env.pass(&apple).await;
    assert!(!apple.has("ramit") && env.questions().is_empty());
}

#[tokio::test]
async fn a_delete_with_no_answer_is_looked_up_and_one_already_done_is_done() {
    for (fate, landed) in [
        (Fate::Lost, true),
        (Fate::DoneBut(500), true),
        (Fate::Dropped, false),
        (Fate::Refused(403), false),
    ] {
        let (env, apple) = sending().await;
        env.delete_both(env.who("dee"));
        apple.fates(&[fate]);
        assert!(env.pass(&apple).await.stop.is_none());
        let state = if landed { "ignored" } else { "pending_delete" };
        assert_eq!(env.state_of("dee"), state, "{fate:?}");
        env.pass(&apple).await;
        assert!(
            !apple.has("dee") && env.state_of("dee") == "ignored",
            "{fate:?}"
        );
    }
    let (env, apple) = sending().await;
    env.delete_both(env.who("dee"));
    apple.remove("dee");
    env.pass(&apple).await;
    assert!(apple.sent().is_empty() && env.state_of("dee") == "ignored");
    // Changed in the moment between the read and the delete: iCloud wouldn't have stopped it, but a
    // server that keeps the standard says so, and PM looks again.
    let (env, apple) = sending().await;
    env.delete_both(env.who("dee"));
    apple.fates(&[Fate::Refused(412)]);
    env.pass(&apple).await;
    assert!(!apple.has("dee") && apple.sent().len() == 2);
}

// --- what can't be written, and what PM has to learn ------------------------------------------------------

/// Keep PM's on the first open question, which must be one about something PM can't write.
fn keep_pms(env: &Env) {
    let [ChangeItem::Conflicts {
        source_id,
        conflicts,
        ..
    }] = &env.questions()[..]
    else {
        panic!("one question");
    };
    assert!(conflicts[0].unwritable);
    let which = ConflictRef {
        field: conflicts[0].field.clone(),
        item_key: conflicts[0].item_key.clone(),
        attribute: conflicts[0].attribute.clone(),
    };
    env.tx(|tx| {
        answers::answer_conflict(tx, *source_id, &which, ConflictAnswer::KeepPm).unwrap();
    });
}

#[tokio::test]
async fn keeping_pms_where_it_cant_be_written_is_an_answer_for_good() {
    let (env, apple) = sending().await;
    let dee = env.who("dee");
    let four = apple.text("dee").replace("VERSION:3.0", "VERSION:4.0");
    apple.put("dee", &four);
    env.pass(&apple).await;
    env.note(dee, "From PM");
    env.pass(&apple).await;
    keep_pms(&env);
    // Neither asked again nor sent, however often the person is marked.
    for _ in 0..2 {
        env.pass(&apple).await;
        assert!(apple.sent().is_empty() && apple.text("dee") == four);
        assert_eq!((env.questions().len(), env.marked()), (0, 0));
        assert_eq!(env.waiting(), Waiting::default());
        env.note(dee, "From PM");
        env.tx(|tx| assert_eq!(people::outbox::mark_dirty(tx, &[dee]).unwrap(), 1));
    }
    assert_eq!(env.notes_in_pm(dee), "From PM");
    // Another text in PM is another change.
    env.note(dee, "Something else");
    env.pass(&apple).await;
    assert_eq!(env.questions().len(), 1);
    keep_pms(&env);
    // So is another one at Apple.
    apple.notes("dee", "From the phone");
    env.pass(&apple).await;
    env.pass(&apple).await;
    assert!(apple.sent().is_empty());
    assert_eq!(env.notes_in_pm(dee), "Something else");
    assert_eq!(env.questions().len(), 1);
}

/// The same for a whole item: one changed, one added and one taken out.
#[tokio::test]
async fn keeping_pms_item_where_it_cant_be_written_is_an_answer_for_good_too() {
    type Edit = fn(&mut people::PersonDraft);
    let edits: [(&str, Edit); 3] = [
        ("changed", |d| d.details[0].value = "d@example.org".into()),
        ("added", |d| {
            d.details.push(people::DetailDraft {
                kind: "phone".into(),
                value: "07700 900123".into(),
                ..Default::default()
            });
        }),
        ("taken out", |d| d.details.clear()),
    ];
    for (what, edit) in edits {
        let (env, apple) = sending().await;
        let dee = env.who("dee");
        let four = apple.text("dee").replace("VERSION:3.0", "VERSION:4.0");
        apple.put("dee", &four);
        env.pass(&apple).await;
        env.save(dee, edit);
        env.pass(&apple).await;
        keep_pms(&env);
        for _ in 0..3 {
            env.tx(|tx| assert_eq!(people::outbox::mark_dirty(tx, &[dee]).unwrap(), 1));
            env.pass(&apple).await;
            assert!(apple.sent().is_empty(), "{what}");
            assert_eq!((env.questions().len(), env.marked()), (0, 0), "{what}");
        }
    }
}

#[tokio::test]
async fn a_card_whose_bytes_are_not_text_is_asked_about_and_never_written() {
    let (env, apple) = sending().await;
    let dee = env.who("dee");
    let odd = apple
        .text("dee")
        .replace("END:VCARD", "X-ODD2:a\u{E000}b\r\nEND:VCARD");
    apple.put("dee", &odd);
    env.pass(&apple).await;
    env.note(dee, "From PM");
    env.pass(&apple).await;
    assert!(apple.sent().is_empty() && apple.text("dee") == odd);
    keep_pms(&env);
    env.pass(&apple).await;
    assert!(apple.sent().is_empty());
    assert_eq!((env.questions().len(), env.marked()), (0, 0));
}

#[tokio::test]
async fn what_apples_job_line_already_says_comes_into_pm_and_stays_on_the_card() {
    for (line, after) in [
        ("ORG:;Sales\r\n", "ORG:Beta;Sales\r\n"),
        ("TITLE:Clerk\r\n", "TITLE:Clerk\r\n"),
    ] {
        let (env, apple) = sending().await;
        let dee = env.who("dee");
        let with = apple.text("dee").replace("UID:", &format!("{line}UID:"));
        apple.put("dee", &with);
        env.pass(&apple).await;
        env.save(dee, |d| {
            d.details.push(people::DetailDraft {
                kind: "work".into(),
                value: "Beta".into(),
                is_current: true,
                ..Default::default()
            });
        });
        for n in 0..3 {
            env.pass(&apple).await;
            assert!(apple.text("dee").contains(after), "{line}: {n}");
            assert!(apple.text("dee").contains("Beta"), "{line}: {n}");
            assert!(env.questions().is_empty(), "{line}");
            env.note(dee, &format!("note {n}"));
        }
        let parts = env.names("SELECT parts FROM person_details WHERE kind = 'work'");
        assert!(
            parts[0].contains("Sales") || parts[0].contains("Clerk"),
            "{line}"
        );
    }
}

#[tokio::test]
async fn a_job_that_ended_gives_way_on_the_card_and_stays_in_pm() {
    let (env, apple) = sending().await;
    let dee = env.who("dee");
    let with = apple.text("dee").replace("UID:", "ORG:Acme;\r\nUID:");
    apple.put("dee", &with);
    env.pass(&apple).await;
    env.save(dee, |d| {
        let old = d.details.iter_mut().find(|d| d.kind == "work").unwrap();
        (old.to_date, old.is_current) = (Some("2026".into()), false);
        d.details.push(people::DetailDraft {
            kind: "work".into(),
            value: "Beta".into(),
            is_current: true,
            ..Default::default()
        });
    });
    for n in 0..3 {
        env.pass(&apple).await;
        let card = apple.text("dee");
        assert!(
            card.contains("ORG:Beta;") && !card.contains("Acme"),
            "{n}: {card}"
        );
        assert!(env.questions().is_empty(), "{n}");
        env.note(dee, &format!("note {n}"));
    }
    let jobs = env.names("SELECT value FROM person_details WHERE kind = 'work' ORDER BY value");
    assert_eq!(jobs, ["Acme", "Beta"]);
}

#[tokio::test]
async fn renaming_someone_with_no_name_parts_reaches_their_card() {
    let (env, apple) = sending().await;
    let bare = [
        "BEGIN:VCARD",
        "VERSION:3.0",
        "N:;;;;",
        "FN:The plumber",
        "TEL;type=CELL:07700 900123",
        "UID:99999999-0000-0000-0000-000000000000",
        "END:VCARD",
    ]
    .map(|l| format!("{l}\r\n"))
    .concat();
    apple.put("plumber", &bare);
    env.pass(&apple).await;
    let plumber = env.who("plumber");
    apple.clear_log();
    env.save(plumber, |d| d.display_name = "Bo the plumber".into());
    assert_eq!(env.waiting().changes, 1);
    env.pass(&apple).await;
    assert_eq!(
        apple.text("plumber"),
        bare.replace("FN:The plumber", "FN:Bo the plumber")
    );
    apple.clear_log();
    env.pass(&apple).await;
    assert!(apple.sent().is_empty());
    assert_eq!((env.marked(), env.waiting()), (0, Waiting::default()));
}

// --- both sides, and everything that can go wrong -----------------------------------------------------------

#[path = "outbound_icloud_story_lists.rs"]
mod clubs;
use clubs::{club_card, Club};

/// The fields the story changes: values of their own (a note, a given name), and ones of a list (an email,
/// a number, an address, of which it changes the street).
const NOTE: usize = 0;
const MAIL: usize = 1;
const NAME: usize = 2;
const PHONE: usize = 3;
const STREET: usize = 4;
const FIELDS: usize = 5;
/// The lines of a card each is on, as they begin.
const LINES: [&[&str]; FIELDS] = [
    &["NOTE:"],
    &["EMAIL;"],
    &["N:", "FN:"],
    &["TEL;"],
    &["ADR;"],
];

/// Where a person of the story is.
#[derive(Clone, Copy, PartialEq, Eq, Debug)]
enum Where {
    /// In PM and at Apple, linked or about to be.
    Both,
    /// In both, and switched off: neither side hears of the other.
    Apart,
    /// Deleted in PM, with their contact to go too.
    Going,
    /// In PM alone, by the user's choice.
    PmOnly,
    /// Out of the story: deleted, or let go of.
    Out,
}

/// What became of one field since the two sides last had the same in it.
#[derive(Clone, Default, Debug)]
struct Told {
    /// What both must end up with, unless the user is asked.
    real: String,
    /// Both sides gave it a value the other hadn't seen: only the user can say.
    torn: bool,
    /// Apple gave it a new value while it held one of PM's that PM doesn't know arrived. PM can't tell
    /// that from a change made to what was there before, so it may ask.
    lost: bool,
    /// Who changed it (`true`: PM).
    by: Option<bool>,
}

struct Someone {
    /// The card's name.
    card: String,
    pm: Option<i64>,
    /// Deleted from PM for good: who they were is nobody's to know.
    forgotten: bool,
    /// What the card said before it lost its name, to have it back by the end.
    named: Option<String>,
    /// It lost its name this chapter: PM may say that it can't read it.
    unnamed: bool,
    /// Their card as it was when it was last deleted at Apple, and its odd line.
    thrown: Option<(String, usize)>,
    told: [Told; FIELDS],
    /// The number in the line PM has no word for.
    odd: usize,
    at: Where,
    trashed: bool,
    /// The card isn't what PM last knew it as: it changed at Apple, or a write of PM's reached it
    /// without PM hearing so. Then only may PM ask before it deletes it.
    moved: bool,
    /// A card of theirs was put back at Apple.
    back: bool,
    /// Which fields of a card that was there before PM's create the two sides never agreed about: wherever
    /// they differ, only the user can say.
    unmet: [bool; FIELDS],
    /// What each field has said, on either side.
    said: [Vec<String>; FIELDS],
}

impl Someone {
    /// The `UID` of their card.
    fn uid(&self) -> String {
        match self.card.strip_prefix('p') {
            Some(n) => format!("uid-{n}"),
            None => self.card.clone(),
        }
    }
}

/// The story as someone who sees both sides would tell it.
struct Tale {
    seed: u64,
    said: usize,
    cast: Vec<Someone>,
    /// Every value typed in PM.
    typed: Vec<String>,
    /// The versions of each card the user agreed to have deleted.
    may_go: BTreeMap<String, Vec<String>>,
    /// The last write that arrived: its card, and what it said.
    last_put: Option<(String, String)>,
    /// The labels, and the lists they are.
    clubs: Vec<Club>,
    /// Sending was turned off as the request now arriving did, which it can't call back.
    off_just_now: bool,
    /// Apple has said this chapter of a card that never moved that it did. Said twice of one that moved
    /// once, that is a card that won't keep still, which PM asks about.
    fickle: bool,
}

impl Told {
    /// Of a field the two sides never agreed about: where both have something, only the user can say, and
    /// what one side alone has is what there is.
    fn unmet(here: &str, there: &str, by: bool) -> Told {
        Told {
            real: if here.is_empty() { there } else { here }.to_string(),
            torn: here != there && !here.is_empty() && !there.is_empty(),
            lost: false,
            by: Some(by),
        }
    }
}

/// `PM_SIM_TRACE=1` tells the story as it goes, for a seed that fails.
fn trace(line: impl FnOnce() -> String) {
    if std::env::var_os("PM_SIM_TRACE").is_some() {
        eprintln!("  {}", line());
    }
}

fn odd_line(n: usize) -> String {
    format!("X-ODD;a=\"b;c\":{n}\\, two\r\n  three\r\n")
}

/// The place in a line's value, between `;`, that a name or an address has the field at.
fn place_in(line: &str) -> Option<usize> {
    if line.starts_with("N:") {
        Some(1)
    } else {
        line.starts_with("ADR").then_some(2)
    }
}

/// Which field a line is of.
fn field_of_line(line: &str) -> Option<usize> {
    LINES
        .iter()
        .position(|starts| starts.iter().any(|s| line.starts_with(s)))
}

/// What a line says of its field.
fn said_by(line: &str) -> String {
    let value = line.split_once(':').unwrap().1;
    match place_in(line) {
        Some(at) => value.split(';').nth(at).unwrap().to_string(),
        None if line.starts_with("FN:") => value.trim_end_matches(" Example").to_string(),
        None => value.to_string(),
    }
}

fn field_of_card(card: &str, field: usize) -> String {
    let lines = card
        .split("\r\n")
        .filter(|l| l.starts_with(LINES[field][0]));
    lines.map(said_by).collect::<Vec<_>>().join(" and ")
}

/// The card with `value` in the field, as a phone would put it there.
fn card_saying(card: &str, field: usize, value: &str) -> String {
    let mut there = false;
    let mut lines: Vec<String> = Vec::new();
    for line in card.split_inclusive("\r\n") {
        let line = if field_of_line(line) == Some(field) {
            there = true;
            let line = line.trim_end();
            let (head, said) = line.split_once(':').unwrap();
            let said = match place_in(line) {
                Some(at) => {
                    let mut parts: Vec<&str> = said.split(';').collect();
                    parts[at] = value;
                    parts.join(";")
                }
                None if head == "FN" => format!("{value} Example"),
                None => value.to_string(),
            };
            format!("{head}:{said}\r\n")
        } else {
            line.to_string()
        };
        lines.push(line);
    }
    if !there {
        assert_eq!(field, NOTE, "every card has the others");
        lines.insert(lines.len() - 1, format!("NOTE:{value}\r\n"));
    }
    lines.concat()
}

/// What an agreed copy says of a field.
fn field_of_copy(card: &Card, field: usize) -> String {
    let kind = match field {
        NOTE => return card.notes.clone(),
        NAME => return card.given_name.clone(),
        MAIL => "email",
        PHONE => "phone",
        _ => "address",
    };
    let items = card.details.iter().filter(|d| d.kind == kind);
    let said = items.map(|d| match &d.parts {
        Some(parts) => parts["street"].as_str().unwrap_or("").to_string(),
        None => d.value.clone(),
    });
    said.collect::<Vec<_>>().join(" and ")
}

fn field_in_pm(store: &TestStore, person: i64, field: usize) -> String {
    let sql = [
        "SELECT notes FROM people WHERE id = ?1",
        "SELECT value FROM person_details WHERE kind = 'email' AND person_id = ?1",
        "SELECT COALESCE(given_name, '') FROM people WHERE id = ?1",
        "SELECT value FROM person_details WHERE kind = 'phone' AND person_id = ?1",
        "SELECT COALESCE(parts ->> 'street', value) FROM person_details \
          WHERE kind = 'address' AND person_id = ?1",
    ][field];
    store.read(|c| {
        let mut stmt = c.prepare(sql).unwrap();
        let rows = stmt.query_map([person], |r| r.get::<_, String>(0)).unwrap();
        rows.map(|r| r.unwrap()).collect::<Vec<_>>().join(" and ")
    })
}

/// What PM last agreed with Apple about a person: what the card said, and its version.
fn agreed(store: &TestStore, person: i64) -> Option<(Snap, Option<String>)> {
    let sql =
        "SELECT snapshot, etag FROM person_sources WHERE person_id = ?1 AND state <> 'ignored'";
    let row: Option<(Option<String>, Option<String>)> = store.read(|c| {
        let row = c.query_row(sql, [person], |r| Ok((r.get(0)?, r.get(1)?)));
        row.optional().unwrap()
    });
    let (snapshot, etag) = row?;
    let version = people::deletes::agreed_version(etag.as_deref(), snapshot.as_deref());
    Some((Snap::parse(snapshot.as_deref()?)?, version))
}

/// Someone's link that is no tombstone, and its state.
fn link_of(store: &TestStore, person: i64) -> Option<(i64, String)> {
    store.read(|c| {
        c.query_row(
            "SELECT id, state FROM person_sources WHERE person_id = ?1 AND state <> 'ignored'",
            [person],
            |r| Ok((r.get(0)?, r.get(1)?)),
        )
        .optional()
        .unwrap()
    })
}

/// Someone is given a value in PM: as the page saves one, but for the note and the email, which are written
/// as they are.
fn say_in_pm(store: &TestStore, person: i64, field: usize, value: &str) {
    if field == NOTE {
        return note(store, person, value);
    }
    if field == MAIL {
        return in_tx(store, |tx| {
            let watch = people::outbox::Watch::begin(tx, &[person]).unwrap();
            let sql = "UPDATE person_details SET value = ?2, value_key = ?2 \
                        WHERE kind = 'email' AND person_id = ?1";
            tx.execute(sql, params![person, value]).unwrap();
            watch.finish(tx).unwrap();
        });
    }
    let was = field_in_pm(store, person, field);
    save(store, person, |d| {
        let kind = if field == PHONE { "phone" } else { "address" };
        let detail = d.details.iter_mut().find(|d| d.kind == kind);
        match field {
            NAME => d.given_name = value.into(),
            PHONE => detail.expect("everyone has one").value = value.into(),
            _ => {
                // The page holds an address as one text, and drops its parts once that is touched.
                let address = detail.expect("everyone has one");
                address.value = address.value.replacen(&was, value, 1);
                address.parts = None;
            }
        }
    });
}

impl Tale {
    fn known(&self, store: &TestStore, i: usize) -> Option<Snap> {
        Some(agreed(store, self.cast[i].pm?)?.0)
    }

    /// Whether this field of the card holds a value of PM's that PM doesn't know arrived.
    fn unheard(&self, store: &TestStore, i: usize, field: usize, there: &str) -> bool {
        let known = self.known(store, i).map(|s| field_of_copy(&s.card, field));
        self.typed.iter().any(|t| t == there) && known.as_deref() != Some(there)
    }

    /// Whether PM has sent this field and can't know whether it arrived.
    fn is_out(&self, store: &TestStore, i: usize, field: usize) -> bool {
        self.known(store, i).is_some_and(|s| {
            let sent = s.sent.as_ref().map(|sent| field_of_copy(sent, field));
            sent.is_some_and(|sent| sent != field_of_copy(&s.card, field))
        })
    }

    /// A value nobody has used, as `field` holds one.
    fn value(&mut self, field: usize) -> String {
        self.said += 1;
        let n = self.said;
        match field {
            NOTE => format!("v{n}"),
            MAIL => format!("v{n}@example.org"),
            NAME => format!("Given{n}"),
            PHONE => format!("+44 7700 9{n:05}"),
            _ => format!("{n} Example Road"),
        }
    }

    /// Something the field said once and doesn't now, unless the user is being asked about them: an answer is
    /// what settles that.
    fn earlier(&self, store: &TestStore, i: usize, field: usize) -> Option<String> {
        let person = self.cast[i].pm?;
        let asked: bool = store.read(|c| {
            let sql = "SELECT EXISTS(SELECT 1 FROM person_sources \
                        WHERE person_id = ?1 AND conflicts IS NOT NULL)";
            c.query_row(sql, [person], |r| r.get(0)).unwrap()
        });
        let now = field_in_pm(store, person, field);
        let mut said = self.cast[i].said[field].iter().rev();
        said.find(|v| **v != now && !asked).cloned()
    }

    /// What the card says, or said before it lost its name or was deleted.
    fn card_text(&self, book: &Book, i: usize) -> Option<String> {
        let who = &self.cast[i];
        let there = book.cards.get(&path_of(&who.card)).map(|c| c.data.clone());
        let thrown = who.thrown.as_ref().map(|(text, _)| text.clone());
        who.named.clone().or(there).or(thrown)
    }

    /// Someone is deleted in PM, with their contact to go too if they have one PM may send for (`tick`).
    /// Says whether it is to go.
    fn trash(&mut self, store: &TestStore, i: usize, tick: bool) -> bool {
        let who = &mut self.cast[i];
        let Some(person) = who.pm.filter(|_| who.at == Where::Both && !who.trashed) else {
            return false;
        };
        let sending =
            store.read(|c| super::super::super::outbound::sending_now(c, ACCOUNT, None).unwrap());
        let link = link_of(store, person).filter(|(_, state)| state == "linked" && sending);
        let ticked: Vec<i64> = link
            .filter(|_| tick)
            .map(|(id, _)| id)
            .into_iter()
            .collect();
        if !ticked.is_empty() {
            let version = agreed(store, person).and_then(|(_, version)| version);
            self.may_go
                .insert(path_of(&who.card), version.into_iter().collect());
            who.at = Where::Going;
        }
        who.trashed = true;
        trace(|| format!("{} goes to Trash, {:?}", who.card, who.at));
        store.read(|c| people::trash_people(c, &[person], &ticked).unwrap());
        !ticked.is_empty()
    }

    /// Someone is brought back from Trash.
    fn restore(&mut self, store: &TestStore, i: usize) {
        let who = &mut self.cast[i];
        let Some(person) = who.pm.filter(|_| who.trashed) else {
            return;
        };
        store.read(|c| people::restore_people(c, &[person]).unwrap());
        who.trashed = false;
        who.at = match link_of(store, person) {
            None => Where::PmOnly,
            Some((_, state)) if state == "local_only" => Where::Apart,
            Some(_) => Where::Both,
        };
        trace(|| format!("{} is back, {:?}", who.card, who.at));
        self.may_go.remove(&path_of(&who.card));
    }

    fn values(
        &self,
        book: &Book,
        store: &TestStore,
        i: usize,
        field: usize,
    ) -> Option<(String, String)> {
        let who = &self.cast[i];
        let card = book.cards.get(&path_of(&who.card))?;
        if who.named.is_some() {
            return None;
        }
        let there = field_of_card(&card.data, field);
        Some((field_in_pm(store, who.pm?, field), there))
    }

    /// Either side gives a field a new value, or PM one it had before (`back`). If the other has given it one
    /// this side hasn't seen, there is no telling which should stand.
    fn change(
        &mut self,
        book: &mut Book,
        store: &TestStore,
        i: usize,
        field: usize,
        (in_pm, back): (bool, bool),
    ) {
        let there = self.card_text(book, i).map(|c| field_of_card(&c, field));
        if !in_pm && field != NOTE && there.as_deref() == Some("") {
            // Somebody new whose card has only their name yet: there is no line of it to change.
            return;
        }
        let known = self.known(store, i).map(|s| field_of_copy(&s.card, field));
        // (Nobody types what is only at Apple yet.)
        let earlier = (in_pm && back).then(|| self.earlier(store, i, field));
        let earlier = earlier.flatten();
        let earlier = earlier.filter(|v| there.as_ref() != Some(v) || known.as_ref() == Some(v));
        let value = earlier.unwrap_or_else(|| self.value(field));
        let here = self.cast[i].pm.map(|p| field_in_pm(store, p, field));
        let same = here.is_none() || there.is_none() || here == there;
        let there = there.unwrap_or_default();
        let out = self.is_out(store, i, field);
        let lost = !in_pm && here.is_some() && (out || self.unheard(store, i, field, &there));
        let who = &mut self.cast[i];
        let path = path_of(&who.card);
        let mut told = Told {
            real: value.clone(),
            torn: who.told[field].torn || (!same && who.told[field].by == Some(!in_pm)),
            lost: who.told[field].lost || lost,
            by: Some(in_pm),
        };
        if in_pm {
            let Some(person) = who.pm.filter(|_| !who.trashed) else {
                return;
            };
            self.typed.push(value.clone());
            say_in_pm(store, person, field, &value);
            if who.unmet[field] {
                told = Told::unmet(&value, &there, true);
            } else if value == there {
                (told.torn, told.lost) = (false, false);
            } else if known.as_ref() == Some(&value) && !out {
                // PM says what the two last agreed on, so it has nothing to say: Apple's stands.
                told = Told {
                    real: there,
                    by: Some(false),
                    ..Told::default()
                };
            }
        } else {
            let card = book.cards.get(&path).map(|c| c.data.clone());
            let Some(card) = card.filter(|_| who.named.is_none()) else {
                return;
            };
            book.set(&path, &card_saying(&card, field, &value));
            who.moved = true;
            if who.unmet[field] {
                told = Told::unmet(&here.unwrap_or_default(), &value, false);
            }
        }
        who.said[field].push(value);
        trace(|| format!("{path} in PM ({in_pm}), {field}: {told:?}"));
        who.told[field] = told;
    }

    /// A write arrives. Whatever PM sends must be something typed in PM, on the lines it is about; and a
    /// card goes only at a version the user agreed to, and one that can be read. `just_now`: they were
    /// deleted in PM as this very write arrived.
    fn check(&mut self, book: &Book, store: &TestStore, seen: &Seen, just_now: bool) {
        let (seed, path) = (self.seed, seen.path());
        let card = book.cards.get(&path);
        let text = seen.body.as_deref().or(card.map(|c| &*c.data));
        if text.is_some_and(card_map::is_group_card) {
            return self.check_list(book, store, seen);
        }
        self.renamed(store, seen);
        let who = self.cast.iter().find(|w| path_of(&w.card) == path);
        let who = who.unwrap_or_else(|| panic!("seed {seed}: {path} is nobody's"));
        let at = who.at;
        if seen.method == "DELETE" {
            assert!(at == Where::Going, "seed {seed}: {path} deleted, {at:?}");
            assert!(who.named.is_none(), "seed {seed}: {path} deleted unread");
            let version = card.map(|c| c.etag.clone());
            let agreed = self.may_go.get(&path).cloned().unwrap_or_default();
            assert!(
                version.is_none_or(|v| agreed.contains(&v)),
                "seed {seed}: {path} deleted at a version nobody agreed to"
            );
            return;
        }
        assert!(
            at == Where::Both || just_now,
            "seed {seed}: {path} written, {at:?}"
        );
        let new = seen.body.as_deref().unwrap();
        let over = seen.header("if-match");
        if over.is_none() && card.is_none() {
            let i = self.cast.iter().position(|w| path_of(&w.card) == path);
            return self.made_anew(store, i.unwrap());
        }
        let Some(card) = card.filter(|c| over == Some(&c.etag)) else {
            return;
        };
        assert!(
            who.named.is_none(),
            "seed {seed}: {path} written over unread"
        );
        let lines = |text: &str, mine: bool| -> Vec<String> {
            let lines = text.split("\r\n");
            let lines = lines.filter(|l| field_of_line(l).is_some() == mine);
            lines.map(str::to_string).collect()
        };
        assert!(
            lines(new, false) == lines(&card.data, false),
            "seed {seed}: {path}, a line that isn't PM's"
        );
        let old = lines(&card.data, true);
        // (Of somebody new whose card Apple turned away, the name went first and this is the rest.)
        let named = |l: &String| l.starts_with("N:") || l.starts_with("FN:");
        let rest = path.contains(&who.card) && old.iter().all(named);
        for line in lines(new, true).iter().filter(|l| !old.contains(l)) {
            let value = said_by(line);
            let typed = self.typed.contains(&value);
            assert!(typed || rest, "seed {seed}: PM sent {line}");
        }
    }

    /// A card goes where none of theirs is, so what PM says is what there is. (One made without PM hearing,
    /// and deleted at Apple while they were switched off, is made again: switching them on asks for it.)
    fn made_anew(&mut self, store: &TestStore, i: usize) {
        let who = &mut self.cast[i];
        let person = who.pm.unwrap();
        (who.odd, who.unmet) = (0, [false; FIELDS]);
        for (field, told) in who.told.iter_mut().enumerate() {
            *told = Told {
                real: field_in_pm(store, person, field),
                by: Some(true),
                ..Told::default()
            };
        }
    }

    /// A card is made under an id someone goes by only now: they were merged into another since the story
    /// last gave them a card, and no send of it is out by the old name.
    fn renamed(&mut self, store: &TestStore, seen: &Seen) {
        let path = seen.path();
        if seen.header("if-none-match").is_none()
            || self.cast.iter().any(|w| path_of(&w.card) == path)
        {
            return;
        }
        for who in &mut self.cast {
            let Some(person) = who.pm.filter(|_| who.at == Where::Both) else {
                continue;
            };
            let uid: String = store.read(|c| {
                let sql = "SELECT uid FROM people WHERE id = ?1";
                c.query_row(sql, [person], |r| r.get(0)).unwrap()
            });
            if path_of(&uid) == path {
                who.card = uid;
            }
        }
    }
}

struct Story {
    r: Rng,
    env: Env,
    apple: Apple,
    tale: Arc<Mutex<Tale>>,
}

impl Story {
    /// Watch every write, and let something happen as one request arrives: the network goes, Apple has had
    /// enough of PM for now, either side changes something, or the user turns sending off, renames or
    /// deletes a label, deletes someone with their contact, or thinks better of it.
    /// (`calm`: only watch.)
    fn watch(&mut self, calm: bool) {
        let mut at = usize::MAX;
        if !calm && self.r.below(2) == 0 {
            at = self.r.below(12);
        }
        let (what, i, field) = (self.r.below(16), self.r.below(64), self.r.below(FIELDS));
        let (l, back) = (self.r.below(64), self.r.below(4) == 0);
        let (tale, store) = (self.tale.clone(), self.env.store.clone());
        // The requests so far, and whether sending was turned off at one of them.
        let so_far = Mutex::new((0, false));
        self.apple.when(move |book, seen| {
            let mut tale = tale.lock().unwrap();
            let mut so_far = so_far.lock().unwrap();
            let (asked, off) = *so_far;
            let writes = matches!(seen.method, "PUT" | "DELETE");
            assert!(
                !(writes && off),
                "seed {}: sent, with sending off",
                tale.seed
            );
            let mut just_now = false;
            // Not as a delete arrives: iCloud deletes whatever is there, so nothing PM does can save a
            // change made between its read and that moment.
            if asked == at && seen.method != "DELETE" {
                let i = i % tale.cast.len();
                // Whose card the request is about, half the time.
                let mut cast = tale.cast.iter();
                let theirs = cast.position(|w| path_of(&w.card) == seen.path());
                let i = theirs.filter(|_| l % 2 == 0).unwrap_or(i);
                trace(|| format!("as {} {} arrives", seen.method, seen.path()));
                match what {
                    0 => book.offline = true,
                    1..=3 => tale.change(book, &store, i, field, (true, back)),
                    4 => tale.change(book, &store, i, field, (false, false)),
                    5 | 6 => tale.flip(book, &store, l, i, what == 5),
                    7 => book.busy = Some("1"),
                    8 => {
                        let off = Some(Choice::Paused);
                        store.read(|c| {
                            contacts_accounts::set_writing_choice_for(c, ACCOUNT, off).unwrap();
                        });
                        so_far.1 = true;
                    }
                    9 | 10 => {
                        just_now = tale.trash(&store, i, true) && theirs == Some(i);
                        if just_now && seen.method == "PUT" {
                            // PM's own write, which is on its way, is no change to ask about.
                            let path = path_of(&tale.cast[i].card);
                            let next = format!("\"e{}\"", book.version + 1);
                            tale.may_go.entry(path).or_default().push(next);
                        } else if just_now {
                            // Nor is one whose answer was lost, which PM is reading the card to look for.
                            let path = seen.path();
                            let card = book.cards.get(&path);
                            let sent = tale.last_put.as_ref().filter(|(at, _)| *at == path);
                            let landed = card.filter(|c| sent.is_some_and(|(_, t)| *t == c.data));
                            if let Some(card) = landed {
                                trace(|| format!("PM's own write is {}", card.etag));
                                let version = card.etag.clone();
                                tale.may_go.entry(path).or_default().push(version);
                            }
                        }
                    }
                    11 => tale.restore(&store, i),
                    // (Below, once what is on its way has been looked at.)
                    _ => {}
                }
            }
            so_far.0 += 1;
            tale.off_just_now = so_far.1 && !off;
            if writes {
                tale.check(book, &store, seen, just_now);
                let said = |text: &String| (seen.path(), text.clone());
                tale.last_put = seen.body.as_ref().map(said);
            }
            if asked == at && what > 11 && seen.method != "DELETE" {
                // A label is renamed, or deleted, in PM.
                tale.club_mid_pass(book, &store, l, [2, 4][what % 2], seen);
            }
        });
    }

    async fn pass(&mut self, full: bool) -> End {
        self.watch(false);
        // Links more than half an hour old: a newer one is not taken for gone by a full listing.
        age_links(&self.env);
        let may_be_back = || {
            let mut tale = self.tale.lock().unwrap();
            tale.lists_may_be_back(&self.env.store);
        };
        may_be_back();
        let end = noted_pass(&self.env, &self.apple, full).await;
        self.apple
            .with(|b| (b.meanwhile, b.offline, b.busy) = (None, false, None));
        self.env.store.switch_back();
        may_be_back();
        trace(|| format!("a pass: {:?}", end.stop));
        self.look();
        end
    }

    /// What must hold whenever nothing is running: the lines PM has no word for are as Apple last had them,
    /// and nothing anyone wrote has been lost without a word.
    fn look(&mut self) {
        let mut tale = self.tale.lock().unwrap();
        let store = &self.env.store;
        self.apple.with(|book| {
            for i in 0..tale.cast.len() {
                let path = path_of(&tale.cast[i].card);
                if tale.cast[i].pm.is_none() && !tale.cast[i].forgotten {
                    let found = self.env.names(&format!(
                        "SELECT CAST(person_id AS TEXT) FROM person_sources WHERE external_id = '{path}'"
                    ));
                    tale.cast[i].pm = found.first().map(|id| id.parse().unwrap());
                }
                let link = tale.cast[i].pm.and_then(|p| link_of(store, p));
                if let Some((id, _)) = link.filter(|(_, state)| state == "linked") {
                    // (Linked to a card PM hasn't merged yet, they have yet to meet.)
                    if tale.known(store, i).is_some_and(|known| known.at.is_none()) {
                        tale.cast[i].unmet = [false; FIELDS];
                    }
                    // Merged before they were ever sent, they were sent by the id they had by then.
                    let sql = format!("SELECT external_id FROM person_sources WHERE id = {id}");
                    let at = self.env.names(&sql).remove(0);
                    if at != path && !book.cards.contains_key(&path) {
                        let name = at.strip_prefix(BOOK).unwrap().strip_suffix(".vcf");
                        tale.cast[i].card = name.unwrap().to_string();
                    }
                }
                let path = path_of(&tale.cast[i].card);
                let what = format!("seed {}: {path}", tale.seed);
                if let Some(card) = book.cards.get(&path) {
                    let odd = tale.cast[i].odd;
                    let kept = odd == 0 || card.data.contains(&odd_line(odd));
                    assert!(kept, "{what} lost a line");
                }
                for field in 0..FIELDS {
                    let Some((here, there)) = tale.values(book, store, i, field) else {
                        continue;
                    };
                    tale.cast[i].moved |= tale.unheard(store, i, field, &there);
                    if here != there || tale.cast[i].at != Where::Both {
                        continue;
                    }
                    let told = &mut tale.cast[i].told[field];
                    let chose = told.torn || told.lost;
                    assert!(!chose, "{what}: a choice made for the user, {told:?}");
                    assert_eq!(here, told.real, "{what}: another value");
                    told.by = None;
                }
                let known = tale.cast[i].pm.and_then(|p| agreed(store, p)?.1);
                let now = book.cards.get(&path).map(|c| &c.etag);
                // (Of someone deleted for good there is no telling here what PM knows.)
                tale.cast[i].moved &= known.is_none() || known.as_ref() != now;
            }
            tale.look_at_clubs(book, store);
        });
    }

    /// Answer every open question one way or the other, as long as there is a reason for each.
    fn answer(&mut self) {
        for open in self.env.questions() {
            let coin = self.r.below(2) == 0;
            let mut tale = self.tale.lock().unwrap();
            let seed = tale.seed;
            let source = match &open {
                ChangeItem::Conflicts { source_id, .. }
                | ChangeItem::Deleted { source_id, .. }
                | ChangeItem::DeleteChanged { source_id, .. } => *source_id,
                _ => {
                    tale.answer_club(&self.env, open, coin);
                    continue;
                }
            };
            // By their card: of someone deleted for good that is all there is.
            let sql = format!("SELECT external_id FROM person_sources WHERE id = {source}");
            let path = self.env.names(&sql).remove(0);
            let mut cast = tale.cast.iter();
            let i = cast.position(|w| path_of(&w.card) == path).unwrap();
            trace(|| format!("a question about {}, answered {coin}", tale.cast[i].card));
            match open {
                ChangeItem::Conflicts {
                    source_id,
                    conflicts,
                    ..
                } => {
                    for c in conflicts {
                        if c.field == people::unreadable::FIELD {
                            let why = tale.cast[i].unnamed;
                            assert!(why, "seed {seed}: PM could read it");
                            let which = ConflictRef {
                                field: c.field,
                                item_key: None,
                                attribute: None,
                            };
                            self.env.tx(|tx| {
                                let seen = ConflictAnswer::KeepPm;
                                answers::answer_conflict(tx, source_id, &which, seen).unwrap();
                            });
                            continue;
                        }
                        let words = ["notes", "email", "given_name", "phone", "address"];
                        let field = words.iter().position(|w| *w == c.field);
                        let field = field.unwrap_or_else(|| panic!("seed {seed}: {}", c.field));
                        let who = &tale.cast[i];
                        let (pm, theirs) = (&c.pm, &c.google);
                        trace(|| format!("{}: {pm} here, {theirs} there", c.field));
                        let why = who.told[field].torn || who.told[field].lost || tale.fickle;
                        assert!(why, "seed {seed}: asked about {} for nothing", c.field);
                        assert!(!c.unwritable, "seed {seed}: PM could write it");
                        let asked = c.google.as_str().or(c.google["parts"]["street"].as_str());
                        let asked = asked.or(c.google["value"].as_str());
                        let asked = asked.unwrap_or("").to_string();
                        let which = ConflictRef {
                            field: c.field,
                            item_key: c.item_key,
                            attribute: c.attribute,
                        };
                        let how = if coin {
                            ConflictAnswer::KeepPm
                        } else {
                            ConflictAnswer::UseGoogle
                        };
                        let store = &self.env.store;
                        in_tx(store, |tx| {
                            answers::answer_conflict(tx, source_id, &which, how).unwrap();
                        });
                        // (What the card said last, if it has lost its name since it was asked about.)
                        let there = self.apple.with(|b| tale.card_text(b, i));
                        if let Some(there) = there.map(|card| field_of_card(&card, field)) {
                            let here = field_in_pm(store, tale.cast[i].pm.unwrap(), field);
                            tale.cast[i].told[field] = Told {
                                // PM's words against a value given there since is another question.
                                torn: coin && there != asked,
                                lost: false,
                                real: if coin { here } else { there },
                                by: Some(coin),
                            };
                        }
                    }
                }
                ChangeItem::Deleted { source_id, .. } => {
                    if self.apple.has(&tale.cast[i].card) {
                        // Put back since: the next pass finds it so.
                        assert!(tale.cast[i].back, "seed {seed}: not gone");
                        continue;
                    }
                    let how = if coin {
                        DeletedAnswer::AddBack
                    } else {
                        DeletedAnswer::KeepInPmOnly
                    };
                    self.env
                        .tx(|tx| answers::answer_deleted(tx, source_id, how).unwrap());
                    if coin {
                        self.sent_anew(&mut tale, i);
                        tale.unsure_of(i);
                    } else {
                        tale.cast[i].at = Where::PmOnly;
                    }
                }
                ChangeItem::DeleteChanged {
                    source_id,
                    unreadable,
                    ..
                } => {
                    let moved = tale.cast[i].moved;
                    assert!(moved, "seed {seed}: asked about a delete for nothing");
                    // What PM can't read can only be kept.
                    let coin = coin && !unreadable;
                    let version = self.env.names(&format!(
                        "SELECT q.value ->> 'google' FROM person_sources s, json_each(s.conflicts) q \
                          WHERE s.id = {source_id} AND q.value ->> 'field' = 'delete'"
                    ));
                    let how = if coin {
                        tale.cast[i].at = Where::Going;
                        let path = path_of(&tale.cast[i].card);
                        tale.may_go.entry(path).or_default().extend(version);
                        ChangedDeleteAnswer::DeleteAnyway
                    } else {
                        // Switched off, and theirs still, for as long as there is anybody.
                        let gone = tale.cast[i].forgotten;
                        tale.cast[i].at = if gone { Where::Out } else { Where::Apart };
                        ChangedDeleteAnswer::KeepThere
                    };
                    self.env
                        .tx(|tx| answers::answer_changed_delete(tx, source_id, how).unwrap());
                }
                _ => unreachable!(),
            }
        }
    }

    /// Someone in PM alone is to have a card, under their own id, saying what PM does.
    fn sent_anew(&self, tale: &mut Tale, i: usize) {
        let person = tale.cast[i].pm.unwrap();
        let sql = format!("SELECT uid FROM people WHERE id = {person}");
        let who = &mut tale.cast[i];
        let was = std::mem::replace(&mut who.card, self.env.names(&sql).remove(0));
        if was != who.card {
            // Another card is another story.
            (who.thrown, who.back) = (None, false);
        }
        who.at = Where::Both;
        let card = self.apple.with(|b| {
            let there = b.cards.get(&path_of(&who.card));
            there.map(|c| c.data.clone())
        });
        if card.is_none() {
            who.odd = 0;
        }
        for field in 0..FIELDS {
            let here = field_in_pm(&self.env.store, person, field);
            let there = card.as_deref().map(|c| field_of_card(c, field));
            who.unmet[field] = there.is_some();
            who.told[field] = Told::unmet(&here, &there.unwrap_or_default(), true);
        }
    }

    /// Half the time, nobody is to hear what becomes of someone's create for a while: whether it arrives or
    /// not, its answer doesn't, nor does any about the card.
    fn unheard_maybe(&mut self, tale: &Tale, i: usize) {
        if self.r.below(2) == 0 {
            let fate = [Fate::Lost, Fate::Dropped][self.r.below(2)];
            self.apple.with(|b| {
                b.fates.push_front(fate);
                b.silent = vec![format!("/{}.vcf", tale.cast[i].card)];
            });
        }
    }

    fn switch(&self, tale: &mut Tale, i: usize, on: bool) {
        let person = tale.cast[i].pm.unwrap();
        tale.said += 1;
        self.env.tx(|tx| {
            // By their record, or by adding them again.
            if on && tale.said.is_multiple_of(2) {
                assert_eq!(answers::add_people(tx, &[person], ACCOUNT).unwrap(), 1);
            } else {
                answers::switch_person(tx, person, ACCOUNT, on, false).unwrap();
            }
        });
        // (A create that never went is simply dropped.)
        let link = link_of(&self.env.store, person);
        tale.cast[i].at = match link {
            None => Where::PmOnly,
            Some(_) if on => Where::Both,
            Some(_) => Where::Apart,
        };
    }

    fn act(&mut self) {
        match self.r.below(12) {
            0..=4 => return self.act_on_clubs(),
            5 => {
                let mode = [ListsMode::Off, ListsMode::Once, ListsMode::Keep][self.r.below(3)];
                return self.choose_lists(mode);
            }
            _ => {}
        }
        let i = {
            let tale = self.tale.lock().unwrap();
            // Often the newest of them, so that things come together while their create is out.
            match self.r.below(4) {
                0 => tale.cast.len() - 1,
                _ => self.r.below(tale.cast.len()),
            }
        };
        let (field, coin) = (self.r.below(FIELDS), self.r.below(2));
        let tale = self.tale.clone();
        let mut tale = tale.lock().unwrap();
        let store = self.env.store.clone();
        let (at, pm, trashed) = (tale.cast[i].at, tale.cast[i].pm, tale.cast[i].trashed);
        let name = tale.cast[i].card.clone();
        let link = pm.and_then(|p| link_of(&store, p));
        let what = self.r.below(30);
        trace(|| format!("{what}.{field}.{coin} for {name}: {at:?}, trashed {trashed}, {link:?}"));
        match what {
            0..=3 => {
                let how = (true, what == 0);
                self.apple.with(|b| tale.change(b, &store, i, field, how));
            }
            4..=6 => {
                let how = (false, false);
                self.apple.with(|b| tale.change(b, &store, i, field, how));
            }
            7 if self.apple.has(&name) && tale.cast[i].named.is_none() => {
                tale.said += 1;
                let odd = tale.said;
                let was = tale.cast[i].odd;
                let card = self.apple.text(&name);
                let new = match was {
                    0 => card.replace("END:VCARD", &format!("{}END:VCARD", odd_line(odd))),
                    was => card.replace(&odd_line(was), &odd_line(odd)),
                };
                (tale.cast[i].odd, tale.cast[i].moved) = (odd, true);
                self.apple.put(&name, &new);
            }
            // Nothing of a star is iCloud's to know.
            8 => {
                if let Some(person) = pm {
                    let on = self.r.below(2) == 0;
                    store.read(|c| people::star_people(c, &[person], on).unwrap());
                }
            }
            9 if self.apple.has(&name) && tale.cast[i].named.is_none() => {
                let who = &mut tale.cast[i];
                who.thrown = Some((self.apple.text(&name), who.odd));
                self.apple.remove(&name);
            }
            // Deleted in PM: their contact to go too, or not.
            10 | 11 => {
                tale.trash(&store, i, coin == 0);
            }
            12 => tale.restore(&store, i),
            13 if tale.cast.len() < 9 => {
                let values: Vec<String> = (0..FIELDS).map(|f| tale.value(f)).collect();
                let detail = |field: usize, kind: &str| people::DetailDraft {
                    kind: kind.into(),
                    label: "home".into(),
                    value: values[field].clone(),
                    ..Default::default()
                };
                let address = json!({ "street": values[STREET], "city": "Leeds",
                                      "postal_code": "LS1 4AB", "country": "UK" });
                let draft = PersonDraft {
                    given_name: values[NAME].clone(),
                    family_name: "Example".into(),
                    details: vec![
                        detail(MAIL, "email"),
                        detail(PHONE, "phone"),
                        people::DetailDraft {
                            parts: Some(address),
                            ..detail(STREET, "address")
                        },
                    ],
                    ..Default::default()
                };
                let new = store.read(|c| people::create_person(c, &draft).unwrap());
                tale.typed.extend(values);
                self.env.add(new);
                tale.cast.push(someone(String::new(), Some(new)));
                let last = tale.cast.len() - 1;
                self.sent_anew(&mut tale, last);
                self.unheard_maybe(&tale, last);
            }
            14 if at == Where::PmOnly && !trashed => {
                self.env.add(pm.unwrap());
                self.sent_anew(&mut tale, i);
                tale.unsure_of(i);
                self.unheard_maybe(&tale, i);
            }
            15 => self.apple.with(|b| {
                b.broken = vec![format!("/{name}.vcf")];
                b.broken_status = [None, Some(503)][coin];
            }),
            16 => self.apple.with(|b| b.silent = vec![format!("/{name}.vcf")]),
            17 => {
                let mut fates = vec![Fate::Lost, Fate::Dropped, Fate::DoneBut(500)];
                fates.extend([403, 404, 409, 412, 423, 429, 500].map(Fate::Refused));
                let next = self.r.below(3);
                let fate = fates[self.r.below(fates.len())];
                tale.fickle |= matches!(fate, Fate::Refused(404 | 409 | 412));
                self.apple.with(|b| {
                    b.fates.extend(vec![fate; next]);
                });
            }
            18 => {
                let choice = [Some(Choice::On), Some(Choice::Paused)][coin];
                self.env.choose_sending(choice);
            }
            // Switched off, and on again: what changed on either side meanwhile is still to be settled, and so
            // is what became of a create nobody has heard about.
            19 | 28 | 29 if !trashed => {
                let on = at == Where::Apart;
                let live = link.is_some_and(|(_, state)| state != "gone");
                if on || at == Where::Both && live {
                    self.switch(&mut tale, i, on);
                }
            }
            20 => {
                let since = (coin == 0).then(|| "2026-12-18T10:00:00Z".to_string());
                store.read(|c| contacts_accounts::set_paused_for(c, ACCOUNT, since).unwrap());
                self.apple.with(|b| {
                    b.broken.clear();
                    b.silent.clear();
                    b.token_refusal = [None, Some(403)][coin];
                });
            }
            21 | 22 => self.put_back(&mut tale, i, link),
            23 | 24 if trashed => {
                store.read(|c| people::delete_people_now(c, &[pm.unwrap()]).unwrap());
                let who = &mut tale.cast[i];
                (who.pm, who.forgotten, who.trashed) = (None, true, false);
                if at != Where::Going {
                    who.at = Where::Out;
                }
            }
            // Merged into someone PM has just met, whose id they go by from now on.
            25 if pm.is_some() && !trashed => {
                let new = store.read(|c| {
                    let draft = PersonDraft {
                        given_name: "Blank".into(),
                        ..Default::default()
                    };
                    let new = people::create_person(c, &draft).unwrap();
                    let choices = people::merge::MergeChoices {
                        name: Some(people::merge::Side::Folded),
                        ..Default::default()
                    };
                    people::merge::merge_people(c, new, pm.unwrap(), &choices).unwrap();
                    new
                });
                tale.cast[i].pm = Some(new);
            }
            // Someone's card loses its name: they may be about to be deleted, or edited.
            26 if matches!(at, Where::Going | Where::Both | Where::Apart)
                && self.apple.has(&name)
                && tale.cast[i].named.is_none()
                && pm.is_some() =>
            {
                tale.cast[i].unnamed = true;
                let card = self.apple.text(&name);
                let lines = card.split_inclusive("\r\n");
                let unnamed = |l: &&str| !matches!(field_of_line(l), Some(NAME | MAIL | PHONE));
                self.apple
                    .put(&name, &lines.filter(unnamed).collect::<String>());
                (tale.cast[i].named, tale.cast[i].moved) = (Some(card), true);
            }
            // Remove…, with the links kept, and linked again.
            27 => store.read(|c| {
                contacts_accounts::remove_source_for(c, ACCOUNT).unwrap();
                contacts_accounts::set_paused_for(c, ACCOUNT, None).unwrap();
                contacts_accounts::set_lists_for(c, ACCOUNT, None).unwrap();
                contacts_accounts::set_writing_choice_for(c, ACCOUNT, None).unwrap();
                contacts_accounts::upsert_source_for(c, ACCOUNT).unwrap();
                contacts_accounts::set_sync_mode_for(c, ACCOUNT, Some(SyncMode::Live)).unwrap();
            }),
            _ => {}
        }
    }

    /// Somebody's card that was deleted at Apple is put back as it was. What that makes of what the two sides
    /// have said since depends on how far PM is with it.
    fn put_back(&self, tale: &mut Tale, i: usize, link: Option<(i64, String)>) {
        let (name, at) = (tale.cast[i].card.clone(), tale.cast[i].at);
        let thrown = tale.cast[i].thrown.clone();
        // (One PM never met leaves nothing to come back to.)
        let Some((text, odd)) = thrown.filter(|_| tale.cast[i].pm.is_some()) else {
            return;
        };
        // A create nobody has heard about, whether they are switched off by now or not.
        let waits = link.is_some_and(|(id, _)| {
            let sql = format!("SELECT external_id IS NULL FROM person_sources WHERE id = {id}");
            self.env.n(&sql) == 1
        });
        let ours = tale.cast[i].pm.is_some_and(|person| {
            let sql = format!("SELECT uid FROM people WHERE id = {person}");
            self.env.names(&sql)[0] == name
        });
        let may = match at {
            Where::Both if waits => ours,
            Where::Both | Where::Apart => true,
            Where::PmOnly => ours,
            Where::Going | Where::Out => false,
        };
        if self.apple.has(&name) || !may {
            return;
        }
        self.apple.put(&name, &text);
        let store = &self.env.store;
        let noted = tale.known(store, i).filter(|_| waits);
        // The first card PM ever made them is the one it takes this for, whatever came of that since.
        let first = |s: &Snap| s.sent.is_none() && s.card.ident.is_some();
        let waits = waits && !noted.as_ref().is_some_and(first);
        let sent = noted.map(|s| s.sent.unwrap_or(s.card));
        let who = &mut tale.cast[i];
        trace(|| format!("{name} is put back"));
        (who.back, who.moved, who.odd) = (true, true, odd);
        for field in (0..FIELDS).filter(|_| waits) {
            // What PM's own create says, if it is out, is no news; anything else the two never agreed on.
            let there = field_of_card(&text, field);
            let ours = sent.as_ref().map(|s| field_of_copy(s, field));
            who.unmet[field] = ours.as_ref() != Some(&there);
            let here = field_in_pm(store, who.pm.unwrap(), field);
            if who.unmet[field] {
                who.told[field] = Told::unmet(&here, &there, true);
            } else {
                who.told[field].torn = false;
            }
        }
    }

    /// Everyone in both who is in Trash (where nobody is asked about them) or switched off is back.
    fn bring_back(&self) {
        let mut tale = self.tale.lock().unwrap();
        for i in 0..tale.cast.len() {
            if tale.cast[i].trashed && matches!(tale.cast[i].at, Where::Both | Where::Apart) {
                tale.restore(&self.env.store, i);
            }
            if tale.cast[i].at == Where::Apart {
                self.switch(&mut tale, i, true);
            }
        }
    }

    /// Everything well again: passes and answers until there is nothing left to do. Then both sides say
    /// the same of everyone, and it is what somebody last made of it.
    async fn settle(&mut self) {
        self.apple.with(|b| {
            b.broken.clear();
            b.silent.clear();
            b.fates.clear();
            b.token_refusal = None;
        });
        self.env.choose_sending(Some(Choice::On));
        self.choose_lists(ListsMode::Keep);
        let store = self.env.store.clone();
        store.read(|c| contacts_accounts::set_paused_for(c, ACCOUNT, None).unwrap());
        // A card PM can't read is nobody's trouble but its own: with all else well, it holds up nothing, and
        // what PM has for it isn't said to be on its way.
        if self
            .tale
            .lock()
            .unwrap()
            .cast
            .iter()
            .any(|w| w.named.is_some())
        {
            self.bring_back();
            for _ in 0..2 {
                age_links(&self.env);
                self.watch(true);
                let end = noted_pass(&self.env, &self.apple, false).await;
                self.look();
                let seed = self.tale.lock().unwrap().seed;
                assert!(
                    end.stop.is_some() || end.report.send_failed == 0,
                    "seed {seed}: held up by a card PM can't read"
                );
            }
        }
        let seed = {
            let mut tale = self.tale.lock().unwrap();
            for i in 0..tale.cast.len() {
                if let Some(card) = tale.cast[i].named.take() {
                    // Still there: PM deletes nothing it can't read.
                    assert!(self.apple.has(&tale.cast[i].card), "a card with no name");
                    self.apple.put(&tale.cast[i].card, &card);
                    tale.cast[i].moved = true;
                }
            }
            trace(|| "everything is well again".into());
            tale.seed
        };
        // Sometimes from everything listed afresh, and sometimes from what changed alone: unless PM gave
        // a card up, which only the first asks for again.
        let without = store.read(|c| given_up(c, ACCOUNT).unwrap());
        let without = without.is_some_and(|w| w.contacts + w.lists > 0);
        let afresh = self.r.below(2) == 0 || without;
        for round in 0.. {
            assert!(round < 12, "seed {seed}: never done");
            self.bring_back();
            age_links(&self.env);
            self.watch(true);
            let end = noted_pass(&self.env, &self.apple, afresh && round == 0).await;
            assert!(end.stop.is_none(), "seed {seed}: stopped");
            self.look();
            let asked = !self.env.questions().is_empty();
            self.answer();
            if !asked && !end.report.changed && round > 1 {
                break;
            }
        }
        self.apple.sent();
        assert!(self.env.pass(&self.apple).await.stop.is_none());
        assert_eq!(self.apple.log().len(), 1, "seed {seed}: quiet");
        assert_eq!(self.env.waiting(), Waiting::default(), "seed {seed}");
        let mut tale = self.tale.lock().unwrap();
        for (i, who) in tale.cast.iter().enumerate() {
            let what = format!("seed {seed}: {} ({:?})", who.card, who.at);
            let there = self.apple.has(&who.card);
            match who.at {
                Where::Both if there => {
                    assert!(who.pm.is_some(), "{what}: never came in");
                    for (field, told) in who.told.iter().enumerate() {
                        let now = self.apple.with(|b| tale.values(b, &store, i, field));
                        let both = (told.real.clone(), told.real.clone());
                        assert_eq!(now, Some(both), "{what}");
                    }
                    let person = who.pm.unwrap();
                    let version = agreed(&store, person).unwrap().1;
                    let now = Some(self.apple.version(&who.card));
                    assert_eq!(version, now, "{what}: another version");
                }
                // Made and deleted at Apple before PM looked; or in Trash, where nobody is asked.
                Where::Both => assert!(who.pm.is_none() || who.trashed, "{what}: gone unasked"),
                Where::Going => assert!(!there, "{what}: still there"),
                Where::PmOnly => assert!(!there || who.back, "{what}: sent unasked"),
                Where::Apart | Where::Out => {}
            }
        }
        let people = self.env.n("SELECT COUNT(*) FROM people");
        let known = tale.cast.iter().filter(|w| w.pm.is_some()).count();
        assert_eq!(people, known as i64, "seed {seed}: nobody twice");
        self.apple.with(|b| {
            let texts = b.cards.values().map(|c| &*c.data);
            let cards = texts.filter(|t| !card_map::is_group_card(t)).count();
            assert!(cards <= tale.cast.len(), "seed {seed}: a card twice");
            tale.fickle = false;
            tale.cast.iter_mut().for_each(|w| w.unnamed = false);
            tale.settle_clubs(b, &store);
        });
    }
}

fn someone(card: String, pm: Option<i64>) -> Someone {
    Someone {
        card,
        pm,
        forgotten: false,
        named: None,
        unnamed: false,
        thrown: None,
        told: Default::default(),
        odd: 0,
        at: Where::Both,
        trashed: false,
        moved: false,
        back: false,
        unmet: Default::default(),
        said: Default::default(),
    }
}

/// A card of the story as a phone makes one: with everything the story changes, but a note.
fn whole_card(uid: &str, values: &[String]) -> String {
    let more = format!(
        "TEL;type=HOME;type=VOICE:{}\r\nADR;type=HOME:;;{};Leeds;;LS1 4AB;UK\r\nUID:",
        values[PHONE], values[STREET]
    );
    person(uid, &values[NAME], &values[MAIL]).replace("UID:", &more)
}

async fn a_story_of_both_sides(seed: u64) {
    let mut tale = Tale {
        seed,
        said: 0,
        cast: Vec::new(),
        typed: Vec::new(),
        may_go: BTreeMap::new(),
        last_put: None,
        clubs: Vec::new(),
        off_just_now: false,
        fickle: false,
    };
    let apple = Apple::default();
    for n in 1..=2 {
        let name = format!("Club {n}");
        apple.put(&format!("l{n}"), &club_card(n, &name));
        tale.clubs.push(Club::new(name));
    }
    for i in 0..4 {
        let mut values: Vec<String> = (0..FIELDS).map(|f| tale.value(f)).collect();
        values[NOTE].clear();
        let mut who = someone(format!("p{i}"), None);
        apple.put(&who.card, &whole_card(&format!("uid-{i}"), &values));
        for (field, value) in values.into_iter().enumerate() {
            who.told[field].real.clone_from(&value);
            who.said[field].push(value);
        }
        tale.cast.push(who);
    }
    let mut story = Story {
        r: Rng(seed.wrapping_mul(0x9E37_79B9_7F4A_7C15) | 1),
        env: env(),
        apple,
        tale: Arc::new(Mutex::new(tale)),
    };
    story.pass(false).await;
    for _ in 0..3 {
        for _ in 0..28 {
            story.act();
            if story.r.below(4) == 0 {
                story.answer();
            }
            if story.r.below(2) == 0 {
                if story.r.below(6) == 0 {
                    let calls = story.r.below(14);
                    story.env.store.switch_after(calls);
                }
                let full = story.r.below(8) == 0;
                story.pass(full).await;
            }
        }
        story.settle().await;
    }
}

/// PM and Apple both change people (their notes, names, emails, numbers and addresses, and PM back to what
/// they were), delete them, bring them back and add new ones, and do the same to labels and who is on them;
/// people are merged, deleted for good and switched off and on; a card loses its name; and all the
/// while answers are lost, writes refused for every reason there is, cards held back, the network and the
/// vault go at any request, sending and the Lists choice are switched, and the account is linked again.
/// All along: PM sends only what was typed in it,
/// on the lines it is about; no card or list goes that the user didn't agree to lose as it was; nobody
/// moves on or off a list that nobody moved; and nobody's change is overwritten without a question. In the
/// end both sides say the same.
#[tokio::test]
async fn whatever_happens_on_both_sides_they_end_up_agreeing_and_nothing_is_sent_unasked() {
    // `PM_SIM_SEEDS=1000 cargo test ...` looks further than the suite's few seconds, and
    // `PM_SIM_SEED=7` at that one alone.
    let of = |name: &str| std::env::var(name).ok().map(|n| n.parse::<u64>().unwrap());
    let seeds = match of("PM_SIM_SEED") {
        Some(one) => one..=one,
        None => 1..=of("PM_SIM_SEEDS").unwrap_or(25),
    };
    for seed in seeds {
        eprintln!("seed {seed}");
        a_story_of_both_sides(seed).await;
    }
}
