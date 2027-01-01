// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

//! A chat that somebody exported by hand from WhatsApp (Export chat), read on this computer. There is no other
//! way: WhatsApp offers an app like PM neither a sign-in nor a sync.
//!
//! The file is a text, alone or in a zip with the pictures, and WhatsApp says nowhere what it looks like. What
//! is known comes from other people's readers:
//!
//! - **An iPhone** writes `[31/01/2026, 10:15:32] Ada: hello`, **Android** `31/01/2026, 10:15 - Ada: hello`. The
//!   date and the clock are the phone's own (`1/31/26, 10:15 PM`, `31.01.26`, `2026/1/31 下午10:15`), so nothing
//!   in a line says whether the day or the month comes first. [`orders`] works it out from the whole file.
//! - A line without a date belongs to the message before it.
//! - WhatsApp writes lines of its own, in the phone's language. Android's have no sender. An iPhone's have one
//!   and start with an invisible mark (U+200E), as do the words in place of a picture.
//! - There are no ids, Android has no seconds, and two "ok" in one minute are both real. So where an earlier
//!   export ends in a later one is found by a run of messages in order ([`place`]), never by comparing single ones.
//!
//! Nothing here is written anywhere: `crate::held_export` keeps the chats in memory until the person has chosen.
//! They are other people's words, so no type here has a `Debug` that shows them, and no name, number, message or
//! path is ever put in an error or a log.

use std::io::Read;
use std::path::{Path, PathBuf};
use std::sync::LazyLock;

use chrono::{DateTime, NaiveDate, NaiveDateTime};
use regex::{Captures, Regex};
use serde::{Deserialize, Serialize};

use crate::app_language::{say, say_with};
use crate::chat_documents::{one_line, Said};
use crate::error::{Error, Result};
use crate::ingest::hex_digest;

/// WhatsApp stops at 40,000 messages, so a chat's text is never near this.
const FILE_MOST: u64 = 128 * 1024 * 1024;
/// A sender's name is shorter. A line of WhatsApp's own can have a colon too.
const NAME_MOST: usize = 100;
/// How many of a chat's last messages are remembered, to find them in a later export.
const TAIL: usize = 40;
/// The most messages of a later export that are compared with them.
const WINDOW: usize = 4000;
/// The invisible mark an iPhone puts in front of what WhatsApp wrote itself.
const MARK: char = '\u{200e}';

const NOT_THERE: &str =
    "PM found no WhatsApp chat in that file. In WhatsApp, open the chat, choose Export chat, and \
     choose the file it makes here.";
const BROKEN: &str = "That zip file is damaged or wasn't copied completely. Export the chat again.";
const TOO_LARGE: &str = "That chat is too large for PM to read.";

fn refuse(words: &str) -> Error {
    Error::Other(words.into())
}

/// Which number of a date is which.
#[derive(Clone, Copy, PartialEq, Eq, Debug, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum Order {
    DayFirst,
    MonthFirst,
    YearFirst,
}

/// A date and a time as the phone wrote them.
#[derive(Clone, Copy, PartialEq, Eq)]
struct Written {
    numbers: [u16; 3],
    hour: u32,
    minute: u32,
}

impl Written {
    fn day(&self, order: Order) -> Option<NaiveDate> {
        let [a, b, c] = self.numbers;
        let (year, month, day) = match order {
            Order::DayFirst => (c, b, a),
            Order::MonthFirst => (c, a, b),
            Order::YearFirst => (a, b, c),
        };
        let year = if year < 100 { year + 2000 } else { year };
        // WhatsApp is from 2009. A day or a month read as the year isn't one.
        if !(2009..2100).contains(&year) {
            return None;
        }
        NaiveDate::from_ymd_opt(year.into(), month.into(), day.into())
    }

    fn at(&self, order: Order) -> NaiveDateTime {
        // Every order a chat offers fits all its dates.
        self.day(order)
            .and_then(|day| day.and_hms_opt(self.hour, self.minute, 0))
            .unwrap_or_default()
    }
}

