// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

//! Snapchat's data export ("My Data", with "Export JSON Files" on), read on this computer: the friends and
//! the saved chats. Where somebody was is the Travel mod's to read (`mods/atlas.travel/src/exports/snapchat.ts`);
//! here it is only counted, so the window can say that it is there.
//!
//! Snapchat doesn't say what its files look like, so this takes what it knows and leaves the rest:
//!
//! - `friends.json`: lists by name (`Friends`, `Deleted Friends`, `Blocked Users`, …), each entry with a
//!   `Username` and a `Display Name`. Only `Friends` are people to bring in.
//! - `chat_history.json`: the messages somebody saved, by conversation. Older exports have two lists instead,
//!   `Received Saved Chat History` and `Sent Saved Chat History`.
//!
//! Nothing here is written anywhere: [`Held`] keeps one export in memory until the person has chosen.
//! It is full of other people's words and names, so no type here has a `Debug` that shows them, and no name,
//! message or path is ever put in an error or a log.

use std::collections::{BTreeMap, HashMap, HashSet};
use std::io::Read;
use std::path::{Path, PathBuf};
use std::sync::Arc;
use std::time::{Duration, Instant};

use chrono::{DateTime, NaiveDateTime, Utc};
use chrono_tz::Tz;
use serde_json::{Map, Value};

use crate::app_language::{say, say_with};
use crate::error::{Error, Result};

/// The longest one of the export's own files may be. Pictures are never opened.
const FILE_MOST: u64 = 256 * 1024 * 1024;
/// More friends than Snapchat allows.
const FRIENDS_MOST: usize = 20_000;
/// How long an export stays in memory after it was last used.
const HOLD: Duration = Duration::from_secs(30 * 60);
/// Snapchat's own account, which is everybody's friend.
const TEAM: &str = "teamsnapchat";

pub const STALE: &str =
    "That export was read a while ago, or PM has changed since. Choose the file again.";
const NOT_THERE: &str =
    "There is no Snapchat data in that file that PM can read. In Snapchat, ask for \
     My Data again and switch on Export JSON Files.";
const BROKEN: &str = "That zip file is damaged or wasn't downloaded completely. Download it again.";
const TOO_LARGE: &str = "One of the files in that export is too large for PM to read.";

fn refuse(words: &str) -> Error {
    Error::Other(words.into())
}

/// One friend.
#[derive(Clone, PartialEq, Eq)]
pub struct Friend {
    pub username: String,
    /// What the person sees them as in Snapchat, or the username when it has none.
    pub name: String,
}

/// One message with words, or what stands for one without.
#[derive(Clone, PartialEq, Eq)]
pub struct Message {
    pub at: DateTime<Utc>,
    /// The sender's username.
    from: String,
    mine: bool,
    words: Words,
}

#[derive(Clone, PartialEq, Eq)]
enum Words {
    Typed(String),
    Bare(Bare),
}

/// What was saved of one conversation, the oldest first.
#[derive(Clone)]
pub struct Chat {
    /// Snapchat's own name for it: a username, or a group's id.
    pub key: String,
    /// Who it is with, or what the group is called.
    pub name: String,
    pub messages: Vec<Message>,
}

/// What a chosen export holds.
#[derive(Default)]
pub struct Export {
    pub friends: Vec<Friend>,
    /// People in its other lists (deleted, blocked, asked), who are never brought in.
    pub others: usize,
    pub chats: Vec<Chat>,
    /// Entries with a place, for Travel to read.
    pub places: usize,
}

// --- the files ------------------------------------------------------------------------------------------

/// Which of the export's files a name in a zip, or a file by itself, is.
fn known(name: &str) -> Option<&'static str> {
    let last = name.rsplit(['/', '\\']).next().unwrap_or(name);
    [
        "friends.json",
        "chat_history.json",
        "saved_chat_history.json",
        "location_history.json",
        "memories_history.json",
    ]
    .into_iter()
    .find(|known| last.eq_ignore_ascii_case(known))
}

