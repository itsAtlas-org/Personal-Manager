// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

//! The app lock on Linux, through **polkit**: the service behind the window in which KDE, GNOME and the
//! others ask for a password before a system setting changes. PM asks it one question, "is this the person
//! who is signed in?", and gets yes or no. PM never sees a password, a fingerprint or a face.
//!
//! What the person can answer with is the system's own choice (PAM): the password always, a finger where
//! fprintd is part of it (Fedora's `with-fingerprint`), a face where Howdy is.
//!
//! polkit only asks questions it knows, from a file in a system folder ([`POLICY`]). The rpm and the deb
//! bring it; for an AppImage or a development build [`set_up`] puts it there, with an administrator's
//! password. Until then [`why_not`] says so and the lock can't be turned on.
//!
//! Every call to the bus has its own deadline, so a service that hangs can't hold PM up. All of it blocks:
//! call it from a blocking thread.

use std::collections::HashMap;
use std::io::Write;
use std::path::{Path, PathBuf};
use std::process::{Command, Stdio};
use std::sync::atomic::{AtomicU32, Ordering};
use std::time::{Duration, Instant};

use zbus::proxy::CacheProperties;
use zbus::zvariant::{OwnedObjectPath, Value};
use zbus::{Connection, Proxy};

use super::{Fingerprint, Methods, Reason, WhyNot};
use crate::error::{Error, Result};
use crate::location::os_location::geoclue::bounded;

/// PM's questions, as polkit reads them. The same file goes into the rpm and the deb
/// (`tauri.linux.conf.json`).
const POLICY: &str = include_str!("../../linux/org.itsatlas.pm.policy");
const POLICY_NAME: &str = "org.itsatlas.pm.policy";

/// Where [`set_up`] puts it: the one folder every polkit reads.
const POLICY_HOME: &str = "/usr/share/polkit-1/actions";

/// Where polkit may have it from. The first four are polkit's own since 125, the last is NixOS'.
const POLICY_FOLDERS: [&str; 5] = [
    POLICY_HOME,
    "/etc/polkit-1/actions",
    "/run/polkit-1/actions",
    "/usr/local/share/polkit-1/actions",
    "/run/current-system/sw/share/polkit-1/actions",
];

/// A question that needs no person: polkit answers at once, unless it hangs.
const QUICK: Duration = Duration::from_secs(3);

/// How long the window may stand there. Then PM takes it away, and the lock screen offers to try again.
const ANSWER_WAIT: Duration = Duration::from_secs(if cfg!(test) { 8 } else { 180 });

/// PM can start with the desktop, before the part of it that asks for passwords has. For so long PM goes on
/// trying before it says that nobody can ask.
const DESKTOP_WAIT: Duration = Duration::from_secs(10);
const DESKTOP_EVERY: Duration = Duration::from_millis(500);

/// polkitd sees a new file by itself, a moment after it is there.
const NOTICE_WAIT: Duration = Duration::from_secs(5);

impl Reason {
    fn action(self) -> &'static str {
        match self {
            // One question for both. PM's own window says what it is about, and a question of its own would be
            // unknown to every system whose file is from before it.
            Reason::Unlock | Reason::Allow(_) => "org.itsatlas.pm.unlock",
            Reason::RemoveData => "org.itsatlas.pm.remove-data",
        }
    }
}

/// polkit's reply, `(bba{ss})`: may they, would asking the person help, and details PM doesn't need.
type Reply = (bool, bool, HashMap<String, String>);

/// Whether the lock would ask somebody, or why it wouldn't.
pub fn why_not() -> Option<WhyNot> {
    // Without a call to the bus, because a mod's every call asks this while the lock is on and can't work.
    if !POLICY_FOLDERS
        .iter()
        .any(|folder| Path::new(folder).join(POLICY_NAME).exists())
    {
        return Some(WhyNot::NeedsSetup);
    }
    let asked = async_io::block_on(async {
        let conn = bounded(QUICK, Connection::system()).await?;
        check(&conn, Reason::Unlock, None, QUICK).await
    });
    match asked {
        Ok(reply) => no_question(&reply),
        Err(e) => {
            let why = failed(&e);
            eprintln!("app lock: polkit didn't answer ({e}); taken as {why:?}");
            Some(why)
        }
    }
}

