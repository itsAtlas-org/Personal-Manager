// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

use super::*;
use crate::mods::netfetch::fake::{reply, ScriptedHops};
use crate::saved_links::link::find;

const LONG: &str = "This paragraph is long enough to be what the page has to say, and it goes on a little so that it is.";

async fn see(hops: &ScriptedHops, text: &str) -> (Link, Looked) {
    look(hops, find(text).unwrap()).await
}

fn asked(hops: &ScriptedHops) -> Vec<String> {
    hops.seen().into_iter().map(|hop| hop.url).collect()
}

fn page(title: &str) -> String {
    format!("<title>{title}</title><p>{LONG}</p><p>{LONG}</p><p>{LONG}</p>")
}

#[tokio::test]
async fn a_video_is_asked_for_its_title_and_channel_only() {
    let hops = ScriptedHops::new();
    hops.dns("www.youtube.com", &["142.250.1.1"]).answer(|_| {
        let said = r#"{"title":"How to  graft","author_name":"Ada","html":"<iframe>"}"#;
        Ok(reply(
            200,
            &[("content-type", "application/json")],
            said.as_bytes(),
        ))
    });
    let (link, looked) = see(&hops, "https://youtu.be/aBc-123_xYz?si=me").await;
    assert_eq!(link.url, "https://www.youtube.com/watch?v=aBc-123_xYz");
    assert_eq!(looked.title.as_deref(), Some("How to graft"));
    assert_eq!(looked.by.as_deref(), Some("Ada"));
    assert_eq!((looked.text, looked.trouble), (None, None));
    let asked = asked(&hops);
    assert_eq!(asked.len(), 1);
    assert!(
        asked[0].starts_with("https://www.youtube.com/oembed?url=https%3A%2F%2F"),
        "{asked:?}"
    );
    assert!(!asked[0].contains("si="), "{asked:?}");
}

#[tokio::test]
async fn a_video_that_is_private_or_gone_isnt_there() {
    for status in [400, 401, 404] {
        let hops = ScriptedHops::new();
        hops.dns("www.youtube.com", &["142.250.1.1"])
            .answer(move |_| Ok(reply(status, &[], b"")));
        let (_, looked) = see(&hops, "https://youtu.be/aBc-123_xYz").await;
        assert_eq!(looked.trouble, Some(Trouble::NotThere), "{status}");
    }
}

#[tokio::test]
async fn instagram_and_the_other_closed_sites_are_asked_nothing() {
    for closed in [
        "https://www.instagram.com/reel/Cabc_12/",
        "https://x.com/a/status/1",
    ] {
        let hops = ScriptedHops::new();
        let (link, looked) = see(&hops, closed).await;
        assert_eq!(link.url, closed);
        assert_eq!(looked, Looked::default());
        assert!(
            hops.seen().is_empty() && hops.looked_up().is_empty(),
            "{closed}"
        );
    }
}

#[tokio::test]
async fn an_ordinary_page_is_opened_once_over_https_and_says_nothing_of_who_asks() {
    let hops = ScriptedHops::new();
    hops.dns("example.org", &["93.184.215.14"]).answer(|_| {
        Ok(reply(
            200,
            &[("content-type", "text/html; charset=utf-8")],
            page("A page").as_bytes(),
        ))
    });
    let (link, looked) = see(&hops, "http://example.org/a#part").await;
    assert_eq!(
        link.url, "http://example.org/a#part",
        "the link stays as it was given"
    );
    assert_eq!(looked.title.as_deref(), Some("A page"));
    assert!(looked.text.unwrap().starts_with(LONG));
    let seen = hops.seen();
    assert_eq!(seen.len(), 1);
    assert_eq!(seen[0].url, "https://example.org/a");
    let sent: Vec<&str> = seen[0]
        .headers
        .iter()
        .map(|(name, _)| name.as_str())
        .collect();
    assert_eq!(sent, ["accept"]);
}

#[tokio::test]
async fn a_short_link_to_a_site_with_rules_of_its_own_stops_there() {
    let hops = ScriptedHops::new();
    hops.dns("short.example", &["93.184.215.14"])
        .dns("www.youtube.com", &["142.250.1.1"])
        .answer(|hop| {
            if hop.url.contains("/oembed") {
                return Ok(reply(200, &[], br#"{"title":"How to graft"}"#));
            }
            assert!(hop.url.starts_with("https://short.example/"), "{}", hop.url);
            let to = if hop.url.ends_with("/v") {
                "https://youtu.be/aBc-123_xYz?si=me"
            } else {
                "https://www.instagram.com/reel/Cabc_12/?igsh=me"
            };
            Ok(reply(302, &[("location", to)], b""))
        });
    let (link, looked) = see(&hops, "https://short.example/v").await;
    assert_eq!(link, find("https://youtu.be/aBc-123_xYz").unwrap());
    assert_eq!(looked.title.as_deref(), Some("How to graft"));
    let (link, looked) = see(&hops, "https://short.example/p").await;
    assert_eq!(
        link,
        find("https://www.instagram.com/reel/Cabc_12/").unwrap()
    );
    assert_eq!(looked, Looked::default());
}

#[tokio::test]
async fn a_page_that_leads_into_this_network_or_away_from_https_is_refused() {
    for to in [
        "http://example.org/b",
        "https://nas.example/",
        "https://ada:x@example.org/",
    ] {
        let hops = ScriptedHops::new();
        hops.dns("example.org", &["93.184.215.14"])
            .dns("nas.example", &["192.168.1.2"])
            .answer(move |_| Ok(reply(302, &[("location", to)], b"")));
        let (_, looked) = see(&hops, "https://example.org/a").await;
        assert_eq!(looked.trouble, Some(Trouble::Refused), "{to}");
        assert_eq!(asked(&hops), ["https://example.org/a"]);
    }
}

#[tokio::test]
async fn each_trouble_is_told_apart() {
    let said = |status: u16, kind: &'static str| {
        let hops = ScriptedHops::new();
        hops.dns("example.org", &["93.184.215.14"])
            .answer(move |_| Ok(reply(status, &[("content-type", kind)], b"%PDF")));
        hops
    };
    for (hops, trouble) in [
        (said(404, "text/html"), Trouble::NotThere),
        (said(403, "text/html"), Trouble::Refused),
        (said(503, "text/html"), Trouble::Unreachable),
        (said(200, "application/pdf"), Trouble::NotAPage),
        (ScriptedHops::new(), Trouble::Unreachable),
    ] {
        let (_, looked) = see(&hops, "https://example.org/a").await;
        assert_eq!(looked, Looked::from(trouble));
    }
}
