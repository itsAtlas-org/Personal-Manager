// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

//! Google Health, through its API, at the one address below (INVARIANTS.md I-51). Google Fit's own API takes
//! no new apps, and Google moves its people here; what an app writes into Android's Health Connect comes
//! this way too, once the Google Health app on the phone reads it.
//!
//! Everything PM asks is a read, with a sign-in that Google limits to reading: `GET`s, and the daily totals,
//! which are a `POST` only because the question has a body. PM asks for three permissions and works with
//! whichever the person ticked ([`Parts`]). It never asks for routes, heart traces, cycles or symptoms.
//!
//! **A pass** ([`read`]) first brings the last days up to date, since a watch hands its days over late,
//! then goes back through the years a stretch at a time, newest first. Each stretch is kept with the place it
//! reached, so a pass that is cut off goes on where it was. Where a stretch is empty PM asks what the newest
//! thing before it is, and jumps there, or is done.

use std::collections::HashSet;
use std::time::Duration;

use chrono::{DateTime, Datelike, Days as Step, NaiveDate};
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};

use super::{activity, Batch, DayFigure, Days, Figure, Kind, Record, Sleep, What, Workout};
use crate::error::Error;
use crate::google_refusal::{names_a_usage_limit, says_api_disabled};
use crate::{google, secrets};

/// The one address PM asks. Every question is a path under it.
const API: &str = "https://health.googleapis.com/v4/users/me/";
/// `connector_sources.service` of a Google Health account.
pub const SERVICE: &str = google::HEALTH_SERVICE;
/// The most bytes PM takes of one answer.
const MOST: usize = 24 * 1024 * 1024;
const WAIT: Duration = Duration::from_secs(40);
/// Google allows a person 300 questions a minute, and PM isn't the only one asking.
const PAUSE: Duration = Duration::from_millis(400);
/// A list that never ends is an answer PM doesn't follow.
const MOST_PAGES: usize = 400;
/// The longest stretch some daily totals can be asked for, and the most the others can: six of them.
const FORTNIGHT: u64 = 14;
const STRETCH: u64 = 6 * FORTNIGHT;
/// How far back each look goes, and the first of each day: a watch that was away hands its days over late,
/// and a phone keeps them for a month.
const LATELY: u64 = 2;
const LATE: u64 = 30;
/// Nothing is older. Fitbit began in 2009.
const FIRST: NaiveDate = NaiveDate::from_ymd_opt(2005, 1, 1).expect("a date");

/// Why a pass stopped. What Google wrote goes no further than here.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Trouble {
    SignedOut,
    Offline,
    Busy,
    /// The API isn't turned on in the person's Google Cloud project.
    ApiOff,
    /// The account has never used Google Health.
    NoProfile,
    StoreChanged,
    /// Google said something PM has no word for: the status.
    Odd(u16),
}

pub type Answer<T> = std::result::Result<T, Trouble>;

impl Trouble {
    /// What Settings says. The page looks for "isn't turned on" to put the link to Google's page beside it.
    pub fn words(self) -> String {
        match self {
            Trouble::SignedOut => "PM is signed out of Google Health.".into(),
            Trouble::Offline => "PM can't reach Google Health.".into(),
            Trouble::Busy => "Google Health is busy. PM tries again by itself.".into(),
            Trouble::ApiOff => {
                "The Google Health API isn't turned on in your Google Cloud project. \
                 Turn it on, wait a minute, then sync again."
                    .into()
            }
            Trouble::NoProfile => {
                "This account has no Google Health yet. Open the Google Health app \
                 with it once, then sync again."
                    .into()
            }
            Trouble::StoreChanged => "PM couldn't save what it read.".into(),
            Trouble::Odd(status) => {
                format!("Google Health gave an answer PM can't read ({status}).")
            }
        }
    }
}

/// Where an account's Google Health sign-in is kept: apart from every other one it has.
pub fn token_key(email: &str) -> String {
    secrets::token_key_for("google", SERVICE, email).expect("google/health is a token-bearing pair")
}

