// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

use std::path::{Path, PathBuf};

use tauri::{AppHandle, Manager};

use crate::error::{Error, Result};

/// Read a dev-only env override. Honoured only in debug builds; a release build
/// ignores it, so a poisoned environment can't relocate the store or point the
/// sidecar interpreter at an attacker-chosen script directory.
pub(crate) fn dev_override(var: &str) -> Option<std::ffi::OsString> {
    #[cfg(debug_assertions)]
    {
        std::env::var_os(var)
    }
    #[cfg(not(debug_assertions))]
    {
        let _ = var;
        None
    }
}

/// The env var that points a dev build at another data folder. See [`data_dir`].
const DATA_DIR_VAR: &str = "PM_DATA_DIR";

/// The deliberate override: a dev build with this set to exactly `1` really uses the real folder.
const REAL_DATA_VAR: &str = "PM_DEV_REAL_DATA";

/// An empty `PM_DATA_DIR` is no override at all: [`data_dir`], [`data_dir_overridden`] and the guard
/// all read the variable through this, so they cannot disagree about it.
fn non_empty_override(value: Option<std::ffi::OsString>) -> Option<std::ffi::OsString> {
    value.filter(|v| !v.is_empty())
}

/// The data-folder override a dev build honours: `PM_DATA_DIR`, set and non-empty.
fn data_dir_override() -> Option<std::ffi::OsString> {
    non_empty_override(dev_override(DATA_DIR_VAR))
}

/// The override as absolute text, for a config that starts ANOTHER PM process on the same folder (the
/// `--mcp` shim an AI app starts, which reads the same variable): `None` in a release build, with no
/// override, and for a path that isn't text. Absolute, because that process starts in a folder of
/// the app's choosing, where a relative path would name somewhere else.
pub(crate) fn data_dir_override_text() -> Option<String> {
    override_text(data_dir_override())
}

/// [`data_dir_override_text`]'s rule, pure.
fn override_text(value: Option<std::ffi::OsString>) -> Option<String> {
    let dir = PathBuf::from(value?);
    let dir = std::path::absolute(&dir).unwrap_or(dir);
    dir.to_str().map(str::to_owned)
}

/// The exit code of a refused dev run (non-zero, and not 1 so a script can tell it from a crash).
const REFUSAL_EXIT_CODE: i32 = 2;

/// The one line a dev build prints (to stderr) when it refuses the real data folder.
pub const REAL_DATA_REFUSAL: &str = "PM dev build refused to start: it would open the real data folder the installed app uses. Set PM_DATA_DIR to a copy of that folder, or set PM_DEV_REAL_DATA=1 to really use the real folder.";

/// Whether a dev build may open the real data folder. Pure, so every branch is a unit test.
///
/// `dev_build` is the same compile-time gate as [`dev_override`] (debug builds only): a release
/// build never refuses, whatever the environment says. In a dev build the real folder is refused
/// unless `PM_DATA_DIR` names another one (set and non-empty) or `PM_DEV_REAL_DATA` is exactly
/// `1`. Why: a dev run migrates and writes the store it opens, and the installed app does not know
/// the newer schema, so a stray dev run on the real folder strands the installed app on a frozen
/// copy of the data.
pub fn real_data_refusal(
    dev_build: bool,
    data_dir_env: Option<&std::ffi::OsStr>,
    allow_env: Option<&std::ffi::OsStr>,
) -> Option<&'static str> {
    if !dev_build {
        return None;
    }
    if data_dir_env.is_some_and(|v| !v.is_empty()) {
        return None;
    }
    if allow_env.is_some_and(|v| v == "1") {
        return None;
    }
    Some(REAL_DATA_REFUSAL)
}