/// One message.
#[derive(Clone)]
pub struct Message {
    written: Written,
    /// Whose it is: a place in [`Chat::names`].
    from: usize,
    /// What was typed, and the file's name or WhatsApp's own words in brackets for a picture.
    words: String,
    /// It has a picture, a voice message or another file.
    media: bool,
    /// What it is recognised by in a later export.
    hash: String,
}

/// One exported chat, in the file's order.
#[derive(Clone)]
pub struct Chat {
    /// Who it is with, or what the group is called.
    pub name: String,
    /// Everybody who wrote something, as the phone calls them: a name, or a number it has no name for.
    pub names: Vec<String>,
    pub messages: Vec<Message>,
    /// How its dates can be read: one way, or two when nothing in the file settles it.
    pub orders: Vec<Order>,
}

/// What the chosen files hold.
pub struct Export {
    pub chats: Vec<Chat>,
    /// How many of them had no chat in them.
    pub others: usize,
}

// --- the files ------------------------------------------------------------------------------------------

/// Read the files the person chose, each one chat. `today` rules out a reading that lies in the future.
pub fn read(paths: &[PathBuf], today: NaiveDate) -> Result<Export> {
    let mut export = Export {
        chats: Vec::new(),
        others: 0,
    };
    for path in paths {
        let stem = path
            .file_stem()
            .and_then(|s| s.to_str())
            .unwrap_or_default();
        match text_of(path)?.and_then(|(name, text)| {
            // In an iPhone's zip the text is always `_chat.txt`: the zip has the name.
            parse(
                &text,
                if name.starts_with('_') { stem } else { &name },
                today,
            )
        }) {
            Some(chat) => export.chats.push(chat),
            None => export.others += 1,
        }
    }
    if export.chats.is_empty() {
        return Err(refuse(NOT_THERE));
    }
    Ok(export)
}

/// The chat's text and the name of its file, without the ending.
fn text_of(path: &Path) -> Result<Option<(String, String)>> {
    let cannot = || refuse("PM couldn't open that file.");
    let file = std::fs::File::open(path).map_err(|_| cannot())?;
    let ending = |name: &str, e: &str| name.to_lowercase().ends_with(e);
    let full = path
        .file_name()
        .and_then(|n| n.to_str())
        .unwrap_or_default();
    if !ending(full, ".zip") {
        return Ok(Some((stem_of(full), text(file)?)));
    }
    let mut zip =
        zip::ZipArchive::new(std::io::BufReader::new(file)).map_err(|_| refuse(BROKEN))?;
    // A text somebody sent is in the zip too. The chat's own is called `_chat.txt`, or has WhatsApp in its name.
    let mut texts: Vec<(u8, usize, String)> = (0..zip.len())
        .filter_map(|n| {
            let name = zip.name_for_index(n)?.ok()?;
            let last = name.rsplit(['/', '\\']).next()?.to_string();
            let rank = match () {
                () if !ending(&last, ".txt") => return None,
                () if last.eq_ignore_ascii_case("_chat.txt") => 0,
                () if last.to_lowercase().contains("whatsapp") => 1,
                () => 2,
            };
            Some((rank, n, last))
        })
        .collect();
    texts.sort();
    let Some((_, n, name)) = texts.into_iter().next() else {
        return Ok(None);
    };
    let entry = zip.by_index(n).map_err(|_| refuse(BROKEN))?;
    Ok(Some((stem_of(&name), text(entry)?)))
}

fn stem_of(name: &str) -> String {
    name.rsplit_once('.').map_or(name, |(stem, _)| stem).into()
}

fn text(from: impl Read) -> Result<String> {
    let mut bytes = Vec::new();
    from.take(FILE_MOST + 1)
        .read_to_end(&mut bytes)
        .map_err(|_| refuse(BROKEN))?;
    if bytes.len() as u64 > FILE_MOST {
        return Err(refuse(TOO_LARGE));
    }
    Ok(String::from_utf8_lossy(&bytes).into_owned())
}

