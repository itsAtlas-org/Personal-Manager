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
//! Keeping a window above the others and choosing its place are the desktop's to grant there as well, and
//! GTK can't ask for either. KWin takes a small script for that ([`ready`]), as its users write them.
//!
//! PM only ever touches its OWN window: the title only finds candidates, and the process id KWin gives
//! for the window has to be this process's.

use std::collections::HashMap;
use std::io::Write;
use std::sync::atomic::{AtomicU32, Ordering};
use std::time::Duration;

use futures_util::StreamExt;
use serde_json::json;

use zbus::zvariant::{OwnedValue, Structure, Value};
use zbus::{Connection, MessageStream};

use super::store::Go;

const KWIN: &str = "org.kde.KWin";
const RUNNER: &str = "/WindowsRunner";
const RUNNER_IFACE: &str = "org.kde.krunner1";
const SCRIPTING: &str = "/Scripting";
const SCRIPTING_IFACE: &str = "org.kde.kwin.Scripting";
const SCRIPT_IFACE: &str = "org.kde.kwin.Script";
/// What the script calls on PM's own connection once a window is held. Nothing is served under it.
const HELD: &str = "Held";
/// How long a script stays, for a window that is only about to be shown.
const LISTENS: Duration = Duration::from_millis(1500);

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

/// Whether KWin runs the windows here, and so whether [`ready`] can do anything.
pub async fn is_there() -> bool {
    let asked = async {
        let conn = Connection::session().await?;
        let bus = zbus::fdo::DBusProxy::new(&conn).await?;
        zbus::Result::Ok(bus.name_has_owner(KWIN.try_into()?).await?)
    };
    matches!(tokio::time::timeout(WAIT, asked).await, Ok(Ok(true)))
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

/// Where a window goes.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Place {
    /// Where it is.
    Stay,
    /// Its top strip under the pointer.
    #[cfg_attr(not(test), allow(dead_code))]
    Pointer,
    /// The middle of the top edge of the screen in use.
    Top,
    /// Its corner here, if a screen is still there.
    At(i32, i32),
}

/// Have KWin keep PM's window above the others and put it in its place: one that is there, and one that is
/// shown right after this. On Wayland each showing is a new window, which KWin would otherwise draw in a
/// place of its own first. `None` where there is no KWin: no other desktop can be asked, and there the window
/// stays an ordinary one.
///
/// Without `all_desktops` a window on another desktop comes to the one in front.
pub async fn ready(title: &str, place: Place, all_desktops: bool) -> Option<Ready> {
    let asked = tokio::time::timeout(WAIT, load(title, place, all_desktops)).await;
    asked.ok()?.ok()
}

/// A script that waits for the window.
pub struct Ready {
    calls: MessageStream,
}

impl Ready {
    /// Once the window is shown: whether KWin says that it is above the others.
    #[cfg_attr(not(test), allow(dead_code))]
    pub async fn kept(self) -> bool {
        self.held().await.is_some_and(|held| held.above)
    }

    /// The same, with where the window is, which on Wayland only KWin can say.
    pub async fn held(mut self) -> Option<Held> {
        let held = async {
            while let Some(message) = self.calls.next().await {
                let Ok(message) = message else { continue };
                let header = message.header();
                if header.member().is_some_and(|m| m.as_str() == HELD) {
                    return message.body().deserialize().ok().and_then(read_held);
                }
            }
            None
        };
        tokio::time::timeout(WAIT, held).await.ok()?
    }
}

async fn load(title: &str, place: Place, all_desktops: bool) -> zbus::Result<Ready> {
    static SCRIPTS: AtomicU32 = AtomicU32::new(0);
    let conn = Connection::session().await?;
    let me = conn
        .unique_name()
        .map(ToString::to_string)
        .unwrap_or_default();
    let calls = MessageStream::from(&conn);
    let pid = std::process::id();
    let name = format!("pm-{pid}-{}", SCRIPTS.fetch_add(1, Ordering::Relaxed));
    // KWin takes a script as a file, and has read it by the time that it answers "run".
    let mut file = tempfile::Builder::new()
        .prefix("pm-")
        .suffix(".js")
        .tempfile()?;
    file.write_all(script(title, pid, &me, place, all_desktops).as_bytes())?;
    let path = file.path().to_string_lossy().into_owned();
    let scripting = Some(SCRIPTING_IFACE);
    let id: i32 = conn
        .call_method(
            Some(KWIN),
            SCRIPTING,
            scripting,
            "loadScript",
            &(path, &name),
        )
        .await?
        .body()
        .deserialize()?;
    let at = format!("{SCRIPTING}/Script{id}");
    let ran = conn
        .call_method(Some(KWIN), at, Some(SCRIPT_IFACE), "run", &())
        .await;
    tauri::async_runtime::spawn(async move {
        tokio::time::sleep(LISTENS).await;
        let _ = conn
            .call_method(Some(KWIN), SCRIPTING, scripting, "unloadScript", &(name,))
            .await;
    });
    ran?;
    Ok(Ready { calls })
}

fn script(title: &str, pid: u32, me: &str, place: Place, all_desktops: bool) -> String {
    let place = match place {
        Place::Stay => json!("stay"),
        Place::Pointer => json!("pointer"),
        Place::Top => json!("top"),
        Place::At(x, y) => json!({ "x": x, "y": y }),
    };
    let ask = json!({ "title": title, "pid": pid, "me": me, "place": place, "all": all_desktops });
    format!("const ask = {ask};\n{HOLD}")
}

/// What the script says of the window.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct Held {
    pub above: bool,
    /// Its corner.
    pub at: (i32, i32),
}

