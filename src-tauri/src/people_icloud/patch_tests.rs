// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

//! The card editor's tests: cards in the shape Apple's Contacts writes them (invented people,
//! example.org addresses), changed the way a person changes one in PM, and compared line by line.
//! Every change comes out of the real merge, so what is tested is what the sync asks for.

use serde_json::{json, Map, Value};

use super::super::plan::{self, Planned};
use super::*;
use crate::people::fold::clean_multiline;
use crate::people::vcard::{address_parts_edited, address_value};
use crate::people_google::merge::{merge, Apply, Side};

/// A card with a bit of everything Apple writes, most of it nothing PM models.
const APPLE: &[&str] = &[
    "BEGIN:VCARD",
    "VERSION:3.0",
    "PRODID:-//Apple Inc.//iPhone OS 18.1//EN",
    "N:Example;Dee;Ann,Marie;Dr.;",
    "FN:Dr. Dee Ann Marie Example",
    "X-PHONETIC-FIRST-NAME:dee",
    "NICKNAME:Deedee",
    "ORG:Acme\\, Ltd;Research;Kites",
    "TITLE:Kite maker",
    "X-PHONETIC-ORG:ak-mee",
    "EMAIL;type=INTERNET;type=HOME;type=pref:dee@example.org",
    "EMAIL;type=INTERNET;type=WORK:dee.work@example.org",
    "item1.EMAIL;type=INTERNET:dee.club@example.org",
    "item1.X-ABLabel:Club",
    "TEL;type=CELL;type=VOICE;type=pref:07700 900001",
    "TEL;type=IPHONE;type=CELL;type=VOICE:07700 900002",
    "TEL;type=HOME;type=FAX:020 7946 0001",
    "item2.ADR;type=HOME;type=pref:;;1 Example Road\\nFlat 2;Leeds;;LS1 4AB;United Kingdom",
    "item2.X-ABADR:gb",
    "item3.URL;type=pref:https\\://dee.example.org/a\\,b",
    "item3.X-ABLabel:_$!<HomePage>!$_",
    "X-SOCIALPROFILE;type=twitter;x-user=deedee:http://twitter.com/deedee",
    "item4.X-ABDATE;type=pref:2010-05-01",
    "item4.X-ABLabel:_$!<Anniversary>!$_",
    "item5.X-ABRELATEDNAMES;type=pref:Cy Example",
    "item5.X-ABLabel:_$!<Brother>!$_",
    "BDAY;X-APPLE-OMIT-YEAR=1604:1604-04-15",
    "NOTE:Met at the kite festival\\, twice.\\nLikes tea; not coffee.",
    "PHOTO;ENCODING=b;TYPE=JPEG:/9j/4AAQSkZJRgABAQAASABIAAD/4QBMRXhpZgAATU0AKgA",
    " AAAgAAYdpAAQAAAABAAAAGgAAAAAAA6ABAAMAAAABAAEAAKACAAQAAAABAAABQKADAAQAAAABAAA",
    " BQAAAAAD/7QA4UGhvdG9zaG9wIDMuMAA4QklNBAQAAAAAAAA4QklNBCUAAAAAABDUHYzZjwCyBOm=",
    "X-ACTIVITY-ALERT:type=call,snd=system:Radar",
    "X-ABUID:AAAA-BBBB\\:ABPerson",
    "UID:66666666-7777-8888-9999-000000000000",
    "REV:2026-12-01T10:00:00Z",
    "END:VCARD",
];

fn text_of(lines: &[&str], newline: &str) -> String {
    lines.iter().map(|l| format!("{l}{newline}")).collect()
}

fn apple() -> String {
    text_of(APPLE, "\r\n")
}

/// A person in PM: a card, and what each detail was paired with at the last agreement.
#[derive(Clone)]
struct Pm {
    card: Card,
    keys: Vec<String>,
}

impl Pm {
    fn holding(text: &str) -> Pm {
        let card = read_card(text).expect("a readable card");
        let key = |d: &CardDetail| value_key(&d.kind, &d.value, d.parts.as_ref());
        Pm {
            keys: card.details.iter().map(key).collect(),
            card,
        }
    }

    fn at(&mut self, kind: &str, nth: usize) -> usize {
        let mut of_kind =
            (0..self.card.details.len()).filter(|&i| self.card.details[i].kind == kind);
        of_kind.nth(nth).expect("that detail")
    }

    fn detail(&mut self, kind: &str, nth: usize) -> &mut CardDetail {
        let at = self.at(kind, nth);
        &mut self.card.details[at]
    }

    fn remove(&mut self, kind: &str, nth: usize) {
        let at = self.at(kind, nth);
        self.card.details.remove(at);
        self.keys.remove(at);
    }

    /// Put a new detail at `place` among those of its kind.
    fn add(&mut self, place: usize, d: CardDetail) {
        let of_kind = |x: &CardDetail| x.kind == d.kind;
        let first = self.card.details.iter().position(of_kind);
        let at = first.map_or(self.card.details.len(), |i| i + place);
        self.card.details.insert(at, d);
        self.keys.insert(at, String::new());
    }

    /// What was sent is agreed on: each detail is paired by what it says now.
    fn agree(&mut self) {
        let key = |d: &CardDetail| value_key(&d.kind, &d.value, d.parts.as_ref());
        self.keys = self.card.details.iter().map(key).collect();
    }

    /// What the plan is told of this person besides the changes.
    fn known(&self) -> plan::Known {
        plan::Known {
            shown: self.card.display_name.clone(),
            ..Default::default()
        }
    }

    /// What the sync would send for this person, over a card that is as `fresh` says.
    fn owes(&self, fresh: &str) -> Vec<Send> {
        let theirs = read_card(fresh).unwrap();
        fn side<'a>(card: &'a Card, src_keys: &'a [String]) -> Side<'a> {
            Side {
                card,
                starred: false,
                src_keys,
            }
        }
        let base = side(&theirs, &[]);
        merge(
            Some(&base),
            &side(&self.card, &self.keys),
            &base,
            &[],
            "now",
        )
        .send
    }
}

fn detail(kind: &str, label: &str, value: &str) -> CardDetail {
    CardDetail {
        kind: kind.into(),
        label: label.into(),
        value: value.into(),
        is_current: true,
        ..Default::default()
    }
}

fn with_parts(kind: &str, label: &str, value: &str, parts: Value) -> CardDetail {
    CardDetail {
        parts: Some(parts),
        ..detail(kind, label, value)
    }
}