// --- one line -------------------------------------------------------------------------------------------

/// Marks that only steer the direction of a text, and the byte-order mark.
fn steers(c: char) -> bool {
    matches!(c, '\u{200e}' | '\u{200f}' | '\u{202a}'..='\u{202e}' | '\u{2066}'..='\u{2069}' | '\u{feff}')
}

fn without_marks(text: &str) -> String {
    text.chars().filter(|&c| !steers(c)).collect()
}

/// Arabic, Persian and Hindi numerals as 0 to 9: a phone can write its dates in them.
fn plain_digit(c: char) -> char {
    for zero in ['\u{660}', '\u{6f0}', '\u{966}'] {
        let n = (c as u32).wrapping_sub(zero as u32);
        if n < 10 {
            return char::from(b'0' + n as u8);
        }
    }
    c
}

/// Hours from 0 to 23. `mark` is what stands beside the time: nothing, or the half or part of the day.
fn hour(hour: u32, mark: &str) -> Option<u32> {
    let mark: String = mark
        .chars()
        .filter(|c| !c.is_whitespace() && !matches!(c, '.' | ','))
        .flat_map(char::to_lowercase)
        .collect();
    let late = match mark.as_str() {
        "" => return (hour < 24).then_some(hour),
        "am" | "上午" | "早上" | "清晨" | "凌晨" | "午前" | "오전" | "पूर्वाह्न" | "ص" | "πμ" => {
            false
        }
        "pm" | "下午" | "傍晚" | "晚上" | "午後" | "오후" | "अपराह्न" | "م" | "μμ" => {
            true
        }
        // Noon: from eleven to one.
        "中午" => hour != 11,
        _ => return None,
    };
    match hour {
        // Some phones write the half of the day beside 24 hours.
        13..24 => Some(hour),
        0..=12 => Some(hour % 12 + if late { 12 } else { 0 }),
        _ => None,
    }
}

/// A line that starts a message: when, and everything behind it.
struct Head<'a> {
    written: Written,
    iphone: bool,
    /// What stands between the numbers of the date.
    between: char,
    rest: &'a str,
}

fn head(line: &str) -> Option<Head<'_>> {
    const DATE: &str = r"([0-9]{1,4})([./-])\s?([0-9]{1,2})[./-]\s?([0-9]{1,4})\.?";
    const TIME: &str =
        r"([,\s][^0-9\[\]]{0,16}?)([0-9]{1,2})[:.]([0-9]{2})(?:[:.][0-9]{2})?([^0-9\[\]]{0,16}?)";
    static IPHONE: LazyLock<Regex> =
        LazyLock::new(|| Regex::new(&format!(r"^\[{DATE}{TIME}\]\s?")).expect("a valid pattern"));
    static ANDROID: LazyLock<Regex> =
        LazyLock::new(|| Regex::new(&format!(r"^{DATE}{TIME}\s[-–]\s")).expect("a valid pattern"));
    // Long enough for any date and time, so that a long message isn't copied for it.
    let seen: String = line.chars().take(80).collect();
    if !seen.contains([':', '.']) {
        return None;
    }
    let plain: String = seen
        .chars()
        .filter(|&c| !steers(c))
        .map(plain_digit)
        .collect();
    let iphone = plain.starts_with('[');
    let found = if iphone { &IPHONE } else { &ANDROID }.captures(&plain)?;
    let number = |caps: &Captures, n: usize| caps[n].parse::<u16>().ok();
    let written = Written {
        numbers: [number(&found, 1)?, number(&found, 3)?, number(&found, 4)?],
        hour: hour(
            number(&found, 6)?.into(),
            &format!("{}{}", &found[5], &found[8]),
        )?,
        minute: number(&found, 7).filter(|&m| m < 60)?.into(),
    };
    // The same number of visible signs in the line as it is, where a mark and a numeral are longer.
    let mut left = found[0].chars().count();
    let end = line
        .char_indices()
        .find(|&(_, c)| {
            if steers(c) {
                return false;
            }
            left = left.wrapping_sub(1);
            left == usize::MAX
        })
        .map_or(line.len(), |(at, _)| at);
    // A mark in front of what follows belongs to that.
    let end = line[..end]
        .char_indices()
        .rev()
        .take_while(|&(_, c)| steers(c))
        .last()
        .map_or(end, |(at, _)| at);
    Some(Head {
        written,
        iphone,
        between: found[2].chars().next()?,
        rest: &line[end..],
    })
}