fn json(from: impl Read) -> Result<Value> {
    let mut bytes = Vec::new();
    from.take(FILE_MOST + 1)
        .read_to_end(&mut bytes)
        .map_err(|_| refuse(BROKEN))?;
    if bytes.len() as u64 > FILE_MOST {
        return Err(refuse(TOO_LARGE));
    }
    let bytes = bytes.strip_prefix(b"\xef\xbb\xbf").unwrap_or(&bytes);
    // Not serde's own words: they can quote what is in the file.
    serde_json::from_slice(bytes).map_err(|_| refuse(BROKEN))
}

/// Read the files the person chose: the zips of one export, or its JSON files by themselves. Snapchat makes
/// several zips of a large export, and only one of them has these files.
pub fn read(paths: &[PathBuf]) -> Result<Export> {
    let mut files: Vec<(&'static str, Value)> = Vec::new();
    for path in paths {
        read_one(path, &mut files)?;
    }
    if files.is_empty() {
        return Err(refuse(NOT_THERE));
    }
    Ok(from_files(&files))
}

fn read_one(path: &Path, files: &mut Vec<(&'static str, Value)>) -> Result<()> {
    let cannot = || refuse("PM couldn't open that file.");
    let file = std::fs::File::open(path).map_err(|_| cannot())?;
    let zipped = path
        .extension()
        .is_some_and(|e| e.eq_ignore_ascii_case("zip"));
    if !zipped {
        let name = path.file_name().and_then(|n| n.to_str()).and_then(known);
        if let Some(name) = name {
            files.push((name, json(file)?));
        }
        return Ok(());
    }
    let mut zip =
        zip::ZipArchive::new(std::io::BufReader::new(file)).map_err(|_| refuse(BROKEN))?;
    let wanted: Vec<(usize, &'static str)> = (0..zip.len())
        .filter_map(|n| Some((n, known(&zip.name_for_index(n)?.ok()?)?)))
        .collect();
    for (n, name) in wanted {
        let entry = zip.by_index(n).map_err(|_| refuse(BROKEN))?;
        files.push((name, json(entry)?));
    }
    Ok(())
}

fn from_files(files: &[(&'static str, Value)]) -> Export {
    let mut export = Export::default();
    let mut names: HashMap<String, String> = HashMap::new();
    let of = |wanted: &'static [&'static str]| {
        files
            .iter()
            .filter(move |(name, _)| wanted.contains(name))
            .map(|(_, value)| value)
    };
    for value in of(&["friends.json"]) {
        read_friends(value, &mut export, &mut names);
    }
    let mut chats: BTreeMap<String, Chat> = BTreeMap::new();
    for value in of(&["chat_history.json", "saved_chat_history.json"]) {
        read_chats(value, &names, &mut chats);
    }
    export.chats = chats.into_values().collect();
    for chat in &mut export.chats {
        in_order(&mut chat.messages);
    }
    // Only pictures and stickers say nothing.
    export.chats.retain(|c| {
        c.messages
            .iter()
            .any(|m| matches!(m.words, Words::Typed(_)))
    });
    // The one written in last comes first, as in Snapchat.
    export
        .chats
        .sort_by_key(|c| std::cmp::Reverse(c.messages.last().map(|m| m.at)));
    for value in of(&["location_history.json", "memories_history.json"]) {
        export.places += places(value);
    }
    export
}

// --- friends --------------------------------------------------------------------------------------------

fn text<'a>(entry: &'a Value, keys: &[&str]) -> &'a str {
    keys.iter()
        .find_map(|k| entry.get(k)?.as_str())
        .unwrap_or("")
        .trim()
}

/// Whether nothing of a name can be seen: some people go by a sign that shows as a blank.
fn looks_empty(name: &str) -> bool {
    name.chars().all(|c| {
        c.is_whitespace()
            || c.is_control()
            || matches!(c, '\u{ad}' | '\u{115f}' | '\u{1160}' | '\u{180e}' | '\u{200b}'..='\u{200f}'
                | '\u{2028}'..='\u{202e}' | '\u{2060}'..='\u{206f}' | '\u{2800}' | '\u{3164}'
                | '\u{fe00}'..='\u{fe0f}' | '\u{feff}' | '\u{ffa0}')
    })
}

fn read_friends(value: &Value, export: &mut Export, names: &mut HashMap<String, String>) {
    let mut seen: HashSet<String> = export.friends.iter().map(|f| f.username.clone()).collect();
    for (list, entries) in value.as_object().into_iter().flatten() {
        let mut friends = Vec::new();
        for entry in entries.as_array().into_iter().flatten() {
            let username = text(entry, &["Username"]).to_lowercase();
            if username.is_empty() || username == TEAM {
                continue;
            }
            let shown = text(entry, &["Display Name"]);
            let name = if looks_empty(shown) { &username } else { shown }.to_string();
            names
                .entry(username.clone())
                .or_insert_with(|| name.clone());
            friends.push(Friend { username, name });
        }
        if list == "Friends" {
            friends.retain(|f| seen.insert(f.username.clone()));
            export.friends.append(&mut friends);
        } else if ["Deleted Friends", "Blocked Users"].contains(&list.as_str())
            || list.contains("Request")
        {
            export.others += friends.len();
        }
    }
    export.friends.truncate(FRIENDS_MOST);
    export
        .friends
        .sort_by_cached_key(|f| (f.name.to_lowercase(), f.username.clone()));
}

// --- chats ----------------------------------------------------------------------------------------------

/// `2026-01-31 10:00:00 UTC`, or with slashes.
fn instant(raw: &str) -> Option<DateTime<Utc>> {
    let raw = raw.trim().trim_end_matches("UTC").trim().replace('/', "-");
    NaiveDateTime::parse_from_str(&raw, "%Y-%m-%d %H:%M:%S%.f")
        .ok()
        .map(|at| at.and_utc())
}

/// What something without words was.
#[derive(Clone, Copy, PartialEq, Eq)]
enum Bare {
    Picture,
    Voice,
    Sticker,
    Shared,
}

fn bare(kind: &str) -> Option<Bare> {
    match kind {
        "MEDIA" | "SNAP" | "IMAGE" | "VIDEO" => Some(Bare::Picture),
        "NOTE" | "AUDIO" => Some(Bare::Voice),
        "STICKER" | "BITMOJI" => Some(Bare::Sticker),
        "SHARE" | "LOCATION" => Some(Bare::Shared),
        // Snapchat's own notes ("a message was deleted", "a call was missed") and what PM doesn't know.
        _ => None,
    }
}

/// What stands in the chat for it, in the person's language.
fn stand_in(bare: Bare) -> String {
    match bare {
        Bare::Picture => say("[Picture or video]"),
        Bare::Voice => say("[Voice message]"),
        Bare::Sticker => say("[Sticker]"),
        Bare::Shared => say("[Something shared]"),
    }
}

fn message(entry: &Value, mine: Option<bool>) -> Option<Message> {
    let at = instant(text(entry, &["Created"]))?;
    let words = text(entry, &["Content", "Text"]);
    let kind = text(entry, &["Media Type"]).to_uppercase();
    let words = match (words, kind.as_str()) {
        ("", kind) => Words::Bare(bare(kind)?),
        (words, kind) if !kind.starts_with("STATUS") => Words::Typed(words.to_string()),
        _ => return None,
    };
    let mine = mine.or_else(|| entry.get("IsSender")?.as_bool());
    Some(Message {
        at,
        from: text(entry, &["From"]).to_lowercase(),
        mine: mine.unwrap_or(false),
        words,
    })
}

fn read_chats(value: &Value, names: &HashMap<String, String>, chats: &mut BTreeMap<String, Chat>) {
    let Some(all) = value.as_object() else { return };
    let mut put = |key: &str, title: &str, messages: Vec<Message>| {
        let key = key.trim();
        if key.is_empty() || messages.is_empty() {
            return;
        }
        let name = match title {
            "" => names.get(&key.to_lowercase()).map_or(key, String::as_str),
            title => title,
        };
        chats
            .entry(key.to_string())
            .or_insert_with(|| Chat {
                key: key.to_string(),
                name: name.to_string(),
                messages: Vec::new(),
            })
            .messages
            .extend(messages);
    };
    if let Some(lists) = by_direction(all) {
        for (mine, entries) in lists {
            for entry in entries {
                let with = text(entry, if mine { &["To"] } else { &["From"] });
                put(
                    &with.to_lowercase(),
                    "",
                    message(entry, Some(mine)).into_iter().collect(),
                );
            }
        }
        return;
    }
    for (key, entries) in all {
        let entries = entries.as_array().map_or(&[][..], Vec::as_slice);
        let title = entries
            .iter()
            .map(|e| text(e, &["Conversation Title"]))
            .find(|t| !t.is_empty())
            .unwrap_or("");
        put(
            key,
            title,
            entries.iter().filter_map(|e| message(e, None)).collect(),
        );
    }
}

/// The two lists of an older export, each with whether the person wrote it; `None` for a newer one.
fn by_direction(all: &Map<String, Value>) -> Option<Vec<(bool, &Vec<Value>)>> {
    let lists: Vec<_> = all
        .iter()
        .filter(|(name, _)| name.ends_with("Chat History"))
        .filter_map(|(name, list)| Some((name.starts_with("Sent"), list.as_array()?)))
        .collect();
    (!lists.is_empty()).then_some(lists)
}

/// The oldest first. Snapchat writes the newest first, so what was said in one second is turned round too.
/// The same message in two files counts once.
fn in_order(messages: &mut Vec<Message>) {
    let newest_first =
        matches!((messages.first(), messages.last()), (Some(a), Some(b)) if a.at > b.at);
    if newest_first {
        messages.reverse();
    }
    messages.sort_by_key(|m| m.at);
    messages.dedup();
}

// --- places ---------------------------------------------------------------------------------------------

/// How many entries have a place: enough to say that Travel has something to read.
fn places(value: &Value) -> usize {
    let visits = value.get("Location History").and_then(Value::as_array);
    let media = value.get("Saved Media").and_then(Value::as_array);
    let placed = |m: &&Value| text(m, &["Location"]).contains(|c: char| ('1'..='9').contains(&c));
    visits.map_or(0, Vec::len) + media.map_or(0, |m| m.iter().filter(placed).count())
}

// --- a chat as a document -------------------------------------------------------------------------------

/// How far a conversation has been brought in, so a later export only adds what is new.
#[derive(Clone, PartialEq, Eq, Default, serde::Serialize, serde::Deserialize)]
pub struct Upto {
    /// The document it is in (`documents.source_id`).
    pub doc: String,
    /// The last message's time, and how many of that second there were.
    pub last: String,
    pub at_last: usize,
}

fn stamp(at: DateTime<Utc>) -> String {
    at.format("%Y-%m-%dT%H:%M:%S%.6f").to_string()
}

impl Chat {
    /// The messages that aren't in PM yet.
    pub fn after(&self, upto: Option<&Upto>) -> &[Message] {
        let Some(upto) = upto else {
            return &self.messages;
        };
        let known = self.messages.partition_point(|m| stamp(m.at) < upto.last)
            + self
                .messages
                .iter()
                .filter(|m| stamp(m.at) == upto.last)
                .count()
                .min(upto.at_last);
        &self.messages[known..]
    }

    /// Where PM is once `doc` holds the conversation up to its first `count` messages.
    pub fn upto(&self, doc: String, count: usize) -> Upto {
        let kept = &self.messages[..count.min(self.messages.len())];
        let last = kept.last().map(|m| stamp(m.at)).unwrap_or_default();
        Upto {
            at_last: kept.iter().filter(|m| stamp(m.at) == last).count(),
            doc,
            last,
        }
    }
}

/// What a new document with a chat is called.
pub fn title(chat: &Chat) -> String {
    let name: String = one_line(&chat.name).chars().take(120).collect();
    say_with("Snapchat with {name}", &[("name", &name)])
}

fn one_line(text: &str) -> String {
    text.split_whitespace().collect::<Vec<_>>().join(" ")
}

/// Somebody's words as Markdown that shows them as they were typed. A new line stays one.
fn as_typed(text: &str) -> String {
    let mut lines = Vec::new();
    for line in text.lines().map(str::trim).filter(|l| !l.is_empty()) {
        let mut out = String::with_capacity(line.len());
        for c in line.chars() {
            if matches!(c, '\\' | '*' | '`' | '<' | '[' | '~') {
                out.push('\\');
            }
            out.push(c);
        }
        // What only means something at the start of a line. The first line stands behind a name.
        if !lines.is_empty() && out.starts_with(['#', '>', '-', '+', '=', '|', '_']) {
            out.insert(0, '\\');
        }
        lines.push(out);
    }
    lines.join("\\\n")
}

/// The messages in Markdown, a heading for each day. `names` are the friends' names by username, and `day` is
/// the last one the document already has, whose heading isn't written again.
pub fn markdown(
    messages: &[Message],
    names: &HashMap<String, String>,
    zone: Tz,
    after: Option<DateTime<Utc>>,
) -> String {
    let day_of = |at: DateTime<Utc>| at.with_timezone(&zone).date_naive();
    let mut day = after.map(day_of);
    let mut out = String::new();
    for m in messages {
        let at = m.at.with_timezone(&zone);
        if day != Some(at.date_naive()) {
            day = Some(at.date_naive());
            out.push_str(&format!("\n## {}\n", at.format("%d-%m-%Y")));
        }
        let who = if m.mine {
            say("Me")
        } else {
            as_typed(&one_line(
                names.get(&m.from).map_or(m.from.as_str(), String::as_str),
            ))
        };
        let words = match &m.words {
            Words::Typed(text) => as_typed(text),
            Words::Bare(bare) => as_typed(&stand_in(*bare)),
        };
        out.push_str(&format!("\n**{who}** ({}) {words}\n", at.format("%H:%M")));
    }
    out
}

/// The line on top of a new document.
pub fn intro() -> String {
    format!(
        "{}\n",
        say("Messages that were saved in this Snapchat chat, from Snapchat's data export.")
    )
}

/// The pieces a conversation is kept in when it is too long for one document: `most` bytes each, cut between
/// two messages.
pub fn pieces(
    messages: &[Message],
    size: impl Fn(&[Message]) -> usize,
    most: usize,
) -> Vec<&[Message]> {
    let mut all = Vec::new();
    let mut from = 0;
    let mut bytes = 0;
    for n in 0..messages.len() {
        let one = size(&messages[n..=n]);
        if n > from && bytes + one > most {
            all.push(&messages[from..n]);
            (from, bytes) = (n, 0);
        }
        bytes += one;
    }
    if from < messages.len() {
        all.push(&messages[from..]);
    }
    all
}

// --- held in memory -------------------------------------------------------------------------------------

struct Entry {
    id: String,
    epoch: u64,
    used: Instant,
    export: Arc<Export>,
}

/// The one export PM keeps in memory while its window is open. It goes with the window, with the store, and
/// after [`HOLD`].
#[derive(Default)]
pub struct Held {
    entry: Option<Entry>,
}

impl Held {
    pub fn put(&mut self, epoch: u64, export: Arc<Export>, now: Instant) -> String {
        let id = uuid::Uuid::new_v4().to_string();
        self.entry = Some(Entry {
            id: id.clone(),
            epoch,
            used: now,
            export,
        });
        id
    }

    pub fn get(&mut self, id: &str, epoch: u64, now: Instant) -> Result<Arc<Export>> {
        if self
            .entry
            .as_ref()
            .is_some_and(|e| now.saturating_duration_since(e.used) >= HOLD)
        {
            self.entry = None;
        }
        match &mut self.entry {
            Some(e) if e.id == id && e.epoch == epoch => {
                e.used = now;
                Ok(Arc::clone(&e.export))
            }
            _ => Err(refuse(STALE)),
        }
    }

    pub fn finish(&mut self, id: &str) {
        if self.entry.as_ref().is_some_and(|e| e.id == id) {
            self.entry = None;
        }
    }

    pub fn clear(&mut self) {
        self.entry = None;
    }
}

#[cfg(test)]
#[path = "snapchat_tests.rs"]
mod tests;
