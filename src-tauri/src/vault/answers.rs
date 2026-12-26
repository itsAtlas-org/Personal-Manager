// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

//! Whether the vault's folder answers at all. It can be on a network drive that has stopped answering, and
//! then whoever looks at it never comes back: a launch that did had no window, and nothing said why. So it
//! is asked once, for a limited time ([`crate::looks`]), before anything else touches it. No answer is a
//! fault of its own, [`VaultFaultCode::NotAnswering`], and for as long as PM has that one it leaves the folder
//! alone ([`refuse_while_silent`]).
//!
//! Only the vault this profile uses now can keep PM from opening it. A change that stopped can have another
//! place, which it came from or was going to. That one is asked too, by whoever puts the change right and only
//! before it looks there ([`super::recover`]), and its silence is no fault.
//!
//! An error is an answer. What it means is for the opening of the vault to say, as ever.

use std::path::{Path, PathBuf};
use std::sync::LazyLock;
use std::time::Duration;

use tauri::AppHandle;

use super::{kept, load_meta, meta_path, migrate, pointer, whole, VaultMeta};
use crate::error::{Error, Result, VaultFault, VaultFaultCode};
use crate::looks::{Looks, GLANCE};
use crate::paths;

/// A disk that sleeps can take ten seconds to wake up, and its vault opens all the same. A launch has nothing
/// in its window until then, so not much longer than that.
pub(crate) const WAIT: Duration = Duration::from_secs(if cfg!(test) { 3 } else { 15 });

/// The looks at vaults' folders that aren't back.
static LOOKS: LazyLock<Looks> = LazyLock::new(Looks::default);

/// The question a launch asks before anything else touches the vault.
pub(crate) fn fault_at_launch(app: &AppHandle) -> Option<VaultFault> {
    let data_dir = paths::data_dir(app).ok()?;
    let fault = fault_of(&data_dir, &LOOKS, WAIT)?;
    eprintln!("vault: its folder gave no answer, so this launch leaves it alone");
    Some(fault)
}

/// Why this profile's vault can't be put right or opened now, if that is because its folder gives no answer
/// within `limit`.
pub(crate) fn fault_of(data_dir: &Path, looks: &Looks, limit: Duration) -> Option<VaultFault> {
    let root = root_elsewhere(data_dir)?;
    if answers(&root, looks, limit) {
        return None;
    }
    Some(match unfinished(data_dir, &root) {
        Some(change) => no_answer_in_a_change(&root, change),
        None => no_answer(&root),
    })
}

/// Where this profile's vault is, if that is outside PM's own folder. That one isn't asked: without it there
/// is nothing to start. A pointer that can't be read is a story of its own, which is told when the vault is
/// opened.
pub(crate) fn root_elsewhere(data_dir: &Path) -> Option<PathBuf> {
    let root = pointer::load(data_dir).ok()??.vault_root;
    (!root.starts_with(data_dir)).then_some(root)
}

/// A change to the vault that hasn't been put right yet.
#[derive(Clone, Copy)]
enum Unfinished {
    /// The page has a way out for it that keeps the copy ([`kept::is_waiting`]), and says what that means.
    WithACopy,
    /// Any other, a move above all. Going to another vault ends it ([`migrate::forget_a_move`]).
    Other,
}

/// The one that stopped in the vault at `root`. One that was made elsewhere has changed nothing here, and nor
/// has a move that was done and brought the vault here.
fn unfinished(data_dir: &Path, root: &Path) -> Option<Unfinished> {
    let journal = migrate::read_journal(data_dir);
    if matches!(&journal, Ok(Some(journal)) if journal.from_root != root) {
        return None;
    }
    if kept::is_waiting(data_dir) {
        return Some(Unfinished::WithACopy);
    }
    matches!(journal, Ok(Some(_))).then_some(Unfinished::Other)
}

/// The same question about the folder of a vault somebody asks PM to open. They get a look of their own: one
/// that hangs since the drive went away says nothing about the drive that is there now.
pub(crate) fn ask(root: &Path) -> Result<()> {
    match gives_one(root) {
        true => Ok(()),
        false => Err(Error::Vault(no_answer(root))),
    }
}

/// [`ask`], for whoever has words of their own for it.
pub(crate) fn gives_one(root: &Path) -> bool {
    answers(root, &Looks::default(), WAIT)
}

