// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

//! Notion's formatted text as one piece of Markdown that says the same to PM's reader and editor.
//!
//! Notion marks runs of text, and runs may begin and end anywhere: in the middle of a word, on a space, one
//! across the other. Markdown's marks may not. So the text is taken apart into characters that each know
//! their formatting, marks are moved off the spaces at their ends, and what is written is nested properly,
//! the mark that lasts longest outside. Where a letter beside a mark would still keep it from working, that
//! letter is written as an entity, as PM's editor does it (`src/lib/docEditor/inline.ts`).
//!
//! The words are somebody's text: whatever in them looks like Markdown is escaped, and only web and mail
//! addresses become links. Nothing in here is an instruction to PM.

use super::html::is_web;
use super::markdown::{placed, Around, Missed};
use super::page::Run;

/// Where the text stands, which decides what has to be escaped in it.
#[derive(Clone, Copy, Default)]
pub(super) struct Stands<'a> {
    /// A cell of a table: one line, and a bar is escaped.
    pub cell: bool,
    /// A heading: one line.
    pub heading: bool,
    /// Bold as a whole, for the first column of a table that has a header there.
    pub bold: bool,
    /// The colour of the whole block, for the runs that have none.
    pub colour: Option<&'a str>,
}

#[derive(Clone, Default, PartialEq, Eq, Debug)]
struct Style {
    link: Option<String>,
    under: bool,
    behind: Option<&'static str>,
    colour: Option<&'static str>,
    strike: bool,
    bold: bool,
    italic: bool,
    code: bool,
}

