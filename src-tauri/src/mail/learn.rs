// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

//! Which folder a mail belongs in, worked out from where mail like it went before. Counting and nothing
//! else: no model, no network, and nothing leaves the computer (INVARIANTS.md I-47). Pure.
//!
//! What went before is of two kinds: the mail that lies in the folders now, wherever it was sorted, and
//! the person's own presses in PM, which count for more. The newest counts most, so a changed mind is
//! followed after one press. PM looks at the closest kind of mail first (the same sender and subject,
//! then the sender or mailing list, then the sender's company) and names a folder only where that kind
//! mostly went to one.

use serde::Serialize;

/// How many of the newest of a kind are looked at.
const NEWEST: usize = 12;
/// What each one counts beside the one after it.
const FADES: f64 = 0.85;
/// What the person's own press counts beside a mail that merely lies in a folder.
const OWN: f64 = 8.0;
/// How much of what is counted one folder must have.
const MOST: f64 = 0.6;
/// The same where only the company is the same, and how many mails that takes.
const MOST_OF_A_COMPANY: f64 = 0.8;
const ENOUGH_OF_A_COMPANY: usize = 3;

/// How close an earlier mail is to this one. The closest first.
#[derive(Debug, Clone, Copy, PartialEq, Eq, PartialOrd, Ord, Serialize)]
#[serde(rename_all = "snake_case")]
pub enum Like {
    /// The same sender or list, and a subject that begins the same way.
    Subject,
    /// The same sender or mailing list.
    Sender,
    /// Another address of the same company.
    Company,
}

/// An earlier mail that went to a folder.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Past {
    pub folder: i64,
    pub like: Like,
    /// The person put it there in PM.
    pub own: bool,
}

/// The folder a mail most likely belongs in.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize)]
pub struct Guess {
    pub folder: i64,
    pub like: Like,
    /// The person put such a mail there in PM before.
    pub own: bool,
}

/// The folder for a mail, from what is like it: newest first. `None` when nothing says so clearly.
pub fn guess(past: &[Past]) -> Option<Guess> {
    [Like::Subject, Like::Sender, Like::Company]
        .into_iter()
        .find_map(|like| guess_from(past, like))
}

fn guess_from(past: &[Past], like: Like) -> Option<Guess> {
    // A sender PM knows, who goes to two folders, isn't settled by their colleagues.
    if like == Like::Company && past.iter().any(|p| p.like != Like::Company) {
        return None;
    }
    // A mail with the same subject is also one of the same sender.
    let newest: Vec<&Past> = past
        .iter()
        .filter(|p| p.like <= like)
        .take(NEWEST)
        .collect();
    let weighed = weigh(newest.iter().copied());
    let all: f64 = weighed.iter().map(|(_, w)| w).sum();
    let (folder, weight) = *weighed.first()?;
    let there = || newest.iter().filter(|p| p.folder == folder);
    let (count, own) = (there().count(), there().any(|p| p.own));
    let clear = match like {
        Like::Company => count >= ENOUGH_OF_A_COMPANY && weight >= MOST_OF_A_COMPANY * all,
        // One mail that merely lies somewhere is chance; one the person put there is a wish.
        _ => (own || count >= 2) && weight >= MOST * all,
    };
    clear.then_some(Guess { folder, like, own })
}

/// The folders of what went before, the likeliest first: what a list to pick from starts with.
pub fn ranked(past: &[Past]) -> Vec<i64> {
    weigh(past.iter()).into_iter().map(|(f, _)| f).collect()
}

fn weigh<'a>(past: impl Iterator<Item = &'a Past>) -> Vec<(i64, f64)> {
    let mut out: Vec<(i64, f64)> = Vec::new();
    let mut counts = 1.0;
    for p in past {
        let weight = counts * if p.own { OWN } else { 1.0 };
        match out.iter_mut().find(|(f, _)| *f == p.folder) {
            Some((_, w)) => *w += weight,
            None => out.push((p.folder, weight)),
        }
        counts *= FADES;
    }
    out.sort_by(|a, b| b.1.total_cmp(&a.1));
    out
}

/// How a subject begins, for telling one kind of mail of a sender from another: `[org/repo]`, or its
/// first words without the numbers, so "Your order 4411 has shipped" is like "Your order 5203 has
/// shipped". Empty when it says nothing.
pub fn subject_key(subject: &str) -> String {
    let mut rest = subject.trim().to_lowercase();
    // "Re: Fwd: AW: ..." is the same conversation.
    while let Some((mark, after)) = rest.split_once(':') {
        if !["re", "fw", "fwd", "aw", "wg", "tr", "sv", "vs", "rv"].contains(&mark.trim()) {
            break;
        }
        rest = after.trim().to_string();
    }
    if let Some((tag, _)) = rest.strip_prefix('[').and_then(|r| r.split_once(']')) {
        if !tag.trim().is_empty() {
            return format!("[{}]", tag.trim());
        }
    }
    rest.split(|c: char| !crate::lang::is_word_char(c))
        .filter(|w| !w.is_empty() && !w.chars().any(|c| c.is_numeric()))
        .take(4)
        .collect::<Vec<_>>()
        .join(" ")
}

