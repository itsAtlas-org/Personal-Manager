// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

//! Every name, number and message is invented. The shapes are the ones other people's readers describe, for an
//! iPhone and for Android, in several languages.

use std::io::Write;

use super::*;
use crate::chat_documents::markdown;

fn today() -> NaiveDate {
    NaiveDate::from_ymd_opt(2026, 12, 31).unwrap()
}

fn read_as(file: &str, text: &str) -> Chat {
    parse(text, file, today()).expect("a chat")
}

fn chat(text: &str) -> Chat {
    read_as("WhatsApp Chat with Ada Example", text)
}

fn shown(chat: &Chat) -> String {
    markdown(chat.said(&chat.messages, chat.orders[0], &[]), None)
}

fn said(chat: &Chat) -> Vec<(&str, &str)> {
    chat.messages
        .iter()
        .map(|m| (chat.names[m.from].as_str(), m.words.as_str()))
        .collect()
}

const ANDROID: &str = "31/01/2026, 10:15 - Messages and calls are end-to-end encrypted. Learn more.
31/01/2026, 10:15 - Ada Example: hello
and a second line

- and a list
31/01/2026, 10:16 - Ben Example: <Media omitted>
01/02/2026, 09:00 - Ben Example: IMG-20260201-WA0003.jpg (file attached)
the view
01/02/2026, 09:01 - Ada Example: see report.pdf (the new one)
01/02/2026, 09:02 - Ada Example changed the subject to \"Trip: Rome\"
";

const IPHONE: &str = "\u{feff}[31.01.26, 22:15:32] Ada Example: \u{200e}Nachrichten und Anrufe sind Ende-zu-Ende-verschlüsselt.\r
[31.01.26, 22:15:40] Ada Example: hallo\r
\u{200e}[31.01.26, 22:16:01] Ben Example: \u{200e}Bild weggelassen\r
[01.02.26, 09:00:00] ~\u{202f}Ben Example: schön \u{200e}<Diese Nachricht wurde bearbeitet.>\r
\u{200e}[01.02.26, 09:01:00] Ben Example: \u{200e}<Anhang: 00000012-PHOTO-2026-02-01-09-01-00.jpg>\r
\u{200e}[01.02.26, 09:02:00] Ada Example: \u{200e}Verpasster Sprachanruf\r
\u{200e}[01.02.26, 09:03:00] Ada Example: \u{200e}Standort: https://maps.example.com/?q=1,2\r
";

#[test]
fn an_android_chat_in_english() {
    let chat = chat(ANDROID);
    assert_eq!(chat.name, "Ada Example");
    assert!(!chat.is_group());
    assert_eq!(chat.names, ["Ada Example", "Ben Example"]);
    assert_eq!(chat.with_files(), 2);
    assert_eq!(chat.orders, [Order::DayFirst]);
    assert_eq!(
        shown(&chat),
        "\n## 31-01-2026\n\n**Ada Example** (10:15) hello\\\nand a second line\\\n\\- and a list\n\
         \n**Ben Example** (10:16) \\[Media omitted]\n\
         \n## 01-02-2026\n\n**Ben Example** (09:00) \\[IMG-20260201-WA0003.jpg]\\\nthe view\n"
            .replace("]\\\nthe view", "] the view")
            + "\n**Ada Example** (09:01) see report.pdf (the new one)\n"
    );
    assert_eq!(chat.title(), "WhatsApp with Ada Example");
}

#[test]
fn an_iphone_chat_in_german() {
    let chat = read_as("WhatsApp Chat - Ada Example", IPHONE);
    assert_eq!(chat.name, "Ada Example");
    assert_eq!(chat.orders, [Order::DayFirst]);
    assert_eq!(
        said(&chat),
        [
            ("Ada Example", "hallo"),
            ("Ben Example", "[Bild weggelassen]"),
            ("Ben Example", "schön"),
            ("Ben Example", "[00000012-PHOTO-2026-02-01-09-01-00.jpg]"),
            ("Ada Example", "Standort: https://maps.example.com/?q=1,2"),
        ]
    );
    assert_eq!(chat.with_files(), 2);
    assert!(shown(&chat).contains("(22:15) hallo"));
}

