// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

//! When the day's plan is made, what it may cost, and where the last one is kept (#1444). No model and no
//! network: `commands/assistant_report.rs` runs it.
//!
//! **A day begins at the plan's hour**, not at midnight: at 1 in the morning the plan of the evening before
//! still stands. PM makes the new one at that hour if it is running, and otherwise once it is started.
//!
//! **Nothing runs by itself until the user has pressed "Plan my day" once.** That first look reads every
//! project and is the first time the assistant sends anything, so it is theirs to start.
//!
//! Five rows of `settings`, each JSON, and one that can't be read counts as not there.

use chrono::{DateTime, Duration, NaiveDate, Utc};
use chrono_tz::Tz;
use rusqlite::Connection;
use serde::{de::DeserializeOwned, Deserialize, Serialize};

use super::bundle::{data_line, Gathered, Item, Kind};
use super::report::Lists;
use crate::db;
use crate::error::{Error, Result};
use crate::list_plan::{Plan, Rung};
use crate::llm_gateway::{CallMeta, CloudArm, CloudProvider, Provider, RoutePlan};
use crate::mods::ai::{direct_price, model_price, Price};
use crate::openrouter::Usage;

const CHOICES_KEY: &str = "assistant_plan";
const REPORT_KEY: &str = "assistant_report";
const RUNS_KEY: &str = "assistant_plan_runs";
const SPENT_KEY: &str = "assistant_plan_spent";
const PUT_AWAY_KEY: &str = "assistant_plan_put_away";

pub const HOUR_DEFAULT: u32 = 5;
/// The latest hour a day can begin at: a plan of the afternoon isn't a morning's.
pub const HOUR_LATEST: u32 = 11;
/// How often PM tries by itself on one day, and how long it waits in between.
const TRIES_MOST: u32 = 3;
const TRY_AGAIN_MINUTES: i64 = 60;

/// How long a point that was put away stays away, and how many of them are kept.
const PUT_AWAY_DAYS: i64 = 30;
const PUT_AWAY_MOST: usize = 60;

/// What the reply of one request is taken to be, in tokens, when a price is worked out beforehand.
const PLAN_REPLY_TOKENS: i64 = 900;
const NOTES_REPLY_TOKENS: i64 = 350;

/// An instant as it is kept: RFC 3339 text.
#[derive(Clone, Copy, Debug, PartialEq, Serialize, Deserialize)]
#[serde(into = "String", try_from = "String")]
pub struct At(pub DateTime<Utc>);

impl From<At> for String {
    fn from(at: At) -> Self {
        at.0.to_rfc3339()
    }
}

impl TryFrom<String> for At {
    type Error = chrono::ParseError;

    fn try_from(text: String) -> std::result::Result<Self, Self::Error> {
        DateTime::parse_from_rfc3339(&text).map(|at| At(at.with_timezone(&Utc)))
    }
}

#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
#[serde(default)]
pub struct Choices {
    /// The hour the day begins at, 0 to [`HOUR_LATEST`].
    pub hour: u32,
    /// The most the plans may cost in a calendar month, in dollars; `None` is no limit.
    pub limit_usd: Option<f64>,
    /// Mail shows under the plan, and the plan may name what has waited longest ([`super::mail_today`]).
    pub mail: bool,
}

impl Default for Choices {
    fn default() -> Self {
        Self {
            hour: HOUR_DEFAULT,
            limit_usd: None,
            mail: true,
        }
    }
}

/// The last plan that was whole, with what it was made from.
#[derive(Clone, Serialize, Deserialize)]
pub struct Stored {
    /// The day it is for (`YYYY-MM-DD`), as days begin at the plan's hour.
    pub day: String,
    /// When everything was read for it, which is the "last look" of the next.
    pub made_at: At,
    /// When PM last found that nothing had changed since.
    #[serde(default)]
    pub checked_at: Option<At>,
    /// The model that answered, and whether it ran on a server of the user's own.
    pub model: String,
    #[serde(default)]
    pub local: bool,
    /// What it cost in dollars; `None` where no price is known.
    #[serde(default)]
    pub cost_usd: Option<f64>,
    /// Of the facts and the model it was made from.
    pub fingerprint: String,
    pub lists: Lists,
}