/// A name that can be a sender's. WhatsApp's own line about a group ("Ada changed the subject to “Trip: Rome”")
/// has a colon too, in the middle of a quotation.
fn sender(raw: &str) -> Option<String> {
    let name = one_line(&without_marks(raw));
    // Somebody the phone doesn't know: "~ Ada".
    let name = name.trim_start_matches(['~', ' ']).to_string();
    let open = name.matches('"').count() % 2 == 1
        || name.matches(['“', '„', '«']).count() > name.matches(['”', '»']).count();
    (!name.is_empty() && name.chars().count() <= NAME_MOST && !open).then_some(name)
}

/// What WhatsApp writes in place of a picture that was left out holds one of these, in any case.
const OMITTED: [&str; 16] = [
    "omitted",
    "weggelassen",
    "ausgeschlossen",
    "omitid",
    "omis",
    "absent",
    "omess",
    "ocult",
    "weggelaten",
    "utelämna",
    "udelad",
    "utelat",
    "pominię",
    "छोड़",
    "省略",
    "忽略",
];

/// What a message says.
enum Words {
    /// Words, and whether a file came with them.
    Some(String, bool),
    /// WhatsApp wrote it, or it is empty.
    Own,
}

fn words(raw: &str, iphone: bool) -> Words {
    static FILE: LazyLock<Regex> = LazyLock::new(|| {
        Regex::new(r"^<[^<>:\n]+:\s?([^<>\n]+\.[A-Za-z0-9]{1,5})>$").expect("a valid pattern")
    });
    static ATTACHED: LazyLock<Regex> = LazyLock::new(|| {
        Regex::new(r"^([^\n]+\.[A-Za-z0-9]{1,5}) \(([^()\n]+)\)(?:\n|$)").expect("a valid pattern")
    });
    static LEFT_OUT: LazyLock<Regex> =
        LazyLock::new(|| Regex::new(r"^<([^<>:/=\n]{3,60})>$").expect("a valid pattern"));

    let marked = raw.trim_start().starts_with(MARK);
    // What stands behind the words: a file, or a note that the message was edited.
    if let Some((before, last)) = raw.trim_end().rsplit_once(MARK) {
        let (before, last) = (without_marks(before), without_marks(last));
        if last.starts_with('<') && last.ends_with('>') {
            if let Some(file) = FILE.captures(&last) {
                return Words::Some(with_file(&file[1], before.trim()), true);
            }
            if !before.trim().is_empty() {
                return Words::Some(before.trim().into(), false);
            }
        }
    }
    let plain = without_marks(raw);
    let mut plain = plain.trim();
    for edited in [
        "<This message was edited>",
        "<Diese Nachricht wurde bearbeitet.>",
    ] {
        plain = plain.strip_suffix(edited).unwrap_or(plain).trim_end();
    }
    if plain.is_empty() {
        return Words::Own;
    }
    if let Some(left) = LEFT_OUT.captures(plain) {
        return Words::Some(format!("[{}]", &left[1]), true);
    }
    if let Some(file) = ATTACHED.captures(plain) {
        // The words in brackets are the phone's. WhatsApp's own names for files are the same everywhere.
        if file[1].contains("-WA") && day_in(&file[1]).is_some()
            || ["file attached", "Datei angehängt"].contains(&&file[2])
        {
            return Words::Some(with_file(&file[1], plain[file[0].len()..].trim()), true);
        }
    }
    if iphone && marked && !plain.contains('\n') && !plain.contains("://") {
        let lower = plain.to_lowercase();
        return match OMITTED.iter().any(|o| lower.contains(o)) {
            true => Words::Some(format!("[{plain}]"), true),
            false => Words::Own,
        };
    }
    Words::Some(plain.into(), false)
}

