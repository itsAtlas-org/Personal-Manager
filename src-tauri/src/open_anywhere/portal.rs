// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

//! The Linux key: the desktop's global shortcuts portal (`org.freedesktop.portal.GlobalShortcuts`).
//!
//! On Wayland only the desktop sees every key press, so the desktop records the key, keeps it, shows it
//! in its own shortcut settings and tells PM when it is pressed. PM asks for one shortcut ([`SHORTCUT`]);
//! what it opens is PM's own business and is read when the key is pressed.
//!
//! **How a conversation goes.** Every portal call answers twice: at once with the path of a request, and
//! later with a `Response` signal there, which can take as long as the person does. PM listens for the
//! signal before it calls. A shortcut lives as long as its session, and the session as long as the
//! connection: PM binds it again at every launch, silently, as the desktop remembers the key. Only the
//! very first time does the desktop put its own window up.
//!
//! **Who PM is.** The desktop files keys by app, and works out the app from how the process was started,
//! which for a PM started in a terminal is the terminal. So PM says who it is first, as the installed
//! `PM.desktop`. An AppImage or a development build without that file has no name to give, and gets the
//! command instead ([`super::Method::Command`]) rather than a key filed under another program.

use std::collections::HashMap;
use std::sync::atomic::{AtomicU32, Ordering};
use std::time::Duration;

use futures_util::StreamExt;
use tauri::{AppHandle, Manager};
use tokio::sync::mpsc::{unbounded_channel, UnboundedReceiver, UnboundedSender};
use zbus::proxy::CacheProperties;
use zbus::zvariant::{OwnedObjectPath, OwnedValue, Value};
use zbus::{Connection, Proxy};

use super::{set_key, Key, KeyState, Target};
use crate::location::os_location::geoclue::{pm_desktop_file_installed, DESKTOP_ID};

const PORTAL: &str = "org.freedesktop.portal.Desktop";
const PATH: &str = "/org/freedesktop/portal/desktop";
const SHORTCUTS: &str = "org.freedesktop.portal.GlobalShortcuts";
const REGISTRY: &str = "org.freedesktop.host.portal.Registry";
const REQUEST: &str = "org.freedesktop.portal.Request";
const SESSION: &str = "org.freedesktop.portal.Session";

/// The one shortcut's id. The desktop files the key under it, so it never changes.
const SHORTCUT: &str = "open-pm";

/// For the calls that answer at once. The ones that may ask the person have no limit.
const ANSWER: Duration = Duration::from_secs(5);
/// How long PM leaves a portal that went away before it asks again.
const AGAIN: Duration = Duration::from_secs(2);
/// The pause doubles while it doesn't answer, and past this one PM stops asking.
const GIVE_UP: Duration = Duration::from_secs(60);

type Results = HashMap<String, OwnedValue>;
/// `a(sa{sv})`: each shortcut's id and what is known of it.
type Shortcuts = Vec<(String, Results)>;

/// The conversation, for as long as the key is on. Dropping it closes the connection, and with it the
/// session: the desktop lets go of the key.
pub struct Running {
    task: tauri::async_runtime::JoinHandle<()>,
    change: UnboundedSender<()>,
}

impl Running {
    pub fn start(app: &AppHandle) -> Self {
        let (change, asked) = unbounded_channel();
        let app = app.clone();
        Self {
            task: tauri::async_runtime::spawn(async move { keep(&app, asked).await }),
            change,
        }
    }

    pub fn is_alive(&self) -> bool {
        !self.task.inner().is_finished()
    }

    pub fn change_key(&self) {
        let _ = self.change.send(());
    }
}

impl Drop for Running {
    fn drop(&mut self) {
        self.task.abort();
    }
}

/// Whether this desktop can give PM a key.
pub async fn available() -> bool {
    if !pm_desktop_file_installed() {
        return false;
    }
    let asked = async {
        let conn = Connection::session().await?;
        version(&proxy(&conn, PATH, SHORTCUTS).await?).await
    };
    matches!(tokio::time::timeout(ANSWER, asked).await, Ok(Ok(v)) if v >= 1)
}

/// Why a conversation ended.
enum End {
    /// The portal went away (an update, a crash). It comes back by itself.
    Gone,
    /// It didn't answer in time, as when the desktop is still starting.
    Slow,
    Fault(String),
}