#[derive(Clone, PartialEq, Eq, Debug)]
enum Mark {
    Link(String),
    Under,
    Behind(&'static str),
    Colour(&'static str),
    Strike,
    Bold,
    Italic,
}

impl Mark {
    fn open(&self) -> String {
        match self {
            Mark::Link(_) => "[".into(),
            Mark::Under => "<u>".into(),
            Mark::Behind(hex) => format!("<mark style=\"background-color:{hex}\">"),
            Mark::Colour(hex) => format!("<span style=\"color:{hex}\">"),
            Mark::Strike => "~~".into(),
            Mark::Bold => "**".into(),
            Mark::Italic => "*".into(),
        }
    }

    fn close(&self) -> String {
        match self {
            Mark::Link(to) => format!("]({to})"),
            Mark::Under => "</u>".into(),
            Mark::Behind(_) => "</mark>".into(),
            Mark::Colour(_) => "</span>".into(),
            other => other.open(),
        }
    }

    /// The character a delimiter is made of, for the three that only work beside the right neighbours.
    fn delimiter(&self) -> Option<char> {
        match self {
            Mark::Strike => Some('~'),
            Mark::Bold | Mark::Italic => Some('*'),
            _ => None,
        }
    }
}

impl Style {
    /// Outermost first. Code isn't among them: it is always the innermost.
    fn marks(&self) -> Vec<Mark> {
        let mut all = Vec::new();
        all.extend(self.link.clone().map(Mark::Link));
        all.extend(self.under.then_some(Mark::Under));
        all.extend(self.behind.map(Mark::Behind));
        all.extend(self.colour.map(Mark::Colour));
        all.extend(self.strike.then_some(Mark::Strike));
        all.extend(self.bold.then_some(Mark::Bold));
        all.extend(self.italic.then_some(Mark::Italic));
        all
    }

    fn has(&self, mark: &Mark) -> bool {
        match mark {
            Mark::Link(to) => self.link.as_ref() == Some(to),
            Mark::Under => self.under,
            Mark::Behind(hex) => self.behind == Some(hex),
            Mark::Colour(hex) => self.colour == Some(hex),
            Mark::Strike => self.strike,
            Mark::Bold => self.bold,
            Mark::Italic => self.italic,
        }
    }

    fn take_off(&mut self, mark: &Mark) {
        match mark {
            Mark::Link(_) => self.link = None,
            Mark::Under => self.under = false,
            Mark::Behind(_) => self.behind = None,
            Mark::Colour(_) => self.colour = None,
            Mark::Strike => self.strike = false,
            Mark::Bold => self.bold = false,
            Mark::Italic => self.italic = false,
        }
    }
}

type Glyph = (char, Style);

/// Notion's colours, in the ones PM's editor offers (`src/lib/textColour.ts`): of the words, and behind them.
fn colour_of(name: &str) -> (Option<&'static str>, Option<&'static str>) {
    let words = match name {
        "gray" => "#5f6368",
        "brown" => "#8d5b3e",
        "orange" => "#c26401",
        "yellow" => "#947600",
        "green" => "#188038",
        "blue" => "#1967d2",
        "purple" => "#8430ce",
        "pink" => "#b80672",
        "red" => "#c5221f",
        _ => "",
    };
    let behind = match name.strip_suffix("_background").unwrap_or_default() {
        "gray" => "#dadce0",
        "brown" => "#e3d0c4",
        "orange" => "#fdc69c",
        "yellow" => "#fff176",
        "green" => "#a8dab5",
        "blue" => "#aecbfa",
        "purple" => "#d7aefb",
        "pink" => "#fba9d6",
        "red" => "#f6aea9",
        _ => "",
    };
    let some = |hex: &'static str| (!hex.is_empty()).then_some(hex);
    (some(words), some(behind))
}

/// An address PM makes a link of, written so that it can stand between brackets. Anything but a web page or
/// a mail address is none.
pub(super) fn address(raw: &str) -> Option<String> {
    let url = reqwest::Url::parse(raw.trim()).ok()?;
    if !matches!(url.scheme(), "http" | "https" | "mailto") {
        return None;
    }
    let mut out = String::with_capacity(raw.len());
    for c in url.as_str().chars() {
        match c {
            '(' | ')' | '<' | '>' | '[' | ']' | '|' | '\\' | '`' | '*' | '"' | '\'' => {
                out.push_str(&format!("%{:02X}", c as u32));
            }
            c if c.is_whitespace() || c.is_control() => {}
            c => out.push(c),
        }
    }
    Some(out)
}

/// The words of a run of text without any formatting, on one line: for a title, and for a picture's words.
pub(super) fn plain(runs: &[Run]) -> String {
    one_line(&runs.iter().map(|run| run.text.as_str()).collect::<String>())
}

pub(super) fn one_line(text: &str) -> String {
    text.split(|c: char| c.is_whitespace() || c.is_control())
        .filter(|word| !word.is_empty())
        .collect::<Vec<_>>()
        .join(" ")
}

pub(super) fn inline(
    runs: &[Run],
    stands: Stands,
    around: &mut dyn Around,
    missed: &mut Missed,
) -> String {
    let mut out = String::new();
    // A file is written as Markdown of its own, between the texts round it.
    for part in runs.chunk_by(|a, b| !a.file && !b.file) {
        let text = match part {
            [run] if run.file => {
                let at = run.link.as_deref().unwrap_or_default();
                placed(around, missed, at, None, "", stands)
            }
            runs => {
                let mut glyphs = Vec::new();
                for run in runs {
                    take(run, stands, around, &mut glyphs);
                }
                let space = |c: Option<&Glyph>| c.is_some_and(|g| g.0 == ' ');
                let (before, behind) = (space(glyphs.first()), space(glyphs.last()));
                let text = write(glyphs, stands);
                if before && !out.is_empty() {
                    out.push(' ');
                }
                out.push_str(&text);
                if behind && !text.is_empty() {
                    out.push(' ');
                }
                continue;
            }
        };
        out.push_str(&text);
    }
    out.trim_end_matches(' ').to_string()
}

/// A text of PM's own, or a plain value, escaped for where it stands.
pub(super) fn words(text: &str, stands: Stands) -> String {
    let style = Style {
        bold: stands.bold,
        ..Style::default()
    };
    write(text.chars().map(|c| (c, style.clone())).collect(), stands)
}

/// A link that PM writes itself.
pub(super) fn link(text: &str, to: &str, stands: Stands) -> String {
    let style = Style {
        link: Some(to.to_string()),
        ..Style::default()
    };
    write(text.chars().map(|c| (c, style.clone())).collect(), stands)
}

fn take(run: &Run, stands: Stands, around: &mut dyn Around, out: &mut Vec<Glyph>) {
    let (colour, behind) = match colour_of(run.colour.as_deref().unwrap_or_default()) {
        (None, None) => colour_of(stands.colour.unwrap_or_default()),
        own => own,
    };
    let mut style = Style {
        link: None,
        under: run.under,
        behind,
        colour,
        strike: run.strike,
        bold: run.bold || stands.bold,
        italic: run.italic,
        code: run.code,
    };
    let mut text = run.text.clone();
    if let Some(to) = &run.link {
        style.link = match around.page(to) {
            Some(page) => {
                if text.trim().is_empty() {
                    text = page.title;
                }
                Some(page.address)
            }
            None if is_web(to) => address(to),
            None => None,
        };
        if text.trim().is_empty() && style.link.is_some() {
            text.clone_from(to);
        }
    }
    out.extend(text.chars().map(|c| (c, style.clone())));
}

// --- writing ------------------------------------------------------------------------------------------

/// How Markdown sees a character beside a delimiter: space, punctuation, or part of a word.
#[derive(Clone, Copy, PartialEq, Eq)]
enum Kind {
    Space,
    Sign,
    Word,
}

fn kind(c: Option<char>) -> Kind {
    match c {
        None => Kind::Space,
        Some(c) if c.is_whitespace() => Kind::Space,
        Some(c) if c.is_alphanumeric() => Kind::Word,
        // Marks that sit on a letter, and the letters of scripts that Rust doesn't count as such: to take
        // one for a sign only writes an entity too many.
        Some(_) => Kind::Sign,
    }
}

enum Token {
    /// What a character, or a whole piece of code, is written as. The character itself, where it is one.
    Said(String, Option<char>),
    Open(Mark),
    Close(Mark),
}

fn write(glyphs: Vec<Glyph>, stands: Stands) -> String {
    let mut glyphs = tidy(glyphs, stands);
    take_off_spaces(&mut glyphs);
    // More than three asterisks between two words, some closing and some opening, can't be told apart. Then
    // the slant goes, and the words and their weight stay.
    for _ in 0..glyphs.len() {
        let Some(at) = crowded(&glyphs) else { break };
        let same = glyphs[at].1.clone();
        for g in glyphs[at..].iter_mut().take_while(|g| g.1 == same) {
            g.1.italic = false;
        }
        take_off_spaces(&mut glyphs);
    }
    join(&tokens(&glyphs, stands))
}

/// Without control characters, and without space at the ends of a line.
fn tidy(glyphs: Vec<Glyph>, stands: Stands) -> Vec<Glyph> {
    let mut out: Vec<Glyph> = Vec::with_capacity(glyphs.len());
    for (c, mut style) in glyphs {
        let one_line = stands.cell || stands.heading || style.code;
        let c = match c {
            '\n' | '\u{2028}' | '\u{2029}' | '\r' | '\u{b}' if !one_line => '\n',
            '\n' | '\u{2028}' | '\u{2029}' | '\r' | '\u{b}' | '\t' => ' ',
            c if c.is_control() => continue,
            c => c,
        };
        if c == '\n' {
            while out.last().is_some_and(|g| g.0 == ' ') {
                out.pop();
            }
            style.code = false;
        }
        let starts = out.last().is_none_or(|g| g.0 == '\n');
        if starts && (c == ' ' || (c == '\n' && out.is_empty())) {
            continue;
        }
        out.push((c, style));
    }
    while out.last().is_some_and(|g| g.0.is_whitespace()) {
        out.pop();
    }
    out
}

/// Take the marks that can't stand beside a space off the spaces at their ends.
fn take_off_ends(glyphs: &mut [Glyph]) {
    type Field = (fn(&Style) -> bool, fn(&mut Style));
    let fields: [Field; 5] = [
        (|s| s.bold, |s| s.bold = false),
        (|s| s.italic, |s| s.italic = false),
        (|s| s.strike, |s| s.strike = false),
        (|s| s.link.is_some(), |s| s.link = None),
        (|s| s.code, |s| s.code = false),
    ];
    for (has, off) in fields {
        let mut i = 0;
        while i < glyphs.len() {
            if !has(&glyphs[i].1) {
                i += 1;
                continue;
            }
            let from = i;
            // Two links side by side are two, whatever else is the same.
            let link = glyphs[from].1.link.clone();
            while i < glyphs.len() && has(&glyphs[i].1) && glyphs[i].1.link == link {
                i += 1;
            }
            let run = &mut glyphs[from..i];
            let blank = |g: &&mut Glyph| g.0.is_whitespace();
            run.iter_mut().take_while(blank).for_each(|g| off(&mut g.1));
            run.iter_mut()
                .rev()
                .take_while(blank)
                .for_each(|g| off(&mut g.1));
        }
    }
}

/// The same, and off the spaces where a mark is closed and opened again, because one round it ends there.
fn take_off_spaces(glyphs: &mut [Glyph]) {
    take_off_ends(glyphs);
    loop {
        let mut off: Vec<(usize, Mark)> = Vec::new();
        let mut open = Vec::new();
        let blank = |at: &usize| glyphs.get(*at).is_some_and(|g| g.0.is_whitespace());
        for at in 0..=glyphs.len() {
            let (closed, opened) = change(glyphs, at, &mut open);
            for mark in opened.iter().filter(|m| m.delimiter().is_some()) {
                off.extend((at..).take_while(blank).map(|i| (i, mark.clone())));
            }
            for mark in closed.iter().filter(|m| m.delimiter().is_some()) {
                off.extend((0..at).rev().take_while(blank).map(|i| (i, mark.clone())));
            }
        }
        if off.is_empty() {
            return;
        }
        for (i, mark) in off {
            glyphs[i].1.take_off(&mark);
        }
    }
}

/// How many characters from `at` on have this mark.
fn lasts(glyphs: &[Glyph], at: usize, mark: &Mark) -> usize {
    glyphs[at..].iter().take_while(|g| g.1.has(mark)).count()
}

/// What closes and what opens in front of the character at `at`, with what is open now.
fn change(glyphs: &[Glyph], at: usize, open: &mut Vec<Mark>) -> (Vec<Mark>, Vec<Mark>) {
    let style = glyphs.get(at).map(|g| &g.1);
    let keep = open
        .iter()
        .take_while(|mark| style.is_some_and(|s| s.has(mark)))
        .count();
    let mut closed = open.split_off(keep);
    closed.reverse();
    let mut opened: Vec<Mark> = style
        .map(Style::marks)
        .unwrap_or_default()
        .into_iter()
        .filter(|mark| !open.contains(mark))
        .collect();
    // What lasts longest goes outside, so that what ends first can be closed by itself.
    opened.sort_by_key(|mark| std::cmp::Reverse(lasts(glyphs, at, mark)));
    open.extend(opened.iter().cloned());
    (closed, opened)
}

/// Where asterisks that close meet asterisks that open, and together are more than can be told apart.
fn crowded(glyphs: &[Glyph]) -> Option<usize> {
    let stars = |marks: &[Mark]| -> usize {
        marks
            .iter()
            .filter(|mark| mark.delimiter() == Some('*'))
            .map(|mark| mark.open().len())
            .sum()
    };
    let mut open = Vec::new();
    (0..glyphs.len()).find(|&at| {
        let (closed, opened) = change(glyphs, at, &mut open);
        let (close, start) = (stars(&closed), stars(&opened));
        close > 0 && start > 0 && close + start > 3 && glyphs[at].1.italic
    })
}

fn tokens(glyphs: &[Glyph], stands: Stands) -> Vec<Token> {
    let mut out = Vec::new();
    let mut open: Vec<Mark> = Vec::new();
    let mut at = 0;
    while at <= glyphs.len() {
        let (closed, opened) = change(glyphs, at, &mut open);
        out.extend(closed.into_iter().map(Token::Close));
        out.extend(opened.into_iter().map(Token::Open));
        let Some((c, style)) = glyphs.get(at) else {
            break;
        };
        if style.code {
            let len = glyphs[at..].iter().take_while(|g| g.1 == *style).count();
            let code: String = glyphs[at..at + len].iter().map(|g| g.0).collect();
            out.push(Token::Said(coded(&code, stands), None));
            at += len;
            continue;
        }
        out.push(Token::Said(escaped(glyphs, at, stands), Some(*c)));
        at += 1;
    }
    out
}

fn longest_ticks(text: &str, tick: char) -> usize {
    text.split(|c| c != tick)
        .map(|run| run.chars().count())
        .max()
        .unwrap_or(0)
}

/// Code between ticks, more of them than stand anywhere inside.
fn coded(code: &str, stands: Stands) -> String {
    let ticks = "`".repeat(longest_ticks(code, '`') + 1);
    let pad = if code.starts_with('`') || code.ends_with('`') {
        " "
    } else {
        ""
    };
    let code = if stands.cell {
        code.replace('|', "\\|")
    } else {
        code.to_string()
    };
    format!("{ticks}{pad}{code}{pad}{ticks}")
}

/// A fence for a block of code, longer than any inside it.
pub(super) fn fence(code: &str) -> String {
    "`".repeat(longest_ticks(code, '`').max(2) + 1)
}

/// The character at `at`, written so that Markdown takes it for no more than itself.
fn escaped(glyphs: &[Glyph], at: usize, stands: Stands) -> String {
    if swallows(glyphs, at, stands) {
        return format!("&#{};", glyphs[at].0 as u32);
    }
    backslashed(glyphs, at, stands)
}

fn backslashed(glyphs: &[Glyph], at: usize, stands: Stands) -> String {
    let (c, style) = &glyphs[at];
    let prev = at.checked_sub(1).map(|i| glyphs[i].0);
    let next = glyphs.get(at + 1).map(|g| g.0);
    let after = |n: usize| glyphs[at + 1..].iter().take(n).map(|g| g.0);
    let starts = prev.is_none_or(|p| p == '\n');
    let in_link = style.link.is_some();
    // A mark begins or ends this near. The character beside a mark may be written as an entity ([`join`]), which
    // is a sign to what stands behind it.
    let plain = Style::default();
    let edge = |far: usize| {
        [at.checked_sub(far), Some(at + far)]
            .map(|i| i.and_then(|i| glyphs.get(i)).map_or(&plain, |g| &g.1))
            .iter()
            .any(|there| *there != style)
    };
    let on_its_own = next.is_none_or(char::is_whitespace);
    let means_more = match c {
        '\n' => return "\\\n".into(),
        '\\' | '`' | '~' => true,
        // A new line has a backslash in front of it, which is no space.
        '*' => {
            let alone = on_its_own && next != Some('\n') && prev.is_none_or(char::is_whitespace);
            starts || edge(1) || !alone
        }
        '_' => {
            edge(1)
                || edge(2)
                || !(prev.is_some_and(char::is_alphanumeric)
                    && next.is_some_and(char::is_alphanumeric))
        }
        '[' => {
            in_link || starts || next == Some('^') || {
                // Only before something that could be an address or a name.
                let mut rest = after(400).skip_while(|c| *c != ']').skip(1);
                matches!(rest.next(), Some('(' | '[' | ':'))
            }
        }
        ']' => in_link,
        '<' => next.is_some_and(|n| n.is_alphabetic() || matches!(n, '/' | '!' | '?')),
        '&' => {
            next.is_some_and(|n| n == '#' || n.is_ascii_alphabetic())
                && after(33)
                    .skip(1)
                    .find(|c| !c.is_ascii_alphanumeric())
                    .is_some_and(|c| c == ';')
        }
        '!' => {
            next == Some('[')
                || glyphs
                    .get(at + 1)
                    .is_some_and(|g| g.1.link.is_some() && g.1.link != style.link)
        }
        '|' => stands.cell || starts,
        '#' => (starts && next.is_none_or(|n| n == '#' || n.is_whitespace())) || stands.heading,
        '>' => starts,
        '-' | '+' | '=' | ':' => {
            starts && next.is_none_or(|n| n.is_whitespace() || matches!(n, '-' | '=' | '|'))
        }
        '.' | ')' if on_its_own => {
            let digits = glyphs[..at]
                .iter()
                .rev()
                .take_while(|g| g.0.is_ascii_digit())
                .count();
            let from = at - digits;
            (1..=9).contains(&digits) && (from == 0 || glyphs[from - 1].0 == '\n')
        }
        _ => false,
    };
    if means_more {
        format!("\\{c}")
    } else {
        c.to_string()
    }
}

/// Whether the `:` or `.` at `at` begins a bare address that has more than plain letters in it or right behind
/// it. Markdown makes a link of a bare address and takes everything up to the next space for a part of it, a
/// backslash and an asterisk among them. With an entity in front it only looks once those are read.
fn swallows(glyphs: &[Glyph], at: usize, stands: Stands) -> bool {
    let before = |word: &str| {
        let n = word.len();
        at >= n
            && glyphs[at - n..at]
                .iter()
                .map(|g| g.0.to_ascii_lowercase())
                .eq(word.chars())
    };
    let begins = match glyphs[at].0 {
        ':' => {
            (before("http") || before("https"))
                && glyphs[at + 1..]
                    .iter()
                    .take(2)
                    .filter(|g| g.0 == '/')
                    .count()
                    == 2
        }
        '.' => before("www"),
        _ => false,
    };
    if !begins {
        return false;
    }
    let style = &glyphs[at].1;
    if style.link.is_some() {
        return false;
    }
    // Any mark round it ends somewhere behind it.
    *style != Style::default()
        || glyphs[at + 1..]
            .iter()
            .enumerate()
            .take(LONGEST_ADDRESS)
            .take_while(|(_, g)| g.0 == '\n' || !g.0.is_whitespace())
            .any(|(i, g)| {
                g.0 == '\n'
                    || g.1 != *style
                    || backslashed(glyphs, at + 1 + i, stands).len() != g.0.len_utf8()
            })
}

/// How far a bare address is looked through.
const LONGEST_ADDRESS: usize = 2000;

fn join(all: &[Token]) -> String {
    // The characters that have to be written as entities.
    let mut named = std::collections::HashSet::new();
    let delimiter = |i: usize| match all.get(i) {
        Some(Token::Open(mark) | Token::Close(mark)) => mark.delimiter(),
        _ => None,
    };
    let text = |i: usize| match &all[i] {
        Token::Said(text, _) => text.clone(),
        Token::Open(mark) => mark.open(),
        Token::Close(mark) => mark.close(),
    };
    let (mut i, mut had) = (0, 0);
    loop {
        if i >= all.len() {
            // One that became an entity is a sign to the delimiters on its other side too.
            if named.len() == had {
                break;
            }
            had = named.len();
            i = 0;
        }
        let Some(c) = delimiter(i) else {
            i += 1;
            continue;
        };
        let from = i;
        while delimiter(i) == Some(c) {
            i += 1;
        }
        let opens = all[from..i].iter().any(|t| matches!(t, Token::Open(_)));
        let closes = all[from..i].iter().any(|t| matches!(t, Token::Close(_)));
        let before = from.checked_sub(1);
        let behind = (i < all.len()).then_some(i);
        let (inner, outer) = if opens {
            (behind, before)
        } else {
            (before, behind)
        };
        let seen = |at: Option<usize>, last: bool| {
            let Some(at) = at else { return Kind::Space };
            if named.contains(&at) {
                return Kind::Sign;
            }
            let text = text(at);
            kind(if last {
                text.chars().last()
            } else {
                text.chars().next()
            })
        };
        if opens && closes {
            // Such a run does both only between two of a kind.
            match (seen(before, true), seen(behind, false)) {
                (Kind::Word, Kind::Sign) => named.extend(before),
                (Kind::Sign, Kind::Word) => named.extend(behind),
                _ => {}
            }
            continue;
        }
        if seen(inner, closes) != Kind::Word && seen(outer, opens) == Kind::Word {
            named.extend(outer);
        }
    }
    let mut out = String::new();
    for (i, token) in all.iter().enumerate() {
        match token {
            Token::Said(_, Some(c)) if named.contains(&i) => {
                out.push_str(&format!("&#{};", *c as u32));
            }
            _ => out.push_str(&text(i)),
        }
    }
    out
}

#[cfg(test)]
#[path = "inline_tests.rs"]
mod tests;
