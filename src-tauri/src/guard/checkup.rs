// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

//! The safety check in Settings: what stands open on this computer and in PM's own settings. Facts go in
//! ([`Facts`], gathered by `commands::safety`), and a line for each thing that was looked at comes out.
//! The page has the words; this has what they are about.
//!
//! A line says what PM saw, and one that is worth a look can be answered with "that's fine for me". The
//! answer is kept with what it was about ([`Mark`]), so it holds until something else is there to say: an app
//! that wasn't unused before, another backup that became old.

use std::collections::BTreeMap;

use chrono::{DateTime, Utc};
use rusqlite::Connection;
use serde::{Deserialize, Serialize};

use super::disk::Disk;
use crate::db;
use crate::error::{Error, Result};

/// From how many days on something counts as unused, and a backup as old.
pub(crate) const LONG: i64 = 30;

/// The answers, by topic. About this computer, so they stay on it (SYNC-SET.md).
const ANSWERS_KEY: &str = "safety_answers";

/// The most things one answer is about.
const MOST: usize = 256;

#[derive(Clone, Copy, Debug, PartialEq, Eq, PartialOrd, Ord, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub(crate) enum Topic {
    Disk,
    Lock,
    Backup,
    Apps,
    Devices,
    Keys,
    Developer,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub(crate) enum Why {
    DiskClosed,
    DiskClosing,
    DiskPaused,
    DiskOpen,
    /// The disk is open, and the documents in the vault are encrypted.
    DiskOpenFilesClosed,
    DiskUnknown,
    LockOn,
    LockOff,
    /// It is on, and PM never locks by itself.
    LockNever,
    LockUnavailable,
    BackupRecent,
    BackupOld,
    BackupNever,
    AppsUsed,
    AppsUnused,
    DevicesMet,
    DevicesUnmet,
    KeysUnused,
    DeveloperOn,
}

impl Why {
    fn topic(self) -> Topic {
        match self {
            Self::DiskClosed
            | Self::DiskClosing
            | Self::DiskPaused
            | Self::DiskOpen
            | Self::DiskOpenFilesClosed
            | Self::DiskUnknown => Topic::Disk,
            Self::LockOn | Self::LockOff | Self::LockNever | Self::LockUnavailable => Topic::Lock,
            Self::BackupRecent | Self::BackupOld | Self::BackupNever => Topic::Backup,
            Self::AppsUsed | Self::AppsUnused => Topic::Apps,
            Self::DevicesMet | Self::DevicesUnmet => Topic::Devices,
            Self::KeysUnused => Topic::Keys,
            Self::DeveloperOn => Topic::Developer,
        }
    }

    fn state(self) -> State {
        match self {
            Self::DiskClosed
            | Self::DiskClosing
            | Self::DiskOpenFilesClosed
            | Self::LockOn
            | Self::BackupRecent
            | Self::AppsUsed
            | Self::DevicesMet => State::Good,
            Self::DiskPaused
            | Self::DiskOpen
            | Self::LockOff
            | Self::LockNever
            | Self::BackupOld
            | Self::BackupNever
            | Self::AppsUnused
            | Self::DevicesUnmet
            | Self::KeysUnused
            | Self::DeveloperOn => State::Look,
            Self::DiskUnknown | Self::LockUnavailable => State::Unknown,
        }
    }
}

#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize)]
#[serde(rename_all = "snake_case")]
pub(crate) enum State {
    Good,
    /// Worth a look.
    Look,
    /// PM couldn't tell.
    Unknown,
}

/// What a line is about, for remembering an answer to it. Never shown.
#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub(crate) struct Mark {
    why: Why,
    of: Vec<String>,
}

impl Mark {
    /// Whether an answer to this one is one to `now` too: nothing is in `now` that wasn't there.
    fn covers(&self, now: &Self) -> bool {
        self.why == now.why && now.of.iter().all(|one| self.of.contains(one))
    }
}

#[derive(Clone, Debug, PartialEq, Eq, Serialize)]
pub(crate) struct Line {
    pub topic: Topic,
    pub state: State,
    pub why: Why,
    /// The apps, devices or companies it is about.
    pub names: Vec<String>,
    /// How long ago the last backup was.
    pub days: Option<i64>,
    /// The person said that it's fine.
    pub answered: bool,
    pub mark: Mark,
}