/// The tries of one day, so that a model that fails isn't asked all day long.
#[derive(Clone, Debug, Default, PartialEq, Serialize, Deserialize)]
#[serde(default)]
pub struct Runs {
    pub day: String,
    pub tries: u32,
    pub last_at: Option<At>,
    /// Why the last one failed; `None` once one has worked.
    pub error: Option<String>,
    /// How many seconds the model took over the last plan it wrote, for the bar that shows while it writes
    /// the next one.
    pub took_seconds: Option<u32>,
}

/// What the plans have cost in one calendar month.
#[derive(Clone, Debug, Default, PartialEq, Serialize, Deserialize)]
#[serde(default)]
pub struct Spent {
    /// `YYYY-MM`.
    pub month: String,
    pub usd: f64,
    /// Requests no price is known for: `usd` is then the least it can be.
    pub unpriced: u32,
}

fn stored<T: DeserializeOwned>(conn: &Connection, key: &str) -> Result<Option<T>> {
    Ok(db::get_setting(conn, key)?.and_then(|text| serde_json::from_str(&text).ok()))
}

fn store<T: Serialize>(conn: &Connection, key: &str, value: &T) -> Result<()> {
    let text = serde_json::to_string(value)
        .map_err(|e| Error::Other(format!("PM couldn't write down the day's plan: {e}")))?;
    db::set_setting(conn, key, &text)
}

pub fn choices(conn: &Connection) -> Result<Choices> {
    let read: Choices = stored(conn, CHOICES_KEY)?.unwrap_or_default();
    Ok(sensible(read))
}

pub fn set_choices(conn: &Connection, wanted: Choices) -> Result<()> {
    store(conn, CHOICES_KEY, &sensible(wanted))
}

fn sensible(c: Choices) -> Choices {
    Choices {
        hour: c.hour.min(HOUR_LATEST),
        limit_usd: c.limit_usd.filter(|l| l.is_finite() && *l > 0.0),
        mail: c.mail,
    }
}

pub fn last_plan(conn: &Connection) -> Result<Option<Stored>> {
    stored(conn, REPORT_KEY)
}

pub fn keep_plan(conn: &Connection, plan: &Stored) -> Result<()> {
    store(conn, REPORT_KEY, plan)
}

pub fn runs(conn: &Connection) -> Result<Runs> {
    Ok(stored(conn, RUNS_KEY)?.unwrap_or_default())
}

/// Note a try that is about to be made. It is counted before the request leaves, so a PM that is closed in
/// the middle of one doesn't start over without end.
pub fn begin_run(conn: &Connection, day: &str, now: DateTime<Utc>) -> Result<()> {
    let before = runs(conn)?;
    let same_day = before.day == day;
    store(
        conn,
        RUNS_KEY,
        &Runs {
            day: day.to_owned(),
            tries: if same_day { before.tries + 1 } else { 1 },
            last_at: Some(At(now)),
            ..before
        },
    )
}

/// Note how the try ended.
pub fn end_run(conn: &Connection, error: Option<String>) -> Result<()> {
    let runs = Runs {
        error,
        ..runs(conn)?
    };
    store(conn, RUNS_KEY, &runs)
}

/// Note how long the model took over the plan.
pub fn note_took(conn: &Connection, seconds: u32) -> Result<()> {
    let runs = Runs {
        took_seconds: Some(seconds),
        ..runs(conn)?
    };
    store(conn, RUNS_KEY, &runs)
}

// --- what the user put away ---

/// A point under "Worth knowing" or "Only you can say" that the user wants to hear no more of.
#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
pub struct PutAway {
    /// Its [`super::report::Row::key`], which the same point has in the next plan too.
    pub key: String,
    /// What it said, for the model: it may make the point again in other words, about other things.
    pub text: String,
    pub at: At,
}

