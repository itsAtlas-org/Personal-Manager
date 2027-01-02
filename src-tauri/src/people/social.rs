// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

//! The social forms a vCard needs: the link for a name an iPhone wrote bare, the name inside a link
//! PM wrote, and a WhatsApp row's number for search.
//!
//! Also [`repair_stored`], for the rows PM 3.235.1 kept before it read an iPhone's social lines.
//!
//! The page (`src/lib/social.ts`) judges what a person types and decides what opens, strictly; this
//! only has to agree with it on the forms PM writes, which `src/lib/socialCases.json` holds both to.

use rusqlite::{params, Connection};
use serde_json::Value;

use super::fold::{digits_key, fold_key};
use super::{PROVIDER_GOOGLE, PROVIDER_ICLOUD, PROVIDER_VCARD};
use crate::error::Result;

/// The networks a profile link is built for, by the key a vCard's `TYPE` reads as.
pub(crate) const KEYS: [&str; 4] = ["instagram", "linkedin", "facebook", "whatsapp"];

const WA: &str = "https://wa.me/";

fn all(text: &str, max: usize, ok: impl Fn(char) -> bool) -> bool {
    !text.is_empty() && text.chars().count() <= max && text.chars().all(ok)
}

/// Percent-encode what a URL path can't hold as written (a LinkedIn name in another script).
fn encoded(text: &str) -> String {
    let mut out = String::new();
    for b in text.bytes() {
        if b.is_ascii_alphanumeric() || b == b'-' || b == b'%' {
            out.push(char::from(b));
        } else {
            out.push_str(&format!("%{b:02X}"));
        }
    }
    out
}

fn decoded(text: &str) -> String {
    let bytes = text.as_bytes();
    let mut out = Vec::with_capacity(bytes.len());
    let mut i = 0;
    while i < bytes.len() {
        let hex = bytes.get(i + 1..i + 3).filter(|_| bytes[i] == b'%');
        let byte = hex
            .and_then(|h| std::str::from_utf8(h).ok())
            .and_then(|h| u8::from_str_radix(h, 16).ok());
        match byte {
            Some(b) => {
                out.push(b);
                i += 3;
            }
            None => {
                out.push(bytes[i]);
                i += 1;
            }
        }
    }
    String::from_utf8_lossy(&out).into_owned()
}

/// A number written with its `+`, as `wa.me` takes it: digits alone.
fn wa_number(name: &str) -> Option<&str> {
    let digits = name.strip_prefix('+')?;
    (all(digits, 15, |c| c.is_ascii_digit()) && digits.len() >= 7).then_some(digits)
}

/// The profile link for a network's username, or `None` for a text that isn't one.
pub(crate) fn link(key: &str, name: &str) -> Option<String> {
    let dotted = |c: char| c.is_ascii_alphanumeric() || c == '.' || c == '_';
    match key {
        "instagram" => all(name, 30, dotted).then(|| format!("https://www.instagram.com/{name}/")),
        "linkedin" => {
            let (kind, slug) = match name.split_once('/') {
                Some((k @ ("company" | "school" | "showcase"), slug)) => (k, slug),
                Some(_) => return None,
                None => ("in", name),
            };
            all(slug, 100, |c| c.is_alphanumeric() || c == '-' || c == '%')
                .then(|| format!("https://www.linkedin.com/{kind}/{}/", encoded(slug)))
        }
        "facebook" => {
            let id = name.strip_prefix("profile.php?id=");
            let ok = match id {
                Some(id) => all(id, 30, |c| c.is_ascii_digit()),
                None => all(name, 50, |c| c.is_ascii_alphanumeric() || c == '.'),
            };
            ok.then(|| format!("https://www.facebook.com/{name}"))
        }
        "whatsapp" => match wa_number(name) {
            Some(digits) => Some(format!("{WA}{digits}")),
            None => (all(name, 35, dotted)
                && name.len() >= 3
                && name.chars().any(|c| c.is_ascii_alphabetic()))
            .then(|| format!("{WA}{name}")),
        },
        _ => None,
    }
}

