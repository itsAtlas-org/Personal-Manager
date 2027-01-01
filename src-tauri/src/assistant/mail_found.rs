// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

//! The mail that fits one question (#1499), for a chat that may see it and for a question typed in Focus. Only
//! [`super::for_chat`] asks here, once it knows that mail may be seen, and what is read is of the accounts the
//! person lets the assistant read (INVARIANTS.md I-47).
//!
//! Which mail fits is worked out here, on this computer: the days, the names and the words of the question, and
//! whether it asks for what is new or what waits. Each mail goes along with who wrote it, when, its subject and
//! the start of what its sender wrote, without what it quotes.

use std::collections::{HashMap, HashSet};

use chrono::{DateTime, Days, NaiveDate, NaiveTime, TimeZone, Utc};
use chrono_tz::Tz;
use rusqlite::Connection;

use super::bundle::Item;
use super::cite::Target;
use super::gather;
use super::question::{fold, Question, Span};
use crate::error::Result;
use crate::google_live::{self, gmail};
use crate::lang;
use crate::mail::store::{self, Found, Readable, Sought, Waiting};
use crate::mail::text::Party;

/// The most mails told of where the question's words find them, where it asks for a list, and where it didn't
/// ask for mail at all.
const FOUND_MOST: usize = 8;
const LIST_MOST: usize = 20;
const BESIDE_MOST: usize = 3;
/// How many mails of one conversation that Google found.
const OF_A_THREAD: usize = 2;
/// How much of a mail goes along: of one that was found by its words, and of one in a list.
const TEXT_CHARS: usize = 900;
const LIST_CHARS: usize = 240;
/// The most people named that a mail went to.
const TO_MOST: usize = 4;

const NEW: &[&str] = &[
    "unread",
    "new mail",
    "new mails",
    "new email",
    "new emails",
    "new messages",
];
const ON_ME: &[&str] = &[
    "waiting on me",
    "waiting for me",
    "waits on me",
    "waits for me",
    "waiting for my",
    "waiting on my",
    "should i reply",
    "need to reply",
    "have to reply",
    "still reply",
    "need to answer",
    "have to answer",
    "should i answer",
    "haven t answered",
    "haven t replied",
];
const ON_OTHERS: &[&str] = &[
    "am i waiting",
    "i m waiting",
    "waiting on others",
    "waiting for others",
    "waiting for a reply",
    "waiting for an answer",
    "waiting on a reply",
    "hasn t replied",
    "hasn t answered",
    "haven t heard back",
    "not heard back",
];
/// Words about mail itself, which are in no mail that is looked for.
const ABOUT_MAIL: &[&str] = &[
    "unread",
    "message",
    "sent",
    "send",
    "received",
    "receive",
    "arrived",
    "summarise",
    "summarize",
    "summary",
    "waiting",
    "wait",
    "answered",
    "replying",
    "respond",
    "responded",
    "inboxe",
    "subject",
    "sender",
    "important",
    "urgent",
    "account",
    "thread",
    "conversation",
    "hear",
    "heard",
    "haven",
    "hasn",
    "others",
    "other",
    "person",
    "people",
];

/// What a question about mail gets.
pub struct Mails {
    pub items: Vec<Item>,
    /// How many more fit.
    pub others: usize,
    pub note: Option<&'static str>,
}

/// What PM can say of the person's mail without a word of it.
pub struct Holds {
    pub addresses: Vec<String>,
    pub mails: i64,
    /// Accounts kept from the assistant, and so from chats.
    pub kept: usize,
}

pub fn holds(conn: &Connection) -> Result<Holds> {
    let readable = store::readable(conn)?;
    Ok(Holds {
        mails: store::how_many_readable(conn, &readable)?,
        kept: readable.kept,
        addresses: readable.addresses,
    })
}

/// Whether there is an account that may be read.
pub fn may_be_read(conn: &Connection) -> Result<bool> {
    Ok(!store::readable(conn)?.addresses.is_empty())
}

/// When there was last a mail with each of these addresses (#1689), out of the accounts that may be read: the
/// moment, and nothing else of any mail.
pub fn last_with(conn: &Connection, who: &[&str]) -> Result<HashMap<String, String>> {
    store::last_with(conn, who, Some(&store::readable(conn)?))
}

