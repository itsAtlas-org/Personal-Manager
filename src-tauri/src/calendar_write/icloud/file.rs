// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

//! An iCalendar file taken apart and put together again with every line in it, so that a change to one
//! property sends the rest back as it came: Apple keeps things in these files that PM doesn't read.

use crate::ics;

/// The longest line iCalendar allows, in bytes, before it is folded (RFC 5545 section 3.1).
const LINE: usize = 75;
/// How deep one component may sit in another. A calendar's go three deep (an alarm in an event).
const DEPTH: usize = 8;

/// `BEGIN:NAME` … `END:NAME` with what is between, in its order.
#[derive(Clone, PartialEq, Eq)]
pub struct Component {
    pub name: String,
    pub items: Vec<Item>,
}

#[derive(Clone, PartialEq, Eq)]
pub enum Item {
    /// One property, unfolded: `NAME;PARAM=value:value`.
    Line(String),
    Part(Component),
}

impl Component {
    pub fn new(name: &str) -> Component {
        Component {
            name: name.to_string(),
            items: Vec::new(),
        }
    }

    /// The one calendar `text` holds. `None` for anything else, a file cut short among them.
    pub fn read(text: &str) -> Option<Component> {
        let mut open: Vec<Component> = Vec::new();
        let mut whole: Option<Component> = None;
        for line in ics::unfold(text) {
            if line.trim().is_empty() {
                continue;
            }
            if whole.is_some() {
                return None;
            }
            if ics::is_prop(&line, "BEGIN") {
                if open.len() == DEPTH {
                    return None;
                }
                open.push(Component::new(line["BEGIN:".len()..].trim()));
            } else if ics::is_prop(&line, "END") {
                let done = open.pop()?;
                if !done.is(line["END:".len()..].trim()) {
                    return None;
                }
                match open.last_mut() {
                    Some(outer) => outer.items.push(Item::Part(done)),
                    None => whole = Some(done),
                }
            } else {
                open.last_mut()?.items.push(Item::Line(line));
            }
        }
        whole.filter(|c| c.is("VCALENDAR"))
    }

    pub fn write(&self) -> String {
        let mut out = String::new();
        self.write_to(&mut out);
        out
    }

    fn write_to(&self, out: &mut String) {
        fold(out, &format!("BEGIN:{}", self.name));
        for item in &self.items {
            match item {
                Item::Line(line) => fold(out, line),
                Item::Part(part) => part.write_to(out),
            }
        }
        fold(out, &format!("END:{}", self.name));
    }

    pub fn is(&self, name: &str) -> bool {
        self.name.eq_ignore_ascii_case(name)
    }

    /// Its own properties, those of the components inside it left out.
    pub fn lines(&self) -> Vec<String> {
        self.items
            .iter()
            .filter_map(|item| match item {
                Item::Line(line) => Some(line.clone()),
                Item::Part(_) => None,
            })
            .collect()
    }

    pub fn parts<'a>(&'a self, name: &'a str) -> impl Iterator<Item = &'a Component> {
        self.items.iter().filter_map(move |item| match item {
            Item::Part(part) if part.is(name) => Some(part),
            _ => None,
        })
    }

    pub fn has(&self, name: &str) -> bool {
        self.items
            .iter()
            .any(|item| matches!(item, Item::Line(line) if ics::is_prop(line, name)))
    }

    /// Put `line` where the property `name` stands now (each one of them), or after the others. `None`
    /// takes it out.
    pub fn set(&mut self, name: &str, line: Option<String>) {
        let is_it = |item: &Item| matches!(item, Item::Line(l) if ics::is_prop(l, name));
        let at = self
            .items
            .iter()
            .position(is_it)
            .unwrap_or_else(|| self.after_lines());
        self.items.retain(|item| !is_it(item));
        if let Some(line) = line {
            self.items.insert(at, Item::Line(line));
        }
    }

    /// One more property, after the others and before the components.
    pub fn add(&mut self, line: String) {
        let at = self.after_lines();
        self.items.insert(at, Item::Line(line));
    }

    fn after_lines(&self) -> usize {
        self.items
            .iter()
            .rposition(|item| matches!(item, Item::Line(_)))
            .map_or(0, |last| last + 1)
    }
}

