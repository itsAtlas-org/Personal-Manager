// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

//! Keeping a just-saved event on screen until a sync shows it (rule R4).
//!
//! A save writes Google's reply into the mirror at once. But a background sync that started before
//! the save can finish after it, holding the event as it was, and would put the old version back. So
//! every save leaves an entry here for ten minutes, and each sync merges its fetch through them:
//! - the fetch shows the version PM saved (the same etag): it landed, and the entry goes;
//! - Google's `updated` for the event is strictly later than the saved version's: someone changed it
//!   since, upstream wins, and the entry goes;
//! - otherwise the fetch is older than the save, and the saved version stays.
//!
//! Only a fetch that STARTED after the save may settle its entry. One that started before can't have
//! seen the save, whatever it shows, so it is overlaid and the entry stays for the next. (C4 also
//! makes the sync single-flight, so an older fetch can never arrive after a newer one has settled an
//! entry. A download of history is the exception: it runs beside the others, and [`keep_newer`] holds it
//! to what the mirror held when it began.)
//!
//! `updated` is only ever compared with another `updated` from Google, never with this computer's
//! clock (which has run hours off). An entry expires after ten minutes by the monotonic clock OR the
//! wall clock: `Instant` stands still while Linux and macOS are suspended (the lesson `power.rs`
//! records), so a save from before an overnight sleep would otherwise still outrank the first fetch
//! after it, and bring back an event deleted overnight.
//!
//! The entries are also in the store (`calendar_just_saved`), so that a restart in those ten minutes
//! doesn't put an older version back on screen ([`RecentWrites::read_back`], [`RecentWrites::write_down`]).
//! They are this computer's: no copy of the store that leaves it takes them along.

use std::collections::{HashMap, HashSet};
use std::time::{Duration, Instant, SystemTime};

use rusqlite::Connection;
use serde::{Deserialize, Serialize};

use crate::calendar::{self, Band, CalendarEvent};
use crate::calendar_history::{start_instant, RowVersions};
use crate::error::Result;

/// How long a save outranks a fetch that doesn't show it yet.
pub const TTL: Duration = Duration::from_secs(10 * 60);

/// A moment on both clocks.
#[derive(Debug, Clone, Copy)]
pub struct Stamp {
    pub mono: Instant,
    pub wall: SystemTime,
}

impl Stamp {
    pub fn now() -> Self {
        Stamp {
            mono: Instant::now(),
            wall: SystemTime::now(),
        }
    }

    /// Whether `TTL` has passed since `self` by either clock. A wall clock that jumped backwards
    /// counts as no time, so a clock correction can only end a hold early, never extend it.
    fn expired_at(&self, now: Stamp) -> bool {
        now.mono.saturating_duration_since(self.mono) >= TTL
            || now
                .wall
                .duration_since(self.wall)
                .is_ok_and(|gap| gap >= TTL)
    }
}

/// What PM last did to one mirror row.
#[derive(Clone)]
enum Entry {
    /// Saved: Google's reply, as a row. Boxed so a delete entry doesn't carry a whole row's space.
    /// `created`: the row is new (a split's new series), so a list that doesn't show it yet may only
    /// be lagging, not proof it was deleted.
    Upsert {
        row: Box<CalendarEvent>,
        created: bool,
    },
    /// Deleted: the version that was deleted.
    Delete {
        etag: Option<String>,
        updated: Option<String>,
    },
}

/// The saves of the last ten minutes, by (calendar id, row id).
#[derive(Default)]
pub struct RecentWrites {
    entries: HashMap<(String, String), (Entry, Stamp)>,
    /// What changed since it was last written down.
    touched: HashSet<(String, String)>,
    /// The store they were read back from.
    store: Option<String>,
}

/// An [`Entry`] as it is written down.
#[derive(Serialize, Deserialize)]
#[serde(tag = "did", rename_all = "snake_case")]
enum Written {
    Upsert {
        row: String,
        created: bool,
    },
    Delete {
        etag: Option<String>,
        updated: Option<String>,
    },
}

impl Entry {
    fn written(&self) -> Result<String> {
        serde_json::to_string(&match self {
            Entry::Upsert { row, created } => Written::Upsert {
                row: calendar::row_to_keep(row)?,
                created: *created,
            },
            Entry::Delete { etag, updated } => Written::Delete {
                etag: etag.clone(),
                updated: updated.clone(),
            },
        })
        .map_err(|_| calendar::unreadable())
    }

