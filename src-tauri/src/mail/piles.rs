// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

//! A full inbox put into piles, for the person to say where each goes (#1497). Mail of one sender is a pile,
//! and so is that of one company or one mailing list. What is left of the newsletters and of the old mail
//! makes one pile each. Counting and comparing, with no model and no network (INVARIANTS.md I-47). Pure.

use std::collections::{HashMap, HashSet};

use serde::Serialize;

use super::learn;

/// Fewer mails than this are no pile of their own.
const PILE: usize = 3;
/// How much of a pile must have one name for the pile to be called that.
const MOSTLY: f64 = 0.8;

/// A mail of the inbox, as far as it matters here.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Seen {
    pub id: i64,
    pub sender: String,
    pub name: String,
    pub list: Option<String>,
    /// When it came, as PM stores that.
    pub at: String,
    pub unread: bool,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize)]
#[serde(rename_all = "snake_case")]
pub enum Kind {
    Sender,
    Company,
    List,
    /// Newsletters whose senders wrote too little for a pile.
    Newsletters,
    /// The same of everybody else, from long ago.
    Old,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Pile {
    /// What it is known by: the kind, and the address, domain or list. It stays the same as mail comes and
    /// goes, so that a pile left alone stays that.
    pub who: String,
    pub kind: Kind,
    /// Empty for the two last kinds.
    pub name: String,
    /// The newest first.
    pub mails: Vec<i64>,
    pub unread: usize,
    pub senders: usize,
    pub newest: String,
    pub oldest: String,
    /// Who wrote most of it, and through which list.
    pub mostly: (String, Option<String>),
}

#[derive(Debug, Default, PartialEq, Eq)]
pub struct Sorted {
    /// The largest first, and the two kinds that are of many senders last.
    pub piles: Vec<Pile>,
    /// How many mails are in none.
    pub rest: usize,
}

/// Put mails, newest first, into piles. `own` is the company of the account's address, whose people are each
/// somebody of their own, and `old` is before when a mail is an old one.
pub fn sort(seen: &[Seen], own: Option<&str>, old: &str) -> Sorted {
    let lists = Lists::of(seen);
    let mut found: HashMap<String, Vec<&Seen>> = HashMap::new();
    for mail in seen {
        found.entry(lists.who(mail, own)).or_default().push(mail);
    }
    let mut out = Sorted::default();
    let (mut news, mut long_ago) = (Vec::new(), Vec::new());
    for (who, mails) in found {
        if mails.len() >= PILE {
            out.piles.push(pile(who, &mails));
            continue;
        }
        for mail in mails {
            if mail.list.is_some() {
                news.push(mail);
            } else if mail.at.as_str() < old {
                long_ago.push(mail);
            } else {
                out.rest += 1;
            }
        }
    }
    out.piles
        .sort_by(|a, b| b.mails.len().cmp(&a.mails.len()).then(a.who.cmp(&b.who)));
    for (who, mut mails) in [("news", news), ("old", long_ago)] {
        if mails.len() < PILE {
            out.rest += mails.len();
            continue;
        }
        mails.sort_by(|a, b| b.at.cmp(&a.at).then(b.id.cmp(&a.id)));
        out.piles.push(pile(who.to_string(), &mails));
    }
    out
}

/// Which mailing lists are a pile of their own: one that several people write to, and each of several that
/// one address sends, as GitHub does for each repository. Any other goes with its sender, who may name
/// every newsletter anew.
struct Lists<'s>(HashSet<&'s str>);

