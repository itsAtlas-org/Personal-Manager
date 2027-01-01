// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

//! What the phone's Health Connect holds, into PM's health store ([`crate::health`], INVARIANTS.md I-51).
//! `Health.kt` asks Android; here is what is asked for, and what becomes of the answers.
//!
//! The first pass reads everything PM may see. From then on Android says what changed, by a token that it
//! forgets after thirty days without use, or when the person allows something else: then everything is read
//! again, which changes nothing where nothing changed. Days come as Health Connect's own sums, so that the
//! steps of a watch and of the phone in the same pocket aren't counted twice.

use chrono::{Days as Plus, NaiveDate};
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};

use crate::error::{Error, Result};
use crate::health::{activity, Batch, DayFigure, Days, Figure, Kind, Record, Sleep, What, Workout};

/// Without the permission for all of it, Android shows an app the thirty days before it was first allowed.
const RECENT: u64 = 29;
const YEARS: usize = 30;
/// Each asks for one more sum.
const DISTANCES: usize = 1_000;

/// Where the next pass goes on. A row of PM's store that the page can't read.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct Place {
    token: String,
    /// What the token was made for.
    allowed: Vec<String>,
}

#[derive(Deserialize)]
struct Told {
    id: String,
    start: i64,
    end: i64,
    offset: i32,
    app: String,
    changed: i64,
    /// Of a sleep: Android's number for each stage, and its seconds.
    stages: Option<Vec<(i64, i64)>>,
    /// Of a workout.
    sport: Option<String>,
    title: Option<String>,
}

#[derive(Deserialize)]
struct Page {
    records: Vec<Told>,
    page: i64,
}

#[derive(Deserialize)]
struct Changes {
    #[serde(default)]
    expired: bool,
    #[serde(default)]
    records: Vec<Told>,
    #[serde(default)]
    gone: Vec<String>,
    first: Option<NaiveDate>,
    #[serde(default)]
    token: String,
    #[serde(default)]
    more: bool,
}

#[derive(Deserialize)]
struct Sums {
    days: Vec<Sum>,
}

#[derive(Deserialize)]
struct Sum {
    day: NaiveDate,
    value: f64,
}

const FIGURES: [(&str, Figure); 11] = [
    ("steps", Figure::Steps),
    ("distance", Figure::Distance),
    ("weight", Figure::Weight),
    ("resting", Figure::RestingHeartRate),
    ("energy", Figure::Energy),
    ("variability", Figure::HeartRateVariability),
    ("breathing", Figure::BreathingRate),
    ("oxygen", Figure::BloodOxygen),
    ("skin", Figure::SkinTemperature),
    ("fat", Figure::BodyFat),
    ("vo2", Figure::Vo2Max),
];
const KINDS: [(&str, Kind); 2] = [("sleep", Kind::Sleep), ("workout", Kind::Workout)];

fn sleep(stages: &[(i64, i64)], told: &Told) -> Sleep {
    let of = |which: &[i64]| {
        let seconds: i64 = stages
            .iter()
            .filter(|(stage, _)| which.contains(stage))
            .map(|(_, s)| s)
            .sum();
        (!stages.is_empty()).then_some(seconds as f64 / 60.0)
    };
    // 2 asleep without saying how, 4 light, 5 deep, 6 dreaming; 1, 3 and 7 awake, in bed or out of it.
    let some = |which| of(which).filter(|minutes| *minutes > 0.0);
    let hour = (told.start + i64::from(told.offset) * 60).rem_euclid(86_400) / 3600;
    Sleep {
        asleep: some(&[2, 4, 5, 6]),
        awake: of(&[1, 3, 7]),
        light: some(&[4]),
        deep: some(&[5]),
        rem: some(&[6]),
        // Health Connect has no word for a nap.
        nap: (10..19).contains(&hour) && told.end - told.start < 4 * 3600,
    }
}

fn record(told: Told) -> Record {
    let what = match (&told.stages, &told.sport) {
        (Some(stages), _) => What::Sleep(sleep(stages, &told)),
        (None, sport) => What::Workout(Workout {
            activity: match sport.as_deref().unwrap_or_default() {
                "other_workout" => "other".into(),
                "stair_climbing_machine" => "stair_climbing".into(),
                named => activity(named),
            },
            title: told.title.clone().filter(|t| !t.trim().is_empty()),
            ..Workout::default()
        }),
    };
    Record {
        id: told.id,
        start: told.start,
        end: told.end,
        offset: told.offset,
        app: Some(told.app).filter(|a| !a.is_empty()),
        changed: Some(told.changed),
        what,
    }
}