    fn read(json: &str) -> Result<Entry> {
        Ok(
            match serde_json::from_str(json).map_err(|_| calendar::unreadable())? {
                Written::Upsert { row, created } => Entry::Upsert {
                    row: Box::new(calendar::row_kept(&row)?),
                    created,
                },
                Written::Delete { etag, updated } => Entry::Delete { etag, updated },
            },
        )
    }
}

/// A fetch after the recent saves are laid over it.
pub struct Merged {
    pub rows: Vec<CalendarEvent>,
    /// Rows a save deleted that an INCOMPLETE fetch can't drop by omission (it only upserts), so the
    /// caller deletes them explicitly. Empty after a complete fetch, which drops them by leaving them
    /// out of `rows`.
    pub deletes: Vec<String>,
}

impl RecentWrites {
    /// The saves written down in this store, read once for each store PM opens. Their age goes by the wall
    /// clock alone, as this run's other clock began after them.
    pub fn read_back(&mut self, conn: &Connection, now: Stamp) -> Result<()> {
        let store = conn.path().unwrap_or_default().to_string();
        if self.store.as_ref() == Some(&store) {
            return Ok(());
        }
        if self.store.is_some() {
            self.entries.clear();
            self.touched.clear();
        }
        let mut stmt =
            conn.prepare("SELECT calendar_id, row_id, what, saved_at FROM calendar_just_saved")?;
        let written = stmt
            .query_map([], |r| {
                Ok((
                    (r.get::<_, String>(0)?, r.get::<_, String>(1)?),
                    r.get::<_, String>(2)?,
                    r.get::<_, i64>(3)?,
                ))
            })?
            .collect::<rusqlite::Result<Vec<_>>>()?;
        for (key, what, saved_at) in written {
            let at = Stamp {
                mono: now.mono,
                wall: SystemTime::UNIX_EPOCH
                    + Duration::from_secs(u64::try_from(saved_at).unwrap_or_default()),
            };
            match Entry::read(&what) {
                // One from after this moment is a clock that was set back: nothing tells its age.
                Ok(entry) if at.wall <= now.wall + Duration::from_secs(5) => {
                    self.entries.entry(key).or_insert((entry, at));
                }
                _ => {
                    self.touched.insert(key);
                }
            }
        }
        self.store = Some(store);
        Ok(())
    }

    /// Write down what changed since the last time.
    pub fn write_down(&mut self, conn: &Connection) -> Result<()> {
        for key in &self.touched {
            match self.entries.get(key) {
                Some((entry, at)) => conn.execute(
                    "INSERT OR REPLACE INTO calendar_just_saved(calendar_id, row_id, what, saved_at) \
                     VALUES (?1, ?2, ?3, ?4)",
                    rusqlite::params![
                        key.0,
                        key.1,
                        entry.written()?,
                        at.wall
                            .duration_since(SystemTime::UNIX_EPOCH)
                            .map_or(0, |since| since.as_secs().cast_signed()),
                    ],
                )?,
                None => conn.execute(
                    "DELETE FROM calendar_just_saved WHERE calendar_id = ?1 AND row_id = ?2",
                    rusqlite::params![key.0, key.1],
                )?,
            };
        }
        self.touched.clear();
        Ok(())
    }

    fn put(&mut self, key: (String, String), entry: Entry, at: Stamp) {
        self.touched.insert(key.clone());
        self.entries.insert(key, (entry, at));
    }

    /// Remember a saved row (Google's reply, parsed). A row PM created moments ago keeps that
    /// tolerance through a later save of it (RC17).
    pub fn record_upsert(&mut self, row: CalendarEvent, at: Stamp) {
        let key = (row.calendar_id.clone(), row.id.clone());
        let created = matches!(
            self.entries.get(&key),
            Some((Entry::Upsert { created: true, .. }, _))
        );
        let row = Box::new(row);
        self.put(key, Entry::Upsert { row, created }, at);
    }

    /// Remember a row PM just created (a split's new series, found in a re-fetch). Until a fetch shows
    /// it or ten minutes pass, a fetch without it doesn't take it off the screen: Google's list can
    /// lag behind a new event, and a missing row isn't proof it was deleted.
    pub fn record_create(&mut self, row: CalendarEvent, at: Stamp) {
        let key = (row.calendar_id.clone(), row.id.clone());
        let entry = Entry::Upsert {
            row: Box::new(row),
            created: true,
        };
        self.put(key, entry, at);
    }

    /// Remember a deleted row, with the version that was deleted.
    pub fn record_delete(
        &mut self,
        calendar_id: &str,
        row_id: &str,
        etag: Option<String>,
        updated: Option<String>,
        at: Stamp,
    ) {
        let key = (calendar_id.to_string(), row_id.to_string());
        self.put(key, Entry::Delete { etag, updated }, at);
    }

