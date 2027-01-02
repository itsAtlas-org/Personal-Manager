// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

//! Made-up exports, in the shape the real ones are described in.

use std::io::Write;

use zip::write::SimpleFileOptions;
use zip::ZipWriter;

use super::*;
use crate::health::store::{self, Source};
use crate::health::store_testing::{at, day, empty_store};
use crate::health::{Kind, Workout};

fn open(chosen: &[PathBuf], zone: Zone) -> Result<Vec<Found>, Trouble> {
    Ok(open_each(chosen, zone)?.0)
}

/// An hour ahead of UTC, all year.
fn cet(_: i64) -> i32 {
    60
}

fn zip_of(dir: &Path, name: &str, files: &[(&str, &str)]) -> PathBuf {
    let path = dir.join(name);
    let mut zip = ZipWriter::new(File::create(&path).unwrap());
    for (name, text) in files {
        zip.start_file(*name, SimpleFileOptions::default()).unwrap();
        zip.write_all(text.as_bytes()).unwrap();
    }
    zip.finish().unwrap();
    path
}

fn read(files: &[(&str, &str)]) -> Result<Vec<Found>, Trouble> {
    let dir = tempfile::tempdir().unwrap();
    open(&[zip_of(dir.path(), "export.zip", files)], &cet)
}

fn one(files: &[(&str, &str)]) -> Found {
    let mut found = read(files).unwrap();
    assert_eq!(found.len(), 1);
    found.remove(0)
}

fn workout(record: &Record) -> &Workout {
    match &record.what {
        What::Workout(w) => w,
        What::Sleep(_) => panic!("a workout"),
    }
}

fn slept(record: &Record) -> &Sleep {
    match &record.what {
        What::Sleep(s) => s,
        What::Workout(_) => panic!("a sleep"),
    }
}

fn figure(found: &Found, figure: Figure, on: &str) -> Option<f64> {
    let mut days = found.batch.days.iter();
    days.find(|d| d.figure == figure && d.day == day(on))?.value
}

const STRAVA: &str = "Activity ID,Activity Date,Activity Name,Activity Type,Activity Description,\
Elapsed Time,Distance,Max Heart Rate,Relative Effort,Commute,Activity Private Note,Activity Gear,Filename,\
Athlete Weight,Bike Weight,Elapsed Time,Moving Time,Distance,Max Speed,Average Speed,Elevation Gain,\
Max Heart Rate,Average Heart Rate,Calories\n\
901,\"Jan 5, 2024, 6:03:12 AM\",\"Before work, slow\",Run,,1900,5.02,171,,false,private words,,activities/1.fit.gz,\
,,1900.0,1800.0,5020.5,4.1,2.8,41.5,171.0,152.5,388.0\n\
902,not a date,Broken,Run,,60,1,,,,,,,,,60,60,1000,,,,,,\n";

#[test]
fn strava_gives_metres_seconds_and_no_note() {
    let found = one(&[
        ("activities.csv", STRAVA),
        ("profile.csv", "Athlete ID,Email\n1,mia@example.org\n"),
        ("activities/1.gpx", "<gpx>49.1,8.4</gpx>"),
    ]);
    assert_eq!((found.kind, found.unread), (SourceKind::Strava, 1));
    let run = &found.batch.records[0];
    assert_eq!((run.id.as_str(), run.offset), ("901", 60));
    assert_eq!(run.start, at("2024-01-05T06:03:12Z"));
    assert_eq!(run.end - run.start, 1900);
    let w = workout(run);
    assert_eq!(w.activity, "running");
    assert_eq!(w.title.as_deref(), Some("Before work, slow"));
    assert_eq!((w.distance, w.moving), (Some(5020.5), Some(1800.0)));
    assert_eq!((w.climbed, w.energy), (Some(41.5), Some(388.0)));
    assert_eq!(
        (w.average_heart_rate, w.highest_heart_rate),
        (Some(152.5), Some(171.0))
    );
    assert!(!format!("{found:?}").contains("private words"));
}

