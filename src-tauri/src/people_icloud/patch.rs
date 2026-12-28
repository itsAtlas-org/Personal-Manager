// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

//! Changing one iCloud card in place, line by line.
//!
//! iCloud holds a contact as the text of a vCard, and much of that text is nothing PM models: the
//! photo, the phonetic names, how the card is shown, an address's country, whatever a later iPhone
//! adds. A PUT replaces the whole text, so a card written from PM's own idea of the person would
//! delete all of it. An [`Editor`] therefore starts from the text PM has just read and touches only
//! the lines a change is about:
//!
//! - **Only these properties are ever written**: `FN`, `N`, `NICKNAME`, `EMAIL`, `TEL`, `ADR`, `URL`,
//!   `ORG`, `TITLE`, `BDAY`, `NOTE`, `X-ABDATE` and `X-ABRELATEDNAMES`, with the label lines grouped
//!   with them (`itemN.X-ABLabel`; an address that goes takes its `itemN.X-ABADR` with it). Every
//!   other line goes back byte for byte, folds and line ends included, and so does a line of that
//!   list no change is about. A changed line keeps the parameters PM has no word for.
//! - **A change is made, or it isn't.** After each one the new text is read back with the parser PM
//!   reads every card with, and compared with what the card said before plus that one change. Unless
//!   the two agree on every value PM models, the change is undone and refused ([`Cant::Lossy`]), so
//!   a card PM would get wrong is never sent. The user is asked about those.
//! - **What iCloud has no place for stays PM's** ([`Cant::NoPlace`]): a detail with no Apple property,
//!   a second company or nickname (Apple's Contacts keeps one, and drops the rest at its next edit), a
//!   job that has ended, the order of things that have none, and an item on a line PM leaves alone.
//!
//! Pure: text in, text out. Nothing here holds a value past a call, and no error carries one.

use std::rc::Rc;

use serde_json::{Map, Value};

use crate::people::card::{Card, CardDetail};
use crate::people::export::{esc, push_folded};
use crate::people::fold::{fold_key, multiline_char, value_key};
use crate::people::social;
use crate::people::vcard::{content_line, names_a_label, parse_vcf, unlabelled_link};
use crate::people_google::map::{address_parts, ADDRESS_PARTS, BIRTHDAY_AS_WRITTEN};
use crate::people_google::merge::{attrs_for, copy_attr, Send, Single};

/// Why a change wasn't made. The card is as it was before it.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Cant {
    /// iCloud has no place for it, or it is about a line PM leaves alone: PM keeps it to itself.
    NoPlace,
    /// Making it would lose something of the card, or read back as something else: the user decides.
    Lossy,
}

type Made<T = ()> = Result<T, Cant>;

/// The lines that label the property they are grouped with, as the parser reads them.
const LABELS: [&str; 2] = ["X-ABLABEL", "X-GOOGLE-LABEL"];
/// The label of the custom field PM's parser makes of a title with no company.
const LONE_TITLE: &str = "Job title";
/// The country an address is laid out for, grouped with its `ADR`.
const ADDRESS_COUNTRY: &str = "X-ABADR";
/// How Apple writes a day with no year.
const NO_YEAR: &str = "1604";

/// The detail kind a property holds, as the parser maps it.
fn kind_of(property: &str) -> Option<&'static str> {
    Some(match property {
        "EMAIL" => "email",
        "TEL" => "phone",
        "ADR" => "address",
        "URL" | "X-SOCIALPROFILE" | "SOCIALPROFILE" | "IMPP" | "X-SKYPE" | "X-AIM"
        | "X-GOOGLE-TALK" | "X-JABBER" | "X-MSN" | "X-ICQ" | "X-YAHOO" | "X-QQ" => "web",
        "ORG" => "work",
        "NICKNAME" => "nickname",
        "X-ABDATE" | "ANNIVERSARY" | "X-ANNIVERSARY" => "date",
        "X-ABRELATEDNAMES" | "RELATED" => "relation",
        _ => return None,
    })
}

/// Whether PM writes this property. The others that hold a detail are read and left alone.
fn is_ours(property: &str) -> bool {
    matches!(
        property,
        "EMAIL" | "TEL" | "ADR" | "URL" | "ORG" | "NICKNAME" | "X-ABDATE" | "X-ABRELATEDNAMES"
    )
}

/// Whether the parser puts a line of this property first when it says it is preferred.
fn takes_first_place(property: &str) -> bool {
    matches!(
        property,
        "EMAIL" | "TEL" | "ADR" | "URL" | "X-SOCIALPROFILE" | "SOCIALPROFILE" | "IMPP"
    )
}

// --- the card as lines -------------------------------------------------------------------------------

/// One logical line of the card.
#[derive(Clone)]
pub(super) struct Line {
    /// Its place in the editor's books: a line keeps it whatever is added or removed around it.
    pub(super) id: u32,
    /// Exactly as the card has it, folds and line end included.
    raw: Rc<str>,
    /// Unfolded, with no line end.
    text: Rc<str>,
    /// Upper-cased.
    group: Option<Rc<str>>,
    /// Upper-cased; empty for a line that is not `name:value`.
    name: Rc<str>,
    preferred: bool,
    value_at: usize,
}

impl Line {
    fn of(id: u32, raw: &str, text: &str) -> Line {
        let head = content_line(text);
        let (group, name, preferred, value_at) = match head {
            Some(h) => (h.group, h.name, h.preferred, h.value_at),
            None => (None, String::new(), false, text.len()),
        };
        Line {
            id,
            raw: raw.into(),
            text: text.into(),
            group: group.map(Into::into),
            name: name.into(),
            preferred,
            value_at,
        }
    }

    pub(super) fn value(&self) -> &str {
        &self.text[self.value_at..]
    }

    /// Everything before the value's colon, as its raw segments: the name (with its group), then
    /// each parameter.
    fn segments(&self) -> Vec<&str> {
        let head = self.text[..self.value_at].trim_end_matches(':');
        let mut out = Vec::new();
        let (mut from, mut quoted) = (0, false);
        for (at, c) in head.char_indices() {
            match c {
                '"' => quoted = !quoted,
                ';' if !quoted => {
                    out.push(&head[from..at]);
                    from = at + 1;
                }
                _ => {}
            }
        }
        out.push(&head[from..]);
        out
    }

    fn is_label(&self) -> bool {
        LABELS.contains(&&*self.name)
    }
}

/// A line's group as the card writes it (`item1`), for a line that must join it.
fn group_as_written(line: &Line) -> Option<&str> {
    line.group.as_ref()?;
    line.text.split_once('.').map(|(group, _)| group)
}

/// `value` split where an unescaped `sep` stands, each piece still escaped.
pub(super) fn pieces(value: &str, sep: char) -> Vec<String> {
    let mut out = vec![String::new()];
    let mut escaped = false;
    for c in value.chars() {
        if c == sep && !escaped {
            out.push(String::new());
            continue;
        }
        escaped = c == '\\' && !escaped;
        out.last_mut().expect("never empty").push(c);
    }
    out
}

/// A parameter segment's name and value (`type=HOME`); a bare one is a type (`HOME`).
fn param_of(segment: &str) -> (&str, &str) {
    segment.split_once('=').unwrap_or(("TYPE", segment))
}

