// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

//! What a new card says, and what it never does. (A changed card's rules are `patch_tests.rs`'s.)

use serde_json::json;

use super::*;
use crate::people::vcard::parse_vcf;

const IDENT: &str = "11111111-2222-3333-4444-555555555555";

fn detail(kind: &str, label: &str, value: &str) -> CardDetail {
    CardDetail {
        kind: kind.into(),
        label: label.into(),
        value: value.into(),
        ..Default::default()
    }
}

#[test]
fn a_new_card_holds_what_icloud_can_and_nothing_pm_keeps_to_itself() {
    let person = Card {
        display_name: "Kite friend".into(),
        given_name: "Dee".into(),
        family_name: "Example".into(),
        born_on: Some("--04-15".into()),
        met_where: "The kite festival".into(),
        met_on: Some("2020-05-01".into()),
        notes: "Likes tea".into(),
        labels: vec!["Secret list".into()],
        details: vec![
            detail("custom", "Shoe size", "5"),
            detail("email", "home", "dee@example.org"),
            detail("former_name", "", "Dee Old"),
            detail("location", "", "Lisbon"),
            detail("nickname", "", "Deedee"),
            detail("nickname", "", "Dizzy"),
            detail("school", "", "Leeds"),
            CardDetail {
                to_date: Some("2020".into()),
                ..detail("work", "", "Old Co")
            },
            CardDetail {
                from_date: Some("2021".into()),
                is_current: true,
                parts: Some(json!({ "title": "Kite maker" })),
                ..detail("work", "", "Acme")
            },
        ],
        ident: Some(IDENT.into()),
        ..Default::default()
    };
    let made = new_card(IDENT, &person).unwrap();
    assert_eq!(made.name, format!("{IDENT}.vcf"));
    assert!(!made.left_out);
    let lines: Vec<&str> = made.text.split_terminator("\r\n").collect();
    assert_eq!(
        lines,
        [
            "BEGIN:VCARD",
            "VERSION:3.0",
            "N:Example;Dee;;;",
            // The name's parts, not the name PM alone calls them.
            "FN:Dee Example",
            &format!("UID:{IDENT}"),
            "BDAY;value=date;X-APPLE-OMIT-YEAR=1604:1604-04-15",
            "NOTE:Likes tea",
            "EMAIL;type=INTERNET;type=HOME:dee@example.org",
            "NICKNAME:Deedee",
            "ORG:Acme;",
            "TITLE:Kite maker",
            "END:VCARD",
        ]
    );
    // PM reads its own card as the person it is about.
    let read = parse_vcf(made.text.as_bytes());
    assert!(read.warnings.is_empty() && read.ignored.is_empty());
    assert_eq!(read.cards[0].ident.as_deref(), Some(IDENT));
}

#[test]
fn someone_with_no_name_is_called_what_pm_calls_them_and_a_company_shows_as_one() {
    let mut person = Card {
        display_name: "The plumber".into(),
        ..Default::default()
    };
    let text = new_card(IDENT, &person).unwrap().text;
    assert!(text.contains("\r\nN:;;;;\r\nFN:The plumber\r\n"));
    assert!(!text.contains("X-ABShowAs"));
    person.display_name = "Acme".into();
    person.details.push(detail("work", "", "Acme"));
    let text = new_card(IDENT, &person).unwrap().text;
    assert!(text.contains("\r\nFN:Acme\r\nX-ABShowAs:COMPANY\r\n"));
}

#[test]
fn a_cards_name_is_the_persons_id_and_only_an_id_can_be_one() {
    assert_eq!(card_name("ab-12").as_deref(), Some("ab-12.vcf"));
    for bad in ["", "a/b", "..", "a b", "a%2fb", "a?b", &"a".repeat(65)] {
        assert!(card_name(bad).is_none(), "{bad}");
        assert!(new_card(bad, &Card::default()).is_none());
    }
}

#[test]
fn only_a_change_icloud_has_a_place_for_counts_as_one_to_send() {
    let add = |d: CardDetail| Send::AddItem {
        row: 0,
        detail: d,
        primary: false,
    };
    let edit = |kind: &str, attr: &str| Send::EditItem {
        row: 0,
        kind: kind.into(),
        google_key: "k".into(),
        nth: 0,
        attrs: vec![attr.into()],
        to: detail(kind, "", "v"),
        primary: true,
    };
    let ended = CardDetail {
        to_date: Some("2020".into()),
        ..detail("work", "", "Old Co")
    };
    for (change, goes) in [
        (Send::Set(Single::Notes, None), true),
        (Send::Set(Single::Starred, Some("1".into())), false),
        (Send::AddLabel("Walks".into()), false),
        (Send::RemoveLabel("Walks".into()), false),
        (add(detail("email", "", "a@example.org")), true),
        (add(detail("date", "", "2019-05-01")), true),
        (add(detail("date", "", "2019")), false),
        (add(detail("custom", "", "x")), false),
        (add(detail("work", "", "Acme")), true),
        (add(ended), false),
        (edit("phone", "value"), true),
        (edit("phone", "primary"), true),
        (edit("date", "primary"), false),
        (edit("work", "current"), false),
        (edit("work", "parts.title"), true),
        (edit("school", "value"), false),
    ] {
        assert_eq!(could_send(&change), goes);
    }
}