/// What to look for in the Gmail accounts that are searched at Google: the same as here, in so far as Google
/// can tell. Who waits for whom is PM's to work out, so that isn't asked there.
pub fn at_google(question: &Question, asked: bool, today: NaiveDate) -> Option<gmail::Sought> {
    let named: Vec<String> = looked_for(question, asked);
    let words = google_live::as_typed(&question.typed, &named);
    if !asked {
        // As in PM's own copy: all of them, and more than one.
        return (words.len() > 1).then(|| gmail::Sought {
            words,
            ..gmail::Sought::default()
        });
    }
    if question.says_one_of(ON_OTHERS) || question.says_one_of(ON_ME) {
        return None;
    }
    Some(gmail::Sought {
        words,
        days: question
            .span
            .filter(|s| s.from <= today)
            .map(|s| (s.from, s.to)),
        unread: question.says_one_of(NEW),
        some_will_do: true,
    })
}

/// The mails of the conversations Google found that fit, the best conversation first. One that PM has is that
/// mail, unless it is among those `told` of.
pub fn from_google(
    conn: &Connection,
    question: &Question,
    asked: bool,
    threads: &[Vec<gmail::Mail>],
    told: &HashSet<i64>,
    zone: Tz,
) -> Result<Vec<Item>> {
    let words = looked_for(question, asked);
    let mut picked: Vec<&gmail::Mail> = Vec::new();
    for thread in threads {
        let hits = |mail: &gmail::Mail| {
            let (name, address) = &mail.from;
            let all = format!("{name} {address} {} {}", mail.subject, mail.text);
            let said = question.words_in(&all);
            let of_them = question.words.iter().zip(said);
            of_them.filter(|(w, is)| *is && words.contains(w)).count()
        };
        let mut all: Vec<(usize, &gmail::Mail)> = thread.iter().map(|m| (hits(m), m)).collect();
        // The newest first.
        all.sort_by(|(a, x), (b, y)| b.cmp(a).then_with(|| y.at.cmp(&x.at)));
        let best = all.first().map_or(0, |(n, _)| *n);
        if !asked && best < words.len() {
            continue;
        }
        // Google knows more forms of a word than PM does, so none of them here is no reason to drop it.
        let most = if best == 0 { 1 } else { OF_A_THREAD };
        let fit = all.into_iter().filter(|(n, _)| *n == best).take(most);
        picked.extend(fit.map(|(_, mail)| mail));
    }
    picked.truncate(if asked { FOUND_MOST } else { BESIDE_MOST });
    let accounts: HashSet<&str> = picked.iter().map(|m| m.account.as_str()).collect();
    let chars = if words.is_empty() {
        LIST_CHARS
    } else {
        TEXT_CHARS
    };
    let mut items = Vec::new();
    for (at, mail) in picked.iter().enumerate() {
        let held = store::held(conn, &mail.account, &mail.id)?;
        if held.is_some_and(|id| told.contains(&id)) {
            continue;
        }
        let party = |(name, address): &(String, String)| Party {
            name: name.clone(),
            address: address.clone(),
        };
        let found = Found {
            id: held.unwrap_or_default(),
            account: mail.account.clone(),
            from: party(&mail.from),
            to: mail.to.iter().map(party).collect(),
            sent: mail.sent,
            subject: mail.subject.clone(),
            received_at: mail.at.clone(),
            unread: mail.unread,
            text: store::senders_words(&mail.text),
        };
        let mut said = line(&found, zone, accounts.len() > 1, chars);
        let target = match (held, &mail.url) {
            (Some(id), _) => Some(Target::Mail { id }),
            (None, url) => {
                said.push_str(" (in Gmail, not in PM)");
                url.clone().map(|url| Target::Online { url })
            }
        };
        let item = Item::new(u8::try_from(at).unwrap_or(u8::MAX), said);
        items.push(match target {
            Some(target) => item.about(target, gather::title(&label(&found))),
            None => item,
        });
    }
    Ok(items)
}

/// The words a mail is looked for by.
fn looked_for(question: &Question, asked: bool) -> Vec<String> {
    question
        .words
        .iter()
        .filter(|w| !asked || !ABOUT_MAIL.contains(&w.as_str()))
        .cloned()
        .collect()
}

/// What is looked up, and for whom it is said.
pub struct Wanted<'a> {
    pub question: &'a Question,
    /// The question is about mail. Else only a mail that holds every word of it is told of.
    pub asked: bool,
    /// Gmail is searched at Google too, and what is found there comes later.
    pub at_google: bool,
    /// Contacts the question is about, by the names they go by in PM.
    pub people: &'a [String],
    pub now: DateTime<Utc>,
    pub today: NaiveDate,
    pub zone: Tz,
}

