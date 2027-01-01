// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

use super::*;

const DB_KEY: &str = "00112233445566778899aabbccddeeff00112233445566778899aabbccddeeff";

fn store() -> (tempfile::TempDir, Connection) {
    let dir = tempfile::tempdir().unwrap();
    let conn = db::open(&dir.path().join("pm.sqlite"), DB_KEY).unwrap();
    (dir, conn)
}

fn battery(percent: u8) -> PowerReading {
    PowerReading {
        source: PowerSource::Battery,
        percent: Some(percent),
        has_battery: true,
    }
}

fn mains() -> PowerReading {
    PowerReading {
        source: PowerSource::Ac,
        percent: Some(80),
        has_battery: true,
    }
}

/// A saver, and a clock that moves both times on at once.
struct Rig {
    saver: Saver,
    start: Instant,
    wall: SystemTime,
}

impl Rig {
    fn new(choices: Choices) -> Self {
        let rig = Self {
            saver: Saver::default(),
            start: Instant::now(),
            wall: SystemTime::now(),
        };
        rig.saver.learn(choices, rig.start);
        rig
    }

    fn at(&self, seconds: u64) -> Instant {
        self.start + Duration::from_secs(seconds)
    }

    /// One reading, and who switched power saving on after it.
    fn see(&self, reading: PowerReading, seconds: u64) -> Option<Why> {
        let (now, wall) = (self.at(seconds), self.wall + Duration::from_secs(seconds));
        self.saver.observe(reading, wall, now);
        self.saver.with(|s| s.why(now, Some(wall)))
    }
}

#[test]
fn what_is_ticked_is_kept_by_its_words() {
    assert_eq!(Saves::read(None), Saves::EVERYTHING);
    assert_eq!(Saves::EVERYTHING.words().len(), ALL.len());
    assert_eq!(Saves::read(Some("")), Saves::NONE);
    let some = Saves::read(Some("checks, motion,of-a-newer-pm"));
    assert_eq!(some.words(), ["checks", "motion"]);
    assert!(some.has(Save::Checks) && !some.has(Save::Files));
    assert!(Saves::of_words(&["everything".into()]).is_err());
    assert_eq!(Saves::of_words(&[]).unwrap(), Saves::NONE);
    for (what, word) in ALL {
        assert_eq!(
            Saves::of_words(&[word.to_string()]).unwrap(),
            Saves(what as u8)
        );
    }
}

#[test]
fn it_is_off_until_somebody_switches_it_on() {
    let (_dir, conn) = store();
    let choices = Choices::read(&conn).unwrap();
    assert_eq!(choices, Choices::UNSET);
    assert_eq!(choices.trigger(), 0);
    let rig = Rig::new(choices);
    assert_eq!(rig.see(battery(3), 0), None);
    assert_eq!(rig.see(battery(3), 600), None);
    assert!(
        rig.saver.next_look(rig.at(600)).is_none(),
        "nothing to watch for"
    );
    // The battery rule is as it was.
    assert_eq!(level_of_models(&conn).unwrap(), power::DEFAULT_THRESHOLD);
}

#[test]
fn there_is_one_how_soon_for_both() {
    let (_dir, conn) = store();
    let models = || level_of_models(&conn).unwrap();
    // Nobody chose a charge for the models: they go when power saving begins.
    set_when(&conn, true, 30).unwrap();
    assert_eq!(models(), 30);
    assert_eq!(Choices::read(&conn).unwrap().trigger(), 30);
    // Chosen for the models: power saving goes with it, and the other way round.
    db::set_setting(&conn, power::THRESHOLD_KEY, "80").unwrap();
    follow_models(&conn, 80).unwrap();
    assert_eq!(Choices::read(&conn).unwrap().level, 80);
    set_when(&conn, true, power::ANY_CHARGE).unwrap();
    assert_eq!(models(), power::ANY_CHARGE);
    // Models that never move go on never moving, and power saving goes on without them.
    db::set_setting(&conn, power::THRESHOLD_KEY, "0").unwrap();
    follow_models(&conn, 0).unwrap();
    assert_eq!(Choices::read(&conn).unwrap().trigger(), power::ANY_CHARGE);
    set_when(&conn, true, 40).unwrap();
    assert_eq!(models(), 0);
    // Switched off, it takes nothing of theirs along.
    db::set_setting(&conn, power::THRESHOLD_KEY, "40").unwrap();
    set_when(&conn, false, 20).unwrap();
    follow_models(&conn, 70).unwrap();
    let choices = Choices::read(&conn).unwrap();
    assert_eq!((models(), choices.level, choices.trigger()), (40, 40, 0));
}

