// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

//! Made-up files: LinkedIn and Instagram promise no format, and no real export was read for these.

use super::*;

const CSV: &str = "Notes:\n\
\"When exporting your connection data, you may notice that some of the email addresses are missing.\"\n\n\
First Name,Last Name,URL,Email Address,Company,Position,Connected On\n\
Zoë,\"Example, PhD\",https://www.linkedin.com/in/zo%C3%AB-example,zoe@example.com,Example Widgets,Engineer,01 May 2026\n\
Ada,Example,https://www.linkedin.com/in/Ada-Example-12/,,,,02 May 2026\n\
Ada,Example,https://www.linkedin.com/in/ada-example-12,,,,02 May 2026\n\
,,,,,,03 May 2026\n\
Ben,Example,,,,,04 May 2026\n";

fn names(export: &Export) -> Vec<String> {
    export.profiles.iter().map(Profile::name).collect()
}

fn get(network: Network, files: &[(Part, &str)]) -> Result<Export> {
    let files: Vec<_> = files.iter().map(|(p, t)| (*p, t.to_string())).collect();
    from_files(network, &files)
}

#[test]
fn linkedins_connections() {
    let export = get(
        Network::Linkedin,
        &[(Part::Connections, CSV), (Part::Own, "")],
    )
    .unwrap_or_else(|_| panic!("a list"));
    assert!(names(&export) == ["Ada Example", "Zoë Example, PhD"]);
    assert!(export.own);
    assert_eq!(export.unread, 2, "no name, and no link");
    let [ada, zoe] = &export.profiles[..] else {
        panic!("two people");
    };
    assert!(ada.username == "ada-example-12");
    assert!(ada.link == "https://www.linkedin.com/in/ada-example-12/");
    assert!(ada.email.is_empty() && ada.company.is_empty());
    assert!(zoe.username == "zoë-example");
    assert!(zoe.link == "https://www.linkedin.com/in/zo%C3%AB-example/");
    assert!(zoe.company == "Example Widgets" && zoe.title == "Engineer");
}

/// Since December 2026 the file is said to have no email, company or job title, in whatever order.
#[test]
fn a_shorter_file_reads_too() {
    let csv = "URL,Last Name,First Name\nhttps://uk.linkedin.com/in/ada/en?x=1,Example,Ada\n";
    let export = get(Network::Linkedin, &[(Part::Connections, csv)]);
    let export = export.unwrap_or_else(|_| panic!("a list"));
    assert!(names(&export) == ["Ada Example"] && export.profiles[0].username == "ada");
    assert!(!export.own && export.unread == 0);
}

#[test]
fn a_file_without_connections_says_so() {
    for files in [
        vec![],
        vec![(Part::Own, "")],
        vec![(Part::Connections, "a,b\n1,2\n")],
    ] {
        let Err(err) = get(Network::Linkedin, &files) else {
            panic!("no list");
        };
        assert!(err.to_string().contains("no list of connections"));
    }
    assert!(get(Network::Instagram, &[]).is_err());
}

#[test]
fn instagrams_lists_in_their_shapes() {
    let followers = r#"[
        {"title":"","media_list_data":[],"string_list_data":[
            {"href":"https://www.instagram.com/ada.example","value":"ada.example","timestamp":1700000000}]},
        {"title":"","media_list_data":[],"string_list_data":[
            {"href":"https://www.instagram.com/Ben_Example","value":"Ben_Example","timestamp":1700000000}]},
        {"string_list_data":[]}]"#;
    let following = r#"{"relationships_following":[
        {"title":"zoe.example","string_list_data":[
            {"href":"https://www.instagram.com/_u/zoe.example","timestamp":1700000000}]},
        {"title":"","string_list_data":[{"href":"https://www.instagram.com/_u/ada.example"}]}]}"#;
    let export = get(
        Network::Instagram,
        &[(Part::Followers, followers), (Part::Following, following)],
    );
    let export = export.unwrap_or_else(|_| panic!("lists"));
    let got: Vec<_> = export
        .profiles
        .iter()
        .map(|p| (p.username.as_str(), p.follows))
        .collect();
    assert!(
        got == [
            ("ada.example", Some(Follows::EachOther)),
            ("ben_example", Some(Follows::You)),
            ("zoe.example", Some(Follows::ByYou)),
        ]
    );
    assert!(export.profiles[0].link == "https://www.instagram.com/ada.example/");
}

#[test]
fn instagrams_pages() {
    let page = r#"<html><head><link href="https://static.example/x.css"></head><body>
        <a target="_blank" href="https://www.instagram.com/ada.example">ada.example</a>
        <a target="_blank" href="https://www.instagram.com/_u/ben_example">ben</a>
        <a href="https://www.instagram.com/accounts/login">x</a>
        <a href="https://www.instagram.com/explore">x</a>
        <a href="https://instagram.com.evil.example/zoe">x</a></body></html>"#;
    let export = get(Network::Instagram, &[(Part::Followers, page)]);
    let export = export.unwrap_or_else(|_| panic!("a page"));
    assert!(names(&export) == ["ada.example", "ben_example"]);
}

#[test]
fn a_broken_list_says_nothing_of_what_is_in_it() {
    let Err(err) = get(
        Network::Instagram,
        &[(Part::Followers, "[{\"secret\": nobody")],
    ) else {
        panic!("broken");
    };
    assert!(!err.to_string().contains("nobody") && !err.to_string().contains("secret"));
}

#[test]
fn only_the_lists_are_opened() {
    use Network::{Instagram, Linkedin};
    let yes = [
        (Linkedin, "Connections.csv", Part::Connections),
        (Linkedin, "Basic/Connections (1).csv", Part::Connections),
        (Linkedin, "Positions.csv", Part::Own),
        (Linkedin, "Education.csv", Part::Own),
        (
            Instagram,
            "connections/followers_and_following/followers_1.json",
            Part::Followers,
        ),
        (Instagram, "followers_12.html", Part::Followers),
        (Instagram, "a\\following.json", Part::Following),
    ];
    for (network, name, part) in yes {
        assert!(part_of(network, name) == Some(part), "{name}");
    }
    let no = [
        (Linkedin, "messages.csv"),
        (Linkedin, "connections.json"),
        (Instagram, "recently_unfollowed_profiles.json"),
        (Instagram, "following_hashtags.json"),
        (Instagram, "followers_1.jpg"),
        (Instagram, "followers"),
    ];
    for (network, name) in no {
        assert!(part_of(network, name).is_none(), "{name}");
    }
}

#[test]
fn reads_a_zip_and_files_by_themselves() {
    use std::io::Write;
    let dir = tempfile::tempdir().unwrap();
    let path = dir.path().join("Complete_Export.zip");
    let mut zip = zip::ZipWriter::new(std::fs::File::create(&path).unwrap());
    let options = zip::write::SimpleFileOptions::default();
    for (name, text) in [("Connections.csv", CSV), ("messages.csv", "never read")] {
        zip.start_file(name, options).unwrap();
        zip.write_all(text.as_bytes()).unwrap();
    }
    zip.finish().unwrap();
    let export = read(Network::Linkedin, &[path]);
    assert!(export.is_ok_and(|e| e.profiles.len() == 2));

    let broken = dir.path().join("broken.zip");
    std::fs::write(&broken, "no zip").unwrap();
    let Err(err) = read(Network::Linkedin, &[broken]) else {
        panic!("broken");
    };
    assert!(!err.to_string().contains("broken.zip"));
}
