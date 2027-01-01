// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

//! Sites that are written to be taken for another: `paypa1.com`, `rnicrosoft.com`, `аpple.com` with a
//! Cyrillic а. Comparing letters and nothing else: no model and no lookup online, so nobody learns which
//! links a person gets (INVARIANTS.md I-47). Pure.
//!
//! What a site is compared with is a short list of well-known ones (`lookalike/known.txt`) and the person's
//! own: those they wrote to, and those that have written to them for a while. Three things make a lookalike:
//! letters that are swapped for their doubles, one slip of the pen in a longer name, and the whole name of
//! the real site written in front of another (`paypal.com.login.example`).
//!
//! It is a hint and no verdict. A wrong one teaches people to look past the right ones, so PM says nothing
//! where it isn't sure: see `tests::honest_sites_are_left_alone` and the lists' own headers. A brand with a
//! word beside it (`paypal-login.example`) and another ending (`paypal.example`) say nothing by themselves,
//! as the brands do both.

use std::collections::{HashMap, HashSet};
use std::sync::LazyLock;

use unicode_normalization::char::is_combining_mark;
use unicode_normalization::UnicodeNormalization;

/// A site as it is compared.
#[derive(Debug, Clone, PartialEq, Eq)]
struct Site {
    /// What its owner registered: `paypal.com` of `www.paypal.com`.
    whole: String,
    /// The name in it: `paypal`.
    name: String,
    /// The name with every letter as the one it can be taken for.
    plain: String,
}

/// Short endings of two parts, such as the `co.uk` of `shop.co.uk`, are at most this long before the dot.
const SHORT: usize = 3;

impl Site {
    /// The site a host belongs to. `None` for a number or a single word.
    fn of(host: &str) -> Option<Site> {
        let host = unicode(host);
        let parts: Vec<&str> = host.split('.').collect();
        let last = *parts.last()?;
        if parts.len() < 2 || parts.iter().any(|p| p.is_empty()) || last.parse::<u8>().is_ok() {
            return None;
        }
        let before = parts[parts.len() - 2];
        let two = parts.len() > 2
            && last.chars().count() == 2
            && (before.len() <= SHORT
                || ["asso", "bank", "gouv", "govt", "info"].contains(&before));
        let own = parts.len() - if two { 3 } else { 2 };
        let name = parts[own].to_string();
        Some(Site {
            whole: parts[own..].join("."),
            plain: plain(&name),
            name,
        })
    }

    fn letters(&self) -> usize {
        self.name.chars().count()
    }

    /// Under an ending that is given only to a state's offices, its army or schools.
    fn is_given_by_a_state(&self) -> bool {
        let mut ends = self.whole.split('.').skip(1);
        ends.any(|e| ["ac", "edu", "gob", "gouv", "gov", "govt", "mil"].contains(&e))
    }

    /// Made of more than small Latin letters, as most swaps are.
    fn is_mixed(&self) -> bool {
        !self.name.chars().all(|c| c.is_ascii_lowercase())
    }
}

/// A host in its own letters: another alphabet comes as "xn--…".
fn unicode(host: &str) -> String {
    let (host, _) = idna::domain_to_unicode(host.trim_end_matches('.'));
    host.to_lowercase()
}

/// The Latin letter another one is taken for.
fn double(c: char) -> char {
    match c {
        'а' | 'α' | 'ɑ' => 'a',
        'в' | 'β' | 'ь' => 'b',
        'с' | 'ϲ' => 'c',
        'ԁ' | 'đ' => 'd',
        'е' | 'є' | 'ε' | '3' => 'e',
        'ƒ' => 'f',
        'ɡ' | 'ց' => 'g',
        'һ' | 'н' | 'հ' => 'h',
        // A capital I, a small l and a 1 are one stroke in many fonts.
        'і' | 'ı' | 'ι' | 'ɩ' | 'ӏ' | 'ł' | 'ǀ' | 'i' | '1' => 'l',
        'ј' => 'j',
        'к' | 'κ' => 'k',
        'м' => 'm',
        'п' | 'η' | 'ո' | 'ɴ' => 'n',
        'о' | 'ο' | 'ø' | 'օ' | 'σ' | '0' => 'o',
        'р' | 'ρ' => 'p',
        'ԛ' => 'q',
        'г' => 'r',
        'ѕ' | '5' => 's',
        'т' | 'τ' => 't',
        'υ' | 'ս' => 'u',
        'ν' | 'ѵ' => 'v',
        'ԝ' | 'ω' | 'ш' => 'w',
        'х' | 'χ' => 'x',
        'у' | 'γ' | 'ү' => 'y',
        c => c,
    }
}