    /// Whether anything is waiting to be reconciled.
    pub fn is_empty(&self) -> bool {
        self.entries.is_empty()
    }

    /// Lay this calendar's recent saves over a fresh fetch of the whole of it ([`Self::merge_band`]
    /// for a listing that holds every row).
    #[cfg(test)]
    pub fn merge(
        &mut self,
        calendar_id: &str,
        fetched: Vec<CalendarEvent>,
        complete: bool,
        fetch_started: Instant,
        now: Stamp,
    ) -> Merged {
        self.merge_band(calendar_id, fetched, complete, fetch_started, now, |_| true)
    }

    /// Lay this calendar's recent saves over a fresh fetch of it, dropping each entry the fetch
    /// settles. `complete` is the fetch's own verdict on whether it saw the whole of what it asked
    /// for; `fetch_started` is when it began, which decides whether it may settle anything. `holds`
    /// says whether the fetch's listing speaks for a row that starts at `start` (#1047: a fetch now
    /// lists one band of the calendar, and a row missing from it proves nothing unless the band
    /// holds it); `None` asks about a deleted row, whose start the entry doesn't keep.
    pub fn merge_band(
        &mut self,
        calendar_id: &str,
        fetched: Vec<CalendarEvent>,
        complete: bool,
        fetch_started: Instant,
        now: Stamp,
        holds: impl Fn(Option<&str>) -> bool,
    ) -> Merged {
        let touched = &mut self.touched;
        self.entries.retain(|key, (_, at)| {
            let holds = !at.expired_at(now);
            if !holds {
                touched.insert(key.clone());
            }
            holds
        });
        let mut rows = fetched;
        let mut deletes = Vec::new();
        let keys: Vec<(String, String)> = self
            .entries
            .keys()
            .filter(|(cal, _)| cal == calendar_id)
            .cloned()
            .collect();
        for key in keys {
            let (entry, at) = &self.entries[&key];
            // A fetch that began before the save can't have seen it: it may only be overlaid.
            let may_settle = fetch_started >= at.mono;
            let row_id = key.1.as_str();
            // Judged on the last copy of a repeated id, as that's the one the mirror keeps.
            let position = rows.iter().rposition(|r| r.id == row_id);
            let settled = match (entry, position) {
                (Entry::Upsert { row: saved, .. }, Some(i)) => {
                    let fetched = &rows[i];
                    let landed = fetched.etag.is_some() && fetched.etag == saved.etag;
                    // Changed in Google after the save: upstream wins, whenever the fetch began.
                    let upstream_won =
                        strictly_later(fetched.updated.as_deref(), saved.updated.as_deref());
                    if !(landed || upstream_won) {
                        // The fetch is older than the save. Every copy: a fetch that repeats an id
                        // would otherwise write the old version back (the mirror keeps the last).
                        for row in rows.iter_mut().filter(|r| r.id == row_id) {
                            *row = (**saved).clone();
                        }
                    }
                    may_settle && (landed || upstream_won)
                }
                // A fetch of another band says nothing of the save, and writes nothing over its row:
                // the row stays as the mirror holds it (which may be newer than the save, from a fetch
                // that couldn't settle it), and the entry waits for its own band's fetch.
                (Entry::Upsert { row: saved, .. }, None) if !holds(Some(&saved.start)) => false,
                // Missing from a complete fetch that began after the save, of a band that holds it:
                // deleted in Google since (or moved out of the band), and upstream wins. Not for a
                // row PM created: a list can lag behind a new event, so it stays on screen until a
                // fetch shows it or the entry expires. An incomplete or older fetch proves nothing,
                // so it shows the save.
                (
                    Entry::Upsert {
                        row: saved,
                        created,
                    },
                    None,
                ) => {
                    if complete && may_settle && !created {
                        true
                    } else {
                        rows.push((**saved).clone());
                        false
                    }
                }
                (Entry::Delete { etag, updated }, Some(i)) => {
                    let fetched = &rows[i];
                    let restored = strictly_later(fetched.updated.as_deref(), updated.as_deref())
                        && fetched.etag != *etag;
                    if restored {
                        may_settle // restored or changed in Google after the delete: upstream wins
                    } else {
                        // The fetch still shows the deleted version: hide every copy of it. `retain`,
                        // not `Vec::remove`: CodeQL's generated Rust models read `remove`'s
                        // bounds-check panic message as a log write of the fetched rows.
                        rows.retain(|r| r.id != row_id);
                        if !complete {
                            deletes.push(row_id.to_string());
                        }
                        false
                    }
                }
                // Gone from a complete fetch that began after the delete, of a listing that surely
                // holds it: it landed. An incomplete or older fetch, or a band that may not hold the
                // deleted row's start, proves nothing, so the entry stays until it expires, hiding
                // the row from any listing that still shows it (and an incomplete one deletes the
                // row explicitly).
                (Entry::Delete { .. }, None) => {
                    if !complete {
                        deletes.push(row_id.to_string());
                    }
                    complete && may_settle && holds(None)
                }
            };
            if settled {
                self.entries.remove(&key);
                self.touched.insert(key);
            }
        }
        Merged { rows, deletes }
    }
}