pub fn look(conn: &Connection, wanted: &Wanted<'_>) -> Result<Option<Mails>> {
    let readable = store::readable(conn)?;
    if readable.addresses.is_empty() {
        return Ok(wanted.asked.then_some(Mails {
            items: Vec::new(),
            others: 0,
            note: Some(match readable.kept {
                _ if wanted.at_google => "No mail fits",
                0 => "No mail account is linked to PM",
                _ => "The user hasn't let the assistant read any of their mail accounts",
            }),
        }));
    }
    let question = wanted.question;
    let words = looked_for(question, wanted.asked);
    if !wanted.asked {
        // One word is too little to go by: "Rome?" isn't about every mail that says Rome.
        if words.len() < 2 {
            return Ok(None);
        }
        let found = by_words(conn, &readable, wanted, &words, None)?;
        let all: Vec<Found> = found
            .into_iter()
            .filter(|(hits, _)| *hits == words.len())
            .map(|(_, mail)| mail)
            .take(BESIDE_MOST)
            .collect();
        return Ok((!all.is_empty()).then(|| told(&readable, wanted, all, 0, TEXT_CHARS, None)));
    }

    let waiting = if question.says_one_of(ON_OTHERS) {
        Some(Waiting::Others)
    } else if question.says_one_of(ON_ME) {
        Some(Waiting::You)
    } else {
        None
    };
    let list = Sought {
        unread: waiting.is_none() && question.says_one_of(NEW),
        waiting,
        // Mail about a day still to come wasn't written on it.
        span: question
            .span
            .filter(|s| s.from <= wanted.today)
            .map(|s| moments(s, wanted.zone)),
        ..Sought::default()
    };
    let is_plain = !list.unread && list.waiting.is_none() && list.span.is_none();
    let mut note = None;
    if !words.is_empty() || !wanted.people.is_empty() {
        let mut found = by_words(conn, &readable, wanted, &words, Some(&list))?;
        let best = found.first().map_or(0, |(hits, _)| *hits);
        if best > 0 {
            // "What did Ann write about the invoice?" is about neither all of Ann's nor every invoice.
            found.retain(|(hits, _)| *hits == best);
            let others = found.len().saturating_sub(FOUND_MOST);
            let all = found
                .into_iter()
                .map(|(_, mail)| mail)
                .take(FOUND_MOST)
                .collect();
            return Ok(Some(told(&readable, wanted, all, others, TEXT_CHARS, None)));
        }
        note = Some(if is_plain {
            "No mail holds the words of the question. These are the newest"
        } else {
            "None of these holds the words of the question"
        });
    }
    let (mut all, count) = store::look_through(conn, &readable, &list, wanted.now)?;
    if is_plain {
        all.retain(|m| !m.sent);
    }
    let others = if is_plain {
        // The newest are asked for, and how many older ones there are is on the line above.
        0
    } else {
        count.saturating_sub(LIST_MOST)
    };
    all.truncate(LIST_MOST);
    if all.is_empty() {
        note = Some(if list.waiting.is_some() {
            "Nothing waits, as far as PM can tell"
        } else if list.unread {
            "No unread mail in the inbox"
        } else {
            "No mail from then"
        });
    }
    Ok(Some(told(&readable, wanted, all, others, LIST_CHARS, note)))
}

/// The mails that hold one of `words` or are from one of the people, with how many of the words each holds,
/// the most first and then the newest.
fn by_words(
    conn: &Connection,
    readable: &Readable,
    wanted: &Wanted<'_>,
    words: &[String],
    list: Option<&Sought>,
) -> Result<Vec<(usize, Found)>> {
    let people: Vec<Vec<String>> = wanted
        .people
        .iter()
        .map(|name| parts(name))
        .filter(|name| !name.is_empty())
        .collect();
    let mut looked: Vec<String> = words.to_vec();
    // The words are without accents and in small letters, and SQLite finds "Rückzahlung" by neither.
    for typed in lang::words(&wanted.question.typed).filter(|w| !w.is_ascii()) {
        if words.contains(&fold(typed)) {
            looked.push(typed.to_owned());
            looked.push(typed.to_lowercase());
        }
    }
    looked.extend(people.iter().flatten().cloned());
    looked.sort_unstable();
    looked.dedup();
    let sought = Sought {
        words: looked,
        span: list.and_then(|l| l.span),
        unread: list.is_some_and(|l| l.unread),
        waiting: list.and_then(|l| l.waiting),
    };
    let (all, _) = store::look_through(conn, readable, &sought, wanted.now)?;
    let mut found: Vec<(usize, usize, Found)> = all
        .into_iter()
        .filter_map(|mail| {
            let who = who(&mail);
            let in_who = wanted.question.words_in(&who);
            let in_subject = wanted.question.words_in(&mail.subject);
            let in_text = wanted.question.words_in(&mail.text);
            let (mut hits, mut weight) = (0, 0);
            for (at, word) in wanted.question.words.iter().enumerate() {
                if !words.contains(word) {
                    continue;
                }
                let here = [(in_who[at], 3), (in_subject[at], 2), (in_text[at], 1)];
                let best = here.iter().filter(|(is, _)| *is).map(|(_, w)| *w).max();
                hits += usize::from(best.is_some());
                weight += best.unwrap_or(0);
            }
            // "Mum" is in none of her mails, and her name is on each.
            let named = parts(&who);
            let is_one = people
                .iter()
                .any(|name| name.iter().all(|p| named.contains(p)));
            if is_one && !in_who.contains(&true) {
                hits += 1;
                weight += 3;
            }
            (hits > 0).then_some((hits, weight, mail))
        })
        .collect();
    // Stable, so the newest stay first among equals.
    found.sort_by_key(|(hits, weight, _)| std::cmp::Reverse((*hits, *weight)));
    Ok(found
        .into_iter()
        .map(|(hits, _, mail)| (hits, mail))
        .collect())
}