/// The name in a link, only when the link is exactly the one [`link`] builds for that name: what an
/// export writes beside it must read back as the same text.
pub(crate) fn name_in(key: &str, url: &str) -> Option<String> {
    if !KEYS.contains(&key) {
        return None;
    }
    let path = url.strip_prefix("https://")?.split_once('/')?.1;
    let path = path.strip_suffix('/').unwrap_or(path);
    let name = match key {
        "linkedin" => match path.strip_prefix("in/") {
            Some(slug) => decoded(slug),
            None => decoded(path),
        },
        "whatsapp" if path.chars().all(|c| c.is_ascii_digit()) => format!("+{path}"),
        _ => path.to_string(),
    };
    (link(key, &name).as_deref() == Some(url)).then_some(name)
}

/// Parts of Instagram's own site that are nobody's profile, as `src/lib/social.ts` has them.
const NOT_PROFILES: [&str; 9] = [
    "p", "reel", "reels", "tv", "stories", "explore", "accounts", "invites", "_n",
];

/// Whose profile an address on LinkedIn or Instagram is: the name in it, in lower case, and the link PM writes
/// for it. Looser than [`name_in`], for addresses PM didn't write: another country's host, a language after
/// the name, a tracking part.
pub(crate) fn profile_at(key: &str, address: &str) -> Option<(String, String)> {
    let address = address.trim();
    let rest = ["https://", "http://"]
        .iter()
        .find_map(|head| {
            let start = address.get(..head.len())?;
            start
                .eq_ignore_ascii_case(head)
                .then(|| &address[head.len()..])
        })
        .unwrap_or(address);
    let (host, path) = rest.split_once('/')?;
    let host = host.to_ascii_lowercase();
    let path = path.split(['?', '#']).next()?;
    let mut parts = path.split('/').filter(|p| !p.is_empty());
    let name = match key {
        "instagram"
            if [
                "instagram.com",
                "www.instagram.com",
                "m.instagram.com",
                "instagr.am",
            ]
            .contains(&host.as_str()) =>
        {
            let first = parts.next()?;
            let name = if first == "_u" { parts.next()? } else { first };
            let other = NOT_PROFILES.iter().any(|p| name.eq_ignore_ascii_case(p));
            (!other && parts.next().is_none()).then(|| name.to_string())?
        }
        "linkedin" if host == "linkedin.com" || host.ends_with(".linkedin.com") => {
            (parts.next()? == "in").then_some(())?;
            decoded(parts.next()?)
        }
        _ => return None,
    };
    let name = name.to_lowercase();
    Some((name.clone(), link(key, &name)?))
}

/// The value of an `X-SOCIALPROFILE` line. `raw` is the line's value and `user` its `X-USER`: an
/// iPhone writes `x-apple:NAME` for a network it has no address for, which becomes the profile's
/// link where PM knows one.
pub(super) fn profile_value(key: &str, raw: &str, user: &str) -> String {
    let Some(rest) = apple(raw) else {
        let value = if raw.is_empty() { user } else { raw };
        return unnested(value);
    };
    let rest = decoded(rest);
    if rest.starts_with("http://") || rest.starts_with("https://") {
        return unnested(&rest);
    }
    let name = if user.is_empty() || user.contains('/') {
        &rest
    } else {
        user
    };
    link(key, name).unwrap_or_else(|| name.to_string())
}

/// What follows `x-apple:`, when that is what a value starts with.
pub(crate) fn apple(value: &str) -> Option<&str> {
    let head = value.get(..8)?;
    head.eq_ignore_ascii_case("x-apple:").then(|| &value[8..])
}

/// An address written after `x-apple:` in an `IMPP` line, which comes percent-encoded.
pub(super) fn apple_address(rest: &str) -> String {
    decoded(rest)
}

/// An address typed into an iPhone's Facebook box arrives after the network's own
/// (`http://www.facebook.com/https%3A//…`): the one inside is the profile's.
fn unnested(value: &str) -> String {
    let inner = value
        .split_once("facebook.com/http")
        .map(|(_, rest)| decoded(&format!("http{rest}")));
    match inner {
        Some(url) if url.starts_with("http://") || url.starts_with("https://") => url,
        _ => value.to_string(),
    }
}