/// What is put away as of `now`, the newest first.
pub fn put_away(conn: &Connection, now: DateTime<Utc>) -> Result<Vec<PutAway>> {
    let mut all: Vec<PutAway> = stored(conn, PUT_AWAY_KEY)?.unwrap_or_default();
    all.retain(|p| now - p.at.0 < Duration::days(PUT_AWAY_DAYS));
    Ok(all)
}

/// Put the point `key` of the last plan away. Its words are read from the plan, never taken from a window.
pub fn put_point_away(conn: &Connection, key: &str, now: DateTime<Utc>) -> Result<()> {
    let plan = last_plan(conn)?;
    let text = plan.as_ref().and_then(|plan| {
        let mut rows = plan.lists.findings.iter().chain(&plan.lists.questions);
        rows.find(|r| r.key == key).map(|r| r.text.clone())
    });
    let Some(text) = text else {
        return Err(Error::Other(
            "That point isn't in the plan any more.".into(),
        ));
    };
    let mut all = put_away(conn, now)?;
    all.retain(|p| p.key != key);
    all.insert(
        0,
        PutAway {
            key: key.to_owned(),
            text,
            at: At(now),
        },
    );
    all.truncate(PUT_AWAY_MOST);
    store(conn, PUT_AWAY_KEY, &all)
}

/// Undo: the point shows again.
pub fn bring_point_back(conn: &Connection, key: &str, now: DateTime<Utc>) -> Result<()> {
    let mut all = put_away(conn, now)?;
    all.retain(|p| p.key != key);
    store(conn, PUT_AWAY_KEY, &all)
}

/// What the next plan is told of it, or nothing. The words are a model's own of another day, so they go in
/// as data like every other line.
pub fn put_away_section(points: &[PutAway]) -> Option<Gathered> {
    let line = |(at, p): (usize, &PutAway)| {
        Item::new(u8::try_from(at).unwrap_or(u8::MAX), data_line(&p.text, 200))
    };
    let items: Vec<Item> = points.iter().enumerate().map(line).collect();
    (!items.is_empty()).then(|| Gathered {
        note: Some("They know. Don't make these points again, in other words either, unless something new has happened"),
        ..Gathered::new(Kind::PutAway, items)
    })
}

/// The day a plan made at `now` is for.
pub fn plan_day(now: DateTime<Utc>, zone: Tz, hour: u32) -> NaiveDate {
    let local = now.with_timezone(&zone).naive_local();
    (local - Duration::hours(i64::from(hour))).date()
}

/// Whether PM should make a plan by itself now.
pub fn is_due(today: &str, now: DateTime<Utc>, last: Option<&Stored>, runs: &Runs) -> bool {
    // The first one is the user's to ask for.
    let Some(last) = last else { return false };
    if last.day == today {
        return false;
    }
    if runs.day != today {
        return true;
    }
    let waited = runs
        .last_at
        .is_none_or(|at| now - at.0 >= Duration::minutes(TRY_AGAIN_MINUTES));
    runs.tries < TRIES_MOST && waited
}

// --- money ---

/// What one token costs on the model a plan starts with.
#[derive(Clone, Copy, Debug, PartialEq)]
pub enum Rate {
    /// A server of the user's own.
    Free,
    Priced(Price),
    /// No price is known.
    Unknown,
}

impl Rate {
    /// `prompt` and `reply` tokens in dollars; `None` when no price is known.
    pub fn cost(self, prompt: i64, reply: i64) -> Option<f64> {
        match self {
            Rate::Free => Some(0.0),
            Rate::Priced(p) => Some(prompt as f64 * p.prompt + reply as f64 * p.completion),
            Rate::Unknown => None,
        }
    }
}

/// Where a plan starts: the model that is asked first.
pub enum Start<'a> {
    Local,
    Cloud(&'a CloudArm),
    Nowhere,
}

