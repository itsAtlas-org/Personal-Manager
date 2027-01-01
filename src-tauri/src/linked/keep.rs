// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

//! The devices this one is linked with. What finds the other device again is in the store; what proves to it
//! that this is the one it knows is a key of this link's own in the keychain of this computer. So a store that is
//! opened on another computer has the row and not the key, and nobody there speaks as this one.

use pm_link::{DeviceKey, Peer};
use rusqlite::{params, Connection, OptionalExtension};
use serde::{Deserialize, Serialize};

use crate::error::{Error, Result};
use crate::secrets;

/// What this device calls itself. A row of `settings`.
pub(crate) const NAME: &str = "link_name";
/// Whether what is sent may pass a relay where there is no direct way.
pub(crate) const RELAY: &str = "link_relay";
/// What a device was called that ended the link itself, until the person has read that.
pub(crate) const ENDED: &str = "link_ended_there";

/// Devices that another one was linked with, until the person has read that.
pub(crate) const JOINED: &str = "link_joined_there";

#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
pub(crate) struct Joined {
    /// The new device.
    pub name: String,
    /// The one it was linked with.
    pub with: String,
}

#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
pub(crate) struct Kept {
    pub peer: Peer,
    /// The person saw the same six digits on both. Nothing is told before that.
    pub agreed: bool,
    /// The person removed the device here, and it hasn't heard of that yet.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub left_at: Option<String>,
    /// Devices that were linked with this one since, and that it hasn't heard of yet.
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub news: Vec<String>,
}

impl Kept {
    /// Whether the two still tell each other things.
    pub fn is_on(&self) -> bool {
        self.agreed && self.left_at.is_none()
    }
}

#[derive(Clone, Debug)]
pub(crate) struct Row {
    /// The link's id, as hex.
    pub link: String,
    pub kept: Kept,
    pub name: String,
    pub paired_at: String,
    pub met_at: Option<String>,
}

pub(crate) fn id_of(link: pm_link::LinkId) -> String {
    hex::encode(link.0)
}

pub(crate) fn rows(conn: &Connection) -> Result<Vec<Row>> {
    let rows: Vec<(String, String, String, String, Option<String>)> = conn
        .prepare("SELECT link, peer, name, paired_at, met_at FROM link_peers ORDER BY paired_at")?
        .query_map([], |r| {
            Ok((r.get(0)?, r.get(1)?, r.get(2)?, r.get(3)?, r.get(4)?))
        })?
        .collect::<rusqlite::Result<_>>()?;
    Ok(rows
        .into_iter()
        .filter_map(|(link, peer, name, paired_at, met_at)| {
            Some(Row {
                link,
                kept: serde_json::from_str(&peer).ok()?,
                name,
                paired_at,
                met_at,
            })
        })
        .collect())
}

pub(crate) fn save(conn: &Connection, link: &str, kept: &Kept) -> Result<()> {
    let peer = serde_json::to_string(kept).map_err(|e| Error::Other(e.to_string()))?;
    conn.execute(
        "INSERT INTO link_peers(link, peer, name, paired_at) \
         VALUES (?1, ?2, '', strftime('%Y-%m-%dT%H:%M:%fZ','now')) \
         ON CONFLICT(link) DO UPDATE SET peer = excluded.peer",
        params![link, peer],
    )?;
    Ok(())
}

pub(crate) fn met(conn: &Connection, link: &str) -> Result<()> {
    conn.execute(
        "UPDATE link_peers SET met_at = strftime('%Y-%m-%dT%H:%M:%fZ','now') WHERE link = ?1",
        [link],
    )?;
    Ok(())
}

fn change(conn: &Connection, link: &str, how: impl FnOnce(&mut Kept)) -> Result<()> {
    if let Some(mut row) = rows(conn)?.into_iter().find(|r| r.link == link) {
        how(&mut row.kept);
        save(conn, link, &row.kept)?;
    }
    Ok(())
}

/// The person removed the device. It is told when the two next meet, and until then only its row is left.
pub(crate) fn leave(conn: &Connection, link: &str) -> Result<()> {
    let now = conn.query_row("SELECT strftime('%Y-%m-%dT%H:%M:%fZ','now')", [], |r| {
        r.get(0)
    })?;
    change(conn, link, |kept| {
        kept.left_at = Some(now);
        kept.news.clear();
    })
}

/// A device that never came back for so long won't.
pub(crate) fn waited_enough(conn: &Connection, kept: &Kept) -> Result<bool> {
    Ok(conn.query_row(
        "SELECT COALESCE(julianday('now') - julianday(?1) > 90, 0)",
        [&kept.left_at],
        |r| r.get(0),
    )?)
}