/// What a link row PM 3.235.1 stored reads as now. It kept an iPhone's social line as it was written
/// (`x-apple:NAME`, an address after that or after Facebook's own) and an `IMPP` address still
/// percent-encoded. `None` for a value that is already what the parser makes of its card.
fn read_now(label: &str, value: &str) -> Option<String> {
    let key = label.to_ascii_lowercase();
    let starts = |head: &str| {
        let start = value.get(..head.len());
        start.is_some_and(|s| s.eq_ignore_ascii_case(head))
    };
    let now =
        if apple(value).is_some() || (key == "facebook" && value.contains("facebook.com/http")) {
            profile_value(&key, value, "")
        } else if starts("https%3a") || starts("http%3a") {
            decoded(value)
        } else {
            return None;
        };
    (!now.is_empty() && now != value).then_some(now)
}

/// Every link item in a source's stored copy, by label and value: what `f` gives back replaces the
/// value.
fn each_link(copy: &mut Value, f: &mut impl FnMut(&str, &str) -> Option<String>) {
    match copy {
        Value::Array(items) => items.iter_mut().for_each(|v| each_link(v, f)),
        Value::Object(map) => {
            let text = |key: &str| map.get(key).and_then(Value::as_str);
            let now = (text("kind") == Some("web"))
                .then(|| f(text("label").unwrap_or(""), text("value")?))
                .flatten();
            match now {
                Some(now) => {
                    map.insert("value".into(), now.into());
                }
                None => map.values_mut().for_each(|v| each_link(v, f)),
            }
        }
        _ => {}
    }
}

/// One of a person's source copies, as the repair found it.
struct Stored {
    id: i64,
    provider: String,
    copy: Value,
    /// The values of its link items.
    values: Vec<String>,
    /// The items a question is open about, by key.
    asked: Vec<String>,
}

fn stored_of(conn: &Connection, person_id: i64) -> Result<Vec<Stored>> {
    let found: Vec<(i64, String, String, Option<String>)> = conn
        .prepare_cached(
            "SELECT id, provider, snapshot, conflicts FROM person_sources \
              WHERE person_id = ?1 AND snapshot IS NOT NULL",
        )?
        .query_map(params![person_id], |r| {
            Ok((r.get(0)?, r.get(1)?, r.get(2)?, r.get(3)?))
        })?
        .collect::<std::result::Result<_, _>>()?;
    let stored = found.into_iter().filter_map(|(id, provider, text, asked)| {
        let mut copy = serde_json::from_str::<Value>(&text).ok()?;
        let mut values = Vec::new();
        each_link(&mut copy, &mut |_, value| {
            values.push(value.to_string());
            None
        });
        let asked: Vec<Value> = asked
            .and_then(|t| serde_json::from_str(&t).ok())
            .unwrap_or_default();
        let asked = asked
            .iter()
            .filter_map(|c| c["item_key"].as_str().map(str::to_string))
            .collect();
        Some(Stored {
            id,
            provider,
            copy,
            values,
            asked,
        })
    });
    Ok(stored.collect())
}

/// [`repair_stored`] for one person.
fn repair_person(tx: &Connection, person_id: i64) -> Result<usize> {
    let stored = stored_of(tx, person_id)?;
    // Whether a copy from anywhere but `provider` has the link, as written or as it reads now.
    let elsewhere = |provider: &str, was: &str, now: &str| {
        let mut others = stored.iter().filter(|s| s.provider != provider);
        others.any(|s| s.values.iter().any(|v| v == was || v == now))
    };
    let mut changed = 0;

    let rows: Vec<(i64, String, String)> = tx
        .prepare_cached(
            "SELECT id, label, value FROM person_details WHERE person_id = ?1 AND kind = 'web'",
        )?
        .query_map(params![person_id], |r| {
            Ok((r.get(0)?, r.get(1)?, r.get(2)?))
        })?
        .collect::<std::result::Result<_, _>>()?;
    for (id, label, value) in rows {
        let Some(now) = read_now(&label, &value) else {
            continue;
        };
        // A row only Google has a copy of is what Google holds: nothing reads it another way.
        let google = stored
            .iter()
            .any(|s| s.provider == PROVIDER_GOOGLE && s.values.contains(&value));
        if google && !elsewhere(PROVIDER_GOOGLE, &value, &now) {
            continue;
        }
        tx.execute(
            "UPDATE person_details SET value = ?2 WHERE id = ?1",
            params![id, now],
        )?;
        changed += 1;
    }
    if changed > 0 {
        super::rekey_person(tx, person_id)?;
    }

    for source in &stored {
        let apple = source.provider == PROVIDER_ICLOUD;
        let mut copy = source.copy.clone();
        // Google's reading of a contact never changed, so its copy stays what Google holds. An
        // Apple write still unanswered (`sent`) may be on the card as written.
        if !(source.provider == PROVIDER_VCARD || (apple && copy.get("sent").is_none())) {
            continue;
        }
        let mut moves = Vec::new();
        each_link(&mut copy, &mut |label, value| {
            let now = read_now(label, value)?;
            let was = fold_key(value);
            // With Google or a file holding it too, PM may have put it on the Apple card itself, as
            // a `URL` line, which is read as written. In doubt the next read of the card settles it.
            if apple && (source.asked.contains(&was) || elsewhere(PROVIDER_ICLOUD, value, &now)) {
                return None;
            }
            moves.push((was, fold_key(&now)));
            Some(now)
        });
        if !moves.is_empty() {
            tx.execute(
                "UPDATE person_sources SET snapshot = ?2 WHERE id = ?1",
                params![source.id, copy.to_string()],
            )?;
            // A detail's `src_key` names an item of this copy, so it moves only with the copy.
            super::pairs::rekeyed(tx, person_id, source.id, &moves)?;
            changed += 1;
        }
    }
    Ok(changed)
}