/// A name with every letter as the one it can be taken for: two names with the same look the same.
fn plain(name: &str) -> String {
    let letters: String = name
        .nfkd()
        .filter(|c| !is_combining_mark(*c))
        .map(double)
        .collect();
    letters.replace("rn", "m").replace("vv", "w")
}

/// Whether one slip of the pen makes `a` of `b`: a letter more, less or another, or two in the wrong order.
/// Not the first letter, which a person sees: most names that differ there are names of their own.
fn one_slip(a: &str, b: &str) -> bool {
    let (a, b): (Vec<char>, Vec<char>) = (a.chars().collect(), b.chars().collect());
    let same = a.iter().zip(&b).take_while(|(x, y)| x == y).count();
    if same == 0 || a == b {
        return false;
    }
    let (a, b) = (&a[same..], &b[same..]);
    match (a, b) {
        // Another number is another of theirs ("pages02", "pages03").
        ([x, a @ ..], [y, b @ ..]) if a == b => !(x.is_ascii_digit() && y.is_ascii_digit()),
        ([a1, a2, a @ ..], [b1, b2, b @ ..]) if a == b && a1 == b2 && a2 == b1 => true,
        ([_, a @ ..], b) if a == b => true,
        (a, [_, b @ ..]) => a == b,
        _ => false,
    }
}

fn lines(text: &'static str) -> impl Iterator<Item = &'static str> {
    text.lines()
        .map(str::trim)
        .filter(|line| !line.is_empty() && !line.starts_with('#'))
}

/// Each well-known site, and whether a slip of the pen counts there.
static KNOWN: LazyLock<Vec<(Site, bool)>> = LazyLock::new(|| {
    lines(include_str!("lookalike/known.txt"))
        .filter_map(|line| {
            let host = line.trim_start_matches('=');
            Some((Site::of(host)?, host == line))
        })
        .collect()
});

/// Honest sites and names that are a letter away from one.
static REAL: LazyLock<HashSet<&str>> =
    LazyLock::new(|| lines(include_str!("lookalike/real.txt")).collect());

/// What a name has at least to be compared for its letters, and for a slip of the pen.
const LETTERS: usize = 4;
const LETTERS_FOR_A_SLIP: usize = 5;
/// The same for a site only the person knows: PM can't tell which honest names are near it.
const LETTERS_FOR_A_SLIP_OF_THEIRS: usize = 7;

/// The person's own sites.
#[derive(Debug, Default)]
pub struct Own {
    /// Where they wrote to somebody.
    written: HashMap<String, Site>,
    /// What has written to them for a while, outside of Spam and the bin.
    long: HashMap<String, Site>,
}

/// The mail of one sender: how many, and the days of the first and the last.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Sender {
    pub address: String,
    pub mails: usize,
    pub first: String,
    pub last: String,
}

/// A false site comes once or for a few days, so one that has written this often, in this many months, is
/// somebody's.
const MAILS: usize = 5;
const MONTHS: usize = 3;

impl Own {
    /// `written`: the addresses the person wrote to.
    pub fn new(written: &[String], senders: &[Sender]) -> Own {
        let host = |address: &str| address.rsplit_once('@').and_then(|(_, h)| Site::of(h));
        let mut by_site: HashMap<String, (Site, usize, HashSet<&str>, &str, &str)> = HashMap::new();
        for s in senders {
            let Some(site) = host(&s.address) else {
                continue;
            };
            let all = by_site.entry(site.whole.clone()).or_insert((
                site,
                0,
                HashSet::new(),
                &s.first,
                &s.last,
            ));
            all.1 += s.mails;
            all.3 = all.3.min(&s.first);
            all.4 = all.4.max(&s.last);
        }
        Own {
            written: written
                .iter()
                .filter_map(|a| host(a))
                .map(|s| (s.whole.clone(), s))
                .collect(),
            long: by_site
                .into_iter()
                .filter(|(_, (_, mails, _, first, last))| {
                    *mails >= MAILS && months_between(first, last) >= MONTHS
                })
                .map(|(whole, (site, ..))| (whole, site))
                .collect(),
        }
    }
}