pub fn start_of(plan: &Plan) -> Start<'_> {
    match plan {
        Plan::Route(RoutePlan::Cloud(arm) | RoutePlan::CloudForPower { cloud: arm, .. }) => {
            Start::Cloud(arm)
        }
        Plan::Route(RoutePlan::LocalOnly(_) | RoutePlan::LocalThenCloud { .. }) => Start::Local,
        Plan::Ladder(ladder) => {
            let usable = |r: &&Rung| !matches!(r, Rung::Unusable { .. });
            match ladder.rungs.iter().find(usable) {
                Some(Rung::Local(_)) => Start::Local,
                Some(Rung::Cloud(arm)) => Start::Cloud(arm),
                _ => Start::Nowhere,
            }
        }
    }
}

fn price(conn: &Connection, provider: CloudProvider, model: &str, prompt: i64) -> Option<Price> {
    match provider {
        CloudProvider::OpenRouter => model_price(conn, model),
        direct => direct_price(direct, model, u64::try_from(prompt).unwrap_or(0)),
    }
}

pub fn rate(conn: &Connection, plan: &Plan, prompt: i64) -> Rate {
    match start_of(plan) {
        Start::Local => Rate::Free,
        Start::Cloud(arm) => arm
            .models
            .first()
            .and_then(|model| price(conn, arm.provider, model, prompt))
            .map_or(Rate::Unknown, Rate::Priced),
        Start::Nowhere => Rate::Unknown,
    }
}

/// What a run is likely to cost: `prompts` are the sizes of its requests, the plan's own last. `None` when
/// no price is known.
pub fn estimate(rate: Rate, prompts: &[i64]) -> Option<f64> {
    let (plan, projects) = prompts.split_last()?;
    let first = projects.iter().map(|p| rate.cost(*p, NOTES_REPLY_TOKENS));
    first
        .chain([rate.cost(*plan, PLAN_REPLY_TOKENS)])
        .sum::<Option<f64>>()
}

/// What an answered request did cost: what the provider said, or its tokens at the price PM knows.
pub fn cost_of(conn: &Connection, usage: &Usage, meta: &CallMeta, model: &str) -> Option<f64> {
    if meta.provider == Provider::Local {
        return Some(0.0);
    }
    if usage.cost.is_some() {
        return usage.cost;
    }
    let prompt = usage.prompt_tokens?;
    let price = price(conn, meta.cloud_provider?, model, prompt)?;
    Rate::Priced(price).cost(prompt, usage.completion_tokens?)
}

/// What the plans have cost in `month`.
pub fn spent(conn: &Connection, month: &str) -> Result<Spent> {
    let kept: Option<Spent> = stored(conn, SPENT_KEY)?;
    Ok(kept.filter(|s| s.month == month).unwrap_or(Spent {
        month: month.to_owned(),
        ..Spent::default()
    }))
}

pub fn add_spent(conn: &Connection, month: &str, cost: Option<f64>) -> Result<()> {
    let mut now = spent(conn, month)?;
    match cost {
        Some(usd) => now.usd += usd.max(0.0),
        None => now.unpriced += 1,
    }
    store(conn, SPENT_KEY, &now)
}

/// Why a run may not start: it would pass the limit. A run with no known price may start while the limit
/// isn't reached, as PM can't tell.
pub fn over_limit(limit: Option<f64>, spent: &Spent, estimate: Option<f64>) -> Option<String> {
    let limit = limit?;
    let after = spent.usd + estimate.unwrap_or(0.0);
    (spent.usd >= limit || after > limit).then(|| {
        format!(
            "This would pass your monthly limit of ${limit:.2} for the assistant's plans. They have \
             cost about ${:.2} this month. You can change the limit in Settings, under Assistant.",
            spent.usd
        )
    })
}

#[cfg(test)]
#[path = "daily_tests.rs"]
mod tests;
