// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

//! The travel check's location opt-in, per device (spec 4.2): the `settings` row
//! `travel_location`, a JSON object `{"v": 1, "devices": ["<credential>", ...]}`, at most
//! [`MAX_DEVICES`] entries, newest last. A device is opted in only while its credential is listed.
//! The location commands read it before every read, so the webview's toggle is never the authority.
//!
//! **One record shape, several records.** The yes to "a background job a chat interrupts may use the
//! cloud" (`background_cloud_when_pushed_aside`, [`BACKGROUND_CLOUD`], #787) is the same
//! per-computer record under its own key and credential domain, so one record's entry is no use in
//! the other. [`Kind`] names a record; the module-level [`is_on`], [`switch`] and [`SETTING`] are
//! the location check's own, unchanged, and [`all_off`] empties every record at a restore.
//! "Let PM decide when to search" (`web_search_auto`, [`WEB_SEARCH_AUTO`]) is a third such record:
//! with it, words can go to Brave for a message Web wasn't pressed for. The assistant has six more
//! ([`ASSISTANT`], [`ASSISTANT_WITHOUT_CONTACTS`], #1441; [`ASSISTANT_SMALL_AT_ONCE`],
//! [`ASSISTANT_SMALL_ASK`], #1445; [`ASSISTANT_HEALTH`], [`ASSISTANT_HEALTH_TO`], [`ASSISTANT_MOODS`]).
//! (`place_lookup`, the online address search's record, was a third until #1306 took the search
//! out. `SYNC-SET.md`: its key is never reused.)
//!
//! **Never the raw device id.** An entry is `tab::device::credential("pm-travel-location-v1",
//! <device id>)`, the domain-separated SHA-256 the Mods disclaimer and developer mode use under
//! their own domains. The raw id seeds those records' credentials, so a raw copy in a row that a
//! `.pmbackup` or a shared vault carries would let any reader of that vault compute them; and a
//! value read from this row is no use in theirs.
//!
//! A shared vault's join carries the list, but another machine's credential isn't in it, so location
//! starts off there. A restore empties it ([`all_off`]), so a restored vault starts off on every
//! computer, this one included. A record that isn't what PM writes reads as nobody being on,
//! and the next switch replaces it. The list is capped: the oldest opt-in falls off first, and that
//! device is then simply off. Not in the webview's allow-list (`settings::WEBVIEW_PREFS`): only
//! these functions read or write it.

use rusqlite::Connection;
use serde::{Deserialize, Serialize};

use crate::db;
use crate::error::Result;
use crate::mods::tab::device;

/// Most devices one vault remembers.
pub(crate) const MAX_DEVICES: usize = 32;

const FORMAT: u32 = 1;

/// One per-computer record: its `settings` key and the domain its credentials are made under (the
/// disclaimer's, developer mode's and each other record's differ).
#[derive(Clone, Copy)]
pub(crate) struct Kind {
    setting: &'static str,
    credential_domain: &'static str,
}

/// The travel check's location read.
pub(crate) const LOCATION: Kind = Kind {
    setting: "travel_location",
    credential_domain: "pm-travel-location-v1",
};

/// The background's cloud yes: a job chat pushes off the local model may send what it is working on
/// to the cloud model in the Background list. Given per computer, because it is that computer's key
/// that is billed and its person who is asked.
pub(crate) const BACKGROUND_CLOUD: Kind = Kind {
    setting: "background_cloud_when_pushed_aside",
    credential_domain: "pm-background-cloud-v1",
};

/// "Let PM decide when to search": given per computer, as words typed there go to Brave.
pub(crate) const WEB_SEARCH_AUTO: Kind = Kind {
    setting: "web_search_auto",
    credential_domain: "pm-web-search-auto-v1",
};

/// The assistant ([`crate::assistant`]): given per computer, because what it reads goes to the model that
/// computer's key pays for.
pub(crate) const ASSISTANT: Kind = Kind {
    setting: "assistant_on",
    credential_domain: "pm-assistant-v1",
};

/// The computers whose assistant may **not** read the address book. A no rather than a yes, because the
/// assistant reads contacts from the moment it is switched on (its screen says so), so ask it with
/// [`Kind::surely_not_listed`]. A restore empties it with the others, and is safe to: it switches the
/// assistant itself off too.
pub(crate) const ASSISTANT_WITHOUT_CONTACTS: Kind = Kind {
    setting: "assistant_without_contacts",
    credential_domain: "pm-assistant-without-contacts-v1",
};

/// The person let the assistant make a small change they asked for at once, with no question
/// ([`crate::assistant::Small`]).
pub(crate) const ASSISTANT_SMALL_AT_ONCE: Kind = Kind {
    setting: "assistant_small_at_once",
    credential_domain: "pm-assistant-small-at-once-v1",
};

