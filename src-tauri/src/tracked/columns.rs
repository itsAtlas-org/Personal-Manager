// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

//! What the columns of a list look like: which one is the title, the status, the date and the project, what
//! its statuses mean, and which day a date names. Guesses for the person to check, made in code: no model
//! is asked.

use std::collections::BTreeMap;

use chrono::NaiveDate;
use serde::{Deserialize, Serialize};

use super::List;

/// Which column is what, by the columns' names, and what each status means.
#[derive(Clone, Debug, Default, PartialEq, Eq, Serialize, Deserialize)]
pub struct Mapping {
    pub title: String,
    pub status: Option<String>,
    pub date: Option<String>,
    pub project: Option<String>,
    /// A status as the list has it, and PM's word for it (`milestones::STATUSES`). One that isn't here is
    /// guessed ([`progress`]).
    #[serde(default)]
    pub statuses: BTreeMap<String, String>,
}

impl Mapping {
    /// PM's word for what a row says of its progress.
    pub fn progress_of(&self, said: &str) -> &str {
        let said = said.trim();
        match self.statuses.get(said) {
            Some(chosen) => chosen,
            None => progress(said),
        }
    }
}

/// More different values than this, and a column isn't a status: it is a name or a note.
pub const STATUSES_MOST: usize = 30;

const STATUS_NAMES: &[&str] = &[
    "status",
    "state",
    "stage",
    "progress",
    "phase",
    "stand",
    "fortschritt",
    "स्थिति",
    "प्रगति",
    "状态",
    "进度",
    "阶段",
];
/// Columns that only say whether a thing is finished.
const DONE_NAMES: &[&str] = &[
    "done",
    "completed",
    "finished",
    "erledigt",
    "fertig",
    "पूरा",
    "完成",
    "已完成",
];
const DEADLINE_NAMES: &[&str] = &[
    "deadline",
    "due",
    "due date",
    "due by",
    "due on",
    "closing date",
    "apply by",
    "frist",
    "fällig",
    "fällig am",
    "fälligkeit",
    "termin",
    "समय-सीमा",
    "अंतिम तिथि",
    "截止",
    "截止日期",
    "截止时间",
    "到期日",
];
const DATE_NAMES: &[&str] = &["date", "day", "when", "datum", "तारीख", "日期"];
const PROJECT_NAMES: &[&str] = &["project", "projekt", "प्रोजेक्ट", "项目"];
const TITLE_NAMES: &[&str] = &[
    "title",
    "name",
    "task",
    "item",
    "company",
    "role",
    "position",
    "job",
    "book",
    "deal",
    "client",
    "what",
    "titel",
    "aufgabe",
    "firma",
    "stelle",
    "buch",
    "kunde",
    "नाम",
    "शीर्षक",
    "कंपनी",
    "काम",
    "名称",
    "标题",
    "任务",
    "公司",
    "职位",
];

fn fold(text: &str) -> String {
    text.trim()
        .trim_end_matches([':', '?', '*'])
        .trim()
        .to_lowercase()
}

fn is_named(column: &str, names: &[&str]) -> bool {
    names.contains(&fold(column).as_str())
}

/// Whether these columns are of things to follow: one says how far each is, or when it is due. A bare
/// "Date" isn't enough, since a list of what was spent or done has one too.
pub fn look_followed<S: AsRef<str>>(columns: &[S]) -> bool {
    let has = |names: &[&str]| columns.iter().any(|c| is_named(c.as_ref(), names));
    columns.len() > 1 && (has(STATUS_NAMES) || has(DONE_NAMES) || has(DEADLINE_NAMES))
}

const NOT_STARTED: &str = "not_started";
const IN_PROGRESS: &str = "in_progress";
const ALMOST_DONE: &str = "almost_done";
const DONE: &str = crate::milestones::STATUS_DONE;