/// Startup guard: a dev build with no `PM_DATA_DIR` (and no `PM_DEV_REAL_DATA=1`) prints
/// [`REAL_DATA_REFUSAL`] and exits non-zero. Called first in `run()`, before anything resolves
/// [`data_dir`], so no folder, store, vault or keychain entry is touched. A release build reads
/// no environment here ([`dev_override`] is `None` there) and never exits.
pub fn guard_real_data_folder() {
    let data_dir_env = data_dir_override();
    let allow_env = dev_override(REAL_DATA_VAR);
    if let Some(code) = guard_outcome(
        cfg!(debug_assertions),
        data_dir_env.as_deref(),
        allow_env.as_deref(),
        &mut std::io::stderr(),
    ) {
        std::process::exit(code);
    }
}

/// The guard's whole effect minus the `exit` itself: writes the refusal line to `out` and returns
/// the exit code to use, or writes nothing and returns `None` when the run may go on.
fn guard_outcome(
    dev_build: bool,
    data_dir_env: Option<&std::ffi::OsStr>,
    allow_env: Option<&std::ffi::OsStr>,
    out: &mut impl std::io::Write,
) -> Option<i32> {
    let line = real_data_refusal(dev_build, data_dir_env, allow_env)?;
    let _ = writeln!(out, "{line}");
    Some(REFUSAL_EXIT_CODE)
}

/// The stable directory that holds all of the user's data: the encrypted SQLite
/// store and the Markdown vault. It lives *outside* the app bundle and the repo
/// (spec §7) so updates never wipe it. `PM_DATA_DIR` overrides it in dev builds.
///
/// We resolve the *machine-local* base (`%LOCALAPPDATA%` on Windows,
/// `~/Library/Application Support` on macOS) and join a human-readable
/// `"Personal Manager"` ourselves, rather than using `app_data_dir()`. Two reasons:
/// the data is large and machine-specific (the store + Python venv) and the
/// decryption key PM saves for it stays in this computer's OS keychain (on
/// Windows PM writes a new credential to stay local rather than roam with the
/// user's profile, and leaves one an older PM saved to roam as it was:
/// `secrets/wincred.rs`), so the local base is the correct home; and the
/// friendly name is far easier for the user to find and back up. The folder name is deliberately decoupled from the bundle identifier
/// (`org.itsatlas.pm`) — the identifier stays fixed because the keychain service is
/// keyed to it (`secrets.rs`), so it must never be renamed.
pub fn data_dir(app: &AppHandle) -> Result<PathBuf> {
    let dir = resolve_data_dir(data_dir_override(), || {
        app.path()
            .local_data_dir()
            .map_err(|e| Error::Other(format!("could not resolve local data dir: {e}")))
    })?;
    prepare_data_dir(dir, data_dir_is_purged())
}

/// The data folder's rule, pure: the dev override when there is one (set and non-empty, the same
/// rule as [`data_dir_override`]: an empty `PM_DATA_DIR` is no override), else `"Personal Manager"`
/// inside the machine-local base. [`data_dir`] and the `--mcp` shim (`mcp_shim`, which runs before
/// any app exists and so can't ask Tauri for the base) both go through it, so the folder the shim
/// looks in is the folder PM made. The shim never runs [`guard_real_data_folder`]: it only reads the
/// folder's path, and opens nothing in it.
pub(crate) fn resolve_data_dir<E>(
    dev: Option<std::ffi::OsString>,
    local_base: impl FnOnce() -> std::result::Result<PathBuf, E>,
) -> std::result::Result<PathBuf, E> {
    match non_empty_override(dev) {
        Some(value) => Ok(PathBuf::from(value)),
        None => Ok(local_base()?.join("Personal Manager")),
    }
}

/// Whether `PM_DATA_DIR` points this dev build at another data folder, usually a copy of the real
/// one for a live test. Always false in a release build.
pub fn data_dir_overridden() -> bool {
    data_dir_override().is_some()
}

/// Set once a full "remove PM completely" has taken the data directory away.
///
/// Creating the folder on every [`data_dir`] call is exactly right for the whole life of a normal
/// run — until the run in which the user erases everything. On Windows PM exits into the NSIS
/// uninstaller straight away and never calls this again; on macOS and Linux there is no uninstaller
/// to hand off to, so PM sits on the "done" screen while its background work carries on, and the
/// first poll or Settings read to touch `data_dir` REBUILDS the folder the user was just told was
/// gone. That asymmetry is why it went unnoticed.
static DATA_DIR_PURGED: std::sync::atomic::AtomicBool = std::sync::atomic::AtomicBool::new(false);