/// `segments` with each TYPE value `drop` names taken out. `None` when one is quoted, where a comma
/// may be part of the value.
fn without_types(segments: &[&str], drop: impl Fn(&str) -> bool) -> Option<Vec<String>> {
    let mut out = vec![segments[0].to_string()];
    for segment in &segments[1..] {
        let (name, value) = param_of(segment);
        if !name.trim().eq_ignore_ascii_case("TYPE") {
            out.push((*segment).to_string());
            continue;
        }
        if value.contains('"') {
            return None;
        }
        let kept: Vec<&str> = value.split(',').filter(|t| !drop(t)).collect();
        if !kept.is_empty() {
            out.push(match segment.split_once('=') {
                Some((name, _)) => format!("{name}={}", kept.join(",")),
                None => kept.join(","),
            });
        }
    }
    Some(out)
}

/// What the parser makes of one line on its own.
struct Reading {
    details: Vec<CardDetail>,
    /// The parser had to cut or guess: PM doesn't hold the line as it is.
    cut: bool,
}

/// Where an item of the card is.
#[derive(Clone)]
struct Slot {
    line: u32,
    /// Its place among the items of its line (a `NICKNAME` can hold several).
    part: usize,
    key: String,
    cut: bool,
}

#[derive(Clone)]
pub(super) struct Doc {
    lines: Vec<Line>,
    newline: &'static str,
    next_id: u32,
}

impl Doc {
    /// The card's lines, or `None` for a text PM doesn't edit: anything but one whole vCard 3.0 (the
    /// version iCloud serves), one with a value in an old encoding, or a list's where `list` is false
    /// and a person's where it is true.
    pub(super) fn read(text: &str, list: bool) -> Option<Doc> {
        let mut parts: Vec<(String, String)> = Vec::new();
        let mut newline = None;
        let mut rest = text;
        while !rest.is_empty() {
            let end = rest.find(['\r', '\n']).unwrap_or(rest.len());
            let close = match &rest[end..] {
                t if t.starts_with("\r\n") => "\r\n",
                t if t.starts_with('\r') => "\r",
                t if t.starts_with('\n') => "\n",
                _ => "",
            };
            let (raw, body) = (&rest[..end + close.len()], &rest[..end]);
            rest = &rest[raw.len()..];
            if newline.is_none() && !close.is_empty() {
                newline = Some(close);
            }
            match (body.strip_prefix([' ', '\t']), parts.last_mut()) {
                (Some(more), Some((all_raw, all_text))) => {
                    all_raw.push_str(raw);
                    all_text.push_str(more);
                }
                _ => parts.push((raw.to_string(), body.to_string())),
            }
        }
        let lines: Vec<Line> = (0u32..)
            .zip(&parts)
            .map(|(id, (raw, text))| Line::of(id, raw, text))
            .collect();
        let doc = Doc {
            next_id: lines.len() as u32,
            lines,
            newline: newline?,
        };
        doc.is_one(list).then_some(doc)
    }

    fn is_one(&self, list: bool) -> bool {
        let said = |name: &str| -> Vec<&str> {
            let named = self.lines.iter().filter(|l| &*l.name == name);
            named.map(|l| l.value().trim()).collect()
        };
        let one = |name: &str, value: &str| matches!(said(name).as_slice(), [only] if only.eq_ignore_ascii_case(value));
        let written = |l: &&Line| !l.text.trim().is_empty();
        let (first, last) = (
            self.lines.iter().find(written),
            self.lines.iter().rfind(written),
        );
        // A line that says it is UTF-8 says what PM writes anyway; any other character set it can't.
        let encoded = |l: &Line| {
            let head = l.text[..l.value_at].to_ascii_uppercase();
            head.contains("QUOTED-PRINTABLE")
                || head
                    .split("CHARSET=")
                    .skip(1)
                    .any(|set| !set.trim_start_matches('"').starts_with("UTF-8"))
        };
        let kinds: Vec<&str> = ["KIND", "X-ADDRESSBOOKSERVER-KIND"]
            .iter()
            .flat_map(|name| said(name))
            .collect();
        let of_kind = |kind: &str| kinds.iter().any(|k| k.eq_ignore_ascii_case(kind));
        let right_kind = if list {
            of_kind("group") && kinds.len() == 1
        } else {
            !of_kind("group") && !of_kind("location")
        };
        one("BEGIN", "VCARD")
            && one("END", "VCARD")
            && one("VERSION", "3.0")
            && first.is_some_and(|l| &*l.name == "BEGIN")
            && last.is_some_and(|l| &*l.name == "END")
            && !self.lines.iter().any(encoded)
            && right_kind
    }

    pub(super) fn text(&self) -> String {
        self.lines.iter().map(|l| &*l.raw).collect()
    }

    /// Every line whose name isn't one of `names`, exactly as it is.
    pub(super) fn all_but(&self, names: &[&str]) -> Vec<Rc<str>> {
        let others = self.lines.iter().filter(|l| !names.contains(&&*l.name));
        others.map(|l| l.raw.clone()).collect()
    }

    fn get(&self, id: u32) -> Made<Line> {
        let found = self.lines.iter().find(|l| l.id == id);
        found.cloned().ok_or(Cant::Lossy)
    }

    pub(super) fn named(&self, name: &str) -> Vec<Line> {
        let found = self.lines.iter().filter(|l| &*l.name == name);
        found.cloned().collect()
    }

    fn fresh_line(&mut self, id: u32, text: &str) -> Line {
        let mut raw = String::with_capacity(text.len() + 4);
        push_folded(&mut raw, text, self.newline);
        Line::of(id, &raw, text)
    }

    fn replace(&mut self, id: u32, text: &str) -> Made {
        let line = self.fresh_line(id, text);
        let at = self.lines.iter().position(|l| l.id == id);
        self.lines[at.ok_or(Cant::Lossy)?] = line;
        Ok(())
    }

    fn insert_at(&mut self, at: usize, text: &str) -> u32 {
        let id = self.next_id;
        self.next_id += 1;
        let line = self.fresh_line(id, text);
        self.lines.insert(at, line);
        id
    }

    pub(super) fn insert_after(&mut self, id: u32, text: &str) -> u32 {
        let at = self.lines.iter().position(|l| l.id == id);
        self.insert_at(at.map_or(self.lines.len(), |at| at + 1), text)
    }

    /// A new line, the last before `END`.
    pub(super) fn append(&mut self, text: &str) -> u32 {
        let end = self.lines.iter().rposition(|l| &*l.name == "END");
        self.insert_at(end.unwrap_or(self.lines.len()), text)
    }

    pub(super) fn remove(&mut self, id: u32) {
        self.lines.retain(|l| l.id != id);
    }

    pub(super) fn set_value(&mut self, id: u32, value: &str) -> Made {
        let line = self.get(id)?;
        self.replace(id, &format!("{}{value}", &line.text[..line.value_at]))
    }

    // --- reading it back ---

    /// The lines grouped with `line`, itself left out.
    fn group_of(&self, line: &Line) -> Vec<Line> {
        let Some(group) = &line.group else {
            return Vec::new();
        };
        let same = |l: &&Line| l.id != line.id && l.group.as_ref() == Some(group);
        self.lines.iter().filter(same).cloned().collect()
    }

    /// `line` (and the lines that label it) read by PM's parser as a card of its own.
    fn reads_as(&self, line: &Line) -> Reading {
        let mut card = String::from("BEGIN:VCARD\nVERSION:3.0\nFN:x\n");
        let labels = self.group_of(line).into_iter().filter(Line::is_label);
        for l in std::iter::once(line.clone()).chain(labels) {
            card.push_str(&l.text);
            card.push('\n');
        }
        card.push_str("END:VCARD\n");
        let parsed = parse_vcf(card.as_bytes());
        Reading {
            cut: !parsed.warnings.is_empty(),
            details: parsed
                .cards
                .into_iter()
                .next()
                .map(|c| c.details)
                .unwrap_or_default(),
        }
    }