/// The person chose to be asked every time, so PM stops offering the choice. Losing an entry only means
/// that it is offered again.
pub(crate) const ASSISTANT_SMALL_ASK: Kind = Kind {
    setting: "assistant_small_ask",
    credential_domain: "pm-assistant-small-ask-v1",
};

/// The assistant may see health figures ([`crate::assistant::health_yes`]): a yes of its own, off until given.
pub(crate) const ASSISTANT_HEALTH: Kind = Kind {
    setting: "assistant_health",
    credential_domain: "pm-assistant-health-v1",
};

/// The companies whose models may be sent them. An entry is this computer **and** one company, so a yes for one is
/// none for another: ask it with `"<device>:<company>"` in the device's place.
pub(crate) const ASSISTANT_HEALTH_TO: Kind = Kind {
    setting: "assistant_health_to",
    credential_domain: "pm-assistant-health-to-v1",
};

/// And their moods too, once it may see the figures: what somebody felt is another thing than how far they walked.
pub(crate) const ASSISTANT_MOODS: Kind = Kind {
    setting: "assistant_moods",
    credential_domain: "pm-assistant-moods-v1",
};

/// Every record this module keeps, for the restore's reset.
const ALL: [Kind; 10] = [
    LOCATION,
    BACKGROUND_CLOUD,
    WEB_SEARCH_AUTO,
    ASSISTANT,
    ASSISTANT_WITHOUT_CONTACTS,
    ASSISTANT_SMALL_AT_ONCE,
    ASSISTANT_SMALL_ASK,
    ASSISTANT_HEALTH,
    ASSISTANT_HEALTH_TO,
    ASSISTANT_MOODS,
];

/// The location record's `settings` key (the tests name it; the code reads it through [`LOCATION`]).
#[cfg(test)]
pub(crate) const SETTING: &str = LOCATION.setting;

impl Kind {
    /// The `settings` key.
    #[cfg(test)]
    pub(crate) const fn setting(self) -> &'static str {
        self.setting
    }

    /// What the record holds for `device` in place of its id (module doc).
    pub(crate) fn credential(self, device: &str) -> String {
        device::credential(self.credential_domain, device)
    }

    /// Whether `device` (its raw id, [`device::device_id`]) is opted in, in the store `conn` reaches.
    pub(crate) fn is_on(self, conn: &Connection, device: &str) -> Result<bool> {
        Ok(listed(
            db::get_setting(conn, self.setting)?.as_deref(),
            &self.credential(device),
        ))
    }

    /// Whether the record can be trusted to say that `device` is not in it. A record of noes must not
    /// lose one: one PM can't read, or one that is full and may have dropped its oldest, answers no.
    pub(crate) fn surely_not_listed(self, conn: &Connection, device: &str) -> Result<bool> {
        let Some(stored) = db::get_setting(conn, self.setting)? else {
            return Ok(true);
        };
        let ours = device::record::<Record>(&stored).filter(|r| r.v == FORMAT);
        Ok(ours.is_some_and(|r| {
            r.devices.len() < MAX_DEVICES && !r.devices.contains(&self.credential(device))
        }))
    }

    /// Opt every device out: an empty record.
    fn all_off(self, conn: &Connection) -> Result<()> {
        db::set_setting(conn, self.setting, &with_device(None, "", false))
    }

    /// Switch `device` on or off in this vault, in one transaction (two devices of a shared vault
    /// switching together don't lose one another's answer), and say what it is now, read back.
    pub(crate) fn switch(self, conn: &Connection, device: &str, on: bool) -> Result<bool> {
        let tx = conn.unchecked_transaction()?;
        let next = with_device(
            db::get_setting(&tx, self.setting)?.as_deref(),
            &self.credential(device),
            on,
        );
        db::set_setting(&tx, self.setting, &next)?;
        tx.commit()?;
        self.is_on(conn, device)
    }
}

/// What the location record holds for `device` in place of its id (module doc).
#[cfg(test)]
pub(crate) fn credential(device: &str) -> String {
    LOCATION.credential(device)
}

#[derive(Debug, Default, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
struct Record {
    v: u32,
    devices: Vec<String>,
}

/// The entries a stored record names; none for no record or one that isn't ours (pure).
fn devices_of(stored: Option<&str>) -> Vec<String> {
    stored
        .and_then(device::record::<Record>)
        .filter(|r| r.v == FORMAT)
        .map(|r| r.devices)
        .unwrap_or_default()
}

/// Whether the device whose [`credential`] this is, is opted in by the stored record (pure).
pub(crate) fn listed(stored: Option<&str>, credential: &str) -> bool {
    devices_of(stored).iter().any(|d| d == credential)
}