pub fn available() -> bool {
    why_not().is_none()
}

/// Have the desktop ask. `Ok(true)` only when the person showed that it's them, `Ok(false)` when they closed
/// the window, got it wrong or left it standing. `Err` when nobody could be asked, for which the lock screen
/// has a way out.
pub fn verify(_window_handle: isize, reason: Reason) -> Result<bool> {
    async_io::block_on(ask(reason))
}

async fn ask(reason: Reason) -> Result<bool> {
    let conn = bounded(QUICK, Connection::system())
        .await
        .map_err(no_answer)?;
    let give_up = Instant::now() + DESKTOP_WAIT;
    loop {
        let id = question_id();
        match check(&conn, reason, Some(&id), ANSWER_WAIT).await {
            Ok(reply) => match answer(&reply) {
                Answer::Yes => return Ok(true),
                Answer::No => return Ok(false),
                Answer::NobodyAsked if Instant::now() < give_up => {
                    async_io::Timer::after(DESKTOP_EVERY).await;
                }
                Answer::NobodyAsked => {
                    return Err(Error::Other(
                        "Your desktop has no window to ask for your password in (a polkit \
                         authentication agent)."
                            .into(),
                    ))
                }
            },
            Err(e) if timed_out(&e) => {
                // Best effort: the window would go on standing there for a question nobody waits for.
                if let Ok(authority) = authority(&conn).await {
                    let _ = bounded(
                        QUICK,
                        authority.call_method("CancelCheckAuthorization", &(id.as_str(),)),
                    )
                    .await;
                }
                return Ok(false);
            }
            Err(e) => return Err(no_answer(e)),
        }
    }
}

/// Put PM's questions where polkit reads them, as root: `pkexec` has the desktop ask for an administrator's
/// password and shows them the command. `Ok(false)` when they said no.
pub fn set_up() -> Result<bool> {
    let to = format!("{POLICY_HOME}/{POLICY_NAME}");
    let mut child = Command::new("pkexec")
        .args([
            "--disable-internal-agent",
            "/usr/bin/install",
            "-D",
            "-m",
            "0644",
        ])
        // Through a pipe, not from a file of the person's, which anything of theirs could swap meanwhile.
        .args(["/dev/stdin", &to])
        .stdin(Stdio::piped())
        .stdout(Stdio::null())
        .stderr(Stdio::piped())
        .spawn()
        .map_err(|e| {
            Error::Other(format!(
                "PM couldn't start pkexec, which it needs to set up the app lock: {e}"
            ))
        })?;
    if let Some(mut stdin) = child.stdin.take() {
        // A pkexec that was refused has closed its end: what it says then is the answer.
        let _ = stdin.write_all(POLICY.as_bytes());
    }
    let done = child.wait_with_output()?;
    match done.status.code() {
        Some(0) => {}
        code => {
            let said = String::from_utf8_lossy(&done.stderr);
            // pkexec's own: 126 is a window that was closed, and a wrong password has only these words.
            if code == Some(126) || said.contains("Not authorized") {
                return Ok(false);
            }
            return Err(Error::Other(format!(
                "PM couldn't set up the app lock: {}",
                said.trim()
            )));
        }
    }
    let give_up = Instant::now() + NOTICE_WAIT;
    while why_not() == Some(WhyNot::NeedsSetup) {
        if Instant::now() >= give_up {
            return Err(Error::Other(
                "The app lock is set up, but your system hasn't noticed it yet. Restart the computer \
                 and look here again."
                    .into(),
            ));
        }
        std::thread::sleep(Duration::from_millis(250));
    }
    Ok(true)
}

/// What the system would take besides the password.
pub fn methods() -> Option<Methods> {
    let used = asks_with(&|path| std::fs::read_to_string(path).ok());
    Some(Methods {
        fingerprint: async_io::block_on(fingers()).map_or(Fingerprint::NoReader, |enrolled| {
            fingerprint(enrolled, used.finger)
        }),
        face: used.face,
    })
}

