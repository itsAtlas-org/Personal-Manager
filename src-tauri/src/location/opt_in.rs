// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

//! The travel check's location opt-in, per device (spec 4.2): the `settings` row
//! `travel_location`, a JSON object `{"v": 1, "devices": ["<credential>", ...]}`, at most
//! [`MAX_DEVICES`] entries, newest last. A device is opted in only while its credential is listed.
//! The location commands read it before every read, so the webview's toggle is never the authority.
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

/// The `settings` key.
pub(crate) const SETTING: &str = "travel_location";

/// Most devices one vault remembers.
pub(crate) const MAX_DEVICES: usize = 32;

const FORMAT: u32 = 1;

/// The domain this record's credentials are made under (the disclaimer's and developer mode's
/// differ).
const CREDENTIAL_DOMAIN: &str = "pm-travel-location-v1";

/// What the record holds for `device` in place of its id (module doc).
pub(crate) fn credential(device: &str) -> String {
    device::credential(CREDENTIAL_DOMAIN, device)
}

#[derive(Debug, Default, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
struct Record {
    v: u32,
    devices: Vec<String>,
}

/// The entries a stored record names; none for no record or one that isn't ours (pure). Only a
/// JSON object is a record: serde would also read a struct from an array (`[1, ["..."]]`), which
/// PM never writes.
fn devices_of(stored: Option<&str>) -> Vec<String> {
    stored
        .and_then(|s| serde_json::from_str::<serde_json::Value>(s).ok())
        .filter(serde_json::Value::is_object)
        .and_then(|v| serde_json::from_value::<Record>(v).ok())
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

/// Whether `device` (its raw id, [`device::device_id`]) is opted in, in the store `conn` reaches.
pub(crate) fn is_on(conn: &Connection, device: &str) -> Result<bool> {
    Ok(listed(
        db::get_setting(conn, SETTING)?.as_deref(),
        &credential(device),
    ))
}

/// Opt every device out: an empty record. The restore's reset only
/// (`backup::adopt_mods::reset_for_adopt`): a backup comes from another computer or from this one
/// at another time, and this computer's id survives a restore onto it, so without this a restore
/// would quietly switch location back on here.
pub(crate) fn all_off(conn: &Connection) -> Result<()> {
    db::set_setting(conn, SETTING, &with_device(None, "", false))
}

/// Switch `device` on or off in this vault, in one transaction (two devices of a shared vault
/// switching together don't lose one another's answer), and say what it is now, read back.
pub(crate) fn switch(conn: &Connection, device: &str, on: bool) -> Result<bool> {
    let tx = conn.unchecked_transaction()?;
    let next = with_device(
        db::get_setting(&tx, SETTING)?.as_deref(),
        &credential(device),
        on,
    );
    db::set_setting(&tx, SETTING, &next)?;
    tx.commit()?;
    is_on(conn, device)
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
    fn the_record_is_its_own_shape() {
        assert_eq!(with_device(None, "x", true), r#"{"v":1,"devices":["x"]}"#);
        assert_eq!(with_device(None, "x", false), r#"{"v":1,"devices":[]}"#);
    }
}