/// The logical lines only `a` has, unfolded, in order.
fn only_in(a: &str, b: &str) -> Vec<String> {
    let lines = |t: &str| -> Vec<String> {
        let unfolded = t.replace("\r\n ", "");
        unfolded.split("\r\n").map(str::to_string).collect()
    };
    let mut there = lines(b);
    let mut out = lines(a);
    out.retain(|l| match there.iter().position(|x| x == l) {
        Some(at) => {
            there.remove(at);
            false
        }
        None => true,
    });
    out
}

/// Change [`APPLE`]'s person in PM and send it: the lines that went, and the lines that came.
fn sent(edit: impl FnOnce(&mut Pm)) -> (Vec<String>, Vec<String>) {
    let fresh = apple();
    let mut pm = Pm::holding(&fresh);
    edit(&mut pm);
    let changes = pm.owes(&fresh);
    assert!(!changes.is_empty(), "PM owes nothing");
    let planned = plan::update(&fresh, &changes);
    assert!(planned.asked.is_empty(), "a question is asked");
    let after = planned.text.unwrap_or_else(|| fresh.clone());
    // Sent once is sent: what the card says now leaves nothing more to send.
    let again = plan::update(&after, &pm.owes(&after));
    assert!(again.text.is_none() && again.asked.is_empty(), "sent twice");
    (only_in(&fresh, &after), only_in(&after, &fresh))
}

fn lines(went: &[&str], came: &[&str]) -> (Vec<String>, Vec<String>) {
    let owned = |l: &[&str]| l.iter().map(|s| (*s).to_string()).collect();
    (owned(went), owned(came))
}

#[test]
fn a_card_goes_back_byte_for_byte() {
    for newline in ["\r\n", "\n", "\r"] {
        let text = text_of(APPLE, newline);
        assert!(Editor::open(&text).unwrap().text() == text, "{newline:?}");
        // With a change made, every other byte is as it was, line ends included.
        let mut pm = Pm::holding(&text);
        pm.detail("nickname", 0).value = "Dizzy".into();
        let after = plan::update(&text, &pm.owes(&text)).text.unwrap();
        assert!(after == text.replace("Deedee", "Dizzy"), "{newline:?}");
    }
    // Odd but whole: blank lines, tabs for folds, no line end at the end.
    let odd = "\r\nBEGIN:VCARD\r\nVERSION:3.0\r\nFN:D\r\n\tee\r\n\r\nX-A:1\r\n  2\r\nEND:VCARD";
    assert!(Editor::open(odd).unwrap().text() == odd);
}

#[test]
fn each_change_touches_its_own_lines_and_no_other() {
    // A name part, and the name other apps show, which was those parts put together.
    assert_eq!(
        sent(|p| p.card.family_name = "Sample, Jr".into()),
        lines(
            &[APPLE[3], APPLE[4]],
            &[
                "N:Sample\\, Jr;Dee;Ann,Marie;Dr.;",
                "FN:Dr. Dee Ann Marie Sample\\, Jr"
            ]
        )
    );
    assert_eq!(
        sent(|p| p.detail("email", 0).value = "d@example.org".into()),
        lines(
            &[APPLE[10]],
            &["EMAIL;type=INTERNET;type=HOME;type=pref:d@example.org"]
        )
    );
    assert_eq!(
        sent(|p| p.detail("phone", 1).value = "+44 7700 900002".into()),
        lines(
            &[APPLE[15]],
            &["TEL;type=IPHONE;type=CELL;type=VOICE:+44 7700 900002"]
        )
    );
    assert_eq!(
        sent(|p| p.card.notes = "One; two, three\nfour \\ five".into()),
        lines(&[APPLE[27]], &["NOTE:One\\; two\\, three\\nfour \\\\ five"])
    );
    assert_eq!(
        sent(|p| p.card.notes = String::new()),
        lines(&[APPLE[27]], &[])
    );
    assert_eq!(
        sent(|p| p.card.born_on = Some("1990-04-15".into())),
        lines(&[APPLE[26]], &["BDAY;value=date:1990-04-15"])
    );
    assert_eq!(
        sent(|p| p.card.born_on = Some("--02-29".into())),
        lines(
            &[APPLE[26]],
            &["BDAY;value=date;X-APPLE-OMIT-YEAR=1604:1604-02-29"]
        )
    );
    assert_eq!(sent(|p| p.card.born_on = None), lines(&[APPLE[26]], &[]));
}

#[test]
fn an_address_keeps_the_parts_nobody_changed_and_its_country() {
    let moved = |p: &mut Pm| {
        let parts = json!({ "street": "1 Example Road\nFlat 2", "city": "York",
                            "postal_code": "LS1 4AB", "country": "United Kingdom" });
        p.detail("address", 0).parts = Some(parts);
    };
    let there =
        "item2.ADR;type=HOME;type=pref:;;1 Example Road\\nFlat 2;York;;LS1 4AB;United Kingdom";
    assert_eq!(sent(moved), lines(&[APPLE[17]], &[there]));
    // One that goes takes the country it was laid out for with it.
    assert_eq!(
        sent(|p| p.remove("address", 0)),
        lines(&[APPLE[17], APPLE[18]], &[])
    );
}

#[test]
fn a_label_is_written_the_way_apple_writes_it() {
    // One of Apple's types for another.
    assert_eq!(
        sent(|p| p.detail("email", 0).label = "work".into()),
        lines(
            &[APPLE[10]],
            &["EMAIL;type=INTERNET;type=pref;type=WORK:dee@example.org"]
        )
    );
    assert_eq!(
        sent(|p| p.detail("phone", 2).label = "Mobile".into()),
        lines(&[APPLE[16]], &["TEL;type=CELL;type=VOICE:020 7946 0001"])
    );
    // A label of the user's own needs a group; one it has already is kept.
    assert_eq!(
        sent(|p| p.detail("phone", 0).label = "Boat, mostly".into()),
        lines(
            &[APPLE[14]],
            &[
                "item6.TEL;type=VOICE;type=pref:07700 900001",
                "item6.X-ABLabel:Boat\\, mostly"
            ]
        )
    );
    assert_eq!(
        sent(|p| p.detail("email", 2).label = "Choir".into()),
        lines(&[APPLE[13]], &["item1.X-ABLabel:Choir"])
    );
    // A label that becomes a type, or none, leaves no label line behind.
    assert_eq!(
        sent(|p| p.detail("email", 2).label = "home".into()),
        lines(
            &[APPLE[12], APPLE[13]],
            &["item1.EMAIL;type=INTERNET;type=HOME:dee.club@example.org"]
        )
    );
    assert_eq!(
        sent(|p| p.detail("relation", 0).label = String::new()),
        lines(&[APPLE[25]], &[])
    );
    // Apple's own words keep Apple's spelling, so its apps go on translating them.
    assert_eq!(
        sent(|p| p.detail("relation", 0).label = "friend".into()),
        lines(&[APPLE[25]], &["item5.X-ABLabel:_$!<Friend>!$_"])
    );
}