/// What the person let PM read. Google's page has a box for each.
#[derive(Clone, Copy, Debug, Default, PartialEq, Eq, Serialize, Deserialize)]
#[serde(default)]
pub struct Parts {
    /// Steps, distance, active minutes, energy, workouts and VO2 max.
    pub activity: bool,
    pub sleep: bool,
    /// Weight, body fat, resting heart rate and how it varies; breathing, blood oxygen and the skin's warmth
    /// asleep.
    pub body: bool,
}

impl Parts {
    pub fn of(granted: &str) -> Parts {
        let has = |scope| google::scope_set_has(granted, scope);
        Parts {
            activity: has(google::HEALTH_ACTIVITY_SCOPE),
            sleep: has(google::HEALTH_SLEEP_SCOPE),
            body: has(google::HEALTH_BODY_SCOPE),
        }
    }

    pub fn is_nothing(self) -> bool {
        self == Parts::default()
    }
}

/// How far PM is with an account (`connector_sources.cursor`).
#[derive(Clone, Debug, Default, PartialEq, Eq, Serialize, Deserialize)]
#[serde(default)]
pub struct Progress {
    pub parts: Parts,
    /// The last day PM read up to.
    pub until: Option<NaiveDate>,
    /// The day PM last looked a month back.
    pub looked_far: Option<NaiveDate>,
    /// Everything from this day on has been read.
    pub back_to: Option<NaiveDate>,
    /// And there is nothing before it.
    pub whole: bool,
}

/// Sends PM's questions: Google, or in the tests a made-up person.
pub trait Ask {
    async fn get(&self, path: &str, query: &[(&str, &str)]) -> Answer<(u16, String)>;
    /// For the daily totals and nothing else.
    async fn total(&self, path: &str, body: &Value) -> Answer<(u16, String)>;
}

/// The real one, with an account's own sign-in.
pub struct Google {
    pub token_key: String,
}

impl Ask for Google {
    async fn get(&self, path: &str, query: &[(&str, &str)]) -> Answer<(u16, String)> {
        tokio::time::sleep(PAUSE).await;
        google::authorized_get_text(&self.token_key, &format!("{API}{path}"), query, MOST, WAIT)
            .await
            .map_err(no_answer)
    }

    async fn total(&self, path: &str, body: &Value) -> Answer<(u16, String)> {
        tokio::time::sleep(PAUSE).await;
        let url = format!("{API}{path}:dailyRollUp");
        google::authorized_post_text(&self.token_key, &url, body, MOST, WAIT)
            .await
            .map_err(no_answer)
    }
}

fn no_answer(e: Error) -> Trouble {
    match e {
        Error::Reauth(_) => Trouble::SignedOut,
        _ => Trouble::Offline,
    }
}

fn answer((status, body): (u16, String)) -> Answer<Value> {
    match status {
        200 if body.trim().is_empty() => Ok(Value::Null),
        200 => serde_json::from_str(&body).map_err(|_| Trouble::Odd(200)),
        204 => Ok(Value::Null),
        400 if body.contains("ACCOUNT_NOT_LINKED") => Err(Trouble::NoProfile),
        401 => Err(Trouble::SignedOut),
        403 if says_api_disabled(&body) => Err(Trouble::ApiOff),
        403 if names_a_usage_limit(&body) => Err(Trouble::Busy),
        // The sign-in doesn't let PM read this (any more).
        403 => Err(Trouble::SignedOut),
        429 | 500..=599 => Err(Trouble::Busy),
        status => Err(Trouble::Odd(status)),
    }
}

/// Whether the account has Google Health at all. Asked once, before it is linked.
pub async fn has_profile(ask: &impl Ask) -> Answer<()> {
    answer(ask.get("identity", &[]).await?).map(drop)
}

// --- a pass ----------------------------------------------------------------------------------------------