/// `line` with its end, broken where it is too long and never inside a character.
fn fold(out: &mut String, line: &str) {
    let mut room = LINE;
    for c in line.chars() {
        if c.len_utf8() > room {
            out.push_str("\r\n ");
            room = LINE - 1;
        }
        room -= c.len_utf8();
        out.push(c);
    }
    out.push_str("\r\n");
}

/// Words as a property's value ([`ics::unescape`] back).
pub fn escape(words: &str) -> String {
    let mut out = String::with_capacity(words.len());
    for c in words.replace("\r\n", "\n").chars() {
        match c {
            '\\' => out.push_str("\\\\"),
            ';' => out.push_str("\\;"),
            ',' => out.push_str("\\,"),
            '\n' | '\r' => out.push_str("\\n"),
            // iCalendar has no other control characters in a value.
            c if c.is_control() && c != '\t' => {}
            c => out.push(c),
        }
    }
    out
}

#[cfg(test)]
mod tests {
    use super::*;

    const FILE: &str = "BEGIN:VCALENDAR\r\nVERSION:2.0\r\nBEGIN:VEVENT\r\nUID:a\r\n\
                        X-APPLE-ODD;P=\"a:b\":kept\r\nBEGIN:VALARM\r\nTRIGGER:-PT5M\r\nEND:VALARM\r\n\
                        SUMMARY:One\r\nEND:VEVENT\r\nEND:VCALENDAR\r\n";

    #[test]
    fn a_file_goes_back_as_it_came() {
        assert_eq!(Component::read(FILE).unwrap().write(), FILE);
        // Line ends alone, and a line folded elsewhere, are the same file.
        let other = FILE.replace("\r\n", "\n").replace("kept", "ke\n pt");
        assert_eq!(Component::read(&other).unwrap().write(), FILE);
    }

    #[test]
    fn a_long_line_is_folded_between_characters_and_reads_back() {
        let words = "é, — ".repeat(60);
        let mut event = Component::new("VCALENDAR");
        event.add(format!("SUMMARY:{}", escape(&words)));
        let text = event.write();
        assert!(text.split("\r\n").all(|l| l.len() <= LINE), "{text}");
        let back = Component::read(&text).unwrap();
        assert_eq!(back.write(), text);
        let lines = back.lines();
        assert_eq!(ics::find(&lines, "SUMMARY").map(ics::unescape), Some(words));
    }

    #[test]
    fn a_file_cut_short_or_mixed_up_is_no_calendar() {
        for bad in [
            "",
            "BEGIN:VCALENDAR\r\nBEGIN:VEVENT\r\nEND:VEVENT\r\n",
            "BEGIN:VCALENDAR\r\nBEGIN:VEVENT\r\nEND:VCALENDAR\r\nEND:VEVENT\r\n",
            "BEGIN:VEVENT\r\nEND:VEVENT\r\n",
            "BEGIN:VCALENDAR\r\nEND:VCALENDAR\r\nBEGIN:VCALENDAR\r\nEND:VCALENDAR\r\n",
            "UID:a\r\nBEGIN:VCALENDAR\r\nEND:VCALENDAR\r\n",
        ] {
            assert!(Component::read(bad).is_none(), "{bad:?}");
        }
        let deep = "BEGIN:VCALENDAR\r\n".repeat(20) + &"END:VCALENDAR\r\n".repeat(20);
        assert!(Component::read(&deep).is_none());
    }

    #[test]
    fn a_property_is_changed_in_its_place_and_an_alarms_is_left_alone() {
        let file = Component::read(FILE).unwrap();
        let mut event = file.parts("VEVENT").next().unwrap().clone();
        event.set("SUMMARY", Some("SUMMARY:Two".into()));
        event.set("TRIGGER", None);
        event.set("LOCATION", Some("LOCATION:Here".into()));
        event.set("UID", None);
        assert_eq!(
            event.write(),
            "BEGIN:VEVENT\r\nX-APPLE-ODD;P=\"a:b\":kept\r\nBEGIN:VALARM\r\nTRIGGER:-PT5M\r\n\
             END:VALARM\r\nSUMMARY:Two\r\nLOCATION:Here\r\nEND:VEVENT\r\n"
        );
    }

    #[test]
    fn words_keep_their_marks_through_a_file() {
        let words = "a\\n; b, \"c\"\nd\te";
        assert_eq!(ics::unescape(&escape(words)), words);
        assert_eq!(escape("a\r\nb\u{0}\u{7}"), "a\\nb");
    }
}
