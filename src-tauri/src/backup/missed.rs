// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

//! What the last automatic backup didn't reach (#1314).
//!
//! An automatic backup goes to every ticked destination it can reach and leaves out the rest, and
//! nobody was told: the run counts as done, so the next try is a whole day, week or month later, and
//! the only sign was an old date in Settings. The scheduler writes down what a run left out, and the
//! app says it on every tab until the destination gets a backup, is unticked, or the note is dismissed.
//!
//! For the two clouds that is one row in `settings`. It is read against the destinations' own last-backup
//! stamps, so nothing else has to remember to clear it: a backup by hand to the same place answers it too.
//! What is said of the folder ([`OfFolder`]) stands beside the folder, in this computer's own file
//! (`folder_choice`), and is read against the stamp there. [`current`] puts the two together.

use chrono::{DateTime, Duration, Utc};
use rusqlite::Connection;
use serde::{Deserialize, Serialize};

use super::folder_choice::Choice;
use super::schedule::{
    last_backup_at_key, setting_bool, Frequency, BACKUP_FREQUENCY_KEY, BACKUP_GDRIVE_ENABLED_KEY,
    BACKUP_PROTON_ENABLED_KEY, LAST_BACKUP_AT_KEY,
};
use crate::db;
use crate::error::{Error, Result};

const BACKUP_MISSED_KEY: &str = "backup_missed";
/// When PM first tried a due backup and got nowhere, and when it last did (two RFC3339 times, a space
/// between them), while it still gets nowhere.
const BACKUP_TRYING_KEY: &str = "backup_trying_since";

/// Both rows are about this computer (its tool, its sign-ins), so neither goes into a backup.
pub(crate) const LOCAL_KEYS: [&str; 2] = [BACKUP_MISSED_KEY, BACKUP_TRYING_KEY];

/// Sent when the note changes, so a window that is already open shows it.
pub const EVENT: &str = "backup://missed";

/// How long PM tries a due backup that gets nowhere before it says so. An evening without a
/// connection is over before then.
const PATIENCE: Duration = Duration::days(1);

/// Why a destination got nothing.
#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum Why {
    /// The `proton-drive` tool isn't on this computer.
    ToolMissing,
    /// The tool is there and nobody is signed in to it.
    SignedOut,
    /// The tool failed in some other way: no connection, or it is too old.
    ToolFailed,
    /// Google Drive or the folder: PM has no permission to save there from this computer.
    NoAccess,
    /// The folder isn't there, or doesn't answer: a drive that isn't connected.
    Away,
    /// There is a folder at its path, and it isn't the one that was chosen: another drive, or the empty place
    /// of one. PM can't tell which, and waiting may not end it.
    NotIt,
    /// The folder's drive has too little room for the backup.
    NoRoom,
    /// It looked ready, and the backup there failed.
    Failed,
}

#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
pub struct Missed {
    /// [`crate::backup::destination::BackupDestination::kind`]: `proton`, `gdrive` or `folder`.
    pub kind: String,
    pub why: Why,
}

#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
pub struct MissedNote {
    /// When the run was that left these out (RFC3339).
    pub at: String,
    pub missed: Vec<Missed>,
}

fn new_note(at: DateTime<Utc>, missed: Vec<Missed>) -> Stored {
    Stored {
        note: MissedNote {
            at: at.to_rfc3339(),
            missed,
        },
        dismissed: false,
    }
}

/// The row: the note, and whether the person has put it away. Kept when they have, so that trying the
/// same backup again every few minutes doesn't bring it back.
#[derive(Serialize, Deserialize)]
struct Stored {
    #[serde(flatten)]
    note: MissedNote,
    #[serde(default)]
    dismissed: bool,
}

fn stored(conn: &Connection) -> Result<Option<Stored>> {
    let raw = db::get_setting(conn, BACKUP_MISSED_KEY)?.unwrap_or_default();
    Ok(serde_json::from_str(&raw).ok()) // none, or not one PM wrote
}