/// Whether this person has a finger enrolled, or `None` without a reader (or without fprintd).
async fn fingers() -> Option<bool> {
    const SERVICE: &str = "net.reactivated.Fprint";
    let conn = bounded(QUICK, Connection::system()).await.ok()?;
    let manager = proxy(
        &conn,
        SERVICE,
        "/net/reactivated/Fprint/Manager",
        "net.reactivated.Fprint.Manager",
    )
    .await
    .ok()?;
    let readers: Vec<OwnedObjectPath> =
        bounded(QUICK, manager.call("GetDevices", &())).await.ok()?;
    if readers.is_empty() {
        return None;
    }
    for path in &readers {
        let Ok(reader) = proxy(
            &conn,
            SERVICE,
            path.as_str(),
            "net.reactivated.Fprint.Device",
        )
        .await
        else {
            continue;
        };
        // An empty name is the person who asks. "None" comes as an error.
        let fingers: zbus::Result<Vec<String>> =
            bounded(QUICK, reader.call("ListEnrolledFingers", &("",))).await;
        if fingers.is_ok_and(|fingers| !fingers.is_empty()) {
            return Some(true);
        }
    }
    Some(false)
}

/// polkit's `CheckAuthorization` for this very connection, so for PM. With `question`, an id to call it off
/// by, polkit may ask the person; without one it only says whether it would.
async fn check(
    conn: &Connection,
    reason: Reason,
    question: Option<&str>,
    limit: Duration,
) -> zbus::Result<Reply> {
    const MAY_ASK: u32 = 1;
    let name = conn.unique_name().map_or("", |name| name.as_str());
    let us = (
        "system-bus-name",
        HashMap::from([("name", Value::from(name))]),
    );
    let flags = if question.is_some() { MAY_ASK } else { 0 };
    // polkit refuses details from anybody but root, so the message can only be the file's.
    let details: HashMap<&str, &str> = HashMap::new();
    let authority = authority(conn).await?;
    bounded(
        limit,
        authority.call(
            "CheckAuthorization",
            &(us, reason.action(), details, flags, question.unwrap_or("")),
        ),
    )
    .await
}

async fn authority(conn: &Connection) -> zbus::Result<Proxy<'_>> {
    proxy(
        conn,
        "org.freedesktop.PolicyKit1",
        "/org/freedesktop/PolicyKit1/Authority",
        "org.freedesktop.PolicyKit1.Authority",
    )
    .await
}

async fn proxy<'a>(
    conn: &Connection,
    service: &'a str,
    path: &'a str,
    interface: &'a str,
) -> zbus::Result<Proxy<'a>> {
    zbus::proxy::Builder::<Proxy<'a>>::new(conn)
        .destination(service)?
        .path(path)?
        .interface(interface)?
        .cache_properties(CacheProperties::No)
        .build()
        .await
}

fn question_id() -> String {
    static NEXT: AtomicU32 = AtomicU32::new(0);
    format!("pm-{}", NEXT.fetch_add(1, Ordering::Relaxed))
}

fn timed_out(e: &zbus::Error) -> bool {
    matches!(e, zbus::Error::InputOutput(io) if io.kind() == std::io::ErrorKind::TimedOut)
}

fn no_answer(e: zbus::Error) -> Error {
    Error::Other(format!(
        "Your system's service for checking who you are (polkit) didn't answer: {e}"
    ))
}

// ---- The pure parts -------------------------------------------------------------------------

/// What polkit says without asking anybody. Only "it depends on the person" makes a lock.
fn no_question((yes, would_ask, _): &Reply) -> Option<WhyNot> {
    match (yes, would_ask) {
        (true, _) => Some(WhyNot::AlwaysYes),
        (false, true) => None,
        (false, false) => Some(WhyNot::AlwaysNo),
    }
}

/// Why polkit gave no reply. It has one error name for everything, and says a question it doesn't know by
/// its message only.
fn failed(e: &zbus::Error) -> WhyNot {
    match e {
        zbus::Error::MethodError(_, Some(message), _) if message.contains("is not registered") => {
            WhyNot::NeedsSetup
        }
        _ => WhyNot::NoService,
    }
}

