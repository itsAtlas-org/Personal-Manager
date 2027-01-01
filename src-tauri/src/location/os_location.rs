// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

//! One read of where this computer is, from the operating system's location service (spec 1.8): a
//! one-shot read, never tracking, made only for a device that opted in (the caller checks, see
//! `location::commands`). It hands back a [`UsableFix`], whose position only this folder can see,
//! or a typed [`LocationFault`].
//!
//! - **Linux**: GeoClue2 over the system D-Bus (the `geoclue` module below).
//! - **macOS and Windows**: not yet (PR 4). [`read`] answers [`LocationFault::Unavailable`], "Not
//!   available on this system yet", so those builds compile and the control can say so.
//!
//! Nothing here logs, formats or returns a coordinate. The D-Bus failures that are logged carry
//! the service's own words (an error name, a desktop id, a user number), never a position.

use serde::Serialize;

use super::UsableFix;

/// Why a read gave no fix, as the webview reads it (`status` in `LocationState`, these snake_case
/// names). Each has its own plain sentence in Settings (spec 4.3).
#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize)]
#[serde(rename_all = "snake_case")]
pub(crate) enum LocationFault {
    /// "Location is off for PM in your system": the location service, or the person through it,
    /// refused PM. Location switched off for the user, PM denied at the system's question or in
    /// its settings, or PM disallowed in the service's configuration.
    // Made only by the Linux reader until PR 4 adds the macOS and Windows ones (so for `Denied`
    // and `NotInstalled` too).
    #[cfg_attr(not(target_os = "linux"), allow(dead_code))]
    Off,
    /// "Your system has no location service PM may use": no location service on the bus, one with
    /// no agent to ask the person (some KDE setups), or one that refused PM before anyone was asked.
    #[cfg_attr(not(target_os = "linux"), allow(dead_code))]
    Denied,
    /// "Not available on this system yet": no reader for this operating system yet (macOS and
    /// Windows until PR 4), or a location service that lacks what PM asks of it.
    Unavailable,
    /// "Location needs the installed PM, not the AppImage or a development build": no installed
    /// `PM.desktop`, without which the service's agent refuses the app (spec 1.8). Never reported
    /// as `Denied`, which would send the person to the wrong fix.
    #[cfg_attr(not(target_os = "linux"), allow(dead_code))]
    NotInstalled,
    /// "Your system's location service didn't answer": no service to reach, a call or the system's
    /// question left unanswered, or a failure with no better name.
    Timeout,
    /// "Your system couldn't tell where this computer is": it accepted `Start()`, and within the
    /// wait nothing came that [`super::usable_fix`] accepted (no position, one that couldn't be
    /// read, or too old), or the position matched no time zone. Which of those it was is logged.
    NoFix,
    /// "Your system only found the rough area": a position came, with a circle too wide to tell a
    /// time zone by ([`super::MAX_ACCURACY_M`]). GeoClue goes by the internet address when the
    /// Wi-Fi networks around the computer aren't in its service's list, and a VPN moves that one.
    #[cfg_attr(not(target_os = "linux"), allow(dead_code))]
    TooCoarse,
}

/// One read. Blocking: usually well under a second, as long as the person takes to answer the
/// system's question the first time (up to a minute), and at the very worst about 90 seconds,
/// against a service that hangs at every step (5 s to set up, 60 s for the question, 20 s for a
/// fix, 5 s to clean up). Call it from a blocking thread, never holding the database guard.
/// `cancelled` is asked before connecting, just before `Start()`, every half second while `Start()`
/// waits for the system's question, and between polls; `true` stops the read (the person turned
/// the opt-in off meanwhile) with [`LocationFault::Timeout`], which the caller throws away, and a
/// client already made is still stopped and deleted.
#[cfg(target_os = "linux")]
pub(crate) fn read(cancelled: &dyn Fn() -> bool) -> Result<UsableFix, LocationFault> {
    geoclue::read(cancelled)
}

/// One read: not on this system yet (PR 4 brings macOS and Windows).
#[cfg(not(target_os = "linux"))]
pub(crate) fn read(_cancelled: &dyn Fn() -> bool) -> Result<UsableFix, LocationFault> {
    not_yet()
}

/// What every system without a reader answers. Its own function so a Linux test can pin it.
#[cfg(any(not(target_os = "linux"), test))]
fn not_yet() -> Result<UsableFix, LocationFault> {
    Err(LocationFault::Unavailable)
}

/// GeoClue2, the location service of most Linux desktops, over the system D-Bus with zbus (spec
/// 1.8). The D-Bus part is kept thin: every decision (which fault an error is, which fix to keep,
/// how long to wait, where desktop files live) is a pure function below with its own tests.
///
/// The sequence: check `PM.desktop` is installed (else `not_installed`, before any D-Bus call);
/// connect to the system bus; `GetClient`; set `DesktopId = "PM"` and `RequestedAccuracyLevel = 6`
/// (STREET); `Start()`; ask for `Location` every 500 ms for up to 20 s, reading each new
/// Location object's accuracy and timestamp and stopping at the first fix [`usable_fix`] accepts;
/// then `Stop()` and `DeleteClient`, whatever happened. Polling rather than waiting on the
/// `LocationUpdated` signal keeps the wait a plain loop with a deadline.
///
/// **Every call has its own deadline** ([`bounded`]). zbus has one method timeout per connection,
/// and a second connection is no way round it: GeoClue answers a client's calls only from the
/// connection that made the client. So the session runs on zbus's async API inside one
/// `async_io::block_on`, and each call races an `async_io::Timer`: the setup (connecting,
/// `GetClient`, the two property writes) shares [`SETUP_WAIT`], `Start()` gets [`START_WAIT`], the
/// polls never outlast [`WAIT_FOR_FIX`], and `Stop()` with `DeleteClient` share [`CLEANUP_WAIT`].
#[cfg(target_os = "linux")]
pub(crate) mod geoclue {
    use std::ffi::OsStr;
    use std::future::Future;
    use std::path::{Path, PathBuf};
    use std::sync::Arc;
    use std::time::{Duration, Instant};

    use chrono::{DateTime, Utc};
    use futures_util::future::{select, Either};
    use zbus::proxy::CacheProperties;
    use zbus::zvariant::OwnedObjectPath;
    use zbus::{Connection, DBusError, Proxy};

    use super::LocationFault;
    use crate::location::{usable_fix, Fix, Refusal, UsableFix};

