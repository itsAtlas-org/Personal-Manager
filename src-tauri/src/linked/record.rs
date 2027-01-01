// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

//! What happened to the links lately, and what the network here allows, for somebody who wants to know why two
//! devices don't find each other. The person reads it, and can copy it for whoever helps them. So it holds no
//! address, no name of a device or a network, and nothing of what goes over a link.

use pm_link::{Around, Checkup, Family, Phase, Policy, Route, Status, Why};
use rusqlite::Connection;
use serde::{Deserialize, Serialize};

use super::run::View;
use crate::db;
use crate::error::Result;

/// A row of `settings`: the last [`MOST`] things, the oldest first.
const RECORD: &str = "link_record";
const MOST: usize = 120;
/// A connection that drops again and again within this time is said to.
const LATELY: i64 = 30 * 60;

#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
struct Line {
    /// Unix seconds.
    at: i64,
    what: String,
    /// It had been connected, and nobody here had asked for the end.
    #[serde(default, skip_serializing_if = "std::ops::Not::not")]
    dropped: bool,
}

fn read(conn: &Connection) -> Result<Vec<Line>> {
    let kept = db::get_setting(conn, RECORD)?;
    Ok(kept
        .and_then(|k| serde_json::from_str(&k).ok())
        .unwrap_or_default())
}

/// Write down that something happened. The same thing twice in a row is one.
pub(super) fn add(conn: &Connection, at: i64, what: String, dropped: bool) -> Result<()> {
    let mut all = read(conn)?;
    if !dropped && all.last().is_some_and(|l| l.what == what) {
        return Ok(());
    }
    all.push(Line { at, what, dropped });
    let from = all.len().saturating_sub(MOST);
    let kept = serde_json::to_string(&all[from..]).unwrap_or_default();
    db::set_setting(conn, RECORD, &kept)
}

/// How often a connection ended by itself lately.
pub(super) fn drops(conn: &Connection, now: i64) -> Result<usize> {
    let lately = |l: &&Line| l.dropped && now - l.at < LATELY;
    Ok(read(conn)?.iter().filter(lately).count())
}

/// What a page needs to say what to try.
#[derive(Clone, Copy, Debug, Serialize)]
pub(crate) struct Here {
    #[serde(flatten)]
    pub around: Around,
    pub drops: usize,
}

pub(crate) fn here(conn: &Connection, around: Around) -> Result<Here> {
    Ok(Here {
        around,
        drops: drops(conn, now())?,
    })
}

pub(super) fn now() -> i64 {
    chrono::Utc::now().timestamp()
}

fn on(is: bool) -> &'static str {
    match is {
        true => "on",
        false => "off",
    }
}

/// The networks of this device, in a few words.
pub(super) fn around_words() -> String {
    let Around { vpn, mesh } = pm_link::around();
    format!("VPN {}, private network {}", on(vpn), on(mesh))
}

pub(super) fn status_words(status: &Status) -> String {
    let phase = match status.phase {
        Phase::Paused => "resting",
        Phase::Looking => "looking for the other device",
        Phase::Met => "met through the helper, no direct way yet",
        Phase::Open => "connected",
        Phase::Stopped => "stopped",
    };
    let route = match (status.route, status.family) {
        (Some(Route::Direct), Some(Family::V4)) => ", directly over IPv4",
        (Some(Route::Direct), Some(Family::V6)) => ", directly over IPv6",
        (Some(Route::Direct), None) => ", directly",
        (Some(Route::Relay), _) => ", the long way",
        (None, _) => "",
    };
    let why = match status.why {
        None => "",
        Some(Why::HelperUnreachable) => " (the helper can't be reached)",
        Some(Why::OtherAway) => " (the other device doesn't answer)",
        Some(Why::NoDirectPath) => " (no direct way was found)",
        Some(Why::DirectPathLost) => " (the direct way was lost)",
        Some(Why::Dropped) => " (the connection ended)",
        Some(Why::OtherPaused) => " (the other device rests)",
        Some(Why::Version) => " (another version)",
        Some(Why::Refused) => " (refused)",
        Some(Why::InviteExpired) => " (the code ran out)",
    };
    format!("{phase}{route}{why}")
}