/// The record with the device whose [`credential`] this is switched on or off (pure): once in the
/// list at most, newest last, no longer than [`MAX_DEVICES`]. Other devices' entries are kept; a
/// record that isn't ours is replaced.
pub(crate) fn with_device(stored: Option<&str>, credential: &str, on: bool) -> String {
    let mut devices = devices_of(stored);
    devices.retain(|d| d != credential);
    if on {
        devices.push(credential.to_owned());
    }
    let over = devices.len().saturating_sub(MAX_DEVICES);
    devices.drain(..over);
    serde_json::to_string(&Record { v: FORMAT, devices }).unwrap_or_default()
}

/// Whether `device` (its raw id, [`device::device_id`]) has the location read on, in the store
/// `conn` reaches.
pub(crate) fn is_on(conn: &Connection, device: &str) -> Result<bool> {
    LOCATION.is_on(conn, device)
}

/// Opt every device out of every record this module keeps: empty records. The restore's reset only
/// (`backup::adopt_mods::reset_for_adopt`): a backup comes from another computer or from this one
/// at another time, and this computer's id survives a restore onto it, so without this a restore
/// would quietly switch location back on here, and let background work go to the cloud with no new
/// yes.
pub(crate) fn all_off(conn: &Connection) -> Result<()> {
    for kind in ALL {
        kind.all_off(conn)?;
    }
    Ok(())
}

/// Switch `device` on or off for the location read in this vault, and say what it is now.
pub(crate) fn switch(conn: &Connection, device: &str, on: bool) -> Result<bool> {
    LOCATION.switch(conn, device, on)
}

#[cfg(test)]
mod tests {
    use super::*;

    const A: &str = "aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa";
    const B: &str = "bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb";

    fn store() -> (tempfile::TempDir, Connection) {
        let dir = tempfile::tempdir().unwrap();
        let conn = crate::db::open(&dir.path().join("pm.sqlite"), &"00".repeat(32)).unwrap();
        (dir, conn)
    }

    fn row(conn: &Connection) -> Option<String> {
        db::get_setting(conn, SETTING).unwrap()
    }

    #[test]
    fn nobody_is_on_until_a_device_opts_in_and_then_only_that_device() {
        let (_dir, conn) = store();
        assert!(!is_on(&conn, A).unwrap());
        assert!(switch(&conn, A, true).unwrap());
        assert!(is_on(&conn, A).unwrap());
        // Another computer on the same vault (a restore, a join): off.
        assert!(!is_on(&conn, B).unwrap());
    }

    #[test]
    fn the_row_never_holds_the_raw_device_id() {
        let (_dir, conn) = store();
        let id = crate::mods::tab::device::device_id(_dir.path()).unwrap();
        switch(&conn, &id, true).unwrap();
        let stored = row(&conn).expect("written");
        assert!(!stored.contains(&id), "{stored}");
        assert!(stored.contains(&credential(&id)), "{stored}");
        // And no other record's value for it either: one credential can't stand for another.
        assert!(!stored.contains(&crate::mods::tab::disclaimer::credential(&id)));
        assert!(!stored.contains(&crate::mods::devmode::credential(&id)));
    }

    #[test]
    fn turning_off_removes_only_this_devices_credential() {
        let (_dir, conn) = store();
        switch(&conn, A, true).unwrap();
        switch(&conn, B, true).unwrap();
        assert!(!switch(&conn, A, false).unwrap());
        assert!(!is_on(&conn, A).unwrap());
        assert!(is_on(&conn, B).unwrap());
        assert_eq!(devices_of(row(&conn).as_deref()), [credential(B)]);
        // Off again, or off for a device never listed, changes nothing else.
        assert!(!switch(&conn, A, false).unwrap());
        assert_eq!(devices_of(row(&conn).as_deref()), [credential(B)]);
    }

    #[test]
    fn opting_in_twice_lists_the_device_once_and_newest_last() {
        let once = with_device(None, "a", true);
        let both = with_device(Some(&once), "b", true);
        let again = with_device(Some(&both), "a", true);
        assert_eq!(devices_of(Some(&again)), ["b", "a"]);
    }

    #[test]
    fn the_list_is_capped_at_32_and_the_oldest_opt_in_falls_off_first() {
        let mut stored: Option<String> = None;
        let ids: Vec<String> = (0..MAX_DEVICES + 3).map(|i| format!("{i:064x}")).collect();
        for id in &ids {
            stored = Some(with_device(stored.as_deref(), id, true));
        }
        let kept = devices_of(stored.as_deref());
        assert_eq!(kept.len(), MAX_DEVICES);
        assert_eq!(kept, ids[3..]);
        for gone in &ids[..3] {
            assert!(!listed(stored.as_deref(), gone));
        }
        assert!(listed(stored.as_deref(), ids.last().unwrap()));
    }

