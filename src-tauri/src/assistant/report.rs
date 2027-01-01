// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

//! The day's plan as a model writes it and as PM keeps it (#1444): what to do today, what the user may have
//! missed, and what only they can answer. Pure apart from the reads at the end: `commands/assistant_report.rs`
//! runs it.
//!
//! **The model writes words, PM draws the page.** A row names what it rests on by the ids of the bundle
//! ([`super::cite`]). PM looks each one up and keeps the thing itself, so an id a model made up is nothing,
//! and a point of the plan or a finding that rests on nothing PM gave is dropped.
//!
//! **A reply that isn't whole is not a plan.** [`read`] refuses one that isn't the JSON that was asked for,
//! or that says nothing PM can use, and then the earlier plan stays.
//!
//! What everything was read from is other people's text as much as the user's, so the words that come back
//! are shown as plain text, never as Markdown.

use std::collections::HashSet;

use chrono::{DateTime, NaiveDate, Utc};
use rusqlite::{Connection, OptionalExtension};
use serde::{Deserialize, Serialize};
use serde_json::json;
use sha2::{Digest, Sha256};

use super::bundle::{data_line, Gathered, Item, Kind};
use super::changes::Draft;
use super::cite::{self, Cited, Target};
use super::drafts;
use crate::app_language::{self, AppLanguage};
use crate::context_budget::est_tokens_upper;
use crate::error::{Error, Result};
use crate::openrouter::{background_user_message, ChatMessage};
use crate::reply_shape::{list_of, object, ReplyShape, DAY_NOTES, DAY_PLAN};

/// The most rows of each list that are kept. The prompt asks for fewer.
const FOCUS_MOST: usize = 6;
const FINDINGS_MOST: usize = 8;
const QUESTIONS_MOST: usize = 4;
/// The most things one row is about, and the most characters it says.
const ABOUT_MOST: usize = 4;
const TEXT_CHARS: usize = 320;
/// The most a first look keeps of one project.
const NOTES_MOST: usize = 6;

/// What a finding is, in the word the model uses for it.
#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum Finding {
    /// Two things that disagree, or are at the same time.
    Clash,
    /// Something that has gone silent.
    Quiet,
    /// Something that is missing or not prepared.
    Gap,
    /// Too much on one day.
    Overload,
    /// A worry that is over.
    Resolved,
}

