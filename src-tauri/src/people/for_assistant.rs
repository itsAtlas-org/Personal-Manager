// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

//! The one read of the address book the assistant and chat have (I-40), each person as one line with
//! everything PM knows of them: the people who matter now, for the assistant ([`who_matters`], #1441), and
//! the people a question is about, for chat ([`asked_about`], #1442). A mail the assistant helps to write
//! gets much less: what it needs of those it goes to and those it is about ([`for_a_letter`], #1498). Atlas decided on 29-12-2026 that both
//! may read every contact and every detail, on a cloud model as well as a local one, so a line may leave
//! this computer. The Assistant page in Settings says so beside the switches that stop it.
//!
//! `scripts/check-contacts-write-fence.mjs` holds this file to that (rule 10): it writes nothing, it names
//! nothing that reaches the network or a model, and only `assistant/gather.rs`, `assistant/for_chat.rs`,
//! `assistant/letters.rs` and `assistant/memories.rs` ([`about_whom`], #1714) may name it, each for its own functions. A mod and the MCP server still get nothing from here.
//!
//! **Not everybody.** An address book can hold thousands of people. The assistant gets those in the events
//! of the next days, with a birthday soon, seen or added since the last look, those it is time to be in touch
//! with (#1689), or linked to a project that is going on. Chat gets those the question names or describes, and a plain list of names when it asks for
//! one. The others are only counted. Nobody in Trash is either.
//!
//! No contact value reaches a log or an error, and nothing here has a `Debug`.

use std::collections::{BTreeMap, HashMap, HashSet};

use chrono::{Datelike, Days, NaiveDate};
use rusqlite::{params, Connection};

use super::fold::{email_key, fold_key};
use super::partial_date::born_on_in;
use super::{
    in_touch, links, me, name_check, on_tasks, LeapDay, KIND_EMAIL, KIND_NICKNAME, KIND_TO_YOU,
};
use crate::assistant::question::is_written_as_a_name;
use crate::error::Result;

/// How far ahead a birthday counts as soon.
const BIRTHDAY_DAYS: u64 = 14;
/// The most people one bundle reads in full.
const PEOPLE_MOST: usize = 60;
/// The most of them that are only there because it is time to be in touch, the longest overdue first.
const REACH_OUT_MOST: usize = 10;
/// The most people a question gets in full, and of those the most that no name picked out.
const ASKED_MOST: usize = 12;
const DESCRIBED_MOST: usize = 8;
/// The most details, meetings and characters of each that one line takes.
const DETAILS_MOST: usize = 24;
const MEETINGS_MOST: usize = 3;
const VALUE_MOST: usize = 160;
/// The most open tasks on one person's line, and the most people named on a task's.
const TASKS_MOST: usize = 6;
const ON_TASK_MOST: usize = 4;
const NOTES_MOST: usize = 300;

/// Says when there was last a mail with each of these addresses. Whether that may be known is for whoever
/// passes it: one that may not know it finds none (I-47).
type LastMail<'a> = &'a dyn Fn(&[&str]) -> Result<HashMap<String, String>>;

/// What is going on, which decides who matters.
pub struct Now<'a> {
    pub today: NaiveDate,
    /// The guests' addresses and the titles of the events of the next days.
    pub guests: &'a [String],
    pub titles: &'a [String],
    /// The projects that aren't archived.
    pub projects: &'a [String],
    /// The open tasks a line may name, by id and title, in their order.
    pub tasks: &'a [(i64, String)],
    /// The last look, as PM stores an instant. `None` is a first look.
    pub since: Option<&'a str>,
    pub last_mail: LastMail<'a>,
}

/// One person who matters, as a line.
pub struct Known {
    /// 0 is who matters most.
    pub rank: u8,
    /// The one project they are linked to, when it is exactly one.
    pub project: Option<String>,
    /// Their permanent id, which opens their record, and their name.
    pub uid: String,
    pub name: String,
    pub line: String,
}

/// Who matters now, and how many others there are.
pub struct People {
    pub known: Vec<Known>,
    pub others: usize,
}

/// What a question asks of the address book.
pub struct Asked<'a> {
    pub today: NaiveDate,
    /// The message as it was typed, and what stands in for it when it names nobody: "and their number?".
    pub typed: &'a str,
    pub before: Option<&'a str>,
    /// The question is about people, so a name in small letters is a name, and `words` are looked for in
    /// everything PM knows of somebody.
    pub about_people: bool,
    pub words: &'a [String],
    /// The guests' addresses of the events it asks after.
    pub guests: &'a [String],
    /// The days it names, the last one included.
    pub days: Option<(NaiveDate, NaiveDate)>,
    /// List the address book itself, in this order.
    pub list: Option<Order>,
    /// The project whose people it asks for.
    pub project: Option<&'a str>,
    /// The projects a line may name.
    pub projects: &'a [String],
    /// The open tasks a line may name, as in [`Now`].
    pub tasks: &'a [(i64, String)],
    pub last_mail: LastMail<'a>,
}

/// How the address book is listed.
#[derive(Clone, Copy, PartialEq, Eq)]
pub enum Order {
    Name,
    NextBirthday,
    LastSeen,
    LongestAgo,
}

/// Names that are as often a plain word. In small letters, or at the start of a sentence, one of these is
/// a name only in a question about people.
const ALSO_WORDS: &str = "amber april art august autumn baker ball banks bell best bill black bob brown bush \
chance chase christian church cook dawn day dean drew eve faith field fox frank gene grace grant green guy \
hall harry hill holly hope ivy jack jay jean joy june king lance lily little long love mark max may miles \
nick north olive page parks pat pearl penny pierce power price ray rich rob rose ruby sharp skip sky small \
stone strong sue summer victor wade west white will winter wolf wood woods young";