/// The words of a name, folded.
fn parts(name: &str) -> Vec<String> {
    fold(name)
        .split(|c: char| !crate::lang::is_word_char(c))
        .filter(|w| w.chars().count() > 1)
        .map(str::to_owned)
        .collect()
}

/// Who is on the mail besides the person: its sender, or whom they wrote to.
fn who(mail: &Found) -> String {
    let mut all = vec![(&mail.from.name, &mail.from.address)];
    if mail.sent {
        all = mail.to.iter().map(|p| (&p.name, &p.address)).collect();
    }
    let said: Vec<String> = all.iter().map(|(n, a)| format!("{n} {a}")).collect();
    said.join(", ")
}

fn moments(span: Span, zone: Tz) -> (DateTime<Utc>, DateTime<Utc>) {
    let start = |day: NaiveDate| {
        let midnight = day.and_time(NaiveTime::MIN);
        let local = zone.from_local_datetime(&midnight).earliest();
        local.map_or_else(|| midnight.and_utc(), |at| at.with_timezone(&Utc))
    };
    let after = span.to.checked_add_days(Days::new(1)).unwrap_or(span.to);
    (start(span.from), start(after))
}

fn told(
    readable: &Readable,
    wanted: &Wanted<'_>,
    all: Vec<Found>,
    others: usize,
    chars: usize,
    note: Option<&'static str>,
) -> Mails {
    let several = readable.addresses.len() > 1;
    let items = all
        .iter()
        .enumerate()
        .map(|(at, mail)| {
            let rank = u8::try_from(at).unwrap_or(u8::MAX);
            Item::new(rank, line(mail, wanted.zone, several, chars))
                .about(Target::Mail { id: mail.id }, gather::title(&label(mail)))
        })
        .collect();
    Mails {
        items,
        others,
        note,
    }
}

/// What its link is called: its subject, or whom it is from.
fn label(mail: &Found) -> String {
    let subject = mail.subject.trim();
    if !subject.is_empty() {
        return subject.to_owned();
    }
    match mail.from.name.trim() {
        "" => mail.from.address.clone(),
        name => name.to_owned(),
    }
}

fn line(mail: &Found, zone: Tz, several: bool, chars: usize) -> String {
    let one = |name: &str, address: &str| match name.trim() {
        "" => address.to_owned(),
        name if name.eq_ignore_ascii_case(address) => address.to_owned(),
        name => format!("{name} <{address}>"),
    };
    let at = DateTime::parse_from_rfc3339(&mail.received_at).map_or_else(
        |_| mail.received_at.clone(),
        |at| {
            let local = at.with_timezone(&zone);
            local.format("%A %Y-%m-%d %H:%M").to_string()
        },
    );
    let mut out = if mail.sent {
        let to: Vec<String> = mail
            .to
            .iter()
            .take(TO_MOST)
            .map(|p| one(&p.name, &p.address))
            .collect();
        format!("{at}, the user wrote to {}", to.join(", "))
    } else {
        format!("{at}, from {}", one(&mail.from.name, &mail.from.address))
    };
    if several {
        out.push_str(&format!(", in {}", mail.account));
    }
    if mail.unread && !mail.sent {
        out.push_str(", unread");
    }
    out.push_str(&format!(": \"{}\"", mail.subject.trim()));
    let text = mail.text.split_whitespace().collect::<Vec<_>>().join(" ");
    if !text.is_empty() {
        let cut: String = text.chars().take(chars).collect();
        let more = if cut.len() < text.len() { "…" } else { "" };
        out.push_str(&format!(". {cut}{more}"));
    }
    out
}

#[cfg(test)]
#[path = "mail_found_tests.rs"]
mod tests;