fn write(conn: &Connection, row: &Stored) -> Result<()> {
    let row = serde_json::to_string(row)
        .map_err(|e| Error::Other(format!("encode the missed-backup note: {e}")))?;
    db::set_setting(conn, BACKUP_MISSED_KEY, &row)
}

/// Proton Drive is ticked from the start. Until a backup has once reached it, its not being ready says
/// only that it was never set up, and nobody is told about a destination they never chose. One that was
/// ready and failed was set up, and so was one the note already names for that.
fn chosen(conn: &Connection, missed: Vec<Missed>, old: Option<&Stored>) -> Vec<Missed> {
    let named = old.is_some_and(|o| o.note.missed.iter().any(|m| m.kind == "proton"));
    let set_up = named || stamp(conn, "proton").is_some();
    missed
        .into_iter()
        .filter(|m| m.kind != "proton" || m.why == Why::Failed || set_up)
        .collect()
}

/// Whether `old` still stands for every one of its places: none has had a backup since.
fn stands(conn: &Connection, old: &MissedNote) -> bool {
    !old.missed.iter().any(|m| reached_since(conn, m, old))
}

fn reached_since(conn: &Connection, m: &Missed, note: &MissedNote) -> bool {
    match (stamp(conn, &m.kind), DateTime::parse_from_rfc3339(&note.at)) {
        (Some(last), Ok(at)) => last > at,
        _ => false,
    }
}

/// A run is over: write down what it left out, or clear the note when it left out nothing. The next run
/// is a whole interval away, so a miss is said at once, also to someone who dismissed the last one.
/// Returns whether there is something for the window to read again.
pub fn record(conn: &Connection, at: DateTime<Utc>, missed: Vec<Missed>) -> Result<bool> {
    db::set_setting(conn, BACKUP_TRYING_KEY, "")?;
    let old = stored(conn)?;
    let missed = chosen(conn, missed, old.as_ref());
    if missed.is_empty() {
        if old.is_some() {
            db::set_setting(conn, BACKUP_MISSED_KEY, "")?;
        }
        return Ok(old.is_some());
    }
    // Missed again for the same reason, with the note still up: it keeps its first date.
    if old.is_some_and(|o| !o.dismissed && o.note.missed == missed && stands(conn, &o.note)) {
        return Ok(false);
    }
    write(conn, &new_note(at, missed))?;
    Ok(true)
}

/// A run that reached something was stopped by hand part of the way. The person said no to the rest of
/// it, but not to `left_out`, which wasn't ready before it began: that is said, beside what the note says
/// already and this run didn't reach either.
pub fn stopped(conn: &Connection, at: DateTime<Utc>, left_out: Vec<Missed>) -> Result<bool> {
    let mut missed = left_out;
    let up = of_the_clouds(conn)?
        .map(|note| note.missed)
        .unwrap_or_default();
    for m in up {
        if !missed.iter().any(|l| l.kind == m.kind) {
            missed.push(m);
        }
    }
    if chosen(conn, missed.clone(), stored(conn)?.as_ref()).is_empty() {
        return Ok(false);
    }
    record(conn, at, missed)
}

/// A due backup got nowhere at all, and is tried again in a few minutes. Said once it has gone on for
/// [`PATIENCE`], measured from the first try, so a computer that was off for a week and is still
/// connecting says nothing. Said once for each place: the reason can change with every try (offline,
/// then signed out), and a note that was dismissed isn't brought back by that.
pub fn still_trying(conn: &Connection, now: DateTime<Utc>, missed: Vec<Missed>) -> Result<bool> {
    let old = stored(conn)?;
    let missed = chosen(conn, missed, old.as_ref());
    if missed.is_empty() {
        return Ok(false);
    }
    let since = trying_since(conn, now)?.unwrap_or(now);
    let tries = format!("{} {}", since.to_rfc3339(), now.to_rfc3339());
    db::set_setting(conn, BACKUP_TRYING_KEY, &tries)?;
    if now.signed_duration_since(since) < PATIENCE {
        return Ok(false);
    }
    if let Some(mut old) = old {
        let named = |m: &Missed| old.note.missed.iter().any(|o| o.kind == m.kind);
        if stands(conn, &old.note) && missed.iter().all(named) {
            if old.dismissed || old.note.missed == missed {
                return Ok(false);
            }
            // Still up: it says what is in the way now.
            old.note.missed = missed;
            write(conn, &old)?;
            return Ok(true);
        }
    }
    write(conn, &new_note(since, missed))?;
    Ok(true)
}