#[derive(Debug, PartialEq, Eq)]
enum Answer {
    Yes,
    No,
    /// "Asking them would help", in reply to a request to ask them: the desktop has nothing to ask with.
    NobodyAsked,
}

fn answer((yes, would_ask, _): &Reply) -> Answer {
    match (yes, would_ask) {
        (true, _) => Answer::Yes,
        (false, true) => Answer::NobodyAsked,
        (false, false) => Answer::No,
    }
}

fn fingerprint(enrolled: bool, used: bool) -> Fingerprint {
    match (enrolled, used) {
        (false, _) => Fingerprint::NoFinger,
        (true, false) => Fingerprint::NotUsed,
        (true, true) => Fingerprint::Ready,
    }
}

/// What PAM has a question of polkit's answered with, besides the password.
#[derive(Clone, Copy, Debug, Default, PartialEq, Eq)]
struct Used {
    finger: bool,
    face: bool,
}

/// Follow polkit's PAM settings (`polkit-1`) through the files they take in.
fn asks_with(read: &dyn Fn(&Path) -> Option<String>) -> Used {
    let mut used = Used::default();
    let mut seen = Vec::new();
    follow("polkit-1", read, &mut seen, &mut used);
    used
}

fn follow(
    service: &str,
    read: &dyn Fn(&Path) -> Option<String>,
    seen: &mut Vec<String>,
    used: &mut Used,
) {
    if seen.iter().any(|before| before == service) {
        return;
    }
    seen.push(service.to_owned());
    // PAM's own order: the administrator's file hides the distribution's.
    let Some(text) = ["/etc/pam.d", "/usr/etc/pam.d", "/usr/lib/pam.d"]
        .iter()
        .find_map(|folder| read(&PathBuf::from(folder).join(service)))
    else {
        return;
    };
    for line in text.lines() {
        let line = line.split('#').next().unwrap_or_default();
        let mut words = line.split_whitespace();
        match words.next() {
            Some("@include") => {
                if let Some(other) = words.next() {
                    follow(other, read, seen, used);
                }
            }
            // A "-" in front: no complaint when the module isn't installed.
            Some("auth" | "-auth") => match words.next() {
                Some("include" | "substack") => {
                    if let Some(other) = words.next() {
                        follow(other, read, seen, used);
                    }
                }
                Some(_) => {
                    let rest = line.to_ascii_lowercase();
                    used.finger |= rest.contains("pam_fprintd");
                    // Howdy 2 is `pam_python.so …/howdy/pam.py`, Howdy 3 `pam_howdy.so`.
                    used.face |= rest.contains("howdy");
                }
                None => {}
            },
            _ => {}
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn reply(yes: bool, would_ask: bool) -> Reply {
        (yes, would_ask, HashMap::new())
    }

    #[test]
    fn only_a_question_for_the_person_makes_a_lock() {
        assert_eq!(no_question(&reply(false, true)), None);
        // A rule that lets everybody through, or nobody: a lock nobody has to open, or nobody can.
        assert_eq!(no_question(&reply(true, false)), Some(WhyNot::AlwaysYes));
        assert_eq!(no_question(&reply(false, false)), Some(WhyNot::AlwaysNo));
    }

    /// The replies of polkit 124, asked with an agent there and without.
    #[test]
    fn a_no_and_nobody_to_ask_are_told_apart() {
        assert_eq!(answer(&reply(true, false)), Answer::Yes);
        assert_eq!(answer(&reply(false, false)), Answer::No);
        assert_eq!(answer(&reply(false, true)), Answer::NobodyAsked);
    }

    /// The file has both questions, each has the person themselves prove it every time ("auth_self", never
    /// the "_keep" that lets the next one through), and the packages put it where polkit looks.
    #[test]
    fn the_policy_asks_the_person_themselves_every_time() {
        for reason in [Reason::Unlock, Reason::RemoveData] {
            assert!(POLICY.contains(&format!("<action id=\"{}\">", reason.action())));
        }
        assert_eq!(POLICY.matches("<action id=").count(), 2);
        for who in ["allow_any", "allow_inactive", "allow_active"] {
            assert_eq!(
                POLICY.matches(&format!("<{who}>auth_self</{who}>")).count(),
                2,
                "{who}"
            );
        }
        let conf: serde_json::Value =
            serde_json::from_str(include_str!("../../tauri.linux.conf.json")).unwrap();
        for package in ["rpm", "deb"] {
            assert_eq!(
                conf["bundle"]["linux"][package]["files"][format!("{POLICY_HOME}/{POLICY_NAME}")],
                format!("linux/{POLICY_NAME}"),
                "{package}"
            );
        }
    }

    fn pam(files: &'static [(&'static str, &'static str)]) -> Used {
        asks_with(&|path| {
            files
                .iter()
                .find(|(name, _)| Path::new(name) == path)
                .map(|(_, text)| (*text).to_owned())
        })
    }

    #[test]
    fn a_finger_is_found_through_fedoras_files() {
        let used = pam(&[
            (
                "/usr/lib/pam.d/polkit-1",
                "#%PAM-1.0\nauth       include      system-auth\naccount    include      system-auth\n",
            ),
            (
                "/etc/pam.d/system-auth",
                "auth        required                                     pam_env.so\n\
                 auth        [success=1 default=ignore]                   pam_succeed_if.so uid >= 1000\n\
                 auth        sufficient                                   pam_fprintd.so\n\
                 auth        sufficient                                   pam_unix.so nullok\n",
            ),
        ]);
        assert_eq!(
            used,
            Used {
                finger: true,
                face: false
            }
        );
    }

    #[test]
    fn a_face_is_found_through_debians_files_and_in_a_file_of_the_persons_own() {
        let face = Used {
            finger: false,
            face: true,
        };
        assert_eq!(
            pam(&[
                ("/usr/lib/pam.d/polkit-1", "@include common-auth\n"),
                (
                    "/etc/pam.d/common-auth",
                    "auth [success=2 default=ignore] pam_python.so /lib/security/howdy/pam.py\n\
                     auth [success=1 default=ignore] pam_unix.so nullok\n",
                ),
            ]),
            face
        );
        assert_eq!(
            pam(&[
                (
                    "/etc/pam.d/polkit-1",
                    "auth sufficient pam_howdy.so\nauth include system-auth\n"
                ),
                (
                    "/usr/lib/pam.d/polkit-1",
                    "auth sufficient pam_fprintd.so\n"
                ),
            ]),
            face
        );
    }

    #[test]
    fn a_comment_another_kind_of_line_and_a_circle_count_for_nothing() {
        assert_eq!(
            pam(&[(
                "/etc/pam.d/polkit-1",
                "# auth sufficient pam_fprintd.so\n\
                     auth required pam_unix.so # not pam_howdy.so\n\
                     password optional pam_fprintd.so\n\
                     auth include polkit-1\nauth\nauth include\nauth substack gone\n"
            ),]),
            Used::default()
        );
        assert_eq!(pam(&[]), Used::default());
    }

    #[test]
    fn a_finger_opens_pm_only_when_it_is_enrolled_and_asked_for() {
        assert_eq!(fingerprint(false, true), Fingerprint::NoFinger);
        assert_eq!(fingerprint(true, false), Fingerprint::NotUsed);
        assert_eq!(fingerprint(true, true), Fingerprint::Ready);
    }

    /// With the real polkit of this computer: `cargo test the_real_polkit -- --ignored --nocapture`. The
    /// window (or `pkttyagent --process <the number it prints>`) asks for the password.
    /// `PM_LOCK_TEST_WAIT` waits so many seconds first, `PM_LOCK_TEST_SET_UP` puts the file there as Settings does.
    #[test]
    #[ignore = "needs polkit, PM's questions in its folder, and a person"]
    fn the_real_polkit() {
        println!("process {}", std::process::id());
        println!("why not: {:?}", why_not());
        println!("methods: {:?}", methods());
        let wait = std::env::var("PM_LOCK_TEST_WAIT").map_or(0, |s| s.parse().unwrap());
        std::thread::sleep(Duration::from_secs(wait));
        if std::env::var_os("PM_LOCK_TEST_SET_UP").is_some() {
            println!("set up: {:?}, then {:?}", set_up(), why_not());
        }
        println!("answer: {:?}", verify(0, Reason::Unlock));
    }
}