impl From<zbus::Error> for End {
    fn from(e: zbus::Error) -> Self {
        eprintln!("open from anywhere: the shortcuts portal answered {e}");
        // It went away in the middle of a call, or isn't back yet.
        if matches!(&e, zbus::Error::MethodError(name, ..) if is_absence(name)) {
            return End::Slow;
        }
        End::Fault(
            "The desktop didn't set the shortcut up. Turn this off and on to try again.".into(),
        )
    }
}

fn is_absence(error: &str) -> bool {
    matches!(
        error.strip_prefix("org.freedesktop.DBus.Error."),
        Some("NoReply" | "ServiceUnknown" | "NameHasNoOwner" | "Disconnected")
    )
}

async fn keep(app: &AppHandle, mut change: UnboundedReceiver<()>) {
    let mut pause = AGAIN;
    loop {
        set_key(app, waiting());
        match talk(app, &mut change).await {
            End::Gone => pause = AGAIN,
            End::Slow if pause < GIVE_UP => pause *= 2,
            End::Slow => {
                let message = "The desktop didn't answer. Turn this off and on to try again.";
                return super::failed(app, message.into());
            }
            End::Fault(message) => return super::failed(app, message),
        }
        set_key(app, waiting());
        tokio::time::sleep(pause).await;
    }
}

fn waiting() -> Key {
    Key {
        state: KeyState::Waiting,
        ..Key::default()
    }
}

/// What a list of shortcuts says about PM's key.
fn key_of(shortcuts: &Shortcuts, can_change: bool) -> Key {
    let label = shortcuts
        .iter()
        .find(|(id, _)| id == SHORTCUT)
        .and_then(|(_, about)| about.get("trigger_description"))
        .and_then(|v| <&str>::try_from(v).ok())
        .unwrap_or_default()
        .trim()
        .to_string();
    Key {
        state: if label.is_empty() {
            KeyState::NoKey
        } else {
            KeyState::Ready
        },
        label,
        can_change,
        error: None,
    }
}

async fn talk(app: &AppHandle, change: &mut UnboundedReceiver<()>) -> End {
    match converse(app, change).await {
        Ok(end) | Err(end) => end,
    }
}

async fn converse(app: &AppHandle, change: &mut UnboundedReceiver<()>) -> Result<End, End> {
    // A connection of its own: PM says who it is once per connection, before anything else on it.
    let conn = quick(zbus::connection::Builder::session()?.build()).await?;
    let bus = zbus::fdo::DBusProxy::new(&conn).await?;
    let mut owners = bus
        .receive_name_owner_changed_with_args(&[(0, PORTAL)])
        .await?;
    quick(say_who_pm_is(&conn)).await?;
    let portal = proxy(&conn, PATH, SHORTCUTS).await?;
    let version = quick(version(&portal)).await?;
    let mut pressed = portal.receive_signal("Activated").await?;
    let mut changed = portal.receive_signal("ShortcutsChanged").await?;

    let mut session = quick(open_session(&conn, &portal)).await?;
    let known = quick(list(&conn, &portal, &session)).await?;
    let bound = async {
        let mut shortcuts = bind(&conn, &portal, &session).await?;
        let filed = |list: &Shortcuts| list.iter().any(|(id, _)| id == SHORTCUT);
        if !filed(&known) && filed(&shortcuts) && super::kwin::available().await {
            // Plasma 6.8 only starts to listen for a key its session found already filed. So the first
            // time ever, the session is opened once more: silent, the key being filed by now.
            quick(close(&conn, &session)).await?;
            session = quick(open_session(&conn, &portal)).await?;
            shortcuts = bind(&conn, &portal, &session).await?;
        }
        Ok::<_, End>(shortcuts)
    };
    // The desktop may be asking the person, for as long as they like. The portal can go away meanwhile.
    let shortcuts = tokio::select! {
        shortcuts = bound => shortcuts?,
        _ = owners.next() => return Ok(End::Gone),
    };
    set_key(app, key_of(&shortcuts, version >= 2));

    loop {
        tokio::select! {
            press = pressed.next() => {
                let Some(press) = press else { return Ok(End::Gone) };
                type Activated = (OwnedObjectPath, String, u64, Results);
                let Ok((of, id, _, options)) = press.body().deserialize::<Activated>() else { continue };
                if of == session && id == SHORTCUT {
                    let target = Target::from_word(&super::saved(app).target).unwrap_or(Target::Last);
                    super::request_with(app, target, token_in(&options));
                }
            }
            news = changed.next() => {
                let Some(news) = news else { return Ok(End::Gone) };
                if let Ok((of, shortcuts)) = news.body().deserialize::<(OwnedObjectPath, Shortcuts)>() {
                    if of == session {
                        set_key(app, key_of(&shortcuts, version >= 2));
                    }
                }
            }
            Some(()) = change.recv() => {
                // The desktop opens its own shortcut settings; what changes there comes back as news.
                let none: HashMap<&str, Value<'_>> = HashMap::new();
                let body = (&session, "", none);
                let asked = portal.call_method("ConfigureShortcuts", &body);
                if !matches!(tokio::time::timeout(ANSWER, asked).await, Ok(Ok(_))) {
                    eprintln!("open from anywhere: the desktop didn't open its shortcut settings");
                }
            }
            _ = owners.next() => return Ok(End::Gone),
        }
    }
}