/// As words, because a number of
/// JavaScript's goes over D-Bus as one kind or another.
fn read_held(said: String) -> Option<Held> {
    let mut said = said.split(' ');
    let above = said.next()? == "true";
    let mut at = || Some(said.next()?.parse::<f64>().ok()?.round() as i32);
    Some(Held {
        above,
        at: (at()?, at()?),
    })
}

/// KWin adds " <2>" to a title that two windows have, as while one is closing and the next one opens.
const HOLD: &str = r#"
const mine = (w) => w.pid === ask.pid && (w.caption === ask.title || w.caption.startsWith(ask.title + " <"));
const between = (at, low, room) => Math.round(Math.max(low, Math.min(at, low + room)));
const holds = (s, x, y) => x >= s.x && x < s.x + s.width && y >= s.y && y < s.y + s.height;

function corner(g) {
  const here = ask.place;
  const area = (screen) => workspace.clientArea(KWin.PlacementArea, screen, workspace.currentDesktop);
  if (here === "pointer") {
    const at = workspace.cursorPos;
    return { x: at.x - g.width / 2, y: at.y - 18, area: area(workspace.screenAt(at)) };
  }
  // By the middle of its top: a window may reach over the lower edge, and is moved for it.
  const x = here.x + g.width / 2, y = here.y + Math.min(g.height, 48) / 2;
  const screen = workspace.screens.find((s) => holds(s.geometry, x, y));
  if (screen) return { x: here.x, y: here.y, area: area(screen) };
  const top = area(workspace.activeScreen);
  return { x: top.x + (top.width - g.width) / 2, y: top.y + 12, area: top };
}

function hold(w) {
  if (!mine(w)) return;
  w.keepAbove = true;
  w.skipTaskbar = w.skipPager = true;
  if (ask.all) {
    w.skipSwitcher = w.onAllDesktops = true;
  } else if (w.desktops.length && !w.desktops.includes(workspace.currentDesktop)) {
    w.desktops = [workspace.currentDesktop];
  }
  if (ask.place !== "stay") {
    const g = w.frameGeometry;
    const to = corner(g);
    w.frameGeometry = {
      x: between(to.x, to.area.x, Math.max(0, to.area.width - g.width)),
      y: between(to.y, to.area.y, Math.max(0, to.area.height - g.height)),
      width: g.width,
      height: g.height,
    };
  }
  callDBus(ask.me, "/", "org.itsatlas.pm", "Held", [w.keepAbove, w.frameGeometry.x, w.frameGeometry.y].join(" "));
}

workspace.windowAdded.connect(hold);
workspace.windowList().forEach(hold);
"#;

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
    fn the_script_names_pms_window_and_nothing_a_title_says_can_leave_its_quotes() {
        let at = |place| script("PM \"; w.close(); //", 7, ":1.9", place, false);
        let first = |text: String| text.lines().next().unwrap_or_default().to_owned();
        let ask = first(at(Place::At(-3, 40)));
        let ask = ask
            .strip_prefix("const ask = ")
            .and_then(|a| a.strip_suffix(';'))
            .unwrap();
        let ask: serde_json::Value = serde_json::from_str(ask).unwrap();
        assert_eq!(ask["title"], "PM \"; w.close(); //");
        assert_eq!((&ask["pid"], &ask["me"]), (&json!(7), &json!(":1.9")));
        assert_eq!(ask["place"], json!({ "x": -3, "y": 40 }));
        assert!(first(at(Place::Pointer)).contains(r#""place":"pointer""#));
    }

    #[test]
    fn what_the_script_says_is_read_whatever_kind_of_number_it_was() {
        let held = |above, at| Some(Held { above, at });
        assert_eq!(read_held("true 450 12".into()), held(true, (450, 12)));
        assert_eq!(read_held("false -3.6 1e3".into()), held(false, (-4, 1000)));
        assert_eq!(read_held("true".into()), None);
        assert_eq!(read_held(String::new()), None);
    }

    /// Needs a KWin on Wayland: `PM_KWIN=1 cargo test --lib kwin::tests::by_hand -- --ignored`.
    #[test]
    #[ignore = "needs a KWin session"]
    fn by_hand_a_window_that_is_about_to_be_shown_is_kept_above() {
        gtk::init().unwrap();
        use gtk::prelude::*;
        let window = gtk::Window::new(gtk::WindowType::Toplevel);
        window.set_title("PM by hand");
        window.set_decorated(false);
        window.set_default_size(300, 48);
        let (done, answers) = std::sync::mpsc::channel();
        let (go, shown) = std::sync::mpsc::channel::<()>();
        std::thread::spawn(move || {
            tauri::async_runtime::block_on(async {
                for (place, all) in [
                    (Place::Top, true),
                    (Place::Pointer, false),
                    (Place::At(20, 30), false),
                    (Place::At(9000, 30), false),
                    (Place::Stay, false),
                ] {
                    let ready = ready("PM by hand", place, all).await;
                    go.send(()).unwrap();
                    let kept = match ready {
                        Some(ready) => ready.kept().await,
                        None => false,
                    };
                    println!("{place:?} all {all}: {kept}");
                    done.send(kept).unwrap();
                    tokio::time::sleep(Duration::from_secs(2)).await;
                }
            });
        });
        for _ in 0..5 {
            shown.recv().unwrap();
            window.show();
            let until = std::time::Instant::now() + Duration::from_millis(1800);
            while std::time::Instant::now() < until {
                gtk::main_iteration_do(false);
                std::thread::sleep(Duration::from_millis(5));
            }
            assert!(answers.try_recv().unwrap(), "KWin did not keep it above");
            window.hide();
            while gtk::events_pending() {
                gtk::main_iteration();
            }
        }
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
