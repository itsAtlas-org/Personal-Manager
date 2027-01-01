// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

//! How the person walked, slept and trained (API 1.18) and how they felt (1.24), for a tab of Atlas's own:
//! `health.read`. The shape is promised in `src/kit/healthData.ts`.
//!
//! **This is the only file of the mod API that may name the health data**, and it only reads (INVARIANTS.md I-51; a
//! test in `health/mod.rs` reads this folder). A mod that may ask can hold no other permission but its storage and
//! its tab (`package::BESIDE_HEALTH_READ`), and nothing here can reach the network.
//!
//! No refusal repeats an argument or a figure, and nothing is logged.

use chrono::NaiveDate;
use serde::Deserialize;
use serde_json::{json, Value};

use super::handlers::within_call_timeout;
use super::{blocking, recheck, still_current, Authorised, Host, ModError, Reply};
use crate::health::{moods, store, Days};

/// The most days one answer covers: two years and some, so that a year can stand beside the one before it.
const MAX_DAYS: i64 = 800;

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct ReadArgs {
    from: String,
    to: String,
}

/// The days asked for, the last one not in them.
fn read_days(args: &Value) -> Result<Days, ModError> {
    let refused =
        || ModError::bad_args("Name a first day and the day after the last, 800 at most.");
    // One way to write a day, and no words of serde's or chrono's, which would repeat what was sent.
    let day = |text: &str| {
        text.parse::<NaiveDate>()
            .ok()
            .filter(|day| day.to_string() == text)
    };
    let ReadArgs { from, to } = ReadArgs::deserialize(args).map_err(|_| refused())?;
    match (day(&from), day(&to)) {
        (Some(from), Some(to)) if (1..=MAX_DAYS).contains(&(to - from).num_days()) => {
            Ok(Days { from, to })
        }
        _ => Err(refused()),
    }
}

/// `health.read({from, to})`: the days' figures, their sleeps, workouts and moods, and where PM has them from.
pub(super) async fn read<H: Host>(
    host: &H,
    auth: &Authorised,
    args: &Value,
) -> Result<Reply, ModError> {
    let days = read_days(args)?;
    let work = {
        let (host, auth) = (host.clone(), auth.clone());
        blocking(move || {
            #[cfg(test)]
            host.at(super::Point::BeforeData);
            let (held, figures, sessions, felt, called) = {
                let conn = host.store().conn().map_err(|_| ModError::locked())?;
                recheck(&host, &conn, &auth)?;
                let all = || -> crate::error::Result<_> {
                    Ok((
                        store::held(&conn)?,
                        store::days(&conn, days)?,
                        store::sessions(&conn, days, None)?,
                        moods::read(&conn, days, moods::WORDS_MOST)?,
                        moods::called(&conn)?,
                    ))
                };
                all().map_err(|_| ModError::internal("the health figures couldn't be read"))?
            };
            // An account's address is nobody's business here: the kind of source is enough.
            let mut sources: Vec<_> = held
                .iter()
                .filter(|h| h.first.is_some())
                .map(|h| h.kind)
                .collect();
            sources.sort_unstable();
            sources.dedup();
            let figures: Vec<Value> = figures
                .iter()
                .map(|d| json!({ "day": d.day, "figures": d.figures }))
                .collect();
            Ok(json!({
                "first": held.iter().filter_map(|h| h.first.as_deref()).min(),
                "last": held.iter().filter_map(|h| h.last.as_deref()).max(),
                "sources": sources,
                "days": figures,
                "sessions": sessions,
                "moods": felt,
                "moodNames": called,
            }))
        })
    };
    let said = within_call_timeout(work).await?;
    still_current(host, auth)?;
    Ok(Reply::value(said))
}