/// The same for a launch, about a place that the vault it opens doesn't need: there is no window yet. What can't
/// be settled without that place is asked again from the window, or at the next launch.
pub(super) fn gives_one_at_once(root: &Path) -> bool {
    answers(root, &Looks::default(), GLANCE)
}

/// Reads, changes nothing, and is done after that: it may come back when nobody waits for it any more.
fn answers(root: &Path, looks: &Looks, limit: Duration) -> bool {
    let at = root.to_path_buf();
    let look = move || {
        let _ = std::fs::metadata(&at);
        let _ = std::fs::read_dir(&at).map(|mut entries| entries.next().is_some());
        let _ = std::fs::read(meta_path(&at));
    };
    looks.at(root, limit, look).is_some()
}

fn no_answer(root: &Path) -> VaultFault {
    let path = root.display().to_string();
    VaultFault {
        code: VaultFaultCode::NotAnswering,
        op: "open the vault".into(),
        message: format!(
            "PM asked for the vault's folder, {path}, and got no answer. The drive may be asleep, or the \
             network may be away. Nothing in the vault was changed."
        ),
        path: Some(path),
    }
}

/// Something of the vault has been changed then, so [`no_answer`] would hide it.
fn no_answer_in_a_change(root: &Path, change: Unfinished) -> VaultFault {
    let path = root.display();
    let leaving = match change {
        Unfinished::WithACopy => "",
        Unfinished::Other => " If you go to another vault now, PM stops trying to.",
    };
    VaultFault {
        message: format!(
            "PM was in the middle of changing your vault when it stopped, and now {path} gives no answer. \
             The drive may be asleep, or the network may be away. PM will put the vault right once the \
             drive answers, so it's best to wait for that.{leaving}"
        ),
        ..no_answer(root)
    }
}

/// [`load_meta`] for whoever can do without, or `None` if the folder doesn't answer.
pub(crate) fn meta_at_a_glance(root: &Path) -> Option<Result<Option<VaultMeta>>> {
    let at = root.to_path_buf();
    LOOKS.at(root, GLANCE, move || load_meta(&at))
}

/// The same for whoever has to know, and can wait for it.
pub(crate) fn meta_in_time(root: &Path) -> Option<Result<Option<VaultMeta>>> {
    let at = root.to_path_buf();
    Looks::default().at(root, WAIT, move || load_meta(&at))
}

/// Whether the vault `id` is at `root` with its store, for certain and at a glance.
pub(super) fn surely_has(root: &Path, id: &str) -> bool {
    let (at, id) = (root.to_path_buf(), id.to_owned());
    let look = move || {
        matches!(load_meta(&at), Ok(Some(meta)) if meta.vault_id == id) && whole::has_store(&at)
    };
    LOOKS.at(root, GLANCE, look) == Some(true)
}

pub(crate) fn is_silent(fault: Option<&VaultFault>) -> bool {
    fault.is_some_and(|fault| fault.code == VaultFaultCode::NotAnswering)
}

/// While PM knows that the vault's folder doesn't answer, whoever wants it is told so at once. Try again
/// asks the folder, and stepping back to another vault leaves it.
pub(super) fn refuse_while_silent(fault: Option<VaultFault>) -> Result<()> {
    match fault {
        Some(fault) if is_silent(Some(&fault)) => Err(Error::Vault(fault)),
        _ => Ok(()),
    }
}

/// A folder on a drive that has stopped answering, for real: opening a FIFO to read it waits until somebody
/// writes to it.
#[cfg(all(test, unix))]
pub(crate) mod dead_drive {
    use std::path::Path;

    pub(crate) fn at(root: &Path) {
        std::fs::create_dir_all(root).unwrap();
        hangs(&super::meta_path(root));
    }

    /// Whoever reads this file waits for ever.
    pub(crate) fn hangs(file: &Path) {
        use std::os::unix::ffi::OsStrExt;
        let fifo = std::ffi::CString::new(file.as_os_str().as_bytes()).unwrap();
        // SAFETY: a C string that lives until the call is over.
        assert_eq!(unsafe { libc::mkfifo(fifo.as_ptr(), 0o600) }, 0);
    }

