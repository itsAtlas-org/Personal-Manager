// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

//! An iCloud address-book card as PM reads it: a person ([`read_person`], through the vCard parser
//! PM already has) or a list ([`read_group`]).
//!
//! iCloud stores each list (the iPhone's Contacts app calls a group a "list") as a card of its own:
//! `X-ADDRESSBOOKSERVER-KIND:group`, the list's name in `FN`, and one
//! `X-ADDRESSBOOKSERVER-MEMBER:urn:uuid:<UID>` line for every member, naming the member card by its
//! `UID`. vCard 4's spelling (`KIND:group` and `MEMBER:`) reads the same way. The shape is from
//! Apple's documentation and other clients; Bobby's iPhone list is the first real one PM reads, which
//! is why a card that doesn't fit is skipped and counted rather than guessed at.
//!
//! The vCard parser sets a list card aside on purpose (a `.vcf` file's lists aren't people, and its
//! tests pin the member lines as ignored), so the list is read here, by a small reader of its own
//! over the same line rules: CRLF, LF or a lone CR, and a line that starts with a space or a tab
//! continues the one before. A person card is never read by it: [`is_group_card`] only looks at the
//! lines that could say "group", so a photo-heavy card costs a scan and nothing more.
//!
//! Nothing here holds a value past a call except what it returns, and a card's text never reaches an
//! error: the only failure is `None`.

use crate::people::vcard::parse_vcf;
use crate::people_google::map::Mapped;

use super::untouched;

/// The longest list card PM reads: a list of 25,000 people is about 1.5 MB.
const GROUP_CARD_MAX: usize = 4 * 1024 * 1024;
/// The most members of one list PM keeps (the most people it holds).
pub const MEMBERS_MAX: usize = 25_000;
/// The longest a list's name is kept, in characters.
const NAME_MAX: usize = 1_024;

/// A list, as its card says.
pub struct Group {
    /// The card's path in the address book: the list's id.
    pub path: String,
    pub etag: Option<String>,
    pub name: String,
    /// The members' `UID`s, lowercased (a person's card says its `UID` in whatever case it likes).
    pub members: Vec<String>,
}

/// One content line split into its name (upper-cased, without a group prefix) and its value.
struct Line {
    name: String,
    value: String,
}

/// The `group.` prefix of a content line (`item1.EMAIL`) is the token before a first `.` that comes
/// before any `;` or `:`.
fn split_line(line: &str) -> Option<Line> {
    let colon = line.find(':')?;
    let head = &line[..colon];
    let name_end = head.find(';').unwrap_or(head.len());
    let name = &head[..name_end];
    let name = match name.find('.') {
        Some(dot) => &name[dot + 1..],
        None => name,
    };
    if name.is_empty() {
        return None;
    }
    Some(Line {
        name: name.to_ascii_uppercase(),
        value: line[colon + 1..].to_string(),
    })
}

/// The text's logical lines: physical lines on CRLF, LF or a lone CR, a continuation (a space or a
/// tab first) joined onto the line before it with that one character dropped.
fn unfold(text: &str) -> Vec<String> {
    let mut out: Vec<String> = Vec::new();
    for line in text.split(['\r', '\n']).filter(|l| !l.is_empty()) {
        match (line.strip_prefix([' ', '\t']), out.last_mut()) {
            (Some(rest), Some(last)) => last.push_str(rest),
            _ => out.push(line.to_string()),
        }
    }
    out
}

/// A value with its vCard escapes undone (`\n`, `\,`, `\;`, `\\`).
pub(super) fn unescape(value: &str) -> String {
    let mut out = String::with_capacity(value.len());
    let mut chars = value.chars();
    while let Some(c) = chars.next() {
        if c != '\\' {
            out.push(c);
            continue;
        }
        match chars.next() {
            Some('n' | 'N') => out.push('\n'),
            Some(other) => out.push(other),
            None => out.push('\\'),
        }
    }
    out
}

/// Whether a card is a list rather than a person. Looks only at the lines that could say so, and at
/// no continuation line, so a card with a large photo costs one pass over its lines.
pub fn is_group_card(text: &str) -> bool {
    text.split(['\r', '\n'])
        .filter(|l| !l.is_empty() && !l.starts_with([' ', '\t']))
        // A kind line is short; a base64 photo line is not, and a long line is never one.
        .filter(|l| l.len() <= 128)
        .filter_map(split_line)
        .any(|l| {
            matches!(l.name.as_str(), "X-ADDRESSBOOKSERVER-KIND" | "KIND")
                && l.value.trim().eq_ignore_ascii_case("group")
        })
}