/// A moment in this computer's own file, written as RFC3339.
#[derive(Clone, Copy, Debug, PartialEq, Eq, PartialOrd, Ord, Serialize, Deserialize)]
#[serde(try_from = "String", into = "String")]
pub struct Moment(pub DateTime<Utc>);

impl From<Moment> for String {
    fn from(moment: Moment) -> Self {
        moment.0.to_rfc3339()
    }
}

impl TryFrom<String> for Moment {
    type Error = chrono::ParseError;

    fn try_from(text: String) -> std::result::Result<Self, Self::Error> {
        DateTime::parse_from_rfc3339(&text).map(|at| Self(at.with_timezone(&Utc)))
    }
}

/// What is said of the backups that didn't reach the folder. It goes by the clouds' rules, apart from them,
/// and `last` is always when one did reach it. Each says whether there is something for the window to read
/// again.
#[derive(Clone, Debug, Default, PartialEq, Eq, Serialize, Deserialize)]
pub struct OfFolder {
    #[serde(default)]
    note: Option<FolderNote>,
    /// When PM first tried a backup that is due and got nowhere at all, and when it last did.
    #[serde(default)]
    tries: Option<(Moment, Moment)>,
}

#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
struct FolderNote {
    at: Moment,
    why: Why,
    #[serde(default)]
    dismissed: bool,
}

impl OfFolder {
    /// The note, unless a backup has reached the folder since.
    fn standing(&mut self, last: Option<Moment>) -> Option<&mut FolderNote> {
        self.note
            .as_mut()
            .filter(|note| last.is_none_or(|last| last <= note.at))
    }

    fn say(&mut self, at: DateTime<Utc>, why: Why) -> bool {
        self.note = Some(FolderNote {
            at: Moment(at),
            why,
            dismissed: false,
        });
        true
    }

    /// Another place got its backup, so the run is over ([`record`]).
    pub fn record(&mut self, at: DateTime<Utc>, why: Why, last: Option<Moment>) -> bool {
        self.tries = None;
        match self.standing(last) {
            Some(note) if !note.dismissed && note.why == why => false,
            _ => self.say(at, why),
        }
    }

    /// No place got one, and PM tries again in a few minutes ([`still_trying`]).
    pub fn still_trying(&mut self, now: DateTime<Utc>, why: Why, last: Option<Moment>) -> bool {
        let since = self
            .tries
            .and_then(|(since, tried)| going_on(since.0, tried.0, last.map(|last| last.0), now))
            .unwrap_or(now);
        self.tries = Some((Moment(since), Moment(now)));
        now.signed_duration_since(since) >= PATIENCE && self.still_missed(since, why, last)
    }

    /// A backup that was for the folder alone, to catch up, didn't get there. PM tries again within the hour,
    /// so a note that was dismissed isn't brought back; one that is up says what is in the way now.
    pub fn still_missed(&mut self, at: DateTime<Utc>, why: Why, last: Option<Moment>) -> bool {
        match self.standing(last) {
            Some(note) => {
                let news = !note.dismissed && note.why != why;
                note.why = why;
                news
            }
            None => self.say(at, why),
        }
    }

    pub fn dismiss(&mut self) {
        if let Some(note) = &mut self.note {
            note.dismissed = true;
        }
    }
}