/// Put what PM 3.235.1 stored from an iPhone's social lines into the form the parser reads those
/// lines in now. Left alone, one card reads as two values: a deleted row comes back and importing a
/// file again adds a second one.
///
/// A copy of what a provider holds is rewritten only where the provider is sure to read that way
/// now, and nothing is marked for sending: a copy left as it was still matches its contact, so the
/// next pass reads the row as PM's own edit (or, for an Apple card that reads the new way, as the
/// same edit on both sides) and asks nothing.
///
/// Run at every open: it changes nothing once done, and an older build sharing the vault can write
/// the old forms again. Returns how many rows and copies it changed.
pub(crate) fn repair_stored(conn: &Connection) -> Result<usize> {
    // What may hold an old form; `read_now` decides.
    const OLD: &str = "(instr(lower(held), 'x-apple:') OR instr(lower(held), '%3a') \
                       OR instr(held, 'facebook.com/http'))";
    super::in_tx(conn, |tx| {
        let people: Vec<i64> = tx
            .prepare(&format!(
                "SELECT person_id FROM \
                   (SELECT person_id, value AS held FROM person_details WHERE kind = 'web' \
                    UNION ALL SELECT person_id, snapshot FROM person_sources) \
                  WHERE person_id IS NOT NULL AND {OLD} GROUP BY person_id"
            ))?
            .query_map([], |r| r.get(0))?
            .collect::<std::result::Result<_, _>>()?;
        let mut changed = 0;
        for person_id in people {
            changed += repair_person(tx, person_id)?;
        }
        Ok(changed)
    })
}

/// The digit key of the number a link row holds (a `wa.me` link, or a number written with its `+`),
/// so a WhatsApp number is found by searching for it.
pub(super) fn number_key(value: &str) -> Option<String> {
    let value = value.trim();
    if let Some(rest) = value.strip_prefix(WA) {
        return wa_number(&format!("+{rest}")).map(|d| format!("+{d}"));
    }
    let phone = value.starts_with('+')
        && value
            .chars()
            .all(|c| c.is_ascii_digit() || " +-().".contains(c));
    let key = digits_key(value);
    (phone && key.len() > 7).then_some(key)
}

/// The sites whose links end in somebody's name (their own subdomains with them).
const NAMED_SITES: [&str; 21] = [
    "instagram.com",
    "linkedin.com",
    "facebook.com",
    "fb.com",
    "wa.me",
    "x.com",
    "twitter.com",
    "github.com",
    "tiktok.com",
    "youtube.com",
    "threads.net",
    "threads.com",
    "bsky.app",
    "mastodon.social",
    "mastodon.online",
    "mstdn.social",
    "t.me",
    "snapchat.com",
    "reddit.com",
    "twitch.tv",
    "pinterest.com",
];