    /// The items of `kind`, in the order the parser gives them.
    fn slots(&self, kind: &str) -> Vec<Slot> {
        let mut out: Vec<(bool, Slot)> = Vec::new();
        for line in self.lines.iter().filter(|l| kind_of(&l.name) == Some(kind)) {
            let read = self.reads_as(line);
            let first = line.preferred && takes_first_place(&line.name);
            let of_kind = read.details.iter().filter(|d| d.kind == kind);
            out.extend(of_kind.enumerate().map(|(part, d)| {
                let slot = Slot {
                    line: line.id,
                    part,
                    key: value_key(kind, &d.value, d.parts.as_ref()),
                    cut: read.cut,
                };
                (first, slot)
            }));
        }
        out.sort_by_key(|(first, _)| !first);
        out.into_iter().map(|(_, slot)| slot).collect()
    }

    // --- the single values ---

    /// One part of the name: `part` is its place in `N` (family, given, middle, prefix, suffix).
    fn set_name_part(&mut self, part: usize, text: &str) -> Made {
        let line = match self.named("N").as_slice() {
            [] => {
                let id = self.append("N:;;;;");
                self.get(id)?
            }
            [only] => only.clone(),
            _ => return Err(Cant::Lossy),
        };
        if self.reads_as(&line).cut {
            return Err(Cant::Lossy);
        }
        let mut parts = pieces(line.value(), ';');
        parts.resize(parts.len().max(5), String::new());
        parts[part] = esc(text);
        self.set_value(line.id, &parts.join(";"))
    }

    /// Whether the card says it is a company's rather than someone's.
    fn is_company(&self) -> bool {
        let mut shown_as = self.named("X-ABSHOWAS").into_iter();
        shown_as.any(|l| l.value().trim().eq_ignore_ascii_case("COMPANY"))
    }

    /// Write `FN`, the name other apps show.
    fn set_shown(&mut self, name: &str) -> Made {
        let named = self.named("FN");
        let said = named.iter().find(|l| !l.value().trim().is_empty());
        // An empty one is filled in: a card has one of these.
        match said.or(named.first()) {
            Some(line) => self.set_value(line.id, &esc(name)),
            None => {
                self.append(&format!("FN:{}", esc(name)));
                Ok(())
            }
        }
    }

    fn set_born(&mut self, day: Option<&str>) -> Made {
        let lines = self.named("BDAY");
        for line in lines.iter().skip(usize::from(day.is_some())) {
            self.remove(line.id);
        }
        let Some(day) = day else {
            return Ok(());
        };
        let (params, value) = day_written(day).ok_or(Cant::NoPlace)?;
        match lines.first() {
            Some(line) => {
                let mut head = line.segments();
                let mut name = 0;
                // What the line says of the day is written anew; anything else on it stays.
                head.retain(|s| {
                    name += 1;
                    let said = param_of(s).0.trim();
                    name == 1
                        || !(said.eq_ignore_ascii_case("VALUE")
                            || said.eq_ignore_ascii_case("X-APPLE-OMIT-YEAR"))
                });
                let head = head.join(";");
                self.replace(line.id, &format!("{head};value=date{params}:{value}"))
            }
            None => {
                self.append(&format!("BDAY;value=date{params}:{value}"));
                Ok(())
            }
        }
    }

    fn set_notes(&mut self, notes: &str) -> Made {
        let lines = self.named("NOTE");
        // PM keeps at most so much of a note: writing its cut copy back would lose the rest.
        let texts: String = lines.iter().map(|l| format!("{}\n", l.text)).collect();
        let all = format!("BEGIN:VCARD\nVERSION:3.0\nFN:x\n{texts}END:VCARD\n");
        if !parse_vcf(all.as_bytes()).warnings.is_empty() {
            return Err(Cant::Lossy);
        }
        for line in lines.iter().skip(usize::from(!notes.is_empty())) {
            self.remove(line.id);
        }
        match lines.first() {
            _ if notes.is_empty() => Ok(()),
            Some(line) => {
                let old: Vec<String> = lines.iter().map(|l| unescape(l.value())).collect();
                let written = carried(&old.join("\n\n"), notes);
                // (`esc` drops control characters, a tab among them, which a value may hold.)
                let written: Vec<String> = written.split('\t').map(esc).collect();
                self.set_value(line.id, &written.join("\t"))
            }
            None => {
                self.append(&format!("NOTE:{}", esc(notes)));
                Ok(())
            }
        }
    }

    // --- items ---

    /// Give a line a label (or none).
    fn relabel(&mut self, id: u32, kind: &str, label: &Word) -> Made {
        let line = self.get(id)?;
        let group = self.group_of(&line);
        // A label two lines share is not one of them's to change.
        let labelled = matches!(label, Word::Own(_)) || group.iter().any(Line::is_label);
        if group.iter().any(|l| kind_of(&l.name).is_some()) || (labelled && is_shared(&group)) {
            return Err(Cant::Lossy);
        }
        let segments = line.segments();
        let mut head = without_types(&segments, |t| names_a_label(kind, t)).ok_or(Cant::Lossy)?;
        let mut labels = group.iter().filter(|l| l.is_label());
        match label {
            Word::Own(text) => {
                let name = match group_as_written(&line) {
                    Some(name) => name.to_string(),
                    None => {
                        let name = self.free_group();
                        head[0] = format!("{name}.{}", head[0]);
                        name
                    }
                };
                self.replace(id, &format!("{}:{}", head.join(";"), line.value()))?;
                match labels.next() {
                    Some(first) => self.set_value(first.id, text)?,
                    None => {
                        self.insert_after(id, &format!("{name}.X-ABLabel:{text}"));
                    }
                }
            }
            Word::Types(types) => {
                let has = |t: &str| {
                    let mut said = head[1..].iter().map(|s| param_of(s));
                    said.any(|(name, values)| {
                        name.trim().eq_ignore_ascii_case("TYPE")
                            && values.split(',').any(|v| v.trim().eq_ignore_ascii_case(t))
                    })
                };
                let new = types.iter().filter(|t| !has(t));
                let new: Vec<String> = new.map(|t| format!("type={t}")).collect();
                head.extend(new);
                self.replace(id, &format!("{}:{}", head.join(";"), line.value()))?;
            }
        }
        for left in labels {
            self.remove(left.id);
        }
        Ok(())
    }

    /// A group name no line of the card has.
    fn free_group(&self) -> String {
        let used = self.lines.iter().filter_map(|l| l.group.as_deref());
        let numbers: Vec<u32> = used
            .filter_map(|g| g.strip_prefix("ITEM")?.parse().ok())
            .collect();
        let next = numbers.iter().max().map_or(Some(1), |n| n.checked_add(1));
        // A card that has used the last number there is: the first one free.
        let free = || (1..u32::MAX).find(|n| !numbers.contains(n));
        format!("item{}", next.or_else(free).unwrap_or(u32::MAX))
    }