/// When the tries that got nowhere began, if they are still going on. A backup since then, by hand, ended
/// them; so did a stretch without a try as long as [`PATIENCE`] (the computer was off, or automatic
/// backups were). A date ahead of the clock isn't one.
fn going_on(
    since: DateTime<Utc>,
    last_try: DateTime<Utc>,
    backed_up: Option<DateTime<Utc>>,
    now: DateTime<Utc>,
) -> Option<DateTime<Utc>> {
    let going_on = backed_up.is_none_or(|at| at <= since)
        && since <= last_try
        && last_try <= now
        && now.signed_duration_since(last_try) < PATIENCE;
    going_on.then_some(since)
}

fn trying_since(conn: &Connection, now: DateTime<Utc>) -> Result<Option<DateTime<Utc>>> {
    let raw = db::get_setting(conn, BACKUP_TRYING_KEY)?.unwrap_or_default();
    let time = |t: &str| {
        DateTime::parse_from_rfc3339(t)
            .ok()
            .map(|t| t.with_timezone(&Utc))
    };
    let Some((since, last_try)) = raw
        .split_once(' ')
        .and_then(|(since, last)| Some((time(since)?, time(last)?)))
    else {
        return Ok(None);
    };
    let backed_up = db::get_setting_time(conn, LAST_BACKUP_AT_KEY);
    Ok(going_on(since, last_try, backed_up, now))
}

/// The note as it still stands: not dismissed, only destinations that are still ticked and have had no
/// backup since, and nothing at all once automatic backups are off. `folder` is what this computer's own file
/// has of the folder.
pub fn current(conn: &Connection, folder: Option<&Choice>) -> Result<Option<MissedNote>> {
    let clouds = of_the_clouds(conn)?;
    let mut folder = folder.filter(|choice| choice.enabled).cloned();
    let of_folder = folder
        .as_mut()
        .and_then(|choice| choice.missed.standing(choice.last_backup_at))
        .filter(|note| !note.dismissed);
    let Some(of_folder) = of_folder.filter(|_| is_on(conn).unwrap_or(false)) else {
        return Ok(clouds);
    };
    let mut note = clouds.unwrap_or(MissedNote {
        at: of_folder.at.into(),
        missed: Vec::new(),
    });
    // One date for both: of the run that was the last to miss something.
    if Moment::try_from(note.at.clone()).is_ok_and(|at| at < of_folder.at) {
        note.at = of_folder.at.into();
    }
    note.missed.push(Missed {
        kind: "folder".into(),
        why: of_folder.why,
    });
    Ok(Some(note))
}

/// Whether there are automatic backups.
fn is_on(conn: &Connection) -> Result<bool> {
    let freq = db::get_setting(conn, BACKUP_FREQUENCY_KEY)?.unwrap_or_default();
    Ok(Frequency::from_setting(&freq) != Frequency::Off)
}

/// [`current`] without the folder.
fn of_the_clouds(conn: &Connection) -> Result<Option<MissedNote>> {
    let Some(Stored {
        mut note,
        dismissed: false,
    }) = stored(conn)?
    else {
        return Ok(None);
    };
    if !is_on(conn)? || DateTime::parse_from_rfc3339(&note.at).is_err() {
        return Ok(None);
    }
    let all = std::mem::take(&mut note.missed);
    for m in all {
        let ticked = match m.kind.as_str() {
            "proton" => setting_bool(conn, BACKUP_PROTON_ENABLED_KEY, true),
            "gdrive" => setting_bool(conn, BACKUP_GDRIVE_ENABLED_KEY, false),
            _ => false,
        };
        if ticked && !reached_since(conn, &m, &note) {
            note.missed.push(m);
        }
    }
    Ok((!note.missed.is_empty()).then_some(note))
}

/// The person has read it. What it said of the folder is put away by [`OfFolder::dismiss`].
pub fn dismiss(conn: &Connection) -> Result<()> {
    let Some(mut row) = stored(conn)? else {
        return Ok(());
    };
    row.dismissed = true;
    write(conn, &row)
}