/// The username a link row holds, with an `@` before it so that a search finds the person whether or
/// not it is typed with one: the name at the end of a social link, or a name written on its own.
/// `None` for other sites and their bare domains, for words, and for a WhatsApp number, which [`number_key`] reads.
pub(super) fn username(value: &str) -> Option<String> {
    let value = value.trim();
    if value.chars().any(char::is_whitespace) {
        return None;
    }
    let address = value.split_once("://").map_or(value, |(_, rest)| rest);
    let name = match address.split_once('/') {
        None => {
            let lower = value.to_ascii_lowercase();
            let domain = lower.starts_with("www.")
                || [".com", ".net", ".org", ".edu", ".gov"]
                    .iter()
                    .any(|end| lower.ends_with(end));
            if domain || value.starts_with('+') || value.contains(':') {
                return None;
            }
            value.to_string()
        }
        Some((host, path)) => {
            let host = host.to_ascii_lowercase();
            let site = NAMED_SITES.iter().find(|site| {
                host.strip_suffix(**site)
                    .is_some_and(|sub| sub.is_empty() || sub.ends_with('.'))
            })?;
            let name = match path.split_once("profile.php?id=") {
                Some((_, id)) => id.split('&').next()?.to_string(),
                None => {
                    let path = path.split(['?', '#']).next()?.trim_end_matches('/');
                    let mut parts = path.rsplit('/');
                    let last = parts.next()?;
                    // LinkedIn puts the language of a translated profile after the name.
                    match path.starts_with("in/") && path.matches('/').count() == 2 {
                        true => decoded(parts.next()?),
                        false => decoded(last),
                    }
                }
            };
            if *site == "wa.me" && name.chars().all(|c| c.is_ascii_digit()) {
                return None;
            }
            name
        }
    };
    // A decoded name may hold a control character, and one of those parts the key's two halves.
    let name: String = name.chars().filter(|c| !c.is_control()).collect();
    let name = name.trim_start_matches('@');
    (!name.is_empty()).then(|| format!("@{name}"))
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::people::card::{Card, CardDetail};
    use crate::people::export::write_card;
    use crate::people::vcard::parse_vcf;

    /// The forms the page builds (`social.test.ts` reads the same file).
    #[test]
    fn the_links_and_names_are_the_page_s() {
        let cases: Vec<[String; 3]> =
            serde_json::from_str(include_str!("../../../src/lib/socialCases.json")).unwrap();
        for [key, name, url] in &cases {
            assert_eq!(link(key, name).as_deref(), Some(url.as_str()), "{name}");
            assert_eq!(name_in(key, url).as_deref(), Some(name.as_str()), "{url}");
        }
    }

    #[test]
    fn a_text_that_is_no_username_makes_no_link() {
        for (key, name) in [
            ("instagram", "ada example"),
            ("instagram", "ada/../evil"),
            ("linkedin", "evil.example/in"),
            ("facebook", "groups/ada"),
            ("whatsapp", "12345"),
            ("whatsapp", "+12"),
            ("x", "ada"),
        ] {
            assert_eq!(link(key, name), None, "{key} {name}");
        }
        assert_eq!(name_in("instagram", "https://evil.example/ada/"), None);
        assert_eq!(name_in("instagram", "https://instagram.com/ada"), None);
    }

    #[test]
    fn a_username_is_read_from_a_link_or_a_name_on_its_own() {
        for (value, want) in [
            ("https://www.instagram.com/cleo.marsh/", Some("cleo.marsh")),
            ("http://instagram.com/cleo.marsh?igsh=1", Some("cleo.marsh")),
            (
                "https://uk.linkedin.com/in/zo%C3%AB-example/",
                Some("zoë-example"),
            ),
            (
                "https://www.facebook.com/profile.php?id=1000&x=1",
                Some("1000"),
            ),
            ("https://wa.me/cleo_m", Some("cleo_m")),
            ("https://wa.me/442079460000", None),
            (
                "https://bsky.app/profile/cleo.example",
                Some("cleo.example"),
            ),
            ("https://www.tiktok.com/@cleo", Some("cleo")),
            ("https://x.com/a%1Fb", Some("ab")),
            ("instagram.com/cleo.marsh", Some("cleo.marsh")),
            (
                "https://www.linkedin.com/in/cleo-marsh/en",
                Some("cleo-marsh"),
            ),
            ("https://mastodon.social/@cleo_m", Some("cleo_m")),
            ("www.cleo.example", None),
            ("cleo-example.com", None),
            ("cleo.example/about", None),
            ("https://x.com/", None),
            ("https://notx.com/cleo", None),
            ("https://cleo.example/about", None),
            ("@cleo_m", Some("cleo_m")),
            ("+44 20 7946 0000", None),
            ("+442079460000", None),
            ("cleo on insta", None),
        ] {
            let want = want.map(|name| format!("@{name}"));
            assert_eq!(username(value), want, "{value}");
        }
    }

    fn web(label: &str, value: &str) -> CardDetail {
        CardDetail {
            kind: "web".into(),
            label: label.into(),
            value: value.into(),
            ..Default::default()
        }
    }

    fn read(lines: &str) -> Vec<(String, String)> {
        let text = format!("BEGIN:VCARD\r\nVERSION:3.0\r\nFN:Dee\r\n{lines}END:VCARD\r\n");
        let card = parse_vcf(text.as_bytes()).cards.remove(0);
        card.details
            .into_iter()
            .map(|d| (d.label, d.value))
            .collect()
    }

    /// Every social row comes back from a file as the row it went out as.
    #[test]
    fn a_file_s_socials_come_back_as_the_same_rows() {
        let details = vec![
            web("Instagram", "https://www.instagram.com/dee.example/"),
            web("LinkedIn", "https://www.linkedin.com/in/dee-example/"),
            web("LinkedIn", "https://www.linkedin.com/company/example-co/"),
            web("Facebook", "https://www.facebook.com/dee.example"),
            web("WhatsApp", "https://wa.me/dee_example"),
            web("WhatsApp", "https://wa.me/442079460000"),
            web("Instagram", "dee on insta"),
            web("instagram", "https://instagram.com/dee"),
        ];
        let card = Card {
            display_name: "Dee".into(),
            details: details.clone(),
            ..Default::default()
        };
        let mut out = String::new();
        write_card(&mut out, &card, None);
        let out = out.replace("\r\n ", "");
        // The forms an iPhone keeps: the name for Instagram and WhatsApp, the address for the rest.
        for line in [
            "X-SOCIALPROFILE;TYPE=Instagram;X-USER=dee.example:x-apple:dee.example\r\n",
            "X-SOCIALPROFILE;TYPE=WhatsApp;X-USER=dee_example:x-apple:dee_example\r\n",
            "X-SOCIALPROFILE;TYPE=linkedin;X-USER=dee-example:https://www.linkedin.com/in/dee-example/\r\n",
            ".URL:https://wa.me/442079460000\r\n",
        ] {
            assert!(out.contains(line), "{line} not in {out}");
        }
        let back = parse_vcf(out.as_bytes()).cards.remove(0).details;
        let said = |d: &[CardDetail]| {
            let mut all: Vec<(String, String)> = d
                .iter()
                .map(|d| (d.label.clone(), d.value.clone()))
                .collect();
            all.sort();
            all
        };
        assert_eq!(said(&back), said(&details));
    }

    #[test]
    fn an_iphone_s_social_lines_read_as_profile_links() {
        let rows = read(
            "X-SOCIALPROFILE;type=INSTAGRAM;x-user=dee:x-apple:dee\r\n\
             X-SOCIALPROFILE;type=WhatsApp:x-apple:dee_example\r\n\
             X-SOCIALPROFILE;type=Instagram;x-user=\"https://www.instagram.com/dee/\":x-apple:https%3A//www.instagram.com/dee/\r\n\
             X-SOCIALPROFILE;type=facebook:http://www.facebook.com/https%3A//www.facebook.com/dee.example/\r\n\
             item1.IMPP;X-SERVICE-TYPE=WA Business:x-apple:https%3A//wa.me/message/CODE\r\n",
        );
        let values: Vec<&str> = rows.iter().map(|(_, v)| v.as_str()).collect();
        assert_eq!(
            values,
            [
                "https://www.instagram.com/dee/",
                "https://wa.me/dee_example",
                "https://www.instagram.com/dee/",
                "https://www.facebook.com/dee.example/",
                "https://wa.me/message/CODE",
            ]
        );
        assert_eq!(rows[0].0, "Instagram");
        assert_eq!(rows[1].0, "WhatsApp");
    }

    /// A row and a copy exactly as 3.235.1 wrote them from an iPhone's lines end up as the parser
    /// reads those lines now.
    #[test]
    fn what_3_235_1_stored_is_put_into_the_form_the_parser_reads() {
        use crate::people::tests::{add_source, draft, store, text};
        // (label, stored by 3.235.1, the card's line)
        let cases = [
            (
                "Instagram",
                "x-apple:dee",
                "X-SOCIALPROFILE;type=Instagram;x-user=dee:x-apple:dee",
            ),
            (
                "WhatsApp",
                "x-apple:dee_example",
                "X-SOCIALPROFILE;type=WhatsApp:x-apple:dee_example",
            ),
            (
                "Facebook",
                "http://www.facebook.com/https%3A//www.facebook.com/dee.example/",
                "X-SOCIALPROFILE;type=facebook:http://www.facebook.com/https%3A//www.facebook.com/dee.example/",
            ),
            (
                "WA Business",
                "https%3A//wa.me/message/CODE",
                "item1.IMPP;X-SERVICE-TYPE=WA Business:x-apple:https%3A//wa.me/message/CODE",
            ),
        ];
        let (_dir, conn) = store();
        let mut dee = draft("Dee", "Example");
        dee.details = cases
            .iter()
            .map(|(label, old, _)| crate::people::DetailDraft {
                label: (*label).into(),
                ..crate::people::tests::detail("web", old)
            })
            .collect();
        let id = crate::people::create_person(&conn, &dee).unwrap();
        let items: Vec<(&str, &str)> = cases.iter().map(|(l, old, _)| (*l, *old)).collect();
        let link = add_source(
            &conn,
            id,
            "icloud",
            Some("/card/dee.vcf"),
            "linked",
            Some(&snapshot_with(&items)),
        );
        agreed(&conn, id, link);

        assert_eq!(repair_stored(&conn).unwrap(), 5);
        assert_eq!(repair_stored(&conn).unwrap(), 0);

        let lines: String = cases.iter().map(|c| format!("{}\r\n", c.2)).collect();
        let read_back = read(&lines);
        let copy: Value =
            serde_json::from_str(&text(&conn, "SELECT snapshot FROM person_sources")).unwrap();
        for (i, (label, old, _)) in cases.iter().enumerate() {
            let now = &read_back[i].1;
            assert_ne!(now, old);
            let row: (String, String, String) = conn
                .query_row(
                    "SELECT value, value_key, src_key FROM person_details WHERE label = ?1",
                    params![label],
                    |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?)),
                )
                .unwrap();
            let src_key = keyed(&[(link, now)]);
            assert_eq!(row, (now.clone(), fold_key(now), src_key), "{label}");
            assert_eq!(copy["card"]["details"][i]["value"], **now, "{label}");
        }
    }

    fn snapshot_with(links: &[(&str, &str)]) -> String {
        let items: Vec<Value> = links
            .iter()
            .map(|(label, v)| serde_json::json!({"kind": "web", "label": label, "value": v}))
            .collect();
        serde_json::json!({"card": {"display_name": "Dee", "details": items}}).to_string()
    }

    /// `src_key` as a pass leaves it once the link and PM agree.
    fn agreed(conn: &Connection, person: i64, link: i64) {
        crate::people::in_tx(conn, |tx| {
            crate::people::pairs::agree(tx, person, link, &[])
        })
        .unwrap();
    }

    fn keyed(links: &[(i64, &str)]) -> String {
        let keys: std::collections::BTreeMap<i64, String> =
            links.iter().map(|(id, v)| (*id, fold_key(v))).collect();
        serde_json::to_string(&keys).unwrap()
    }

    /// A provider's copy is rewritten only where its contact is sure to read the new way.
    #[test]
    fn a_copy_that_may_hold_the_old_text_is_left_as_it_is() {
        use crate::people::tests::{add_source, detail, draft, store, text};
        const OLD: &str = "x-apple:dee";
        const NEW: &str = "https://www.instagram.com/dee/";
        struct Case {
            /// The copies PM has of the person, each holding the old text.
            links: &'static [&'static str],
            /// What each copy, and the row, say after.
            copies: &'static [&'static str],
            row: &'static str,
        }
        let cases = [
            // Google never read it another way.
            Case {
                links: &["google"],
                copies: &[OLD],
                row: OLD,
            },
            // PM sent an iPhone's line on to Google, or the other way round: which is unknown.
            Case {
                links: &["google", "icloud"],
                copies: &[OLD, OLD],
                row: NEW,
            },
            // The same with a file: it is read anew, and stays a reason for doubt at the next open.
            Case {
                links: &["vcard", "icloud"],
                copies: &[NEW, OLD],
                row: NEW,
            },
            Case {
                links: &["google", "vcard"],
                copies: &[OLD, NEW],
                row: NEW,
            },
        ];
        for case in cases {
            let (_dir, conn) = store();
            let mut dee = draft("Dee", "Example");
            dee.details = vec![crate::people::DetailDraft {
                label: "Instagram".into(),
                ..detail("web", OLD)
            }];
            let id = crate::people::create_person(&conn, &dee).unwrap();
            let links: Vec<i64> = case
                .links
                .iter()
                .map(|provider| {
                    let at = format!("{provider}/dee");
                    let copy = snapshot_with(&[("Instagram", OLD)]);
                    add_source(&conn, id, provider, Some(&at), "linked", Some(&copy))
                })
                .collect();
            let synced: Vec<i64> = case
                .links
                .iter()
                .zip(&links)
                .filter(|(provider, _)| **provider != "vcard")
                .map(|(_, link)| *link)
                .collect();
            for &link in &synced {
                agreed(&conn, id, link);
            }
            repair_stored(&conn).unwrap();
            assert_eq!(repair_stored(&conn).unwrap(), 0, "{:?}", case.links);

            let row = text(&conn, "SELECT value FROM person_details");
            assert_eq!(row, case.row, "{:?}", case.links);
            for (link, want) in links.iter().zip(case.copies) {
                let sql = format!("SELECT snapshot FROM person_sources WHERE id = {link}");
                let copy = text(&conn, &sql);
                assert_eq!(
                    copy,
                    snapshot_with(&[("Instagram", want)]),
                    "{:?}",
                    case.links
                );
            }
            // No copy of a synced link moved, so none of their keys did.
            let keys: Vec<(i64, &str)> = synced.iter().map(|&link| (link, OLD)).collect();
            let src_key = text(&conn, "SELECT src_key FROM person_details");
            assert_eq!(src_key, keyed(&keys), "{:?}", case.links);
            let dirty = text(
                &conn,
                "SELECT COALESCE(MAX(dirty_at), '') FROM person_sources",
            );
            assert_eq!(dirty, "2026-11-01T00:00:00.000Z", "nothing newly marked");
        }
    }

    /// An Apple write still unanswered, or a question open about the line, leaves that copy alone.
    #[test]
    fn an_unsettled_apple_copy_is_left_as_it_is() {
        use crate::people::tests::{add_source, detail, draft, store, text};
        const OLD: &str = "x-apple:dee";
        let plain = snapshot_with(&[("Instagram", OLD)]);
        let mut sent: Value = serde_json::from_str(&plain).unwrap();
        sent["sent"] = sent["card"].clone();
        let asked = serde_json::json!([{"field": "web", "item_key": fold_key(OLD)}]).to_string();
        for (copy, conflicts) in [(sent.to_string(), None), (plain, Some(asked))] {
            let (_dir, conn) = store();
            let mut dee = draft("Dee", "Example");
            dee.details = vec![detail("web", OLD)];
            let id = crate::people::create_person(&conn, &dee).unwrap();
            add_source(&conn, id, "icloud", Some("/dee.vcf"), "linked", Some(&copy));
            conn.execute("UPDATE person_sources SET conflicts = ?1", [conflicts])
                .unwrap();
            repair_stored(&conn).unwrap();
            assert_eq!(text(&conn, "SELECT snapshot FROM person_sources"), copy);
        }
    }

    #[test]
    fn a_number_is_read_from_a_link_or_its_plus() {
        assert_eq!(
            number_key("https://wa.me/442079460000").as_deref(),
            Some("+442079460000")
        );
        assert_eq!(
            number_key("+44 20 7946 0000").as_deref(),
            Some("+442079460000")
        );
        assert_eq!(number_key("https://wa.me/ada_example"), None);
        assert_eq!(number_key("https://example.org/442079460000"), None);
    }
}
