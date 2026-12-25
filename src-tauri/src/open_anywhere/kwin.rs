// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

//! Bringing a PM window to the front where KWin (KDE Plasma) runs the windows.
//!
//! On Wayland an app can't raise itself: it needs a token from the press that asked for it. Plasma 6.8
//! hands none over with a global shortcut, nor with a command bound to a key, so a plain "focus" only
//! flashes PM in the taskbar. KWin does have a D-Bus service for exactly this, the one KRunner switches
//! windows with (`org.kde.krunner1` at `/WindowsRunner`): it lists windows by title, and activating one
//! goes to its desktop and un-minimises it.
//!
//! PM only ever activates its OWN window: the title only finds candidates, and the process id KWin gives
//! for the window has to be this process's.

use std::collections::HashMap;
use std::time::Duration;

use zbus::zvariant::{OwnedValue, Structure, Value};
use zbus::Connection;

use super::store::Go;

const KWIN: &str = "org.kde.KWin";
const RUNNER: &str = "/WindowsRunner";
const RUNNER_IFACE: &str = "org.kde.krunner1";

/// The whole of it: KWin answers at once, and a hung one must not keep PM from showing itself.
const WAIT: Duration = Duration::from_millis(1200);
/// A window that has just been shown takes KWin a moment to know.
const TRIES: u32 = 6;
const BETWEEN: Duration = Duration::from_millis(80);

#[derive(Debug, PartialEq, Eq)]
pub enum Outcome {
    /// KWin has the window in front.
    Activated,
    /// It is on another desktop, and [`Go::Here`] was asked: nothing was done.
    Elsewhere,
    /// No KWin here, or it doesn't know the window.
    NotKwin,
}

/// Whether KWin's window service is there.
pub async fn available() -> bool {
    let asked = async {
        let conn = Connection::session().await?;
        conn.call_method(
            Some(KWIN),
            RUNNER,
            Some("org.freedesktop.DBus.Peer"),
            "Ping",
            &(),
        )
        .await
    };
    matches!(tokio::time::timeout(WAIT, asked).await, Ok(Ok(_)))
}

pub async fn activate(title: &str, go: Go) -> Outcome {
    match tokio::time::timeout(WAIT, try_activate(title, go)).await {
        Ok(Ok(outcome)) => outcome,
        _ => Outcome::NotKwin,
    }
}

async fn try_activate(title: &str, go: Go) -> zbus::Result<Outcome> {
    let conn = Connection::session().await?;
    for _ in 0..TRIES {
        let reply = conn
            .call_method(Some(KWIN), RUNNER, Some(RUNNER_IFACE), "Match", &(title,))
            .await?;
        let body = reply.body();
        for (id, text) in &matches_in(&body.deserialize()?) {
            let Some(uuid) = window_to_activate(id, text, title) else {
                continue;
            };
            let info: HashMap<String, OwnedValue> = conn
                .call_method(Some(KWIN), "/KWin", Some(KWIN), "getWindowInfo", &(uuid,))
                .await?
                .body()
                .deserialize()?;
            if !is_ours(&info, std::process::id()) {
                continue;
            }
            if go == Go::Here && !on_desktop(&info, &current_desktop(&conn).await?) {
                return Ok(Outcome::Elsewhere);
            }
            conn.call_method(Some(KWIN), RUNNER, Some(RUNNER_IFACE), "Run", &(id, ""))
                .await?;
            return Ok(Outcome::Activated);
        }
        tokio::time::sleep(BETWEEN).await;
    }
    Ok(Outcome::NotKwin)
}

/// The id and the text of each match. Read field by field: KWin's own description of this call gives the
/// fourth field another type (`u`) than the one it sends (`i`), and nothing here needs it.
fn matches_in(reply: &Structure<'_>) -> Vec<(String, String)> {
    let Some(Value::Array(matches)) = reply.fields().first() else {
        return Vec::new();
    };
    matches
        .iter()
        .filter_map(|m| match m {
            Value::Structure(m) => match m.fields() {
                [Value::Str(id), Value::Str(text), ..] => Some((id.to_string(), text.to_string())),
                _ => None,
            },
            _ => None,
        })
        .collect()
}

/// The window a match is about, when activating it is what the match does. The id is `<action>_<uuid>`:
/// action 0 activates, and the others close, maximise and so on, so nothing else is ever run. KWin reads
/// words at the END of a search as an action, which is one more reason to look.
fn window_to_activate<'a>(id: &'a str, text: &str, title: &str) -> Option<&'a str> {
    // KWin adds " <2>" and the like to a title another window has as well.
    text.starts_with(title)
        .then(|| id.strip_prefix("0_"))
        .flatten()
}