/// When a backup last reached one of the two clouds.
pub fn stamp(conn: &Connection, kind: &str) -> Option<DateTime<Utc>> {
    db::get_setting_time(conn, &last_backup_at_key(kind))
}

#[cfg(test)]
mod tests {
    use super::*;
    use chrono::TimeZone;

    const DB_KEY: &str = "00112233445566778899aabbccddeeff00112233445566778899aabbccddeeff";

    fn open() -> (tempfile::TempDir, Connection) {
        let dir = tempfile::tempdir().unwrap();
        let conn = db::open(&dir.path().join("pm.sqlite"), DB_KEY).unwrap();
        db::set_setting(&conn, BACKUP_FREQUENCY_KEY, "weekly").unwrap();
        db::set_bool(&conn, BACKUP_GDRIVE_ENABLED_KEY, true).unwrap();
        (dir, conn)
    }

    /// With no folder.
    fn current(conn: &Connection) -> Result<Option<MissedNote>> {
        super::current(conn, None)
    }

    fn a_folder(missed: OfFolder, last: Option<DateTime<Utc>>) -> Choice {
        Choice {
            folder: "backups".into(),
            id: "0".repeat(32),
            enabled: true,
            last_backup_at: last.map(Moment),
            missed,
        }
    }

    fn day(d: u32) -> DateTime<Utc> {
        Utc.with_ymd_and_hms(2026, 12, d, 9, 0, 0).unwrap()
    }

    fn reached(conn: &Connection, kind: &str, at: DateTime<Utc>) {
        db::set_setting(conn, &last_backup_at_key(kind), &at.to_rfc3339()).unwrap();
    }

    fn missed(kind: &str, why: Why) -> Missed {
        Missed {
            kind: kind.into(),
            why,
        }
    }

    fn kinds(conn: &Connection) -> Vec<String> {
        current(conn)
            .unwrap()
            .map(|n| n.missed.into_iter().map(|m| m.kind).collect())
            .unwrap_or_default()
    }

    #[test]
    fn a_note_stands_until_the_destination_gets_a_backup() {
        let (_dir, conn) = open();
        reached(&conn, "proton", day(1));
        assert_eq!(current(&conn).unwrap(), None);
        let note = || vec![missed("proton", Why::ToolFailed)];
        assert!(record(&conn, day(8), note()).unwrap());
        assert_eq!(kinds(&conn), ["proton"]);
        // The next run misses it for the same reason: nothing new to say, and the date is the first's.
        assert!(!record(&conn, day(15), note()).unwrap());
        assert_eq!(current(&conn).unwrap().unwrap().at, day(8).to_rfc3339());
        // Another reason is news.
        assert!(record(&conn, day(15), vec![missed("proton", Why::SignedOut)]).unwrap());
        // A backup by hand reaches it: no one had to clear the note.
        reached(&conn, "proton", day(16));
        assert_eq!(current(&conn).unwrap(), None);
    }

    #[test]
    fn a_run_that_reached_everything_clears_the_note() {
        let (_dir, conn) = open();
        assert!(record(&conn, day(8), vec![missed("gdrive", Why::NoAccess)]).unwrap());
        assert_eq!(kinds(&conn), ["gdrive"]);
        assert!(record(&conn, day(15), Vec::new()).unwrap());
        assert_eq!(kinds(&conn), Vec::<String>::new());
        assert!(!record(&conn, day(22), Vec::new()).unwrap());
    }

    #[test]
    fn unticking_dismissing_or_switching_off_ends_it() {
        let (_dir, conn) = open();
        reached(&conn, "proton", day(1));
        let both = || {
            vec![
                missed("proton", Why::ToolMissing),
                missed("gdrive", Why::Failed),
            ]
        };
        record(&conn, day(8), both()).unwrap();
        assert_eq!(kinds(&conn), ["proton", "gdrive"]);
        db::set_bool(&conn, BACKUP_PROTON_ENABLED_KEY, false).unwrap();
        assert_eq!(kinds(&conn), ["gdrive"]);
        db::set_setting(&conn, BACKUP_FREQUENCY_KEY, "off").unwrap();
        assert_eq!(kinds(&conn), Vec::<String>::new());
        db::set_setting(&conn, BACKUP_FREQUENCY_KEY, "weekly").unwrap();
        dismiss(&conn).unwrap();
        assert_eq!(kinds(&conn), Vec::<String>::new());
    }