#[test]
fn it_begins_with_the_battery_and_ends_with_the_plug() {
    let rig = Rig::new(Choices {
        auto: true,
        level: 50,
        ..Choices::UNSET
    });
    assert_eq!(rig.see(mains(), 0), None);
    assert_eq!(rig.see(battery(80), 30), None);
    assert_eq!(rig.see(battery(80), 90), None, "not that low yet");
    // A charge has to stay that low for a minute, and the plug has to stay in for one.
    assert_eq!(rig.see(battery(45), 120), None);
    assert_eq!(rig.see(battery(45), 150), None);
    assert_eq!(rig.see(battery(44), 180), Some(Why::Battery));
    assert_eq!(rig.see(mains(), 210), Some(Why::Battery));
    assert_eq!(rig.see(mains(), 240), Some(Why::Battery));
    assert_eq!(rig.see(mains(), 270), None);
}

#[test]
fn off_on_battery_stays_off_until_the_plug_was_in() {
    let rig = Rig::new(Choices {
        auto: true,
        ..Choices::UNSET
    });
    rig.see(mains(), 0);
    rig.see(battery(80), 30);
    assert_eq!(rig.see(battery(80), 60), Some(Why::Battery));
    rig.saver.with(|s| s.not_now(rig.at(61)));
    assert_eq!(rig.see(battery(75), 90), None);
    assert_eq!(rig.see(battery(10), 120), None);
    rig.see(mains(), 150);
    rig.see(mains(), 180);
    rig.see(battery(80), 210);
    assert_eq!(rig.see(battery(80), 240), Some(Why::Battery));
}

#[test]
fn switched_on_by_hand_it_stays_on_whatever_the_plug_does() {
    let rig = Rig::new(Choices {
        now: true,
        ..Choices::UNSET
    });
    for (reading, second) in [(mains(), 0), (battery(80), 30), (mains(), 600)] {
        assert_eq!(rig.see(reading, second), Some(Why::You));
    }
    assert_eq!(rig.saver.saves(rig.at(600)), Saves::EVERYTHING);
    rig.saver.learn(Choices::UNSET, rig.at(601));
    assert_eq!(rig.saver.saves(rig.at(601)), Saves::NONE);
}

#[test]
fn the_watcher_looks_as_soon_as_either_needs_it() {
    let s = Duration::from_secs;
    let (full, plug) = (|n| Look::Full(s(n)), |n| Look::Plug(s(n)));
    assert_eq!(sooner(full(30), None), full(30));
    assert_eq!(sooner(full(30), Some(full(5))), full(5));
    assert_eq!(sooner(plug(2), Some(plug(1))), plug(1));
    // The plug is looked at often, and a count that ends goes before it.
    assert_eq!(sooner(full(30), Some(plug(1))), plug(1));
    assert_eq!(sooner(plug(1), Some(full(5))), full(5));
}

#[test]
fn looks_are_further_apart_while_it_saves() {
    let quarter = Duration::from_secs(15 * 60);
    assert_eq!(stretched(quarter, false), quarter);
    assert_eq!(stretched(quarter, true), Duration::from_secs(60 * 60));
}

/// What the person asks for goes on: only work PM begins by itself asks whether it should wait.
#[test]
fn a_press_on_refresh_writes_a_briefing_all_the_same() {
    let source = include_str!("commands/assistant.rs");
    let body = &source[source.find("async fn refresh_briefing_now(").unwrap()..];
    let body = &body[..body.find("\n}\n").unwrap()];
    let gate = body.find("own_work_waits(").unwrap();
    let only_by_itself = body[..gate].rfind("if !force {").unwrap();
    assert!(!body[only_by_itself..gate].contains("\n    }\n"));
}