    /// Make a line the first of its kind.
    fn put_first(&mut self, id: u32, kind: &str) -> Made {
        let line = self.get(id)?;
        if !takes_first_place(&line.name) {
            return Err(Cant::NoPlace);
        }
        let others = self.lines.iter().filter(|l| {
            l.id != id
                && l.preferred
                && takes_first_place(&l.name)
                && kind_of(&l.name) == Some(kind)
        });
        // Every line that has to change is worked out before any does: this is all or nothing.
        let mut second: Vec<(u32, String)> = Vec::new();
        for other in others {
            if !is_ours(&other.name) {
                return Err(Cant::NoPlace);
            }
            let is_pref = |t: &str| t.trim().eq_ignore_ascii_case("pref");
            let mut head = without_types(&other.segments(), is_pref).ok_or(Cant::NoPlace)?;
            head.retain(|s| !s.to_ascii_uppercase().starts_with("PREF="));
            second.push((other.id, format!("{}:{}", head.join(";"), other.value())));
        }
        for (id, text) in second {
            self.replace(id, &text)?;
        }
        if !line.preferred {
            let head = line.segments().join(";");
            self.replace(id, &format!("{head};type=pref:{}", line.value()))?;
        }
        Ok(())
    }

    /// The card's one company line and its title, where it has no more than one of each.
    fn company(&self) -> Made<(Option<Line>, Option<Line>)> {
        let mut titles = self.named("TITLE");
        titles.retain(|l| !l.value().trim().is_empty());
        match (self.named("ORG").as_slice(), titles.as_slice()) {
            ([] | [_], [] | [_]) => Ok((self.named("ORG").pop(), titles.pop())),
            _ => Err(Cant::Lossy),
        }
    }

    fn set_title(&mut self, title: &str) -> Made {
        match self.company()? {
            (_, Some(line)) if title.is_empty() => {
                self.remove(line.id);
                Ok(())
            }
            (_, Some(line)) => self.set_value(line.id, &esc(title)),
            (Some(company), None) if !title.is_empty() => {
                let group = group_as_written(&company).map_or(String::new(), |g| format!("{g}."));
                self.insert_after(company.id, &format!("{group}TITLE:{}", esc(title)));
                Ok(())
            }
            _ => Ok(()),
        }
    }

    /// Take a line out with what is only there for it.
    fn remove_item(&mut self, slot: &Slot, kind: &str) -> Made {
        let line = self.get(slot.line)?;
        match kind {
            "nickname" => {
                let mut names = pieces(line.value(), ',');
                names.remove(nth_name(&names, slot.part)?);
                if names.iter().any(|n| !n.trim().is_empty()) {
                    return self.set_value(line.id, &names.join(","));
                }
            }
            "work" => {
                if let (_, Some(title)) = self.company()? {
                    self.remove(title.id);
                }
            }
            _ => {}
        }
        // Its label and layout go with it, unless another line of the group has them too.
        let group = self.group_of(&line);
        if !is_shared(&group) {
            for l in &group {
                self.remove(l.id);
            }
        }
        self.remove(line.id);
        Ok(())
    }

    /// Write one attribute of an item (an attribute of the merge's, all but which is first).
    fn set_attr(&mut self, slot: &Slot, kind: &str, attr: &str, to: &CardDetail) -> Made {
        let line = self.get(slot.line)?;
        let social = self.social_key(&line);
        if attr == "label" {
            // A social box's label is its network, which PM leaves as it is.
            if social.is_some() {
                return Err(Cant::NoPlace);
            }
            return self.relabel(line.id, kind, &word_for(kind, to));
        }
        if slot.cut {
            return Err(Cant::Lossy);
        }
        if let Some(key) = social {
            return match attr {
                "value" => self.set_social(&line, key, &to.value),
                _ => Err(Cant::NoPlace),
            };
        }
        let part = |key: &str| {
            let parts = to.parts.as_ref();
            let text = parts.and_then(|p| p.get(key)).and_then(Value::as_str);
            text.unwrap_or("").to_string()
        };
        match (kind, attr) {
            // A number that is no longer a `tel:` address mustn't go on saying it is one.
            ("phone", "value") if !to.value.starts_with("tel:") => {
                let mut head = line.segments();
                head.retain(|s| {
                    let (name, value) = param_of(s);
                    !(name.trim().eq_ignore_ascii_case("VALUE")
                        && value.trim().eq_ignore_ascii_case("uri"))
                });
                self.replace(line.id, &format!("{}:{}", head.join(";"), esc(&to.value)))
            }
            ("email" | "phone" | "web" | "relation", "value") => {
                self.set_value(line.id, &esc(&to.value))
            }
            ("nickname", "value") => {
                let mut names = pieces(line.value(), ',');
                let at = nth_name(&names, slot.part)?;
                names[at] = esc(&to.value);
                self.set_value(line.id, &names.join(","))
            }
            ("date", "value") => {
                let (params, value) = day_written(&to.value).ok_or(Cant::NoPlace)?;
                let mut head = line.segments();
                let mut name = 0;
                // As for a birthday: what the line says of the day is written anew.
                head.retain(|s| {
                    name += 1;
                    let said = param_of(s).0.trim();
                    name == 1
                        || !(said.eq_ignore_ascii_case("VALUE")
                            || said.eq_ignore_ascii_case("X-APPLE-OMIT-YEAR"))
                });
                self.replace(line.id, &format!("{}{params}:{value}", head.join(";")))
            }
            ("work", "value") => {
                let mut units = pieces(line.value(), ';');
                units[0] = esc(&to.value);
                self.set_value(line.id, &units.join(";"))
            }
            ("work", "parts.department") => {
                // PM shows every unit below the company as one text, so the new text is all of them.
                let company = pieces(line.value(), ';').swap_remove(0);
                self.set_value(line.id, &format!("{company};{}", esc(&part("department"))))
            }
            ("work", "parts.title") => self.set_title(&part("title")),
            ("address", "value") => {
                // An address with no parts is its text, which goes where the street does. One that has
                // them now has each sent as a part of its own, onto an empty address.
                let street = address_parts(to).is_empty().then(|| esc(&to.value));
                let street = street.unwrap_or_default();
                self.set_address(&line, &format!(";;{street};;;;"))
            }
            ("address", part) => {
                let key = part.strip_prefix("parts.").ok_or(Cant::NoPlace)?;
                let at = ADDRESS_PARTS.iter().position(|(pm, _)| *pm == key);
                let mut parts = pieces(line.value(), ';');
                parts.resize(parts.len().max(7), String::new());
                parts[at.ok_or(Cant::NoPlace)?] =
                    esc(address_parts(to).get(key).map_or("", String::as_str));
                self.set_address(&line, &parts.join(";"))
            }
            _ => Err(Cant::NoPlace),
        }
    }