fn with_file(file: &str, caption: &str) -> String {
    format!("[{file}] {caption}").trim_end().into()
}

// --- one chat -------------------------------------------------------------------------------------------

fn parse(text: &str, file: &str, today: NaiveDate) -> Option<Chat> {
    let mut lines = text
        .lines()
        .skip_while(|l| without_marks(l).trim().is_empty());
    let first = lines.next()?;
    let Head {
        iphone, between, ..
    } = head(first)?;
    let mut raws: Vec<(Written, String)> = Vec::new();
    for line in std::iter::once(first).chain(lines) {
        match head(line) {
            // A chat somebody pasted from the other kind of phone is one message's words.
            Some(h) if h.iphone == iphone && h.between == between => {
                raws.push((h.written, h.rest.to_string()));
            }
            _ => {
                let (_, rest) = raws.last_mut()?;
                rest.push('\n');
                rest.push_str(line);
            }
        }
    }
    let mut names: Vec<String> = Vec::new();
    let mut messages = Vec::new();
    // On an iPhone WhatsApp's own first line, about the encryption, comes from the chat itself.
    let mut from_itself = None;
    for (written, rest) in &raws {
        let Some((who, said)) = rest
            .split_once(": ")
            .or_else(|| rest.split_once(":\n"))
            .and_then(|(who, said)| Some((sender(who)?, said)))
        else {
            continue;
        };
        let Words::Some(words, media) = words(said, iphone) else {
            if messages.is_empty() && from_itself.is_none() {
                from_itself = Some(who);
            }
            continue;
        };
        let from = names.iter().position(|n| *n == who).unwrap_or_else(|| {
            names.push(who);
            names.len() - 1
        });
        messages.push(Message {
            written: *written,
            from,
            hash: hash(&words, media),
            words,
            media,
        });
    }
    if messages.is_empty() {
        return None;
    }
    let orders = orders(&messages, between, today);
    (!orders.is_empty()).then(|| Chat {
        name: name_of(file, from_itself, &names),
        names,
        messages,
        orders,
    })
}

/// Who a chat is with, or what the group is called: the file says it, in the phone's language.
fn name_of(file: &str, from_itself: Option<String>, names: &[String]) -> String {
    static COPY: LazyLock<Regex> =
        LazyLock::new(|| Regex::new(r"(?:\s?\([0-9]+\)|\.txt)+$").expect("a valid pattern"));
    static BEHIND: LazyLock<Regex> = LazyLock::new(|| {
        Regex::new(
            r"(?i)^(?:[\w\s]{0,16}\s)?whatsapp[\s-]*(?:chat|unterhaltung)?(?:\s-\s|\s+(?:with|mit|con|avec|com|met|med|z|के साथ)\s+)(.+)$",
        )
        .expect("a valid pattern")
    });
    let file = one_line(&without_marks(file));
    let file = COPY.replace(&file, "");
    let of_the_chat = names
        .iter()
        .filter(|n| file.ends_with(n.as_str()))
        .max_by_key(|n| n.len());
    match (of_the_chat, BEHIND.captures(&file), from_itself) {
        (Some(name), ..) => name.clone(),
        (_, Some(found), _) => found[1].trim().into(),
        (.., Some(name)) => name,
        _ => names
            .iter()
            .take(3)
            .map(String::as_str)
            .collect::<Vec<_>>()
            .join(", "),
    }
}