    /// The folder catches up by itself, tried every hour while that fails. What the note says of another place
    /// is none of that run's business.
    #[test]
    fn a_folder_that_catches_up_is_said_once_and_follows_the_reason() {
        let mut of = OfFolder::default();
        let why = |of: &mut OfFolder, last| of.standing(last).map(|n| (n.at.0, n.why, n.dismissed));
        assert!(of.record(day(8), Why::Away, None));
        assert!(!of.still_missed(day(9), Why::Away, None));
        assert!(of.still_missed(day(9), Why::NoRoom, None));
        assert_eq!(why(&mut of, None), Some((day(8), Why::NoRoom, false)));
        // Dismissed, the hourly tries keep still, whatever they run into. The next whole run doesn't.
        of.dismiss();
        assert!(!of.still_missed(day(9), Why::Failed, None));
        assert!(of.record(day(15), Why::Failed, None));
        assert!(!of.record(day(22), Why::Failed, None), "still up");
        // It got there, and the next time it fails is news.
        let last = Some(Moment(day(23)));
        assert_eq!(why(&mut of, last), None);
        assert!(of.still_missed(day(24), Why::Failed, last));
        assert_eq!(why(&mut of, last), Some((day(24), Why::Failed, false)));
    }

    /// The only place there is, a drive that is put away, is no news before a day is over.
    #[test]
    fn a_folder_that_gets_nowhere_is_said_after_a_day_of_trying() {
        let mut of = OfFolder::default();
        let tries = |of: &mut OfFolder, from: DateTime<Utc>, hours: i64, last: Option<Moment>| {
            let mut said = false;
            for h in 0..hours {
                said |= of.still_trying(from + Duration::hours(h), Why::Away, last);
            }
            said
        };
        assert!(!tries(&mut of, day(8), 24, None));
        assert!(tries(&mut of, day(9), 1, None));
        assert!(!tries(&mut of, day(9), 5, None), "said once");
        of.dismiss();
        assert!(!tries(&mut of, day(9) + Duration::hours(5), 40, None));
        // A backup by hand ends it, and the next wait is a day again.
        let last = Some(Moment(day(11)));
        assert!(!tries(&mut of, day(12), 24, last));
        assert!(tries(&mut of, day(13), 1, last));
    }

    #[test]
    fn the_folder_is_named_beside_the_clouds_and_only_from_its_own_file() {
        let (_dir, conn) = open();
        let gdrive = || missed("gdrive", Why::Failed);
        let mut of = OfFolder::default();
        of.record(day(9), Why::NoRoom, None);
        let folder = a_folder(of, None);
        let with = |folder: &Choice| super::current(&conn, Some(folder)).unwrap();
        let alone = with(&folder).unwrap();
        assert_eq!(alone.at, day(9).to_rfc3339());
        assert_eq!(alone.missed, [missed("folder", Why::NoRoom)]);
        record(&conn, day(8), vec![gdrive()]).unwrap();
        let both = with(&folder).unwrap();
        assert_eq!(both.at, day(9).to_rfc3339());
        assert_eq!(both.missed, [gdrive(), missed("folder", Why::NoRoom)]);
        // Reached since, unticked, dismissed, or another folder: the clouds' part stands by itself.
        let mut dismissed = folder.clone();
        dismissed.missed.dismiss();
        let unticked = Choice {
            enabled: false,
            ..folder.clone()
        };
        let reached = a_folder(folder.missed.clone(), Some(day(10)));
        for other in [dismissed, unticked, reached] {
            assert_eq!(with(&other).unwrap().missed, [gdrive()]);
        }
        assert_eq!(kinds(&conn), ["gdrive"]);
        db::set_setting(&conn, BACKUP_FREQUENCY_KEY, "off").unwrap();
        assert_eq!(with(&folder), None);
        // The store never says anything of a folder.
        db::set_setting(&conn, BACKUP_FREQUENCY_KEY, "weekly").unwrap();
        record(&conn, day(20), vec![missed("folder", Why::Away)]).unwrap();
        assert_eq!(kinds(&conn), Vec::<String>::new());
    }