/// Strava writes the names in the account's language. The places stay.
#[test]
fn a_german_strava_is_read_by_its_places() {
    let german = "Aktivitäts-ID,Aktivitätsdatum,Name der Aktivität,Aktivitätsart,Aktivitätsbeschreibung,\
Verstrichene Zeit,Distanz,Max. Herzfrequenz,Relative Leistung,Arbeitsweg,Private Notiz,Ausrüstung,Dateiname,\
Gewicht,Radgewicht,Verstrichene Zeit,Bewegungszeit,Distanz,Max. Tempo,Tempo,Höhenmeter\n\
77,\"05.01.2024, 06:03:12\",Abendrunde,Radfahrt,,3600,\"20,1\",,,,,,,,,3600.0,3500.0,20100.0,9,5.7,120.0\n";
    let found = one(&[("activities.csv", german)]);
    let ride = workout(&found.batch.records[0]);
    assert_eq!(ride.activity, "biking");
    assert_eq!((ride.distance, ride.climbed), (Some(20100.0), Some(120.0)));
    assert_eq!(found.unread, 0);
}

const CYCLES: &str = "Cycle start time,Cycle end time,Cycle timezone,Recovery score %,\
Resting heart rate (bpm),Heart rate variability (ms),Skin temp (celsius),Blood oxygen %,Day Strain,\
Energy burned (cal),Max HR (bpm),Average HR (bpm),Sleep onset,Wake onset,Asleep duration (min),\
Light sleep duration (min),Deep (SWS) duration (min),REM duration (min),Awake duration (min),\
Respiratory rate (rpm)\n\
2026-02-01 23:30:00,2026-02-02 23:10:00,UTC+01:00,67,52,61,34.1,96,12.4,2480,170,71,\
2026-02-01 23:30:00,2026-02-02 07:00:00,420,200,90,130,30,14.2\n\
2026-02-02 23:10:00,,UTC+01:00,,,,,,3.1,900,120,66,,,,,,,,\n";
const SLEEPS: &str = "Cycle start time,Cycle end time,Cycle timezone,Sleep onset,Wake onset,\
Asleep duration (min),Light sleep duration (min),Deep (SWS) duration (min),REM duration (min),\
Awake duration (min),Nap\n\
2026-02-01 23:30:00,2026-02-02 23:10:00,UTC+01:00,2026-02-01 23:30:00,2026-02-02 07:00:00,420,200,90,130,30,false\n\
2026-02-01 23:30:00,2026-02-02 23:10:00,UTC+01:00,2026-02-02 14:00:00,2026-02-02 14:25:00,22,22,0,0,3,true\n";
const WORKOUTS: &str = "Cycle start time,Cycle end time,Cycle timezone,Workout start time,\
Workout end time,Duration (min),Activity name,Activity Strain,Energy burned (cal),Max HR (bpm),\
Average HR (bpm),Distance (meters),Altitude gain (meters)\n\
2026-02-01 23:30:00,2026-02-02 23:10:00,UTC+01:00,2026-02-02 18:00:00,2026-02-02 18:45:00,45,\
Functional Fitness,11.2,410,168,139,,\n";

#[test]
fn whoop_gives_its_days_sleeps_and_workouts_once() {
    let found = one(&[
        ("my_whoop_data/physiological_cycles.csv", CYCLES),
        ("my_whoop_data/sleeps.csv", SLEEPS),
        ("my_whoop_data/workouts.csv", WORKOUTS),
        (
            "my_whoop_data/journal_entries.csv",
            "Cycle start time,Question text,Answered yes,Notes\n2026-02-01 23:30:00,Had any alcohol?,true,\n",
        ),
    ]);
    assert_eq!((found.kind, found.unread), (SourceKind::Whoop, 0));
    for (which, is) in [
        (Figure::Recovery, 67.0),
        (Figure::RestingHeartRate, 52.0),
        (Figure::HeartRateVariability, 61.0),
        (Figure::Strain, 12.4),
        (Figure::Energy, 2480.0),
        (Figure::SkinTemperature, 34.1),
        (Figure::BloodOxygen, 96.0),
        (Figure::BreathingRate, 14.2),
    ] {
        assert_eq!(figure(&found, which, "2026-02-02"), Some(is), "{which:?}");
    }
    // The evening a new cycle began in belongs to the day after.
    assert_eq!(figure(&found, Figure::Strain, "2026-02-03"), Some(3.1));
    let sleeps: Vec<_> = found
        .batch
        .records
        .iter()
        .filter(|r| r.what.kind() == Kind::Sleep)
        .collect();
    assert_eq!(sleeps.len(), 2, "the night of both tables is one");
    let night = sleeps.iter().find(|r| !slept(r).nap).unwrap();
    assert_eq!(night.start, at("2026-02-01T22:30:00Z"));
    assert_eq!(night.day(), Some(day("2026-02-02")));
    assert_eq!(
        (slept(night).deep, slept(night).rem),
        (Some(90.0), Some(130.0))
    );
    let lift = found
        .batch
        .records
        .iter()
        .find(|r| r.what.kind() == Kind::Workout)
        .unwrap();
    assert_eq!(workout(lift).activity, "strength_training");
    assert_eq!(workout(lift).strain, Some(11.2));
    assert!(!format!("{found:?}").contains("alcohol"));
}