/// What a slow listing of `band` may still write. A download of history takes minutes, and meanwhile
/// changes from Google and saves of PM's own go on landing in the mirror, each of them newer than what
/// the listing had already read. `before` is what the mirror held when the listing began, `now` what it
/// holds as it is written. Returns the rows to write, and the ids it may not remove for being missing.
///
/// - A row that changed or appeared since `before` stays, unless the listing has it at a later version
///   (its later pages are read later).
/// - A row that was there and is gone was deleted meanwhile, and isn't put back.
/// - A listed event that starts outside the band isn't written: the request reaches past the band
///   (`calendar_history::margin`), and a newer fetch of the band next door may have moved or removed it.
///
/// Told by comparing versions, not by a clock: this computer's can run hours off Google's.
pub fn keep_newer(
    band: &Band,
    before: &RowVersions,
    now: &RowVersions,
    listed: Vec<CalendarEvent>,
) -> (Vec<CalendarEvent>, HashSet<String>) {
    let moved_on: HashSet<String> = now
        .iter()
        .filter(|(id, held)| before.get(*id) != Some(*held))
        .map(|(id, _)| id.clone())
        .collect();
    let rows = listed
        .into_iter()
        .filter(|e| {
            if start_instant(&e.start).is_some() && !band.holds(&e.start) {
                return false;
            }
            match now.get(&e.id) {
                Some(held) => {
                    !moved_on.contains(&e.id)
                        || strictly_later(e.updated.as_deref(), held.updated.as_deref())
                }
                None => !before.contains_key(&e.id),
            }
        })
        .collect();
    (rows, moved_on)
}