impl Line {
    fn of(why: Why) -> Self {
        Self {
            topic: why.topic(),
            state: why.state(),
            why,
            names: Vec::new(),
            days: None,
            answered: false,
            mark: Mark {
                why,
                of: Vec::new(),
            },
        }
    }
}

/// Something that is used or met now and then.
#[derive(Clone, Debug, Default, PartialEq, Eq)]
pub(crate) struct Seen {
    pub id: String,
    pub name: String,
    /// When it was last used, or else when it was added. As the store has it.
    pub last: String,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub(crate) enum Lock {
    /// This computer can't ask who somebody is.
    Unavailable,
    Off,
    On {
        by_itself: bool,
    },
}

#[derive(Clone, Debug)]
pub(crate) struct Facts {
    pub disk: Disk,
    /// The vault keeps its documents encrypted.
    pub files_encrypted: bool,
    pub lock: Lock,
    pub last_backup: Option<DateTime<Utc>>,
    /// The apps that may read PM on this computer.
    pub apps: Vec<Seen>,
    /// The devices PM is linked with.
    pub devices: Vec<Seen>,
    /// The companies PM holds a key for and uses nothing of.
    pub idle_keys: Vec<&'static str>,
    pub developer_mode: bool,
}

/// The lines, in the order they are shown. What there is none of (an app, a device) has no line.
pub(crate) fn judge(facts: &Facts, now: DateTime<Utc>) -> Vec<Line> {
    let mut lines = vec![
        Line::of(match (facts.disk, facts.files_encrypted) {
            (Disk::Closed, _) => Why::DiskClosed,
            (Disk::Closing, _) => Why::DiskClosing,
            (Disk::Open | Disk::Paused, true) => Why::DiskOpenFilesClosed,
            (Disk::Paused, false) => Why::DiskPaused,
            (Disk::Open, false) => Why::DiskOpen,
            (Disk::Unknown, _) => Why::DiskUnknown,
        }),
        Line::of(match facts.lock {
            Lock::Unavailable => Why::LockUnavailable,
            Lock::Off => Why::LockOff,
            Lock::On { by_itself: true } => Why::LockOn,
            Lock::On { by_itself: false } => Why::LockNever,
        }),
        backup(facts.last_backup, now),
    ];
    lines.extend(used(&facts.apps, now, Why::AppsUsed, Why::AppsUnused));
    lines.extend(used(
        &facts.devices,
        now,
        Why::DevicesMet,
        Why::DevicesUnmet,
    ));
    if !facts.idle_keys.is_empty() {
        let names: Vec<String> = facts.idle_keys.iter().map(|&name| name.into()).collect();
        let mut line = Line::of(Why::KeysUnused);
        line.mark.of.clone_from(&names);
        line.names = names;
        lines.push(line);
    }
    if facts.developer_mode {
        lines.push(Line::of(Why::DeveloperOn));
    }
    lines
}

fn backup(last: Option<DateTime<Utc>>, now: DateTime<Utc>) -> Line {
    let Some(last) = last else {
        return Line::of(Why::BackupNever);
    };
    let days = (now - last).num_days().max(0);
    let mut line = Line::of(if days >= LONG {
        Why::BackupOld
    } else {
        Why::BackupRecent
    });
    line.days = Some(days);
    line.mark.of = vec![last.to_rfc3339()];
    line
}

fn used(all: &[Seen], now: DateTime<Utc>, good: Why, unused: Why) -> Option<Line> {
    if all.is_empty() {
        return None;
    }
    let long_ago = |seen: &&Seen| {
        // A time nobody can read says nothing against it.
        DateTime::parse_from_rfc3339(&seen.last)
            .is_ok_and(|last| (now - last.with_timezone(&Utc)).num_days() >= LONG)
    };
    let old: Vec<&Seen> = all.iter().filter(long_ago).take(MOST).collect();
    if old.is_empty() {
        return Some(Line::of(good));
    }
    let mut line = Line::of(unused);
    line.names = old.iter().map(|seen| seen.name.clone()).collect();
    line.mark.of = old
        .iter()
        .map(|seen| format!("{} {}", seen.id, seen.last))
        .collect();
    Some(line)
}

/// Mark the lines the person has answered.
pub(crate) fn with_answers(conn: &Connection, lines: &mut [Line]) -> Result<()> {
    let answers = answers(conn)?;
    for line in lines {
        line.answered = line.state == State::Look
            && answers
                .get(&line.topic)
                .is_some_and(|answer| answer.covers(&line.mark));
    }
    Ok(())
}

/// What can't be read counts as nothing answered.
fn answers(conn: &Connection) -> Result<BTreeMap<Topic, Mark>> {
    Ok(db::get_setting(conn, ANSWERS_KEY)?
        .and_then(|text| serde_json::from_str(&text).ok())
        .unwrap_or_default())
}

/// "That's fine for me", or taking it back.
pub(crate) fn answer(conn: &Connection, mark: Mark, fine: bool) -> Result<()> {
    let topic = mark.why.topic();
    if mark.why.state() != State::Look
        || mark.of.len() > MOST
        || mark.of.iter().any(|one| one.len() > 200)
    {
        return Err(Error::Other("There is nothing to answer here.".into()));
    }
    let mut answers = answers(conn)?;
    if fine {
        answers.insert(topic, mark);
    } else {
        answers.remove(&topic);
    }
    let text = serde_json::to_string(&answers).map_err(|e| Error::Other(e.to_string()))?;
    db::set_setting(conn, ANSWERS_KEY, &text)
}

#[cfg(test)]
mod tests {
    use super::*;