struct Row {
    id: i64,
    uid: String,
    name: String,
    given: Option<String>,
    family: Option<String>,
    born_on: Option<String>,
    leap: Option<LeapDay>,
    met_where: String,
    met_on: Option<String>,
    notes: String,
    added: String,
}

struct Detail {
    kind: String,
    label: String,
    value: String,
    title: Option<String>,
    from: Option<String>,
    to: Option<String>,
}

/// Those who matter now, the most pressing first.
pub fn who_matters(conn: &Connection, now: &Now<'_>) -> Result<People> {
    let rows = everybody(conn)?;
    let you = me::me(conn)?;
    let guests = guests_of(conn, now.guests)?;
    let mail = in_touch::Mail::look(conn, None, now.last_mail)?;
    let named = named_in(conn, &rows, now.titles)?;
    let projects = projects_of(conn, now.projects)?;
    let tasks = tasks_of(conn, now.tasks)?;
    let seen = seen_since(conn, now.since)?;
    let mut overdue = in_touch::reach_out_on(conn, &now.today.to_string(), &mail)?;
    overdue.truncate(REACH_OUT_MOST);
    let overdue: HashSet<i64> = overdue.into_iter().map(|r| r.id).collect();

    let mut chosen: Vec<(u8, String, &Row)> = Vec::new();
    for row in &rows {
        let mut why: Vec<String> = Vec::new();
        let mut rank = u8::MAX;
        let mut because = |of: u8, words: String| {
            rank = rank.min(of);
            why.push(words);
        };
        if you == Some(row.id) {
            because(0, "this is the user".into());
        }
        if guests.contains(&row.id) {
            because(0, "a guest at an event in the next days".into());
        } else if named.contains(&row.id) && you != Some(row.id) {
            because(
                1,
                "their name is in the title of an event in the next days".into(),
            );
        }
        if let Some(day) = row
            .born_on
            .as_deref()
            .and_then(|b| birthday(b, row.leap, now.today))
        {
            because(1, format!("birthday on {day}"));
        }
        if seen.contains(&row.id) {
            because(1, "seen or spoken to since the last look".into());
        } else if now.since.is_some_and(|since| row.added.as_str() >= since) {
            because(2, "added since the last look".into());
        }
        if overdue.contains(&row.id) {
            because(2, "it is time to be in touch with them".into());
        }
        if projects.contains_key(&row.id) {
            because(3, "on a project".into());
        }
        if tasks.contains_key(&row.id) {
            because(3, "on an open task".into());
        }
        if rank < u8::MAX {
            chosen.push((rank, why.join(", "), row));
        }
    }
    chosen.sort_by_key(|(rank, _, _)| *rank);
    chosen.truncate(PEOPLE_MOST);
    let others = rows.len() - chosen.len();

    let mut known = Vec::with_capacity(chosen.len());
    for (rank, why, row) in chosen {
        let theirs = projects.get(&row.id).map(Vec::as_slice).unwrap_or_default();
        known.push(Known {
            rank,
            project: match theirs {
                [one] if rank == 3 => Some(one.clone()),
                _ => None,
            },
            uid: row.uid.clone(),
            name: row.name.clone(),
            line: line_of(conn, row, &why, theirs, tasks.get(&row.id), &mail)?,
        });
    }
    Ok(People { known, others })
}

/// Those a question is about, the surest first, and how many others there are.
pub fn asked_about(conn: &Connection, asked: &Asked<'_>) -> Result<People> {
    let rows = everybody(conn)?;
    let you = me::me(conn)?;
    let theirs = projects_of(conn, asked.projects)?;
    let tasks = tasks_of(conn, asked.tasks)?;
    let mail = in_touch::Mail::look(conn, None, asked.last_mail)?;
    let nicknames = values_of(conn, KIND_NICKNAME)?;

    let mut why: HashMap<i64, (u8, String)> = HashMap::new();
    let mut because = |id: i64, rank: u8, words: &str| {
        why.entry(id).or_insert_with(|| (rank, words.to_owned()));
    };
    let mut named = named_by(&rows, &nicknames, asked.typed, asked.about_people);
    named.extend(yours_by_word(conn, asked.typed)?);
    let own = spaced(&fold_key(asked.typed));
    let about_you = [
        "my number",
        "my phone",
        "my address",
        "my birthday",
        "my own",
    ];
    if let Some(id) = you.filter(|_| about_you.iter().any(|p| own.contains(&format!(" {p} ")))) {
        named.push(id);
    }
    if let Some(before) = asked.before.filter(|_| named.is_empty()) {
        named = named_by(&rows, &nicknames, before, false);
    }
    for id in named {
        because(id, 0, "named in the question");
    }
    for id in guests_of(conn, asked.guests)? {
        because(id, 1, "a guest at an event the question is about");
    }
    if asked.about_people {
        if let Some((from, to)) = asked.days {
            for id in seen_between(conn, from, to)? {
                because(id, 1, "seen or spoken to in those days");
            }
        }
        if let Some(project) = asked.project {
            for (id, _) in theirs
                .iter()
                .filter(|(_, of)| of.iter().any(|p| p == project))
            {
                because(*id, 2, "on this project");
            }
        }
        for id in described_by(conn, &rows, asked.words)? {
            because(id, 2, "what PM knows of them fits the question");
        }
    }

    let mut chosen: Vec<(&Row, u8, String)> = rows
        .iter()
        .filter_map(|r| why.remove(&r.id).map(|(rank, words)| (r, rank, words)))
        .collect();
    chosen.sort_by_key(|(_, rank, _)| *rank);
    // Those over the limit keep their names, so that "which Daniel?" can be asked.
    let over = chosen.split_off(chosen.len().min(ASKED_MOST));

    let mut known = Vec::new();
    let mut told: HashSet<i64> = HashSet::new();
    for (row, rank, words) in &chosen {
        let words = if you == Some(row.id) {
            "this is the user"
        } else {
            words
        };
        let projects = theirs.get(&row.id).map(Vec::as_slice).unwrap_or_default();
        told.insert(row.id);
        known.push(Known {
            rank: *rank,
            project: None,
            uid: row.uid.clone(),
            name: row.name.clone(),
            line: line_of(conn, row, words, projects, tasks.get(&row.id), &mail)?,
        });
    }
    for (row, _, words) in over {
        told.insert(row.id);
        known.push(Known {
            rank: 3,
            project: None,
            uid: row.uid.clone(),
            name: row.name.clone(),
            line: format!("{}: {words}", cut(&row.name, 80)),
        });
    }
    if let Some(order) = asked.list {
        let rest = rows.iter().filter(|r| !told.contains(&r.id)).collect();
        let listed = listed(conn, rest, order, asked.today, &mail)?;
        told.extend(listed.iter().map(|(id, _)| *id));
        let by_id: HashMap<i64, &Row> = rows.iter().map(|r| (r.id, r)).collect();
        known.extend(listed.into_iter().map(|(id, line)| Known {
            rank: 4,
            project: None,
            uid: by_id[&id].uid.clone(),
            name: by_id[&id].name.clone(),
            line,
        }));
    }
    Ok(People {
        others: rows.len() - told.len(),
        known,
    })
}