#[test]
fn a_group_has_its_name_from_the_file_or_from_itself() {
    let text = "[1/31/26, 9:15:32\u{202f}AM] Hiking: \u{200e}Ada created this group\n\
                [1/31/26, 9:16:00\u{202f}AM] Ada: one\n\
                [1/31/26, 12:16:00\u{202f}PM] +44 7700 900123: two\n\
                [1/31/26, 12:17:00\u{202f}AM] Cy: three\n";
    let chat = read_as("_chat", text);
    assert_eq!(chat.name, "Hiking");
    assert!(chat.is_group());
    assert_eq!(chat.names, ["Ada", "+44 7700 900123", "Cy"]);
    assert_eq!(chat.orders, [Order::MonthFirst]);
    assert_eq!(chat.title(), "WhatsApp group Hiking");
    let hours: Vec<_> = chat.messages.iter().map(|m| m.written.hour).collect();
    assert_eq!(hours, [9, 12, 0]);

    for file in [
        "WhatsApp Chat - Trip 2026",
        "WhatsApp Chat with Trip 2026",
        "WhatsApp-Chat mit Trip 2026 (1)",
        "Chat de WhatsApp con Trip 2026.txt",
        "Discussion WhatsApp avec Trip 2026",
    ] {
        assert_eq!(read_as(file, text).name, "Trip 2026", "{file}");
    }
    let plain = "31/01/2026, 10:15 - Ada: one\n31/01/2026, 10:15 - Ben: two\n";
    assert_eq!(read_as("notes", plain).name, "Ada, Ben");
}

#[test]
fn clocks_and_dates_as_other_phones_write_them() {
    let at = |line: &str| {
        let chat = chat(line);
        chat.messages[0]
            .written
            .at(*chat.orders.last().unwrap())
            .format("%Y-%m-%d %H:%M")
            .to_string()
    };
    for (line, expected) in [
        ("31/1/26 22:15 - Ada: x", "2026-01-31 22:15"),
        ("31/1/26, 10:15 p.\u{a0}m. - Ada: x", "2026-01-31 22:15"),
        ("31/01/2026, 10:15 pm - Ada: x", "2026-01-31 22:15"),
        ("31/01/2026, 12:05 am - Ada: x", "2026-01-31 00:05"),
        ("31-01-2026 10:15 - Ada: x", "2026-01-31 10:15"),
        ("2026-01-31 10:15 - Ada: x", "2026-01-31 10:15"),
        ("31.01.26, 10.15 - Ada: x", "2026-01-31 10:15"),
        ("[2026/1/31 下午3:15:32] Ada: x", "2026-01-31 15:15"),
        ("[2026/1/31 中午12:15:32] Ada: x", "2026-01-31 12:15"),
        ("[2026/1/31 凌晨12:15:32] Ada: x", "2026-01-31 00:15"),
        ("३१/०१/२०२६, १०:१५ pm - Ada: x", "2026-01-31 22:15"),
        (
            "\u{200f}31\u{200f}/1\u{200f}/2026, 10:15 م - Ada: x",
            "2026-01-31 22:15",
        ),
    ] {
        assert_eq!(at(line), expected, "{line}");
    }
    let chat = chat("३१/०१/२०२६, १०:१५ - आदा: नमस्ते १२:३० - ठीक");
    assert_eq!(said(&chat), [("आदा", "नमस्ते १२:३० - ठीक")]);
}

#[test]
fn whether_the_day_or_the_month_comes_first_is_worked_out_or_asked() {
    let of = |days: &[&str]| {
        let lines: Vec<_> = days
            .iter()
            .map(|d| format!("{d}, 10:15 - Ada: x"))
            .collect();
        chat(&lines.join("\n")).orders
    };
    use Order::{DayFirst, MonthFirst};
    assert_eq!(of(&["03/04/26", "13/04/26"]), [DayFirst]);
    assert_eq!(of(&["03/04/26", "04/13/26"]), [MonthFirst]);
    // They have to go up.
    assert_eq!(of(&["03/04/26", "01/05/26"]), [DayFirst]);
    assert_eq!(of(&["03/04/26", "04/01/26"]), [MonthFirst]);
    // A message that came late isn't a step back.
    assert_eq!(
        of(&["03/04/26", "04/04/26", "03/04/26", "01/05/26"]),
        [DayFirst]
    );
    // Not after today.
    assert_eq!(of(&["01/02/27"]), [DayFirst, MonthFirst]);
    assert_eq!(of(&["12/11/26"]), [DayFirst, MonthFirst]);
    let late = NaiveDate::from_ymd_opt(2026, 5, 1).unwrap();
    let orders = |d| {
        parse(&format!("{d}, 10:15 - Ada: x"), "", late)
            .unwrap()
            .orders
    };
    assert_eq!(orders("03/12/26"), [MonthFirst]);
    // Nothing settles these, and here it makes no difference.
    assert_eq!(of(&["03/04/26", "04/04/26"]), [DayFirst, MonthFirst]);
    assert_eq!(of(&["04/04/26"]), [DayFirst]);
    // The name of a picture has the day in it.
    let chat = chat("03/04/26, 10:15 - Ada: IMG-20260304-WA0001.jpg (Datei angehängt)");
    assert_eq!(chat.orders, [MonthFirst]);
}

