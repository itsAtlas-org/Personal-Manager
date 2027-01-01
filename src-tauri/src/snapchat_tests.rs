// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

//! Every name, message and place is invented. The shapes are the ones guides describe.

use std::io::Write;

use serde_json::json;

use super::*;

const LISBON: Tz = chrono_tz::Europe::Lisbon;

fn said(from: &str, mine: bool, at: &str, words: &str) -> Value {
    json!({
        "From": from, "Media Type": "TEXT", "Created": at, "Content": words,
        "Conversation Title": null, "IsSender": mine
    })
}

fn of(files: &[(&'static str, Value)]) -> Export {
    from_files(files)
}

fn friends() -> Value {
    json!({
        "Friends": [
            {"Username": "zoe.example", "Display Name": "Zoë Example", "Source": "Added by Phone"},
            {"Username": "Ada.Example", "Display Name": ""},
            {"Username": "teamsnapchat", "Display Name": "Team Snapchat"},
            {"Display Name": "Nobody"},
        ],
        "Deleted Friends": [{"Username": "ben.example", "Display Name": "Ben Example"}],
        "Blocked Users": [{"Username": "cy.example", "Display Name": "Cy"}],
        "Hidden Friend Suggestions": [{"Username": "dee.example", "Display Name": "Dee"}],
    })
}

#[test]
fn friends_come_in_and_the_other_lists_are_only_counted() {
    let export = of(&[("friends.json", friends())]);
    let names: Vec<_> = export
        .friends
        .iter()
        .map(|f| (f.username.as_str(), f.name.as_str()))
        .collect();
    assert_eq!(
        names,
        [
            ("ada.example", "ada.example"),
            ("zoe.example", "Zoë Example")
        ]
    );
    assert_eq!(export.others, 2);
}

#[test]
fn a_name_that_shows_as_a_blank_gives_way_to_the_username() {
    let friends = json!({ "Friends": [
        {"Username": "a.one", "Display Name": "\u{200b}\u{3164}"},
        {"Username": "b.two", "Display Name": "\u{1f338}"},
    ]});
    let export = of(&[("friends.json", friends)]);
    let names: Vec<_> = export.friends.iter().map(|f| f.name.as_str()).collect();
    assert_eq!(names, ["a.one", "\u{1f338}"]);
}

#[test]
fn a_chat_reads_the_oldest_first_with_the_names_of_the_friends() {
    let chat = json!({ "zoe.example": [
        said("zoe.example", false, "2026-01-31 23:30:00 UTC", "see you <b>there</b>"),
        said("me.example", true, "2026-01-31 09:01:00 UTC", "second of a second"),
        said("me.example", true, "2026-01-31 09:01:00 UTC", "first of a second"),
        {"From": "zoe.example", "Media Type": "MEDIA", "Created": "2026-01-30 09:00:00 UTC", "Content": "", "IsSender": false},
        {"From": "zoe.example", "Media Type": "STATUSERASEDMESSAGE", "Created": "2026-01-29 09:00:00 UTC", "Content": "", "IsSender": false},
    ]});
    let export = of(&[("friends.json", friends()), ("chat_history.json", chat)]);
    let [chat] = &export.chats[..] else {
        panic!("one chat")
    };
    assert_eq!(chat.name, "Zoë Example");
    let names = HashMap::from([("zoe.example".to_string(), "Zoë Example".to_string())]);
    assert_eq!(
        markdown(&chat.messages, &names, LISBON, None),
        "\n## 30-01-2026\n\n**Zoë Example** (09:00) \\[Picture or video]\n\
         \n## 31-01-2026\n\n**Me** (09:01) first of a second\n\n**Me** (09:01) second of a second\n\
         \n**Zoë Example** (23:30) see you \\<b>there\\</b>\n"
    );
    assert_eq!(title(chat), "Snapchat with Zoë Example");
}

#[test]
fn a_group_goes_by_its_title_and_a_chat_of_only_pictures_stays_out() {
    let mut group = said("zoe.example", false, "2026-01-31 10:00:00 UTC", "hi");
    group["Conversation Title"] = json!("Hiking");
    let chats = json!({
        "0b1c-group": [group],
        "ben.example": [{"From": "ben.example", "Media Type": "MEDIA", "Created": "2026-01-30 09:00:00 UTC", "Content": null}],
        "empty": [],
    });
    let export = of(&[("chat_history.json", chats)]);
    let names: Vec<_> = export.chats.iter().map(|c| c.name.as_str()).collect();
    assert_eq!(names, ["Hiking"]);
}

#[test]
fn an_older_export_has_two_lists_that_become_one_chat_each() {
    let chats = json!({
        "Received Saved Chat History": [{"From": "zoe.example", "Media Type": "TEXT", "Created": "2019-05-01 10:00:00 UTC", "Text": "question"}],
        "Sent Saved Chat History": [{"To": "zoe.example", "Media Type": "TEXT", "Created": "2019-05-01 10:05:00 UTC", "Text": "answer"}],
    });
    let export = of(&[("chat_history.json", chats)]);
    assert_eq!(export.chats.len(), 1);
    let words = markdown(&export.chats[0].messages, &HashMap::new(), LISBON, None);
    assert!(words.contains("**zoe.example** (11:00) question"));
    assert!(words.contains("**Me** (11:05) answer"));
}

#[test]
fn what_somebody_typed_never_becomes_formatting() {
    assert_eq!(
        as_typed("*a* `b` ![x](http://example.com/p.png)\n\n# not a heading\n- nor a list"),
        "\\*a\\* \\`b\\` !\\[x](http://example.com/p.png)\\\n\\# not a heading\\\n\\- nor a list"
    );
}

#[test]
fn a_later_export_gives_only_what_is_new_even_within_one_second() {
    let at = "2026-01-31 10:00:00 UTC";
    let first = json!({"zoe.example": [said("zoe.example", false, at, "one"), said("zoe.example", false, "2026-01-30 10:00:00 UTC", "zero")]});
    let first = of(&[("chat_history.json", first)]);
    let upto = first.chats[0].upto("doc:1".into(), 2);
    assert!(first.chats[0].after(Some(&upto)).is_empty());
    let later = json!({"zoe.example": [
        said("zoe.example", false, "2026-02-01 10:00:00 UTC", "three"),
        said("zoe.example", false, at, "two"),
        said("zoe.example", false, at, "one"),
        said("zoe.example", false, "2026-01-30 10:00:00 UTC", "zero"),
    ]});
    let later = of(&[("chat_history.json", later)]);
    let fresh: Vec<_> = later.chats[0]
        .after(Some(&upto))
        .iter()
        .map(|m| match &m.words {
            Words::Typed(text) => text.as_str(),
            Words::Bare(_) => "",
        })
        .collect();
    assert_eq!(fresh, ["two", "three"]);
    assert_eq!(later.chats[0].after(None).len(), 4);
}

#[test]
fn a_long_chat_is_cut_between_messages() {
    let all: Vec<_> = (0..5)
        .map(|n| said("z", false, &format!("2026-01-0{} 10:00:00 UTC", n + 1), "x"))
        .collect();
    let export = of(&[("chat_history.json", json!({ "z": all }))]);
    let messages = &export.chats[0].messages;
    let sizes = |most| {
        pieces(messages, |part| part.len() * 10, most)
            .iter()
            .map(|p| p.len())
            .collect::<Vec<_>>()
    };
    assert_eq!(sizes(20), [2, 2, 1]);
    assert_eq!(sizes(1), [1; 5]);
    assert_eq!(sizes(500), [5]);
    assert!(pieces(&[], |_| 1, 10).is_empty());
}

#[test]
fn places_are_only_counted() {
    let export = of(&[
        (
            "location_history.json",
            json!({"Location History": [["2026/12/01 10:00:00 UTC", "38.7, -9.1"]]}),
        ),
        (
            "memories_history.json",
            json!({"Saved Media": [
                {"Location": "Latitude, Longitude: 38.7, -9.1"}, {"Location": "Latitude, Longitude: 0.0, 0.0"}, {}
            ]}),
        ),
    ]);
    assert_eq!(export.places, 2);
}

fn zipped(dir: &Path, name: &str, files: &[(&str, &[u8])]) -> PathBuf {
    let path = dir.join(name);
    let mut zip = zip::ZipWriter::new(std::fs::File::create(&path).unwrap());
    for (name, bytes) in files {
        zip.start_file(*name, zip::write::SimpleFileOptions::default())
            .unwrap();
        zip.write_all(bytes).unwrap();
    }
    zip.finish().unwrap();
    path
}

fn error(paths: &[PathBuf]) -> String {
    read(paths).err().expect("refused").to_string()
}

#[test]
fn it_is_read_from_its_zips_or_from_the_files_by_themselves() {
    let dir = tempfile::tempdir().unwrap();
    let bytes = serde_json::to_vec(&friends()).unwrap();
    let one = zipped(
        dir.path(),
        "mydata.zip",
        &[("json/friends.json", &bytes), ("memories/a.jpg", b"x")],
    );
    let two = zipped(dir.path(), "mydata-2.zip", &[("memories/b.jpg", b"x")]);
    assert_eq!(read(&[two.clone(), one]).unwrap().friends.len(), 2);
    assert_eq!(error(&[two]), NOT_THERE);

    let alone = dir.path().join("friends.json");
    std::fs::write(&alone, [b"\xef\xbb\xbf".as_slice(), &bytes].concat()).unwrap();
    assert_eq!(read(&[alone]).unwrap().friends.len(), 2);
}

#[test]
fn a_damaged_file_is_refused_without_a_word_of_what_is_in_it() {
    let dir = tempfile::tempdir().unwrap();
    let broken = zipped(
        dir.path(),
        "a.zip",
        &[("json/friends.json", b"{\"Friends\": [secret")],
    );
    assert_eq!(error(&[broken]), BROKEN);
    let half = dir.path().join("b.zip");
    std::fs::write(&half, b"PK").unwrap();
    assert_eq!(error(&[half]), BROKEN);
}

#[test]
fn an_export_is_let_go_with_its_window_its_store_or_after_a_while() {
    let now = Instant::now();
    let mut held = Held::default();
    let id = held.put(1, Arc::new(Export::default()), now);
    assert!(held.get(&id, 1, now + HOLD / 2).is_ok());
    // Using it starts the while again.
    assert!(held.get(&id, 1, now + HOLD).is_ok());
    assert!(held.get(&id, 2, now + HOLD).is_err());
    assert!(held.get(&id, 1, now + HOLD * 3).is_err());
    let id = held.put(1, Arc::new(Export::default()), now);
    held.finish("another");
    assert!(held.get(&id, 1, now).is_ok());
    held.finish(&id);
    assert!(held.get(&id, 1, now).is_err());
}