/// Who each task is for or about, by name, for the task's own line (#1506). Nobody in Trash.
pub fn named_on_tasks(conn: &Connection) -> Result<HashMap<i64, String>> {
    let on = on_tasks::by_task(conn, None)?;
    Ok(on
        .into_iter()
        .map(|(task, people)| {
            let names: Vec<&str> = people.iter().map(|p| p.name.as_str()).collect();
            (task, some_of(&names, ON_TASK_MOST, " and "))
        })
        .collect())
}

/// The first few, each cut to a line's size, and how many more there are.
fn some_of(all: &[&str], most: usize, between: &str) -> String {
    let mut said: Vec<String> = all.iter().take(most).map(|t| cut(t, 80)).collect();
    if all.len() > most {
        said.push(format!("{} more", all.len() - most));
    }
    said.join(between)
}

/// How many people there are, and nothing of any of them.
pub fn how_many(conn: &Connection) -> Result<i64> {
    let n = conn.query_row(
        "SELECT count(*) FROM people WHERE trashed_at IS NULL",
        [],
        |r| r.get(0),
    )?;
    Ok(n)
}

/// Whether a question names somebody in the address book, sure enough to ask whether a chat may look
/// there: by their whole name, by a first name standing alone as a name, and in a question about people by
/// any of what [`asked_about`] goes by.
pub fn names_somebody(conn: &Connection, typed: &str, about_people: bool) -> Result<bool> {
    let rows = everybody(conn)?;
    let folded = fold_key(typed);
    let said = name_check::split(&folded);
    let is_said = |name: &str| name_check::is_in(&fold_key(name), &folded, &said);
    let part = |name: &str| {
        let alone = is_written_as_a_name(name, typed, true);
        // "Tom's number", and not "who is Tom Hanks?", who isn't the Tom in here.
        alone || (about_people && is_said(name) && !is_written_as_a_name(name, typed, false))
    };
    let nicknames = values_of(conn, KIND_NICKNAME)?;
    let named = rows.iter().any(|r| {
        let whole = r.name.trim().contains(' ');
        let first = r.given.as_deref().or((!whole).then_some(r.name.as_str()));
        let known_as = nicknames.get(&r.id).into_iter().flatten();
        (whole && is_said(&r.name))
            || first.is_some_and(part)
            || known_as.map(String::as_str).any(part)
    });
    Ok(named || (about_people && !yours_by_word(conn, typed)?.is_empty()))
}

/// A mail the assistant helps to write (#1498).
pub struct Letter<'a> {
    /// The addresses it goes to.
    pub to: &'a [String],
    /// What the person typed about it.
    pub typed: &'a str,
}

/// Somebody a mail goes to or is about, with as little of them as it needs.
pub struct InLetter {
    pub uid: String,
    pub name: String,
    pub details: Vec<String>,
}

/// The most people one mail is told of.
const LETTER_MOST: usize = 6;