#[test]
fn a_job_is_a_company_a_department_and_a_title() {
    let job = |title: &str, dept: &str| json!({ "title": title, "department": dept });
    assert_eq!(
        sent(|p| p.detail("work", 0).value = "Beta".into()),
        lines(&[APPLE[7]], &["ORG:Beta;Research;Kites"])
    );
    // PM shows the units as one text, so a new text is all of them.
    assert_eq!(
        sent(|p| p.detail("work", 0).parts = Some(job("Kite maker", "Sails; ropes"))),
        lines(&[APPLE[7]], &["ORG:Acme\\, Ltd;Sails\\; ropes"])
    );
    assert_eq!(
        sent(|p| p.detail("work", 0).parts = Some(job("Boss", "Research / Kites"))),
        lines(&[APPLE[8]], &["TITLE:Boss"])
    );
    assert_eq!(
        sent(|p| p.detail("work", 0).parts = Some(json!({ "department": "Research / Kites" }))),
        lines(&[APPLE[8]], &[])
    );
    assert_eq!(
        sent(|p| p.remove("work", 0)),
        lines(&[APPLE[7], APPLE[8]], &[])
    );
    // Changed for another in PM (one row taken out, one put in): the card has the new one.
    let changed = |p: &mut Pm| {
        p.remove("work", 0);
        p.add(
            0,
            with_parts("work", "", "Beta", json!({ "title": "Boss" })),
        );
    };
    assert_eq!(
        sent(changed),
        lines(&[APPLE[7], APPLE[8]], &["ORG:Beta;", "TITLE:Boss"])
    );
}

#[test]
fn new_items_go_at_the_end_in_apples_words() {
    let cases: Vec<(CardDetail, &[&str])> = vec![
        (
            detail("email", "work", "new@example.org"),
            &["EMAIL;type=INTERNET;type=WORK:new@example.org"],
        ),
        (
            detail("phone", "Mobile", "07700 900009"),
            &["TEL;type=CELL;type=VOICE:07700 900009"],
        ),
        (
            detail("phone", "Boat", "07700 900009"),
            &["item6.TEL:07700 900009", "item6.X-ABLabel:Boat"],
        ),
        (
            detail("web", "", "https://example.org/x"),
            &["URL:https://example.org/x"],
        ),
        (
            detail("web", "LinkedIn", "https://linkedin.com/in/dee"),
            &["URL:https://linkedin.com/in/dee"],
        ),
        (
            detail("web", "Shop", "https://linkedin.com/in/dee"),
            &[
                "item6.URL:https://linkedin.com/in/dee",
                "item6.X-ABLabel:Shop",
            ],
        ),
        (
            detail("date", "First flight", "--05-01"),
            &[
                "item6.X-ABDATE;X-APPLE-OMIT-YEAR=1604:1604-05-01",
                "item6.X-ABLabel:First flight",
            ],
        ),
        (
            detail("relation", "Spouse", "Ed Example"),
            &[
                "item6.X-ABRELATEDNAMES:Ed Example",
                "item6.X-ABLabel:_$!<Spouse>!$_",
            ],
        ),
        (
            detail("address", "work", "Unit 4\nThe Yard"),
            &["ADR;type=WORK:;;Unit 4\\nThe Yard;;;;"],
        ),
        (
            with_parts(
                "address",
                "",
                "x",
                json!({ "city": "York", "country": "UK" }),
            ),
            &["ADR:;;;York;;;UK"],
        ),
    ];
    for (new, came) in cases {
        let kind = new.kind.clone();
        let last = |p: &mut Pm| {
            let held = p.card.details.iter().filter(|d| d.kind == kind).count();
            p.add(held, new);
        };
        assert_eq!(sent(last), lines(&[], came), "{kind}");
    }
}

#[test]
fn being_first_of_a_kind_moves_apples_mark_for_it() {
    let swapped = |p: &mut Pm| {
        let at = p.at("email", 0);
        p.card.details.swap(at, at + 1);
        p.keys.swap(at, at + 1);
    };
    assert_eq!(
        sent(swapped),
        lines(
            &[APPLE[10], APPLE[11]],
            &[
                "EMAIL;type=INTERNET;type=HOME:dee@example.org",
                "EMAIL;type=INTERNET;type=WORK;type=pref:dee.work@example.org"
            ]
        )
    );
    assert_eq!(
        sent(|p| p.add(0, detail("phone", "home", "020 7946 0009"))),
        lines(
            &[APPLE[14]],
            &[
                "TEL;type=CELL;type=VOICE:07700 900001",
                "TEL;type=HOME;type=VOICE;type=pref:020 7946 0009"
            ]
        )
    );
}

#[test]
fn a_name_someone_chose_stays_and_one_put_together_follows() {
    // (FN, N) before, and FN after the family name becomes "New".
    for (shown, name, after) in [
        ("Dee Example", "Example;Dee;Ann;;", "Dee New"),
        ("Example Dee", "Example;Dee;;;", "New Dee"),
        ("Example, Dee", "Example;Dee;;;", "New\\, Dee"),
        ("山田太郎", "山田;太郎;;;", "New太郎"),
        ("dee  EXAMPLE", "Example;Dee;;;", "Dee New"),
        // A name of their own choosing.
        ("Auntie Dee", "Example;Dee;;;", "Auntie Dee"),
        // No parts before: one part added never takes the place of the whole name.
        ("The plumber", ";;;;", "The plumber"),
    ] {
        let card = [
            "BEGIN:VCARD",
            "VERSION:3.0",
            &format!("N:{name}"),
            &format!("FN:{shown}"),
            "END:VCARD",
        ];
        let fresh = text_of(&card, "\r\n");
        let mut pm = Pm::holding(&fresh);
        pm.card.family_name = "New".into();
        let after_it = plan::update(&fresh, &pm.owes(&fresh)).text.unwrap();
        assert!(after_it.contains(&format!("\r\nFN:{after}\r\n")), "{shown}");
    }
    // A company's card stays the company's.
    let company = [
        "BEGIN:VCARD",
        "VERSION:3.0",
        "N:;;;;",
        "FN:Acme",
        "ORG:Acme;",
        "X-ABShowAs:COMPANY",
        "END:VCARD",
    ];
    let fresh = text_of(&company, "\r\n");
    let mut pm = Pm::holding(&fresh);
    pm.card.given_name = "Dee".into();
    let after = plan::update(&fresh, &pm.owes(&fresh)).text.unwrap();
    assert_eq!(only_in(&after, &fresh), ["N:;Dee;;;"]);
}