/// How the dates can be read. A number over 12 settles it, and so do a file's name with its day in it, dates
/// that have to go up, and a day that hasn't come yet. What is left are the readings nothing rules out.
fn orders(messages: &[Message], between: char, today: NaiveDate) -> Vec<Order> {
    let fits = |order: Order| messages.iter().all(|m| m.written.day(order).is_some());
    if between == '.' && fits(Order::DayFirst) {
        return vec![Order::DayFirst];
    }
    let mut left: Vec<Order> = [Order::DayFirst, Order::MonthFirst]
        .into_iter()
        .filter(|&o| fits(o))
        .collect();
    if left.is_empty() {
        return if fits(Order::YearFirst) {
            vec![Order::YearFirst]
        } else {
            left
        };
    }
    let mut keep = |count: &dyn Fn(Order) -> usize| {
        let least = left.iter().map(|&o| count(o)).min().unwrap_or(0);
        left.retain(|&o| count(o) == least);
    };
    let named: Vec<(&Message, NaiveDate)> = messages
        .iter()
        .filter(|m| m.media)
        .filter_map(|m| Some((m, day_in(&m.words)?)))
        .collect();
    // A file can be sent again days later, so this counts rather than asks for all of them.
    keep(&|o| {
        named
            .iter()
            .filter(|(m, day)| m.written.day(o) != Some(*day))
            .count()
    });
    let tomorrow = today.succ_opt().unwrap_or(today);
    keep(&|o| {
        messages
            .iter()
            .filter(|m| m.written.day(o).is_some_and(|d| d > tomorrow))
            .count()
    });
    // A message that arrived late may stand a little behind a younger one.
    keep(&|o| {
        messages
            .windows(2)
            .filter(|w| w[0].written.day(o) > w[1].written.day(o).and_then(|d| d.succ_opt()))
            .count()
    });
    let same = messages
        .iter()
        .all(|m| m.written.numbers[0] == m.written.numbers[1]);
    if same {
        left.truncate(1);
    }
    left
}

/// The day in the name WhatsApp gives a file: `IMG-20260131-WA0001.jpg`, `00000012-PHOTO-2026-01-31-10-15-32.jpg`.
fn day_in(words: &str) -> Option<NaiveDate> {
    static DAY: LazyLock<Regex> = LazyLock::new(|| {
        Regex::new(r"-(20[0-9]{2})-?([0-9]{2})-?([0-9]{2})-(?:WA|[0-9]{2}-)")
            .expect("a valid pattern")
    });
    let found = DAY.captures(words)?;
    let number = |n: usize| found[n].parse::<u32>().ok();
    NaiveDate::from_ymd_opt(found[1].parse().ok()?, number(2)?, number(3)?)
}

impl Chat {
    pub fn is_group(&self) -> bool {
        self.names.len() > 2
    }

    /// How many messages have a picture or another file.
    pub fn with_files(&self) -> usize {
        self.messages.iter().filter(|m| m.media).count()
    }

    /// The days of the first and the last message.
    pub fn days(&self, messages: &[Message], order: Order) -> Option<(NaiveDate, NaiveDate)> {
        let day = |m: &Message| m.written.at(order).date();
        Some((day(messages.first()?), day(messages.last()?)))
    }

    /// What a new document with it is called.
    pub fn title(&self) -> String {
        let name: String = one_line(&self.name).chars().take(120).collect();
        if self.is_group() {
            say_with("WhatsApp group {name}", &[("name", &name)])
        } else {
            say_with("WhatsApp with {name}", &[("name", &name)])
        }
    }

    /// The messages as the document shows them. `known` are the contacts' names the person said yes to, by the
    /// place of the sender.
    pub fn said<'a>(
        &'a self,
        messages: &'a [Message],
        order: Order,
        known: &'a [(usize, String)],
    ) -> impl Iterator<Item = Said> + 'a {
        messages.iter().map(move |m| Said {
            at: m.written.at(order),
            who: known
                .iter()
                .find(|(n, _)| *n == m.from)
                .map_or(&self.names[m.from], |(_, name)| name)
                .clone(),
            words: m.words.clone(),
        })
    }
}