/// Those a mail goes to, by what they are to the user, their nickname and their work, and those the person's words
/// name. A number, an address or a birthday goes along only of whom the words name, and only where they ask for
/// one: "send her Tom's number".
pub fn for_a_letter(conn: &Connection, letter: &Letter<'_>) -> Result<Vec<InLetter>> {
    let rows = everybody(conn)?;
    let you = me::me(conn)?;
    let to = guests_of(conn, letter.to)?;
    let mut named = named_by(&rows, &values_of(conn, KIND_NICKNAME)?, letter.typed, false);
    named.extend(yours_by_word(conn, letter.typed)?);
    let spaced = spaced(&fold_key(letter.typed));
    let says = |words: &[&str]| words.iter().any(|w| spaced.contains(&format!(" {w} ")));
    if let Some(id) = you {
        named.retain(|n| *n != id);
        if says(&["my number", "my phone", "my address", "my birthday"])
            || says(&["my phone number", "my email address", "my new address"])
        {
            named.push(id);
        }
    }
    let email = says(&["email address", "mail address", "e mail address", "s email"]);
    let asked: Vec<&str> = [
        ("phone", says(&["number", "phone", "mobile"])),
        ("email", email),
        ("address", says(&["address", "lives", "live"]) && !email),
    ]
    .into_iter()
    .filter_map(|(kind, is)| is.then_some(kind))
    .collect();
    let birthday = says(&["birthday", "born"]);

    let mut out = Vec::new();
    let is_named = |id: i64| named.contains(&id);
    let first = rows.iter().filter(|r| to.contains(&r.id));
    let then = rows
        .iter()
        .filter(|r| !to.contains(&r.id) && is_named(r.id));
    for row in first.chain(then).take(LETTER_MOST) {
        let mut said = Vec::new();
        if you == Some(row.id) {
            said.push("this is the user".to_owned());
        } else if to.contains(&row.id) {
            said.push("the mail goes to them".to_owned());
        }
        for d in details_of(conn, row.id)? {
            match d.kind.as_str() {
                KIND_TO_YOU => said.push(format!("the user's {}", cut(&d.value, 40))),
                KIND_NICKNAME | "work" => said.push(detail_words(&d)),
                kind if is_named(row.id) && asked.contains(&kind) => said.push(detail_words(&d)),
                _ => {}
            }
        }
        if let Some(born) = row
            .born_on
            .as_ref()
            .filter(|_| birthday && is_named(row.id))
        {
            said.push(format!("born {born}"));
        }
        said.truncate(DETAILS_MOST);
        if !said.is_empty() {
            out.push(InLetter {
                uid: row.uid.clone(),
                name: cut(&row.name, 80),
                details: said,
            });
        }
    }
    Ok(out)
}

/// The people `typed` names, with their mail addresses if they have any, for "email Ann that Thursday works".
/// The person picks where it could be several; no model sees this.
pub fn whom_to_write(conn: &Connection, typed: &str) -> Result<Vec<(String, Vec<String>)>> {
    let rows = everybody(conn)?;
    let mut named = named_by(&rows, &values_of(conn, KIND_NICKNAME)?, typed, true);
    named.extend(yours_by_word(conn, typed)?);
    let you = me::me(conn)?;
    named.retain(|id| you != Some(*id));
    let addresses = values_of(conn, KIND_EMAIL)?;
    let mut out = Vec::new();
    for id in named.into_iter().take(LETTER_MOST) {
        let Some(row) = rows.iter().find(|r| r.id == id) else {
            continue;
        };
        let of = addresses.get(&id).cloned().unwrap_or_default();
        out.push((row.name.clone(), of));
    }
    Ok(out)
}

/// Whom a line the user wants remembered is about. No model sees this.
#[cfg_attr(test, derive(Debug, PartialEq))]
pub enum About {
    /// Nobody in the address book.
    Nobody,
    One(i64),
    /// The name is that of each of these.
    Which(Vec<i64>),
}

/// Who `text` is about: one person by what they are called, or by what they are to the user ("my sister"). Where
/// it names several by names of their own, it is about the first; where one name fits several, PM doesn't choose.
pub fn about_whom(conn: &Connection, text: &str) -> Result<About> {
    let rows = everybody(conn)?;
    let nicknames = values_of(conn, KIND_NICKNAME)?;
    let you = me::me(conn)?;
    let folded = fold_key(text);
    let said = name_check::split(&folded);
    // Each with where in the text they come first, and with what they are called there.
    let mut named: Vec<(usize, i64, HashSet<String>)> = Vec::new();
    for id in named_by(&rows, &nicknames, text, false) {
        let Some(row) = rows.iter().find(|r| r.id == id) else {
            continue;
        };
        let first = (row.given.as_deref()).or_else(|| row.name.split_whitespace().next());
        let known_as = nicknames.get(&id).into_iter().flatten().map(String::as_str);
        let called: HashSet<String> = [Some(row.name.as_str()), first, row.family.as_deref()]
            .into_iter()
            .flatten()
            .chain(known_as)
            .map(fold_key)
            .filter(|key| name_check::is_in(key, &folded, &said))
            .collect();
        let place = called.iter().filter_map(|key| folded.find(key)).min();
        named.push((place.unwrap_or(folded.len()), id, called));
    }
    for (place, id, word) in yours_at(conn, text)? {
        match named.iter_mut().find(|(_, known, _)| *known == id) {
            Some((at, _, called)) => {
                *at = place.min(*at);
                called.insert(word);
            }
            None => named.push((place, id, HashSet::from([word]))),
        }
    }
    named.retain(|(_, id, _)| you != Some(*id));
    named.sort_by_key(|(place, ..)| *place);
    let Some((_, first, of_first)) = named.first() else {
        return Ok(About::Nobody);
    };
    let same: Vec<i64> = named
        .iter()
        .filter(|(_, _, called)| !called.is_disjoint(of_first))
        .map(|(_, id, _)| *id)
        .collect();
    Ok(match same.len() {
        0 | 1 => About::One(*first),
        _ => About::Which(same),
    })
}