/// All of it as text. In English whatever PM's language is: it is for whoever looks for the fault.
pub(super) fn report(
    conn: &Connection,
    views: &[View],
    relay: Policy,
    checkup: std::result::Result<Checkup, String>,
) -> Result<String> {
    use std::fmt::Write as _;
    let mut out = format!(
        "PM {} on {}: the link between two devices\n",
        env!("CARGO_PKG_VERSION"),
        std::env::consts::OS,
    );
    // Writing into a text can't fail.
    let _ = writeln!(out, "Here: {}", around_words());
    let _ = writeln!(out, "The long way: {}", on(relay == Policy::RelayAllowed));
    let _ = match checkup {
        Ok(c) => writeln!(
            out,
            "Helper: {}. UDP {}. Ways to offer: {}",
            match (c.online, c.relay_ms) {
                (true, Some(ms)) => format!("answers in {ms} ms"),
                (true, None) => "answers".into(),
                (false, _) => "doesn't answer".into(),
            },
            match c.udp {
                true => "gets out",
                false => "doesn't get out, so there can be no direct way",
            },
            c.addresses,
        ),
        Err(e) => writeln!(out, "The network couldn't be looked at: {e}"),
    };
    for view in views {
        let status = view.phase.map(|phase| Status {
            phase,
            route: view.route,
            family: None,
            why: view.why,
            policy: None,
        });
        let now = status.as_ref().map(status_words);
        let _ = writeln!(
            out,
            "Now: {}{}{}",
            now.as_deref().unwrap_or("not started"),
            match view.up_to_date {
                Some(false) => ", catching up",
                _ => "",
            },
            match &view.trouble {
                Some(t) => format!(", trouble: {t}"),
                None => String::new(),
            },
        );
    }
    let _ = writeln!(out, "\nLately:");
    for line in read(conn)? {
        let at = chrono::DateTime::from_timestamp(line.at, 0).unwrap_or_default();
        let at = at.with_timezone(&chrono::Local).format("%d.%m. %H:%M:%S");
        let _ = writeln!(out, "{at}  {}", line.what);
    }
    Ok(out)
}

#[cfg(test)]
mod tests {
    use super::*;

    fn store(dir: &tempfile::TempDir) -> Connection {
        db::open(&dir.path().join("pm.sqlite"), &"ab".repeat(32)).unwrap()
    }

    #[test]
    fn the_last_things_are_kept_and_drops_are_counted() {
        let dir = tempfile::tempdir().unwrap();
        let conn = store(&dir);
        for n in 0..200 {
            add(&conn, n, format!("thing {n}"), false).unwrap();
            add(&conn, n, format!("thing {n}"), false).unwrap();
        }
        let all = read(&conn).unwrap();
        assert_eq!((all.len(), all[0].at), (MOST, 80));
        let now = 10_000;
        for at in [now - LATELY - 1, now - 60, now - 5] {
            add(&conn, at, "looking".into(), true).unwrap();
        }
        assert_eq!(drops(&conn, now).unwrap(), 2);
    }

    #[test]
    fn the_report_says_what_was_seen_and_names_nobody() {
        let dir = tempfile::tempdir().unwrap();
        let conn = store(&dir);
        let status = Status {
            phase: Phase::Looking,
            route: None,
            family: None,
            why: Some(Why::NoDirectPath),
            policy: None,
        };
        add(&conn, 1_800_000_000, status_words(&status), true).unwrap();
        let mut view = View::new("secret-id".into(), super::super::run::Stage::Linked);
        view.name = "Ada's laptop".into();
        (view.phase, view.why) = (Some(status.phase), status.why);
        let checkup = Checkup {
            online: true,
            addresses: 3,
            relay: Some("relay.example".into()),
            relay_ms: Some(31),
            ..Checkup::default()
        };
        let text = report(&conn, &[view], Policy::DirectOnly, Ok(checkup)).unwrap();
        assert!(text.contains("Helper: answers in 31 ms"), "{text}");
        let twice = text.matches("no direct way was found").count();
        assert_eq!(twice, 2, "{text}");
        for private in ["Ada", "secret-id", "relay.example"] {
            assert!(!text.contains(private), "{text}");
        }
    }
}
