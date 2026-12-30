// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

use super::*;

const LIST: &str = "\u{feff}Things worth a look\r\n\r\n\
    ENTRY 2026-12-30: A quieter fan\r\nLink: https://example.org/fan\r\nType: idea\r\n\
    Says: A slower fan moves the same air.\r\nIt needs a larger blade.\r\nWhy for me: the shed is loud\r\n\
    Check: read once\r\nSource: a talk\r\n\r\nA stray line.\r\n\r\n\
    ENTRY 28-12-2026: Knots for the boat\r\nSays: Three are enough.\r\n";

fn entries(text: &str) -> Vec<Entry> {
    read(text, true).1
}

fn known(text: &str) -> Vec<Known> {
    compare(&[], entries(text))
        .into_iter()
        .zip(1..)
        .map(|(m, id)| Known {
            id,
            key: m.key,
            entry: m.entry,
        })
        .collect()
}

/// The titles of what is new in `now`, for someone who has read `before`.
fn new_in(before: &str, now: &str) -> Vec<String> {
    compare(&known(before), entries(now))
        .into_iter()
        .filter(|m| m.was.is_none())
        .map(|m| m.entry.title)
        .collect()
}

#[test]
fn an_entry_and_its_lines_are_read() {
    let (layout, found) = read(LIST, true);
    assert_eq!(layout, Layout::Entries);
    assert_eq!(found.len(), 2);
    assert_eq!(
        found[0],
        Entry {
            title: "A quieter fan".into(),
            day: Some("2026-12-30".into()),
            link: Some("https://example.org/fan".into()),
            kind: "idea".into(),
            says: "A slower fan moves the same air. It needs a larger blade.".into(),
            why: "the shed is loud".into(),
            check: "read once".into(),
            source: "a talk".into(),
        }
    );
    assert_eq!(found[1].day.as_deref(), Some("2026-12-28"));
}

#[test]
fn the_first_line_is_read_as_people_write_it() {
    for (line, day, title) in [
        ("ENTRY 2026-12-30: A", Some("2026-12-30"), "A"),
        ("## **ENTRY 30-12-2026: A: b**", Some("2026-12-30"), "A: b"),
        ("ENTRY 30 December 2026: A", Some("2026-12-30"), "A"),
        ("Entry Dec 30, 2026: A", Some("2026-12-30"), "A"),
        ("ENTRY 2026-12-30 21:45: A", Some("2026-12-30"), "A"),
        ("ENTRY no date: A", None, "A"),
    ] {
        let (found, shown) = begins(line).unwrap_or_else(|| panic!("{line}"));
        assert_eq!(found.map(|d| d.to_string()).as_deref(), day, "{line}");
        assert_eq!(shown, title, "{line}");
    }
    for line in [
        "Entry requirements: two photos",
        "ENTRY FORM",
        "An ENTRY 2026-12-30: A",
        "entrée 2026: A",
    ] {
        assert!(begins(line).is_none(), "{line}");
    }
}

#[test]
fn only_a_web_address_becomes_a_link() {
    for bad in [
        "javascript:alert(1)",
        "file:///etc/passwd",
        "https://bank.example@evil.example/",
        "example.org",
        "",
    ] {
        assert_eq!(web_link(bad), None, "{bad}");
    }
    assert_eq!(
        web_link("https://example.org/a (a talk)").as_deref(),
        Some("https://example.org/a")
    );
}

#[test]
fn what_is_kept_is_plain_and_short() {
    let long = "word ".repeat(5_000);
    let text = format!("ENTRY 2026-12-30: A\u{202e}B\u{7}\nSays: {long}\n");
    let one = &entries(&text)[0];
    assert_eq!(one.title, "AB");
    assert!(one.says.chars().count() <= WORDS_CHARS);
    assert!(one.says.ends_with('…'));
}

#[test]
fn without_the_layout_headings_are_read_and_then_paragraphs() {
    let (layout, found) = read("# One\ntext\n```\n# no\n```\n## Two\nmore\n", false);
    assert_eq!(layout, Layout::Headings);
    let titles: Vec<_> = found.iter().map(|e| e.title.as_str()).collect();
    assert_eq!(titles, ["One", "Two"]);

    let (layout, found) = read("- First thing\n- Second thing\n\nLabel\n", true);
    assert_eq!(layout, Layout::Paragraphs);
    let titles: Vec<_> = found.iter().map(|e| e.title.as_str()).collect();
    assert_eq!(titles, ["First thing", "Second thing"]);

    let wrapped = read("A line that\ngoes on.\n\nAnother one.\n", false).1;
    let titles: Vec<_> = wrapped.iter().map(|e| e.title.as_str()).collect();
    assert_eq!(titles, ["A line that goes on.", "Another one."]);
}

#[test]
fn a_new_entry_is_found_wherever_it_stands() {
    let on_top = LIST.replacen(
        "ENTRY",
        "ENTRY 2026-12-31: Paint\nSays: Two coats.\n\nENTRY",
        1,
    );
    assert_eq!(new_in(LIST, &on_top), ["Paint"]);
    let below = format!("{LIST}\nENTRY 2026-12-31: Paint\nSays: Two coats.\n");
    assert_eq!(new_in(LIST, &below), ["Paint"]);
    assert!(new_in(LIST, LIST).is_empty());
}

#[test]
fn moved_and_edited_entries_are_the_same_ones() {
    let a = "ENTRY 2026-12-01: The first of them\nLink: https://example.org/1\nSays: one two three four\n\n";
    let b = "ENTRY 2026-12-02: The second\nSays: five six seven eight nine ten\n\n";
    let before = format!("{a}{b}");
    assert!(new_in(&before, &format!("{b}{a}")).is_empty(), "moved");
    let retitled = before.replace("The first of them", "Something else entirely");
    assert!(new_in(&before, &retitled).is_empty(), "the link stayed");
    let redated = before.replace("2026-12-02", "2026-12-03");
    assert!(new_in(&before, &redated).is_empty(), "the title stayed");
    let reworded = before.replace("The second", "A second");
    assert!(new_in(&before, &reworded).is_empty(), "most words stayed");
    let other = before.replace(b, "ENTRY 2026-12-05: Paint\nSays: Two coats.\n");
    assert_eq!(new_in(&before, &other), ["Paint"]);
}

#[test]
fn the_same_entry_twice_is_two() {
    let one = "ENTRY 2026-12-01: Water the plants\n";
    let twice = compare(&[], entries(&one.repeat(2)));
    assert_ne!(twice[0].key, twice[1].key);
    assert_eq!(new_in(one, &one.repeat(2)), ["Water the plants"]);
}

#[test]
fn a_very_large_document_is_split_and_cut() {
    let text: String = (0..ENTRIES_MOST + 500)
        .map(|n| format!("ENTRY 2026-12-01: Thing {n}\nSays: about {n}\n\n"))
        .collect();
    let all = entries(&text);
    assert_eq!(all.len(), ENTRIES_MOST);
    assert_eq!(all[0].title, "Thing 0");
    let kept = known(&text);
    let on_top = format!("ENTRY 2026-12-02: Newest\n\n{text}");
    let new: Vec<_> = compare(&kept, entries(&on_top))
        .into_iter()
        .filter(|m| m.was.is_none())
        .map(|m| m.entry.title)
        .collect();
    assert_eq!(new, ["Newest"]);
}