/// Whom `text` names: by their whole name, else by a first name, a nickname or a family name. With a whole
/// name in it, the others who share only a part of that name aren't meant.
fn named_by(
    rows: &[Row],
    nicknames: &HashMap<i64, Vec<String>>,
    text: &str,
    about_people: bool,
) -> Vec<i64> {
    let folded = fold_key(text);
    let said = name_check::split(&folded);
    let also_words: HashSet<&str> = ALSO_WORDS.split_whitespace().collect();
    let is_said = |name: &str| {
        let key = fold_key(name);
        name_check::is_in(&key, &folded, &said)
            && (about_people
                || !also_words.contains(key.as_str())
                || is_written_as_a_name(name, text, false))
    };
    let whole: Vec<&Row> = rows
        .iter()
        .filter(|r| r.name.trim().contains(' ') && is_said(&r.name))
        .collect();
    let taken: HashSet<String> = whole
        .iter()
        .flat_map(|r| {
            let key = fold_key(&r.name);
            name_check::split(&key)
                .into_iter()
                .map(str::to_owned)
                .collect::<Vec<_>>()
        })
        .collect();
    let part = |name: &str| !taken.contains(&fold_key(name)) && is_said(name);
    let mut out: Vec<i64> = whole.iter().map(|r| r.id).collect();
    // A first name says more than a family name.
    let by_first = rows.iter().filter(|r| {
        r.given.as_deref().is_some_and(part)
            || (!r.name.trim().contains(' ') && part(&r.name))
            || nicknames
                .get(&r.id)
                .is_some_and(|of| of.iter().any(|n| part(n)))
    });
    out.extend(by_first.map(|r| r.id));
    let by_family = rows.iter().filter(|r| {
        r.family
            .as_deref()
            .is_some_and(|f| f.chars().count() > 2 && part(f))
    });
    out.extend(by_family.map(|r| r.id));
    let mut seen = HashSet::new();
    out.retain(|id| seen.insert(*id));
    out
}

/// Whom the user calls theirs in `text`: "my sister", "my colleagues".
fn yours_by_word(conn: &Connection, text: &str) -> Result<Vec<i64>> {
    let mut out: Vec<i64> = yours_at(conn, text)?
        .into_iter()
        .map(|(_, id, _)| id)
        .collect();
    out.sort_unstable();
    Ok(out)
}

/// The same, each with where in the text that stands and the word.
fn yours_at(conn: &Connection, text: &str) -> Result<Vec<(usize, i64, String)>> {
    let folded = fold_key(text);
    let spaced = spaced(&folded);
    if !spaced.contains(" my ") {
        return Ok(Vec::new());
    }
    let relations = values_of(conn, KIND_TO_YOU)?;
    Ok(relations
        .into_iter()
        .filter_map(|(id, values)| {
            values.iter().find_map(|v| {
                let word = self::spaced(&fold_key(v));
                let word = word.trim();
                let at = ["", "s"]
                    .iter()
                    .find_map(|end| spaced.find(&format!(" my {word}{end} ")));
                at.filter(|_| !word.is_empty())
                    .map(|at| (at, id, format!("my {word}")))
            })
        })
        .collect())
}

/// The words of a folded line as the rules here read them ([`crate::lang`]), one space around each.
fn spaced(folded: &str) -> String {
    let said = crate::lang::in_english(&crate::lang::fold(folded));
    format!(" {} ", name_check::split(&said).join(" "))
}

/// Everybody's values of one kind of detail.
fn values_of(conn: &Connection, kind: &str) -> Result<HashMap<i64, Vec<String>>> {
    let mut stmt = conn.prepare(
        "SELECT person_id, value FROM person_details WHERE kind = ?1 ORDER BY person_id, position, id",
    )?;
    let rows = stmt.query_map([kind], |r| {
        Ok((r.get::<_, i64>(0)?, r.get::<_, String>(1)?))
    })?;
    let mut out: HashMap<i64, Vec<String>> = HashMap::new();
    for row in rows {
        let (id, value) = row?;
        out.entry(id).or_default().push(value);
    }
    Ok(out)
}

/// Those whose work, place, labels, notes or any other detail hold the most of `words`, a few.
fn described_by(conn: &Connection, rows: &[Row], words: &[String]) -> Result<Vec<i64>> {
    if words.is_empty() {
        return Ok(Vec::new());
    }
    let mut text: HashMap<i64, String> = rows
        .iter()
        .map(|r| (r.id, format!("{} / {} / {}", r.name, r.met_where, r.notes)))
        .collect();
    let mut stmt = conn.prepare(
        "SELECT person_id, label || ' ' || value || ' ' || COALESCE(parts, '') FROM person_details \
         UNION ALL SELECT pl.person_id, l.name FROM person_labels pl \
           JOIN contact_labels l ON l.id = pl.label_id",
    )?;
    let details = stmt.query_map([], |r| Ok((r.get::<_, i64>(0)?, r.get::<_, String>(1)?)))?;
    for row in details {
        let (id, value) = row?;
        if let Some(text) = text.get_mut(&id) {
            text.push_str(" / ");
            text.push_str(&value);
        }
    }
    let mut fits: Vec<(usize, usize, i64)> = Vec::new();
    for (at, row) in rows.iter().enumerate() {
        let folded = fold_key(&text[&row.id]);
        let said = name_check::split(&folded);
        // The question's words are without their plural.
        let singular: Vec<&str> = said
            .iter()
            .map(|w| w.strip_suffix('s').unwrap_or(w))
            .collect();
        let n = words
            .iter()
            .filter(|w| {
                name_check::is_in(w, &folded, &said) || name_check::is_in(w, &folded, &singular)
            })
            .count();
        if n > 0 {
            fits.push((n, at, row.id));
        }
    }
    fits.sort_by_key(|(n, at, _)| (std::cmp::Reverse(*n), *at));
    Ok(fits
        .into_iter()
        .take(DESCRIBED_MOST)
        .map(|(_, _, id)| id)
        .collect())
}