/// Stop [`data_dir`] (and, through it, `vault::resolve`) re-creating what a full purge is about to
/// remove. Called BEFORE the removal, so nothing can slip through the gap between the two.
///
/// One-way for the life of the process, deliberately: the only way back is a relaunch, which is
/// what the user is being asked to do anyway. Nothing re-arms it — a wipe that leaves PM running is
/// a wipe after which PM should create nothing.
pub fn mark_data_dir_purged() {
    DATA_DIR_PURGED.store(true, std::sync::atomic::Ordering::Relaxed);
}

/// Whether a full purge has happened in this process.
pub fn data_dir_is_purged() -> bool {
    DATA_DIR_PURGED.load(std::sync::atomic::Ordering::Relaxed)
}

/// Resolve the data dir, creating it and its `vault/` subfolder unless the run has been purged.
///
/// Split out with `purged` passed in so the rule is testable without touching the process-wide
/// latch — a test that set the real one would poison every other test in the binary, since cargo
/// runs them as threads in one process.
///
/// After a purge this still returns the PATH. Callers then fail naturally on the missing folder,
/// which every caller already handles as "the vault isn't there"; returning an error instead would
/// invent a new failure surface on the one screen that is meant to be calm.
fn prepare_data_dir(dir: PathBuf, purged: bool) -> Result<PathBuf> {
    if !purged {
        std::fs::create_dir_all(&dir)?;
        // The Markdown vault (source of truth) lives alongside the index; empty in v1.
        std::fs::create_dir_all(dir.join("vault"))?;
    }
    Ok(dir)
}

/// Where the managed Python venv lives. Regenerable, kept out of the vault so
/// it never gets confused with user data.
pub fn venv_dir(app: &AppHandle) -> Result<PathBuf> {
    Ok(data_dir(app)?.join("runtime").join("venv"))
}

/// The WebView2 (Edge runtime) user-data folder Tauri gives the app on Windows:
/// `%LOCALAPPDATA%\<identifier>` (holding `EBWebView/` — the webview cache + this app's
/// `localStorage`/IndexedDB). It sits OUTSIDE the "Personal Manager" data dir, under the
/// bundle identifier, so a "remove PM completely" flow has to clear it too. The identifier is
/// fixed (`org.itsatlas.pm`; renaming it orphans the keychain — see [`data_dir`]).
///
/// **Right on Windows AND Linux; wrong on macOS.** Tauri forces a webview data directory at
/// `<local data>/<identifier>` for *both* those platforms (its own comment says "windows", its
/// `cfg` says `linux, windows`) and creates it on every launch — and on Linux wry then points
/// WebKitGTK's `base_data_directory` AND `base_cache_directory` at exactly that path, so
/// `~/.local/share/<identifier>` really is this app's `localStorage`, IndexedDB, service workers
/// and cookie jar. macOS is the exception: the `cfg` excludes it, so WKWebView uses its default
/// store under `~/Library/WebKit/<identifier>` and this path is a near-empty vestige. Treating
/// this as "the webview folder" on macOS is what left a Mac's `localStorage` intact through a full
/// wipe — see [`os_app_leftovers`], which resolves the right answer per platform.
pub fn webview_data_dir(app: &AppHandle) -> Result<PathBuf> {
    let base = app
        .path()
        .local_data_dir()
        .map_err(|e| Error::Other(format!("could not resolve local data dir: {e}")))?;
    Ok(base.join(&app.config().identifier))
}

