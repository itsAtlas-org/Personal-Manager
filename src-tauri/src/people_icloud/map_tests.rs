// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

use super::*;

fn crlf(lines: &[&str]) -> String {
    let mut out = lines.join("\r\n");
    out.push_str("\r\n");
    out
}

const RAMIT: &str = "11111111-2222-3333-4444-555555555555";
const DEE: &str = "66666666-7777-8888-9999-000000000000";

fn list_card() -> String {
    crlf(&[
        "BEGIN:VCARD",
        "VERSION:3.0",
        "PRODID:-//Apple Inc.//iPhone OS 18.0//EN",
        "N:Book Club;;;;",
        "FN:Book Club",
        "X-ADDRESSBOOKSERVER-KIND:group",
        "X-ADDRESSBOOKSERVER-MEMBER:urn:uuid:11111111-2222-3333-4444-555555555555",
        "X-ADDRESSBOOKSERVER-MEMBER:urn:uuid:66666666-7777-8888-9999-000000000000",
        "UID:aaaaaaaa-bbbb-cccc-dddd-eeeeeeeeeeee",
        "REV:2026-12-01T10:00:00Z",
        "END:VCARD",
    ])
}

fn person_card(uid: &str, name: &str) -> String {
    crlf(&[
        "BEGIN:VCARD",
        "VERSION:3.0",
        &format!("FN:{name}"),
        &format!("N:Example;{name};;;"),
        "EMAIL;type=INTERNET;type=HOME:someone@example.org",
        &format!("UID:{uid}"),
        "END:VCARD",
    ])
}

#[test]
fn an_apple_list_is_a_list_with_its_members_by_uid() {
    let text = list_card();
    assert!(is_group_card(&text));
    let g = read_group("/1/card/book.vcf", Some("\"e1\""), &text).expect("a list");
    assert_eq!(g.path, "/1/card/book.vcf");
    assert_eq!(g.etag.as_deref(), Some("\"e1\""));
    assert_eq!(g.name, "Book Club");
    assert_eq!(g.members, vec![RAMIT.to_string(), DEE.to_string()]);
    // A person card is no list, and a list card is no person.
    assert!(!is_group_card(&person_card(RAMIT, "Ramit")));
    assert!(read_group("/p.vcf", None, &person_card(RAMIT, "Ramit")).is_none());
    assert!(read_person("/g.vcf", None, &text).is_none_or(|m| m.card.is_none()));
}

#[test]
fn a_list_is_read_whatever_the_case_the_group_prefix_or_the_spelling() {
    // vCard 4's own spelling, a lower-case kind, a `UID` for a bare member, a prefixed property.
    let text = crlf(&[
        "BEGIN:VCARD",
        "VERSION:4.0",
        "fn:Walking Group",
        "item1.kind:Group",
        "MEMBER:urn:uuid:AAAA-BBBB",
        "member:cccc-dddd",
        "MEMBER:URN:UUID:aaaa-bbbb",
        "END:VCARD",
    ]);
    assert!(is_group_card(&text));
    let g = read_group("/g.vcf", None, &text).unwrap();
    assert_eq!(g.name, "Walking Group");
    // Lower-cased, sorted, and each member once.
    assert_eq!(g.members, vec!["aaaa-bbbb".to_string(), "cccc-dddd".into()]);
}

#[test]
fn a_list_name_can_be_folded_escaped_or_only_in_n() {
    let folded = crlf(&[
        "BEGIN:VCARD",
        "FN:Book\\, Film",
        " and Walking",
        "X-ADDRESSBOOKSERVER-KIND:group",
        "END:VCARD",
    ]);
    // A continuation line joins the one before with its first space dropped.
    assert_eq!(
        read_group("/g.vcf", None, &folded).unwrap().name,
        "Book, Filmand Walking"
    );
    let only_n = crlf(&[
        "BEGIN:VCARD",
        "N:Cousins;;;;",
        "X-ADDRESSBOOKSERVER-KIND:group",
        "END:VCARD",
    ]);
    assert_eq!(read_group("/g.vcf", None, &only_n).unwrap().name, "Cousins");
    // A list with no name at all can't be called anything: it is skipped, not made up.
    let nameless = crlf(&[
        "BEGIN:VCARD",
        "X-ADDRESSBOOKSERVER-KIND:group",
        "X-ADDRESSBOOKSERVER-MEMBER:urn:uuid:aaaa",
        "END:VCARD",
    ]);
    assert!(read_group("/g.vcf", None, &nameless).is_none());
}