impl<'s> Lists<'s> {
    fn of(seen: &'s [Seen]) -> Lists<'s> {
        let mut counts: HashMap<&str, HashMap<&str, usize>> = HashMap::new();
        for mail in seen {
            if let Some(list) = &mail.list {
                let of_it = counts.entry(list.as_str()).or_default();
                *of_it.entry(mail.sender.as_str()).or_default() += 1;
            }
        }
        let mut large: HashMap<&str, usize> = HashMap::new();
        for senders in counts.values() {
            for (sender, count) in senders {
                if *count >= PILE {
                    *large.entry(sender).or_default() += 1;
                }
            }
        }
        let own = counts
            .iter()
            .filter(|(_, senders)| {
                senders.len() > 1
                    || senders
                        .iter()
                        .any(|(sender, count)| *count >= PILE && large[sender] > 1)
            })
            .map(|(list, _)| *list)
            .collect();
        Lists(own)
    }

    fn who(&self, mail: &Seen, own: Option<&str>) -> String {
        match &mail.list {
            Some(list) if self.0.contains(list.as_str()) => format!("list:{list}"),
            _ => match learn::company(&mail.sender).filter(|c| Some(*c) != own) {
                Some(company) => format!("at:{company}"),
                None => format!("from:{}", mail.sender),
            },
        }
    }
}

fn pile(who: String, mails: &[&Seen]) -> Pile {
    let most = |values: &mut dyn Iterator<Item = (&String, Option<&String>)>| {
        let mut counts: HashMap<(&String, Option<&String>), usize> = HashMap::new();
        for value in values {
            *counts.entry(value).or_default() += 1;
        }
        counts
            .into_iter()
            .max_by(|(a, x), (b, y)| x.cmp(y).then(b.cmp(a)))
            .map(|((value, more), count)| (value.clone(), more.cloned(), count))
    };
    let named = most(&mut mails.iter().map(|m| (&m.name, None)))
        .filter(|(name, _, count)| {
            !name.trim().is_empty() && *count as f64 >= MOSTLY * mails.len() as f64
        })
        .map(|(name, _, _)| name);
    let senders: HashSet<&str> = mails.iter().map(|m| m.sender.as_str()).collect();
    let (kind, name) = match who.split_once(':') {
        Some(("list", list)) => {
            // "pm.atlas.github.example" is the list "pm" there.
            let list = list.split('.').next().unwrap_or(list);
            let name = match named.filter(|_| senders.len() == 1) {
                Some(sender) => format!("{sender} {list}"),
                None => list.to_string(),
            };
            (Kind::List, name)
        }
        Some(("at", company)) => (Kind::Company, named.unwrap_or_else(|| company.to_string())),
        Some((_, address)) => (Kind::Sender, named.unwrap_or_else(|| address.to_string())),
        None if who == "news" => (Kind::Newsletters, String::new()),
        None => (Kind::Old, String::new()),
    };
    let (sender, list, _) =
        most(&mut mails.iter().map(|m| (&m.sender, m.list.as_ref()))).unwrap_or_default();
    Pile {
        who,
        kind,
        name,
        mails: mails.iter().map(|m| m.id).collect(),
        unread: mails.iter().filter(|m| m.unread).count(),
        senders: senders.len(),
        newest: mails.first().map(|m| m.at.clone()).unwrap_or_default(),
        oldest: mails.last().map(|m| m.at.clone()).unwrap_or_default(),
        mostly: (sender, list),
    }
}

/// The name for a new folder, for a pile that belongs in none there is. Empty for old mail, which goes to the
/// archive.
pub fn folder_name(pile: &Pile) -> String {
    match pile.kind {
        Kind::Newsletters => "Newsletters".to_string(),
        Kind::Old => String::new(),
        _ => pile
            .name
            // What a folder's name can't have, and what would nest it.
            .replace(['*', '%', '"', '\\', '/'], " ")
            .split_whitespace()
            .collect::<Vec<_>>()
            .join(" ")
            .chars()
            .take(40)
            .collect::<String>()
            .trim()
            .to_string(),
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    const OLD: &str = "2026-01-01T00:00:00Z";

    /// Mails of one sender, `day` days apart back from December.
    fn from(ids: std::ops::Range<i64>, who: &str, list: Option<&str>) -> Vec<Seen> {
        let (name, sender) = who.split_once('|').unwrap();
        ids.map(|id| Seen {
            id,
            sender: sender.into(),
            name: name.into(),
            list: list.map(Into::into),
            at: format!("2026-{:02}-01T09:00:00Z", 12 - id % 10),
            unread: id % 2 == 0,
        })
        .collect()
    }

    fn told(sorted: &Sorted) -> Vec<(&str, &str, usize)> {
        sorted
            .piles
            .iter()
            .map(|p| (p.who.as_str(), p.name.as_str(), p.mails.len()))
            .collect()
    }

    #[test]
    fn a_company_is_one_pile_and_a_person_too() {
        let mut seen = from(0..3, "Corner Shop|orders@shop.example", None);
        seen.extend(from(3..6, "Corner Shop|hello@mail.shop.example", None));
        seen.extend(from(6..10, "Mia Hale|mia-hale@gmail.com", None));
        // Two of one company with names of their own are called by the company.
        seen.extend(from(10..12, "Tom Reed|tom@pier4.example", None));
        seen.extend(from(12..14, "Ann Reed|ann@pier4.example", None));
        let sorted = sort(&seen, None, OLD);
        assert_eq!(
            told(&sorted),
            [
                ("at:shop.example", "Corner Shop", 6),
                ("at:pier4.example", "pier4.example", 4),
                ("from:mia-hale@gmail.com", "Mia Hale", 4),
            ]
        );
        assert_eq!(sorted.piles[0].senders, 2);
        assert_eq!(sorted.piles[0].unread, 3);
        assert_eq!(sorted.rest, 0);
        // Where they work themselves everybody is somebody of their own.
        let sorted = sort(&seen, Some("pier4.example"), OLD);
        assert_eq!(sorted.piles.len(), 2);
        assert_eq!(sorted.rest, 4);
    }

    #[test]
    fn a_list_is_a_pile_where_it_says_more_than_its_sender() {
        // Each repository of one address, and a list that several people write to.
        let bot = "GitHub|notifications@github.example";
        let mut seen = from(0..4, bot, Some("pm.atlas.github.example"));
        seen.extend(from(4..7, bot, Some("mods.atlas.github.example")));
        seen.extend(from(7..9, "Tom Reed|tom@pier4.example", Some("sail.club")));
        seen.extend(from(
            9..11,
            "Mia Hale|mia-hale@gmail.com",
            Some("sail.club"),
        ));
        // A shop that calls every newsletter something else.
        for id in 11..16 {
            seen.extend(from(
                id..id + 1,
                "Harbour News|news@harbour.example",
                Some(&format!("{id}.lists.example")),
            ));
        }
        let sorted = sort(&seen, None, OLD);
        assert_eq!(
            told(&sorted),
            [
                ("at:harbour.example", "Harbour News", 5),
                ("list:pm.atlas.github.example", "GitHub pm", 4),
                ("list:sail.club", "sail", 4),
                ("list:mods.atlas.github.example", "GitHub mods", 3),
            ]
        );
    }

    #[test]
    fn what_is_too_little_goes_with_its_kind_or_stays() {
        let mut seen = Vec::new();
        for id in 0..4 {
            seen.extend(from(
                id..id + 1,
                &format!("News {id}|news@n{id}.example"),
                Some("a.example"),
            ));
        }
        // One list that four write to would be a pile: here each has its own.
        for (n, mail) in seen.iter_mut().enumerate() {
            mail.list = Some(format!("{n}.example"));
        }
        for id in 4..9 {
            seen.extend(from(id..id + 1, &format!("P{id}|p{id}@gmail.com"), None));
        }
        let sorted = sort(&seen, None, "2026-07-02T00:00:00Z");
        assert_eq!(told(&sorted), [("news", "", 4), ("old", "", 4)]);
        assert_eq!(sorted.rest, 1);
        let ats = |p: &Pile| (p.newest.clone(), p.oldest.clone());
        assert_eq!(
            ats(&sorted.piles[1]),
            ("2026-07-01T09:00:00Z".into(), "2026-04-01T09:00:00Z".into())
        );
        assert_eq!(sort(&seen[..2], None, OLD).rest, 2);
    }

    #[test]
    fn a_folder_is_called_what_it_can_be() {
        let mut pile = pile("at:shop.example".into(), &[]);
        pile.name = "The \"Corner\" Shop / 50% off".into();
        assert_eq!(folder_name(&pile), "The Corner Shop 50 off");
        pile.kind = Kind::Newsletters;
        assert_eq!(folder_name(&pile), "Newsletters");
        pile.kind = Kind::Old;
        assert_eq!(folder_name(&pile), "");
    }
}