/// Who has something on their timeline in those days.
fn seen_between(conn: &Connection, from: NaiveDate, to: NaiveDate) -> Result<Vec<i64>> {
    let mut stmt = conn.prepare(
        "SELECT DISTINCT ip.person_id FROM interaction_people ip \
           JOIN interactions i ON i.id = ip.interaction_id \
          WHERE substr(i.on_date, 1, 10) BETWEEN ?1 AND ?2 ORDER BY ip.person_id",
    )?;
    let ids = stmt.query_map([from.to_string(), to.to_string()], |r| r.get(0))?;
    Ok(ids.collect::<std::result::Result<_, _>>()?)
}

/// `rows` as short lines, in `order`. Someone without a birthday isn't on a list of birthdays, and is
/// counted with the others.
fn listed(
    conn: &Connection,
    rows: Vec<&Row>,
    order: Order,
    today: NaiveDate,
    mail: &in_touch::Mail,
) -> Result<Vec<(i64, String)>> {
    let name = |r: &Row| cut(&r.name, 80);
    match order {
        Order::Name => Ok(rows.into_iter().map(|r| (r.id, name(r))).collect()),
        Order::NextBirthday => {
            let mut dated: Vec<(NaiveDate, &Row)> = rows
                .into_iter()
                .filter_map(|r| Some((next_birthday(r.born_on.as_deref()?, r.leap, today)?, r)))
                .collect();
            dated.sort_by_key(|(day, _)| *day);
            Ok(dated
                .into_iter()
                .map(|(day, r)| {
                    let born = r.born_on.as_deref().unwrap_or_default();
                    (
                        r.id,
                        format!("{}: born {born}, next birthday {day}", name(r)),
                    )
                })
                .collect())
        }
        Order::LastSeen | Order::LongestAgo => {
            let mut stmt = conn.prepare(
                "SELECT ip.person_id, max(substr(i.on_date, 1, 10)) FROM interaction_people ip \
                   JOIN interactions i ON i.id = ip.interaction_id \
                  WHERE i.kind <> ?1 GROUP BY ip.person_id",
            )?;
            let seen: HashMap<i64, String> = stmt
                .query_map([in_touch::KIND_NOTE], |r| Ok((r.get(0)?, r.get(1)?)))?
                .collect::<std::result::Result<_, _>>()?;
            let asked: HashSet<i64> = rows.iter().map(|r| r.id).collect();
            let mut dated: Vec<(&String, &Row)> = rows
                .into_iter()
                .filter_map(|r| Some((seen.get(&r.id)?, r)))
                .collect();
            dated.sort_by(|a, b| a.0.cmp(b.0));
            if order == Order::LastSeen {
                dated.reverse();
            }
            let mut out: Vec<(i64, String)> = Vec::new();
            // Those the user asked PM to keep an eye on come first, also with nothing logged.
            if order == Order::LongestAgo {
                for r in in_touch::reach_out_on(conn, &today.to_string(), mail)? {
                    if asked.contains(&r.id) {
                        let words = touch_words(&r.in_touch);
                        out.push((r.id, format!("{}: {words}", cut(&r.display_name, 80))));
                    }
                }
            }
            let first: HashSet<i64> = out.iter().map(|(id, _)| *id).collect();
            out.extend(
                dated
                    .into_iter()
                    .filter(|(_, r)| !first.contains(&r.id))
                    .map(|(day, r)| (r.id, format!("{}: last seen or spoken to {day}", name(r)))),
            );
            Ok(out)
        }
    }
}

/// The date of the next birthday, today's included. None where the day or the month isn't known.
fn next_birthday(born_on: &str, answer: Option<LeapDay>, today: NaiveDate) -> Option<NaiveDate> {
    [today.year(), today.year() + 1]
        .into_iter()
        .filter_map(|year| {
            let on = born_on_in(born_on, answer, u16::try_from(year).ok()?)?;
            NaiveDate::from_ymd_opt(year, on.month?.into(), on.day?.into())
        })
        .find(|d| *d >= today)
}

fn everybody(conn: &Connection) -> Result<Vec<Row>> {
    let mut stmt = conn.prepare(
        "SELECT id, display_name, given_name, birthday, met_where, met_on, notes, created_at, leap_day, uid, \
                family_name \
           FROM people WHERE trashed_at IS NULL ORDER BY sort_key, id",
    )?;
    let rows = stmt.query_map([], |r| {
        Ok(Row {
            id: r.get(0)?,
            uid: r.get(9)?,
            name: r.get(1)?,
            given: r.get(2)?,
            born_on: r.get(3)?,
            leap: r
                .get::<_, Option<String>>(8)?
                .and_then(|w| LeapDay::from_word(&w)),
            met_where: r.get(4)?,
            met_on: r.get(5)?,
            notes: r.get(6)?,
            added: r.get(7)?,
            family: r.get(10)?,
        })
    })?;
    Ok(rows.collect::<std::result::Result<_, _>>()?)
}

/// Whose address is among `guests`.
fn guests_of(conn: &Connection, guests: &[String]) -> Result<HashSet<i64>> {
    let mut stmt =
        conn.prepare("SELECT person_id FROM person_details WHERE kind = ?1 AND value_key = ?2")?;
    let mut out = HashSet::new();
    for key in guests
        .iter()
        .map(|g| email_key(g))
        .filter(|k| !k.is_empty())
    {
        for id in stmt.query_map(params![KIND_EMAIL, key], |r| r.get(0))? {
            out.insert(id?);
        }
    }
    Ok(out)
}