/// The line on top of a new document.
pub fn intro() -> String {
    format!("{}\n", say("A WhatsApp chat, from its export."))
}

/// The line where a later export doesn't join on to the one before.
pub fn gap(ended: NaiveDate, begins: NaiveDate) -> String {
    let day = |d: NaiveDate| d.format("%d-%m-%Y").to_string();
    let line = say_with(
        "Messages may be missing here: one export ended on {ended}, and the next begins on {begins}.",
        &[("ended", &day(ended)), ("begins", &day(begins))],
    );
    format!("\n*{line}*\n")
}

// --- the same chat, later -------------------------------------------------------------------------------

/// What a message is recognised by: its words, without what two exports can write differently. A picture is a
/// picture, whether it came along or was left out.
fn hash(words: &str, media: bool) -> String {
    if media {
        return "file".into();
    }
    hex_digest(one_line(words).as_bytes())[..16].into()
}

/// Minutes, by the phone's own clock.
fn minutes(at: NaiveDateTime) -> i64 {
    at.and_utc().timestamp() / 60
}

/// How far a chat was brought in. Of its messages only the last few, and of those only when they were sent and a
/// hash of their words.
#[derive(Clone, Serialize, Deserialize)]
pub struct Kept {
    /// The document it is in (`documents.source_id`).
    pub doc: String,
    name: String,
    first: i64,
    last: i64,
    tail: Vec<(i64, String)>,
}

/// Where a chosen chat stands against one that is in PM.
#[derive(Clone, Copy, PartialEq, Eq, Debug)]
pub enum Place {
    /// So many of its messages are in PM.
    Known(usize),
    /// It begins after the other ended, with nothing in common.
    AfterAGap,
}

impl Chat {
    /// What to remember once `doc` holds the first `count` messages.
    pub fn kept(&self, doc: String, order: Order, count: usize, before: Option<&Kept>) -> Kept {
        let messages = &self.messages[..count.min(self.messages.len())];
        let at = |m: &Message| minutes(m.written.at(order));
        let times = || messages.iter().map(at);
        Kept {
            doc,
            name: self.name.clone(),
            first: times()
                .chain(before.map(|b| b.first))
                .min()
                .unwrap_or_default(),
            last: times().max().unwrap_or_default(),
            tail: messages[messages.len().saturating_sub(TAIL)..]
                .iter()
                .map(|m| (at(m), m.hash.clone()))
                .collect(),
        }
    }
}

impl Kept {
    pub fn ended(&self) -> NaiveDate {
        DateTime::from_timestamp(self.last * 60, 0)
            .unwrap_or_default()
            .date_naive()
    }
}

/// Which of the chats in PM this one is, and how much of it is there. `None` when it is a new one.
pub fn place(chat: &Chat, order: Order, all: &[Kept]) -> Option<(usize, Place)> {
    let new: Vec<(i64, &str)> = chat
        .messages
        .iter()
        .map(|m| (minutes(m.written.at(order)), m.hash.as_str()))
        .collect();
    let named = |kept: &Kept| kept.name == chat.name;
    // The messages say it best, also when somebody was renamed. Without the name it takes a few.
    let by_messages = all
        .iter()
        .enumerate()
        .filter_map(|(n, kept)| {
            let (known, hits) = ends_in(&kept.tail, &new)?;
            (named(kept) || hits >= 5).then_some((hits, n, known))
        })
        .max_by_key(|&(hits, n, _)| (hits, n));
    if let Some((_, n, known)) = by_messages {
        return Some((n, Place::Known(known)));
    }
    let (first, last) = (
        new.iter().map(|m| m.0).min()?,
        new.iter().map(|m| m.0).max()?,
    );
    let (n, kept) = all
        .iter()
        .enumerate()
        .filter(|(_, kept)| named(kept))
        .max_by_key(|(_, kept)| kept.last)?;
    if first >= kept.last {
        Some((n, Place::AfterAGap))
    } else if first >= kept.first && kept.tail.first().is_some_and(|t| last <= t.0) {
        // An old export, of a part that is in PM.
        Some((n, Place::Known(new.len())))
    } else {
        // Somebody else of that name, or the time before.
        None
    }
}

