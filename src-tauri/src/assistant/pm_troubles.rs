// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

//! What went wrong in PM, for a question in the Focus box about that (#151): the last days of PM's own record
//! ([`crate::own_record`]), and the meaning of a diagnostic code (`ERROR_CODES.md`). [`super::about_pm`] puts it
//! in the request.
//!
//! **A model is told no more than the report a person can send to anybody** (INVARIANTS.md I-50): names out of
//! PM's code, how often and on which day. What an error said can name a file, a project or an account. Of that
//! only the sentence PM itself wrote goes in, with "…" where something was filled in ([`own_words`]), and the
//! codes of PM's own list.

use std::collections::HashMap;
use std::sync::OnceLock;

use chrono::{DateTime, NaiveDate, Utc};
use chrono_tz::Tz;
use rusqlite::Connection;

use super::question::{fold, Question};
use crate::error::Result;
use crate::own_record::{store, Kind};

/// How far back a question about a failure looks.
const DAYS: i64 = 7;
/// The most lines there are: those that fit the question, and the newest beside them.
const LINES_MOST: usize = 10;
const NEWEST: usize = 4;
/// Of what was slow, what took the longest in all: some answers wait for a network, and say nothing.
const SLOW_MOST: usize = 3;
/// How much of its own a sentence of PM's must have to be known by it: "{0} ({1})" fits everything.
const OWN_LETTERS: usize = 12;
/// How many holes inside holes are looked into.
const DEEP: usize = 3;

/// Words that say something doesn't work, as [`fold`] leaves them.
const WORDS: &str = "why wrong fail fails failed failing failure failures error errors broken broke stuck crash \
crashed crashes crashing freeze freezes froze frozen hangs hung slow problem problems missing not cannot never \
warum wieso weshalb fehler fehlt fehlen fehlgeschlagen kaputt hangt hängt abgesturzt abgestürzt langsam probleme \
nicht kein keine nie \
क्यों गलत ग़लत त्रुटि विफल समस्या नहीं धीमा अटक";
/// The same in Chinese, which has no spaces between words, and the English short forms.
const PARTS: [&str; 14] = [
    "n't",
    "n’t",
    "为什么",
    "为何",
    "怎么没",
    "怎么不",
    "错误",
    "失败",
    "问题",
    "不能",
    "无法",
    "不了",
    "不到",
    "崩溃",
];

/// Whether a line asks why something doesn't work, or what went wrong.
pub fn asks_about(line: &str) -> bool {
    static KNOWN: OnceLock<Vec<String>> = OnceLock::new();
    let known = KNOWN.get_or_init(|| WORDS.split_whitespace().map(fold).collect());
    let line = fold(line);
    PARTS.iter().any(|part| line.contains(part))
        || crate::lang::words(&line).any(|word| known.iter().any(|k| k == word))
        || !codes(&line.to_uppercase()).is_empty()
}

// --- the codes ---

/// The table of every code, as the public list has it: `| `SBX-1101` | What it means. |`.
fn meanings() -> &'static HashMap<&'static str, String> {
    static TABLE: OnceLock<HashMap<&'static str, String>> = OnceLock::new();
    TABLE.get_or_init(|| {
        let rows = include_str!("../../../ERROR_CODES.md").lines();
        rows.filter_map(|row| {
            let (code, means) = row.strip_prefix("| `")?.split_once("` | ")?;
            let means = means.trim_end().strip_suffix('|')?.trim();
            Some((code, means.replace("**", "").replace('`', "")))
        })
        .collect()
    })
}

/// The codes of PM's that `text` names, each once.
fn codes(text: &str) -> Vec<&'static str> {
    let mut found = Vec::new();
    for word in text.split(|c: char| !(c.is_ascii_alphanumeric() || c == '-')) {
        if let Some((code, _)) = meanings().get_key_value(word) {
            if !found.contains(code) {
                found.push(*code);
            }
        }
    }
    found
}

/// Whether `text` has one of PM's codes in it, however it is written.
pub fn names_a_code(text: &str) -> bool {
    !codes(&text.to_uppercase()).is_empty()
}

fn meaning(code: &str) -> String {
    let means = meanings().get(code).map_or("", String::as_str);
    format!("The code {code} means: {means}")
}

// --- what PM itself wrote ---

/// One message of PM's, cut at its holes.
struct Sentence {
    pieces: Vec<&'static str>,
    own: usize,
}