    /// Proton Drive is ticked by default, so someone who only ever set up Google Drive has it ticked.
    #[test]
    fn a_destination_nobody_set_up_is_never_named() {
        let (_dir, conn) = open();
        assert!(!record(&conn, day(8), vec![missed("proton", Why::ToolMissing)]).unwrap());
        assert_eq!(current(&conn).unwrap(), None);
        // One that was signed in and failed is set up, though no backup ever reached it.
        assert!(record(&conn, day(8), vec![missed("proton", Why::Failed)]).unwrap());
        assert_eq!(kinds(&conn), ["proton"]);
    }

    #[test]
    fn the_same_miss_after_a_backup_by_hand_is_said_again() {
        let (_dir, conn) = open();
        reached(&conn, "proton", day(1));
        let note = || vec![missed("proton", Why::SignedOut)];
        record(&conn, day(8), note()).unwrap();
        reached(&conn, "proton", day(10));
        assert_eq!(kinds(&conn), Vec::<String>::new());
        assert!(record(&conn, day(17), note()).unwrap());
        assert_eq!(current(&conn).unwrap().unwrap().at, day(17).to_rfc3339());
    }

    #[test]
    fn a_later_run_speaks_again_after_a_dismissal() {
        let (_dir, conn) = open();
        let note = || vec![missed("gdrive", Why::NoAccess)];
        record(&conn, day(8), note()).unwrap();
        dismiss(&conn).unwrap();
        assert_eq!(kinds(&conn), Vec::<String>::new());
        assert!(record(&conn, day(15), note()).unwrap());
        assert_eq!(kinds(&conn), ["gdrive"]);
    }

    /// Tries of one due backup, an hour apart, from `from` for `hours`: whether any of them spoke.
    fn tries(conn: &Connection, from: DateTime<Utc>, hours: i64, why: Why) -> bool {
        (0..hours).fold(false, |said, h| {
            let now = from + Duration::hours(h);
            still_trying(conn, now, vec![missed("gdrive", why)]).unwrap() || said
        })
    }

    #[test]
    fn a_backup_that_gets_nowhere_is_said_after_a_day_of_trying() {
        let (_dir, conn) = open();
        // Counted from the first try, so also for a first backup that never works.
        assert!(!tries(&conn, day(8), 24, Why::Failed));
        assert_eq!(kinds(&conn), Vec::<String>::new());
        assert!(tries(&conn, day(9), 1, Why::Failed));
        assert_eq!(current(&conn).unwrap().unwrap().at, day(8).to_rfc3339());
        assert!(!tries(&conn, day(9), 5, Why::Failed), "said once");
        // It works in the end. The next time it fails, the day starts again.
        reached(&conn, "gdrive", day(10));
        db::set_setting(&conn, LAST_BACKUP_AT_KEY, &day(10).to_rfc3339()).unwrap();
        record(&conn, day(10), Vec::new()).unwrap();
        assert!(!tries(&conn, day(17), 24, Why::Failed));
        assert!(tries(&conn, day(18), 1, Why::Failed));
    }