/// Whose first name, nickname or whole name is in one of `titles`, as whole words.
fn named_in(conn: &Connection, rows: &[Row], titles: &[String]) -> Result<HashSet<i64>> {
    let text = fold_key(&titles.join(" / "));
    if text.is_empty() {
        return Ok(HashSet::new());
    }
    let said = name_check::split(&text);
    let is_said = |name: &str| name_check::is_in(&fold_key(name), &text, &said);
    let mut out: HashSet<i64> = rows
        .iter()
        .filter(|r| is_said(&r.name) || r.given.as_deref().is_some_and(is_said))
        .map(|r| r.id)
        .collect();
    let mut stmt = conn.prepare("SELECT person_id, value FROM person_details WHERE kind = ?1")?;
    let nicknames = stmt.query_map([KIND_NICKNAME], |r| {
        Ok((r.get::<_, i64>(0)?, r.get::<_, String>(1)?))
    })?;
    for row in nicknames {
        let (id, value) = row?;
        if is_said(&value) {
            out.insert(id);
        }
    }
    Ok(out)
}

/// The projects that are going on, by the people linked to them.
fn projects_of(conn: &Connection, going_on: &[String]) -> Result<HashMap<i64, Vec<String>>> {
    let going_on: HashSet<&str> = going_on.iter().map(String::as_str).collect();
    let mut stmt = conn.prepare(
        "SELECT person_id, project_name FROM person_projects ORDER BY person_id, project_name",
    )?;
    let rows = stmt.query_map([], |r| Ok((r.get::<_, i64>(0)?, r.get::<_, String>(1)?)))?;
    let mut out: HashMap<i64, Vec<String>> = HashMap::new();
    for row in rows {
        let (id, project) = row?;
        if going_on.contains(project.as_str()) {
            out.entry(id).or_default().push(project);
        }
    }
    Ok(out)
}

/// The titles of those of `open` each person is on, in the order given.
fn tasks_of<'a>(
    conn: &Connection,
    open: &'a [(i64, String)],
) -> Result<HashMap<i64, Vec<&'a str>>> {
    let mut out: HashMap<i64, Vec<&str>> = HashMap::new();
    if open.is_empty() {
        return Ok(out);
    }
    let on = on_tasks::by_task(conn, None)?;
    for (task, title) in open {
        for person in on.get(task).into_iter().flatten() {
            out.entry(person.id).or_default().push(title);
        }
    }
    Ok(out)
}

/// Who has something on their timeline that was written down since the last look.
fn seen_since(conn: &Connection, since: Option<&str>) -> Result<HashSet<i64>> {
    let Some(since) = since else {
        return Ok(HashSet::new());
    };
    let mut stmt = conn.prepare(
        "SELECT ip.person_id FROM interaction_people ip \
           JOIN interactions i ON i.id = ip.interaction_id WHERE i.created_at >= ?1",
    )?;
    let ids = stmt.query_map([since], |r| r.get(0))?;
    Ok(ids.collect::<std::result::Result<_, _>>()?)
}

/// The date of the next birthday when it is soon.
fn birthday(born_on: &str, answer: Option<LeapDay>, today: NaiveDate) -> Option<NaiveDate> {
    let last = today.checked_add_days(Days::new(BIRTHDAY_DAYS))?;
    next_birthday(born_on, answer, today).filter(|d| *d <= last)
}

fn cut(text: &str, most: usize) -> String {
    let flat = text.split_whitespace().collect::<Vec<_>>().join(" ");
    if flat.chars().count() <= most {
        return flat;
    }
    let cut: String = flat.chars().take(most - 1).collect();
    format!("{}…", cut.trim_end())
}

/// Everything PM knows of one person, the most useful first, since a small model gets only the start.
fn line_of(
    conn: &Connection,
    row: &Row,
    why: &str,
    projects: &[String],
    tasks: Option<&Vec<&str>>,
    mail: &in_touch::Mail,
) -> Result<String> {
    let details = details_of(conn, row.id)?;
    let mut said: Vec<String> = Vec::new();
    let to_you: Vec<&str> = details
        .iter()
        .filter(|d| d.kind == KIND_TO_YOU)
        .map(|d| d.value.as_str())
        .collect();
    if !to_you.is_empty() {
        said.push(format!(
            "the user's {}",
            cut(&to_you.join(", "), VALUE_MOST)
        ));
    }
    said.push(why.to_owned());
    for r in links::related_to(conn, row.id)?.iter().take(DETAILS_MOST) {
        said.push(related_words(r));
    }
    let labels = labels_of(conn, row.id)?;
    if !labels.is_empty() {
        said.push(format!("labels: {}", cut(&labels.join(", "), VALUE_MOST)));
    }
    if !projects.is_empty() {
        said.push(format!(
            "projects: {}",
            cut(&projects.join(", "), VALUE_MOST)
        ));
    }
    if let Some(tasks) = tasks {
        said.push(format!(
            "open tasks for or about them: {}",
            some_of(tasks, TASKS_MOST, "; ")
        ));
    }
    said.extend(meetings_of(conn, row.id)?);
    if let Some(touch) = in_touch::of(conn, row.id, mail)? {
        said.push(touch_words(&touch));
    }
    if let Some(born) = &row.born_on {
        said.push(format!("born {born}"));
    }
    for d in details
        .iter()
        .filter(|d| d.kind != KIND_TO_YOU)
        .take(DETAILS_MOST)
    {
        said.push(detail_words(d));
    }
    if !row.met_where.trim().is_empty() || row.met_on.is_some() {
        let on = row.met_on.as_deref().unwrap_or_default();
        said.push(format!(
            "first met: {}",
            cut(&format!("{} {on}", row.met_where), VALUE_MOST)
        ));
    }
    if !row.notes.trim().is_empty() {
        said.push(format!("notes: {}", cut(&row.notes, NOTES_MOST)));
    }
    Ok(format!("{}: {}", cut(&row.name, 80), said.join("; ")))
}