/// The token beside a press, which lets PM come to the front. Opaque: it goes back to the desktop as it is.
fn token_in(options: &Results) -> Option<String> {
    let token = <&str>::try_from(options.get("activation_token")?).ok()?;
    (!token.is_empty() && token.len() <= 1024 && !token.contains('\0')).then(|| token.to_string())
}

/// Bring a window up with such a token. GTK 3 only takes one on its own thread, just before presenting.
pub fn present_with(win: &tauri::WebviewWindow, token: String) {
    use gtk::prelude::GtkWindowExt;
    let of = win.clone();
    let _ = win.app_handle().run_on_main_thread(move || {
        let _ = of.show();
        let _ = of.unminimize();
        match of.gtk_window() {
            Ok(window) => {
                window.set_startup_id(&token);
                window.present();
            }
            Err(_) => {
                let _ = of.set_focus();
            }
        }
    });
}

async fn quick<T, E: Into<End>>(
    call: impl std::future::Future<Output = Result<T, E>>,
) -> Result<T, End> {
    match tokio::time::timeout(ANSWER, call).await {
        Ok(answer) => answer.map_err(Into::into),
        Err(_) => Err(End::Slow),
    }
}

async fn proxy<'a>(
    conn: &Connection,
    path: &'a str,
    interface: &'a str,
) -> zbus::Result<Proxy<'a>> {
    zbus::proxy::Builder::new(conn)
        .destination(PORTAL)?
        .path(path)?
        .interface(interface)?
        .cache_properties(CacheProperties::No)
        .build()
        .await
}

async fn version(portal: &Proxy<'_>) -> zbus::Result<u32> {
    portal.get_property("version").await
}

/// Give PM its own name. A portal too old for this works it out for itself, which is the best there is.
async fn say_who_pm_is(conn: &Connection) -> zbus::Result<()> {
    let none: HashMap<&str, Value<'_>> = HashMap::new();
    let said = proxy(conn, PATH, REGISTRY)
        .await?
        .call_method("Register", &(DESKTOP_ID, none))
        .await;
    match said {
        Err(zbus::Error::MethodError(name, ..))
            if matches!(
                name.as_str(),
                "org.freedesktop.DBus.Error.UnknownInterface"
                    | "org.freedesktop.DBus.Error.UnknownMethod"
            ) =>
        {
            Ok(())
        }
        said => said.map(|_| ()),
    }
}

/// A name for the next request, which the desktop puts in its path.
fn next_token() -> String {
    static NEXT: AtomicU32 = AtomicU32::new(1);
    format!("pm{}", NEXT.fetch_add(1, Ordering::Relaxed))
}

/// Where a request's answer will come, so PM can listen there before it asks.
fn request_path(unique_name: &str, token: &str) -> String {
    let sender = unique_name.trim_start_matches(':').replace('.', "_");
    format!("{PATH}/request/{sender}/{token}")
}

/// One portal call and its answer.
async fn ask<B>(
    conn: &Connection,
    portal: &Proxy<'_>,
    method: &str,
    body: impl FnOnce(HashMap<&'static str, Value<'static>>) -> B,
) -> zbus::Result<Results>
where
    B: serde::Serialize + zbus::zvariant::DynamicType,
{
    let token = next_token();
    let me = conn
        .unique_name()
        .map(|n| n.to_string())
        .unwrap_or_default();
    let path = request_path(&me, &token);
    let request = proxy(conn, &path, REQUEST).await?;
    let mut answers = request.receive_signal("Response").await?;
    let options = HashMap::from([("handle_token", Value::from(token))]);
    portal.call_method(method, &body(options)).await?;
    let answer = answers
        .next()
        .await
        .ok_or_else(|| zbus::Error::Failure(format!("{method}: the connection closed")))?;
    let (code, results): (u32, Results) = answer.body().deserialize()?;
    match code {
        0 => Ok(results),
        // 1 is the person closing the desktop's window, 2 anything else.
        1 => Ok(Results::new()),
        code => Err(zbus::Error::Failure(format!("{method}: response {code}"))),
    }
}

