// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

//! One day and one walk out of what several sources say of them. Pure.
//!
//! A watch, the phone and Strava may each have the same run, and Google Health may have it from two of
//! them. Nothing is ever added up over sources: a day's figure is one source's, and a run that two of them
//! have is one run. What each source said stays in the store, so taking one source out leaves the others.

use chrono::NaiveDate;
use serde::Serialize;

use super::store::{Source, SourceKind};
use super::{Figure, Record, Sleep, What, Workout};

/// The figure of a day that has it from `said`. One that grows over the day is the largest of them: the
/// others saw less of the day. Any other is the first source's in [`SourceKind`]'s order.
pub fn one_figure(figure: Figure, said: &[(Source, f64)]) -> Option<f64> {
    if figure.grows() {
        return said.iter().map(|(_, v)| *v).reduce(f64::max);
    }
    said.iter()
        .min_by(|(a, _), (b, _)| a.cmp(b))
        .map(|(_, v)| *v)
}

/// A sleep or a workout as PM shows it.
#[derive(Clone, Debug, PartialEq, Serialize)]
pub struct Session {
    pub day: NaiveDate,
    pub start: i64,
    pub end: i64,
    pub offset: i32,
    /// Everywhere it is from, the one its times are from first.
    pub from: Vec<SourceKind>,
    #[serde(flatten)]
    pub what: What,
}

/// Whether two records are one and the same: of one kind, from two places, and at least half of the longer
/// one is in both. A short stroll that a watch noticed during a day's hike is not the hike.
fn are_one(a: &(Source, Record), b: &(Source, Record)) -> bool {
    let ((from_a, a), (from_b, b)) = (a, b);
    if a.what.kind() != b.what.kind() || (from_a == from_b && a.app == b.app) {
        return false;
    }
    let both = a.end.min(b.end) - a.start.max(b.start);
    let longer = (a.end - a.start).max(b.end - b.start);
    both > 0 && 2 * both >= longer
}

/// The records as sessions, newest first.
pub fn fold(mut all: Vec<(Source, Record)>) -> Vec<Session> {
    all.sort_by(|(a, x), (b, y)| (x.start, a, &x.id).cmp(&(y.start, b, &y.id)));
    let mut groups: Vec<Vec<(Source, Record)>> = Vec::new();
    for one in all {
        // It joins a group only if it is the same as everything in it, so that three in a row, each
        // overlapping the next, don't become one.
        let group = groups
            .iter_mut()
            .rev()
            .take(24)
            .find(|g| g.iter().all(|other| are_one(other, &one)));
        match group {
            Some(group) => group.push(one),
            None => groups.push(vec![one]),
        }
    }
    let mut sessions: Vec<Session> = groups.into_iter().filter_map(session).collect();
    sessions.sort_by(|a, b| b.start.cmp(&a.start).then(b.end.cmp(&a.end)));
    sessions
}

/// How much a record says, so that the fullest one leads.
fn says(what: &What) -> usize {
    match what {
        What::Sleep(s) => [s.asleep, s.awake, s.light, s.deep, s.rem]
            .iter()
            .flatten()
            .count(),
        What::Workout(w) => [
            w.moving,
            w.distance,
            w.energy,
            w.climbed,
            w.average_heart_rate,
            w.highest_heart_rate,
            w.steps,
            w.strain,
        ]
        .iter()
        .flatten()
        .count(),
    }
}

fn session(mut group: Vec<(Source, Record)>) -> Option<Session> {
    group.sort_by(|(a, x), (b, y)| {
        says(&y.what)
            .cmp(&says(&x.what))
            .then(a.cmp(b))
            .then(x.id.cmp(&y.id))
    });
    let mut from: Vec<SourceKind> = Vec::new();
    for (source, _) in &group {
        if !from.contains(&source.kind) {
            from.push(source.kind);
        }
    }
    let mut records = group.into_iter().map(|(_, r)| r);
    let first = records.next()?;
    let what = records.fold(first.what.clone(), |what, more| filled(what, more.what));
    Some(Session {
        day: first.day()?,
        start: first.start,
        end: first.end,
        offset: first.offset,
        from,
        what,
    })
}