/// Bring PM's copy up to `today`, then further back. `keep` saves a stretch with the place PM reached.
pub async fn read(
    ask: &impl Ask,
    progress: Progress,
    today: NaiveDate,
    mut keep: impl FnMut(&Batch, &Progress) -> Answer<()>,
) -> Answer<()> {
    let mut at = progress;
    let after_today = later(today, 1);
    let far = at.looked_far != Some(today);
    let since = match at.until.filter(|_| far) {
        Some(until) => earlier(until.min(today), LATE),
        None if far => earlier(today, STRETCH - 1),
        None => earlier(today, LATELY),
    };
    let mut from = since;
    while from < after_today {
        let days = Days {
            from,
            to: later(from, STRETCH).min(after_today),
        };
        let batch = stretch(ask, at.parts, days).await?;
        from = days.to;
        if from == after_today {
            at.until = Some(today);
            at.looked_far = Some(today);
            at.back_to.get_or_insert(since);
        }
        keep(&batch, &at)?;
    }
    while !at.whole {
        let to = at.back_to.unwrap_or(since);
        let days = Days {
            from: earlier(to, STRETCH).max(FIRST),
            to,
        };
        let batch = match days.from < days.to {
            true => stretch(ask, at.parts, days).await?,
            false => Batch::default(),
        };
        let empty = batch.records.is_empty() && batch.days.is_empty();
        at.back_to = Some(days.from);
        if empty {
            match newest_before(ask, at.parts, days.from).await? {
                Some(day) => at.back_to = Some(later(day, 1)),
                None => at.whole = true,
            }
        }
        keep(&batch, &at)?;
    }
    Ok(())
}

fn later(day: NaiveDate, by: u64) -> NaiveDate {
    day.checked_add_days(Step::new(by)).unwrap_or(day)
}

fn earlier(day: NaiveDate, by: u64) -> NaiveDate {
    day.checked_sub_days(Step::new(by)).unwrap_or(day)
}

/// Everything PM reads of `days`, which are no more than [`STRETCH`].
async fn stretch(ask: &impl Ask, parts: Parts, days: Days) -> Answer<Batch> {
    let mut batch = Batch::default();
    if parts.activity {
        for figure in [Figure::Steps, Figure::Distance] {
            totals(ask, figure, days, &mut batch).await?;
        }
        for figure in [Figure::ActiveMinutes, Figure::Energy] {
            let mut from = days.from;
            while from < days.to {
                let to = later(from, FORTNIGHT).min(days.to);
                totals(ask, figure, Days { from, to }, &mut batch).await?;
                from = to;
            }
        }
        rest_alone(&mut batch);
        sessions(ask, Kind::Workout, days, &mut batch).await?;
        dailies(ask, Figure::Vo2Max, days, &mut batch).await?;
    }
    if parts.sleep {
        sessions(ask, Kind::Sleep, days, &mut batch).await?;
    }
    if parts.body {
        for figure in [Figure::Weight, Figure::BodyFat] {
            totals(ask, figure, days, &mut batch).await?;
        }
        for figure in [
            Figure::RestingHeartRate,
            Figure::HeartRateVariability,
            Figure::BreathingRate,
            Figure::BloodOxygen,
            Figure::SkinTemperature,
        ] {
            dailies(ask, figure, days, &mut batch).await?;
        }
    }
    Ok(batch)
}

/// Google reckons what a body needs at rest for days nobody wore anything. That is no figure of the day.
fn rest_alone(batch: &mut Batch) {
    let worn: HashSet<NaiveDate> = batch
        .days
        .iter()
        .filter(|d| d.figure.grows())
        .map(|d| d.day)
        .collect();
    batch
        .days
        .retain(|d| d.figure != Figure::Energy || worn.contains(&d.day));
}

/// Google's name for the type, and for a filter on it.
fn data_type(figure: Figure) -> &'static str {
    match figure {
        Figure::Steps => "steps",
        Figure::Distance => "distance",
        Figure::ActiveMinutes => "active-minutes",
        Figure::Energy => "total-calories",
        Figure::Weight => "weight",
        Figure::RestingHeartRate => "daily-resting-heart-rate",
        Figure::HeartRateVariability => "daily-heart-rate-variability",
        Figure::BreathingRate => "daily-respiratory-rate",
        Figure::BloodOxygen => "daily-oxygen-saturation",
        Figure::SkinTemperature => "daily-sleep-temperature-derivations",
        Figure::BodyFat => "body-fat",
        Figure::Vo2Max => "daily-vo2-max",
        Figure::Recovery | Figure::Strain => unreachable!("Whoop's own figures"),
    }
}