/// What a status most likely means. Nothing in it is "not started", and a word PM doesn't know is "in
/// progress": something was written there.
pub fn progress(said: &str) -> &'static str {
    const NOT_YET: &[&str] = &[
        "",
        "-",
        "no",
        "false",
        "☐",
        "not started",
        "not yet",
        "to do",
        "todo",
        "to-do",
        "open",
        "new",
        "planned",
        "backlog",
        "wishlist",
        "to apply",
        "not applied",
        "to read",
        "next",
        "nein",
        "offen",
        "neu",
        "geplant",
        "nicht begonnen",
        "zu erledigen",
        "नहीं",
        "शुरू नहीं",
        "नया",
        "बाकी",
        "否",
        "未开始",
        "待办",
        "计划中",
        "待申请",
    ];
    const NEARLY: &[&str] = &[
        "almost done",
        "nearly done",
        "final round",
        "final interview",
        "offer",
        "in review",
        "review",
        "fast fertig",
        "angebot",
        "लगभग पूरा",
        "即将完成",
        "快完成",
    ];
    const OVER: &[&str] = &[
        "done",
        "yes",
        "true",
        "x",
        "✓",
        "✔",
        "✅",
        "☑",
        "complete",
        "completed",
        "finished",
        "closed",
        "resolved",
        "rejected",
        "declined",
        "withdrawn",
        "cancelled",
        "canceled",
        "dropped",
        "abandoned",
        "accepted",
        "offer accepted",
        "offer declined",
        "signed",
        "won",
        "lost",
        "paid",
        "read",
        "shipped",
        "ja",
        "erledigt",
        "fertig",
        "abgeschlossen",
        "abgelehnt",
        "abgesagt",
        "abgebrochen",
        "zurückgezogen",
        "angenommen",
        "gelesen",
        "bezahlt",
        "हाँ",
        "पूरा",
        "हो गया",
        "अस्वीकृत",
        "रद्द",
        "是",
        "完成",
        "已完成",
        "已关闭",
        "已拒绝",
        "已取消",
        "已接受",
    ];
    let said = fold(said);
    let said = said.as_str();
    if NOT_YET.contains(&said) {
        NOT_STARTED
    } else if NEARLY.contains(&said) {
        ALMOST_DONE
    } else if OVER.contains(&said) {
        DONE
    } else {
        IN_PROGRESS
    }
}

/// The mapping PM suggests for a list. `None` when no column has a name that could be the title.
pub fn guess(list: &List, month_first: bool) -> Option<Mapping> {
    let columns = &list.columns;
    let values = |at: usize| list.rows.iter().map(move |r| r.cell(at));
    let first = |names: &[&str]| (0..columns.len()).find(|&i| is_named(&columns[i], names));
    let dated = |at: usize| {
        let filled = values(at).filter(|v| !v.is_empty()).count();
        filled == 0 || days(values(at), month_first).iter().flatten().count() * 2 >= filled
    };
    let status = first(STATUS_NAMES)
        .or_else(|| first(DONE_NAMES))
        .filter(|&at| distinct(values(at)).len() <= STATUSES_MOST);
    let date = first(DEADLINE_NAMES)
        .or_else(|| first(DATE_NAMES))
        .filter(|&at| dated(at));
    let project = first(PROJECT_NAMES);
    let free = |at: &usize| {
        !columns[*at].trim().is_empty() && ![status, date, project].contains(&Some(*at))
    };
    // A column by its name, else the first one that holds mostly words.
    let words = |at: &usize| {
        let filled = values(*at).filter(|v| !v.is_empty()).count();
        let worded = values(*at).filter(|v| v.chars().any(char::is_alphabetic));
        filled > 0 && worded.count() * 2 > filled
    };
    let by_name = |name: &&str| {
        (0..columns.len())
            .filter(free)
            .find(|&i| is_named(&columns[i], &[name]))
    };
    let title = TITLE_NAMES
        .iter()
        .find_map(by_name)
        .or_else(|| (0..columns.len()).filter(free).find(words))
        .or_else(|| (0..columns.len()).find(free))?;
    let named = |at: Option<usize>| at.map(|i| columns[i].clone());
    Some(Mapping {
        title: columns[title].clone(),
        status: named(status),
        date: named(date),
        project: named(project),
        statuses: BTreeMap::new(),
    })
}