    fn now() -> DateTime<Utc> {
        "2026-06-30T12:00:00Z".parse().unwrap()
    }

    fn seen(id: &str, name: &str, last: &str) -> Seen {
        Seen {
            id: id.into(),
            name: name.into(),
            last: last.into(),
        }
    }

    /// Nothing stands open.
    fn all_well() -> Facts {
        Facts {
            disk: Disk::Closed,
            files_encrypted: false,
            lock: Lock::On { by_itself: true },
            last_backup: Some("2026-06-28T09:00:00Z".parse().unwrap()),
            apps: Vec::new(),
            devices: Vec::new(),
            idle_keys: Vec::new(),
            developer_mode: false,
        }
    }

    fn whys(facts: &Facts) -> Vec<Why> {
        judge(facts, now()).iter().map(|line| line.why).collect()
    }

    fn line(facts: &Facts, topic: Topic) -> Line {
        judge(facts, now())
            .into_iter()
            .find(|line| line.topic == topic)
            .unwrap()
    }

    #[test]
    fn what_there_is_none_of_has_no_line() {
        assert_eq!(
            whys(&all_well()),
            [Why::DiskClosed, Why::LockOn, Why::BackupRecent]
        );
        assert!(judge(&all_well(), now())
            .iter()
            .all(|line| line.state == State::Good));
    }

    #[test]
    fn an_open_disk_matters_less_when_the_documents_are_encrypted() {
        let disk = |disk, files_encrypted| {
            let facts = Facts {
                disk,
                files_encrypted,
                ..all_well()
            };
            let line = line(&facts, Topic::Disk);
            (line.why, line.state)
        };
        assert_eq!(disk(Disk::Open, false), (Why::DiskOpen, State::Look));
        assert_eq!(disk(Disk::Paused, false), (Why::DiskPaused, State::Look));
        assert_eq!(
            disk(Disk::Open, true),
            (Why::DiskOpenFilesClosed, State::Good)
        );
        assert_eq!(
            disk(Disk::Unknown, true),
            (Why::DiskUnknown, State::Unknown)
        );
        assert_eq!(disk(Disk::Closing, false), (Why::DiskClosing, State::Good));
    }

    #[test]
    fn a_lock_that_never_locks_is_worth_a_look_and_one_that_cant_work_is_nobodys_mistake() {
        let lock = |lock| {
            let facts = Facts { lock, ..all_well() };
            let line = line(&facts, Topic::Lock);
            (line.why, line.state)
        };
        assert_eq!(lock(Lock::Off), (Why::LockOff, State::Look));
        assert_eq!(
            lock(Lock::On { by_itself: false }),
            (Why::LockNever, State::Look)
        );
        assert_eq!(
            lock(Lock::Unavailable),
            (Why::LockUnavailable, State::Unknown)
        );
    }