/// `what`, with what only `more` says.
fn filled(what: What, more: What) -> What {
    match (what, more) {
        (What::Sleep(a), What::Sleep(b)) => {
            // Stages are one measurement: light from one watch and deep from another don't make a night.
            let staged = a.light.is_some() || a.deep.is_some() || a.rem.is_some();
            let (light, deep, rem) = match staged {
                true => (a.light, a.deep, a.rem),
                false => (b.light, b.deep, b.rem),
            };
            What::Sleep(Sleep {
                asleep: a.asleep.or(b.asleep),
                awake: a.awake.or(b.awake),
                light,
                deep,
                rem,
                nap: a.nap && b.nap,
            })
        }
        (What::Workout(a), What::Workout(b)) => What::Workout(Workout {
            activity: match a.activity.as_str() {
                "" | "other" => b.activity,
                _ => a.activity,
            },
            title: a.title.or(b.title),
            moving: a.moving.or(b.moving),
            distance: a.distance.or(b.distance),
            energy: a.energy.or(b.energy),
            climbed: a.climbed.or(b.climbed),
            average_heart_rate: a.average_heart_rate.or(b.average_heart_rate),
            highest_heart_rate: a.highest_heart_rate.or(b.highest_heart_rate),
            steps: a.steps.or(b.steps),
            strain: a.strain.or(b.strain),
        }),
        (what, _) => what,
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn workout(kind: SourceKind, start: i64, minutes: i64, w: Workout) -> (Source, Record) {
        (
            Source::only(kind),
            Record {
                id: format!("{start}"),
                start: 1_770_000_000 + start * 60,
                end: 1_770_000_000 + (start + minutes) * 60,
                offset: 0,
                app: None,
                changed: None,
                what: What::Workout(w),
            },
        )
    }
    fn of(activity: &str) -> Workout {
        Workout {
            activity: activity.into(),
            ..Workout::default()
        }
    }

    #[test]
    fn the_same_run_from_three_places_is_one_run_with_all_that_they_know() {
        let folded = fold(vec![
            workout(
                SourceKind::Strava,
                1,
                50,
                Workout {
                    title: Some("Along the canal".into()),
                    distance: Some(9_800.0),
                    climbed: Some(40.0),
                    ..of("running")
                },
            ),
            workout(
                SourceKind::Google,
                0,
                52,
                Workout {
                    distance: Some(9_700.0),
                    energy: Some(610.0),
                    average_heart_rate: Some(151.0),
                    steps: Some(8_900.0),
                    ..of("other")
                },
            ),
            workout(
                SourceKind::Whoop,
                2,
                49,
                Workout {
                    strain: Some(12.4),
                    ..of("running")
                },
            ),
        ]);
        assert_eq!(folded.len(), 1);
        assert_eq!(
            folded[0].from,
            [SourceKind::Google, SourceKind::Strava, SourceKind::Whoop]
        );
        let What::Workout(w) = &folded[0].what else {
            panic!("a workout")
        };
        assert_eq!(w.distance, Some(9_700.0), "one source's, never added up");
        assert_eq!(w.title.as_deref(), Some("Along the canal"));
        assert_eq!((w.strain, w.climbed), (Some(12.4), Some(40.0)));
        assert_eq!(w.activity, "running");
    }

    #[test]
    fn a_stroll_during_a_hike_and_two_runs_of_one_app_stay_apart() {
        let hike = workout(SourceKind::Strava, 0, 300, of("hiking"));
        let stroll = workout(SourceKind::Google, 30, 12, of("walking"));
        assert_eq!(fold(vec![hike, stroll]).len(), 2);
        let mut a = workout(SourceKind::Strava, 0, 60, of("running"));
        let b = workout(SourceKind::Strava, 5, 55, of("running"));
        assert_eq!(fold(vec![a.clone(), b.clone()]).len(), 2, "both uploaded");
        a.1.app = Some("com.example.watch".into());
        assert_eq!(fold(vec![a, b]).len(), 1, "two apps in one collection");
    }

    #[test]
    fn a_chain_of_overlaps_does_not_become_one() {
        let folded = fold(vec![
            workout(SourceKind::Google, 0, 60, of("walking")),
            workout(SourceKind::Strava, 30, 60, of("walking")),
            workout(SourceKind::Whoop, 60, 60, of("walking")),
        ]);
        assert_eq!(folded.len(), 2);
    }

    #[test]
    fn a_figure_is_one_sources() {
        let said = [
            (Source::only(SourceKind::HealthConnect), 9_000.0),
            (Source::google("mia@example.org"), 7_000.0),
        ];
        assert_eq!(one_figure(Figure::Steps, &said), Some(9_000.0));
        assert_eq!(one_figure(Figure::Weight, &said), Some(7_000.0));
        assert_eq!(one_figure(Figure::Weight, &[]), None);
    }

    #[test]
    fn a_nights_stages_come_from_one_source() {
        let night = |kind, s: Sleep| {
            let (source, mut r) = workout(kind, 0, 480, of(""));
            r.what = What::Sleep(s);
            (source, r)
        };
        let folded = fold(vec![
            night(
                SourceKind::Google,
                Sleep {
                    asleep: Some(430.0),
                    light: Some(300.0),
                    awake: Some(50.0),
                    ..Sleep::default()
                },
            ),
            night(
                SourceKind::Whoop,
                Sleep {
                    deep: Some(90.0),
                    rem: Some(100.0),
                    ..Sleep::default()
                },
            ),
        ]);
        let What::Sleep(s) = &folded[0].what else {
            panic!("a sleep")
        };
        assert_eq!((s.light, s.deep, s.rem), (Some(300.0), None, None));
    }
}