impl Finding {
    const ALL: [(&'static str, Finding); 5] = [
        ("clash", Finding::Clash),
        ("quiet", Finding::Quiet),
        ("gap", Finding::Gap),
        ("overload", Finding::Overload),
        ("resolved", Finding::Resolved),
    ];
}

/// One thing a row is about.
#[derive(Clone, Serialize, Deserialize)]
pub struct About {
    pub target: Target,
    /// What it was called when the plan was made.
    pub label: String,
}

/// One row of any of the three lists.
#[derive(Clone, Serialize, Deserialize)]
pub struct Row {
    /// The same for the same point in the next plan, so that what the user did about it can be kept by it.
    pub key: String,
    pub text: String,
    /// Why today, for what to do.
    #[serde(default)]
    pub why: Option<String>,
    /// What kind of finding it is; `None` in the other lists.
    #[serde(default)]
    pub finding: Option<Finding>,
    /// It rests on a fact about the world that nothing in PM says.
    #[serde(default)]
    pub check: bool,
    pub about: Vec<About>,
}

/// The three lists.
#[derive(Clone, Default, Serialize, Deserialize)]
pub struct Lists {
    pub focus: Vec<Row>,
    pub findings: Vec<Row>,
    pub questions: Vec<Row>,
}

impl Lists {
    fn is_empty(&self) -> bool {
        self.focus.is_empty() && self.findings.is_empty() && self.questions.is_empty()
    }
}

// --- what is asked ---

const HOW_BEFORE: &str = "\
You are the user's assistant. Once a day you look over their whole personal manager and plan their day. \
Every line about one thing starts with its id in brackets, like [T1]. In \"about\", give the ids of the lines \
a point rests on, exactly as written, the most important first. Never make up an id, and never write one in \
the words themselves.\n\
Write four lists, the most important first:\n\
- focus: what to do today, 5 at most, each about one thing. \"action\" is what to do, starting with a verb. \
\"why\" is one sentence on why it should be today.\n\
- findings: what they may have missed, 6 at most. The kinds: clash (two things are at the same time, or \
disagree, like a task planned after its deadline), quiet (a project or person nothing has happened with for long), gap (something is missing or not \
prepared), overload (too much on one day), resolved (a worry that is over).\n\
- changes: what you would change in their tasks to make the plan and the findings work out, 5 at most. They \
say yes or no to each. The kinds: ";

const HOW_AFTER: &str = ". \"why\" is one sentence. What is no use for a kind stays \"\".\n\
- questions: what only they can answer and you need for the plan, 3 at most.\n\
Say only what the lines say, with the names and dates that matter, and make each point once. A list with \
nothing worth saying stays empty. Speak to them as \"you\", plainly";

/// While PM is in English. In another language the plan is in PM's ([`AppLanguage::asked_for`]).
const HOW_IN_THEIRS: &str = ", in the language of their own lines";

const HOW_CHECK: &str = ". \
\"check\" is \"yes\" when a finding rests on a fact about the world that no line states, such as opening hours \
or a price.";

const FORM_BEFORE: &str = "\
Reply with only JSON in this form, with as many entries in each list as there are points: \
{\"focus\":[{\"about\":[\"T1\"],\"action\":\"<what to do>\",\
\"why\":\"<why today>\"}],\"findings\":[{\"about\":[\"E1\",\"E2\"],\
\"kind\":\"clash\"|\"quiet\"|\"gap\"|\"overload\"|\"resolved\",\"text\":\"<what you found>\",\
\"check\":\"no\"|\"yes\"}],\"changes\":[";

const FORM_AFTER: &str = "],\"questions\":[{\"about\":[\"P1\"],\"text\":\"<the question>\"}]";

/// Asked only when there are lines to pick from ([`super::pick`]).
const HOW_PICK: &str = "\n\
Besides the lists, \"pick\" is the id of the one line under \"Lines for the top of their screen\" that suits today \
best. On a full day that is a quote or a reminder, on a quiet day an idea they could start. When none does, \
it is \"\". Those lines are for this only: they are no part of the plan.";

const FORM_PICK: &str = ",\"pick\":\"Q1\"";

const HOW_ONE: &str = "\
You are the user's assistant, getting to know one of their projects before you plan their day. Every line \
about one thing starts with its id in brackets, like [T1]. Note what matters for planning: what comes next, \
what is late or at risk, what disagrees, what is missing. 6 notes at most, each about one thing, in one plain sentence. In \
\"about\", give the ids of the lines a note rests on, exactly as written. Say only what the lines say.";

const FORM_ONE: &str =
    "Reply with only this JSON: {\"notes\":[{\"about\":[\"T1\"],\"text\":\"<the note>\"}]}.";

fn ask(how: &str, bundle: &str, form: &str) -> Vec<ChatMessage> {
    vec![
        ChatMessage {
            role: "system".into(),
            content: how.into(),
        },
        background_user_message(bundle, form),
    ]
}

/// The one request of a day: the plan, from the text of a bundle, and with `lines` ([`super::pick::written`])
/// also which one of them is the line of the day.
pub fn ask_for_the_day(bundle: &str, lines: Option<&str>) -> Vec<ChatMessage> {
    let (how_pick, form_pick) = lines.map_or(("", ""), |_| (HOW_PICK, FORM_PICK));
    let language = app_language::current();
    let theirs = match language {
        AppLanguage::English => HOW_IN_THEIRS,
        _ => "",
    };
    let how = format!(
        "{HOW_BEFORE}{}{HOW_AFTER}{theirs}{HOW_CHECK}{how_pick}",
        drafts::HOW
    );
    let form = language.within(&format!(
        "{FORM_BEFORE}{}{FORM_AFTER}{form_pick}}}.",
        drafts::FORM
    ));
    language.asked_for(match lines {
        Some(lines) => ask(&how, &format!("{bundle}\n{lines}"), &form),
        None => ask(&how, bundle, &form),
    })
}

/// What [`ask_for_the_day`] says more with `lines` than without, in tokens.
pub fn pick_tokens(lines: &str) -> i64 {
    est_tokens_upper(&format!("{HOW_PICK}{FORM_PICK}{lines}\n"))
}

/// The request of a first look: one project.
pub fn ask_for_a_project(bundle: &str) -> Vec<ChatMessage> {
    let language = app_language::current();
    language.asked_for(ask(HOW_ONE, bundle, &language.within(FORM_ONE)))
}

fn ids() -> serde_json::Value {
    list_of(json!({ "type": "string" }))
}

/// The shape of a day's reply; `with_pick` as [`ask_for_the_day`] was given lines.
pub fn day_shape(with_pick: bool) -> ReplyShape {
    let words = || json!({ "type": "string" });
    let kinds: Vec<&str> = Finding::ALL.iter().map(|(word, _)| *word).collect();
    let mut parts = vec![
        (
            "focus",
            list_of(object(&[
                ("about", ids()),
                ("action", words()),
                ("why", words()),
            ])),
        ),
        (
            "findings",
            list_of(object(&[
                ("about", ids()),
                ("kind", json!({ "enum": kinds })),
                ("text", words()),
                ("check", json!({ "enum": ["no", "yes"] })),
            ])),
        ),
        ("changes", list_of(drafts::shape(ids()))),
        (
            "questions",
            list_of(object(&[("about", ids()), ("text", words())])),
        ),
    ];
    if with_pick {
        parts.push(("pick", words()));
    }
    ReplyShape {
        name: DAY_PLAN,
        schema: object(&parts),
    }
}

pub fn project_shape() -> ReplyShape {
    ReplyShape {
        name: DAY_NOTES,
        schema: object(&[(
            "notes",
            list_of(object(&[
                ("about", ids()),
                ("text", json!({ "type": "string" })),
            ])),
        )]),
    }
}

// --- what comes back ---

/// One row as it was written. Everything may be missing or odd: only some servers hold a model to the
/// shape, so what can't be read is left out rather than failing the row.
#[derive(Default, Deserialize)]
#[serde(default)]
struct Written {
    about: serde_json::Value,
    action: serde_json::Value,
    why: serde_json::Value,
    kind: serde_json::Value,
    text: serde_json::Value,
    check: serde_json::Value,
}

#[derive(Deserialize)]
struct WrittenDay {
    focus: Vec<Written>,
    #[serde(default)]
    findings: Vec<Written>,
    #[serde(default)]
    changes: Vec<serde_json::Value>,
    #[serde(default)]
    questions: Vec<Written>,
}

#[derive(Deserialize)]
struct WrittenNotes {
    notes: Vec<Written>,
}

/// The JSON in a reply that may stand in a code fence or between words.
fn json_in<'a, T: Deserialize<'a>>(reply: &'a str) -> Option<T> {
    let from = reply.find('{')?;
    let to = reply.rfind('}')?;
    serde_json::from_str(reply.get(from..=to)?).ok()
}

/// The shortest name that is looked for in a row's words.
const NAME_LEAST: usize = 4;

/// What the row says it is about, as things PM has: each once, the unknown ones gone. A small model often
/// leaves the ids out and writes the names in full, so then it is what `text` names, in its order.
pub(super) fn about(
    written: &serde_json::Value,
    text: &serde_json::Value,
    refs: &[Cited],
) -> Vec<Cited> {
    let each: Vec<&str> = match written {
        serde_json::Value::Array(all) => all.iter().filter_map(|v| v.as_str()).collect(),
        serde_json::Value::String(one) => one.split([',', ';']).collect(),
        _ => Vec::new(),
    };
    let mut said = HashSet::new();
    let cited: Vec<Cited> = each
        .into_iter()
        .filter_map(cite::read)
        .filter(|id| said.insert(id.clone()))
        .filter_map(|id| refs.iter().find(|r| r.id == id).cloned())
        .take(ABOUT_MOST)
        .collect();
    if cited.is_empty() {
        named_in(text.as_str().unwrap_or_default(), refs)
    } else {
        cited
    }
}

/// The things whose whole name stands in `text`, in the order they do.
fn named_in(text: &str, refs: &[Cited]) -> Vec<Cited> {
    let text = text.to_lowercase();
    let is_word = |c: Option<char>| c.is_some_and(char::is_alphanumeric);
    let mut found: Vec<(usize, &Cited)> = refs
        .iter()
        .filter(|r| r.label.chars().count() >= NAME_LEAST)
        .filter_map(|r| {
            let name = r.label.to_lowercase();
            let (at, _) = text.match_indices(&name).find(|(at, _)| {
                !is_word(text[..*at].chars().next_back())
                    && !is_word(text[at + name.len()..].chars().next())
            })?;
            Some((at, r))
        })
        .collect();
    found.sort_by_key(|(at, _)| *at);
    let each = found.into_iter().map(|(_, r)| r.clone());
    each.take(ABOUT_MOST).collect()
}

/// The words of a row on one line, without ids: one in brackets goes, and one of the row's own that was
/// used as a name ("T3 is late") becomes the name.
pub(super) fn words(written: &serde_json::Value, about: &[Cited]) -> String {
    let text = cite::strip(written.as_str().unwrap_or_default());
    let mut out = String::with_capacity(text.len());
    for piece in text.split_inclusive(|c: char| !c.is_ascii_alphanumeric()) {
        let end = piece
            .char_indices()
            .next_back()
            .filter(|(_, c)| !c.is_ascii_alphanumeric())
            .map_or(piece.len(), |(at, _)| at);
        let (word, after) = piece.split_at(end);
        match about.iter().find(|a| a.id == word) {
            Some(named) => out.push_str(&named.label),
            None => out.push_str(word),
        }
        out.push_str(after);
    }
    data_line(&out, TEXT_CHARS)
}

/// Ten characters that are the same for the same point about the same things. The words change from one
/// plan to the next, so they count only where there is nothing else to go by.
fn key(list: &str, about: &[Cited], text: &str) -> String {
    let mut hash = Sha256::new();
    hash.update(list);
    if about.is_empty() {
        hash.update(text.to_lowercase());
    }
    let mut hrefs: Vec<String> = about.iter().map(|a| a.target.href()).collect();
    hrefs.sort();
    for href in hrefs {
        hash.update([0]);
        hash.update(href);
    }
    hex::encode(hash.finalize())[..10].to_owned()
}

/// The rows of one list, `most` at most: those with words, and with something of PM's behind them where
/// `needs_basis`.
fn rows(
    list: &str,
    written: Vec<Written>,
    refs: &[Cited],
    most: usize,
    needs_basis: bool,
) -> Vec<Row> {
    let mut keys = HashSet::new();
    let mut out = Vec::new();
    for w in written {
        if out.len() == most {
            break;
        }
        let said = if list == "focus" { &w.action } else { &w.text };
        let of = about(&w.about, said, refs);
        let text = words(said, &of);
        if text.is_empty() || (needs_basis && of.is_empty()) {
            continue;
        }
        let finding = (list == "findings").then(|| {
            let word = w.kind.as_str().unwrap_or_default().trim().to_lowercase();
            let known = Finding::ALL.iter().find(|(name, _)| *name == word);
            known.map_or(Finding::Gap, |(_, kind)| *kind)
        });
        let of_kind = finding.map(|f| format!("{list}:{f:?}"));
        let key = key(of_kind.as_deref().unwrap_or(list), &of, &text);
        // The same point about the same things, made twice, or two things to do about one.
        let leads = of.first().filter(|_| list == "focus").map(|a| a.id.clone());
        if !keys.insert(key.clone()) || leads.is_some_and(|id| !keys.insert(id)) {
            continue;
        }
        let why = Some(words(&w.why, &of)).filter(|w| list == "focus" && !w.is_empty());
        let check = w.check.as_bool().unwrap_or(false)
            || w.check
                .as_str()
                .is_some_and(|c| c.trim().eq_ignore_ascii_case("yes"));
        out.push(Row {
            key,
            text,
            why,
            finding,
            check: finding.is_some() && check,
            about: of
                .into_iter()
                .map(|c| About {
                    target: c.target,
                    label: c.label,
                })
                .collect(),
        });
    }
    out
}

/// The plan in `reply` and what it would change, or why it isn't one. `today` is the user's day. A change that
/// can't be read is left out, and a reply with nothing but changes is no plan.
pub fn read(reply: &str, refs: &[Cited], today: NaiveDate) -> Result<(Lists, Vec<Draft>)> {
    let day: WrittenDay = json_in(reply).ok_or_else(|| {
        Error::Other(
            "The model's reply wasn't in the form PM asked for, so it can't be used.".into(),
        )
    })?;
    let lists = Lists {
        focus: rows("focus", day.focus, refs, FOCUS_MOST, true),
        findings: rows("findings", day.findings, refs, FINDINGS_MOST, true),
        questions: rows("questions", day.questions, refs, QUESTIONS_MOST, false),
    };
    if lists.is_empty() {
        return Err(Error::Other(
            "The model's reply named nothing in PM, so it can't be used.".into(),
        ));
    }
    // Each by itself, so an odd one doesn't take the plan or the others with it.
    let changes: Vec<drafts::Written> = day
        .changes
        .into_iter()
        .filter_map(|c| serde_json::from_value(c).ok())
        .collect();
    Ok((lists, drafts::drafts(&changes, refs, today)))
}

/// The line of the day that a reply names, in its own word for it.
pub fn read_pick(reply: &str) -> Option<String> {
    let all: serde_json::Value = json_in(reply)?;
    Some(all.get("pick")?.as_str()?.to_owned())
}

/// The notes of a first look at one project, as lines of the bundle that follows. A reply that can't be read
/// leaves none: the project's own lines are in that bundle too.
pub fn read_notes(reply: &str, project: &str, refs: &[Cited]) -> Vec<Item> {
    let Some(written) = json_in::<WrittenNotes>(reply) else {
        return Vec::new();
    };
    let each = written.notes.into_iter().enumerate().filter_map(|(at, w)| {
        let of = about(&w.about, &w.text, refs);
        let text = words(&w.text, &of);
        let first = of.into_iter().next()?;
        let rank = u8::try_from(at).unwrap_or(u8::MAX);
        let mut item = Item::new(rank, format!("{project}: {text}"));
        item.about = Some(super::bundle::About {
            target: first.target,
            label: first.label,
            id: first.id,
        });
        (!text.is_empty()).then_some(item)
    });
    each.take(NOTES_MOST).collect()
}

/// The section those notes make.
pub fn notes_section(notes: Vec<Item>) -> Gathered {
    Gathered::new(Kind::Notes, notes)
}

// --- how it stands since ---

/// Whether the thing is over since: a task done or gone, a milestone met or gone, an event that has ended, a
/// mail nobody waits for an answer to.
/// The rest is never over.
pub fn is_over(conn: &Connection, target: &Target, now: DateTime<Utc>) -> Result<bool> {
    let state = |sql: &str, id: &dyn rusqlite::ToSql| -> Result<Option<Option<String>>> {
        Ok(conn.query_row(sql, [id], |r| r.get(0)).optional()?)
    };
    Ok(match target {
        Target::Task { id } => {
            let status = state("SELECT status FROM tasks WHERE id = ?1", id)?;
            status.is_none_or(|s| s.as_deref() == Some(crate::tasks::STATUS_DONE))
        }
        Target::Milestone { id, .. } => {
            let met = state("SELECT state FROM project_milestones WHERE id = ?1", id)?;
            met.is_none_or(|s| s.as_deref() == Some("met"))
        }
        Target::Event { id } => {
            let ends = state(
                "SELECT COALESCE(end, start) FROM calendar_events WHERE id = ?1",
                id,
            )?;
            // An all-day event has a date and no instant; the next plan leaves it out.
            ends.flatten()
                .and_then(|at| DateTime::parse_from_rfc3339(&at).ok())
                .is_some_and(|at| at < now)
        }
        Target::Mail { id } => super::mail_today::is_over(conn, *id)?,
        _ => false,
    })
}

#[cfg(test)]
#[path = "report_tests.rs"]
mod tests;