/// Everything macOS writes on PM's behalf OUTSIDE the data dir, keyed by the bundle identifier.
///
/// **Why this list has to exist at all.** [`webview_data_dir`] resolves to
/// `~/Library/Application Support/<identifier>` on macOS — and its doc describes the *Windows*
/// WebView2 layout (`%LOCALAPPDATA%\<identifier>\EBWebView`) as though it were universal. It is not:
/// WKWebView keeps this app's `localStorage` under `~/Library/WebKit/<identifier>/WebsiteData`, and
/// the OS scatters caches, cookies, saved window state and the `NSUserDefaults` plist across four
/// more places. None of them was ever removed, so "Remove PM data" left the dev-mode flag and the
/// last-seen-version marker behind and a reinstall did not look like a fresh install.
///
/// Pure and separated from the [`AppHandle`] so the path shapes — the part that can be wrong, and
/// the part a Windows CI can still check — are unit-tested. Order is stable for the tests; the
/// caller removes best-effort, so a path that does not exist is simply skipped.
pub fn macos_leftovers_in(home: &Path, identifier: &str) -> Vec<PathBuf> {
    let library = home.join("Library");
    vec![
        // PM-owned, and where the (Windows-only) uninstall marker used to be dropped.
        library.join("Application Support").join(identifier),
        // The WKWebView store: localStorage, IndexedDB, service workers. The actual reason a
        // reinstall remembered dev mode.
        library.join("WebKit").join(identifier),
        library.join("Caches").join(identifier),
        library.join("HTTPStorages").join(identifier),
        library
            .join("Preferences")
            .join(format!("{identifier}.plist")),
        library
            .join("Saved Application State")
            .join(format!("{identifier}.savedState")),
        // The cookie jar is a FILE beside the HTTPStorages directory, not inside it, so removing
        // the directory alone leaves it.
        library
            .join("HTTPStorages")
            .join(format!("{identifier}.binarycookies")),
    ]
}

/// Everything Linux writes on PM's behalf outside the data dir: one directory, and it is the
/// important one.
///
/// Tauri forces the webview data directory to `<local data>/<identifier>` on Linux as well as
/// Windows and creates it on every launch, and wry hands that same path to WebKitGTK as both its
/// data and its cache base — so this holds `localStorage`, IndexedDB, service-worker registrations,
/// the DOM cache and the cookie file. Unlike Windows there is no uninstaller to sweep it and no
/// package maintainer script that touches it, so if the wipe skips it nothing ever removes it.
///
/// Kept as a list of one, and pure like its macOS sibling, so both platforms take the same path
/// through [`os_app_leftovers`] and the shapes stay unit-tested from any CI host.
pub fn linux_leftovers_in(local_data: &Path, identifier: &str) -> Vec<PathBuf> {
    vec![local_data.join(identifier)]
}

/// Everything the OS writes on PM's behalf OUTSIDE the data dir, resolved for the running platform.
/// Empty on Windows — there the webview folder is in use while PM runs and cannot be removed by the
/// app itself, so the NSIS uninstaller purges it from outside instead (see [`UNINSTALL_PURGE_MARKER`]).
pub fn os_app_leftovers(app: &AppHandle) -> Vec<PathBuf> {
    let identifier = &app.config().identifier;
    if cfg!(target_os = "macos") {
        return match app.path().home_dir() {
            Ok(home) => macos_leftovers_in(&home, identifier),
            Err(_) => Vec::new(),
        };
    }
    if cfg!(target_os = "linux") {
        return match app.path().local_data_dir() {
            Ok(base) => linux_leftovers_in(&base, identifier),
            Err(_) => Vec::new(),
        };
    }
    Vec::new()
}

/// Filename of the marker a full "remove PM completely" wipe drops in [`webview_data_dir`] so the
/// NSIS uninstaller's post-uninstall hook knows to purge the leftover data + webview folders (a
/// normal uninstall leaves user data for a reinstall). It lives in the webview folder — which the
/// running app can't delete but the uninstaller can, after PM has exited — so it survives the app
/// deleting its own data dir. Cleared on every normal boot ([`clear_stale_uninstall_purge_marker`])
/// so a cancelled uninstall can never purge a later, still-wanted install.
pub const UNINSTALL_PURGE_MARKER: &str = ".pm-uninstall-purge";