async fn open_session(conn: &Connection, portal: &Proxy<'_>) -> zbus::Result<OwnedObjectPath> {
    let results = ask(conn, portal, "CreateSession", |mut options| {
        options.insert("session_handle_token", Value::from(next_token()));
        (options,)
    })
    .await?;
    // Documented as an object path, sent as a string.
    let handle = results
        .get("session_handle")
        .and_then(|v| match &**v {
            Value::Str(s) => Some(s.to_string()),
            Value::ObjectPath(p) => Some(p.to_string()),
            _ => None,
        })
        .ok_or_else(|| zbus::Error::Failure("CreateSession: no session".into()))?;
    Ok(OwnedObjectPath::try_from(handle)?)
}

async fn close(conn: &Connection, session: &OwnedObjectPath) -> zbus::Result<()> {
    proxy(conn, session.as_str(), SESSION)
        .await?
        .call_method("Close", &())
        .await
        .map(|_| ())
}

async fn list(
    conn: &Connection,
    portal: &Proxy<'_>,
    session: &OwnedObjectPath,
) -> zbus::Result<Shortcuts> {
    let results = ask(conn, portal, "ListShortcuts", |options| (session, options)).await?;
    Ok(shortcuts_in(results))
}

async fn bind(
    conn: &Connection,
    portal: &Proxy<'_>,
    session: &OwnedObjectPath,
) -> zbus::Result<Shortcuts> {
    let about = HashMap::from([("description", Value::from("Open PM"))]);
    let wanted = vec![(SHORTCUT, about)];
    let results = ask(conn, portal, "BindShortcuts", |options| {
        (session, wanted, "", options)
    })
    .await?;
    Ok(shortcuts_in(results))
}

fn shortcuts_in(mut results: Results) -> Shortcuts {
    results
        .remove("shortcuts")
        .and_then(|v| Shortcuts::try_from(v).ok())
        .unwrap_or_default()
}

#[cfg(test)]
mod tests {
    use super::*;

    fn value(v: impl Into<Value<'static>>) -> OwnedValue {
        v.into().try_into().unwrap()
    }

    #[test]
    fn a_request_is_listened_for_where_the_portal_answers() {
        assert_eq!(
            request_path(":1.204", "pm7"),
            "/org/freedesktop/portal/desktop/request/1_204/pm7"
        );
    }

    #[test]
    fn the_key_is_what_the_desktop_says_it_is() {
        let about = |label: &str| {
            HashMap::from([("trigger_description".to_string(), value(label.to_string()))])
        };
        let ready = key_of(&vec![(SHORTCUT.into(), about("Meta+Shift+P"))], true);
        assert_eq!(ready.state, KeyState::Ready);
        assert_eq!(ready.label, "Meta+Shift+P");
        assert!(ready.can_change);
        // Closed without a key, filed without one, or another shortcut's.
        for shortcuts in [
            vec![],
            vec![(SHORTCUT.to_string(), about(""))],
            vec![(SHORTCUT.to_string(), Results::new())],
            vec![("other".to_string(), about("Meta+P"))],
        ] {
            assert_eq!(key_of(&shortcuts, true).state, KeyState::NoKey);
        }
    }

    #[test]
    fn a_portal_that_is_away_is_asked_again_and_a_refusal_is_final() {
        for (name, away) in [
            ("org.freedesktop.DBus.Error.NoReply", true),
            ("org.freedesktop.DBus.Error.ServiceUnknown", true),
            ("org.freedesktop.DBus.Error.UnknownMethod", false),
            ("org.freedesktop.portal.Error.NotAllowed", false),
        ] {
            assert_eq!(is_absence(name), away, "{name}");
        }
    }

    #[test]
    fn a_token_is_passed_on_only_when_it_is_one() {
        let with = |v: OwnedValue| HashMap::from([("activation_token".to_string(), v)]);
        assert_eq!(
            token_in(&with(value("kwin-7".to_string()))).as_deref(),
            Some("kwin-7")
        );
        assert_eq!(token_in(&Results::new()), None);
        assert_eq!(token_in(&with(value(String::new()))), None);
        assert_eq!(token_in(&with(value(7u32))), None);
        assert_eq!(token_in(&with(value("x".repeat(2000)))), None);
    }
}