fn is_ours(info: &HashMap<String, OwnedValue>, pid: u32) -> bool {
    matches!(info.get("pid").map(|v| &**v), Some(Value::I32(p)) if u32::try_from(*p) == Ok(pid))
}

/// Whether the window is on `current`; one that is on no desktop in particular is on all of them.
fn on_desktop(info: &HashMap<String, OwnedValue>, current: &str) -> bool {
    let desktops: Vec<String> = info
        .get("desktops")
        .and_then(|v| v.try_clone().ok())
        .and_then(|v| v.try_into().ok())
        .unwrap_or_default();
    desktops.is_empty() || desktops.iter().any(|d| d == current)
}

async fn current_desktop(conn: &Connection) -> zbus::Result<String> {
    let reply = conn
        .call_method(
            Some(KWIN),
            "/VirtualDesktopManager",
            Some("org.freedesktop.DBus.Properties"),
            "Get",
            &("org.kde.KWin.VirtualDesktopManager", "current"),
        )
        .await?;
    let value: OwnedValue = reply.body().deserialize()?;
    Ok(String::try_from(value)?)
}

#[cfg(test)]
mod tests {
    use super::*;

    fn info(pairs: Vec<(&str, Value<'_>)>) -> HashMap<String, OwnedValue> {
        pairs
            .into_iter()
            .map(|(k, v)| (k.to_string(), v.try_into().unwrap()))
            .collect()
    }

    #[test]
    fn only_a_match_that_activates_pms_own_title_is_run() {
        let title = "PM (Alpha)";
        assert_eq!(window_to_activate("0_{ab}", title, title), Some("{ab}"));
        assert_eq!(
            window_to_activate("0_{ab}", "PM (Alpha) <2>", title),
            Some("{ab}")
        );
        // Close, maximise, a desktop; another window that names PM; nothing PM can read.
        for (id, text) in [
            ("1_{ab}", title),
            ("3_{ab}", title),
            ("8_desk", title),
            ("0_{ab}", "Notes on PM (Alpha)"),
            ("{ab}", title),
        ] {
            assert_eq!(window_to_activate(id, text, title), None, "{id} {text}");
        }
    }

    #[test]
    fn matches_are_read_as_kwin_sends_them_and_as_it_says_it_does() {
        type Sent<T> = (
            String,
            String,
            String,
            T,
            f64,
            HashMap<String, Value<'static>>,
        );
        fn read<T>(kind: T) -> Vec<(String, String)>
        where
            Sent<T>: Into<Structure<'static>> + zbus::zvariant::Type,
            Vec<Sent<T>>: serde::Serialize + zbus::zvariant::Type,
        {
            let one: Sent<T> = (
                "0_{ab}".into(),
                "PM (Alpha)".into(),
                "pm".into(),
                kind,
                0.8,
                HashMap::from([("subtext".to_string(), Value::from("Activate"))]),
            );
            // Over the wire and back, as the signature is what goes wrong.
            let message = zbus::Message::method_call("/", "Match")
                .unwrap()
                .build(&(vec![one],))
                .unwrap();
            let body = message.body();
            matches_in(&body.deserialize().unwrap())
        }
        let wanted = vec![("0_{ab}".to_string(), "PM (Alpha)".to_string())];
        assert_eq!(read(30i32), wanted);
        assert_eq!(read(30u32), wanted);
    }

    #[test]
    fn another_programs_window_is_never_pms() {
        assert!(is_ours(&info(vec![("pid", Value::I32(42))]), 42));
        assert!(!is_ours(&info(vec![("pid", Value::I32(43))]), 42));
        assert!(!is_ours(&info(vec![("pid", Value::I32(-1))]), u32::MAX));
        assert!(!is_ours(&info(vec![]), 42));
    }

    #[test]
    fn a_window_on_every_desktop_is_on_this_one() {
        let on = |ids: Vec<&str>| info(vec![("desktops", Value::from(ids))]);
        assert!(on_desktop(&on(vec!["a", "b"]), "b"));
        assert!(!on_desktop(&on(vec!["a"]), "b"));
        assert!(on_desktop(&on(vec![]), "b"));
        assert!(on_desktop(&info(vec![]), "b"));
    }
}