    /// The drive is back: there is a file in its place, and whoever hangs there gets an answer. The FIFO is
    /// opened to read as well, or this would wait for somebody who hangs.
    pub(crate) fn wakes(root: &Path) {
        use std::io::Write;
        let gone = root.with_extension("gone");
        std::fs::rename(super::meta_path(root), &gone).unwrap();
        std::fs::write(super::meta_path(root), "{}").unwrap();
        let mut open = std::fs::File::options();
        let mut fifo = open.read(true).write(true).open(gone).unwrap();
        fifo.write_all(b"{}").unwrap();
    }

    /// What `look` finds, or a failure where it would wait for ever.
    pub(crate) fn in_time<T: Send + 'static>(look: impl FnOnce() -> T + Send + 'static) -> T {
        let (tell, told) = std::sync::mpsc::channel();
        std::thread::spawn(move || tell.send(look()));
        told.recv_timeout(std::time::Duration::from_secs(20))
            .expect("it hangs")
    }
}

#[cfg(test)]
mod tests {
    use super::super::pointer::VaultPointer;
    use super::*;
    #[cfg(unix)]
    use std::time::Instant;

    const SOON: Duration = Duration::from_millis(300);
    /// For what has to come, on a machine that is busy.
    const AMPLE: Duration = Duration::from_secs(60);

    fn behind(data_dir: &Path, root: &Path, looks: &Looks, limit: Duration) -> Option<VaultFault> {
        pointer::store(data_dir, &VaultPointer::new(root.to_path_buf())).unwrap();
        fault_of(data_dir, looks, limit)
    }

    /// A change to the vault at `from` that stopped. With `to` it was a move, else its copy is still there.
    #[cfg(unix)]
    fn stopped(data_dir: &Path, from: &Path, to: Option<&Path>) {
        use super::super::migrate::{backup_dir, write_journal, MigrationJournal, MigrationStage};
        let backup = to.is_none().then(|| backup_dir(data_dir));
        if let Some(backup) = &backup {
            std::fs::create_dir_all(backup).unwrap();
        }
        let journal = MigrationJournal {
            stage: match to {
                Some(_) => MigrationStage::Relocating,
                None => MigrationStage::Markdown,
            },
            started_at: String::new(),
            from_root: from.to_path_buf(),
            backup_dir: backup,
            target_location: to.map(Path::to_path_buf),
            instance: None,
            about: None,
        };
        write_journal(data_dir, &journal).unwrap();
    }

    #[test]
    fn a_folder_that_answers_is_no_fault_whatever_it_answers() {
        let dir = tempfile::tempdir().unwrap();
        let (data, vault) = (dir.path().join("data"), dir.path().join("vault"));
        let ask = |root: &Path| behind(&data, root, &Looks::default(), AMPLE);
        // Not there, there without a vault, and with one: each is for the opening of the vault to judge.
        assert_eq!(ask(&vault), None);
        assert!(!vault.exists(), "asking makes nothing");
        std::fs::create_dir(&vault).unwrap();
        assert_eq!(ask(&vault), None);
        std::fs::write(meta_path(&vault), "{}").unwrap();
        assert_eq!(ask(&vault), None);
        assert_eq!(std::fs::read_dir(&vault).unwrap().count(), 1);
    }

    #[cfg(unix)]
    #[test]
    fn a_folder_that_never_answers_is_said_to_and_its_late_answer_changes_nothing() {
        let dir = tempfile::tempdir().unwrap();
        let (data, vault) = (dir.path().join("data"), dir.path().join("vault"));
        dead_drive::at(&vault);
        let looks = Looks::default();
        let began = Instant::now();
        let fault = behind(&data, &vault, &looks, SOON).unwrap();
        assert!(began.elapsed() >= SOON);
        assert_eq!(fault.code, VaultFaultCode::NotAnswering);
        let place = vault.display().to_string();
        assert_eq!(fault.path.as_deref(), Some(place.as_str()));
        assert!(fault.message.contains(&place));
        assert!(fault.message.contains("Nothing in the vault was changed."));

        dead_drive::wakes(&vault);
        // The thread that stayed behind is done, so the folder can be asked again.
        while behind(&data, &vault, &looks, SOON).is_some() {
            assert!(began.elapsed() < AMPLE);
            std::thread::sleep(Duration::from_millis(5));
        }
        assert_eq!(std::fs::read_dir(&vault).unwrap().count(), 1);
        assert_eq!(std::fs::read(meta_path(&vault)).unwrap(), b"{}");
        let pointer = std::fs::read_dir(&data).unwrap();
        assert_eq!(pointer.count(), 1);
    }