#[test]
fn what_icloud_has_no_place_for_stays_pms_with_nothing_asked() {
    let fresh = apple();
    let kept = |edit: &dyn Fn(&mut Pm)| {
        let mut pm = Pm::holding(&fresh);
        edit(&mut pm);
        let changes = pm.owes(&fresh);
        assert!(!changes.is_empty());
        let Planned {
            text, made, asked, ..
        } = plan::update(&fresh, &changes);
        text.is_none() && made.is_empty() && asked.is_empty()
    };
    let ended = CardDetail {
        to_date: Some("2020".into()),
        ..detail("work", "", "Old Co")
    };
    type Edit = Box<dyn Fn(&mut Pm)>;
    let cases: Vec<(&str, Edit)> = vec![
        (
            "a custom field",
            Box::new(|p| p.add(0, detail("custom", "Shoe size", "5"))),
        ),
        (
            "a school",
            Box::new(|p| p.add(0, detail("school", "", "Leeds"))),
        ),
        (
            "a former name",
            Box::new(|p| p.add(0, detail("former_name", "", "Dee Old"))),
        ),
        (
            "a second job",
            Box::new(|p| p.add(1, detail("work", "", "Beta"))),
        ),
        (
            "a job that ended",
            Box::new(move |p| p.add(1, ended.clone())),
        ),
        (
            "a second nickname",
            Box::new(|p| p.add(1, detail("nickname", "", "Dizzy"))),
        ),
        (
            "a year",
            Box::new(|p| p.add(1, detail("date", "Moved", "2019"))),
        ),
        (
            "a job's start",
            Box::new(|p| p.detail("work", 0).from_date = Some("2019".into())),
        ),
        (
            "a social profile's address",
            Box::new(|p| {
                let at = p
                    .card
                    .details
                    .iter()
                    .position(|d| d.value.contains("twitter"));
                p.card.details[at.unwrap()].value = "http://twitter.com/dizzy".into();
            }),
        ),
        (
            "a social profile taken out",
            Box::new(|p| {
                let at = p
                    .card
                    .details
                    .iter()
                    .position(|d| d.value.contains("twitter"));
                p.card.details.remove(at.unwrap());
                p.keys.remove(at.unwrap());
            }),
        ),
    ];
    for (what, edit) in &cases {
        assert!(kept(edit), "{what}");
    }
}