/// Path to the full-uninstall purge marker (see [`UNINSTALL_PURGE_MARKER`]).
pub fn uninstall_purge_marker(app: &AppHandle) -> Result<PathBuf> {
    Ok(webview_data_dir(app)?.join(UNINSTALL_PURGE_MARKER))
}

/// Delete a stale full-uninstall purge marker at boot. It's only meant to bridge the seconds
/// between a full wipe and the uninstaller running; if the app is booting normally the user kept
/// (or reinstalled) PM, so any leftover marker must go or a future *ordinary* uninstall would
/// wrongly purge their data. Best-effort — an absent marker or unreadable folder is a no-op.
pub fn clear_stale_uninstall_purge_marker(app: &AppHandle) {
    if let Ok(marker) = uninstall_purge_marker(app) {
        let _ = std::fs::remove_file(marker);
    }
}

#[cfg(test)]
mod purge_latch_tests {
    use super::*;

    #[test]
    fn a_purged_run_resolves_the_data_dir_without_rebuilding_it() {
        // The bug this exists for: after a full erase, PM keeps running on macOS and Linux, and the
        // next caller to ask where the data dir is used to CREATE it — folder and `vault/` both —
        // so the thing the user had just been told was gone reappeared while they read the message.
        let tmp = tempfile::tempdir().unwrap();
        let dir = tmp.path().join("Personal Manager");

        let normal = prepare_data_dir(dir.clone(), false).unwrap();
        assert_eq!(normal, dir);
        assert!(dir.is_dir(), "an ordinary run still prepares the folder");
        assert!(dir.join("vault").is_dir(), "and its vault subfolder");

        std::fs::remove_dir_all(&dir).unwrap();
        let purged = prepare_data_dir(dir.clone(), true).unwrap();
        assert_eq!(
            purged, dir,
            "the PATH is still resolved, so callers fail on the missing folder \
                                 rather than on a new error shape"
        );
        assert!(!dir.exists(), "but nothing is put back");
    }
}

/// Walk up from `start`, returning the `sidecar/` folder of the nearest ancestor that holds a
/// `pm_sidecar.py`. This is the dev fallback: the binary sits under `src-tauri/target/<profile>/`
/// and the repo root above it holds `sidecar/`. Split out of [`sidecar_source_dir`] so the walk
/// is testable without a real executable path or app bundle. **Debug-only (M-5):** a release build
/// never walks `current_exe()` ancestors, so a planted `sidecar/pm_sidecar.py` above the installed
/// binary can't be picked up and run.
#[cfg(debug_assertions)]
fn find_sidecar_up(start: &Path) -> Option<PathBuf> {
    for ancestor in start.ancestors() {
        let candidate = ancestor.join("sidecar");
        if candidate.join("pm_sidecar.py").exists() {
            return Some(candidate);
        }
    }
    None
}

/// Resolve the directory holding the sidecar script + requirements. Order:
/// `PM_SIDECAR_DIR` (dev override, debug builds only) → the bundled resource dir → (debug builds
/// only) walking up from the executable for the repo's `sidecar/` folder. In a **release** build a
/// missing bundled resource hard-errors rather than walking `current_exe()` ancestors (M-5).
pub fn sidecar_source_dir(app: &AppHandle) -> Result<PathBuf> {
    if let Some(dir) = dev_override("PM_SIDECAR_DIR") {
        return Ok(PathBuf::from(dir));
    }

    if let Ok(resources) = app.path().resource_dir() {
        let candidate = resources.join("sidecar");
        if candidate.join("pm_sidecar.py").exists() {
            return Ok(candidate);
        }
    }

    // Dev only (M-5): the binary sits under src-tauri/target/<profile>/; the repo root above it holds
    // `sidecar/`. Gated to debug builds so a release install with a missing/corrupt bundled resource
    // hard-errors here instead of walking `current_exe()` ancestors — on Windows that walk can reach
    // `C:\`, where Authenticated Users may create folders, letting a planted `C:\sidecar\pm_sidecar.py`
    // run as the user.
    #[cfg(debug_assertions)]
    if let Ok(exe) = std::env::current_exe() {
        if let Some(dir) = find_sidecar_up(&exe) {
            return Ok(dir);
        }
    }

    Err(Error::Other(
        "could not locate the sidecar/ folder (set PM_SIDECAR_DIR)".into(),
    ))
}

