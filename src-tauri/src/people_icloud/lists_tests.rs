// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

//! A list's card changed and made, on invented lists in the shape Apple writes them.

use super::super::map::{in_lists, is_group_card};
use super::*;

const ANA: &str = "0A1B2C3D-0000-1111-2222-333333333333";
const BEN: &str = "11111111-2222-3333-4444-555555555555:ABPerson";
const CAL: &str = "feedfacefeedfacefeedfacefeedface";

/// A list as Apple might have it: a line PM has no word for, folded, on either side of the members, and
/// one member twice.
const BOOK_CLUB: &str =
    "BEGIN:VCARD\r\nVERSION:3.0\r\nPRODID:-//Apple Inc.//iCloud Web Address Book//EN\r\n\
N:Book Club;;;;\r\nFN:Book Club\r\nX-ODD;a=\"b;c\":one\\, two\r\n  three\r\n\
X-ADDRESSBOOKSERVER-KIND:group\r\n\
X-ADDRESSBOOKSERVER-MEMBER:urn:uuid:0A1B2C3D-0000-1111-2222-333333333333\r\n\
X-ADDRESSBOOKSERVER-MEMBER:urn:uuid:11111111-2222-3333-4444-555555555555:ABPe\r\n rson\r\n\
X-ADDRESSBOOKSERVER-MEMBER:urn:uuid:0a1b2c3d-0000-1111-2222-333333333333\r\n\
REV:2026-12-01T10:00:00Z\r\nUID:list-1\r\nEND:VCARD\r\n";

fn one(who: &str) -> Vec<String> {
    vec![who.to_string()]
}

#[test]
fn someone_put_on_is_one_line_more() {
    let new = change(
        BOOK_CLUB,
        &Change {
            put_on: &one(CAL),
            ..Change::default()
        },
    );
    let line = format!("X-ADDRESSBOOKSERVER-MEMBER:urn:uuid:{CAL}\r\nREV:");
    assert!(new.unwrap() == BOOK_CLUB.replace("REV:", &line));
}

/// Every line that names them, however their card or the list writes the id, and none beside.
#[test]
fn someone_taken_off_takes_their_lines_alone() {
    let without = |who: &str| {
        let off = one(who);
        let change = Change {
            take_off: &off,
            ..Change::default()
        };
        super::change(BOOK_CLUB, &change).unwrap()
    };
    let ana = "X-ADDRESSBOOKSERVER-MEMBER:urn:uuid:0A1B2C3D-0000-1111-2222-333333333333\r\n";
    let left = BOOK_CLUB
        .replace(ana, "")
        .replace(&ana.replace("0A1B2C3D", "0a1b2c3d"), "");
    assert!(without(ANA) == left);
    let ben = "X-ADDRESSBOOKSERVER-MEMBER:urn:uuid:11111111-2222-3333-4444-555555555555:ABPe\r\n rson\r\n";
    assert!(without(BEN) == BOOK_CLUB.replace(ben, ""));
}

#[test]
fn what_is_so_already_changes_nothing() {
    let (ana, cal) = (one(&ANA.to_lowercase()), one(CAL));
    let so = Change {
        name: Some("Book Club"),
        put_on: &ana,
        take_off: &cal,
    };
    assert!(change(BOOK_CLUB, &so).unwrap() == BOOK_CLUB);
}

#[test]
fn a_rename_writes_the_name_where_the_card_says_it() {
    let renamed = |card: &str, name: &str| {
        let change = Change {
            name: Some(name),
            ..Change::default()
        };
        super::change(card, &change)
    };
    let new = renamed(BOOK_CLUB, "Books; and, more").unwrap();
    let wanted = BOOK_CLUB
        .replace("N:Book Club;;;;", "N:Books\\; and\\, more;;;;")
        .replace("FN:Book Club", "FN:Books\\; and\\, more");
    assert!(new == wanted);
    // An `N` that says something else is left alone, and one name of two is nobody's to choose.
    let other = BOOK_CLUB.replace("N:Book Club;;;;", "N:Example;Club;;;");
    let new = renamed(&other, "Readers").unwrap();
    assert!(new == other.replace("FN:Book Club", "FN:Readers"));
    let twice = BOOK_CLUB.replace("FN:Book Club", "FN:Book Club\r\nFN:Books");
    assert!(renamed(&twice, "Readers").is_none());
    // A name that wouldn't read back as itself.
    assert!(renamed(BOOK_CLUB, " Readers").is_none());
}

#[test]
fn a_card_pm_does_not_edit_is_not_changed() {
    let cal = one(CAL);
    let put_on = Change {
        put_on: &cal,
        ..Change::default()
    };
    for card in [
        BOOK_CLUB.replace("VERSION:3.0", "VERSION:4.0"),
        BOOK_CLUB.replace("X-ADDRESSBOOKSERVER-KIND:group\r\n", ""),
        BOOK_CLUB.replace("X-ODD;", "X-ODD;CHARSET=latin1;"),
        BOOK_CLUB.replace("END:VCARD\r\n", ""),
        format!("{BOOK_CLUB}{BOOK_CLUB}"),
        String::new(),
    ] {
        assert!(change(&card, &put_on).is_none());
    }
    // Nobody can be named by an id that would break the line.
    for bad in ["", "a b", "a\r\nTEL:1", "a,b", "caf\u{e9}"] {
        assert!(member(Some(bad)).is_none());
    }
    assert!(member(None).is_none());
    assert_eq!(member(Some(" URN:UUID:Ab-1 ")).as_deref(), Some("Ab-1"));
    assert_eq!(member(Some(BEN)).as_deref(), Some(BEN));
}

/// Lines that end in a bare LF keep doing so, a new one included.
#[test]
fn a_cards_own_line_ends_are_kept() {
    let cal = one(CAL);
    let put_on = Change {
        put_on: &cal,
        ..Change::default()
    };
    let lf = BOOK_CLUB.replace("\r\n", "\n");
    let new = change(&lf, &put_on).unwrap();
    assert!(new == change(BOOK_CLUB, &put_on).unwrap().replace("\r\n", "\n"));
}

#[test]
fn a_new_list_reads_back_as_itself() {
    let people = [ANA.to_string(), BEN.into(), ANA.to_lowercase()];
    let card = new_list("0123456789abcdef0123456789abcdef", "Tea, mostly", &people).unwrap();
    assert!(is_group_card(&card));
    let list = read_group("/book/l.vcf", None, &card).unwrap();
    assert_eq!((list.name.as_str(), list.members.len()), ("Tea, mostly", 2));
    assert_eq!(in_lists(Some(BEN), &[list]), ["/book/l.vcf"]);
    assert!(card.contains("\r\nN:Tea\\, mostly;;;;\r\nFN:Tea\\, mostly\r\n"));
    assert!(card.lines().all(|l| l.len() <= 75));
    // And PM can change what it made.
    let cal = one(CAL);
    let put_on = Change {
        put_on: &cal,
        ..Change::default()
    };
    assert!(change(&card, &put_on).unwrap().contains(CAL));
    assert!(new_list("id", "", &people).is_none());
}