/// What a member line names: the `UID` after `urn:uuid:`, lowercased. A line that isn't a `urn:uuid:`
/// is read as the bare `UID`, which is what vCard 4's `MEMBER` allows.
pub(super) fn member_uid(value: &str) -> Option<String> {
    let value = value.trim();
    let uid = match value.get(..9) {
        Some(head) if head.eq_ignore_ascii_case("urn:uuid:") => &value[9..],
        _ => value,
    };
    let uid = uid.trim();
    (!uid.is_empty()).then(|| uid.to_ascii_lowercase())
}

/// A list card as a [`Group`], or `None` for a card that isn't one or has no name to call the list.
pub fn read_group(path: &str, etag: Option<&str>, text: &str) -> Option<Group> {
    if text.len() > GROUP_CARD_MAX || !is_group_card(text) {
        return None;
    }
    let mut name: Option<String> = None;
    let mut family: Option<String> = None;
    let mut members: Vec<String> = Vec::new();
    for line in unfold(text).iter().filter_map(|l| split_line(l)) {
        match line.name.as_str() {
            "FN" if name.is_none() => {
                let n = unescape(line.value.trim());
                if !n.trim().is_empty() {
                    name = Some(n);
                }
            }
            // A list card's `N` is `Name;;;;`: the name when there is no `FN`.
            "N" if family.is_none() => {
                let first = line.value.split(';').next().unwrap_or("");
                let n = unescape(first.trim());
                if !n.trim().is_empty() {
                    family = Some(n);
                }
            }
            "X-ADDRESSBOOKSERVER-MEMBER" | "MEMBER" if members.len() < MEMBERS_MAX => {
                members.extend(member_uid(&line.value));
            }
            _ => {}
        }
    }
    let name: String = name
        .or(family)?
        .chars()
        .take(NAME_MAX)
        .collect::<String>()
        .trim()
        .to_string();
    if name.is_empty() {
        return None;
    }
    members.sort_unstable();
    members.dedup();
    Some(Group {
        path: path.to_string(),
        etag: etag.map(str::to_string),
        name,
        members,
    })
}

/// A person's card as PM's [`Mapped`], with no lists yet ([`in_lists`] fills those). `card` is `None`
/// for one with nothing to call it by (the parser's own rule), which the sync leaves alone. `None`
/// when the text has no card in it at all.
pub fn read_person(path: &str, etag: Option<&str>, text: &str) -> Option<Mapped> {
    let parsed = parse_vcf(text.as_bytes());
    // A file of one card: a second would be a different person's, and iCloud serves one per path.
    let card = parsed.cards.into_iter().next();
    if card.is_none() && parsed.complete && parsed.warnings.is_empty() && parsed.ignored.is_empty()
    {
        // No card and nothing the parser had a word about: not a vCard.
        return None;
    }
    Some(Mapped {
        resource_name: path.to_string(),
        contact_id: None,
        etag: etag.map(str::to_string),
        previous_names: Vec::new(),
        deleted: false,
        // The card's UID: the id the sync matches by (PM's own people carry theirs in it).
        ident: card.as_ref().and_then(|c| c.ident.clone()),
        card,
        starred: false,
        groups: Vec::new(),
        may_be_cut: false,
        left_alone: untouched::on(text),
    })
}

/// A card the listing said went away, as an entry the sync applies like Google's deleted ones.
pub fn deleted(path: &str) -> Mapped {
    Mapped {
        resource_name: path.to_string(),
        contact_id: None,
        etag: None,
        previous_names: Vec::new(),
        deleted: true,
        ident: None,
        card: None,
        starred: false,
        groups: Vec::new(),
        may_be_cut: false,
        left_alone: Default::default(),
    }
}

/// The lists a person is in: the paths of the lists whose members name their `UID`. A `UID` written
/// as a `urn:uuid:` (vCard 4's way) is read the way a member line is, so the two meet.
pub fn in_lists(uid: Option<&str>, lists: &[Group]) -> Vec<String> {
    let Some(uid) = uid.and_then(member_uid) else {
        return Vec::new();
    };
    lists
        .iter()
        .filter(|g| g.members.binary_search(&uid).is_ok())
        .map(|g| g.path.clone())
        .collect()
}

#[cfg(test)]
#[path = "map_tests.rs"]
mod tests;