fn session_type(kind: Kind) -> (&'static str, &'static str) {
    match kind {
        Kind::Workout => ("exercise", "exercise.interval.civil_start_time"),
        // Google filters a sleep by its end, which is the day PM counts it for too.
        Kind::Sleep => ("sleep", "sleep.interval.civil_end_time"),
    }
}

fn between(field: &str, days: Days) -> String {
    format!("{field} >= \"{}\" AND {field} < \"{}\"", days.from, days.to)
}

fn civil(day: NaiveDate) -> Value {
    json!({ "date": { "year": day.year(), "month": day.month(), "day": day.day() } })
}

/// One total for each day, which Google makes of every watch and phone without counting a step twice.
async fn totals(ask: &impl Ask, figure: Figure, days: Days, batch: &mut Batch) -> Answer<()> {
    let path = format!("dataTypes/{}/dataPoints", data_type(figure));
    let mut page: Option<String> = None;
    for _ in 0..MOST_PAGES {
        let mut body = json!({
            "range": { "start": civil(days.from), "end": civil(days.to) },
            "windowSizeDays": 1,
        });
        if let Some(page) = &page {
            body["pageToken"] = json!(page);
        }
        let said = answer(ask.total(&path, &body).await?)?;
        for point in list(&said, "rollupDataPoints") {
            let day = date(&point["civilStartTime"]["date"]);
            if let (Some(day), Some(value)) = (day, total_of(figure, point)) {
                batch.days.push(DayFigure {
                    day,
                    figure,
                    value: Some(value),
                });
            }
        }
        page = next(&said);
        if page.is_none() {
            break;
        }
    }
    batch.whole_figures.push((figure, days));
    Ok(())
}

fn total_of(figure: Figure, point: &Value) -> Option<f64> {
    let some = |v: f64| (v > 0.0).then_some(v);
    match figure {
        Figure::Steps => some(num(&point["steps"]["countSum"])?),
        Figure::Distance => some(num(&point["distance"]["millimetersSum"])? / 1000.0),
        Figure::Energy => some(num(&point["totalCalories"]["kcalSum"])?),
        Figure::Weight => some(num(&point["weight"]["weightGramsAvg"])? / 1000.0),
        Figure::BodyFat => some(num(&point["bodyFat"]["bodyFatPercentageAvg"])?),
        Figure::ActiveMinutes => {
            let levels = list(
                &point["activeMinutes"],
                "activeMinutesRollupByActivityLevel",
            );
            some(
                levels
                    .iter()
                    .filter(|l| {
                        matches!(l["activityLevel"].as_str(), Some("MODERATE" | "VIGOROUS"))
                    })
                    .filter_map(|l| num(&l["activeMinutesSum"]))
                    .sum(),
            )
        }
        _ => None,
    }
}

/// The figures Google already keeps one of for each day.
async fn dailies(ask: &impl Ask, figure: Figure, days: Days, batch: &mut Batch) -> Answer<()> {
    let name = data_type(figure);
    let filter = between(&format!("{}.date", name.replace('-', "_")), days);
    for point in points(ask, name, &filter, None).await? {
        if let Some((day, value)) = daily(figure, &point) {
            batch.days.push(DayFigure {
                day,
                figure,
                value: Some(value),
            });
        }
    }
    batch.whole_figures.push((figure, days));
    Ok(())
}

fn daily(figure: Figure, point: &Value) -> Option<(NaiveDate, f64)> {
    let (of, value) = match figure {
        Figure::RestingHeartRate => ("dailyRestingHeartRate", "beatsPerMinute"),
        Figure::HeartRateVariability => (
            "dailyHeartRateVariability",
            "averageHeartRateVariabilityMilliseconds",
        ),
        Figure::BreathingRate => ("dailyRespiratoryRate", "breathsPerMinute"),
        Figure::BloodOxygen => ("dailyOxygenSaturation", "averagePercentage"),
        Figure::SkinTemperature => (
            "dailySleepTemperatureDerivations",
            "nightlyTemperatureCelsius",
        ),
        Figure::Vo2Max => ("dailyVo2Max", "vo2Max"),
        _ => return None,
    };
    let said = &point[of];
    Some((date(&said["date"])?, num(&said[value])?))
}

