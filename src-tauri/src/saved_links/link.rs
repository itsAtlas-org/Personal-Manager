// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

//! A link as PM keeps it. What is pasted or shared is often a line of words with a link in it, and the same
//! video has a dozen addresses: each that can be told apart becomes one, so that it is saved once.

use reqwest::Url;
use serde::Serialize;

use crate::net_screen;

/// Longer than any real one.
const MOST_LETTERS: usize = 2000;

/// What PM may ask a site about a link.
#[derive(Clone, Copy, PartialEq, Eq, Debug, Serialize)]
#[serde(rename_all = "snake_case")]
pub enum Site {
    /// Its own address for programs gives the title and the channel. Its terms allow no other reading.
    Youtube,
    /// Nothing: it shows little to who isn't signed in, and its terms don't allow reading by a program.
    Instagram,
    /// Nothing, for the same reason.
    Closed,
    /// An ordinary page, which PM opens once as a browser would.
    Page,
}

#[derive(Clone, PartialEq, Eq, Debug)]
pub struct Link {
    pub url: String,
    pub site: Site,
}

/// Why something isn't a link PM can save.
#[derive(Clone, Copy, PartialEq, Eq, Debug)]
pub enum NotALink {
    NoneThere,
    /// An address on this computer, in this network, or one with a password in it.
    Private,
}

/// What says only where somebody came from, on any site.
const WHERE_FROM: [&str; 13] = [
    "fbclid", "gclid", "dclid", "msclkid", "yclid", "twclid", "igsh", "igshid", "mc_cid", "mc_eid",
    "ref_src", "ref_url", "_hsenc",
];

const CLOSED: [&str; 8] = [
    "facebook.com",
    "fb.watch",
    "tiktok.com",
    "x.com",
    "twitter.com",
    "threads.net",
    "threads.com",
    "linkedin.com",
];

/// The first link in `text`.
pub fn find(text: &str) -> Result<Link, NotALink> {
    let mut private = false;
    for word in text.split_whitespace() {
        // Words and brackets around a link in a sentence: "(see https://example.org/a)."
        let Some(at) = ["https://", "http://"]
            .iter()
            .filter_map(|start| word.to_ascii_lowercase().find(start))
            .min()
        else {
            continue;
        };
        match clean(without_the_sentence(&word[at..])) {
            Ok(link) => return Ok(link),
            Err(NotALink::Private) => private = true,
            Err(NotALink::NoneThere) => {}
        }
    }
    // Typed by hand, without the beginning: only when it is all there is.
    let alone = text.trim();
    if !private && !alone.contains("://") && !alone.contains(char::is_whitespace) {
        let host = alone.split(['/', '?', '#']).next().unwrap_or_default();
        let last = host.rsplit('.').next().unwrap_or_default();
        let named = host.contains('.') && last.len() > 1 && last.chars().all(char::is_alphabetic);
        if named && !host.contains('@') {
            return clean(&format!("https://{alone}"));
        }
    }
    Err(if private {
        NotALink::Private
    } else {
        NotALink::NoneThere
    })
}

fn without_the_sentence(word: &str) -> &str {
    let mut link = word;
    loop {
        let cut =
            link.trim_end_matches(['.', ',', ';', ':', '!', '?', '"', '\'', '>', '”', '’', '»']);
        // A bracket belongs to the link when it was opened in it, as in Wikipedia's addresses.
        let cut = match cut.strip_suffix(')') {
            Some(rest) if !rest.contains('(') => rest,
            _ => cut,
        };
        if cut.len() == link.len() {
            return link;
        }
        link = cut;
    }
}