    const SERVICE: &str = "org.freedesktop.GeoClue2";
    const MANAGER_PATH: &str = "/org/freedesktop/GeoClue2/Manager";
    const MANAGER: &str = "org.freedesktop.GeoClue2.Manager";
    const CLIENT: &str = "org.freedesktop.GeoClue2.Client";
    const LOCATION: &str = "org.freedesktop.GeoClue2.Location";

    /// The id PM's client gives itself: the name of the installed `PM.desktop` (the rpm's). The
    /// service's agent looks it up to name the app it asks about, and refuses an id it can't find.
    pub(crate) const DESKTOP_ID: &str = "PM";

    /// GeoClue's STREET accuracy level (its enum: none 0, country 1, city 4, neighborhood 5, street
    /// 6, exact 8), and the coarsest one that finds a computer by its Wi-Fi. Below it GeoClue leaves
    /// the networks out (`gclue_wifi_should_skip_bsss`, `level < STREET`, in 2.8.2), which leaves the
    /// internet address: a city at best, which a VPN moves to another country (spec 1.5). PM asked
    /// for NEIGHBORHOOD before, and so never got a usable position on a laptop. A finer position is
    /// more than a time zone needs, but it stays in this folder either way, and the 25 km cap in
    /// [`usable_fix`] turns down what comes from the address alone.
    const STREET: u32 = 6;

    /// How often `Location` is asked for while waiting (spec 1.8).
    const POLL_EVERY: Duration = Duration::from_millis(500);

    /// How long PM waits for a usable fix once the service has started: the system's
    /// location-in-use indicator is on for no longer than this (spec 4.3). A scan for networks and
    /// the question to the online service come first, and take some seconds each. Each poll's calls
    /// are held to what is left of it.
    const WAIT_FOR_FIX: Duration = Duration::from_secs(20);

    /// The whole setup (connecting, `GetClient`, the desktop id and the accuracy level): each of
    /// these answers at once from a working service, so this only bounds a hung one.
    const SETUP_WAIT: Duration = Duration::from_secs(5);

    /// `Start()` alone. It doesn't answer until the service's agent has, and the agent may be
    /// asking the person: GNOME's dialog, or the "Allow 'PM' to access your location information?"
    /// notification of the demo agent this laptop's KDE runs. A minute gives them time to read
    /// it; a question left unanswered is a `Timeout`.
    const START_WAIT: Duration = Duration::from_secs(60);

    /// `Stop()` and `DeleteClient` together. Best effort: GeoClue also drops the client when the
    /// connection closes, at the end of the session.
    const CLEANUP_WAIT: Duration = Duration::from_secs(5);

    /// Whether the system knows PM by its installed `PM.desktop` ([`DESKTOP_ID`]). The global shortcuts
    /// portal asks the same of an app (`open_anywhere::portal`).
    pub(crate) fn pm_desktop_file_installed() -> bool {
        desktop_id_installed(&data_dirs(
            std::env::var_os("XDG_DATA_HOME").as_deref(),
            std::env::var_os("XDG_DATA_DIRS").as_deref(),
            std::env::var_os("HOME").as_deref().map(Path::new),
        ))
    }

    pub(super) fn read(cancelled: &dyn Fn() -> bool) -> Result<UsableFix, LocationFault> {
        if !pm_desktop_file_installed() {
            return Err(LocationFault::NotInstalled);
        }
        if cancelled() {
            return Err(LocationFault::Timeout);
        }
        async_io::block_on(session(cancelled))
    }

    /// Connect, get a client, run it, and clean up whatever happened.
    async fn session(cancelled: &dyn Fn() -> bool) -> Result<UsableFix, LocationFault> {
        let setup = Instant::now() + SETUP_WAIT;
        let conn = bounded(left(setup), async {
            zbus::connection::Builder::system()?
                // A backstop only: every call below has a shorter deadline of its own.
                .method_timeout(START_WAIT)
                .build()
                .await
        })
        .await
        .map_err(|e| refused(Step::Connect, &failure_of(&e)))?;
        let manager = bounded(left(setup), proxy(&conn, MANAGER_PATH, MANAGER))
            .await
            .map_err(|e| refused(Step::Client, &failure_of(&e)))?;
        let client_path: OwnedObjectPath = bounded(left(setup), manager.call("GetClient", &()))
            .await
            .map_err(|e| refused(Step::Client, &failure_of(&e)))?;
        match bounded(left(setup), proxy(&conn, client_path.as_str(), CLIENT)).await {
            Err(e) => Err(refused(Step::Client, &failure_of(&e))),
            Ok(client) => {
                let got = started(&conn, &client, setup, cancelled).await;
                let cleanup = Instant::now() + CLEANUP_WAIT;
                // Whatever happened: harmless on a client that never started.
                let _ = bounded(left(cleanup), client.call_method("Stop", &())).await;
                let _ = bounded(
                    left(cleanup),
                    manager.call_method("DeleteClient", &client_path),
                )
                .await;
                got
            }
        }
    }

    /// Set the client up (within the `setup` deadline), start it, and wait for a usable fix.
    async fn started(
        conn: &Connection,
        client: &Proxy<'_>,
        setup: Instant,
        cancelled: &dyn Fn() -> bool,
    ) -> Result<UsableFix, LocationFault> {
        bounded(left(setup), async {
            client.set_property("DesktopId", DESKTOP_ID).await?;
            client
                .set_property("RequestedAccuracyLevel", STREET)
                .await?;
            Ok::<(), zbus::fdo::Error>(())
        })
        .await
        .map_err(|e| refused(Step::Setup, &failure_of(&e)))?;
        // The last moment before the system may ask the person anything.
        if cancelled() {
            return Err(LocationFault::Timeout);
        }
        // The person may turn location off while the system's question is up: watched every
        // poll's interval, and the wait for `Start()` is dropped at once. The session then stops
        // and deletes the client as for any other failure (the question itself is the system's to
        // close, but this read is over and the single-flight lock is free again).
        let start = bounded(START_WAIT, client.call_method("Start", &()));
        match unless_cancelled(start, cancelled, POLL_EVERY).await {
            None => return Err(LocationFault::Timeout),
            Some(started) => started.map_err(|e| refused(Step::Start, &failure_of(&e)))?,
        };
        let mut wait = Wait::new(Instant::now());
        // Each update is a new Location object, so one already read is never read again (its fix
        // only grows older).
        let mut seen: Option<OwnedObjectPath> = None;
        loop {
            if cancelled() {
                return Err(LocationFault::Timeout);
            }
            let path = bounded(
                wait.left(Instant::now()),
                client.get_property::<OwnedObjectPath>("Location"),
            )
            .await;
            match path {
                // Counted, not dropped: a wait that could never read a position must not end up
                // reported as one that read nothing (the log says which it was).
                Err(_) => wait.unreadable(),
                Ok(path) if path.as_str() != "/" && seen.as_ref() != Some(&path) => {
                    match fix_at(conn, &path, wait.left(Instant::now())).await {
                        Some(fix) => {
                            wait.offer(usable_fix(fix, Utc::now()));
                            seen = Some(path);
                        }
                        None => wait.unreadable(),
                    }
                }
                // No position yet ("/"), or the one already read.
                Ok(_) => {}
            }
            match wait.pause(Instant::now()) {
                Some(pause) => {
                    async_io::Timer::after(pause).await;
                }
                None => {
                    let seen = wait.seen();
                    return wait.finish().inspect_err(|fault| {
                        eprintln!(
                            "location: no usable position in {} s after Start(): {}; reported \
                             as {fault:?}",
                            WAIT_FOR_FIX.as_secs(),
                            seen.verdict()
                        )
                    });
                }
            }
        }
    }