#[cfg(test)]
mod tests {
    use super::*;

    /// Drop a `sidecar/pm_sidecar.py` marker directly under `dir`.
    fn touch_marker(dir: &Path) {
        let sc = dir.join("sidecar");
        std::fs::create_dir_all(&sc).unwrap();
        std::fs::write(sc.join("pm_sidecar.py"), b"# marker").unwrap();
    }

    #[test]
    fn walks_up_to_the_sidecar_dir_above_the_exe() {
        let root = tempfile::tempdir().unwrap();
        touch_marker(root.path());
        // A lexical exe path a few levels below the marker — the dirs need not exist, the walk
        // is purely lexical until it probes for the marker file.
        let exe = root.path().join("target").join("debug").join("pm");
        assert_eq!(
            find_sidecar_up(&exe).unwrap(),
            root.path().join("sidecar"),
            "the walk finds the repo-root sidecar/ above the binary"
        );
    }

    #[test]
    fn finds_no_marker_inside_a_clean_subtree() {
        let root = tempfile::tempdir().unwrap();
        let exe = root.path().join("a").join("b").join("pm");
        // The walk is unbounded (it climbs past the temp dir to the filesystem root), so we
        // can't assert `is_none()` without assuming nothing above the temp dir holds a marker.
        // Assert the real invariant instead: with no marker in our own subtree, the walk never
        // surfaces one from inside it.
        if let Some(found) = find_sidecar_up(&exe) {
            assert!(
                !found.starts_with(root.path()),
                "no sidecar/ exists in the clean subtree, but the walk returned {found:?}"
            );
        }
    }

    #[test]
    fn nearest_ancestor_wins_over_a_higher_one() {
        let root = tempfile::tempdir().unwrap();
        let mid = root.path().join("mid");
        std::fs::create_dir_all(&mid).unwrap();
        touch_marker(root.path());
        touch_marker(&mid);
        let exe = mid.join("target").join("debug").join("pm");
        assert_eq!(
            find_sidecar_up(&exe).unwrap(),
            mid.join("sidecar"),
            "the closer sidecar/ shadows the one further up"
        );
    }
}

#[cfg(test)]
mod real_data_guard_tests {
    use super::*;
    use std::ffi::OsStr;

    fn os(s: &str) -> Option<&OsStr> {
        Some(OsStr::new(s))
    }

    #[test]
    fn a_dev_build_with_no_data_dir_and_no_override_is_refused() {
        assert_eq!(real_data_refusal(true, None, None), Some(REAL_DATA_REFUSAL));
    }

    #[test]
    fn an_empty_data_dir_counts_as_unset() {
        assert!(real_data_refusal(true, os(""), None).is_some());
    }

    #[test]
    fn a_dev_build_with_a_data_dir_is_allowed() {
        assert_eq!(real_data_refusal(true, os("/some/copy"), None), None);
    }

    #[test]
    fn the_override_must_be_exactly_one() {
        assert_eq!(real_data_refusal(true, None, os("1")), None);
        for v in ["0", "", "true", "yes", "11", " 1", "1 "] {
            assert!(
                real_data_refusal(true, None, os(v)).is_some(),
                "{v:?} is not the deliberate override"
            );
        }
    }

    #[test]
    fn a_data_dir_wins_over_a_wrong_override() {
        assert_eq!(real_data_refusal(true, os("/some/copy"), os("0")), None);
    }

    #[test]
    fn a_release_build_never_refuses() {
        for data in [None, os(""), os("/some/copy")] {
            for allow in [None, os(""), os("0"), os("1")] {
                assert_eq!(real_data_refusal(false, data, allow), None);
            }
        }
    }