/// How many of the `new` messages are in PM, and how many of the remembered ones were found again. `None` when
/// none was.
fn ends_in(tail: &[(i64, String)], new: &[(i64, &str)]) -> Option<(usize, usize)> {
    let from = tail.iter().map(|t| t.0).min()?;
    let to = tail.iter().map(|t| t.0).max()?;
    let moved = clock_moved(tail, new, from, to);
    let start = new.iter().position(|m| m.0 >= from + moved)?;
    let window: Vec<_> = new[start..]
        .iter()
        .take_while(|m| m.0 <= to + moved + 24 * 60)
        .take(WINDOW)
        .collect();
    // The remembered messages are laid along the new ones in order, for the best score: the same words at the
    // same time are worth most. Other words at the same time are an edited message. One that is only on one side
    // costs a little: deleted, or not shown before. Where the last one lands is the end. Of two ends that are as
    // good the first counts, for a message twice is better than one lost.
    const SAME: i32 = 4;
    const EDITED: i32 = 1;
    const MISSING: i32 = -1;
    let mut row: Vec<(i32, usize)> = vec![(0, 0); window.len() + 1];
    for (at, hash) in tail {
        let mut next = Vec::with_capacity(row.len());
        next.push((row[0].0 + MISSING, 0));
        for (j, m) in window.iter().enumerate() {
            let on_time = m.0 == at + moved;
            let mut best = (row[j + 1].0 + MISSING, row[j + 1].1);
            let skipped = (next[j].0 + MISSING, next[j].1);
            if skipped.0 > best.0 {
                best = skipped;
            }
            if on_time {
                let same = m.1 == hash;
                let both = (
                    row[j].0 + if same { SAME } else { EDITED },
                    row[j].1 + usize::from(same),
                );
                if both.0 > best.0 {
                    best = both;
                }
            }
            next.push(best);
        }
        row = next;
    }
    let mut end = 0;
    for j in 1..row.len() {
        if row[j].0 > row[end].0 {
            end = j;
        }
    }
    (row[end].1 > 0).then_some((start + end, row[end].1))
}

/// By how many minutes all times of the new export differ: a phone writes them in the time zone it is in, so after
/// a move the whole chat is an hour off.
fn clock_moved(tail: &[(i64, String)], new: &[(i64, &str)], from: i64, to: i64) -> i64 {
    const MOST: i64 = 26 * 60;
    let once: Vec<&(i64, String)> = tail
        .iter()
        .filter(|t| t.1 != "file" && tail.iter().filter(|o| o.1 == t.1).count() == 1)
        .collect();
    let mut votes: std::collections::BTreeMap<i64, usize> = std::collections::BTreeMap::new();
    for m in new
        .iter()
        .filter(|m| m.0 >= from - MOST && m.0 <= to + MOST)
    {
        for t in once.iter().filter(|t| t.1 == m.1) {
            let by = m.0 - t.0;
            if by.abs() <= MOST && by % 15 == 0 {
                *votes.entry(by).or_default() += 1;
            }
        }
    }
    let here = votes.get(&0).copied().unwrap_or(0);
    votes
        .into_iter()
        .filter(|&(_, n)| n >= 2 && n > here)
        .max_by_key(|&(_, n)| n)
        .map_or(0, |(by, _)| by)
}

#[cfg(test)]
#[path = "whatsapp_tests.rs"]
mod tests;