/// Where anybody can have an address: two people there have nothing in common.
const SHARED: [&str; 30] = [
    "gmail.com",
    "googlemail.com",
    "outlook.com",
    "hotmail.com",
    "hotmail.co.uk",
    "live.com",
    "msn.com",
    "yahoo.com",
    "yahoo.co.uk",
    "yahoo.fr",
    "yahoo.co.in",
    "ymail.com",
    "icloud.com",
    "me.com",
    "mac.com",
    "aol.com",
    "gmx.com",
    "gmx.de",
    "gmx.net",
    "web.de",
    "t-online.de",
    "orange.fr",
    "free.fr",
    "btinternet.com",
    "proton.me",
    "protonmail.com",
    "pm.me",
    "fastmail.com",
    "qq.com",
    "163.com",
];

/// The company behind an address, by its domain: `mail.shop.example` and `shop.example` are one. `None`
/// for an address at a provider that anybody can have one at.
pub fn company(address: &str) -> Option<&str> {
    let domain = address.rsplit_once('@')?.1;
    let dots: Vec<usize> = domain.rmatch_indices('.').map(|(i, _)| i).collect();
    // `shop.co.uk`: a short name before a country's belongs to the ending.
    let ending = *dots.first()?;
    let keep = match dots.get(1) {
        Some(second) if domain.len() - ending == 3 && ending - second <= 4 => dots.get(2),
        second => second,
    };
    let own = keep.map_or(domain, |i| &domain[i + 1..]);
    (!own.is_empty() && !SHARED.contains(&own)).then_some(own)
}

#[cfg(test)]
mod tests {
    use super::*;

    const WORK: i64 = 1;
    const TRAVEL: i64 = 2;
    const BILLS: i64 = 3;

    fn lies(folder: i64, like: Like) -> Past {
        Past {
            folder,
            like,
            own: false,
        }
    }
    fn put(folder: i64, like: Like) -> Past {
        Past {
            own: true,
            ..lies(folder, like)
        }
    }
    fn folder(past: &[Past]) -> Option<i64> {
        guess(past).map(|g| g.folder)
    }

    #[test]
    fn mail_that_always_went_to_one_folder_is_expected_there() {
        assert_eq!(folder(&[]), None);
        // One that merely lies there is chance; one the person put there isn't.
        assert_eq!(folder(&[lies(WORK, Like::Sender)]), None);
        assert_eq!(
            folder(&[lies(WORK, Like::Sender), lies(WORK, Like::Sender)]),
            Some(WORK)
        );
        assert_eq!(
            guess(&[put(WORK, Like::Subject)]),
            Some(Guess {
                folder: WORK,
                like: Like::Subject,
                own: true
            })
        );
    }

    #[test]
    fn one_press_changes_what_years_of_mail_said() {
        let mut past = vec![lies(TRAVEL, Like::Sender); 40];
        assert_eq!(folder(&past), Some(TRAVEL));
        // The press, and the mail it moved, which lies there now.
        past.splice(0..0, [put(WORK, Like::Sender), lies(WORK, Like::Sender)]);
        assert_eq!(folder(&past), Some(WORK));
    }

    #[test]
    fn a_sender_of_two_kinds_of_mail_is_told_apart_by_the_subject() {
        let two = [
            put(WORK, Like::Sender),
            put(TRAVEL, Like::Sender),
            put(WORK, Like::Sender),
            put(TRAVEL, Like::Sender),
        ];
        assert_eq!(folder(&two), None, "nothing says which");
        let mut past = two.to_vec();
        past.push(put(TRAVEL, Like::Subject));
        assert_eq!(folder(&past), Some(TRAVEL));
        // To pick from, both come before a folder nothing speaks for.
        assert_eq!(ranked(&two), [WORK, TRAVEL]);
    }

    #[test]
    fn a_company_needs_more_and_never_settles_a_known_sender() {
        let mut past = vec![lies(BILLS, Like::Company); 2];
        assert_eq!(folder(&past), None);
        past.push(lies(BILLS, Like::Company));
        assert_eq!(folder(&past), Some(BILLS));
        past.push(lies(WORK, Like::Sender));
        assert_eq!(folder(&past), None);
    }

    #[test]
    fn a_subject_is_known_by_how_it_begins() {
        for (subject, key) in [
            ("Your order 4411 has shipped", "your order has shipped"),
            (
                "RE: Fwd: Your order #5203-A has shipped today",
                "your order a has",
            ),
            ("[atlas/pm] Run failed: main", "[atlas/pm]"),
            ("Re: [atlas/pm] Fix the list (PR #12)", "[atlas/pm]"),
            ("Reminder: rent", "reminder rent"),
            ("  2026-12-29 ", ""),
            ("[] hello", "hello"),
            (
                "\u{8bf7}\u{6c42}: \u{4f1a}\u{8bae}",
                "\u{8bf7}\u{6c42} \u{4f1a}\u{8bae}",
            ),
        ] {
            assert_eq!(subject_key(subject), key, "{subject}");
        }
    }

    #[test]
    fn a_company_is_its_own_domain_and_a_mail_provider_is_none() {
        for (address, own) in [
            ("news@mail.shop.example", Some("shop.example")),
            ("a@shop.example", Some("shop.example")),
            ("a@post.shop.co.uk", Some("shop.co.uk")),
            ("a@shop.co.uk", Some("shop.co.uk")),
            ("a@post.shop.de", Some("shop.de")),
            ("mia@gmail.com", None),
            ("mia@yahoo.co.uk", None),
            ("mia@localhost", None),
            ("mia", None),
            ("", None),
        ] {
            assert_eq!(company(address), own, "{address}");
        }
    }
}