#[test]
fn only_a_group_says_group() {
    // `individual` (some exporters write the Apple line on people) is still a person.
    let individual = crlf(&[
        "BEGIN:VCARD",
        "FN:Dee Example",
        "X-ADDRESSBOOKSERVER-KIND:individual",
        "END:VCARD",
    ]);
    assert!(!is_group_card(&individual));
    assert!(read_person("/p.vcf", None, &individual)
        .and_then(|m| m.card)
        .is_some());
    // A long line (a photo) is never taken for the kind line, and a continuation never is.
    let long = format!("PHOTO;ENCODING=b:{}", "A".repeat(500));
    let photo = crlf(&[
        "BEGIN:VCARD",
        "FN:Dee Example",
        &long,
        " KIND:group",
        "END:VCARD",
    ]);
    assert!(!is_group_card(&photo));
}

#[test]
fn a_person_card_maps_with_its_uid_and_etag_and_no_lists_yet() {
    let m = read_person("/1/card/dee.vcf", Some("\"v2\""), &person_card(DEE, "Dee")).unwrap();
    assert_eq!(m.resource_name, "/1/card/dee.vcf");
    assert_eq!(m.etag.as_deref(), Some("\"v2\""));
    assert_eq!(m.ident.as_deref(), Some(DEE));
    assert!(m.contact_id.is_none() && m.previous_names.is_empty());
    assert!(!m.deleted && !m.starred && !m.may_be_cut);
    assert!(m.groups.is_empty());
    let card = m.card.expect("a card");
    assert_eq!(card.display_name, "Dee");
    assert_eq!(card.ident.as_deref(), Some(DEE));
    assert_eq!(card.details.len(), 1);
}

#[test]
fn a_card_with_nothing_to_call_it_by_maps_without_a_card_and_text_that_is_no_card_does_not_map() {
    let nameless = crlf(&["BEGIN:VCARD", "VERSION:3.0", "UID:x", "END:VCARD"]);
    let m = read_person("/p.vcf", None, &nameless).expect("an entry, with no card");
    assert!(m.card.is_none());
    assert!(read_person("/p.vcf", None, "<html>not a card</html>").is_none());
    assert!(read_person("/p.vcf", None, "").is_none());
}

#[test]
fn a_deleted_entry_names_only_its_path() {
    let m = deleted("/1/card/gone.vcf");
    assert!(m.deleted && m.card.is_none() && m.ident.is_none() && m.etag.is_none());
    assert_eq!(m.resource_name, "/1/card/gone.vcf");
}

#[test]
fn a_person_is_in_the_lists_whose_members_name_their_uid() {
    let lists = vec![
        read_group("/g/book.vcf", None, &list_card()).unwrap(),
        read_group(
            "/g/walk.vcf",
            None,
            &crlf(&[
                "BEGIN:VCARD",
                "FN:Walking",
                "X-ADDRESSBOOKSERVER-KIND:group",
                "X-ADDRESSBOOKSERVER-MEMBER:urn:uuid:66666666-7777-8888-9999-000000000000",
                "END:VCARD",
            ]),
        )
        .unwrap(),
    ];
    // Whatever case the person's own UID is written in.
    assert_eq!(
        in_lists(Some(&RAMIT.to_ascii_uppercase()), &lists),
        vec!["/g/book.vcf"]
    );
    assert_eq!(
        in_lists(Some(DEE), &lists),
        vec!["/g/book.vcf", "/g/walk.vcf"]
    );
    assert!(in_lists(Some("not-a-member"), &lists).is_empty());
    assert!(in_lists(None, &lists).is_empty());
    // A person whose own UID is written as a urn (vCard 4's way) is the member the list names.
    assert_eq!(
        in_lists(Some(&format!("urn:uuid:{RAMIT}")), &lists),
        vec!["/g/book.vcf"]
    );
    assert_eq!(
        in_lists(Some(&format!(" URN:UUID:{DEE} ")), &lists),
        vec!["/g/book.vcf", "/g/walk.vcf"]
    );
    assert!(in_lists(Some("urn:uuid:"), &lists).is_empty());
}

#[test]
fn a_list_keeps_at_most_the_members_pm_holds() {
    let mut lines = vec!["BEGIN:VCARD".to_string(), "FN:Everyone".to_string()];
    lines.push("X-ADDRESSBOOKSERVER-KIND:group".into());
    for i in 0..MEMBERS_MAX + 10 {
        lines.push(format!("X-ADDRESSBOOKSERVER-MEMBER:urn:uuid:m{i:06}"));
    }
    lines.push("END:VCARD".into());
    let text = lines.join("\r\n");
    let g = read_group("/g.vcf", None, &text).unwrap();
    assert_eq!(g.members.len(), MEMBERS_MAX);
}