const FIT_DAYS: &str =
    "Date,Move Minutes count,Calories (kcal),Distance (m),Heart Points,Step count,\
Average weight (kg)\n2021-05-01,41,2105.5,5200.25,20,7300,70.5\n2021-05-02,,1600,,,,\n";
const FIT_RUN: &str = r#"{"fitnessActivity":"running","startTime":"2021-05-01T07:00:00.000Z",
"endTime":"2021-05-01T07:30:00Z","duration":"1800s","aggregate":[
{"metricName":"com.google.calories.expended","floatValue":310.5},
{"metricName":"com.google.step_count.delta","intValue":4800},
{"metricName":"com.google.distance.delta","floatValue":5010.0}]}"#;

#[test]
fn google_fit_by_what_stands_in_it_and_not_by_its_folder() {
    let found = one(&[
        ("Takeout/Fit/Tägliche Werte/Tägliche Werte.csv", FIT_DAYS),
        (
            "Takeout/Fit/Alle Sitzungen/2021-05-01T09_00_00+02_00_RUNNING.json",
            FIT_RUN,
        ),
        (
            "Takeout/Fit/Alle Daten/raw.json",
            r#"{"Data Source":"raw","Data Points":[]}"#,
        ),
        (
            "Takeout/Fit/Tägliche Werte/2021-05-01.csv",
            "Start time,End time,Step count\n00:00,00:15,12\n",
        ),
    ]);
    assert_eq!((found.kind, found.unread), (SourceKind::GoogleExport, 0));
    assert_eq!(figure(&found, Figure::Steps, "2021-05-01"), Some(7300.0));
    assert_eq!(
        figure(&found, Figure::Distance, "2021-05-01"),
        Some(5200.25)
    );
    assert_eq!(
        figure(&found, Figure::Steps, "2021-05-02"),
        None,
        "empty isn't 0"
    );
    let run = &found.batch.records[0];
    assert_eq!(run.app.as_deref(), Some("Google Fit"));
    assert_eq!(workout(run).steps, Some(4800.0));
    assert_eq!(workout(run).distance, Some(5010.0));
}