    /// The vault this profile uses is somewhere that answers. That the other place of a change doesn't isn't
    /// its fault, and isn't spoken of when both are silent.
    #[cfg(unix)]
    #[test]
    fn the_other_place_of_a_stopped_change_is_no_fault() {
        let dir = tempfile::tempdir().unwrap();
        let place = |name: &str| dir.path().join(name);
        let (data, silent, there) = (place("data"), place("silent"), place("there"));
        dead_drive::at(&silent);
        std::fs::create_dir(&there).unwrap();
        for (from, to) in [(&silent, &there), (&there, &silent), (&data, &silent)] {
            stopped(&data, from, Some(to));
            // The vault is in PM's own folder, or at the end that answers.
            pointer::clear(&data).unwrap();
            assert_eq!(fault_of(&data, &Looks::default(), SOON), None);
            assert_eq!(behind(&data, &there, &Looks::default(), SOON), None);
        }
        // A move that was done has changed nothing where the vault is now, and nor has a change elsewhere.
        for to in [Some(&*silent), None] {
            stopped(&data, &there, to);
            let fault = behind(&data, &silent, &Looks::default(), SOON).unwrap();
            assert_eq!(fault, no_answer(&silent));
        }
    }

    #[cfg(unix)]
    #[test]
    fn a_change_that_stopped_is_said() {
        let dir = tempfile::tempdir().unwrap();
        let (data, vault) = (dir.path().join("data"), dir.path().join("vault"));
        dead_drive::at(&vault);
        let words = |to: Option<&Path>| {
            stopped(&data, &vault, to);
            let fault = behind(&data, &vault, &Looks::default(), SOON).unwrap();
            assert!(!fault.message.contains("Nothing in the vault was changed"));
            assert!(fault.message.contains("in the middle of changing"));
            assert!(fault.message.contains(&vault.display().to_string()));
            assert!(fault.message.contains("best to wait"));
            fault.message
        };
        // The page says what leaving means beside its way out of this one, and has none for a move.
        let move_home = data.join("home");
        assert!(words(Some(&move_home)).contains("PM stops trying"));
        assert!(!words(None).contains("PM stops trying"));
    }

    /// A disk that was asleep.
    #[cfg(unix)]
    #[test]
    fn a_slow_answer_is_an_answer() {
        let dir = tempfile::tempdir().unwrap();
        let (data, vault) = (dir.path().join("data"), dir.path().join("vault"));
        dead_drive::at(&vault);
        std::thread::scope(|threads| {
            let began = Instant::now();
            threads.spawn(|| {
                std::thread::sleep(SOON);
                dead_drive::wakes(&vault);
            });
            assert_eq!(behind(&data, &vault, &Looks::default(), AMPLE), None);
            assert!(began.elapsed() >= SOON);
        });
    }

    #[cfg(unix)]
    #[test]
    fn pms_own_folder_is_not_asked() {
        let dir = tempfile::tempdir().unwrap();
        let restored = dir.path().join("restored-vaults").join("restore-1");
        dead_drive::at(&restored);
        assert_eq!(behind(dir.path(), &restored, &Looks::default(), SOON), None);
    }

    #[test]
    fn only_a_folder_that_is_silent_is_left_alone() {
        let silent = no_answer(Path::new("a drive"));
        let gone = VaultFault {
            code: VaultFaultCode::NotFound,
            ..silent.clone()
        };
        assert!(refuse_while_silent(None).is_ok());
        assert!(refuse_while_silent(Some(gone)).is_ok());
        assert!(matches!(
            refuse_while_silent(Some(silent.clone())),
            Err(Error::Vault(fault)) if fault == silent
        ));
    }

    /// By its text, because it needs the app: whoever resolves the vault's place makes its folders.
    #[test]
    fn nobody_resolves_a_vault_that_is_silent() {
        let source = include_str!("mod.rs");
        let body = &source[source.find("pub fn resolve(app").unwrap()..];
        assert!(
            body.find("answers::refuse_while_silent(").unwrap()
                < body.find("make_folders(").unwrap()
        );
    }
}