    /// The fix a Location object holds, read within `limit`, or `None` when it can't be read whole
    /// in time (a newer update replaced it meanwhile, or a field isn't the type GeoClue documents).
    async fn fix_at(conn: &Connection, path: &OwnedObjectPath, limit: Duration) -> Option<Fix> {
        bounded(limit, async {
            let location = proxy(conn, path.as_str(), LOCATION).await?;
            let lat: f64 = location.get_property("Latitude").await?;
            let lon: f64 = location.get_property("Longitude").await?;
            let accuracy: f64 = location.get_property("Accuracy").await?;
            let (secs, micros): (u64, u64) = location.get_property("Timestamp").await?;
            Ok::<_, zbus::Error>(fix_time(secs, micros).map(|at| Fix::new(lat, lon, accuracy, at)))
        })
        .await
        .ok()
        .flatten()
    }

    /// A proxy that asks the service every time (no property cache, so no signal subscription and
    /// never a stale `Location`).
    async fn proxy<'a>(
        conn: &Connection,
        path: &'a str,
        interface: &'a str,
    ) -> zbus::Result<Proxy<'a>> {
        zbus::proxy::Builder::<Proxy<'a>>::new(conn)
            .destination(SERVICE)?
            .path(path)?
            .interface(interface)?
            .cache_properties(CacheProperties::No)
            .build()
            .await
    }

    /// The fault for a failure at `step`, logged in the service's own words (never a position:
    /// these come before any fix exists).
    fn refused(step: Step, failure: &Failure) -> LocationFault {
        let fault = fault_of(step, failure);
        match failure {
            Failure::Named { name, message } => eprintln!(
                "location: the system's location service answered {name} at {step:?} \
                 ({message}); reported as {fault:?}"
            ),
            other => eprintln!("location: {other:?} at {step:?}; reported as {fault:?}"),
        }
        fault
    }

    // ---- The pure parts ---------------------------------------------------------------------

    /// What is left until `deadline` (zero once it has passed).
    fn left(deadline: Instant) -> Duration {
        deadline.saturating_duration_since(Instant::now())
    }

    /// `call`'s output, or `None` as soon as `cancelled()` says true, asked every `every` while the
    /// call runs. The call is dropped on cancel, so a long wait (`Start()` behind the system's
    /// question) ends within one interval of the person turning location off.
    pub(super) async fn unless_cancelled<T>(
        call: impl Future<Output = T>,
        cancelled: &dyn Fn() -> bool,
        every: Duration,
    ) -> Option<T> {
        let call = std::pin::pin!(call);
        let watch = std::pin::pin!(async {
            loop {
                async_io::Timer::after(every).await;
                if cancelled() {
                    break;
                }
            }
        });
        match select(call, watch).await {
            Either::Left((out, _)) => Some(out),
            Either::Right(_) => None,
        }
    }

    /// `call`, or a timed-out failure ([`Failure::TimedOut`] through [`failure_of`]) once `limit`
    /// has passed, whichever comes first. The call is dropped at the deadline, so its answer, if
    /// it ever comes, is thrown away. Any error type zbus converts from (a property write's `fdo`
    /// error) comes back as a `zbus::Error`. The app lock's calls use it too (`applock`).
    pub(crate) async fn bounded<T, E>(
        limit: Duration,
        call: impl Future<Output = Result<T, E>>,
    ) -> zbus::Result<T>
    where
        zbus::Error: From<E>,
    {
        let call = std::pin::pin!(call);
        match select(call, async_io::Timer::after(limit)).await {
            Either::Left((result, _)) => result.map_err(zbus::Error::from),
            Either::Right(_) => Err(zbus::Error::InputOutput(Arc::new(std::io::Error::from(
                std::io::ErrorKind::TimedOut,
            )))),
        }
    }

    /// Where a call failed, which decides what an `AccessDenied` means.
    #[derive(Clone, Copy, Debug, PartialEq, Eq)]
    pub(super) enum Step {
        /// Reaching the system bus.
        Connect,
        /// Asking the manager for a client.
        Client,
        /// Giving the client its desktop id and accuracy level.
        Setup,
        /// `Start()`, where the service asks its agent, and so the person, whether PM may know.
        Start,
    }

    /// A D-Bus failure in the terms [`fault_of`] decides on.
    #[derive(Debug, PartialEq, Eq)]
    pub(super) enum Failure {
        /// No system bus to talk to (no socket, a refused connection, a broken handshake).
        Unreachable,
        /// No answer before the call's deadline ([`bounded`]).
        TimedOut,
        /// An error reply: its D-Bus name and its message.
        Named { name: String, message: String },
        /// Anything else (a reply PM couldn't read).
        Other,
    }

    /// Which fault a failure at `step` is (spec 4.3's typed reasons).
    ///
    /// - No service on the bus (`ServiceUnknown`, `NameHasNoOwner`, a failed activation
    ///   `Spawn.*`): `denied`, "no location service PM may use".
    /// - A service that lacks the call or property PM uses (`Unknown*`, `PropertyReadOnly`,
    ///   `NotSupported`): `unavailable`.
    /// - `AccessDenied` before `Start()` (the bus policy, or GeoClue refusing the client itself):
    ///   `denied`. Nobody was asked, so there is no setting the person can change.
    /// - `AccessDenied` from `Start()`: **GeoClue gives one error name for every refusal** and tells
    ///   them apart only in its message, which is not an API. Read from GeoClue 2.8.2's own
    ///   strings on this laptop: "Geolocation disabled for UID %u" (location switched off), "Agent
    ///   rejected '%s' for user '%u'. Please ensure that '%s' has installed a valid %s.desktop
    ///   file." (the person said no, or the agent couldn't find the desktop file: PM checks that
    ///   first, so it is the person), "'%s' disallowed by configuration" (geoclue.conf), "'%s'
    ///   disallowed, no agent for UID %u" (nobody to ask), "An authorization request is already
    ///   pending". So the message is used as a hint only: "pending" is `timeout` (an earlier
    ///   question is still unanswered), "no agent" is `denied`, and everything else, including a
    ///   message a later GeoClue rewords, is `off`, "Location is off for PM in your system",
    ///   because the fix for almost every refusal is in the system's location or privacy settings,
    ///   which that sentence points to. A reworded "no agent" would therefore read as `off`.
    /// - No answer in time (`NoReply`, the timeout PM sets), no bus, or anything else: `timeout`,
    ///   "didn't answer". (A service that accepted `Start()` and then gave no usable position is
    ///   `no_fix`, decided by [`Wait::finish`], never here.)
    pub(super) fn fault_of(step: Step, failure: &Failure) -> LocationFault {
        let (name, message) = match failure {
            Failure::Named { name, message } => (name.as_str(), message.to_ascii_lowercase()),
            Failure::Unreachable | Failure::TimedOut | Failure::Other => {
                return LocationFault::Timeout
            }
        };
        let Some(short) = name.strip_prefix("org.freedesktop.DBus.Error.") else {
            return LocationFault::Timeout;
        };
        match short {
            "ServiceUnknown" | "NameHasNoOwner" => LocationFault::Denied,
            spawn if spawn.starts_with("Spawn.") => LocationFault::Denied,
            "UnknownMethod" | "UnknownInterface" | "UnknownObject" | "UnknownProperty"
            | "PropertyReadOnly" | "NotSupported" => LocationFault::Unavailable,
            "AccessDenied" | "AuthFailed" if step == Step::Start => {
                if message.contains("pending") {
                    LocationFault::Timeout
                } else if message.contains("no agent") {
                    LocationFault::Denied
                } else {
                    LocationFault::Off
                }
            }
            "AccessDenied" | "AuthFailed" => LocationFault::Denied,
            _ => LocationFault::Timeout,
        }
    }

    /// A zbus error as a [`Failure`].
    pub(super) fn failure_of(e: &zbus::Error) -> Failure {
        match e {
            zbus::Error::MethodError(name, message, _) => Failure::Named {
                name: name.to_string(),
                message: message.clone().unwrap_or_default(),
            },
            zbus::Error::FDO(inner) => fdo_failure(inner),
            zbus::Error::InputOutput(io) if io.kind() == std::io::ErrorKind::TimedOut => {
                Failure::TimedOut
            }
            zbus::Error::InputOutput(_) | zbus::Error::Address(_) | zbus::Error::Handshake(_) => {
                Failure::Unreachable
            }
            _ => Failure::Other,
        }
    }

    /// A zbus `fdo` error (what a property write returns) as a [`Failure`].
    pub(super) fn fdo_failure(e: &zbus::fdo::Error) -> Failure {
        match e {
            zbus::fdo::Error::ZBus(inner) => failure_of(inner),
            other => Failure::Named {
                name: other.name().to_string(),
                message: other.description().unwrap_or_default().to_owned(),
            },
        }
    }

    /// A Location's `Timestamp`, `(seconds, microseconds)` since the Unix epoch, as a time. `None`
    /// when it isn't one (microseconds of a second or more, or seconds past what a time can hold).
    pub(super) fn fix_time(secs: u64, micros: u64) -> Option<DateTime<Utc>> {
        if micros >= 1_000_000 {
            return None;
        }
        DateTime::from_timestamp(
            i64::try_from(secs).ok()?,
            u32::try_from(micros * 1_000).ok()?,
        )
    }

    /// The wait for a usable fix as pure accounting: when it began, the best fix offered, and what
    /// it saw and turned down ([`Seen`]), for the log line of a wait that ends without one.
    pub(super) struct Wait {
        started: Instant,
        best: Option<UsableFix>,
        seen: Seen,
    }

    /// What a wait saw and turned down: counts, an accuracy radius and an age, never a position,
    /// so it can be logged (spec 4.3: no coordinates in logs).
    #[derive(Clone, Copy, Debug, Default, PartialEq)]
    pub(super) struct Seen {
        /// Positions read whole.
        read: u32,
        /// Reads of the position that failed or ran out of time.
        unreadable: u32,
        /// The smallest accuracy radius, in metres, of the positions turned down as too coarse.
        coarse_m: Option<f64>,
        /// Positions turned down for an unknown accuracy.
        unknown_accuracy: u32,
        /// The age nearest now, in seconds, of the positions turned down for their timestamp
        /// (negative: stamped in the future).
        stale_s: Option<i64>,
        /// Positions that weren't a real place.
        off_earth: u32,
    }

    impl Seen {
        fn note(&mut self, refusal: &Refusal) {
            if let Some(m) = refusal.coarse_m {
                self.coarse_m = Some(self.coarse_m.map_or(m, |best| best.min(m)));
            }
            if let Some(s) = refusal.stale_s {
                if self
                    .stale_s
                    .is_none_or(|near| s.unsigned_abs() < near.unsigned_abs())
                {
                    self.stale_s = Some(s);
                }
            }
            self.unknown_accuracy += u32::from(refusal.unknown_accuracy);
            self.off_earth += u32::from(refusal.off_earth);
        }

        /// Why the wait found no usable fix, in one line for the log: nothing arrived, nothing
        /// could be read, or what was read and why each rule turned it down. Counts, metres and
        /// seconds only.
        pub(super) fn verdict(&self) -> String {
            let mut why: Vec<String> = Vec::new();
            if let Some(m) = self.coarse_m {
                why.push(format!("too coarse (best {m:.0} m)"));
            }
            match self.stale_s {
                Some(s) if s < 0 => why.push(format!("stamped in the future (nearest {} s)", -s)),
                Some(s) => why.push(format!("too old (nearest {s} s)")),
                None => {}
            }
            if self.unknown_accuracy > 0 {
                why.push(format!("unknown accuracy ({})", self.unknown_accuracy));
            }
            if self.off_earth > 0 {
                why.push(format!("not a real place ({})", self.off_earth));
            }
            let head = match (self.read, self.unreadable) {
                (0, 0) => "no position arrived".to_string(),
                (0, _) => "no position could be read".to_string(),
                (n, _) => format!("{n} read, none usable: {}", why.join(", ")),
            };
            match self.unreadable {
                0 => head,
                n => format!("{head}; {n} unreadable"),
            }
        }
    }

    impl Wait {
        pub(super) fn new(started: Instant) -> Self {
            Wait {
                started,
                best: None,
                seen: Seen::default(),
            }
        }

        /// A fix as [`usable_fix`] judged it. A refused one (an unknown, zero or over-25-km
        /// accuracy, a stale or future timestamp, not a real place) is only noted in [`Seen`]; of
        /// several usable ones the smallest accuracy circle is kept.
        pub(super) fn offer(&mut self, fix: Result<UsableFix, Refusal>) {
            self.seen.read += 1;
            match fix {
                Err(refusal) => self.seen.note(&refusal),
                Ok(fix) => {
                    if self
                        .best
                        .as_ref()
                        .is_none_or(|best| fix.accuracy_m() < best.accuracy_m())
                    {
                        self.best = Some(fix);
                    }
                }
            }
        }

        /// A read of the position that failed or ran out of time.
        pub(super) fn unreadable(&mut self) {
            self.seen.unreadable += 1;
        }

        /// What the wait has seen so far.
        pub(super) fn seen(&self) -> Seen {
            self.seen
        }

        /// How long to sleep before the next poll, or `None` when the wait is over: a usable fix
        /// is in hand, or [`WAIT_FOR_FIX`] has passed since the start. Never sleeps past the end.
        pub(super) fn pause(&self, now: Instant) -> Option<Duration> {
            if self.best.is_some() {
                return None;
            }
            let left = self.left(now);
            (!left.is_zero()).then(|| left.min(POLL_EVERY))
        }

        /// What is left of [`WAIT_FOR_FIX`] at `now`: the deadline each poll's calls are held to,
        /// so the polls never outlast the wait.
        pub(super) fn left(&self, now: Instant) -> Duration {
            WAIT_FOR_FIX.saturating_sub(now.saturating_duration_since(self.started))
        }

        /// The fix the wait ended with, or why there is none: a position with too wide a circle, or
        /// `no_fix`. The wait starts only once the service accepted `Start()`, so it answered,
        /// whatever it then gave.
        pub(super) fn finish(self) -> Result<UsableFix, LocationFault> {
            self.best.ok_or(if self.seen.coarse_m.is_some() {
                LocationFault::TooCoarse
            } else {
                LocationFault::NoFix
            })
        }
    }

    /// The folders desktop files are looked up in, most important first (the XDG Base Directory
    /// spec): `$XDG_DATA_HOME`, else `$HOME/.local/share`; then each entry of `$XDG_DATA_DIRS`,
    /// else `/usr/local/share` and `/usr/share`. Relative entries are ignored, as that spec says,
    /// and a variable left with none falls back to its default.
    pub(super) fn data_dirs(
        data_home: Option<&OsStr>,
        data_dirs: Option<&OsStr>,
        home: Option<&Path>,
    ) -> Vec<PathBuf> {
        let absolute = |p: PathBuf| p.is_absolute().then_some(p);
        let mut dirs: Vec<PathBuf> = data_home
            .filter(|v| !v.is_empty())
            .map(PathBuf::from)
            .and_then(absolute)
            .or_else(|| home.map(|h| h.join(".local/share")).and_then(absolute))
            .into_iter()
            .collect();
        let listed: Vec<PathBuf> = data_dirs
            .map(|v| std::env::split_paths(v).filter_map(absolute).collect())
            .unwrap_or_default();
        if listed.is_empty() {
            dirs.extend(["/usr/local/share", "/usr/share"].map(PathBuf::from));
        } else {
            dirs.extend(listed);
        }
        dirs
    }

    /// Whether `PM.desktop` is in one of `dirs`' `applications` folders (spec 1.8). The rpm
    /// installs `/usr/share/applications/PM.desktop`; an AppImage or a development build has none
    /// of its own, and the service's agent refuses an app it can't find, so PM says
    /// `not_installed` before asking rather than reporting the agent's refusal as `denied`.
    pub(super) fn desktop_id_installed(dirs: &[PathBuf]) -> bool {
        let file = format!("{DESKTOP_ID}.desktop");
        dirs.iter()
            .any(|dir| dir.join("applications").join(&file).is_file())
    }

    #[cfg(test)]
    mod tests {
        use super::*;
        use chrono::{TimeDelta, TimeZone};

        fn named(name: &str, message: &str) -> Failure {
            Failure::Named {
                name: name.to_owned(),
                message: message.to_owned(),
            }
        }

        fn dbus(short: &str) -> String {
            format!("org.freedesktop.DBus.Error.{short}")
        }

        #[test]
        fn geoclues_refusals_at_start_read_by_their_message() {
            let at_start =
                |message: &str| fault_of(Step::Start, &named(&dbus("AccessDenied"), message));
            // GeoClue 2.8.2's own wording (`strings /usr/libexec/geoclue` on this laptop).
            assert_eq!(
                at_start("Geolocation disabled for UID 1000"),
                LocationFault::Off
            );
            assert_eq!(
                at_start(
                    "Agent rejected 'PM' for user '1000'. Please ensure that 'PM' has installed a \
                     valid PM.desktop file."
                ),
                LocationFault::Off
            );
            assert_eq!(
                at_start("'PM' disallowed by configuration"),
                LocationFault::Off
            );
            assert_eq!(
                at_start("'PM' disallowed by configuration for UID 1000"),
                LocationFault::Off
            );
            assert_eq!(
                at_start("'PM' disallowed, no agent for UID 1000"),
                LocationFault::Denied
            );
            assert_eq!(
                at_start("An authorization request is already pending"),
                LocationFault::Timeout
            );
            // A refusal in words PM doesn't know (a later GeoClue rewording): off, which sends the
            // person to the system's location settings, where almost every refusal is fixed.
            assert_eq!(at_start("Access denied"), LocationFault::Off);
            assert_eq!(at_start(""), LocationFault::Off);
            assert_eq!(
                fault_of(Step::Start, &named(&dbus("AuthFailed"), "")),
                LocationFault::Off
            );
        }

        #[test]
        fn a_refusal_before_anyone_was_asked_is_no_service_pm_may_use() {
            for step in [Step::Connect, Step::Client, Step::Setup] {
                for message in ["Geolocation disabled for UID 1000", "Access denied", ""] {
                    assert_eq!(
                        fault_of(step, &named(&dbus("AccessDenied"), message)),
                        LocationFault::Denied,
                        "{step:?} {message:?}"
                    );
                }
            }
        }

        #[test]
        fn no_service_on_the_bus_is_denied_at_any_step() {
            for step in [Step::Connect, Step::Client, Step::Setup, Step::Start] {
                for short in [
                    "ServiceUnknown",
                    "NameHasNoOwner",
                    "Spawn.ServiceNotFound",
                    "Spawn.ExecFailed",
                    "Spawn.ChildExited",
                ] {
                    assert_eq!(
                        fault_of(step, &named(&dbus(short), "")),
                        LocationFault::Denied,
                        "{step:?} {short}"
                    );
                }
            }
        }

        #[test]
        fn a_service_without_what_pm_asks_for_is_unavailable() {
            for short in [
                "UnknownMethod",
                "UnknownInterface",
                "UnknownObject",
                "UnknownProperty",
                "PropertyReadOnly",
                "NotSupported",
            ] {
                assert_eq!(
                    fault_of(Step::Client, &named(&dbus(short), "")),
                    LocationFault::Unavailable,
                    "{short}"
                );
            }
        }

        #[test]
        fn no_answer_no_bus_and_anything_unnamed_are_timeout() {
            for step in [Step::Connect, Step::Client, Step::Setup, Step::Start] {
                assert_eq!(
                    fault_of(step, &Failure::Unreachable),
                    LocationFault::Timeout
                );
                assert_eq!(fault_of(step, &Failure::TimedOut), LocationFault::Timeout);
                assert_eq!(fault_of(step, &Failure::Other), LocationFault::Timeout);
                for name in [
                    dbus("NoReply"),
                    dbus("Timeout"),
                    dbus("TimedOut"),
                    dbus("Failed"),
                    "org.gtk.GDBus.UnmappedGError.Quark._g_2dio_2derror_2dquark.Code14".to_owned(),
                    "org.freedesktop.GeoClue2.Error.Whatever".to_owned(),
                ] {
                    assert_eq!(
                        fault_of(step, &named(&name, "Access denied")),
                        LocationFault::Timeout,
                        "{step:?} {name}"
                    );
                }
            }
        }

        #[test]
        fn zbus_errors_become_failures() {
            let timed_out = zbus::Error::InputOutput(std::sync::Arc::new(std::io::Error::from(
                std::io::ErrorKind::TimedOut,
            )));
            assert_eq!(failure_of(&timed_out), Failure::TimedOut);
            let no_socket = zbus::Error::InputOutput(std::sync::Arc::new(std::io::Error::from(
                std::io::ErrorKind::NotFound,
            )));
            assert_eq!(failure_of(&no_socket), Failure::Unreachable);
            assert_eq!(
                failure_of(&zbus::Error::Address("bad".into())),
                Failure::Unreachable
            );
            assert_eq!(
                failure_of(&zbus::Error::Handshake("no".into())),
                Failure::Unreachable
            );
            assert_eq!(failure_of(&zbus::Error::InvalidReply), Failure::Other);
            let denied = zbus::fdo::Error::AccessDenied("'PM' disallowed".into());
            assert_eq!(
                fdo_failure(&denied),
                named(&dbus("AccessDenied"), "'PM' disallowed")
            );
            assert_eq!(
                failure_of(&zbus::Error::FDO(Box::new(
                    zbus::fdo::Error::ServiceUnknown("gone".into())
                ))),
                named(&dbus("ServiceUnknown"), "gone")
            );
            assert_eq!(
                fdo_failure(&zbus::fdo::Error::ZBus(timed_out)),
                Failure::TimedOut
            );
        }

        /// A real error reply, as zbus receives one from the bus: an error message answering a
        /// call, with `body` as its message (or no body at all).
        fn error_reply(name: &str, body: Option<&str>) -> zbus::Error {
            let call = zbus::Message::method_call("/org/freedesktop/GeoClue2/Client/1", "Start")
                .unwrap()
                .build(&())
                .unwrap();
            let reply = zbus::Message::error(&call.header(), name).unwrap();
            let reply = match body {
                Some(text) => reply.build(&(text,)).unwrap(),
                None => reply.build(&()).unwrap(),
            };
            zbus::Error::from(reply)
        }

        #[test]
        fn a_real_error_reply_is_read_by_its_name_and_message() {
            // The arm every real D-Bus error reply takes (`zbus::Error::MethodError`).
            let e = error_reply(
                &dbus("AccessDenied"),
                Some("'PM' disallowed, no agent for UID 1000"),
            );
            assert!(matches!(e, zbus::Error::MethodError(..)), "{e:?}");
            let failure = failure_of(&e);
            assert_eq!(
                failure,
                named(
                    &dbus("AccessDenied"),
                    "'PM' disallowed, no agent for UID 1000"
                )
            );
            assert_eq!(fault_of(Step::Start, &failure), LocationFault::Denied);
            let e = error_reply(
                &dbus("AccessDenied"),
                Some("Geolocation disabled for UID 1000"),
            );
            assert_eq!(fault_of(Step::Start, &failure_of(&e)), LocationFault::Off);
            // With no body there is no message: still the name, read with an empty message.
            let e = error_reply(&dbus("AccessDenied"), None);
            assert!(matches!(e, zbus::Error::MethodError(_, None, _)), "{e:?}");
            assert_eq!(failure_of(&e), named(&dbus("AccessDenied"), ""));
            assert_eq!(fault_of(Step::Start, &failure_of(&e)), LocationFault::Off);
            let e = error_reply(&dbus("ServiceUnknown"), None);
            assert_eq!(
                fault_of(Step::Client, &failure_of(&e)),
                LocationFault::Denied
            );
        }

        #[test]
        fn a_call_that_outlasts_its_deadline_is_a_timeout() {
            let started = Instant::now();
            let hung = async_io::block_on(bounded(
                Duration::from_millis(50),
                std::future::pending::<zbus::Result<()>>(),
            ));
            let e = hung.expect_err("never answers");
            assert_eq!(failure_of(&e), Failure::TimedOut);
            assert_eq!(
                fault_of(Step::Start, &failure_of(&e)),
                LocationFault::Timeout
            );
            assert!(
                started.elapsed() < Duration::from_secs(5),
                "it gave up in time"
            );
            // An answer before the deadline is the answer, its error included.
            let quick = async_io::block_on(bounded(Duration::from_secs(5), async {
                Ok::<_, zbus::Error>(7)
            }));
            assert_eq!(quick.unwrap(), 7);
            let refused = async_io::block_on(bounded(Duration::from_secs(5), async {
                Err::<(), _>(zbus::fdo::Error::AccessDenied("no".into()))
            }));
            assert_eq!(
                failure_of(&refused.unwrap_err()),
                named(&dbus("AccessDenied"), "no")
            );
            // A deadline already past gives up at once.
            let late = async_io::block_on(bounded(
                Duration::ZERO,
                std::future::pending::<zbus::Result<()>>(),
            ));
            assert_eq!(failure_of(&late.unwrap_err()), Failure::TimedOut);
        }

        #[test]
        fn a_cancel_drops_a_long_call_within_one_interval() {
            use std::cell::Cell;
            let every = Duration::from_millis(10);
            // A call that never ends (Start() behind an unanswered question): the third check
            // finds the opt-in gone, and the wait is over long before any deadline.
            let checks = Cell::new(0);
            let cancelled = || {
                checks.set(checks.get() + 1);
                checks.get() >= 3
            };
            let started = Instant::now();
            // Guarded, so a watcher that never notices fails here instead of hanging the suite.
            let out = async_io::block_on(async {
                let run = std::pin::pin!(unless_cancelled(
                    std::future::pending::<u8>(),
                    &cancelled,
                    every,
                ));
                match select(run, async_io::Timer::after(Duration::from_secs(5))).await {
                    Either::Left((out, _)) => out,
                    Either::Right(_) => panic!("the cancel was never noticed"),
                }
            });
            assert_eq!(out, None);
            assert_eq!(checks.get(), 3);
            assert!(
                started.elapsed() < Duration::from_secs(5),
                "it stopped in time"
            );
            // A call that answers is its answer, and nobody cancelling changes nothing.
            let never = || false;
            let out = async_io::block_on(unless_cancelled(
                async {
                    async_io::Timer::after(Duration::from_millis(30)).await;
                    7
                },
                &never,
                every,
            ));
            assert_eq!(out, Some(7));
            // An answer already there wins over a cancel that is already true.
            let always = || true;
            let out = async_io::block_on(unless_cancelled(async { 9 }, &always, every));
            assert_eq!(out, Some(9));
        }

        #[test]
        fn a_timestamp_is_seconds_and_microseconds_since_the_epoch() {
            let at = Utc.with_ymd_and_hms(2026, 11, 29, 12, 0, 0).unwrap();
            let secs = u64::try_from(at.timestamp()).unwrap();
            assert_eq!(fix_time(secs, 0), Some(at));
            assert_eq!(
                fix_time(secs, 250_000),
                Some(at + TimeDelta::milliseconds(250))
            );
            assert_eq!(
                fix_time(secs, 999_999),
                Some(at + TimeDelta::microseconds(999_999))
            );
            assert_eq!(fix_time(secs, 1_000_000), None);
            assert_eq!(fix_time(u64::MAX, 0), None);
        }

        fn now() -> DateTime<Utc> {
            Utc.with_ymd_and_hms(2026, 11, 29, 12, 0, 0).unwrap()
        }

        /// A fix in London as `usable_fix` judges it now.
        fn judged(accuracy_m: f64, at: DateTime<Utc>) -> Result<UsableFix, Refusal> {
            usable_fix(Fix::new(51.5074, -0.1278, accuracy_m, at), now())
        }

        #[test]
        fn the_wait_polls_every_half_second_and_ends_after_twenty_seconds_without_a_fix() {
            let t0 = Instant::now();
            let wait = Wait::new(t0);
            assert_eq!(wait.pause(t0), Some(POLL_EVERY));
            assert_eq!(wait.pause(t0 + Duration::from_secs(19)), Some(POLL_EVERY));
            // The last pause stops at the deadline, never past it.
            assert_eq!(
                wait.pause(t0 + Duration::from_millis(19_800)),
                Some(Duration::from_millis(200))
            );
            assert_eq!(wait.pause(t0 + WAIT_FOR_FIX), None);
            assert_eq!(wait.pause(t0 + Duration::from_secs(60)), None);
            // Each poll's calls get what is left of the wait, never more.
            assert_eq!(wait.left(t0), WAIT_FOR_FIX);
            assert_eq!(
                wait.left(t0 + Duration::from_millis(19_800)),
                Duration::from_millis(200)
            );
            assert_eq!(wait.left(t0 + Duration::from_secs(60)), Duration::ZERO);
            // The service accepted `Start()` and then gave nothing: it answered, with no position.
            assert_eq!(wait.seen().verdict(), "no position arrived");
            assert!(matches!(wait.finish(), Err(LocationFault::NoFix)));
        }

        #[test]
        fn the_wait_ends_at_the_first_usable_fix() {
            let t0 = Instant::now();
            let mut wait = Wait::new(t0);
            wait.offer(judged(40.0, now() - TimeDelta::seconds(5)));
            assert_eq!(wait.pause(t0 + Duration::from_secs(1)), None);
            let fix = wait.finish().expect("a fix");
            assert_eq!(fix.accuracy_m(), 40.0);
        }

        #[test]
        fn unusable_fixes_never_end_the_wait_and_leave_no_fix() {
            // Accuracy -1 (GeoClue's "unknown"), NaN and 0, over 25 km, and a fix whose own
            // timestamp is more than five minutes old: each yields no fix (spec 1.8). A real circle that
            // is too wide is what is said, since it is the one that tells the person something.
            let t0 = Instant::now();
            let mut wait = Wait::new(t0);
            for fix in [
                judged(-1.0, now()),
                judged(f64::NAN, now()),
                judged(0.0, now()),
                judged(30_000.0, now()),
                judged(40.0, now() - TimeDelta::minutes(6)),
            ] {
                wait.offer(fix);
                assert_eq!(
                    wait.pause(t0 + Duration::from_secs(2)),
                    Some(POLL_EVERY),
                    "still waiting"
                );
            }
            assert!(matches!(wait.finish(), Err(LocationFault::TooCoarse)));
        }

        #[test]
        fn of_several_usable_fixes_the_smallest_circle_is_kept() {
            let mut wait = Wait::new(Instant::now());
            wait.offer(judged(900.0, now()));
            wait.offer(judged(35.0, now()));
            wait.offer(judged(5_000.0, now()));
            wait.offer(judged(40.0, now() - TimeDelta::hours(1)));
            wait.unreadable();
            assert_eq!(wait.finish().expect("a fix").accuracy_m(), 35.0);
        }

        /// What the log line says of a wait that ended without a fix: which case it was (nothing
        /// arrived, nothing could be read, or what was read and turned down), the best radius of
        /// the coarse ones and the age nearest now of the stale ones. Never a position.
        #[test]
        fn a_wait_without_a_fix_says_what_it_saw() {
            let verdict = |offers: Vec<Result<UsableFix, Refusal>>, unreadable: u32| {
                let mut wait = Wait::new(Instant::now());
                for fix in offers {
                    wait.offer(fix);
                }
                for _ in 0..unreadable {
                    wait.unreadable();
                }
                let line = wait.seen().verdict();
                let fault = wait.finish().expect_err("no usable fix");
                let wanted = if line.contains("too coarse") {
                    LocationFault::TooCoarse
                } else {
                    LocationFault::NoFix
                };
                assert_eq!(fault, wanted, "{line}");
                assert!(!line.contains("51.5") && !line.contains("0.12"), "{line}");
                line
            };
            assert_eq!(verdict(vec![], 0), "no position arrived");
            assert_eq!(
                verdict(vec![], 3),
                "no position could be read; 3 unreadable"
            );
            // A shared source handing back an hours-old fix at once, again and again.
            assert_eq!(
                verdict(
                    vec![
                        judged(40.0, now() - TimeDelta::hours(3)),
                        judged(40.0, now() - TimeDelta::minutes(7)),
                    ],
                    0
                ),
                "2 read, none usable: too old (nearest 420 s)"
            );
            // Only region-sized circles: the best of them.
            assert_eq!(
                verdict(vec![judged(90_000.0, now()), judged(48_000.4, now())], 0),
                "2 read, none usable: too coarse (best 48000 m)"
            );
            // Every reason at once, the unreadable reads after them.
            assert_eq!(
                verdict(
                    vec![
                        judged(30_000.0, now() - TimeDelta::minutes(6)),
                        judged(-1.0, now()),
                        judged(35.0, now() + TimeDelta::minutes(20)),
                        usable_fix(Fix::new(95.0, 0.0, 35.0, now()), now()),
                    ],
                    2
                ),
                "4 read, none usable: too coarse (best 30000 m), too old (nearest 360 s), \
                 unknown accuracy (1), not a real place (1); 2 unreadable"
            );
            // Only a fix stamped in the future: said as such.
            assert_eq!(
                verdict(vec![judged(35.0, now() + TimeDelta::hours(2))], 0),
                "1 read, none usable: stamped in the future (nearest 7200 s)"
            );
        }

        #[test]
        fn data_dirs_follow_the_xdg_rules() {
            let os = |s: &'static str| Some(OsStr::new(s));
            let home = Some(Path::new("/home/u"));
            let paths = |v: &[&str]| v.iter().map(PathBuf::from).collect::<Vec<_>>();
            // Nothing set: the defaults.
            assert_eq!(
                data_dirs(None, None, home),
                paths(&["/home/u/.local/share", "/usr/local/share", "/usr/share"])
            );
            // Both set: exactly those, in order, the user's first.
            assert_eq!(
                data_dirs(os("/data/me"), os("/opt/share:/usr/share"), home),
                paths(&["/data/me", "/opt/share", "/usr/share"])
            );
            // Empty, relative or blank entries are ignored; a variable left with none falls back.
            assert_eq!(
                data_dirs(os(""), os(""), home),
                paths(&["/home/u/.local/share", "/usr/local/share", "/usr/share"])
            );
            assert_eq!(
                data_dirs(os("rel/share"), os("rel:/x/share::"), home),
                paths(&["/home/u/.local/share", "/x/share"])
            );
            assert_eq!(
                data_dirs(None, os("only/relative"), None),
                paths(&["/usr/local/share", "/usr/share"])
            );
        }

        #[test]
        fn desktop_id_installed_looks_for_pm_desktop_in_each_applications_folder() {
            let (a, b) = (tempfile::tempdir().unwrap(), tempfile::tempdir().unwrap());
            let dirs = [a.path().to_owned(), b.path().to_owned()];
            assert!(!desktop_id_installed(&dirs), "nothing installed");
            assert!(!desktop_id_installed(&[]));
            std::fs::create_dir_all(b.path().join("applications")).unwrap();
            // Another app's file, a differently-cased one, a folder by the name: none of them.
            std::fs::write(b.path().join("applications/Other.desktop"), "").unwrap();
            std::fs::write(b.path().join("applications/pm.desktop"), "").unwrap();
            std::fs::create_dir_all(a.path().join("applications/PM.desktop")).unwrap();
            assert!(!desktop_id_installed(&dirs));
            std::fs::write(
                b.path().join("applications/PM.desktop"),
                "[Desktop Entry]\n",
            )
            .unwrap();
            assert!(desktop_id_installed(&dirs));
            // The file directly in the data folder isn't where desktop files live.
            let c = tempfile::tempdir().unwrap();
            std::fs::write(c.path().join("PM.desktop"), "").unwrap();
            assert!(!desktop_id_installed(&[c.path().to_owned()]));
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn systems_without_a_reader_answer_not_available_yet() {
        // What macOS and Windows answer until PR 4 (the stub `read` there is exactly this).
        assert!(matches!(not_yet(), Err(LocationFault::Unavailable)));
    }

    #[test]
    fn faults_cross_as_their_snake_case_names() {
        for (fault, word) in [
            (LocationFault::Off, "off"),
            (LocationFault::Denied, "denied"),
            (LocationFault::Unavailable, "unavailable"),
            (LocationFault::NotInstalled, "not_installed"),
            (LocationFault::Timeout, "timeout"),
            (LocationFault::NoFix, "no_fix"),
        ] {
            assert_eq!(serde_json::to_value(fault).unwrap(), word);
        }
    }
}