async fn sessions(ask: &impl Ask, kind: Kind, days: Days, batch: &mut Batch) -> Answer<()> {
    let (name, field) = session_type(kind);
    let read = points(ask, name, &between(field, days), None).await?;
    batch.records.extend(read.iter().filter_map(|p| match kind {
        Kind::Workout => workout(p),
        Kind::Sleep => sleep(p),
    }));
    batch.whole_kinds.push((kind, days));
    Ok(())
}

/// Everything a filter finds, each thing once: `reconcile` is Google's own merging of what several apps say.
/// `most` stops at the first few.
async fn points(
    ask: &impl Ask,
    data_type: &str,
    filter: &str,
    most: Option<&str>,
) -> Answer<Vec<Value>> {
    let path = format!("dataTypes/{data_type}/dataPoints:reconcile");
    let mut all = Vec::new();
    let mut page = String::new();
    for _ in 0..MOST_PAGES {
        let mut query = vec![("filter", filter)];
        if let Some(most) = most {
            query.push(("pageSize", most));
        }
        if !page.is_empty() {
            query.push(("pageToken", &page));
        }
        let mut said = answer(ask.get(&path, &query).await?)?;
        let more = next(&said);
        if let Some(Value::Array(points)) = said.get_mut("dataPoints").map(Value::take) {
            all.extend(points);
        }
        match more {
            Some(more) if most.is_none() => page = more,
            _ => break,
        }
    }
    Ok(all)
}

/// The day of the newest thing before `day`, of the kinds that say when somebody began wearing something.
async fn newest_before(ask: &impl Ask, parts: Parts, day: NaiveDate) -> Answer<Option<NaiveDate>> {
    if day <= FIRST {
        return Ok(None);
    }
    let before = Days {
        from: FIRST,
        to: day,
    };
    let mut kinds = Vec::new();
    if parts.activity {
        kinds.extend([
            ("steps", "steps.interval.civil_start_time"),
            session_type(Kind::Workout),
        ]);
    }
    if parts.sleep {
        kinds.push(session_type(Kind::Sleep));
    }
    if parts.body {
        kinds.extend([
            ("weight", "weight.sample_time.civil_time"),
            ("daily-resting-heart-rate", "daily_resting_heart_rate.date"),
        ]);
    }
    let mut newest = None;
    for (name, field) in kinds {
        let found = points(ask, name, &between(field, before), Some("1")).await?;
        newest = newest.max(found.first().and_then(day_of).filter(|d| *d < day));
    }
    Ok(newest)
}

/// The day of any of the points [`newest_before`] asks for.
fn day_of(point: &Value) -> Option<NaiveDate> {
    let at = |v: &Value| date(&v["date"]);
    at(&point["steps"]["interval"]["civilStartTime"])
        .or_else(|| workout(point)?.day())
        .or_else(|| sleep(point)?.day())
        .or_else(|| at(&point["weight"]["sampleTime"]["civilTime"]))
        .or_else(|| at(&point["dailyRestingHeartRate"]))
}

// --- Google's answers ------------------------------------------------------------------------------------

/// Google writes whole numbers as text and the others as numbers.
fn num(v: &Value) -> Option<f64> {
    v.as_f64()
        .or_else(|| v.as_str()?.parse().ok())
        .filter(|n: &f64| n.is_finite())
}

fn list<'a>(said: &'a Value, name: &str) -> &'a [Value] {
    said.get(name)
        .and_then(Value::as_array)
        .map(Vec::as_slice)
        .unwrap_or_default()
}

fn next(said: &Value) -> Option<String> {
    let page = said.get("nextPageToken")?.as_str()?;
    (!page.is_empty()).then(|| page.to_string())
}