#[test]
fn fitbits_new_tables_join_a_sleep_with_its_stages() {
    let found = one(&[
        (
            "Google Health/Health Fitness Data_GoogleData/UserSleeps_2026-01-01.csv",
            "sleep_id,sleep_type,minutes_asleep,minutes_awake,start_utc_offset,sleep_start,end_utc_offset,sleep_end\n\
             5,STAGES,400,35,+01:00,2026-01-01 22:30:00+0000,+01:00,2026-01-02 05:45:00+0000\n",
        ),
        (
            "Google Health/Health Fitness Data_GoogleData/UserSleepStages_2026-01-01.csv",
            "sleep_id,sleep_stage_id,sleep_stage_type,sleep_stage_start,sleep_stage_end\n\
             5,1,LIGHT,2026-01-01 22:30:00+0000,2026-01-01 23:30:00+0000\n\
             5,2,DEEP,2026-01-01 23:30:00+0000,2026-01-02 00:10:00+0000\n\
             5,3,LIGHT,2026-01-02 00:10:00+0000,2026-01-02 00:40:00+0000\n\
             5,4,AWAKE,2026-01-02 00:40:00+0000,2026-01-02 00:45:00+0000\n\
             6,1,REM,2026-01-02 00:40:00+0000,2026-01-02 00:45:00+0000\n",
        ),
        (
            "Google Health/Health Fitness Data_GoogleData/UserExercises_2026-01-01.csv",
            "exercise_id,exercise_start,exercise_end,utc_offset,activity_name,tracker_total_calories,\
             tracker_total_steps,tracker_total_distance_mm,tracker_avg_heart_rate\n\
             9,2026-01-02 17:00:00+0000,2026-01-02 17:40:00+0000,+01:00,Walk,180,4100,3200000,104\n",
        ),
    ]);
    assert_eq!(found.unread, 0);
    let sleep = &found
        .batch
        .records
        .iter()
        .find(|r| r.what.kind() == Kind::Sleep)
        .unwrap();
    assert_eq!(slept(sleep).asleep, Some(400.0));
    assert_eq!(
        (slept(sleep).light, slept(sleep).deep),
        (Some(90.0), Some(40.0))
    );
    assert_eq!((slept(sleep).rem, sleep.offset), (None, 60));
    let walk = &found
        .batch
        .records
        .iter()
        .find(|r| r.what.kind() == Kind::Workout)
        .unwrap();
    assert_eq!(workout(walk).activity, "walking");
    assert_eq!(workout(walk).distance, Some(3200.0));
}

#[test]
fn googles_tables_of_one_figure_a_day_and_not_those_by_the_minute() {
    let found = one(&[
        (
            "Google Health/daily_respiratory_rate.csv",
            "timestamp,breaths per minute,data source\n2026-01-02T00:00:00Z,14.6,Watch\n",
        ),
        (
            "Google Health/daily_oxygen_saturation.csv",
            "timestamp,average percentage,lower bound percentage\n2026-01-02T00:00:00Z,95.8,91\n",
        ),
        (
            "Google Health/daily_sleep_temperature_derivations.csv",
            "timestamp,nightly temperature celsius\n2026-01-02T00:00:00Z,33.9\n",
        ),
        (
            "Google Health/heart_rate_variability_2026-01-01.csv",
            "timestamp,average heart rate variability milliseconds\n2026-01-02T01:00:00Z,10\n",
        ),
    ]);
    for (which, is) in [
        (Figure::BreathingRate, Some(14.6)),
        (Figure::BloodOxygen, Some(95.8)),
        (Figure::SkinTemperature, Some(33.9)),
        (Figure::HeartRateVariability, None),
    ] {
        assert_eq!(figure(&found, which, "2026-01-02"), is, "{which:?}");
    }
}

/// What PM keeps of the files when the person wants them, and what it makes of a kept one.
#[test]
fn it_says_which_files_held_something_and_reads_one_from_memory() {
    let dir = tempfile::tempdir().unwrap();
    let strava = zip_of(dir.path(), "strava.zip", &[("activities.csv", STRAVA)]);
    let other = dir.path().join("notes.csv");
    std::fs::write(&other, "a,b\n1,2\n").unwrap();
    let inside = dir.path().join("whoop");
    std::fs::create_dir(&inside).unwrap();
    std::fs::write(inside.join("sleeps.csv"), SLEEPS).unwrap();
    let chosen = [strava.clone(), other, inside];
    let (found, useful) = open_each(&chosen, &cet).unwrap();
    assert_eq!(found.len(), 2);
    assert_eq!(useful, [(strava.clone(), vec![SourceKind::Strava])]);

    let bytes = std::fs::read(strava).unwrap();
    let held = open_held("Strava.ZIP", &bytes, &cet).unwrap();
    assert_eq!(held[0].batch, found[0].batch);
    assert_eq!(open_held("a.txt", b"", &cet).unwrap_err(), Trouble::Nothing);
}

