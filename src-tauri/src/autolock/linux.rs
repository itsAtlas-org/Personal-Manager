// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

//! Hears the computer lock, sleep or blank its screen on Linux, over D-Bus: from logind, which every desktop
//! with systemd tells, and from the desktop's own screen saver. Nothing is asked in turns, PM waits for their
//! signals. A desktop that has neither leaves the time without input and the clock (`super::slept`).
//!
//! Any program of the person's can send such a signal on their own bus. All it gets is a locked PM.

use std::collections::HashMap;
use std::sync::Mutex;
use std::time::Duration;

use futures_util::stream::{select_all, BoxStream};
use futures_util::{future, StreamExt};
use zbus::proxy::CacheProperties;
use zbus::zvariant::{OwnedFd, OwnedObjectPath, OwnedValue};
use zbus::{Connection, MatchRule, Message, MessageStream, Proxy};

use super::Says;
use crate::location::os_location::geoclue::bounded;

const QUICK: Duration = Duration::from_secs(5);
const LOGIND: &str = "org.freedesktop.login1";

/// Who says that the screen was locked or blanked, by `ActiveChanged`.
const SCREEN_SAVERS: [&str; 4] = [
    "org.freedesktop.ScreenSaver",
    "org.gnome.ScreenSaver",
    "org.cinnamon.ScreenSaver",
    "org.mate.ScreenSaver",
];

pub fn watch(
    _app: &tauri::AppHandle,
    tell: impl Fn(Says) + Send + Sync + 'static,
) -> Result<(), String> {
    std::thread::Builder::new()
        .name("computer-lock".into())
        .spawn(move || {
            async_io::block_on(future::join(
                said("logind", logind(), &tell),
                said("the screen saver", screen_saver(), &tell),
            ));
        })
        .map(drop)
        .map_err(|e| e.to_string())
}

/// Tells for as long as the signals come.
async fn said(
    who: &str,
    signals: impl future::Future<Output = zbus::Result<BoxStream<'static, Says>>>,
    tell: &(impl Fn(Says) + Send + Sync),
) {
    match signals.await {
        Ok(mut signals) => {
            while let Some(says) = signals.next().await {
                tell(says);
            }
        }
        Err(e) => eprintln!("app lock: PM can't hear {who} lock this computer ({e})"),
    }
}

/// Each time the computer is about to sleep, or this person's session was locked.
async fn logind() -> zbus::Result<BoxStream<'static, Says>> {
    let conn = bounded(QUICK, Connection::system()).await?;
    let manager: Proxy<'static> = zbus::proxy::Builder::new(&conn)
        .destination(LOGIND)?
        .path("/org/freedesktop/login1")?
        .interface("org.freedesktop.login1.Manager")?
        .cache_properties(CacheProperties::No)
        .build()
        .await?;
    let sleeps = manager
        .receive_signal("PrepareForSleep")
        .await?
        .filter_map(|m| future::ready(began(&m).then_some(Says::Sleeps)));
    let mut all = vec![sleeps.boxed()];
    // PM's own process can belong to no session (a desktop starts its programs as services): "auto" is then
    // the one this person sees. A systemd before 243 doesn't know the word.
    let session: zbus::Result<OwnedObjectPath> =
        bounded(QUICK, manager.call("GetSession", &("auto",))).await;
    let session = match session {
        Ok(path) => Ok(path),
        Err(_) => {
            bounded(
                QUICK,
                manager.call("GetSessionByPID", &(std::process::id(),)),
            )
            .await
        }
    };
    match session {
        Ok(path) => {
            let rule = |interface, member| -> zbus::Result<MatchRule<'static>> {
                Ok(MatchRule::builder()
                    .msg_type(zbus::message::Type::Signal)
                    .sender(LOGIND)?
                    .path(path.clone())?
                    .interface(interface)?
                    .member(member)?
                    .build())
            };
            let hint = rule("org.freedesktop.DBus.Properties", "PropertiesChanged")?;
            let hint = MessageStream::for_match_rule(hint, &conn, None).await?;
            all.push(
                hint.filter_map(|m| future::ready(m.ok().filter(locked_hint).map(|_| Says::Locks)))
                    .boxed(),
            );
            // What asks a desktop to lock (`loginctl lock-session`), for one that doesn't say that it did.
            let order = rule("org.freedesktop.login1.Session", "Lock")?;
            let order = MessageStream::for_match_rule(order, &conn, None).await?;
            all.push(
                order
                    .filter_map(|m| future::ready(m.ok().map(|_| Says::Locks)))
                    .boxed(),
            );
        }
        Err(e) => eprintln!("app lock: PM found no session of logind's ({e}), only its sleep"),
    }
    Ok(select_all(all).boxed())
}