#[test]
fn what_is_no_chat_is_none() {
    for text in [
        "",
        "Just a note.\n31/01/2026, 10:15 - Ada: x",
        "31/01/2026, 10:15 - Messages are encrypted.",
        "99/99/2026, 10:15 - Ada: x",
        "31/01/2026, 25:15 - Ada: x",
    ] {
        assert!(parse(text, "", today()).is_none(), "{text}");
    }
}

#[test]
fn a_pasted_chat_of_the_other_kind_stays_one_message() {
    let chat = chat(
        "31/01/2026, 10:15 - Ada: look:\n[30/01/2026, 09:00:00] Ben: hi\n31/01/2026, 10:16 - Cy: ok",
    );
    assert_eq!(
        said(&chat),
        [
            ("Ada", "look:\n[30/01/2026, 09:00:00] Ben: hi"),
            ("Cy", "ok")
        ]
    );
}

// --- the same chat again --------------------------------------------------------------------------------

fn lines(all: &[(&str, &str)]) -> Chat {
    let text: Vec<_> = all
        .iter()
        .map(|(at, words)| format!("{at} - Ada: {words}"))
        .collect();
    chat(&text.join("\n"))
}

fn kept(chat: &Chat) -> Kept {
    chat.kept("doc:1".into(), chat.orders[0], chat.messages.len(), None)
}

fn stands(new: &Chat, old: &Chat) -> Option<Place> {
    place(new, Order::DayFirst, &[kept(old)]).map(|(_, p)| p)
}

const DAY: [(&str, &str); 4] = [
    ("31/01/2026, 10:15", "hello"),
    ("31/01/2026, 10:16", "ok"),
    ("31/01/2026, 10:16", "ok"),
    ("31/01/2026, 10:17", "see you"),
];

#[test]
fn the_same_export_again_has_nothing_new() {
    for n in 1..=DAY.len() {
        let chat = lines(&DAY[..n]);
        assert_eq!(stands(&chat, &chat), Some(Place::Known(n)), "{n}");
    }
}

#[test]
fn a_later_export_goes_on_where_the_old_one_ends_even_within_a_minute() {
    let all = lines(&DAY);
    for n in 1..DAY.len() {
        assert_eq!(
            stands(&all, &lines(&DAY[..n])),
            Some(Place::Known(n)),
            "{n}"
        );
    }
    // Also when it doesn't go back to the beginning.
    assert_eq!(
        stands(&lines(&DAY[1..]), &lines(&DAY[..3])),
        Some(Place::Known(2))
    );
}

#[test]
fn a_message_that_was_deleted_or_edited_since_moves_nothing() {
    let old = lines(&DAY);
    let next = ("31/01/2026, 10:30", "new");
    let edited = lines(&[
        DAY[0],
        DAY[1],
        DAY[2],
        ("31/01/2026, 10:17", "see you!"),
        next,
    ]);
    assert_eq!(stands(&edited, &old), Some(Place::Known(4)));
    let deleted = lines(&[DAY[0], DAY[1], DAY[2], next]);
    assert_eq!(stands(&deleted, &old), Some(Place::Known(3)));
    let earlier = lines(&[DAY[0], DAY[1], DAY[3], next]);
    assert_eq!(stands(&earlier, &old), Some(Place::Known(3)));
}

#[test]
fn a_picture_is_the_same_with_and_without_its_file_and_on_both_phones() {
    let old = chat("31/01/2026, 10:15 - Ada: hello\n31/01/2026, 10:16 - Ada: <Media omitted>");
    let new = chat(
        "[31.01.26, 10:15:02] Ada: hello\n\u{200e}[31.01.26, 10:16:03] Ada: \u{200e}<Anhang: 1-PHOTO-2026-01-31-10-16-03.jpg>\n\
         [31.01.26, 10:16:09] Ada: nice",
    );
    assert_eq!(stands(&new, &old), Some(Place::Known(2)));
}

