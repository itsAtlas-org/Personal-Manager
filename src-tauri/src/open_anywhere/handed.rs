// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

//! A page handed over by the browser's extension (#1691, `extension/`): `atlas-pm:save?url=…&title=…&text=…`.
//! The system starts PM with that address as its one argument (macOS tells the running PM instead), and PM
//! opens its window for saving a link with what is in it.
//!
//! **Any website and any program can make such an address**, so it only fills in a window. Nothing is saved
//! and no site is asked before the person presses a button there.

use reqwest::Url;
use serde::Serialize;

use super::Target;
use crate::chat_documents::one_line;
use crate::saved_links::link;

/// Registered with the system by the installers (`plugins.deep-link` in tauri.conf.json), and written by
/// `extension/address.js`.
pub const SCHEME: &str = "atlas-pm";

/// The most letters of a title, and of the words that were marked on the page.
const TITLE: usize = 200;
const TEXT: usize = 20_000;

#[derive(Clone, Debug, PartialEq, Eq, Serialize)]
pub struct Handed {
    pub url: String,
    pub title: String,
    pub text: String,
}

/// What an argument asks for: `None` when it isn't one of PM's addresses, and PM as it was left for one that
/// says nothing PM can use.
pub fn target_of(arg: &str) -> Option<Target> {
    let (scheme, rest) = arg.split_once(':')?;
    if !scheme.eq_ignore_ascii_case(SCHEME) {
        return None;
    }
    Some(read(rest).map_or(Target::Last, |handed| Target::SaveLink(Box::new(handed))))
}

fn read(rest: &str) -> Option<Handed> {
    let (what, _) = rest.split_once('?')?;
    // Some systems write the slashes of a website's address into it.
    if what.trim_matches('/') != "save" {
        return None;
    }
    let address = Url::parse(&format!("{SCHEME}:{rest}")).ok()?;
    let said = |name: &str| {
        let mut all = address.query_pairs();
        all.find(|(n, _)| n == name)
            .map_or_else(String::new, |(_, value)| value.into_owned())
    };
    Some(Handed {
        url: link::find(&said("url")).ok()?.url,
        title: one_line(&said("title")).chars().take(TITLE).collect(),
        text: said("text").trim().chars().take(TEXT).collect(),
    })
}

#[cfg(test)]
mod tests {
    use super::*;

    fn handed(arg: &str) -> Handed {
        match target_of(arg) {
            Some(Target::SaveLink(handed)) => *handed,
            other => panic!("{arg}: {other:?}"),
        }
    }

    #[test]
    fn a_page_from_the_browser_fills_in_the_window() {
        let page = "atlas-pm:save?url=https%3A%2F%2Fyoutu.be%2FaBc-123_xYz%3Fsi%3Dme&title=How+to%0Agraft&text=First%20cut%0A%0A%C3%A9";
        assert_eq!(
            handed(page),
            Handed {
                url: "https://www.youtube.com/watch?v=aBc-123_xYz".into(),
                title: "How to graft".into(),
                text: "First cut\n\né".into(),
            }
        );
        let bare = handed("ATLAS-PM://save/?url=https://example.org/a");
        assert_eq!(
            (bare.url.as_str(), bare.title.as_str()),
            ("https://example.org/a", "")
        );
    }

    #[test]
    fn an_address_that_asks_for_anything_else_opens_pm_as_it_was_left() {
        for odd in [
            "atlas-pm:",
            "atlas-pm:save",
            "atlas-pm:save?title=x",
            "atlas-pm:save?url=file:///etc/passwd",
            "atlas-pm:save?url=http://localhost:1/",
            "atlas-pm:delete?url=https://example.org/a",
            "atlas-pm:--open",
        ] {
            assert_eq!(target_of(odd), Some(Target::Last), "{odd}");
        }
        for other in [
            "",
            "save",
            "--open",
            "https://example.org/a",
            "atlas-pmx:save?url=https://example.org/",
        ] {
            assert_eq!(target_of(other), None, "{other}");
        }
    }

    #[test]
    fn what_a_page_hands_over_has_an_end() {
        let long = format!(
            "atlas-pm:save?url=https://example.org/a&title={0}&text={0}",
            "x".repeat(TEXT + 1)
        );
        let page = handed(&long);
        assert_eq!((page.title.len(), page.text.len()), (TITLE, TEXT));
    }

    #[test]
    fn the_installers_register_the_address_pm_reads() {
        let conf: serde_json::Value =
            serde_json::from_str(include_str!("../../tauri.conf.json")).unwrap();
        let schemes = &conf["plugins"]["deep-link"]["desktop"]["schemes"];
        assert_eq!(schemes, &serde_json::json!([SCHEME]));
        for package in ["deb", "rpm"] {
            let template = &conf["bundle"]["linux"][package]["desktopTemplate"];
            assert_eq!(template, "pm.desktop", "{package}");
        }
        // Without `%u` a Linux desktop starts PM without telling it the address.
        assert!(include_str!("../../pm.desktop").contains("\nExec={{exec}} %u\n"));
    }
}