/// Whole months from one day to a later one, both as "2026-12-29…".
fn months_between(first: &str, last: &str) -> usize {
    let months = |day: &str| -> Option<usize> {
        Some(day.get(..4)?.parse::<usize>().ok()? * 12 + day.get(5..7)?.parse::<usize>().ok()?)
    };
    match (months(first), months(last)) {
        (Some(a), Some(b)) => b.saturating_sub(a),
        _ => 0,
    }
}

/// The site a host is written to be taken for, or `None`.
pub fn looks_like(host: &str, own: &Own) -> Option<String> {
    let site = Site::of(host)?;
    if REAL.contains(site.whole.as_str()) || KNOWN.iter().any(|(k, _)| k.whole == site.whole) {
        return None;
    }
    // A name that is honest by itself can still have another's in front of it.
    let honest = site.is_given_by_a_state()
        || REAL.contains(site.name.as_str())
        || KNOWN.iter().any(|(k, _)| k.name == site.name);
    let same_look = |of: &&Site| {
        let least = LETTERS - usize::from(site.is_mixed());
        !honest && of.letters() >= least && of.plain == site.plain && of.name != site.name
    };
    let slip = |of: &Site, least: usize| {
        !honest && of.letters() >= least && one_slip(&site.name, &of.name)
    };
    let host = unicode(host);
    // With a dot at both ends, so that only whole parts of the name count.
    let before = format!(".{}", host.strip_suffix(&site.whole).unwrap_or_default());
    let in_front = |of: &&Site| of.name != site.name && before.contains(&format!(".{}.", of.whole));

    let known = || KNOWN.iter().map(|(k, _)| k);
    // A double of a well-known one stays one however often it wrote, and when the person fell for it once.
    if let Some(of) = known().find(same_look) {
        return Some(of.whole.clone());
    }
    if own.written.contains_key(&site.whole) || own.long.contains_key(&site.whole) {
        return None;
    }
    let theirs = || own.written.values().chain(own.long.values());
    theirs()
        .find(same_look)
        // Not what merely writes to them: a shop's newsletter has the shop's name in front of its sender's.
        .or_else(|| known().chain(own.written.values()).find(in_front))
        .or_else(|| {
            let mut careless = KNOWN.iter().filter(|(_, slips)| *slips).map(|(k, _)| k);
            careless.find(|k| slip(k, LETTERS_FOR_A_SLIP))
        })
        .or_else(|| {
            let mut written = own.written.values();
            written.find(|s| slip(s, LETTERS_FOR_A_SLIP_OF_THEIRS))
        })
        .map(|of| of.whole.clone())
}

#[cfg(test)]
mod tests {
    use super::*;

    fn known(host: &str) -> Option<String> {
        looks_like(host, &Own::default())
    }

    fn sender(address: &str, mails: usize, first: &str, last: &str) -> Sender {
        Sender {
            address: address.into(),
            mails,
            first: first.into(),
            last: last.into(),
        }
    }

    #[test]
    fn letters_swapped_for_their_doubles_are_seen() {
        for (host, like) in [
            ("paypa1.com", "paypal.com"),
            ("www.PayPa1.com", "paypal.com"),
            ("rnicrosoft.com", "microsoft.com"),
            ("login.micros0ft.example", "microsoft.com"),
            // A Cyrillic а, as a browser writes it and as a mail may.
            ("xn--pple-43d.com", "apple.com"),
            ("аpple.com", "apple.com"),
            ("dh1.example", "dhl.com"),
            ("amazön.example", "amazon.com"),
            // Ordinary words are a letter away from this one, but none has a nought in it.
            ("n0tion.example", "notion.so"),
        ] {
            assert_eq!(known(host).as_deref(), Some(like), "{host}");
        }
    }

    #[test]
    fn one_slip_of_the_pen_is_seen_in_a_longer_name() {
        for host in ["paypall.com", "paypl.com", "papyal.com", "pay-pal.example"] {
            assert_eq!(known(host).as_deref(), Some("paypal.com"), "{host}");
        }
        // Two are another name, and so is another first letter.
        for host in [
            "payxxl.com",
            "maypal.com",
            "notation.example",
            "nation.example",
        ] {
            assert_eq!(known(host), None, "{host}");
        }
    }