#[test]
fn a_phone_that_moved_to_another_time_zone_writes_all_times_anew() {
    let old = lines(&DAY);
    let new = lines(&[
        ("31/01/2026, 09:15", "hello"),
        ("31/01/2026, 09:16", "ok"),
        ("31/01/2026, 09:16", "ok"),
        ("31/01/2026, 09:17", "see you"),
        ("31/01/2026, 09:40", "here"),
    ]);
    assert_eq!(stands(&new, &old), Some(Place::Known(4)));
}

#[test]
fn a_gap_an_older_part_and_somebody_else_of_that_name() {
    let old = lines(&DAY);
    let after = lines(&[("05/02/2026, 10:00", "ok")]);
    assert_eq!(stands(&after, &old), Some(Place::AfterAGap));
    assert_eq!(kept(&old).ended().to_string(), "2026-01-31");
    assert!(gap(
        kept(&old).ended(),
        after.messages[0].written.at(Order::DayFirst).date()
    )
    .contains("ended on 31-01-2026, and the next begins on 05-02-2026"));

    let long: Vec<(String, String)> = (0..120)
        .map(|n| {
            (
                format!("{:02}/01/2026, 10:{:02}", n / 60 + 1, n % 60),
                format!("words {n}"),
            )
        })
        .collect();
    let long: Vec<(&str, &str)> = long.iter().map(|(a, b)| (a.as_str(), b.as_str())).collect();
    let whole = lines(&long);
    assert_eq!(
        stands(&lines(&long[10..30]), &whole),
        Some(Place::Known(20))
    );
    assert_eq!(
        stands(&whole, &lines(&long[..100])),
        Some(Place::Known(100))
    );

    let other = lines(&[("30/01/2026, 10:00", "who?"), ("31/01/2026, 11:00", "me")]);
    assert_eq!(stands(&other, &old), None);
}

#[test]
fn a_renamed_chat_is_found_by_its_messages() {
    let mut old = lines(&DAY);
    old.name = "+44 7700 900123".into();
    assert_eq!(stands(&lines(&DAY), &old), None, "four could be anybody's");
    let six: Vec<_> = DAY
        .into_iter()
        .chain([("31/01/2026, 10:18", "bye"), ("31/01/2026, 10:19", "bye!")])
        .collect();
    let mut old = lines(&six);
    old.name = "+44 7700 900123".into();
    assert_eq!(stands(&lines(&six), &old), Some(Place::Known(6)));
}

// --- files ----------------------------------------------------------------------------------------------

#[test]
fn a_zip_gives_the_chat_and_not_a_text_somebody_sent() {
    let dir = tempfile::tempdir().unwrap();
    let zipped = |name: &str, files: &[(&str, &str)]| {
        let path = dir.path().join(name);
        let mut zip = zip::ZipWriter::new(std::fs::File::create(&path).unwrap());
        for (name, text) in files {
            zip.start_file(*name, zip::write::SimpleFileOptions::default())
                .unwrap();
            zip.write_all(text.as_bytes()).unwrap();
        }
        zip.finish().unwrap();
        path
    };
    let iphone = zipped(
        "WhatsApp Chat - Hiking.zip",
        &[
            ("a.txt", "a list"),
            ("_chat.txt", "[31/01/2026, 10:15:00] Ada: hi"),
        ],
    );
    let android = zipped(
        "export.zip",
        &[
            ("DOC-20260131-WA0001.txt", "a list"),
            ("WhatsApp Chat with Cy.txt", "31/01/2026, 10:15 - Ada: hi"),
        ],
    );
    let none = zipped("pictures.zip", &[("a.jpg", "x")]);
    let export = read(&[iphone, android, none.clone()], today()).unwrap();
    let names: Vec<_> = export.chats.iter().map(|c| c.name.as_str()).collect();
    assert_eq!(names, ["Hiking", "Cy"]);
    assert_eq!(export.others, 1);

    let error = |path| read(&[path], today()).err().unwrap().to_string();
    assert_eq!(error(none), NOT_THERE);
    let half = dir.path().join("half.zip");
    std::fs::write(&half, b"PK").unwrap();
    assert_eq!(error(half), BROKEN);
}