    /// The network of an iPhone's social box, for the networks PM builds links for.
    fn social_key(&self, line: &Line) -> Option<&'static str> {
        if &*line.name != "X-SOCIALPROFILE" {
            return None;
        }
        let label = fold_key(&self.reads_as(line).details.first()?.label);
        social::KEYS.into_iter().find(|key| *key == label)
    }

    /// Put another profile of the same network in a social box, in the form the box was written
    /// in: the name after `x-apple:`, or the profile's address. Anything else has no place there.
    fn set_social(&mut self, line: &Line, key: &str, url: &str) -> Made {
        let name = social::name_in(key, url)
            .filter(|name| !name.starts_with('+'))
            .ok_or(Cant::NoPlace)?;
        let mut head = line.segments();
        head.retain(|s| {
            let param = param_of(s).0.trim();
            // The account's own number at the network goes too: it was the old name's.
            !["X-USER", "X-USERID", "USERNAME"]
                .iter()
                .any(|old| param.eq_ignore_ascii_case(old))
        });
        let user = match name.contains(['/', '?']) {
            true => String::new(),
            false => format!(";x-user={name}"),
        };
        let value = match social::apple(line.value()) {
            Some(_) => format!("x-apple:{name}"),
            None => url.to_string(),
        };
        self.replace(
            line.id,
            &format!("{}{user}:{}", head.join(";"), esc(&value)),
        )
    }

    /// Write an `ADR`'s value. The country it was laid out for (`X-ABADR`) goes when the country
    /// changes: PM knows no code for the new one.
    fn set_address(&mut self, line: &Line, value: &str) -> Made {
        let country = |v: &str| pieces(v, ';').get(6).cloned().unwrap_or_default();
        let was = country(self.get(line.id)?.value());
        self.set_value(line.id, value)?;
        let group = self.group_of(line);
        if !was.is_empty() && was != country(value) && !is_shared(&group) {
            for l in group.iter().filter(|l| &*l.name == ADDRESS_COUNTRY) {
                self.remove(l.id);
            }
        }
        Ok(())
    }

    /// The card's job: the company line, where it names a company, fills in place a line that names
    /// none (icloud.com writes `ORG:;`), and keeps the department and title of Apple's that PM has
    /// none of its own for. Those are PM's to learn: they are kept out of the copy the two agree on
    /// ([`Editor::agreed`]), so the next merge brings them in rather than taking them off the card.
    fn add_job(&mut self, d: &CardDetail) -> Made<Added> {
        let (company, title) = self.company()?;
        let part = |key: &str| {
            let parts = d.parts.as_ref();
            let text = parts.and_then(|p| p.get(key)).and_then(Value::as_str);
            text.unwrap_or("").to_string()
        };
        let units = company.as_ref().map(|l| pieces(l.value(), ';'));
        let named = |u: &[String]| u.first().is_some_and(|name| !name.trim().is_empty());
        if d.to_date.is_some() || units.as_deref().is_some_and(named) {
            return Err(Cant::NoPlace);
        }
        let (department, new_title) = (part("department"), part("title"));
        let mut said = d.clone();
        let mut unsaid = Vec::new();
        let mut spare = None;
        let line = match company {
            Some(line) => {
                if self.reads_as(&line).cut {
                    return Err(Cant::Lossy);
                }
                let rest = &units.expect("the line has units")[1..];
                let kept: Vec<String> = rest
                    .iter()
                    .map(|u| unescape(u).trim().to_string())
                    .filter(|u| !u.is_empty())
                    .collect();
                if department.is_empty() && !kept.is_empty() {
                    say_part(&mut said, "department", &kept.join(" / "));
                    let mut units = vec![esc(&d.value)];
                    units.extend(rest.iter().cloned());
                    self.set_value(line.id, &units.join(";"))?;
                    // The same line with the company alone (only its value has changed).
                    let head = &line.text[..line.value_at];
                    unsaid.push((line.id, format!("{head}{};", esc(&d.value))));
                } else {
                    let value = format!("{};{}", esc(&d.value), esc(&department));
                    self.set_value(line.id, &value)?;
                }
                line.id
            }
            None => self.append(&format!("ORG:{};{}", esc(&d.value), esc(&department))),
        };
        match title {
            Some(old) => {
                spare = Some(unescape(old.value()).trim().to_string());
                if new_title.is_empty() {
                    say_part(&mut said, "title", spare.as_deref().unwrap_or(""));
                    // Grouped apart from the company, it reads as a title with none.
                    let bare = group_as_written(&old)
                        .map_or(&*old.text, |group| &old.text[group.len() + 1..]);
                    unsaid.push((old.id, format!("PMX.{bare}")));
                } else {
                    self.set_value(old.id, &esc(&new_title))?;
                }
            }
            None if !new_title.is_empty() => self.set_title(&new_title)?,
            None => {}
        }
        Ok(Added {
            line,
            said,
            unsaid,
            spare,
        })
    }

    /// A new item, at the end of the card.
    fn add_item(&mut self, d: &CardDetail) -> Made<Added> {
        let value = esc(&d.value);
        let id = match d.kind.as_str() {
            "email" => self.append(&format!("EMAIL;type=INTERNET:{value}")),
            "phone" => self.append(&format!("TEL:{value}")),
            "web" => self.append(&format!("URL:{value}")),
            "relation" => self.append(&format!("X-ABRELATEDNAMES:{value}")),
            "date" => {
                let (params, value) = day_written(&d.value).ok_or(Cant::NoPlace)?;
                self.append(&format!("X-ABDATE{params}:{value}"))
            }
            "address" => {
                let parts = address_parts(d);
                let text = |(pm, _): &(&str, &str)| match parts.get(*pm) {
                    Some(part) => esc(part),
                    None if parts.is_empty() && *pm == "street" => value.clone(),
                    None => String::new(),
                };
                let parts: Vec<String> = ADDRESS_PARTS.iter().map(text).collect();
                self.append(&format!("ADR:{}", parts.join(";")))
            }
            // Apple's Contacts keeps one nickname and one company with one title.
            "nickname" if self.slots("nickname").is_empty() => {
                match self.named("NICKNAME").first() {
                    Some(blank) => {
                        self.set_value(blank.id, &value)?;
                        blank.id
                    }
                    None => self.append(&format!("NICKNAME:{value}")),
                }
            }
            "work" => return self.add_job(d),
            _ => return Err(Cant::NoPlace),
        };
        if d.kind != "nickname" {
            self.relabel(id, &d.kind, &word_for(&d.kind, d))?;
        }
        Ok(Added {
            line: id,
            said: d.clone(),
            unsaid: Vec::new(),
            spare: None,
        })
    }
}

/// What adding an item to a card came to.
struct Added {
    line: u32,
    /// The item as the card now says it.
    said: CardDetail,
    /// Lines that say more than PM's item does, each with the line it would be if it didn't.
    unsaid: Vec<(u32, String)>,
    /// The title the card had with no company, which PM shows as a custom field of its own.
    spare: Option<String>,
}

/// Put one of a job's parts on it.
fn say_part(d: &mut CardDetail, key: &str, text: &str) {
    let mut parts = d
        .parts
        .as_ref()
        .and_then(Value::as_object)
        .cloned()
        .unwrap_or_default();
    parts.insert(key.into(), Value::String(text.into()));
    d.parts = Some(Value::Object(parts));
}

/// Whether a group has a line that isn't only there to label or lay out another.
fn is_shared(group: &[Line]) -> bool {
    group
        .iter()
        .any(|l| !l.is_label() && &*l.name != ADDRESS_COUNTRY)
}

/// A value's text with its vCard escapes undone.
fn unescape(value: &str) -> String {
    let mut out = String::with_capacity(value.len());
    let mut chars = value.chars();
    while let Some(c) = chars.next() {
        match c {
            '\\' => match chars.next() {
                Some('n' | 'N') => out.push('\n'),
                other => out.push(other.unwrap_or('\\')),
            },
            c => out.push(c),
        }
    }
    out
}