/// A watch and a phone count the same walk. So do the same file in two archives.
#[test]
fn minutes_add_up_for_one_device_and_never_for_two() {
    let steps = "timestamp,steps,data source\n\
        2026-01-01T22:59:00Z,10,watch\n2026-01-01T23:00:00Z,20,watch\n2026-01-02T08:00:00Z,30,watch\n\
        2026-01-02T08:00:00Z,45,phone\nbroken,1,phone\n";
    let dir = tempfile::tempdir().unwrap();
    let name = "Takeout/Google Health/Physical Activity_GoogleData/steps_2026-01-01.csv";
    let zips = [
        zip_of(dir.path(), "takeout-1.zip", &[(name, steps)]),
        zip_of(dir.path(), "takeout-2.zip", &[(name, steps)]),
    ];
    let found = open(&zips, &cet).unwrap().remove(0);
    assert_eq!(found.unread, 1);
    // 22:59 in UTC is the last minute of the day in Berlin.
    assert_eq!(figure(&found, Figure::Steps, "2026-01-01"), Some(10.0));
    assert_eq!(figure(&found, Figure::Steps, "2026-01-02"), Some(50.0));
}

#[test]
fn fitbits_old_lists() {
    let found = one(&[
        (
            "Takeout/Fitbit/Global Export Data/steps-2019-03-01.json",
            r#"[{"dateTime":"03/01/19 08:00:00","value":"12"},{"dateTime":"03/01/19 08:01:00","value":"30"}]"#,
        ),
        (
            "Takeout/Fitbit/Global Export Data/sleep-2019-03-01.json",
            r#"[{"logId":21,"dateOfSleep":"2019-03-02","startTime":"2019-03-01T23:10:30.000",
            "endTime":"2019-03-02T06:40:30.000","minutesAsleep":401,"minutesAwake":49,"mainSleep":true,
            "levels":{"summary":{"deep":{"minutes":70},"light":{"minutes":231},"rem":{"minutes":100}}}}]"#,
        ),
        (
            "Takeout/Fitbit/Global Export Data/exercise-0.json",
            r#"[{"logId":31,"activityName":"Run","startTime":"03/01/19 17:00:00","duration":1800000,
            "activeDuration":1750000,"calories":300,"steps":4500,"distance":3.0,"distanceUnit":"Mile",
            "averageHeartRate":150},{"logId":32,"activityName":"Run"}]"#,
        ),
        (
            "Takeout/Fitbit/Global Export Data/resting_heart_rate-2019-01-01.json",
            r#"[{"dateTime":"03/01/19 00:00:00","value":{"date":"03/01/19","value":58.5,"error":2}},
            {"dateTime":"03/02/19 00:00:00","value":{"date":null,"value":0.0,"error":0}}]"#,
        ),
        (
            "Takeout/Fitbit/Global Export Data/heart_rate-2019-03-01.json",
            r#"[{"dateTime":"03/01/19 08:00:00","value":{"bpm":70,"confidence":2}}]"#,
        ),
    ]);
    assert_eq!(found.unread, 1, "the run with no time");
    assert_eq!(figure(&found, Figure::Steps, "2019-03-01"), Some(42.0));
    assert_eq!(
        figure(&found, Figure::RestingHeartRate, "2019-03-01"),
        Some(58.5)
    );
    let sleep = &found
        .batch
        .records
        .iter()
        .find(|r| r.what.kind() == Kind::Sleep)
        .unwrap();
    // The person's own clock, an hour ahead.
    assert_eq!(sleep.start, at("2019-03-01T22:10:30Z"));
    assert_eq!((slept(sleep).deep, slept(sleep).nap), (Some(70.0), false));
    let run = &found
        .batch
        .records
        .iter()
        .find(|r| r.what.kind() == Kind::Workout)
        .unwrap();
    assert!((workout(run).distance.unwrap() - 4828.0).abs() < 1.0);
}

#[test]
fn a_folder_a_table_and_two_services_at_once() {
    let dir = tempfile::tempdir().unwrap();
    let inside = dir.path().join("whoop/deep");
    std::fs::create_dir_all(&inside).unwrap();
    std::fs::write(inside.join("workouts.csv"), WORKOUTS).unwrap();
    let table = dir.path().join("activities.csv");
    std::fs::write(&table, STRAVA).unwrap();
    let found = open(&[dir.path().join("whoop"), table], &cet).unwrap();
    let kinds: Vec<_> = found.iter().map(|f| f.kind).collect();
    assert_eq!(kinds, [SourceKind::Strava, SourceKind::Whoop]);
}