    #[test]
    fn a_record_that_isnt_ours_reads_as_nobody_and_is_replaced_by_the_next_switch() {
        let c = credential(A);
        for junk in [
            String::new(),
            "not json".to_owned(),
            "[]".to_owned(),
            format!(r#"{{"v":2,"devices":["{c}"]}}"#),
            format!(r#"{{"v":1,"devices":"{c}"}}"#),
            format!(r#"{{"v":1,"devices":["{c}"],"extra":1}}"#),
            // The array form serde would read as the same struct.
            format!(r#"[1,["{c}"]]"#),
        ] {
            assert!(!listed(Some(&junk), &c), "{junk}");
            let fixed = with_device(Some(&junk), "b", true);
            assert_eq!(devices_of(Some(&fixed)), ["b"], "{junk}");
        }
        // The old raw form (an id where a credential belongs) names nobody.
        let raw = format!(r#"{{"v":1,"devices":["{A}"]}}"#);
        assert!(!listed(Some(&raw), &c));
    }

    #[test]
    fn a_record_of_noes_never_loses_one() {
        let (_dir, conn) = store();
        let no = ASSISTANT_WITHOUT_CONTACTS;
        assert!(no.surely_not_listed(&conn, A).unwrap());
        no.switch(&conn, A, true).unwrap();
        assert!(!no.surely_not_listed(&conn, A).unwrap());
        assert!(no.surely_not_listed(&conn, B).unwrap());
        no.switch(&conn, A, false).unwrap();
        assert!(no.surely_not_listed(&conn, A).unwrap());
        // Unreadable, or full and perhaps missing its oldest: not sure, so a no.
        db::set_setting(&conn, no.setting(), "junk").unwrap();
        assert!(!no.surely_not_listed(&conn, A).unwrap());
        no.all_off(&conn).unwrap();
        for i in 0..MAX_DEVICES {
            no.switch(&conn, &format!("{i:032x}"), true).unwrap();
        }
        assert!(!no.surely_not_listed(&conn, A).unwrap());
    }

    #[test]
    fn the_backgrounds_cloud_yes_has_its_own_record_and_its_own_credentials() {
        let (_dir, conn) = store();
        assert_eq!(
            BACKGROUND_CLOUD.setting(),
            "background_cloud_when_pushed_aside"
        );
        assert_ne!(BACKGROUND_CLOUD.setting(), LOCATION.setting());
        assert!(!BACKGROUND_CLOUD.is_on(&conn, A).unwrap());
        assert!(BACKGROUND_CLOUD.switch(&conn, A, true).unwrap());
        assert!(BACKGROUND_CLOUD.is_on(&conn, A).unwrap());
        // Another computer, and the location read on this one, are unaffected.
        assert!(!BACKGROUND_CLOUD.is_on(&conn, B).unwrap());
        assert!(!is_on(&conn, A).unwrap());
        // And the other way round.
        assert!(switch(&conn, B, true).unwrap());
        assert!(!BACKGROUND_CLOUD.is_on(&conn, B).unwrap());
        // One record's entry is no use in the other.
        assert_ne!(BACKGROUND_CLOUD.credential(A), credential(A));
        let cloud_row = db::get_setting(&conn, BACKGROUND_CLOUD.setting())
            .unwrap()
            .unwrap();
        assert!(!cloud_row.contains(&credential(A)), "{cloud_row}");
        assert!(!cloud_row.contains(A), "{cloud_row}");
    }

    #[test]
    fn a_restores_reset_empties_every_record_here() {
        let (_dir, conn) = store();
        assert!(switch(&conn, A, true).unwrap());
        assert!(BACKGROUND_CLOUD.switch(&conn, A, true).unwrap());
        assert!(BACKGROUND_CLOUD.switch(&conn, B, true).unwrap());
        all_off(&conn).unwrap();
        for device in [A, B] {
            assert!(!is_on(&conn, device).unwrap());
            assert!(!BACKGROUND_CLOUD.is_on(&conn, device).unwrap());
        }
        assert_eq!(row(&conn).as_deref(), Some(r#"{"v":1,"devices":[]}"#));
        assert_eq!(
            db::get_setting(&conn, BACKGROUND_CLOUD.setting())
                .unwrap()
                .as_deref(),
            Some(r#"{"v":1,"devices":[]}"#)
        );
        // A yes given afterwards is this computer's own, and works.
        assert!(BACKGROUND_CLOUD.switch(&conn, A, true).unwrap());
    }

    #[test]
    fn the_record_is_its_own_shape() {
        assert_eq!(with_device(None, "x", true), r#"{"v":1,"devices":["x"]}"#);
        assert_eq!(with_device(None, "x", false), r#"{"v":1,"devices":[]}"#);
    }
}