    #[test]
    fn a_real_name_in_front_of_another_site_is_seen() {
        assert_eq!(
            known("www.paypal.com.login.example").as_deref(),
            Some("paypal.com")
        );
        assert_eq!(known("gov.uk.refund.example").as_deref(), Some("gov.uk"));
        // Also where the site's own name says nothing wrong.
        assert!(known("paypal.com.window.example").is_some());
        // Only as whole parts, and not where a company stands between for everybody.
        assert_eq!(known("notpaypal.com.login.example"), None);
        assert_eq!(known("paypal.company.example"), None);
        assert_eq!(known("www.paypal.com.mcas.ms"), None);
    }

    #[test]
    fn honest_sites_are_left_alone() {
        for host in [
            "paypal.com",
            "www.paypal.com",
            "paypal.de",
            "signin.ebay.co.uk",
            "hdfcbank.bank.in",
            "nation.africa",
            "notino.de",
            "discovery.com",
            "telecom.example",
            "blockchair.com",
            "google-analytics.com",
            "paypal-community.com",
            "pier4.example",
            "192.168.1.1",
            "localhost",
            "",
            "..",
        ] {
            assert_eq!(known(host), None, "{host}");
        }
        for (site, _) in KNOWN.iter() {
            assert_eq!(known(&site.whole), None, "{}", site.whole);
        }
    }

    #[test]
    fn the_lists_say_each_site_once() {
        let mut seen = HashSet::new();
        for (site, _) in KNOWN.iter() {
            assert!(seen.insert(&site.whole), "{} is there twice", site.whole);
        }
        let real: Vec<&str> = lines(include_str!("lookalike/real.txt")).collect();
        assert_eq!(real.len(), REAL.len());
        // Each line of theirs is one that can be read.
        let known = lines(include_str!("lookalike/known.txt")).count();
        assert_eq!(known, KNOWN.len());
    }

    #[test]
    fn the_persons_own_sites_are_minded_too() {
        let own = Own::new(
            &[
                "tom@pier4.example".into(),
                "ann@harbour-books.example".into(),
            ],
            &[sender(
                "news@lantern.example",
                9,
                "2026-01-03",
                "2026-09-01",
            )],
        );
        let like = |host: &str| looks_like(host, &own);
        // Doubles of any of them.
        assert_eq!(like("1antern.test").as_deref(), Some("lantern.example"));
        // A slip and a name in front only of those they wrote to.
        assert_eq!(
            like("harbor-books.test").as_deref(),
            Some("harbour-books.example")
        );
        assert_eq!(like("lanterns.test"), None);
        assert_eq!(
            like("pier4.example.sign-in.test").as_deref(),
            Some("pier4.example")
        );
        assert_eq!(like("lantern.example.mailer.test"), None);
        // A short one is a letter away from too much.
        assert_eq!(like("pier5.test"), None);
        assert_eq!(like("harbor-books.gov"), None);
        for host in ["pier4.example", "www.lantern.example", "lantern.test"] {
            assert_eq!(like(host), None, "{host}");
        }
    }

    #[test]
    fn a_false_site_doesnt_become_theirs_by_writing_once() {
        let lasts = |mails, last| {
            let own = Own::new(
                &[],
                &[sender("a@goggle.example", mails, "2026-01-30", last)],
            );
            looks_like("goggle.example", &own).is_none()
        };
        assert!(!lasts(1, "2026-01-30"));
        assert!(!lasts(40, "2026-02-02"));
        assert!(!lasts(MAILS - 1, "2026-12-01"));
        assert!(lasts(MAILS, "2026-05-01"));
        // Several people of one house are one sender.
        let own = Own::new(
            &[],
            &[
                sender("a@goggle.example", 3, "2026-01-30", "2026-02-01"),
                sender("b@mail.goggle.example", 2, "2026-04-30", "2026-06-01"),
            ],
        );
        assert_eq!(looks_like("goggle.example", &own), None);
        // But a double of a well-known one stays one, also when they answered it.
        let fell = Own::new(
            &["help@paypa1.example".into()],
            &[sender(
                "help@paypa1.example",
                90,
                "2025-01-30",
                "2026-12-01",
            )],
        );
        assert!(looks_like("paypa1.example", &fell).is_some());
    }
}