/// Every message PM's engine can answer with. The list is the one the translations are made from, and `just
/// words` holds it to the code; only its English half is read.
fn sentences() -> &'static [Sentence] {
    static ALL: OnceLock<Vec<Sentence>> = OnceLock::new();
    ALL.get_or_init(|| {
        let list = include_str!("../../../src/locales/de/errors.json");
        let list: HashMap<String, serde::de::IgnoredAny> =
            serde_json::from_str(list).unwrap_or_default();
        let mut all: Vec<Sentence> = list
            .into_keys()
            .map(|text| {
                // Kept for the life of the app, like the file it is from.
                let pieces = at_holes(Box::leak(text.into_boxed_str()));
                let letters = |piece: &&str| piece.chars().filter(|c| c.is_alphabetic()).count();
                let own = pieces.iter().map(letters).sum();
                Sentence { pieces, own }
            })
            .filter(|s| s.own >= OWN_LETTERS)
            .collect();
        // The one that says the most of its own first: "PM couldn't read {0}" before "{0}: {1}". The pieces
        // settle the rest, so that it is the same each time.
        all.sort_by(|a, b| b.own.cmp(&a.own).then_with(|| a.pieces.cmp(&b.pieces)));
        all
    })
}

/// "PM couldn't read {name}: {0}" as "PM couldn't read ", ": " and "".
fn at_holes(text: &'static str) -> Vec<&'static str> {
    let mut pieces = Vec::new();
    let (mut from, mut look) = (0, 0);
    while let Some(open) = text[look..].find('{').map(|at| look + at) {
        let Some(close) = text[open..].find('}').map(|at| open + at) else {
            break;
        };
        let name = &text[open + 1..close];
        if name.is_empty() || !name.bytes().all(|b| b.is_ascii_alphanumeric() || b == b'_') {
            look = open + 1;
            continue;
        }
        pieces.push(&text[from..open]);
        from = close + 1;
        look = from;
    }
    pieces.push(&text[from..]);
    pieces
}

/// What fills the holes of `pieces` in `text`, if it is that message.
fn held<'a>(text: &'a str, pieces: &[&str]) -> Option<Vec<&'a str>> {
    let (first, rest) = pieces.split_first()?;
    let mut left = text.strip_prefix(first)?;
    let Some((last, between)) = rest.split_last() else {
        return left.is_empty().then(Vec::new);
    };
    let mut held = Vec::new();
    for piece in between {
        let at = left.find(piece)?;
        held.push(&left[..at]);
        left = &left[at + piece.len()..];
    }
    held.push(left.strip_suffix(last)?);
    Some(held)
}

/// Of what an error said, what PM itself wrote, with "…" for whatever was filled in. `None` when it isn't a
/// message of PM's: then nobody knows what is in it.
pub fn own_words(said: &str) -> Option<String> {
    fn read(text: &str, deep: usize) -> Option<String> {
        let text = text.trim();
        sentences().iter().find_map(|sentence| {
            let held = held(text, &sentence.pieces)?;
            let mut out = sentence.pieces[0].to_owned();
            for (filled, piece) in held.iter().zip(&sentence.pieces[1..]) {
                let inside = (deep > 0).then(|| read(filled, deep - 1)).flatten();
                out.push_str(inside.as_deref().unwrap_or("…"));
                out.push_str(piece);
            }
            Some(out)
        })
    }
    read(said, DEEP)
}

// --- the last days ---

/// A line of PM's log that tells of something going wrong, by its fixed text. Most only say what PM did.
fn tells_of_trouble(line: &str) -> bool {
    let line = line.to_lowercase();
    [
        "fail",
        "couldn't",
        "can't",
        "could not",
        "error",
        "refus",
        "unreachable",
        "unconfined",
        "gave up",
        "broken",
        "skipp",
        "not ",
    ]
    .iter()
    .any(|word| line.contains(word))
}

/// "today", "yesterday" or the date, in the person's own days.
fn day(at: i64, zone: Tz, today: NaiveDate) -> String {
    let Some(at) = DateTime::<Utc>::from_timestamp(at, 0) else {
        return "some day".into();
    };
    let day = at.with_timezone(&zone).date_naive();
    match (today - day).num_days() {
        0 => "today".into(),
        1 => "yesterday".into(),
        _ => day.format("%A %-d %B").to_string(),
    }
}

/// What went wrong lately.
#[derive(Clone, Debug, Default)]
pub struct Troubles {
    /// The newest first.
    lines: Vec<String>,
    /// PM keeps a record at all.
    recorded: bool,
}