/// An address as PM keeps it.
pub fn clean(raw: &str) -> Result<Link, NotALink> {
    if raw.len() > MOST_LETTERS {
        return Err(NotALink::NoneThere);
    }
    let mut url = Url::parse(raw).map_err(|_| NotALink::NoneThere)?;
    let host = url.host_str().ok_or(NotALink::NoneThere)?;
    let host = host.trim_end_matches('.').to_ascii_lowercase();
    let here = !host.contains('.')
        || net_screen::literal_ip(&host).is_some()
        || [".local", ".localhost", ".internal", ".lan", ".home.arpa"]
            .iter()
            .any(|end| host.ends_with(end));
    if here || !url.username().is_empty() || url.password().is_some() {
        return Err(NotALink::Private);
    }
    if let Some(url) = youtube(&url, &host) {
        return Ok(Link {
            url,
            site: Site::Youtube,
        });
    }
    if let Some(url) = instagram(&url, &host) {
        return Ok(Link {
            url,
            site: Site::Instagram,
        });
    }
    let kept: Vec<(String, String)> = url
        .query_pairs()
        .filter(|(name, _)| {
            let name = name.to_ascii_lowercase();
            !name.starts_with("utm_") && !WHERE_FROM.contains(&name.as_str())
        })
        .map(|(name, value)| (name.into_owned(), value.into_owned()))
        .collect();
    if url.query_pairs().count() != kept.len() {
        url.set_query(None);
        if !kept.is_empty() {
            url.query_pairs_mut().extend_pairs(kept);
        }
    }
    let site = if CLOSED.iter().any(|site| is_on(&host, site)) {
        Site::Closed
    } else {
        Site::Page
    };
    Ok(Link {
        url: url.into(),
        site,
    })
}

fn is_on(host: &str, site: &str) -> bool {
    host.strip_suffix(site)
        .is_some_and(|before| before.is_empty() || before.ends_with('.'))
}

/// The one address of a video, a playlist or a channel. The time in a video stays, for it was chosen.
fn youtube(url: &Url, host: &str) -> Option<String> {
    let short = is_on(host, "youtu.be");
    if !short && !is_on(host, "youtube.com") && !is_on(host, "youtube-nocookie.com") {
        return None;
    }
    let asked = |name: &str| {
        let found = url.query_pairs().find(|(n, _)| n == name);
        found.map(|(_, value)| value.into_owned())
    };
    let mut path = url.path_segments()?.filter(|part| !part.is_empty());
    let first = path.next().unwrap_or_default();
    let id = if short {
        Some(first.to_owned())
    } else {
        match first {
            "watch" => asked("v"),
            "shorts" | "live" | "embed" | "v" => path.next().map(str::to_owned),
            _ => None,
        }
    };
    let name = |id: &String| {
        !id.is_empty()
            && id.len() <= 64
            && id
                .chars()
                .all(|c| c.is_ascii_alphanumeric() || "-_".contains(c))
    };
    if let Some(id) = id.filter(name) {
        let at = asked("t").or_else(|| asked("start"));
        let at = at.filter(|t| t.len() < 12 && t.chars().all(|c| c.is_ascii_alphanumeric()));
        let at = at.map(|t| format!("&t={t}")).unwrap_or_default();
        return Some(format!("https://www.youtube.com/watch?v={id}{at}"));
    }
    match asked("list").filter(name) {
        Some(list) if first == "playlist" => {
            Some(format!("https://www.youtube.com/playlist?list={list}"))
        }
        _ if short => None,
        _ => Some(format!("https://www.youtube.com{}", url.path())),
    }
}

fn instagram(url: &Url, host: &str) -> Option<String> {
    if !is_on(host, "instagram.com") && !is_on(host, "instagr.am") {
        return None;
    }
    let parts: Vec<&str> = url.path_segments()?.filter(|p| !p.is_empty()).collect();
    // `instagram.com/<name>/reel/<id>` is the same post as `instagram.com/reel/<id>`.
    let post = parts
        .iter()
        .position(|p| matches!(*p, "p" | "reel" | "reels" | "tv"))
        .filter(|at| parts.len() > at + 1);
    let path = match post {
        Some(at) => {
            let kind = if parts[at] == "reels" {
                "reel"
            } else {
                parts[at]
            };
            format!("{kind}/{}/", parts[at + 1])
        }
        None if parts.is_empty() => String::new(),
        None => format!("{}/", parts.join("/")),
    };
    Some(format!("https://www.instagram.com/{path}"))
}

/// The site's name as people read it in an address.
pub fn host(url: &str) -> String {
    let host = Url::parse(url)
        .ok()
        .and_then(|u| u.host_str().map(str::to_owned))
        .unwrap_or_default();
    host.strip_prefix("www.").unwrap_or(&host).to_owned()
}

#[cfg(test)]
mod tests {
    use super::*;

    fn url(text: &str) -> String {
        find(text).unwrap().url
    }