/// The note to write when PM's is `new` and the card's is `old`. PM never shows some of what a note
/// can hold (direction marks, tabs): the stretches at each end that PM didn't change go back as the
/// card has them.
fn carried(old: &str, new: &str) -> String {
    let old = old.replace("\r\n", "\n").replace('\r', "\n");
    // What PM shows of `old`, each character with where it is there.
    let mut shown: Vec<(char, usize, usize)> = old
        .char_indices()
        .filter_map(|(at, c)| multiline_char(c).map(|to| (to, at, at + c.len_utf8())))
        .collect();
    let blank = |s: &(char, usize, usize)| s.0.is_whitespace();
    shown.truncate(shown.len() - shown.iter().rev().take_while(|s| blank(s)).count());
    shown.drain(..shown.iter().take_while(|s| blank(s)).count());
    let new: Vec<char> = new.chars().collect();
    let alike = |(a, b): &(&(char, usize, usize), &char)| a.0 == **b;
    let start = shown.iter().zip(&new).take_while(alike).count();
    let ends = shown.iter().rev().zip(new.iter().rev());
    let end = ends.take_while(alike).count();
    let end = end.min(shown.len().min(new.len()) - start);
    let head = start.checked_sub(1).map_or("", |i| &old[..shown[i].2]);
    let tail = match shown.len() - end {
        _ if end == 0 => "",
        0 => &old[..],
        at => &old[shown[at - 1].2..],
    };
    let middle: String = new[start..new.len() - end].iter().collect();
    format!("{head}{middle}{tail}")
}

/// Which of a `NICKNAME`'s pieces is its `part`-th name (blank ones aren't names).
fn nth_name(names: &[String], part: usize) -> Made<usize> {
    let mut real = (0..names.len()).filter(|&i| !names[i].trim().is_empty());
    real.nth(part).ok_or(Cant::Lossy)
}

/// A day as Apple writes one: the parameters it needs and its text. `None` for a year, or a month of
/// one, which Apple's Contacts can't hold.
fn day_written(day: &str) -> Option<(String, String)> {
    match day.strip_prefix("--") {
        Some(day) if day.len() == 5 => Some((
            format!(";X-APPLE-OMIT-YEAR={NO_YEAR}"),
            format!("{NO_YEAR}-{day}"),
        )),
        None if day.len() == 10 => Some((String::new(), day.to_string())),
        _ => None,
    }
}

// --- labels ------------------------------------------------------------------------------------------

/// How a label is written on a line.
enum Word {
    /// As these TYPE values (none of them, for no label).
    Types(&'static [&'static str]),
    /// As an `X-ABLabel` with this (escaped) text.
    Own(String),
}

/// Apple's own words for a label, which its apps show in the user's language.
const APPLES_WORDS: [&str; 15] = [
    "Home",
    "Work",
    "Other",
    "HomePage",
    "Anniversary",
    "Spouse",
    "Partner",
    "Mother",
    "Father",
    "Parent",
    "Brother",
    "Sister",
    "Child",
    "Friend",
    "Assistant",
];

fn word_for(kind: &str, d: &CardDetail) -> Word {
    let label = fold_key(&d.label);
    let types: Option<&'static [&'static str]> = match (kind, label.as_str()) {
        (_, "") => Some(&[]),
        // A link with no label of its own reads as the network it is on, or as "Website".
        ("web", key) if key == fold_key(unlabelled_link(&d.value)) => Some(&[]),
        ("email" | "address", "home") => Some(&["HOME"]),
        ("email" | "address", "work") => Some(&["WORK"]),
        // (A link on a network reads as the network whatever its type says.)
        ("web", "home") if unlabelled_link(&d.value) == "Website" => Some(&["HOME"]),
        ("web", "work") if unlabelled_link(&d.value) == "Website" => Some(&["WORK"]),
        ("phone", "home") => Some(&["HOME", "VOICE"]),
        ("phone", "work") => Some(&["WORK", "VOICE"]),
        ("phone", "mobile") => Some(&["CELL", "VOICE"]),
        ("phone", "iphone mobile") => Some(&["IPHONE", "CELL", "VOICE"]),
        ("phone", "main") => Some(&["MAIN"]),
        ("phone", "home fax") => Some(&["HOME", "FAX"]),
        ("phone", "work fax") => Some(&["WORK", "FAX"]),
        ("phone", "pager") => Some(&["PAGER"]),
        _ => None,
    };
    match types {
        Some(types) => Word::Types(types),
        None => Word::Own(match APPLES_WORDS.iter().find(|w| fold_key(w) == label) {
            Some(word) => format!("_$!<{word}>!$_"),
            None => esc(&d.label),
        }),
    }
}

// --- the name ----------------------------------------------------------------------------------------

/// The five parts of a name, in the order `N` has them.
#[derive(Clone, Default, PartialEq, Eq)]
struct Names([String; 5]);

impl Names {
    fn of(card: &Card) -> Names {
        Names([
            card.family_name.clone(),
            card.given_name.clone(),
            card.middle_name.clone(),
            card.name_prefix.clone(),
            card.name_suffix.clone(),
        ])
    }

    fn join(&self, parts: &[usize], with: &str) -> String {
        let parts = parts.iter().map(|&i| self.0[i].as_str());
        let said: Vec<&str> = parts.filter(|p| !p.is_empty()).collect();
        said.join(with)
    }

    fn full(&self) -> String {
        self.join(&[3, 1, 2, 0, 4], " ")
    }
}

/// The usual ways a card's `FN` is put together from the parts of the name.
const WAYS: [fn(&Names) -> String; 7] = [
    Names::full,
    |n| n.join(&[1, 2, 0], " "),
    |n| n.join(&[1, 0], " "),
    |n| n.join(&[1, 2, 0, 4], " "),
    |n| n.join(&[0, 1], " "),
    |n| n.join(&[0, 1], ""),
    |n| n.join(&[0, 1], ", "),
];

// --- the editor --------------------------------------------------------------------------------------

/// A card being changed.
pub struct Editor {
    /// The card as it was read: a change names an item by its place here.
    fresh: Doc,
    fresh_items: Vec<CardDetail>,
    doc: Doc,
    /// What the card must say now: what it said, and the changes made since.
    now: Card,
    /// The card's details, by their place in the fresh card (then the added ones); `None` once gone.
    items: Vec<Option<CardDetail>>,
    /// The nicknames taken out of a line that held several: the later ones have moved up.
    taken: Vec<(u32, usize)>,
    /// [`Added::unsaid`], of every change made.
    unsaid: Vec<(u32, String)>,
}

/// The one person a text holds, as PM's parser reads it.
fn read_card(text: &str) -> Option<Card> {
    let mut parsed = parse_vcf(text.as_bytes());
    (parsed.complete && parsed.cards.len() == 1).then(|| parsed.cards.remove(0))
}

impl Editor {
    /// Open the card `text`, or `None` for one PM doesn't edit.
    pub fn open(text: &str) -> Option<Editor> {
        let doc = Doc::read(text, false)?;
        let now = read_card(text)?;
        Some(Editor {
            fresh: doc.clone(),
            fresh_items: now.details.clone(),
            items: now.details.iter().cloned().map(Some).collect(),
            now,
            doc,
            taken: Vec::new(),
            unsaid: Vec::new(),
        })
    }

    /// The text PM and iCloud agree on once [`Self::text`] is there, when that differs from it: the
    /// card without what of Apple's PM has yet to learn.
    pub fn agreed(&self) -> Option<String> {
        if self.unsaid.is_empty() {
            return None;
        }
        let mut doc = self.doc.clone();
        for (line, text) in &self.unsaid {
            doc.replace(*line, text).ok()?;
        }
        Some(doc.text())
    }

    /// The card as it stands.
    pub fn text(&self) -> String {
        self.doc.text()
    }

    /// Make one change, or say why not and leave the card as it was.
    pub fn make(&mut self, change: &Send) -> Made {
        self.attempt(|card| card.try_make(change))
    }