    #[test]
    fn the_guard_is_gated_like_the_override_and_the_message_names_both_ways_out() {
        // The guard reads its environment through `dev_override`, so a release build has nothing
        // to refuse on; the decision itself is the `dev_build` argument above.
        let src = include_str!("paths.rs");
        let guard = src
            .split("pub fn guard_real_data_folder()")
            .nth(1)
            .and_then(|rest| rest.split("\n}\n").next())
            .expect("the guard function exists");
        assert!(guard.contains("cfg!(debug_assertions)"));
        assert!(guard.contains("data_dir_override()"));
        assert!(guard.contains("dev_override(REAL_DATA_VAR)"));
        assert!(!REAL_DATA_REFUSAL.contains('\n'));
        assert!(REAL_DATA_REFUSAL.contains("PM_DATA_DIR"));
        assert!(REAL_DATA_REFUSAL.contains("PM_DEV_REAL_DATA=1"));
    }

    #[test]
    fn the_override_as_text_is_absolute_wherever_the_other_process_starts() {
        // No override (always the case in a release build): nothing to pass on.
        assert_eq!(override_text(None), None);
        // An absolute folder goes through as it is (compared after the same tidying, so a temp
        // folder spelled with a doubled separator can't fail this by its spelling alone).
        let copy = std::env::temp_dir().join("pm-test-copy");
        let tidy = std::path::absolute(&copy).unwrap();
        assert_eq!(
            override_text(Some(copy.clone().into_os_string())).as_deref(),
            tidy.to_str()
        );
        assert!(tidy.ends_with("pm-test-copy"), "{}", tidy.display());
        // A relative one is resolved against where PM runs, because the `--mcp` shim that reads it
        // is started by another app, somewhere else.
        let text = override_text(Some("copies/pm".into())).unwrap();
        let path = Path::new(&text);
        assert!(path.is_absolute(), "{text}");
        assert!(path.ends_with(Path::new("copies").join("pm")), "{text}");
        assert!(path.starts_with(std::env::current_dir().unwrap()), "{text}");
    }

    #[test]
    fn an_empty_data_dir_is_no_override_for_every_reader() {
        use std::ffi::OsString;
        assert_eq!(non_empty_override(Some(OsString::new())), None);
        assert_eq!(non_empty_override(None), None);
        assert_eq!(
            non_empty_override(Some(OsString::from("/some/copy"))),
            Some(OsString::from("/some/copy"))
        );
        // data_dir(), data_dir_overridden() and the guard all go through data_dir_override().
        let src = include_str!("paths.rs");
        let code = src
            .split("mod real_data_guard_tests")
            .next()
            .expect("the file has code");
        assert_eq!(code.matches("dev_override(DATA_DIR_VAR)").count(), 1);
    }

    #[test]
    fn a_refused_run_prints_the_one_line_and_exits_2() {
        let mut out = Vec::new();
        assert_eq!(guard_outcome(true, None, None, &mut out), Some(2));
        assert_eq!(
            String::from_utf8(out).unwrap(),
            format!("{REAL_DATA_REFUSAL}\n")
        );
    }

    #[test]
    fn an_allowed_or_release_run_prints_nothing_and_does_not_exit() {
        for (dev, data, allow) in [
            (true, os("/some/copy"), None),
            (true, None, os("1")),
            (false, None, None),
            (false, os(""), os("0")),
        ] {
            let mut out = Vec::new();
            assert_eq!(guard_outcome(dev, data, allow, &mut out), None);
            assert!(out.is_empty());
        }
    }

    #[test]
    fn run_refuses_before_the_first_data_dir_use() {
        let lib = include_str!("lib.rs");
        let body = lib.split("pub fn run() {").nth(1).expect("run() exists");
        let guard = body
            .find("paths::guard_real_data_folder()")
            .expect("run() calls the guard");
        for later in [
            "data_dir(",
            "tauri::Builder::default()",
            "tauri_plugin_single_instance::init",
            ".setup(",
            "secrets::",
            "vault::",
        ] {
            let at = body.find(later).expect(later);
            assert!(guard < at, "the guard must come before `{later}`");
        }
    }
}