/// A device was linked. The others are told, and it is no longer one that was removed.
pub(super) fn joined(conn: &Connection, link: &str, device: &str, name: &str) -> Result<()> {
    for row in rows(conn)?.into_iter().filter(|r| r.link != link) {
        let same: bool = conn.query_row(
            "SELECT COALESCE(device = ?2, 0) FROM link_peers WHERE link = ?1",
            [&row.link, device],
            |r| r.get(0),
        )?;
        if same && row.kept.left_at.is_some() {
            conn.execute("DELETE FROM link_peers WHERE link = ?1", [&row.link])?;
        } else if !same && row.kept.is_on() {
            change(conn, &row.link, |kept| kept.news.push(name.to_owned()))?;
        }
    }
    Ok(())
}

pub(super) fn news(conn: &Connection, link: &str) -> Result<Vec<String>> {
    let row = rows(conn)?.into_iter().find(|r| r.link == link);
    Ok(row.map(|r| r.kept.news).unwrap_or_default())
}

pub(super) fn news_heard(conn: &Connection, link: &str, name: &str) -> Result<()> {
    change(conn, link, |kept| kept.news.retain(|n| n != name))
}

/// What the person is to be told of devices that were linked elsewhere ([`JOINED`]).
pub(crate) fn joined_there(conn: &Connection) -> Result<Vec<Joined>> {
    let kept = crate::db::get_setting(conn, JOINED)?.unwrap_or_default();
    Ok(serde_json::from_str(&kept).unwrap_or_default())
}

pub(super) fn say_joined(conn: &Connection, joined: Joined) -> Result<()> {
    let mut all = joined_there(conn)?;
    if !all.contains(&joined) {
        all.push(joined);
    }
    let all = serde_json::to_string(&all).map_err(|e| Error::Other(e.to_string()))?;
    crate::db::set_setting(conn, JOINED, &all)
}

/// Know nothing of this link any more. What came over it stays.
pub(crate) fn forget(conn: &Connection, link: &str) -> Result<()> {
    let device: Option<String> = conn
        .query_row(
            "SELECT device FROM link_peers WHERE link = ?1",
            [link],
            |r| r.get(0),
        )
        .optional()?
        .flatten();
    conn.execute("DELETE FROM link_peers WHERE link = ?1", [link])?;
    if let Some(device) = device {
        // Linked twice, it is still one device.
        conn.execute(
            "DELETE FROM link_asks WHERE device = ?1 \
                AND NOT EXISTS (SELECT 1 FROM link_peers WHERE device = ?1)",
            [&device],
        )?;
        conn.execute(
            "DELETE FROM link_kinds WHERE device = ?1 \
                AND NOT EXISTS (SELECT 1 FROM link_peers WHERE device = ?1)",
            [&device],
        )?;
    }
    // Whether the next device is to know the person's voice is for them to say again.
    conn.execute(
        "DELETE FROM settings WHERE key = ?1 AND NOT EXISTS (SELECT 1 FROM link_peers)",
        [super::voice::SHARES],
    )?;
    Ok(())
}

pub(crate) fn save_key(link: &str, key: &DeviceKey) -> Result<()> {
    secrets::set_link_key(link, &hex::encode(key.to_bytes().as_slice()))
}

/// The key of a link, or none where the store came to another computer.
pub(crate) fn key(link: &str) -> Result<Option<DeviceKey>> {
    let Some(text) = secrets::get_link_key(link)? else {
        return Ok(None);
    };
    let bytes = hex::decode(text.expose())
        .ok()
        .and_then(|b| <[u8; 32]>::try_from(b).ok())
        .ok_or_else(|| Error::Other("the link's key can't be read".into()))?;
    Ok(Some(DeviceKey::from_bytes(bytes)))
}

/// The names of the keys of all links, for [`crate::wipe`].
pub(crate) fn key_names(conn: &Connection) -> Result<Vec<String>> {
    Ok(conn
        .prepare("SELECT link FROM link_peers")?
        .query_map([], |r| r.get::<_, String>(0))?
        .map(|link| Ok(format!("{}{}", secrets::LINK_KEY_PREFIX, link?)))
        .collect::<rusqlite::Result<_>>()?)
}

/// What this device calls itself where the other one shows it.
pub(crate) fn my_name(conn: &Connection) -> Result<String> {
    let given = crate::db::get_setting(conn, NAME)?.filter(|n| !n.trim().is_empty());
    Ok(given.unwrap_or_else(|| {
        // "bobbys-macbook.local" is the network's word for it. Android calls every phone "localhost", and
        // gives its model where a computer names its system.
        let host = match cfg!(target_os = "android") {
            true => sysinfo::System::name(),
            false => sysinfo::System::host_name(),
        };
        let host = host.unwrap_or_default();
        let host = host
            .strip_suffix(".local")
            .unwrap_or(&host)
            .trim()
            .to_owned();
        match host.is_empty() || host == "localhost" {
            true => "PM".into(),
            false => host,
        }
    }))
}