    #[test]
    fn a_backup_is_old_after_thirty_days() {
        let backup = |last: Option<&str>| {
            let facts = Facts {
                last_backup: last.map(|at| at.parse().unwrap()),
                ..all_well()
            };
            let line = line(&facts, Topic::Backup);
            (line.why, line.days)
        };
        assert_eq!(backup(None), (Why::BackupNever, None));
        assert_eq!(
            backup(Some("2026-05-31T12:00:01Z")),
            (Why::BackupRecent, Some(29))
        );
        assert_eq!(
            backup(Some("2026-05-31T12:00:00Z")),
            (Why::BackupOld, Some(30))
        );
        // A clock that was wrong.
        assert_eq!(
            backup(Some("2026-08-01T12:00:00Z")),
            (Why::BackupRecent, Some(0))
        );
    }

    #[test]
    fn only_what_wasnt_used_for_long_is_named() {
        let facts = Facts {
            apps: vec![
                seen("1", "Old app", "2026-01-02T10:00:00.000Z"),
                seen("2", "New app", "2026-06-29T10:00:00.000Z"),
                seen("3", "Odd app", "no time"),
            ],
            devices: vec![seen("aa", "Phone", "2026-06-29T10:00:00.000Z")],
            idle_keys: vec!["OpenAI"],
            developer_mode: true,
            ..all_well()
        };
        assert_eq!(
            whys(&facts)[3..],
            [
                Why::AppsUnused,
                Why::DevicesMet,
                Why::KeysUnused,
                Why::DeveloperOn
            ]
        );
        assert_eq!(line(&facts, Topic::Apps).names, ["Old app"]);
        assert_eq!(line(&facts, Topic::Keys).names, ["OpenAI"]);
    }

    #[test]
    fn an_answer_holds_until_there_is_something_else_to_say() {
        let conn = Connection::open_in_memory().unwrap();
        conn.execute_batch("CREATE TABLE settings (key TEXT PRIMARY KEY, value TEXT NOT NULL)")
            .unwrap();
        let answered = |facts: &Facts| {
            let mut lines = judge(facts, now());
            with_answers(&conn, &mut lines).unwrap();
            lines
                .iter()
                .filter(|line| line.answered)
                .map(|line| line.why)
                .collect::<Vec<_>>()
        };
        let one = seen("1", "One", "2026-01-02T10:00:00.000Z");
        let two = seen("2", "Two", "2026-02-02T10:00:00.000Z");
        let both = Facts {
            lock: Lock::Off,
            apps: vec![one.clone(), two.clone()],
            ..all_well()
        };
        assert!(answered(&both).is_empty());

        answer(&conn, line(&both, Topic::Apps).mark, true).unwrap();
        assert_eq!(answered(&both), [Why::AppsUnused], "the lock wasn't");
        // One is gone: the answer was about the other too.
        let fewer = Facts {
            apps: vec![two.clone()],
            ..both.clone()
        };
        assert_eq!(answered(&fewer), [Why::AppsUnused]);
        // Used again, and left again.
        let again = Facts {
            apps: vec![one.clone(), seen("2", "Two", "2026-05-02T10:00:00.000Z")],
            ..both.clone()
        };
        assert!(answered(&again).is_empty());

        // Another reason in the same topic is another question.
        answer(&conn, line(&both, Topic::Lock).mark, true).unwrap();
        let never = Facts {
            lock: Lock::On { by_itself: false },
            ..both.clone()
        };
        assert_eq!(answered(&both), [Why::LockOff, Why::AppsUnused]);
        assert_eq!(answered(&never), [Why::AppsUnused]);

        answer(&conn, line(&both, Topic::Lock).mark, false).unwrap();
        assert_eq!(answered(&both), [Why::AppsUnused]);

        // What PM can't read is no answer, and doesn't stand in the way of the next one.
        db::set_setting(&conn, ANSWERS_KEY, "{\"lock\": 3}").unwrap();
        assert!(answered(&both).is_empty());
        answer(&conn, line(&both, Topic::Lock).mark, true).unwrap();
        assert_eq!(answered(&both), [Why::LockOff]);
    }

    #[test]
    fn only_a_warning_can_be_answered() {
        let conn = Connection::open_in_memory().unwrap();
        conn.execute_batch("CREATE TABLE settings (key TEXT PRIMARY KEY, value TEXT NOT NULL)")
            .unwrap();
        let good = line(&all_well(), Topic::Disk).mark;
        assert!(answer(&conn, good, true).is_err());
        let huge = Mark {
            why: Why::AppsUnused,
            of: vec!["x".repeat(201)],
        };
        assert!(answer(&conn, huge, true).is_err());
    }
}