/// Read the last days of this installation's record.
pub fn lately(
    conn: &Connection,
    install: &str,
    recorded: bool,
    zone: Tz,
    now: DateTime<Utc>,
) -> Result<Troubles> {
    let today = now.with_timezone(&zone).date_naive();
    let from = now.timestamp() - DAYS * 86_400;
    let mut found: Vec<(i64, String)> = Vec::new();
    for kind in [Kind::Failed, Kind::Page, Kind::Panic, Kind::Line] {
        for group in store::groups(conn, install, kind, from)? {
            if kind == Kind::Line && !tells_of_trouble(&group.what) {
                continue;
            }
            let what = match kind {
                // A command's name says what was asked of PM: "sync_drive_now".
                Kind::Failed => format!("Failed: {}", group.what.replace('_', " ")),
                Kind::Page => "An error in PM's window".into(),
                Kind::Panic => format!("A part of PM's code gave up, at {}", group.place),
                _ => format!("PM noted: {}", group.what),
            };
            let often = match group.times {
                1 => String::new(),
                n => format!(", {n} times"),
            };
            let mut line = format!("{what}{often}, last {}", day(group.last_at, zone, today));
            if !group.screen.is_empty() {
                line.push_str(&format!(", in {}", group.screen));
            }
            if kind != Kind::Line {
                if let Some(said) = own_words(&group.words) {
                    line.push_str(&format!(". PM said: {said}"));
                }
            }
            for code in codes(&group.words) {
                line.push_str(&format!(". {}", meaning(code)));
            }
            found.push((group.last_at, line));
        }
    }
    for (kind, name) in [
        (Kind::Slow, "Slow"),
        (Kind::Froze, "PM's window stood still"),
    ] {
        let mut groups = store::groups(conn, install, kind, from)?;
        groups.sort_by_key(|g| std::cmp::Reverse(g.total_ms));
        for group in groups.iter().take(SLOW_MOST) {
            let what = group.what.replace('_', " ");
            found.push((
                group.last_at,
                format!(
                    "{name}: {what}, {} times, {} seconds at worst, last {}",
                    group.times,
                    (group.worst_ms + 500) / 1000,
                    day(group.last_at, zone, today)
                ),
            ));
        }
    }
    let cut: Vec<i64> = store::runs(conn, install, from)?
        .into_iter()
        .filter(|run| run.ending == "cut")
        .map(|run| run.began)
        .collect();
    if let Some(last) = cut.iter().max() {
        let often = match cut.len() {
            1 => "once".into(),
            n => format!("{n} times"),
        };
        found.push((
            *last,
            format!(
                "PM stopped without closing {often}, the last time in the run that began {}: a crash, a forced \
                 stop, or the computer went off",
                day(*last, zone, today)
            ),
        ));
    }
    found.sort_by_key(|(at, _)| std::cmp::Reverse(*at));
    Ok(Troubles {
        lines: found.into_iter().map(|(_, line)| line).collect(),
        recorded,
    })
}