/// While this is open, logind waits for PM before the computer sleeps, for its `InhibitDelayMaxSec` at most
/// (5 seconds unless somebody changed it).
static WAITS: Mutex<Option<OwnedFd>> = Mutex::new(None);

/// See [`super::hold_off_sleep`].
pub async fn hold_off_sleep(on: bool) {
    let set = |to| *WAITS.lock().unwrap_or_else(|e| e.into_inner()) = to;
    if !on {
        return set(None);
    }
    if WAITS.lock().unwrap_or_else(|e| e.into_inner()).is_some() {
        return;
    }
    match inhibit().await {
        Ok(fd) => set(Some(fd)),
        // PM then closes when the computer wakes (`crate::closing`).
        Err(e) => eprintln!("app lock: this computer won't wait for PM before it sleeps ({e})"),
    }
}

async fn inhibit() -> zbus::Result<OwnedFd> {
    let conn = bounded(QUICK, Connection::system()).await?;
    let manager: Proxy<'_> = zbus::proxy::Builder::new(&conn)
        .destination(LOGIND)?
        .path("/org/freedesktop/login1")?
        .interface("org.freedesktop.login1.Manager")?
        .cache_properties(CacheProperties::No)
        .build()
        .await?;
    let asked = ("sleep", "PM", "PM closes your data first", "delay");
    bounded(QUICK, manager.call("Inhibit", &asked)).await
}

/// Each time the desktop's screen saver or lock screen came up. Listening starts none that isn't there.
async fn screen_saver() -> zbus::Result<BoxStream<'static, Says>> {
    let conn = bounded(QUICK, Connection::session()).await?;
    let mut all = Vec::new();
    for interface in SCREEN_SAVERS {
        let rule = MatchRule::builder()
            .msg_type(zbus::message::Type::Signal)
            .interface(interface)?
            .member("ActiveChanged")?
            .build();
        let stream = MessageStream::for_match_rule(rule, &conn, None).await?;
        all.push(
            stream
                .filter_map(|m| future::ready(m.ok().filter(began).map(|_| Says::Locks)))
                .boxed(),
        );
    }
    Ok(select_all(all).boxed())
}

/// A signal whose one argument says whether it began.
fn began(m: &Message) -> bool {
    m.body().deserialize::<bool>().unwrap_or(false)
}

/// Whether the properties that changed say that the session is locked now.
fn locked_hint(m: &Message) -> bool {
    type Changed = (String, HashMap<String, OwnedValue>, Vec<String>);
    let Ok((_, changed, _)) = m.body().deserialize::<Changed>() else {
        return false;
    };
    changed
        .get("LockedHint")
        .is_some_and(|hint| bool::try_from(hint).unwrap_or(false))
}

#[cfg(test)]
mod tests {
    use super::*;
    use zbus::zvariant::Value;

    fn signal<B: serde::Serialize + zbus::zvariant::DynamicType>(body: &B) -> Message {
        Message::signal("/a", "org.example.A", "B")
            .unwrap()
            .build(body)
            .unwrap()
    }

    #[test]
    fn only_the_beginning_of_a_sleep_or_a_lock_counts() {
        assert!(began(&signal(&(true,))));
        assert!(!began(&signal(&(false,))));
        assert!(!began(&signal(&("something else",))));
    }

    #[test]
    fn only_a_locked_hint_that_is_on_counts() {
        let changed = |name: &'static str, value: Value<'static>| {
            signal(&(
                "org.freedesktop.login1.Session",
                HashMap::from([(name, value)]),
                Vec::<String>::new(),
            ))
        };
        assert!(locked_hint(&changed("LockedHint", Value::from(true))));
        assert!(!locked_hint(&changed("LockedHint", Value::from(false))));
        assert!(!locked_hint(&changed("IdleHint", Value::from(true))));
        assert!(!locked_hint(&signal(&(true,))));
    }
}