/// How often the user wants to be in touch, and when it is time.
fn touch_words(t: &in_touch::InTouch) -> String {
    let last = match &t.last {
        Some(day) if t.mail => format!("last time {day} by mail"),
        Some(day) => format!("last time {day}"),
        None => "nothing logged yet".to_owned(),
    };
    format!(
        "the user wants to be in touch {}, {last}, next by {}",
        t.every.in_words(),
        t.due
    )
}

/// What they are to somebody else, from that person's record.
fn related_words(r: &links::RelatedTo) -> String {
    let what = match r.label.trim() {
        "" => "related".to_owned(),
        label => cut(label, 40),
    };
    match (r.is_me, r.label.trim().is_empty()) {
        (true, true) => "related to the user".to_owned(),
        (true, false) => format!("the user's {what}"),
        (false, true) => format!("related to {}", cut(&r.name, 80)),
        (false, false) => format!("{what} of {}", cut(&r.name, 80)),
    }
}

fn detail_words(d: &Detail) -> String {
    let kind = match d.kind.as_str() {
        "location" => "is now in",
        "web" => "link",
        "former_name" => "former name",
        "custom" => "other",
        "relation" => "related to",
        other => other,
    };
    let mut words = String::from(kind);
    if !d.label.trim().is_empty() {
        words.push_str(&format!(" ({})", cut(&d.label, 40)));
    }
    words.push(' ');
    if let Some(title) = d.title.as_deref().filter(|t| !t.trim().is_empty()) {
        words.push_str(&format!("{} at ", cut(title, 80)));
    }
    words.push_str(&cut(&d.value, VALUE_MOST));
    match (&d.from, &d.to) {
        (Some(from), Some(to)) => words.push_str(&format!(" ({from} to {to})")),
        (Some(from), None) => words.push_str(&format!(" (since {from})")),
        (None, Some(to)) => words.push_str(&format!(" (until {to})")),
        (None, None) => {}
    }
    words
}

fn details_of(conn: &Connection, id: i64) -> Result<Vec<Detail>> {
    let mut stmt = conn.prepare_cached(
        "SELECT kind, label, value, \
                CASE WHEN json_valid(parts) THEN json_extract(parts, '$.title') END, \
                from_date, to_date \
           FROM person_details WHERE person_id = ?1 \
          ORDER BY CASE kind WHEN 'work' THEN 0 WHEN 'location' THEN 1 WHEN 'relation' THEN 2 \
                             WHEN 'phone' THEN 3 WHEN 'email' THEN 4 WHEN 'address' THEN 5 ELSE 6 END, \
                   kind, position, id",
    )?;
    let rows = stmt.query_map([id], |r| {
        Ok(Detail {
            kind: r.get(0)?,
            label: r.get(1)?,
            value: r.get(2)?,
            // A title that isn't text is somebody else's JSON, and no reason to lose the person.
            title: r.get::<_, String>(3).ok(),
            from: r.get(4)?,
            to: r.get(5)?,
        })
    })?;
    Ok(rows.collect::<std::result::Result<_, _>>()?)
}

fn labels_of(conn: &Connection, id: i64) -> Result<Vec<String>> {
    let mut stmt = conn.prepare_cached(
        "SELECT l.name FROM person_labels pl JOIN contact_labels l ON l.id = pl.label_id \
          WHERE pl.person_id = ?1 ORDER BY l.name_key",
    )?;
    let names = stmt.query_map([id], |r| r.get(0))?;
    Ok(names.collect::<std::result::Result<_, _>>()?)
}

/// The last things that happened with them, a day at a time.
fn meetings_of(conn: &Connection, id: i64) -> Result<Vec<String>> {
    let mut stmt = conn.prepare_cached(
        "SELECT i.kind, i.on_date, COALESCE(i.event_title, ''), i.note \
           FROM interaction_people ip JOIN interactions i ON i.id = ip.interaction_id \
          WHERE ip.person_id = ?1 ORDER BY i.on_date DESC, i.id DESC LIMIT ?2",
    )?;
    let rows = stmt.query_map(params![id, MEETINGS_MOST as i64], |r| {
        let (kind, on): (String, String) = (r.get(0)?, r.get(1)?);
        let (title, note): (String, String) = (r.get(2)?, r.get(3)?);
        Ok((kind, on, title, note))
    })?;
    // The same words for the same day and kind once, whatever they were at.
    let mut by_day: BTreeMap<std::cmp::Reverse<String>, Vec<String>> = BTreeMap::new();
    for row in rows {
        let (kind, on, title, note) = row?;
        let about = cut(&[title, note].join(" "), VALUE_MOST);
        let words = match kind.as_str() {
            "call" => "called",
            "message" => "wrote",
            "note" => "note",
            _ => "met",
        };
        by_day
            .entry(std::cmp::Reverse(on))
            .or_default()
            .push([words, &about].join(" ").trim().to_owned());
    }
    Ok(by_day
        .into_iter()
        .map(|(on, what)| format!("{} {}", on.0, what.join(", ")))
        .collect())
}

#[cfg(test)]
#[path = "for_assistant_tests.rs"]
mod tests;