/// The different values of a column and how often each is there, the ones of the first rows first.
pub fn distinct<'a>(values: impl Iterator<Item = &'a str>) -> Vec<(&'a str, usize)> {
    let mut found: Vec<(&str, usize)> = Vec::new();
    let mut at = std::collections::HashMap::new();
    for value in values {
        let place = *at.entry(value).or_insert_with(|| {
            found.push((value, 0));
            found.len() - 1
        });
        found[place].1 += 1;
    }
    found
}

/// The day each value of a date column names, as `YYYY-MM-DD`. "3/4/2027" is the third of April or the fourth
/// of March: the column says which, where one of its dates can only be read one way, and else
/// `month_first`, the person's own region.
pub fn days<'a>(values: impl Iterator<Item = &'a str>, month_first: bool) -> Vec<Option<String>> {
    let values: Vec<&str> = values.collect();
    let pairs = values.iter().filter_map(|v| numbers(v));
    let (mut day_leads, mut month_leads) = (false, false);
    for (first, second, _) in pairs {
        day_leads |= first > 12 && second <= 12;
        month_leads |= second > 12 && first <= 12;
    }
    let month_first = match (day_leads, month_leads) {
        (true, false) => false,
        (false, true) => true,
        _ => month_first,
    };
    values
        .into_iter()
        .map(|v| day(v, month_first).map(|d| d.format("%Y-%m-%d").to_string()))
        .collect()
}

/// A date of three numbers with the year last, and nothing but a time after it.
fn numbers(text: &str) -> Option<(u32, u32, i32)> {
    let one = text.split_whitespace().next()?;
    let parts: Vec<&str> = one.split(['/', '-', '.']).collect();
    let [first, second, year] = parts[..] else {
        return None;
    };
    let small = |p: &str| (1..=2).contains(&p.len()).then(|| p.parse().ok()).flatten();
    let year: i32 = match year.len() {
        4 => year.parse().ok()?,
        2 => 2000 + year.parse::<i32>().ok()?,
        _ => return None,
    };
    Some((small(first)?, small(second)?, year))
}

fn day(text: &str, month_first: bool) -> Option<NaiveDate> {
    let text = text.trim();
    if let Some((first, second, year)) = numbers(text) {
        // A dot is only ever written day first.
        let (day, month) = if month_first && !text.contains('.') {
            (second, first)
        } else {
            (first, second)
        };
        return sane(NaiveDate::from_ymd_opt(year, month, day)?);
    }
    // "2027-03-01", "2027-03-01 00:00:00" (a date cell of a spreadsheet) and "2027-03-01T09:00".
    let one = text.split([' ', 'T']).next()?;
    for form in ["%Y-%m-%d", "%Y/%m/%d", "%Y.%m.%d", "%Y年%m月%d日"] {
        if let Ok(day) = NaiveDate::parse_from_str(one, form) {
            return sane(day);
        }
    }
    let plain = text.replace([',', '.'], " ");
    let words: Vec<&str> = plain.split_whitespace().collect();
    // "Mon 1 March 2027": the weekday says nothing new.
    let from = usize::from(words.len() > 3 && words[0].chars().all(char::is_alphabetic));
    let three = words.get(from..from + 3)?.join(" ");
    ["%d %B %Y", "%B %d %Y"]
        .iter()
        .find_map(|form| NaiveDate::parse_from_str(&three, form).ok())
        .and_then(sane)
}

/// A year nobody plans for is a slip or another kind of number.
fn sane(day: NaiveDate) -> Option<NaiveDate> {
    use chrono::Datelike;
    (1970..=2200).contains(&day.year()).then_some(day)
}