impl Troubles {
    /// What fits `typed`, the codes it names first, then the newest of the rest. And what to say where there is
    /// nothing.
    pub fn for_line(
        &self,
        typed: &str,
        question: &Question,
    ) -> (Vec<String>, Option<&'static str>) {
        let mut lines: Vec<String> = codes(&typed.to_uppercase())
            .into_iter()
            .map(meaning)
            .collect();
        let scores = question.scores(&self.lines);
        let mut order: Vec<usize> = (0..self.lines.len()).filter(|i| scores[*i] > 0.0).collect();
        order.sort_by(|a, b| scores[*b].total_cmp(&scores[*a]));
        order.truncate(LINES_MOST - NEWEST);
        for i in 0..self.lines.len().min(NEWEST) {
            if !order.contains(&i) {
                order.push(i);
            }
        }
        lines.extend(order.into_iter().map(|i| self.lines[i].clone()));
        let none = match self.recorded {
            true => "nothing in the last 7 days",
            false => "not known: the person turned PM's record off",
        };
        let note = lines.is_empty().then_some(none);
        (lines, note)
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::own_record::{last_run::Run, Entry};

    fn at(day: u32, hour: u32) -> DateTime<Utc> {
        use chrono::TimeZone;
        Utc.with_ymd_and_hms(2026, 12, day, hour, 0, 0).unwrap()
    }

    fn entry(kind: Kind, what: &str, words: &str, at: DateTime<Utc>) -> Entry {
        Entry {
            kind,
            what: what.into(),
            place: "src/x.rs:7".into(),
            screen: if kind == Kind::Line { "" } else { "settings" }.into(),
            words: words.into(),
            at: at.timestamp(),
            ms: 0,
        }
    }

    #[test]
    fn a_line_about_something_that_goes_wrong_is_known_in_every_language() {
        for yes in [
            "Why didn't Drive sync?",
            "what went wrong this morning",
            "my calendar doesn't update",
            "Warum hängt PM?",
            "Warum geht die Suche nicht",
            "PM में त्रुटि क्यों है?",
            "为什么日历没有同步？",
            "what is sbx-2104",
        ] {
            assert!(asks_about(yes), "{yes}");
        }
        for no in [
            "where are backups?",
            "Wo sind die Backups?",
            "is SBX-9999 a thing",
        ] {
            assert!(!asks_about(no), "{no}");
        }
    }

    #[test]
    fn every_code_of_the_public_list_is_known() {
        let listed = include_str!("../../../ERROR_CODES.md")
            .matches("\n| `")
            .count();
        assert_eq!(meanings().len(), listed);
        assert!(listed > 40);
        assert!(meaning("SBX-3101").contains("sandbox-exec isn't present"));
        assert_eq!(
            codes("unconfined — [SBX-4105], SBX-4105 and MOD-1"),
            ["SBX-4105"]
        );
    }

    /// The one thing that keeps a file's name out of a model's request.
    #[test]
    fn of_an_error_only_what_pm_wrote_is_told() {
        assert!(sentences().len() > 1_000);
        let pieces = at_holes("PM couldn't read {name}: {0} {not a hole}");
        assert_eq!(pieces, ["PM couldn't read ", ": ", " {not a hole}"]);
        assert_eq!(
            held(
                "PM couldn't read Mira's will.pdf: gone {not a hole}",
                &pieces
            )
            .unwrap(),
            ["Mira's will.pdf", "gone"]
        );
        // One of PM's with two holes, and a stranger's words in both.
        let said = "\"Mira's wedding\" is another name for \"Harbour\", so it can't be merged on its own. Delete it \
                    instead.";
        assert_eq!(
            own_words(said).unwrap(),
            "\"…\" is another name for \"…\", so it can't be merged on its own. Delete it instead."
        );
        for strange in [
            "Mira's will.pdf: permission denied",
            "error 403 for mira@example.com",
            "",
        ] {
            assert_eq!(own_words(strange), None, "{strange}");
        }
        // Whatever the sentence, a name in every hole is in none of what is told.
        for sentence in sentences() {
            let said = sentence.pieces.join("Zyxwv Qponm");
            let told = own_words(&said).unwrap_or_default();
            assert!(!told.contains("Zyxwv"), "{said} became {told}");
        }
    }

    #[test]
    fn the_last_days_are_told_without_a_name_of_theirs() {
        let dir = tempfile::tempdir().unwrap();
        let conn = crate::db::open(&dir.path().join("pm.sqlite"), &"00".repeat(32)).unwrap();
        let run = Run::new(at(28, 8).timestamp(), "4.0.0", "linux".into());
        store::write(
            &conn,
            "here",
            &run,
            None,
            None,
            &[
                entry(
                    Kind::Failed,
                    "sync_drive_now",
                    "no luck with Mira's will.pdf",
                    at(29, 7),
                ),
                entry(
                    Kind::Failed,
                    "sync_drive_now",
                    "no luck with Mira's will.pdf",
                    at(29, 9),
                ),
                entry(
                    Kind::Line,
                    "calendar: kept {n} events",
                    "calendar: kept 7 events",
                    at(29, 9),
                ),
                entry(
                    Kind::Line,
                    "sidecar: running unconfined ({why})",
                    "sidecar: running unconfined ([SBX-4101] /home/mira)",
                    at(28, 9),
                ),
                entry(Kind::Panic, "panic", "Mira", at(27, 9)),
                entry(Kind::Did, "open_tab", "", at(29, 9)),
                entry(Kind::Failed, "too_old", "", at(20, 9)),
            ],
        )
        .unwrap();
        let read = |install| lately(&conn, install, true, chrono_tz::UTC, at(29, 10)).unwrap();
        let troubles = read("here");
        assert_eq!(troubles.lines.len(), 3, "{:?}", troubles.lines);
        assert_eq!(
            troubles.lines[0],
            "Failed: sync drive now, 2 times, last today, in settings"
        );
        assert!(troubles.lines[1].starts_with(
            "PM noted: sidecar: running unconfined ({why}), last yesterday. The code SBX-4101 means: Linux: "
        ));
        assert_eq!(
            troubles.lines[2],
            "A part of PM's code gave up, at src/x.rs:7, last Sunday 27 December, in settings"
        );
        assert!(!troubles.lines.concat().to_lowercase().contains("mira"));
        // Another computer's record in a shared store is its own.
        assert!(read("there").lines.is_empty());

        let question = Question::read(
            "why does the sidecar run unconfined?",
            at(29, 10).date_naive(),
        );
        let (lines, note) = troubles.for_line("why does the sidecar run unconfined?", &question);
        assert!(lines[0].contains("sidecar") && lines.len() == 3 && note.is_none());
        let (lines, _) = read("there").for_line("what is sbx-4102?", &question);
        assert!(lines[0].starts_with("The code SBX-4102 means: "));
        let (_, note) = Troubles::default().for_line("why?", &question);
        assert!(note.unwrap().contains("turned PM's record off"));
    }
}