/// Whether Google's `a` is strictly after Google's `b`. Unknown or unparseable on either side is
/// "not later": the save keeps its place until it expires.
fn strictly_later(a: Option<&str>, b: Option<&str>) -> bool {
    let parse = |s: Option<&str>| s.and_then(|s| chrono::DateTime::parse_from_rfc3339(s).ok());
    match (parse(a), parse(b)) {
        (Some(a), Some(b)) => a > b,
        _ => false,
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::calendar_history::RowVersion;

    fn row(id: &str, summary: &str, etag: &str, updated: &str) -> CalendarEvent {
        CalendarEvent {
            id: format!("cal:{id}"),
            calendar_id: "cal".into(),
            summary: summary.into(),
            start: "2026-10-12T09:00:00Z".into(),
            etag: Some(etag.into()),
            updated: Some(updated.into()),
            ..Default::default()
        }
    }

    const T0: &str = "2026-10-12T08:00:00.000Z";
    const T1: &str = "2026-10-12T08:05:00.000Z";
    const T2: &str = "2026-10-12T08:10:00.000Z";

    fn summaries(m: &Merged) -> Vec<&str> {
        m.rows.iter().map(|r| r.summary.as_str()).collect()
    }

    /// A save at `saved`, and a moment a little after it on both clocks.
    fn clocks() -> (Stamp, Stamp) {
        let saved = Stamp::now();
        let after = Stamp {
            mono: saved.mono + Duration::from_secs(5),
            wall: saved.wall + Duration::from_secs(5),
        };
        (saved, after)
    }

    fn store() -> (tempfile::TempDir, Connection) {
        const KEY: &str = "00112233445566778899aabbccddeeff00112233445566778899aabbccddeeff";
        let dir = tempfile::tempdir().unwrap();
        let conn = crate::db::open(&dir.path().join("pm.sqlite"), KEY).unwrap();
        (dir, conn)
    }

    /// PM closed right after a save, and Google's listing still shows the version before it (#1723).
    #[test]
    fn a_save_counts_after_a_restart_too() {
        let (_dir, conn) = store();
        let (saved, after) = clocks();
        let mut w = RecentWrites::default();
        w.read_back(&conn, saved).unwrap();
        w.record_upsert(row("a", "New title", "\"2\"", T1), saved);
        w.record_delete("cal", "cal:b", Some("\"1\"".into()), Some(T0.into()), saved);
        w.write_down(&conn).unwrap();

        let old = || {
            vec![
                row("a", "Old title", "\"1\"", T0),
                row("b", "Gone", "\"1\"", T0),
            ]
        };
        let mut w = RecentWrites::default();
        w.read_back(&conn, after).unwrap();
        let merged = w.merge("cal", old(), true, after.mono, after);
        assert_eq!(summaries(&merged), vec!["New title"]);

        // Google shows it now: nothing is left for the next start.
        let listed = vec![row("a", "New title", "\"2\"", T1)];
        w.merge("cal", listed, true, after.mono, after);
        w.write_down(&conn).unwrap();
        let mut w = RecentWrites::default();
        w.read_back(&conn, after).unwrap();
        assert!(w.entries.is_empty());
    }

    /// Another store is opened in the same run: one vault's saves are never laid over another's calendar.
    #[test]
    fn the_saves_of_one_store_stay_with_it() {
        let ((_a, here), (_b, there)) = (store(), store());
        let (saved, after) = clocks();
        let mut w = RecentWrites::default();
        w.read_back(&here, saved).unwrap();
        w.record_upsert(row("a", "New title", "\"2\"", T1), saved);
        w.write_down(&here).unwrap();
        w.read_back(&there, after).unwrap();
        assert!(w.entries.is_empty());
        w.read_back(&here, after).unwrap();
        assert_eq!(w.entries.len(), 1);
    }

    /// #1047: a fetch lists one band. A save the band doesn't hold, missing from its complete listing,
    /// proves nothing, so the save keeps its protection for its own band's fetch, which may lag; and
    /// a delete, whose start isn't kept, settles only by a listing that holds everything.
    #[test]
    fn a_listing_of_another_band_settles_nothing_by_absence() {
        let (saved, after) = clocks();
        let mut w = RecentWrites::default();
        w.record_upsert(row("a", "Old event, renamed", "\"2\"", T1), saved);
        w.record_delete("cal", "cal:b", Some("\"1\"".into()), Some(T0.into()), saved);
        let elsewhere = |_: Option<&str>| false;
        let merged = w.merge_band("cal", vec![], true, after.mono, after, elsewhere);
        // Nothing written over the row either: the mirror's copy may be newer than the save.
        assert!(merged.rows.is_empty() && merged.deletes.is_empty());
        assert_eq!(w.entries.len(), 2, "neither is settled");
        // Its own band's listing, lagging, shows the old version: the save still wins.
        let merged = w.merge_band(
            "cal",
            vec![row("a", "Old event", "\"1\"", T0)],
            true,
            after.mono,
            after,
            |start| start.is_some(),
        );
        assert_eq!(summaries(&merged), vec!["Old event, renamed"]);
        // A listing of everything settles the delete by its absence.
        w.merge_band("cal", vec![], true, after.mono, after, |_| true);
        assert!(w.is_empty());
    }

    #[test]
    fn a_fetch_older_than_the_save_keeps_the_save_on_screen() {
        let (saved, after) = clocks();
        let mut w = RecentWrites::default();
        w.record_upsert(row("a", "New title", "\"2\"", T1), saved);
        let merged = w.merge(
            "cal",
            vec![row("a", "Old title", "\"1\"", T0)],
            true,
            after.mono,
            after,
        );
        assert_eq!(summaries(&merged), vec!["New title"]);
        assert!(!w.is_empty(), "kept until a fetch shows it");
    }

    #[test]
    fn a_fetch_showing_the_save_settles_it() {
        let (saved, after) = clocks();
        let mut w = RecentWrites::default();
        w.record_upsert(row("a", "New title", "\"2\"", T1), saved);
        let merged = w.merge(
            "cal",
            vec![row("a", "New title", "\"2\"", T1)],
            true,
            after.mono,
            after,
        );
        assert_eq!(summaries(&merged), vec!["New title"]);
        assert!(w.is_empty());
    }

    /// A reminder-only save changes the etag but not `updated`: the matching etag still settles it,
    /// and an older fetch with the same `updated` doesn't count as upstream winning.
    #[test]
    fn a_reminder_only_save_reconciles_on_the_etag() {
        let (saved, after) = clocks();
        let mut w = RecentWrites::default();
        w.record_upsert(row("a", "Standup", "\"2\"", T0), saved);
        let stale = w.merge(
            "cal",
            vec![row("a", "Standup", "\"1\"", T0)],
            true,
            after.mono,
            after,
        );
        assert_eq!(stale.rows[0].etag.as_deref(), Some("\"2\""));
        assert!(!w.is_empty());
        w.merge(
            "cal",
            vec![row("a", "Standup", "\"2\"", T0)],
            true,
            after.mono,
            after,
        );
        assert!(w.is_empty());
    }

    #[test]
    fn a_later_change_in_google_wins_over_the_save() {
        let (saved, after) = clocks();
        let mut w = RecentWrites::default();
        w.record_upsert(row("a", "Mine", "\"2\"", T1), saved);
        let merged = w.merge(
            "cal",
            vec![row("a", "Theirs", "\"3\"", T2)],
            true,
            after.mono,
            after,
        );
        assert_eq!(summaries(&merged), vec!["Theirs"]);
        assert!(w.is_empty());
    }

    #[test]
    fn a_saved_event_missing_from_a_later_complete_fetch_was_deleted_in_google() {
        let (saved, after) = clocks();
        let began_before = saved.mono - Duration::from_secs(1);
        let mut w = RecentWrites::default();
        w.record_upsert(row("a", "Saved", "\"2\"", T1), saved);
        let others = || vec![row("b", "Other", "\"1\"", T0)];
        // An older fetch, or one that didn't see the whole calendar, proves nothing: the save shows.
        let older = w.merge("cal", others(), true, began_before, after);
        assert_eq!(summaries(&older), vec!["Other", "Saved"]);
        let partial = w.merge("cal", others(), false, after.mono, after);
        assert_eq!(summaries(&partial), vec!["Other", "Saved"]);
        // A complete one that began after the save and lacks it: gone in Google, and settled.
        let complete = w.merge("cal", others(), true, after.mono, after);
        assert_eq!(summaries(&complete), vec!["Other"]);
        assert!(w.is_empty());
    }

    /// A row PM just created (a split's new series) isn't taken off the screen by a complete fetch
    /// that doesn't list it yet; a fetch that shows it settles it. A later save of the same row keeps
    /// that tolerance (RC17).
    #[test]
    fn a_created_row_outlasts_a_list_that_lags() {
        let (saved, after) = clocks();
        let others = || vec![row("b", "Other", "\"1\"", T0)];
        let mut w = RecentWrites::default();
        w.record_create(row("t", "New series", "\"1\"", T1), saved);
        let lagging = w.merge("cal", others(), true, after.mono, after);
        assert_eq!(summaries(&lagging), vec!["Other", "New series"]);
        assert!(!w.is_empty());
        w.record_upsert(row("t", "New series, renamed", "\"2\"", T2), saved);
        let still = w.merge("cal", others(), true, after.mono, after);
        assert_eq!(summaries(&still), vec!["Other", "New series, renamed"]);
        let shows = w.merge(
            "cal",
            vec![row("t", "New series, renamed", "\"2\"", T2)],
            true,
            after.mono,
            after,
        );
        assert_eq!(summaries(&shows), vec!["New series, renamed"]);
        assert!(w.is_empty());
        // C8b review R7: only a row first recorded as created keeps that tolerance. A save over a
        // recorded delete is a plain save, which a complete fetch without it settles as deleted.
        let mut w = RecentWrites::default();
        w.record_delete("cal", "cal:t", Some("\"1\"".into()), Some(T1.into()), saved);
        w.record_upsert(row("t", "Back again", "\"2\"", T2), saved);
        let gone = w.merge("cal", others(), true, after.mono, after);
        assert_eq!(summaries(&gone), vec!["Other"]);
        assert!(w.is_empty());
    }

    /// A fetch that began before the save shows what it shows, but settles nothing: only a fetch that
    /// began afterwards can know the save landed.
    #[test]
    fn a_fetch_that_began_before_the_save_settles_nothing() {
        let (saved, after) = clocks();
        let began_before = saved.mono - Duration::from_secs(1);
        let mut w = RecentWrites::default();
        w.record_upsert(row("a", "New title", "\"2\"", T1), saved);
        // Even showing the saved version (Google answered the save first, the list caught up).
        let early = w.merge(
            "cal",
            vec![row("a", "New title", "\"2\"", T1)],
            true,
            began_before,
            after,
        );
        assert_eq!(summaries(&early), vec!["New title"]);
        assert!(!w.is_empty());
        // A later-starting fetch settles it.
        w.merge(
            "cal",
            vec![row("a", "New title", "\"2\"", T1)],
            true,
            after.mono,
            after,
        );
        assert!(w.is_empty());

        // The same for a delete: an older complete fetch without the row proves nothing.
        w.record_delete("cal", "cal:b", Some("\"1\"".into()), Some(T0.into()), saved);
        w.merge("cal", vec![], true, began_before, after);
        assert!(!w.is_empty());
        let stale = w.merge(
            "cal",
            vec![row("b", "Dentist", "\"1\"", T0)],
            true,
            began_before,
            after,
        );
        assert!(stale.rows.is_empty(), "still hidden");
        w.merge("cal", vec![], true, after.mono, after);
        assert!(w.is_empty());
    }

    #[test]
    fn a_delete_stays_deleted_until_google_agrees() {
        let (saved, after) = clocks();
        let mut w = RecentWrites::default();
        w.record_delete("cal", "cal:a", Some("\"1\"".into()), Some(T0.into()), saved);
        // A stale fetch still has it: hidden.
        let stale = w.merge(
            "cal",
            vec![row("a", "Dentist", "\"1\"", T0)],
            true,
            after.mono,
            after,
        );
        assert!(stale.rows.is_empty());
        assert!(
            stale.deletes.is_empty(),
            "a complete fetch drops it by omission"
        );
        // A complete fetch without it: landed.
        let landed = w.merge("cal", vec![], true, after.mono, after);
        assert!(landed.rows.is_empty());
        assert!(w.is_empty());
    }

    /// A fetch that lists an event twice (a page boundary moving under the listing) mustn't let the
    /// second copy undo the save or the delete: the mirror keeps the last row written for an id.
    #[test]
    fn a_repeated_row_in_the_fetch_never_undoes_a_save_or_a_delete() {
        let (saved, after) = clocks();
        let mut w = RecentWrites::default();
        w.record_upsert(row("a", "New title", "\"2\"", T1), saved);
        let twice = || {
            vec![
                row("a", "Old title", "\"1\"", T0),
                row("b", "Other", "\"1\"", T0),
                row("a", "Old title", "\"1\"", T0),
            ]
        };
        let merged = w.merge("cal", twice(), true, after.mono, after);
        assert_eq!(summaries(&merged), vec!["New title", "Other", "New title"]);

        let mut w = RecentWrites::default();
        w.record_delete("cal", "cal:a", Some("\"1\"".into()), Some(T0.into()), saved);
        let merged = w.merge("cal", twice(), true, after.mono, after);
        assert_eq!(summaries(&merged), vec!["Other"]);

        // Copies that differ are judged on the last, the one the mirror keeps: a later change in
        // Google (or a restore) there wins, as it would for a single copy.
        let mut w = RecentWrites::default();
        w.record_upsert(row("a", "New title", "\"2\"", T1), saved);
        let changed_later = vec![
            row("a", "Old title", "\"1\"", T0),
            row("a", "Theirs", "\"3\"", T2),
        ];
        let merged = w.merge("cal", changed_later, true, after.mono, after);
        assert_eq!(merged.rows.last().unwrap().summary, "Theirs");
        assert!(w.is_empty());

        let mut w = RecentWrites::default();
        w.record_delete("cal", "cal:a", Some("\"1\"".into()), Some(T0.into()), saved);
        let restored_later = vec![
            row("a", "Dentist", "\"1\"", T0),
            row("a", "Dentist", "\"5\"", T2),
        ];
        let merged = w.merge("cal", restored_later, true, after.mono, after);
        assert_eq!(merged.rows.last().unwrap().etag.as_deref(), Some("\"5\""));
        assert!(w.is_empty());
    }

    #[test]
    fn an_incomplete_fetch_deletes_explicitly_and_proves_nothing() {
        let (saved, after) = clocks();
        let mut w = RecentWrites::default();
        w.record_delete("cal", "cal:a", Some("\"1\"".into()), Some(T0.into()), saved);
        let partial = w.merge("cal", vec![], false, after.mono, after);
        assert_eq!(partial.deletes, vec!["cal:a"]);
        assert!(!w.is_empty(), "an incomplete fetch can't show it landed");
        let still = w.merge(
            "cal",
            vec![row("a", "Dentist", "\"1\"", T0)],
            false,
            after.mono,
            after,
        );
        assert!(still.rows.is_empty());
        assert_eq!(still.deletes, vec!["cal:a"]);
    }

    #[test]
    fn an_event_restored_in_google_after_the_delete_comes_back() {
        let (saved, after) = clocks();
        let mut w = RecentWrites::default();
        w.record_delete("cal", "cal:a", Some("\"1\"".into()), Some(T0.into()), saved);
        let merged = w.merge(
            "cal",
            vec![row("a", "Dentist", "\"5\"", T2)],
            true,
            after.mono,
            after,
        );
        assert_eq!(summaries(&merged), vec!["Dentist"]);
        assert!(w.is_empty());
    }

    #[test]
    fn entries_expire_after_ten_minutes_and_stay_per_calendar() {
        let (saved, after) = clocks();
        let mut w = RecentWrites::default();
        w.record_upsert(row("a", "New title", "\"2\"", T1), saved);
        // Another calendar's fetch leaves it alone.
        let other = w.merge("other", vec![], true, after.mono, after);
        assert!(other.rows.is_empty());
        assert!(!w.is_empty());
        // Ten minutes on, the fetch simply wins.
        let later = Stamp {
            mono: saved.mono + TTL + Duration::from_secs(1),
            wall: saved.wall + TTL + Duration::from_secs(1),
        };
        let merged = w.merge(
            "cal",
            vec![row("a", "Old title", "\"1\"", T0)],
            true,
            later.mono,
            later,
        );
        assert_eq!(summaries(&merged), vec!["Old title"]);
        assert!(w.is_empty());
    }

    /// The laptop slept all night: the monotonic clock moved two minutes, the wall clock eight
    /// hours. The save is long stale, and an event deleted overnight must not come back.
    #[test]
    fn a_save_from_before_a_long_sleep_has_expired() {
        let saved = Stamp::now();
        let woke = Stamp {
            mono: saved.mono + Duration::from_secs(120),
            wall: saved.wall + Duration::from_secs(8 * 3600),
        };
        let mut w = RecentWrites::default();
        w.record_upsert(row("a", "Dentist", "\"2\"", T1), saved);
        let merged = w.merge("cal", vec![], true, woke.mono, woke);
        assert!(merged.rows.is_empty());
        assert!(w.is_empty());
        // A wall clock set BACK doesn't extend a hold, and doesn't end it either.
        let mut w = RecentWrites::default();
        w.record_upsert(row("a", "Dentist", "\"2\"", T1), saved);
        let back = Stamp {
            mono: saved.mono + Duration::from_secs(60),
            wall: saved.wall - Duration::from_secs(3600),
        };
        // (An incomplete fetch, so only the clocks could end the hold.)
        let held = w.merge("cal", vec![], false, back.mono, back);
        assert_eq!(summaries(&held), vec!["Dentist"]);
        assert!(!w.is_empty());
    }

    #[test]
    fn unparseable_updated_never_counts_as_later() {
        assert!(!strictly_later(Some("yesterday"), Some(T0)));
        assert!(!strictly_later(None, Some(T0)));
        assert!(strictly_later(Some(T1), Some(T0)));
        assert!(!strictly_later(Some(T0), Some(T0)));
    }

    /// Every rule of a slow listing, one event each.
    #[test]
    fn a_slow_listing_yields_to_what_is_newer() {
        let version = |day: &str, v: u32| RowVersion {
            start: format!("2025-{day}T09:00:00Z"),
            etag: Some(format!("\"{v}\"")),
            updated: Some(format!("2026-10-09T1{v}:00:00Z")),
        };
        let listed = |id: &str, day: &str, v: u32| {
            let at = version(day, v);
            CalendarEvent {
                id: id.into(),
                start: at.start,
                etag: at.etag,
                updated: at.updated,
                ..Default::default()
            }
        };
        let rows = |all: &[(&str, &str, u32)]| -> RowVersions {
            all.iter()
                .map(|(id, day, v)| (id.to_string(), version(day, *v)))
                .collect()
        };
        let before = rows(&[
            ("same", "01-01", 1),
            ("changed", "01-02", 1),
            ("changed-twice", "01-03", 1),
            ("deleted", "01-04", 1),
        ]);
        let now = rows(&[
            ("same", "01-01", 1),
            ("changed", "01-02", 2),
            ("changed-twice", "01-03", 2),
            ("added", "01-05", 2),
        ]);
        let band = Band::before(start_instant("2025-09-01T00:00:00Z").unwrap());
        let unreadable = CalendarEvent {
            start: "soon".into(),
            ..listed("unreadable", "01-07", 1)
        };
        let (rows, keep) = keep_newer(
            &band,
            &before,
            &now,
            vec![
                listed("same", "01-01", 1),
                listed("changed", "01-02", 1),
                listed("changed-twice", "01-03", 3),
                listed("deleted", "01-04", 1),
                listed("new", "01-06", 1),
                listed("next-door", "09-02", 1),
                unreadable,
            ],
        );
        let ids: Vec<&str> = rows.iter().map(|e| e.id.as_str()).collect();
        assert_eq!(ids, vec!["same", "changed-twice", "new", "unreadable"]);
        let mut keep: Vec<&str> = keep.iter().map(String::as_str).collect();
        keep.sort_unstable();
        assert_eq!(keep, vec!["added", "changed", "changed-twice"]);
    }
}