#[test]
fn a_change_that_would_lose_something_is_a_question_and_the_others_still_go() {
    let edited = |card: &[&str], edit: &dyn Fn(&mut Pm)| {
        let fresh = text_of(card, "\r\n");
        let mut pm = Pm::holding(&fresh);
        edit(&mut pm);
        let changes = pm.owes(&fresh);
        let planned = plan::update(&fresh, &changes);
        let came = planned.text.map(|after| only_in(&after, &fresh));
        (came.unwrap_or_default(), planned.asked.len())
    };
    let card = |middle: &[&'static str]| -> Vec<&'static str> {
        let mut out = vec![
            "BEGIN:VCARD",
            "VERSION:3.0",
            "N:Example;Dee;;;",
            "FN:Dee Example",
        ];
        out.extend(middle);
        out.push("END:VCARD");
        out
    };
    let renamed = |p: &mut Pm| p.card.given_name = "Di".into();
    let name = ["N:Example;Di;;;".to_string(), "FN:Di Example".into()];

    // A note longer than PM keeps: PM's text is a cut copy of it.
    let long: &'static str = Box::leak(format!("NOTE:{}", "x".repeat(70_000)).into_boxed_str());
    let noted = |p: &mut Pm| {
        renamed(p);
        p.card.notes = "Short".into();
    };
    assert_eq!(edited(&card(&[long]), &noted), (name.to_vec(), 1));
    // Two companies: which title is whose is the parser's guess, not PM's to write.
    let jobs = [
        "ORG:Acme;",
        "TITLE:Boss",
        "item1.ORG:Beta;",
        "item1.TITLE:Clerk",
    ];
    let promoted = |p: &mut Pm| {
        renamed(p);
        p.detail("work", 0).parts = Some(json!({ "title": "Chair" }));
    };
    assert_eq!(edited(&card(&jobs), &promoted), (name.to_vec(), 1));
    // One label for two numbers.
    let shared = ["item1.TEL:1234", "item1.TEL:5678", "item1.X-ABLabel:Boat"];
    let relabelled = |p: &mut Pm| p.detail("phone", 0).label = "Car".into();
    assert_eq!(edited(&card(&shared), &relabelled), (vec![], 1));
    // Two names on one card.
    assert_eq!(edited(&card(&["N:Other;Dee;;;"]), &renamed), (vec![], 1));
}

#[test]
fn a_text_pm_does_not_edit_is_never_changed() {
    let whole = |version: &str, more: &[&str]| {
        let mut out = vec!["BEGIN:VCARD".to_string(), version.into(), "FN:Dee".into()];
        out.extend(more.iter().map(|l| (*l).to_string()));
        out.push("END:VCARD".into());
        out.iter().map(|l| format!("{l}\r\n")).collect::<String>()
    };
    let three = whole("VERSION:3.0", &[]);
    assert!(Editor::open(&three).is_some());
    let name_change = [Send::Set(Single::GivenName, Some("Di".into()))];
    for (what, text) in [
        ("vCard 2.1", whole("VERSION:2.1", &[])),
        ("vCard 4", whole("VERSION:4.0", &[])),
        ("no version", whole("X-A:b", &[])),
        (
            "an old encoding",
            whole("VERSION:3.0", &["NOTE;ENCODING=QUOTED-PRINTABLE:a=20b"]),
        ),
        (
            "another character set",
            whole("VERSION:3.0", &["NOTE;CHARSET=ISO-8859-1:a"]),
        ),
        (
            "a list",
            whole("VERSION:3.0", &["X-ADDRESSBOOKSERVER-KIND:group"]),
        ),
        ("two cards", format!("{three}{three}")),
        ("half a card", three.replace("END:VCARD\r\n", "")),
        ("something before it", format!("X-A:b\r\n{three}")),
        ("nothing", String::new()),
        ("no card", "hello\r\n".into()),
    ] {
        assert!(Editor::open(&text).is_none(), "{what}");
        let planned = plan::update(&text, &name_change);
        assert!(planned.text.is_none() && planned.asked == [0], "{what}");
    }
}

// --- the first review's cases ------------------------------------------------------------------------

/// A card holding `middle` between its name lines and its end.
fn small(name: &str, shown: &str, middle: &[&str]) -> String {
    let mut lines = vec!["BEGIN:VCARD".to_string(), "VERSION:3.0".into()];
    lines.extend([format!("N:{name}"), format!("FN:{shown}")]);
    lines.extend(middle.iter().map(|l| (*l).to_string()));
    lines.push("END:VCARD".into());
    lines.iter().map(|l| format!("{l}\r\n")).collect()
}

/// Change the person on `fresh` and plan it: the lines that went and came, and how many questions.
fn planned_on(fresh: &str, edit: impl FnOnce(&mut Pm)) -> (Vec<String>, Vec<String>, usize) {
    let mut pm = Pm::holding(fresh);
    edit(&mut pm);
    let planned = plan::update_with(fresh, &pm.owes(fresh), &pm.known());
    let after = planned.text.unwrap_or_else(|| fresh.to_string());
    (
        only_in(fresh, &after),
        only_in(&after, fresh),
        planned.asked.len(),
    )
}

fn outcome(went: &[&str], came: &[&str], asked: usize) -> (Vec<String>, Vec<String>, usize) {
    let (went, came) = lines(went, came);
    (went, came, asked)
}

#[test]
fn an_address_of_several_lines_can_become_one() {
    let fresh = small(
        "Example;Dee;;;",
        "Dee Example",
        &["ADR:;;1 Example Road\\nFlat 2;;;;"],
    );
    let one = |p: &mut Pm| {
        let a = p.detail("address", 0);
        (a.value, a.parts) = ("2 New Street".into(), None);
    };
    assert_eq!(
        planned_on(&fresh, one),
        outcome(
            &["ADR:;;1 Example Road\\nFlat 2;;;;"],
            &["ADR:;;2 New Street;;;;"],
            0
        )
    );
}

#[test]
fn a_job_fills_a_company_line_with_no_company_in_it() {
    let job = |title: &str, dept: &str| {
        let mut parts = Map::new();
        for (k, v) in [("title", title), ("department", dept)] {
            if !v.is_empty() {
                parts.insert(k.into(), Value::String(v.into()));
            }
        }
        CardDetail {
            parts: (!parts.is_empty()).then_some(Value::Object(parts)),
            ..detail("work", "", "Beta")
        }
    };
    let added = |middle: &[&str], new: CardDetail| {
        let fresh = small("Example;Dee;;;", "Dee Example", middle);
        planned_on(&fresh, |p| p.add(0, new))
    };
    assert_eq!(
        added(&["ORG:;"], job("Boss", "")),
        outcome(&["ORG:;"], &["ORG:Beta;", "TITLE:Boss"], 0)
    );
    assert_eq!(
        added(&["ORG:;Sales"], job("", "")),
        outcome(&["ORG:;Sales"], &["ORG:Beta;Sales"], 0)
    );
    assert_eq!(
        added(&["ORG:;Sales"], job("", "Sails")),
        outcome(&["ORG:;Sales"], &["ORG:Beta;Sails"], 0)
    );
    assert_eq!(
        added(&["TITLE:Clerk"], job("", "")),
        outcome(&[], &["ORG:Beta;"], 0)
    );
    assert_eq!(
        added(&["TITLE:Clerk"], job("Boss", "")),
        outcome(&["TITLE:Clerk"], &["TITLE:Boss", "ORG:Beta;"], 0)
    );
    // Two company lines: which one is free is not PM's to guess.
    assert_eq!(
        added(&["ORG:;", "item1.ORG:;Sales"], job("", "")),
        outcome(&[], &[], 1)
    );
}

#[test]
fn a_job_that_ended_gives_way_to_the_current_one() {
    let ended = |p: &mut Pm| {
        let old = p.detail("work", 0);
        (old.to_date, old.is_current) = (Some("2026".into()), false);
        p.add(
            1,
            with_parts("work", "", "Beta", json!({ "title": "Boss" })),
        );
    };
    assert_eq!(
        sent(ended),
        lines(&[APPLE[7], APPLE[8]], &["ORG:Beta;", "TITLE:Boss"])
    );
    // Two current jobs: Apple keeps the one it has.
    let two = |p: &mut Pm| {
        ended(p);
        p.add(2, detail("work", "", "Gamma"));
    };
    assert_eq!(planned_on(&apple(), two), outcome(&[], &[], 0));
}

#[test]
fn one_name_part_never_takes_the_place_of_a_whole_name() {
    let fresh = small(";;;;", "Dee Example", &[]);
    assert_eq!(
        planned_on(&fresh, |p| p.card.name_prefix = "Dr.".into()),
        outcome(&["N:;;;;"], &["N:;;;Dr.;"], 0)
    );
    let both = |p: &mut Pm| {
        p.card.given_name = "Dee".into();
        p.card.family_name = "Example-Sample".into();
        p.card.display_name = "Dee Example-Sample".into();
    };
    assert_eq!(
        planned_on(&fresh, both),
        outcome(
            &["N:;;;;", "FN:Dee Example"],
            &["N:Example-Sample;Dee;;;", "FN:Dee Example-Sample"],
            0
        )
    );
}

/// The name other apps show is settled once, after every change: parts cleared together leave PM's
/// name for them, and a company's card follows the company.
#[test]
fn the_shown_name_is_settled_after_all_the_changes() {
    let cleared = |p: &mut Pm| {
        (p.card.given_name, p.card.family_name) = Default::default();
        p.card.display_name = "Dee".into();
    };
    assert_eq!(
        planned_on(&small("Example;Dee;;;", "Dee Example", &[]), cleared),
        outcome(
            &["N:Example;Dee;;;", "FN:Dee Example"],
            &["N:;;;;", "FN:Dee"],
            0
        )
    );
    let company = small(";;;;", "Acme", &["ORG:Acme;", "X-ABShowAs:COMPANY"]);
    let renamed = |p: &mut Pm| {
        p.detail("work", 0).value = "Acme Ltd".into();
        p.card.display_name = "Acme Ltd".into();
    };
    assert_eq!(
        planned_on(&company, renamed),
        outcome(
            &["FN:Acme", "ORG:Acme;"],
            &["FN:Acme Ltd", "ORG:Acme Ltd;"],
            0
        )
    );
}

/// A card has one name to show: an empty one is filled in, never given a second beside it.
#[test]
fn an_empty_shown_name_is_filled_in() {
    let named = |p: &mut Pm| {
        p.card.given_name = "Dee".into();
        p.card.display_name = "Dee".into();
    };
    assert_eq!(
        planned_on(&small(";;;;", "", &["EMAIL:dee@example.org"]), named),
        outcome(&["N:;;;;", "FN:"], &["N:;Dee;;;", "FN:Dee"], 0)
    );
}

/// A date said as a day and a time: PM's day is no such thing, so the line stops saying it is.
#[test]
fn a_dates_line_says_what_the_new_day_is() {
    let day = "item1.X-ABDATE;VALUE=date-and-or-time;type=pref:2010-05-01";
    let card = small("Example;Dee;;;", "Dee Example", &[day]);
    for (to, line) in [
        ("2011-06-02", "item1.X-ABDATE;type=pref:2011-06-02"),
        (
            "--06-02",
            "item1.X-ABDATE;type=pref;X-APPLE-OMIT-YEAR=1604:1604-06-02",
        ),
    ] {
        assert_eq!(
            planned_on(&card, |p| p.detail("date", 0).value = to.into()),
            outcome(&[day], &[line], 0)
        );
    }
}

#[test]
fn a_link_keeps_the_way_its_label_was_written() {
    for (card, new, came) in [
        (
            &["URL;type=HOME:https://example.org/a"][..],
            "https://example.org/b",
            &["URL;type=HOME:https://example.org/b"][..],
        ),
        (
            &[
                "item1.URL:https://example.org/a",
                "item1.X-ABLabel:_$!<Work>!$_",
            ],
            "https://example.org/b",
            &["item1.URL:https://example.org/b"],
        ),
    ] {
        let fresh = small("Example;Dee;;;", "Dee Example", card);
        assert_eq!(
            planned_on(&fresh, |p| p.detail("web", 0).value = new.into()),
            outcome(&[card[0]], came, 0)
        );
    }
    // A label PM gives a link as home or work is Apple's own type.
    let fresh = small("Example;Dee;;;", "Dee Example", &[]);
    assert_eq!(
        planned_on(&fresh, |p| p
            .add(0, detail("web", "work", "https://example.org"))),
        outcome(&[], &["URL;type=WORK:https://example.org"], 0)
    );
}

#[test]
fn a_note_keeps_what_pm_never_showed() {
    let fresh = small(
        "Example;Dee;;;",
        "Dee Example",
        &["NOTE:\u{200F}shalom\tone\\ntwo three"],
    );
    assert_eq!(
        planned_on(&fresh, |p| p.card.notes = "shalom one\ntwo four".into()),
        outcome(
            &["NOTE:\u{200F}shalom\tone\\ntwo three"],
            &["NOTE:\u{200F}shalom\tone\\ntwo four"],
            0
        )
    );
}

#[test]
fn the_small_things_of_a_line_are_kept_or_dropped_with_it() {
    let dee = |middle: &[&str], edit: &dyn Fn(&mut Pm)| {
        planned_on(&small("Example;Dee;;;", "Dee Example", middle), edit)
    };
    assert_eq!(
        dee(&["BDAY;X-KEEP=1;value=date:2000-01-02"], &|p| {
            p.card.born_on = Some("2001-02-03".into())
        }),
        outcome(
            &["BDAY;X-KEEP=1;value=date:2000-01-02"],
            &["BDAY;X-KEEP=1;value=date:2001-02-03"],
            0
        )
    );
    let abroad = ["item1.ADR:;;1 Road;Leeds;;;UK", "item1.X-ABADR:gb"];
    assert_eq!(
        dee(&abroad, &|p| {
            p.detail("address", 0).parts =
                Some(json!({ "street": "1 Road", "city": "Leeds", "country": "France" }))
        }),
        outcome(&abroad, &["item1.ADR:;;1 Road;Leeds;;;France"], 0)
    );
    assert_eq!(
        dee(&["NICKNAME:"], &|p| p.add(0, detail("nickname", "", "Di"))),
        outcome(&["NICKNAME:"], &["NICKNAME:Di"], 0)
    );
    assert_eq!(
        dee(&["TEL;VALUE=uri;type=CELL:tel:+447700900001"], &|p| {
            p.detail("phone", 0).value = "07700 900002".into()
        }),
        outcome(
            &["TEL;VALUE=uri;type=CELL:tel:+447700900001"],
            &["TEL;type=CELL:07700 900002"],
            0
        )
    );
    let full = ["item4294967295.TEL:1234", "item4294967295.X-ABLabel:Boat"];
    assert_eq!(
        dee(&full, &|p| p.add(1, detail("phone", "Car", "5678"))),
        outcome(&[], &["item1.TEL:5678", "item1.X-ABLabel:Car"], 0)
    );
    let shared = ["item1.TEL:1234", "item1.X-ABLabel:Boat", "item1.X-MORE:x"];
    assert_eq!(
        dee(&shared, &|p| p.remove("phone", 0)),
        outcome(&["item1.TEL:1234"], &[], 0)
    );
}

#[test]
fn a_card_that_only_says_it_is_utf_8_is_edited() {
    let fresh = small(
        "Example;Dee;;;",
        "Dee Example",
        &["NOTE;CHARSET=UTF-8:héllo"],
    );
    assert_eq!(
        planned_on(&fresh, |p| p.card.notes = "bye".into()),
        outcome(
            &["NOTE;CHARSET=UTF-8:héllo"],
            &["NOTE;CHARSET=UTF-8:bye"],
            0
        )
    );
}

// --- anything at all ---------------------------------------------------------------------------------

/// xorshift: a seed always tells the same story.
struct Rng(u64);

impl Rng {
    fn below(&mut self, n: usize) -> usize {
        self.0 ^= self.0 << 13;
        self.0 ^= self.0 >> 7;
        self.0 ^= self.0 << 17;
        ((self.0 >> 11) % n as u64) as usize
    }

    fn pick<T: Clone>(&mut self, of: &[T]) -> T {
        of[self.below(of.len())].clone()
    }
}

const WORDS: [&str; 8] = [
    "Dee",
    "a;b,c\\d",
    "line\nbreak",
    "héllo wörld, with quite a long tail so that the line has to be folded somewhere",
    "山田 太郎と申しますがこの行はとても長いのでどこかで折り返されます",
    "x:y=\"z\"",
    "item1.TEL",
    "END:VCARD",
];

fn any_detail(r: &mut Rng) -> CardDetail {
    let kind = r.pick(&[
        "email", "phone", "address", "web", "work", "nickname", "date", "relation",
    ]);
    let label = r.pick(&[
        "",
        "home",
        "Work",
        "mobile",
        "Boat; blue",
        "Anniversary",
        "Website",
    ]);
    let n = r.below(900) + 100;
    let one_line = |r: &mut Rng| r.pick(&WORDS).replace('\n', " ");
    let value = match kind {
        "email" => format!("p{n}@example.org"),
        "phone" => format!("07700 900{n}"),
        "web" => format!("https://{}/{n}?a,b;c", r.pick(&["example.org", "x.com"])),
        "date" => r.pick(&["2001-02-03", "--12-31"]).to_string(),
        "address" => format!("{n} {}", r.pick(&WORDS)),
        _ => format!("{} {n}", one_line(r)),
    };
    let parts = match kind {
        "address" if r.below(2) == 0 => {
            Some(json!({ "street": value, "city": one_line(r), "postal_code": format!("AB{n}") }))
        }
        "work" if r.below(2) == 0 => Some(json!({ "title": one_line(r), "department": "Sails" })),
        _ => None,
    };
    let label = if matches!(kind, "work" | "nickname") {
        ""
    } else {
        label
    };
    CardDetail {
        parts,
        ..detail(kind, label, &value)
    }
}

/// A change in words, for a failure to show. (Everyone here is invented.)
fn words(change: &Send) -> String {
    match change {
        Send::Set(field, value) => format!("{} to {value:?}", field.word()),
        Send::AddItem { detail, .. } => format!("add {}", json!(detail)),
        Send::EditItem {
            google_key,
            attrs,
            to,
            ..
        } => format!("{attrs:?} of {google_key:?} to {}", json!(to)),
        Send::RemoveItem {
            kind, google_key, ..
        } => format!("remove {kind} {google_key:?}"),
        Send::AddLabel(name) | Send::RemoveLabel(name) => format!("label {name}"),
    }
}

/// The shapes Apple and other apps leave a card in, which PM's own create doesn't write.
fn reshaped(r: &mut Rng, mut card: String, person: &Card) -> String {
    let has = |kind: &str| person.details.iter().any(|d| d.kind == kind);
    let add = |card: &mut String, line: &str| {
        *card = card.replacen("\r\nUID:", &format!("\r\n{line}\r\nUID:"), 1);
    };
    // A company line with no company in it, or a title with none.
    if !has("work") {
        match r.below(5) {
            0 => add(&mut card, "ORG:;"),
            1 => add(&mut card, "ORG:;Sales"),
            2 => add(&mut card, "TITLE:Clerk"),
            3 => add(&mut card, "ORG:;\r\nTITLE:Clerk"),
            _ => {}
        }
    }
    if !has("nickname") && r.below(5) == 0 {
        add(&mut card, "NICKNAME:");
    }
    // A whole name and no parts of one.
    if r.below(5) == 0 {
        let start = card.find("\r\nN:").unwrap() + 2;
        let end = start + card[start..].find("\r\n").unwrap();
        card.replace_range(start..end, "N:;;;;");
    }
    // What PM never shows of a note.
    if r.below(3) == 0 {
        card = card.replacen("\r\nNOTE:", "\r\nNOTE:\u{200F}a\tb ", 1);
    }
    if r.below(4) == 0 {
        card = card.replacen("\r\nNOTE:", "\r\nNOTE;CHARSET=UTF-8:", 1);
    }
    card
}

/// An address of PM's edited as the page saves one: as one text, its parts worked out from it.
fn as_text(r: &mut Rng, d: &mut CardDetail) {
    let Some(parts) = d.parts.as_ref().and_then(Value::as_object).cloned() else {
        d.value = format!("{} New Street", r.below(90));
        return;
    };
    let keys: Vec<&String> = parts.keys().collect();
    let key = r.pick(&keys).clone();
    let part = parts[&key].as_str().unwrap().to_string();
    let changed = r.pick(&[format!("{part} West"), format!("New {part}"), String::new()]);
    let value = clean_multiline(&d.value.replacen(&part, &changed, 1));
    if value.is_empty() {
        return;
    }
    let parts = address_parts_edited(&parts, &d.value, &value);
    d.value = parts.as_ref().map_or(value, address_value);
    d.parts = parts.map(Value::Object);
}

/// Bring into PM what the card says beyond what the two agreed on, as the read after a write does.
fn learn(pm: &mut Pm, agreed: &str, after: &str) {
    let (base, theirs) = (read_card(agreed).unwrap(), read_card(after).unwrap());
    let side = |card| Side {
        card,
        starred: false,
        src_keys: &[],
    };
    let mine = Side {
        src_keys: &pm.keys,
        ..side(&pm.card)
    };
    let found = merge(Some(&side(&base)), &mine, &side(&theirs), &[], "now");
    let mut gone = Vec::new();
    for change in found.apply {
        match change {
            Apply::EditItem { row, to, .. } => pm.card.details[row] = to,
            Apply::RemoveItem { row } => gone.push(row),
            _ => {}
        }
    }
    gone.sort_unstable();
    for row in gone.into_iter().rev() {
        pm.card.details.remove(row);
        pm.keys.remove(row);
    }
}

/// Whether a detail is the first of its kind to say what it says, of those asked about. The same
/// number, email or date twice under two labels is paired without regard to the labels, which sends an
/// extra write: that is fixed with the pairing, not here, so this test doesn't make the case.
fn first_to_say_it() -> impl FnMut(&CardDetail) -> bool {
    let mut seen = Vec::new();
    move |d| {
        let said = (
            d.kind.clone(),
            value_key(&d.kind, &d.value, d.parts.as_ref()),
        );
        let new = !seen.contains(&said);
        seen.push(said);
        new
    }
}

/// Whatever card a person has and whatever is changed on it in PM: each line PM doesn't write is on
/// the card still, byte for byte and in order; nothing is asked of a card this plain; and what is sent
/// once leaves nothing to send.
#[test]
fn any_change_to_any_card_reads_back_and_keeps_the_rest() {
    let seeds = std::env::var("PM_SIM_SEEDS").map_or(2_000, |n| n.parse().unwrap());
    for seed in 1..=seeds {
        let mut r = Rng((seed as u64).wrapping_mul(0x9E37_79B9_7F4A_7C15) | 1);
        // A card PM made, with lines it doesn't model strewn over it.
        let mut person = Card {
            given_name: r.pick(&["Dee", "Cy", "O'Neil; x"]).into(),
            family_name: r.pick(&["", "Example"]).into(),
            display_name: "Dee".into(),
            notes: r.pick(&["", "line\nbreak"]).into(),
            born_on: r.pick(&[None, Some("--04-15".to_string())]),
            ..Default::default()
        };
        for _ in 0..r.below(8) {
            person.details.push(any_detail(&mut r));
        }
        // Someone who is a company.
        if r.below(8) == 0 {
            (person.given_name, person.family_name) = Default::default();
            person.display_name = "Acme".into();
            person.details.retain(|d| d.kind != "work");
            person.details.push(detail("work", "", "Acme"));
        }
        let mut first = first_to_say_it();
        person.details.retain(|d| first(d));
        let made = plan::new_card("11111111-2222", &person).unwrap();
        assert!(!made.left_out, "seed {seed}");
        let odd = "X-ODD;a=\"b;c\":one\\, two\r\n  three\r\n\tfour\r\nitem9.X-ABODD:x\r\n";
        let photo = "PHOTO;ENCODING=b:/9j/4AAQ\r\n SkZJRg==\r\n";
        // (A value can say "END:VCARD" too: only the last line is the end.)
        let body = made.text.strip_suffix("END:VCARD\r\n").unwrap();
        let body = body.replacen("\r\nUID:", &format!("\r\n{odd}UID:"), 1);
        let fresh = reshaped(&mut r, format!("{body}{photo}END:VCARD\r\n"), &person);
        let mut pm = Pm::holding(&fresh);
        for _ in 0..1 + r.below(5) {
            match (r.below(12), pm.card.details.len()) {
                (0, n) if n > 0 => {
                    let at = r.below(n);
                    pm.card.details.remove(at);
                    pm.keys.remove(at);
                }
                (1 | 2, n) if n > 0 => {
                    // The same kind of thing, said differently. (A title with no company is a
                    // custom field, which no detail made here is.)
                    let at = r.below(n);
                    let kind = pm.card.details[at].kind.clone();
                    if kind != "custom" {
                        let new =
                            std::iter::repeat_with(|| any_detail(&mut r)).find(|d| d.kind == kind);
                        pm.card.details[at] = new.unwrap();
                    }
                }
                (3, _) => pm.card.given_name = r.pick(&["Di", "a;b,c\\d", ""]).into(),
                (4, _) => {
                    let added = format!("{} and more", pm.card.notes).trim().to_string();
                    pm.card.notes = r.pick(&[String::new(), "Other, words;\nhere".into(), added]);
                }
                (5, _) => pm.card.born_on = r.pick(&[None, Some("1990-01-02".to_string())]),
                (6, _) => pm.card.family_name = r.pick(&["", "New"]).into(),
                (7, _) => pm.card.name_prefix = r.pick(&["", "Dr."]).into(),
                (8, _) => {
                    // A rename: PM's own name for them alone.
                    pm.card.display_name = r.pick(&["Bo", "The plumber"]).into();
                }
                (9 | 10, n) if n > 0 => {
                    let addresses: Vec<usize> = (0..n)
                        .filter(|&i| pm.card.details[i].kind == "address")
                        .collect();
                    if !addresses.is_empty() {
                        let at = r.pick(&addresses);
                        as_text(&mut r, &mut pm.card.details[at]);
                    }
                }
                _ => {
                    let new = any_detail(&mut r);
                    pm.add(0, new);
                }
            }
        }
        // PM keeps a person's details by kind.
        let mut rows: Vec<_> = pm.card.details.into_iter().zip(pm.keys).collect();
        rows.sort_by(|a, b| a.0.kind.cmp(&b.0.kind));
        let mut first = first_to_say_it();
        rows.retain(|(d, _)| first(d));
        (pm.card.details, pm.keys) = rows.into_iter().unzip();

        let changes = pm.owes(&fresh);
        let planned = plan::update_with(&fresh, &changes, &pm.known());
        let asked: Vec<String> = planned.asked.iter().map(|&i| words(&changes[i])).collect();
        assert!(asked.is_empty(), "seed {seed}: {asked:?} of\n{fresh}");
        let agreed = planned.agreed;
        let after = planned.text.unwrap_or_else(|| fresh.clone());
        let at = after
            .find(odd)
            .unwrap_or_else(|| panic!("seed {seed}: an odd line"));
        assert!(after[at..].contains(photo), "seed {seed}: the photo");
        let long = after.split("\r\n").filter(|l| l.len() > 75).count();
        assert_eq!(long, 0, "seed {seed}: folded");
        if let Some(agreed) = agreed {
            learn(&mut pm, &agreed, &after);
        }
        pm.agree();
        let again = plan::update_with(&after, &pm.owes(&after), &pm.known());
        assert!(again.asked.is_empty(), "seed {seed}: a question");
        let more = again
            .text
            .map(|text| (only_in(&after, &text), only_in(&text, &after)));
        assert_eq!(more, None, "seed {seed}: sent twice after\n{fresh}");
    }
}

/// A social profile as an iPhone writes it (#1307).
const SOCIAL: &str = "BEGIN:VCARD\r\nVERSION:3.0\r\nN:Example;Dee;;;\r\nFN:Dee Example\r\n\
X-SOCIALPROFILE;type=INSTAGRAM;x-user=dee.example;x-userid=42:x-apple:dee.example\r\n\
UID:66666666-7777-8888-9999-000000000000\r\nEND:VCARD\r\n";

#[test]
fn an_iphone_s_social_box_takes_another_name_and_keeps_its_form() {
    let mut pm = Pm::holding(SOCIAL);
    let row = pm.detail("web", 0);
    assert_eq!(row.value, "https://www.instagram.com/dee.example/");
    row.value = "https://www.instagram.com/dee.new/".into();
    let changes = pm.owes(SOCIAL);
    let planned = plan::update(SOCIAL, &changes);
    assert!(planned.asked.is_empty());
    let after = planned.text.expect("the card changes");
    assert_eq!(
        only_in(&after, SOCIAL),
        ["X-SOCIALPROFILE;type=INSTAGRAM;x-user=dee.new:x-apple:dee.new"]
    );
    // It reads back as what PM holds: the same row, not a second one.
    assert!(read_card(&after).unwrap().details == pm.card.details);
}

#[test]
fn a_text_that_is_no_profile_stays_out_of_the_social_box() {
    for value in ["dee on insta", "https://example.org/dee"] {
        let mut pm = Pm::holding(SOCIAL);
        pm.detail("web", 0).value = value.into();
        let planned = plan::update(SOCIAL, &pm.owes(SOCIAL));
        assert!(planned.text.is_none(), "{value}");
    }
    // Nor is the box's label PM's to change: it is the network.
    let mut pm = Pm::holding(SOCIAL);
    pm.detail("web", 0).label = "Photos".into();
    assert!(plan::update(SOCIAL, &pm.owes(SOCIAL)).text.is_none());
}

#[test]
fn a_social_row_added_or_taken_away_in_pm_reads_back_the_same() {
    let mut pm = Pm::holding(SOCIAL);
    let added = [
        detail(
            "web",
            "LinkedIn",
            "https://www.linkedin.com/in/dee-example/",
        ),
        detail("web", "WhatsApp", "https://wa.me/442079460000"),
    ];
    pm.card.details.extend(added.clone());
    let after = plan::update(SOCIAL, &pm.owes(SOCIAL)).text.expect("added");
    // Each comes back once, under its network's name, as the address PM holds.
    let read = read_card(&after).unwrap().details;
    for row in &added {
        let same = |d: &&CardDetail| d.label == row.label && d.value == row.value;
        assert_eq!(read.iter().filter(same).count(), 1, "{after}");
    }
    assert_eq!(read.len(), 3, "{after}");

    let mut pm = Pm::holding(SOCIAL);
    pm.remove("web", 0);
    let after = plan::update(SOCIAL, &pm.owes(SOCIAL)).text.expect("taken");
    assert!(!after.contains("X-SOCIALPROFILE"), "{after}");
}