#[test]
fn what_it_says_when_there_is_nothing_or_it_is_broken() {
    assert_eq!(
        read(&[("notes.csv", "a,b\n1,2\n"), ("photo.json", "{}")]).unwrap_err(),
        Trouble::Nothing
    );
    assert_eq!(read(&[]).unwrap_err(), Trouble::Nothing);
    let dir = tempfile::tempdir().unwrap();
    let half = dir.path().join("half.zip");
    std::fs::write(&half, b"PK\x03\x04 and no more").unwrap();
    assert_eq!(open(&[half], &cet).unwrap_err(), Trouble::Unreadable);
    assert_eq!(
        open(&[dir.path().join("gone.zip")], &cet).unwrap_err(),
        Trouble::Unreadable
    );
    // A list cut off in the middle is counted, and the rest is kept.
    let found = one(&[
        (
            "steps-1.json",
            r#"[{"dateTime":"03/01/19 08:00:00","value":"#,
        ),
        ("a.json", FIT_RUN),
    ]);
    assert_eq!((found.unread, found.batch.records.len()), (1, 1));
}

#[test]
fn the_same_export_again_changes_nothing_and_a_newer_one_only_what_is_new() {
    let (_dir, conn) = empty_store();
    let source = Source::only(SourceKind::Strava);
    let first = one(&[("activities.csv", STRAVA)]).batch;
    assert_eq!(store::take(&conn, &source, &first, 1).unwrap().new, 1);
    assert!(store::take(&conn, &source, &first, 2).unwrap().is_nothing());
    let more = format!(
        "{STRAVA}903,\"Jan 7, 2024, 6:00:00 AM\",Later,Ride,,600,3,,,,,,,,,600,600,3000,,,,,,\n"
    );
    let taken = store::take(&conn, &source, &one(&[("activities.csv", &more)]).batch, 3).unwrap();
    assert_eq!((taken.new, taken.changed), (1, 0));
}

const MOODS: &str = "\u{feff}full_date,date,weekday,time,mood,activities,scales,note_title,note\n\
2026-05-02,May 2,Saturday,9:40 PM,good,\"reading | garden\",,\"A title\",\"<p>First &amp; <b>second</b></p><p>line</p>\"\n\
2026-05-02,May 2,Saturday,8:00 AM,rad,\"\",,\"\",\"\"\n\
2026-05-01,May 1,Friday,some time,Sparkly,\"reading\",,\"\",\"\"\n\
yesterday,,,8:00 AM,rad,\"\",,\"\",\"\"\n";

#[test]
fn daylios_moods() {
    let found = one(&[("daylio_export_2026_05_02.csv", MOODS)]);
    assert_eq!((found.kind, found.unread), (SourceKind::Daylio, 1));
    assert!(found.batch.records.is_empty() && found.batch.days.is_empty());
    let [evening, morning, before] = &found.moods[..] else {
        panic!("three entries");
    };
    assert_eq!(evening.time.as_deref(), Some("21:40"));
    assert_eq!(evening.activities, ["reading", "garden"]);
    assert_eq!(evening.title.as_deref(), Some("A title"));
    assert_eq!(evening.note.as_deref(), Some("First & second\nline"));
    assert_eq!(morning.time.as_deref(), Some("08:00"));
    assert!(morning.activities.is_empty() && morning.note.is_none());
    assert_eq!(
        (before.time.as_deref(), before.name.as_str()),
        (None, "Sparkly")
    );
    assert_eq!(before.day, day("2026-05-01"));
}

/// An older file has fewer columns, and in another order.
#[test]
fn two_exports_of_moods_are_one() {
    let older = "mood,full_date,date,weekday,time,activities,note\n\
        bad,2026-05-02,May 2,Saturday,8:00 AM,,put right later\n\
        meh,2026-04-01,April 1,Wednesday,8:00 AM,,\n";
    let found = one(&[("a.csv", older), ("b.csv", MOODS)]);
    let days: Vec<String> = found.moods.iter().map(|m| m.day.to_string()).collect();
    assert_eq!(
        days,
        ["2026-05-02", "2026-05-02", "2026-05-01", "2026-04-01"]
    );
    assert_eq!(found.moods[1].name, "rad");
}