    #[test]
    fn a_dismissed_note_stays_away_whatever_the_next_tries_run_into() {
        let (_dir, conn) = open();
        assert!(tries(&conn, day(8), 25, Why::Failed));
        // While it is up, it follows the reason.
        assert!(tries(&conn, day(9) + Duration::hours(1), 1, Why::NoAccess));
        assert_eq!(
            current(&conn).unwrap().unwrap().missed[0].why,
            Why::NoAccess
        );
        dismiss(&conn).unwrap();
        for (h, why) in [(2, Why::Failed), (3, Why::NoAccess), (4, Why::Failed)] {
            assert!(!tries(&conn, day(9) + Duration::hours(h), 1, why));
            assert_eq!(kinds(&conn), Vec::<String>::new());
        }
        // Another place in trouble is news.
        reached(&conn, "proton", day(1));
        let both = vec![
            missed("proton", Why::SignedOut),
            missed("gdrive", Why::Failed),
        ];
        assert!(still_trying(&conn, day(9) + Duration::hours(5), both).unwrap());
        assert_eq!(kinds(&conn), ["proton", "gdrive"]);
    }

    #[test]
    fn a_wait_ends_with_a_backup_by_hand_or_with_the_computer_off() {
        let (_dir, conn) = open();
        assert!(!tries(&conn, day(8), 20, Why::Failed));
        // By hand: the schedule counts from it, and so does the next wait.
        db::set_setting(&conn, LAST_BACKUP_AT_KEY, &day(9).to_rfc3339()).unwrap();
        assert!(!tries(&conn, day(9) + Duration::hours(1), 20, Why::Failed));
        // Off for a week: the first try after it says nothing about the week before.
        assert!(!tries(&conn, day(17), 24, Why::Failed));
        assert!(tries(&conn, day(18), 1, Why::Failed));
        assert_eq!(current(&conn).unwrap().unwrap().at, day(17).to_rfc3339());
        // The clock set back a year and forward again neither speaks nor breaks it.
        dismiss(&conn).unwrap();
        assert!(!tries(&conn, day(18) - Duration::days(365), 2, Why::Failed));
        assert!(!tries(&conn, day(18) + Duration::hours(2), 2, Why::Failed));
    }

    #[test]
    fn a_run_stopped_by_hand_still_says_what_was_not_ready() {
        let (_dir, conn) = open();
        reached(&conn, "proton", day(1));
        // Nothing was in the way, so there is nothing to say.
        assert!(!stopped(&conn, day(8), Vec::new()).unwrap());
        assert_eq!(kinds(&conn), Vec::<String>::new());
        assert!(stopped(&conn, day(8), vec![missed("proton", Why::SignedOut)]).unwrap());
        assert_eq!(kinds(&conn), ["proton"]);
        // What the note says already stays beside it, and goes once a run did reach it.
        db::set_setting(&conn, BACKUP_MISSED_KEY, "").unwrap();
        record(&conn, day(9), vec![missed("gdrive", Why::Failed)]).unwrap();
        assert!(stopped(&conn, day(10), vec![missed("proton", Why::SignedOut)]).unwrap());
        assert_eq!(kinds(&conn), ["proton", "gdrive"]);
        reached(&conn, "gdrive", day(11));
        assert!(stopped(&conn, day(11), vec![missed("proton", Why::SignedOut)]).unwrap());
        assert_eq!(kinds(&conn), ["proton"]);
    }

    #[test]
    fn a_place_set_up_and_never_reached_stays_named_once_it_is_signed_out() {
        let (_dir, conn) = open();
        record(&conn, day(8), vec![missed("proton", Why::Failed)]).unwrap();
        assert!(record(&conn, day(15), vec![missed("proton", Why::SignedOut)]).unwrap());
        assert_eq!(kinds(&conn), ["proton"]);
    }

    #[test]
    fn a_row_pm_did_not_write_says_nothing() {
        let (_dir, conn) = open();
        for raw in [
            "{",
            "[]",
            r#"{"at":"soon","missed":[{"kind":"gdrive","why":"no_access"}]}"#,
        ] {
            db::set_setting(&conn, BACKUP_MISSED_KEY, raw).unwrap();
            assert_eq!(current(&conn).unwrap(), None, "{raw}");
        }
    }
}