    /// Do `work` and read the card back: unless it says what it must, nothing of it is done.
    fn attempt(&mut self, work: impl FnOnce(&mut Self) -> Made<Option<usize>>) -> Made {
        let (doc, now, items) = (self.doc.clone(), self.now.clone(), self.items.clone());
        let (taken, unsaid) = (self.taken.clone(), self.unsaid.clone());
        let made = work(self).and_then(|first| {
            let read = read_card(&self.doc.text());
            let as_meant = read.is_some_and(|card| self.says(&card, first));
            as_meant.then_some(()).ok_or(Cant::Lossy)
        });
        if made.is_err() {
            (self.doc, self.now, self.items) = (doc, now, items);
            (self.taken, self.unsaid) = (taken, unsaid);
        }
        made
    }

    /// Put `new`, the job PM has them in now, where the card has the one whose key is `old`, which has
    /// ended in PM: Apple's Contacts keeps one.
    pub fn replace_job(&mut self, old: &str, new: &CardDetail) -> Made {
        self.attempt(|card| {
            let (company, _) = card.doc.company()?;
            let company = company.ok_or(Cant::Lossy)?;
            let held = |d: &CardDetail| {
                d.kind == "work" && value_key("work", &d.value, d.parts.as_ref()) == old
            };
            let at = card
                .items
                .iter()
                .position(|d| d.as_ref().is_some_and(held))
                .ok_or(Cant::Lossy)?;
            let part = |key: &str| {
                let parts = new.parts.as_ref();
                let text = parts.and_then(|p| p.get(key)).and_then(Value::as_str);
                text.unwrap_or("").to_string()
            };
            let value = format!("{};{}", esc(&new.value), esc(&part("department")));
            card.doc.set_value(company.id, &value)?;
            card.doc.set_title(&part("title"))?;
            card.items[at] = None;
            card.items.push(Some(new.clone()));
            Ok(None)
        })
    }

    /// The last thing done to a card: the name other apps show follows what was changed. It follows
    /// the name parts only where it was those parts put together in one of the usual ways, since a
    /// name someone chose stays theirs. With no parts left, or none ever, it is `shown`, PM's own name
    /// for them: after the parts were cleared, after PM renamed them from one of `former` to it, or for
    /// a company's card when the company is renamed.
    pub fn finish_name(&mut self, shown: &str, former: &[String]) -> Made {
        let fresh_job = self.fresh_items.iter().find(|d| d.kind == "work");
        let fresh_job = fresh_job.map(|d| d.value.clone());
        let fresh = read_card(&self.fresh.text()).ok_or(Cant::Lossy)?;
        let (was, now) = (Names::of(&fresh), Names::of(&self.now));
        let current = self.now.display_name.clone();
        let is_current = |name: &str| fold_key(name) == fold_key(&current);
        let company = self.doc.is_company();
        let owed = || (!shown.is_empty()).then(|| shown.to_string());
        let mut new = None;
        if was != now {
            if was.full().is_empty() {
                // One part added to a whole name mustn't become the whole name.
                let full = fold_key(&now.full());
                let has = |word: &str| full.split_whitespace().any(|w| w == word);
                let holds_it = fold_key(&current).split_whitespace().all(has);
                if !company && !now.full().is_empty() && (holds_it || fold_key(shown) == full) {
                    new = Some(now.full());
                }
            } else if let Some(way) = WAYS.iter().find(|way| is_current(&way(&was))) {
                new = Some(way(&now)).filter(|n| !n.is_empty()).or_else(owed);
            }
        }
        if new.is_none() && now.full().is_empty() {
            let job = self.items.iter().flatten().find(|d| d.kind == "work");
            if former.iter().any(|name| is_current(name)) {
                new = owed();
            } else if company && fresh_job.as_deref().is_some_and(is_current) {
                new = job.map(|d| d.value.clone()).or_else(owed);
            }
        }
        let Some(new) = new.filter(|new| *new != current) else {
            return Ok(());
        };
        self.attempt(|card| {
            card.doc.set_shown(&new)?;
            card.now.display_name.clone_from(&new);
            let read = read_card(&card.doc.text()).ok_or(Cant::Lossy)?;
            (read.display_name == new)
                .then_some(None)
                .ok_or(Cant::Lossy)
        })
    }

    /// Change the lines and what they must read back as. Returns the item that must read as the first
    /// of its kind, if the change made one so.
    fn try_make(&mut self, change: &Send) -> Made<Option<usize>> {
        match change {
            Send::Set(field, value) => {
                self.set_single(*field, value.as_deref())?;
                Ok(None)
            }
            Send::AddItem {
                detail, primary, ..
            } => {
                let added = self.doc.add_item(detail)?;
                if let Some(title) = &added.spare {
                    // The lone title is the job's now, so no longer a field on its own.
                    let was_it = |d: &CardDetail| {
                        d.kind == "custom" && d.label == LONE_TITLE && d.value == *title
                    };
                    for item in &mut self.items {
                        if item.as_ref().is_some_and(was_it) {
                            *item = None;
                        }
                    }
                }
                self.unsaid.extend(added.unsaid);
                self.items.push(Some(added.said));
                let first = *primary && self.doc.put_first(added.line, &detail.kind).is_ok();
                Ok(first.then(|| self.items.len() - 1))
            }
            Send::RemoveItem {
                kind,
                google_key,
                nth,
            } => {
                let (item, slot) = self.find(kind, google_key, *nth)?;
                self.doc.remove_item(&slot, kind)?;
                self.taken.push((slot.line, slot.part));
                self.items[item] = None;
                Ok(None)
            }
            Send::EditItem {
                kind,
                google_key,
                nth,
                attrs,
                to,
                primary,
                ..
            } => {
                let (item, slot) = self.find(kind, google_key, *nth)?;
                let mut said = self.items[item].clone().ok_or(Cant::Lossy)?;
                let mut any = false;
                let mut first = false;
                let mut attrs: Vec<&String> = attrs.iter().collect();
                // An address's text is written first: it replaces the whole line, so the parts go on
                // after it, and where there are none it is all there is.
                if kind == "address" && attrs.iter().any(|a| *a == "value") {
                    attrs.sort_by_key(|a| *a != "value");
                    if address_parts(to).is_empty() {
                        attrs.retain(|a| !a.starts_with("parts."));
                    }
                }
                for attr in &attrs {
                    let attr = attr.as_str();
                    if attr == "primary" {
                        first = *primary && self.doc.put_first(slot.line, kind).is_ok();
                        any |= first;
                    } else if has_place(kind, attr) {
                        self.doc.set_attr(&slot, kind, attr, to)?;
                        say(&mut said, to, attr);
                        any = true;
                    }
                }
                // A link's label can be the network its address is on: with another address, the
                // label it keeps has to be written, if the line would now read as another.
                if kind == "web" && attrs.iter().any(|a| *a == "value") {
                    let read = self.doc.reads_as(&self.doc.get(slot.line)?);
                    let reads = read.details.first().map(|d| fold_key(&d.label));
                    if reads != Some(fold_key(&said.label)) {
                        self.doc.relabel(slot.line, kind, &word_for(kind, &said))?;
                    }
                }
                self.items[item] = Some(said);
                any.then_some(first.then_some(item)).ok_or(Cant::NoPlace)
            }
            // A star is PM's own, and a list is a card of its own at Apple.
            Send::AddLabel(_) | Send::RemoveLabel(_) => Err(Cant::NoPlace),
        }
    }

