// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

//! What PM sends to iCloud for one of its lists: the card of a list changed ([`change`]) or a new one
//! ([`new_list`]).
//!
//! A list is a card of its own that names its members by their cards' `UID`, so one change of who is in
//! it is one line. The rules are [`super::patch`]'s: the text PM has just read is the text that goes
//! back, with only the lines the change is about touched. Those are the list's name (`FN`, and `N` where
//! it says the same) and one member line for each person put on or taken off. Everything else goes back
//! byte for byte, a member PM knows nothing of included. The changed text is then read again, and unless
//! it says what the card said plus the change, nothing is sent.
//!
//! Pure: text in, text out.

use std::collections::BTreeSet;

use super::map::{member_uid, read_group, unescape};
use super::patch::{pieces, Doc};
use crate::people::export::{esc, push_folded};

/// The line that names a member, as iCloud writes it.
const MEMBER: &str = "X-ADDRESSBOOKSERVER-MEMBER";
/// Every line that can name one.
const MEMBERS: [&str; 2] = [MEMBER, "MEMBER"];
/// The lines a change may touch.
const OURS: [&str; 4] = [MEMBER, "MEMBER", "FN", "N"];

/// What PM changes about a list. People are named by the `UID` of their cards ([`member`]).
#[derive(Default)]
pub struct Change<'a> {
    pub name: Option<&'a str>,
    pub put_on: &'a [String],
    pub take_off: &'a [String],
}

/// How a list names the person whose card has this `UID`: the `UID` without a `urn:uuid:` before it.
/// `None` for a card with none, or one that can't be written on a line as it is: nobody can be put on a
/// list by it.
pub fn member(ident: Option<&str>) -> Option<String> {
    let ident = ident?.trim();
    let bare = match ident.get(..9) {
        Some(head) if head.eq_ignore_ascii_case("urn:uuid:") => &ident[9..],
        _ => ident,
    };
    let plain = |b: u8| b.is_ascii_graphic() && !matches!(b, b'\\' | b',' | b';' | b'"');
    (!bare.is_empty() && bare.bytes().all(plain)).then(|| bare.to_string())
}

fn members_of(doc: &Doc) -> BTreeSet<String> {
    let lines = MEMBERS.iter().flat_map(|name| doc.named(name));
    lines.filter_map(|l| member_uid(l.value())).collect()
}

fn keys(people: &[String]) -> BTreeSet<String> {
    people.iter().filter_map(|p| member_uid(p)).collect()
}

/// `fresh`, a list's card as PM has just read it, with the change made. The same text for a change that
/// is there already. `None` for a card PM doesn't edit, or a change that wouldn't read back as itself.
pub fn change(fresh: &str, change: &Change) -> Option<String> {
    let was = read_group("", None, fresh)?;
    let mut doc = Doc::read(fresh, true)?;
    let before = members_of(&doc);
    let (on, off) = (keys(change.put_on), keys(change.take_off));

    if let Some(name) = change.name.filter(|n| *n != was.name) {
        rename(&mut doc, &was.name, name)?;
    }
    if !off.is_empty() {
        let named: Vec<_> = MEMBERS.iter().flat_map(|name| doc.named(name)).collect();
        for line in named {
            if member_uid(line.value()).is_some_and(|uid| off.contains(&uid)) {
                doc.remove(line.id);
            }
        }
    }
    let mut last = doc.named(MEMBER).last().map(|l| l.id);
    let mut there = before.clone();
    for person in change.put_on {
        if !there.insert(member_uid(person)?) {
            continue;
        }
        let line = format!("{MEMBER}:urn:uuid:{person}");
        last = Some(match last {
            Some(after) => doc.insert_after(after, &line),
            None => doc.append(&line),
        });
    }

    let text = doc.text();
    let after = Doc::read(&text, true)?;
    let wanted: BTreeSet<String> = &(&before - &off) | &on;
    let name = change.name.unwrap_or(&was.name);
    let as_asked = members_of(&after) == wanted
        && read_group("", None, &text)?.name == name
        && after.all_but(&OURS) == Doc::read(fresh, true)?.all_but(&OURS);
    as_asked.then_some(text)
}

/// `FN` is a list's name, and `N` says it again before four empty parts.
fn rename(doc: &mut Doc, was: &str, name: &str) -> Option<()> {
    let (shown, parts) = (doc.named("FN"), doc.named("N"));
    if shown.len() > 1 || parts.len() > 1 {
        return None;
    }
    if let Some(line) = shown.first() {
        doc.set_value(line.id, &esc(name)).ok()?;
    }
    if let Some(line) = parts.first() {
        let mut parts = pieces(line.value(), ';');
        if unescape(parts[0].trim()).trim() == was {
            parts[0] = esc(name);
            doc.set_value(line.id, &parts.join(";")).ok()?;
        }
    }
    Some(())
}

/// The card of a list that isn't in iCloud yet, under the label's own id.
pub fn new_list(ident: &str, name: &str, people: &[String]) -> Option<String> {
    let mut card = String::new();
    let mut lines = vec![
        "BEGIN:VCARD".to_string(),
        "VERSION:3.0".into(),
        format!("N:{};;;;", esc(name)),
        format!("FN:{}", esc(name)),
        "X-ADDRESSBOOKSERVER-KIND:group".into(),
    ];
    let mut seen = BTreeSet::new();
    let new = people.iter().filter(|p| seen.insert(member_uid(p)));
    lines.extend(new.map(|p| format!("{MEMBER}:urn:uuid:{p}")));
    lines.extend([format!("UID:{}", esc(ident)), "END:VCARD".into()]);
    for line in lines {
        push_folded(&mut card, &line, "\r\n");
    }
    let made = read_group("", None, &card)?;
    let as_asked = made.name == name && made.members.len() == seen.len();
    (as_asked && Doc::read(&card, true).is_some()).then_some(card)
}

#[cfg(test)]
#[path = "lists_tests.rs"]
mod tests;