/// One pass over what Health Connect has.
struct Pass<'a> {
    /// `Health.kt`, which waits for Android.
    ask: &'a dyn Fn(Value) -> Result<Value>,
    allowed: Vec<String>,
    /// The day after today, which is still going on.
    end: NaiveDate,
    batch: Batch,
}

fn plain<T: serde::de::DeserializeOwned>(said: Value) -> Result<T> {
    // No word of the answer goes into an error.
    serde_json::from_value(said)
        .map_err(|_| Error::Other("PM didn't understand Health Connect's answer.".into()))
}

impl Pass<'_> {
    fn may(&self, name: &str) -> bool {
        self.allowed.iter().any(|a| a == name)
    }

    /// The sums of these days, which PM then has whole.
    fn figures(
        &mut self,
        name: &str,
        figure: Figure,
        from: NaiveDate,
        to: NaiveDate,
    ) -> Result<usize> {
        let sums: Sums = plain((self.ask)(json!({ "what": name, "from": from, "to": to }))?)?;
        let had = sums.days.len();
        self.batch
            .days
            .extend(sums.days.into_iter().map(|s| DayFigure {
                day: s.day,
                figure,
                value: Some(s.value),
            }));
        self.batch.whole_figures.push((figure, Days { from, to }));
        Ok(had)
    }

    fn all(&mut self) -> Result<()> {
        let history = self.may("history");
        for (name, figure) in FIGURES {
            if !self.may(name) {
                continue;
            }
            if !history {
                self.figures(name, figure, back(self.end, RECENT), self.end)?;
                continue;
            }
            // Back year by year, until there is nothing for three years.
            let (mut to, mut empty) = (self.end, 0);
            for _ in 0..YEARS {
                let from = back(to, 365);
                empty = match self.figures(name, figure, from, to)? {
                    0 => empty + 1,
                    _ => 0,
                };
                if empty == 3 {
                    break;
                }
                to = from;
            }
        }
        let first = back(self.end, if history { YEARS as u64 * 365 } else { RECENT });
        for (name, kind) in KINDS {
            if !self.may(name) {
                continue;
            }
            let from = first.and_time(chrono::NaiveTime::MIN).and_utc().timestamp();
            let mut page = -1;
            loop {
                let got: Page = plain((self.ask)(
                    json!({ "what": name, "from": from, "page": page }),
                )?)?;
                self.batch
                    .records
                    .extend(got.records.into_iter().map(record));
                if got.page < 0 || got.page == page {
                    break;
                }
                page = got.page;
            }
            // A day later than asked for: whatever began before `from` wasn't in the answer.
            let days = Days {
                from: first + Plus::new(2),
                to: self.end + Plus::new(1),
            };
            self.batch.whole_kinds.push((kind, days));
        }
        Ok(())
    }

    /// What changed since `token`, and the next one. None: Android no longer knows it.
    fn since(&mut self, mut token: String) -> Result<Option<String>> {
        let mut first = back(self.end, 2);
        loop {
            let got: Changes = plain((self.ask)(json!({ "what": "changes", "token": token }))?)?;
            if got.expired {
                return Ok(None);
            }
            // It doesn't say what of, nor when it was: the days of a month are added up again.
            if !got.gone.is_empty() {
                first = first.min(back(self.end, RECENT));
            }
            first = got.first.map_or(first, |f| f.min(first));
            self.batch
                .records
                .extend(got.records.into_iter().map(record));
            self.batch.gone.extend(got.gone);
            token = got.token;
            if !got.more {
                break;
            }
        }
        for (name, figure) in FIGURES {
            if !self.may(name) {
                continue;
            }
            let mut from = first;
            while from < self.end {
                let to = (from + Plus::new(365)).min(self.end);
                self.figures(name, figure, from, to)?;
                from = to;
            }
        }
        Ok(Some(token))
    }

    /// How far each workout went, the newest first. Android answers only so many questions in a while.
    fn distances(&mut self) {
        if !self.may("distance") {
            return;
        }
        let ask = self.ask;
        let mut left = DISTANCES;
        self.batch
            .records
            .sort_by_key(|r| std::cmp::Reverse(r.start));
        for r in &mut self.batch.records {
            let (What::Workout(workout), Some(app)) = (&mut r.what, &r.app) else {
                continue;
            };
            let asked =
                ask(json!({ "what": "distance_of", "start": r.start, "end": r.end, "app": app }));
            let Ok(said) = asked else { return };
            workout.distance = said["metres"].as_f64().filter(|m| *m > 0.0);
            left -= 1;
            if left == 0 {
                return;
            }
        }
    }
}