fn date(v: &Value) -> Option<NaiveDate> {
    let part = |name: &str| v.get(name)?.as_i64();
    NaiveDate::from_ymd_opt(
        i32::try_from(part("year")?).ok()?,
        u32::try_from(part("month")?).ok()?,
        u32::try_from(part("day")?).ok()?,
    )
}

fn at(v: &Value) -> Option<i64> {
    Some(DateTime::parse_from_rfc3339(v.as_str()?).ok()?.timestamp())
}

/// `"3600s"`, `"-12600s"`.
fn seconds(v: &Value) -> Option<f64> {
    v.as_str()?.strip_suffix('s')?.parse().ok()
}

/// The parts of a record that a sleep and a workout share.
fn record(point: &Value, said: &Value, offset: &str, what: What) -> Option<Record> {
    let when = &said["interval"];
    let (start, end) = (at(&when["startTime"])?, at(&when["endTime"])?);
    let named = point["dataPointName"].as_str().unwrap_or_default();
    // The rest of the name is the person's number at Google.
    let id = match named.rsplit('/').next().filter(|id| !id.is_empty()) {
        Some(id) => id.to_string(),
        None => format!("{}:{start}:{end}", what.kind().key()),
    };
    Some(Record {
        id,
        start,
        end,
        offset: (seconds(&when[offset]).unwrap_or(0.0) / 60.0) as i32,
        app: None,
        changed: at(&said["updateTime"]),
        what,
    })
}

fn workout(point: &Value) -> Option<Record> {
    let said = point.get("exercise")?;
    let sums = &said["metricsSummary"];
    let some = |name: &str| num(&sums[name]).filter(|v| *v > 0.0);
    let named = activity(said["exerciseType"].as_str().unwrap_or_default());
    // Google makes the name of every other kind up from the kind.
    let title = (named == "other")
        .then(|| said["displayName"].as_str().map(str::trim))
        .flatten()
        .filter(|t| !t.is_empty() && activity(t) != "other");
    let what = Workout {
        title: title.map(str::to_string),
        activity: named,
        moving: seconds(&said["activeDuration"]).filter(|s| *s > 0.0),
        distance: some("distanceMillimeters").map(|mm| mm / 1000.0),
        energy: some("caloriesKcal"),
        climbed: some("elevationGainMillimeters").map(|mm| mm / 1000.0),
        average_heart_rate: some("averageHeartRateBeatsPerMinute"),
        highest_heart_rate: None,
        steps: some("steps"),
        strain: None,
    };
    record(point, said, "startUtcOffset", What::Workout(what))
}

fn sleep(point: &Value) -> Option<Record> {
    let said = point.get("sleep")?;
    let summary = &said["summary"];
    let stage = |wanted: &str| {
        let summed = list(summary, "stagesSummary")
            .iter()
            .find(|s| s["type"].as_str() == Some(wanted))
            .and_then(|s| num(&s["minutes"]));
        summed.or_else(|| {
            let of_it: f64 = list(said, "stages")
                .iter()
                .filter(|s| s["type"].as_str() == Some(wanted))
                .filter_map(|s| Some((at(&s["endTime"])? - at(&s["startTime"])?) as f64 / 60.0))
                .sum();
            (of_it > 0.0).then_some(of_it)
        })
    };
    let (light, deep, rem) = (stage("LIGHT"), stage("DEEP"), stage("REM"));
    let asleep = num(&summary["minutesAsleep"]).or_else(|| {
        let parts = [light, deep, rem, stage("ASLEEP")];
        parts.iter().flatten().copied().reduce(|a, b| a + b)
    });
    let what = Sleep {
        asleep,
        awake: num(&summary["minutesAwake"]).or_else(|| stage("AWAKE")),
        light,
        deep,
        rem,
        nap: said["metadata"]["nap"].as_bool().unwrap_or(false),
    };
    record(point, said, "endUtcOffset", What::Sleep(what))
}

#[cfg(test)]
#[path = "google_tests.rs"]
mod tests;