    #[test]
    fn a_video_has_one_address_however_it_was_shared() {
        let one = "https://www.youtube.com/watch?v=aBc-123_xYz";
        for same in [
            "https://youtu.be/aBc-123_xYz?si=whoSharedIt",
            "https://www.youtube.com/watch?v=aBc-123_xYz&list=WL&index=3&feature=share",
            "http://m.youtube.com/watch?app=desktop&v=aBc-123_xYz",
            "https://youtube.com/shorts/aBc-123_xYz?feature=share",
            "https://www.youtube.com/live/aBc-123_xYz",
            "https://music.youtube.com/watch?v=aBc-123_xYz",
            "https://www.youtube-nocookie.com/embed/aBc-123_xYz",
            "Look at this: https://youtu.be/aBc-123_xYz.",
        ] {
            assert_eq!(url(same), one, "{same}");
            assert_eq!(find(same).unwrap().site, Site::Youtube);
        }
        assert_eq!(
            url("https://youtu.be/aBc-123_xYz?t=90"),
            format!("{one}&t=90")
        );
        assert_eq!(
            url("https://youtube.com/playlist?list=PL_1&si=x"),
            "https://www.youtube.com/playlist?list=PL_1"
        );
        assert_eq!(
            url("https://youtube.com/@example?si=x"),
            "https://www.youtube.com/@example"
        );
        assert_eq!(
            find("https://notyoutube.com/watch?v=a").unwrap().site,
            Site::Page
        );
    }

    #[test]
    fn a_post_has_one_address_too() {
        for same in [
            "https://www.instagram.com/reel/Cabc_12/?igsh=whoSharedIt",
            "https://instagram.com/reels/Cabc_12",
            "https://www.instagram.com/ada.example/reel/Cabc_12/?utm_source=ig_web",
        ] {
            assert_eq!(
                url(same),
                "https://www.instagram.com/reel/Cabc_12/",
                "{same}"
            );
            assert_eq!(find(same).unwrap().site, Site::Instagram);
        }
        assert_eq!(
            url("instagram.com/ada.example"),
            "https://www.instagram.com/ada.example/"
        );
    }

    #[test]
    fn what_says_only_where_somebody_came_from_goes_and_the_rest_stays() {
        assert_eq!(
            url("https://example.org/a?utm_source=x&id=7&fbclid=y#part"),
            "https://example.org/a?id=7#part"
        );
        assert_eq!(
            url("https://example.org/a?utm_source=x"),
            "https://example.org/a"
        );
        let odd = "https://example.org/a?b&c=%20d";
        assert_eq!(
            url(odd),
            odd,
            "one with nothing to take out isn't written anew"
        );
    }

    #[test]
    fn a_link_is_found_in_what_was_shared_with_it() {
        assert_eq!(
            url("A page (https://example.org/a)."),
            "https://example.org/a"
        );
        let wiki = "https://en.example.org/wiki/Ada_(name)";
        assert_eq!(url(&format!("See {wiki}, please")), wiki);
        assert_eq!(url("example.org/a"), "https://example.org/a");
        for none in [
            "",
            "no link",
            "ada@example.org",
            "hello.",
            "1.5",
            "ftp://example.org/a",
            "file:///etc/passwd",
        ] {
            assert_eq!(find(none), Err(NotALink::NoneThere), "{none}");
        }
    }

    #[test]
    fn an_address_that_isnt_on_the_open_web_is_refused() {
        for private in [
            "http://localhost:8080/a",
            "https://192.168.1.1/",
            "https://8.8.8.8/",
            "https://[::1]/",
            "https://nas.local/file",
            "https://ada:secret@example.org/",
        ] {
            assert_eq!(find(private), Err(NotALink::Private), "{private}");
        }
    }

    #[test]
    fn only_an_ordinary_page_is_opened() {
        for closed in [
            "https://www.tiktok.com/@a/video/1",
            "https://x.com/a/status/1",
            "https://uk.linkedin.com/in/a",
        ] {
            assert_eq!(find(closed).unwrap().site, Site::Closed, "{closed}");
        }
        assert_eq!(find("https://phoenix.com/a").unwrap().site, Site::Page);
        assert_eq!(host("https://www.example.org/a"), "example.org");
    }
}