    fn set_single(&mut self, field: Single, value: Option<&str>) -> Made {
        let text = value.unwrap_or("");
        let part = match field {
            Single::BornOn => {
                self.doc.set_born(value)?;
                self.now.born_on = value.map(str::to_string);
                // The day takes the place of the text that wasn't one.
                for item in &mut self.items {
                    let written =
                        |d: &CardDetail| d.kind == "custom" && d.label == BIRTHDAY_AS_WRITTEN;
                    if item.as_ref().is_some_and(written) {
                        *item = None;
                    }
                }
                return Ok(());
            }
            Single::Notes => {
                self.doc.set_notes(text)?;
                self.now.notes = text.to_string();
                return Ok(());
            }
            Single::Starred => return Err(Cant::NoPlace),
            Single::FamilyName => 0,
            Single::GivenName => 1,
            Single::MiddleName => 2,
            Single::NamePrefix => 3,
            Single::NameSuffix => 4,
        };
        self.doc.set_name_part(part, text)?;
        *[
            &mut self.now.family_name,
            &mut self.now.given_name,
            &mut self.now.middle_name,
            &mut self.now.name_prefix,
            &mut self.now.name_suffix,
        ][part] = text.to_string();
        Ok(())
    }

    /// The item a change is about: the `nth` with this key among the fresh card's. Its place among the
    /// card's details, and its line.
    fn find(&self, kind: &str, key: &str, nth: usize) -> Made<(usize, Slot)> {
        let keyed = |d: &CardDetail| value_key(kind, &d.value, d.parts.as_ref()) == key;
        let mut items = (0..self.fresh_items.len())
            .filter(|&i| self.fresh_items[i].kind == kind && keyed(&self.fresh_items[i]));
        let item = items.nth(nth).ok_or(Cant::Lossy)?;
        let mut slots = self.fresh.slots(kind).into_iter().filter(|s| s.key == key);
        let Some(mut slot) = slots.nth(nth) else {
            // A detail the parser makes of something else (a title with no company, a day that isn't).
            return Err(Cant::NoPlace);
        };
        let line = self.fresh.get(slot.line)?;
        if !is_ours(&line.name) && self.fresh.social_key(&line).is_none() {
            return Err(Cant::NoPlace);
        }
        let before = |&&(line, part): &&(u32, usize)| line == slot.line && part < slot.part;
        slot.part -= self.taken.iter().filter(before).count();
        Ok((item, slot))
    }

    /// Whether `card` says exactly what this one must, and has the item `first` first of its kind.
    fn says(&self, card: &Card, first: Option<usize>) -> bool {
        let want = &self.now;
        let mut left: Vec<&CardDetail> = card.details.iter().collect();
        let every_item = self.items.iter().flatten().all(|d| {
            let at = left.iter().position(|x| same_item(x, d));
            at.map(|at| left.swap_remove(at)).is_some()
        });
        let first_is_first = first.is_none_or(|i| {
            let item = self.items[i].as_ref();
            item.is_some_and(|d| {
                let of_kind = card.details.iter().find(|x| x.kind == d.kind);
                of_kind.is_some_and(|x| same_item(x, d))
            })
        });
        Names::of(card) == Names::of(want)
            && !card.display_name.is_empty()
            && card.born_on == want.born_on
            && card.notes == want.notes
            && card.ident == want.ident
            && card.labels == want.labels
            && every_item
            && left.is_empty()
            && first_is_first
    }
}

/// Whether iCloud has a place for this attribute of an item: no job there has dates, and none of a
/// job, a nickname or a school has a label.
pub fn has_place(kind: &str, attr: &str) -> bool {
    match kind {
        "email" | "phone" | "web" | "date" | "relation" => matches!(attr, "value" | "label"),
        "address" => attr == "value" || attr == "label" || attr.starts_with("parts."),
        "work" => matches!(attr, "value" | "parts.title" | "parts.department"),
        "nickname" => attr == "value",
        _ => false,
    }
}

/// Whether iCloud could hold a detail at all: a kind it has a property for, a whole day, a job that
/// hasn't ended.
pub fn holds(d: &CardDetail) -> bool {
    match d.kind.as_str() {
        "date" => day_written(&d.value).is_some(),
        "work" => d.to_date.is_none(),
        kind => has_place(kind, "value"),
    }
}

/// Whether iCloud keeps which item of a kind comes first.
pub fn takes_order(kind: &str) -> bool {
    matches!(kind, "email" | "phone" | "address" | "web")
}

/// Copy one attribute of `to` onto what an item must say.
fn say(said: &mut CardDetail, to: &CardDetail, attr: &str) {
    if said.kind == "address" && attr == "value" {
        // One text in place of the parts; the parts that replace a text are copied one by one.
        said.parts = None;
        said.value = match address_parts(to).is_empty() {
            true => to.value.clone(),
            false => String::new(),
        };
    } else {
        copy_attr(said, to, attr);
    }
}

/// Whether two details say the same to iCloud.
fn same_item(a: &CardDetail, b: &CardDetail) -> bool {
    let said = |d: &CardDetail| {
        let mut d = d.clone();
        if d.kind == "web" && d.label.is_empty() {
            d.label = unlabelled_link(&d.value).to_string();
        }
        let mut attrs = attrs_for(&d.kind, &d, false);
        attrs.retain(|attr, text| {
            !text.is_empty()
                && !matches!(attr.as_str(), "from" | "to" | "current" | "primary")
                && !(d.kind == "work" && attr == "label")
        });
        attrs
    };
    a.kind == b.kind && said(a) == said(b)
}

// --- a new card --------------------------------------------------------------------------------------

/// The start of a new card: who it is, and nothing else yet. The id is the person's own, so PM finds
/// the card again by it.
pub fn blank_card(ident: &str, card: &Card) -> String {
    let names = Names::of(card);
    let full = names.full();
    let shown = if full.is_empty() {
        &card.display_name
    } else {
        &full
    };
    let parts: Vec<String> = names.0.iter().map(|n| esc(n)).collect();
    let works_there = |d: &CardDetail| d.kind == "work" && holds(d) && d.value == card.display_name;
    let company = full.is_empty() && card.details.iter().any(works_there);
    let mut out = String::new();
    for line in [
        "BEGIN:VCARD".to_string(),
        "VERSION:3.0".to_string(),
        format!("N:{}", parts.join(";")),
        format!("FN:{}", esc(shown)),
        // What Apple writes for a card that is a company's rather than someone's.
        (if company { "X-ABShowAs:COMPANY" } else { "" }).to_string(),
        format!("UID:{}", esc(ident)),
        "END:VCARD".to_string(),
    ] {
        if !line.is_empty() {
            push_folded(&mut out, &line, "\r\n");
        }
    }
    out
}

/// The parts of a detail PM never sends (a job's dates) taken off it, so what a card is asked to hold
/// is what it can.
pub fn as_apple_holds(d: &CardDetail) -> CardDetail {
    let mut d = d.clone();
    (d.from_date, d.is_current) = (None, true);
    if d.kind == "work" {
        d.label = String::new();
        let parts = d.parts.as_ref().and_then(Value::as_object);
        let kept = parts.into_iter().flatten();
        let kept: Map<String, Value> = kept
            .filter(|(k, _)| matches!(k.as_str(), "title" | "department"))
            .map(|(k, v)| (k.clone(), v.clone()))
            .collect();
        d.parts = (!kept.is_empty()).then_some(Value::Object(kept));
    }
    d
}

#[cfg(test)]
#[path = "patch_tests.rs"]
mod tests;