fn back(day: NaiveDate, by: u64) -> NaiveDate {
    day.checked_sub_days(Plus::new(by)).unwrap_or(day)
}

/// Ask Health Connect for what PM doesn't have yet. None when PM may read nothing there.
pub fn read(
    ask: &dyn Fn(Value) -> Result<Value>,
    before: Option<Place>,
    today: NaiveDate,
) -> Result<Option<(Batch, Place)>> {
    let said = ask(json!({ "what": "allowed" }))?;
    let mut allowed: Vec<String> = plain::<Option<_>>(said["allowed"].clone())?.unwrap_or_default();
    allowed.sort();
    if allowed.iter().all(|a| a == "history") {
        return Ok(None);
    }
    let pass = |allowed: &[String]| Pass {
        ask,
        allowed: allowed.to_vec(),
        end: today + Plus::new(1),
        batch: Batch::default(),
    };
    if let Some(before) = before.filter(|b| b.allowed == allowed) {
        let mut pass = pass(&allowed);
        if let Some(token) = pass.since(before.token)? {
            pass.distances();
            return Ok(Some((pass.batch, Place { token, allowed })));
        }
    }
    // First the token, then the reading: what comes meanwhile is told twice rather than never.
    let token = ask(json!({ "what": "token" }))?["token"]
        .as_str()
        .unwrap_or_default()
        .to_string();
    let mut pass = pass(&allowed);
    pass.all()?;
    pass.distances();
    Ok(Some((pass.batch, Place { token, allowed })))
}

#[cfg(mobile)]
pub use commands::*;

#[cfg(mobile)]
mod commands {
    use tauri::{AppHandle, Manager};

    use super::*;
    use crate::health::store::{self, Day, Held, Source, SourceKind};
    use crate::health::together::Session;
    use crate::AppState;

    const PLACE: &str = "phone.health";

    fn here() -> Source {
        Source::only(SourceKind::HealthConnect)
    }

    /// Read what is new in Health Connect. Says whether anything was.
    #[tauri::command]
    pub async fn phone_health_read(app: AppHandle) -> Result<bool> {
        static ONE: tokio::sync::Mutex<()> = tokio::sync::Mutex::const_new(());
        let Ok(_one) = ONE.try_lock() else {
            return Ok(false);
        };
        let state = app.state::<AppState>();
        let epoch = state.store_epoch();
        let before = crate::db::get_setting(&*state.conn()?, PLACE)?
            .and_then(|kept| serde_json::from_str(&kept).ok());
        let asking = app.clone();
        let got = tauri::async_runtime::spawn_blocking(move || {
            let ask = |what| crate::phone::ask::tell(&asking, "health", what);
            read(&ask, before, chrono::Local::now().date_naive())
        })
        .await
        .map_err(|e| Error::Other(e.to_string()))??;
        let Some((batch, place)) = got else {
            return Ok(false);
        };
        let conn = state.conn()?;
        if state.store_epoch() != epoch {
            return Ok(false);
        }
        let taken = store::take(&conn, &here(), &batch, chrono::Utc::now().timestamp())?;
        let place = serde_json::to_string(&place).map_err(|e| Error::Other(e.to_string()))?;
        crate::db::set_setting(&conn, PLACE, &place)?;
        Ok(!taken.is_nothing())
    }

    #[derive(Serialize)]
    pub struct Shown {
        held: Option<Held>,
        days: Vec<Day>,
        sessions: Vec<Session>,
    }

    /// What PM has of the days from `from` to the day before `to`.
    #[tauri::command]
    pub fn phone_health(
        state: tauri::State<'_, AppState>,
        from: NaiveDate,
        to: NaiveDate,
    ) -> Result<Shown> {
        let conn = state.conn()?;
        let days = Days { from, to };
        let held = store::held(&conn)?;
        Ok(Shown {
            held: held
                .into_iter()
                .find(|h| h.kind == SourceKind::HealthConnect),
            days: store::days(&conn, days)?,
            sessions: store::sessions(&conn, days, None)?,
        })
    }

    /// Take what came from Health Connect out of PM. Health Connect keeps its own.
    #[tauri::command]
    pub fn phone_health_forget(state: tauri::State<'_, AppState>) -> Result<()> {
        let conn = state.conn()?;
        store::forget(&conn, &here())?;
        conn.execute("DELETE FROM settings WHERE key = ?1", [PLACE])?;
        Ok(())
    }
}

#[cfg(test)]
#[path = "health_tests.rs"]
mod tests;
