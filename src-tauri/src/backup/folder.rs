// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

//! Backups in a folder the person chose, on this computer or on a drive they connect. It is theirs and holds
//! whatever else they keep there, so this is the only file that writes or deletes anything in it, by these
//! rules:
//!
//! - **An archive appears whole or not at all.** It is copied beside its place as `<name>.part`, flushed,
//!   measured, and only then given its name, which never takes the place of anything ([`put`]). A stop, an
//!   error or a full disk takes the `.part` away; one that a crash left goes before the next is written.
//! - **Only what is surely this vault's own is deleted** ([`trim`]): a plain file whose whole name is one PM
//!   gives an archive of this vault ([`naming::own_stamp`]), that begins as an archive does, and isn't from a
//!   moment still to come. Deleted is gone: a drive's trash would keep the space.
//! - **The folder itself is never made.** One that isn't there can be where a drive appears.
//! - **It is known by more than its path** ([`Place`]): that can be there without the drive, or with another
//!   drive in it. So PM leaves a small file of its own there ([`MARK`]), and does nothing in a folder that
//!   doesn't have it. PM never deletes one that has an id: another computer or vault may go by it, and
//!   nothing in the folder says so.
//! - **Nobody waits for it for ever.** It can be on a network that doesn't answer any more. A look goes
//!   through [`LOOKS`], and whatever takes longer is watched ([`attended`]). Hold no lock for either.
//!
//! Which folder it is stands in `folder_choice`. Its path is for the person and never for a log
//! ([`Failed::for_the_log`]).

use std::collections::HashMap;
use std::fs::{self, File};
use std::io::{self, Read, Write};
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicBool, AtomicU64, Ordering};
use std::sync::{Arc, LazyLock, Mutex, MutexGuard, PoisonError};
use std::time::{Duration, Instant};

use chrono::{DateTime, Utc};

use super::missed::Why;
use super::naming::{self, BackupEntry};
use super::strip::{figures, Job};
use super::{format, RetentionOutcome};
use crate::blocking::spawn_blocking_result;
use crate::error::Error;
use crate::looks::{Looks, PATIENT};
use crate::map_data::patiently;
use crate::pathguard::within_root;
use crate::vault::copy::Stop;

/// What an archive is called until all of it is there: its own name, and this.
const PART: &str = ".part";
/// How much is written between two flushes. All of a big archive at the end can take many minutes on a slow
/// drive, in which nobody could tell it from one that doesn't answer, and Stop would wait for it.
const FLUSH_EVERY: u64 = 64 << 20;

/// The file PM knows the folder by. A second PM may use the folder too, and then goes by the same one.
pub const MARK: &str = ".pm-backup-folder";
/// What [`MARK`] says to whoever finds it. The id is under it.
const MARK_SAYS: &str =
    "PM (Personal Manager) knows the folder it saves backups in by this small file, so please leave it here.";
/// No more of [`MARK`] is read. PM writes far less.
const MARK_READ: u64 = 4096;

/// The biggest file FAT32 has room for, which is how many USB drives are formatted.
const FAT32_MOST: u64 = u32::MAX as u64;

/// The looks at such a folder that aren't back.
pub static LOOKS: LazyLock<Looks> = LazyLock::new(Looks::default);

/// The folder that was chosen: where it is, and the id in its [`MARK`].
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct Place {
    pub folder: PathBuf,
    pub id: String,
}

impl Place {
    /// Whether what is at the path now is the folder that was chosen. Asked before anything else is done there.
    fn is_it(&self) -> Result<(), Failed> {
        if !self.folder.is_dir() {
            return Err(Failed::Away);
        }
        match read_mark(&self.folder).map_err(|e| Failed::of(&e, &self.folder, 0, false))? {
            Mark::Id(id) if id == self.id => Ok(()),
            _ => Err(Failed::NotIt),
        }
    }
}

/// What is in a folder by the name of [`MARK`].
#[derive(Debug, PartialEq, Eq)]
enum Mark {
    Nothing,
    Id(String),
    /// A file with nothing in it, as a drive that is pulled out can leave one that was just written.
    Empty,
    /// Something else, a link included.
    Strange,
}

pub(super) fn is_mark_id(id: &str) -> bool {
    id.len() == 32 && id.bytes().all(|b| matches!(b, b'0'..=b'9' | b'a'..=b'f'))
}

fn read_mark(folder: &Path) -> io::Result<Mark> {
    let path = folder.join(MARK);
    match fs::symlink_metadata(&path) {
        Err(e) if e.kind() == io::ErrorKind::NotFound => return Ok(Mark::Nothing),
        Err(e) => return Err(e),
        Ok(about) if !about.is_file() => return Ok(Mark::Strange),
        Ok(_) => {}
    }
    let mut options = File::options();
    options.read(true);
    #[cfg(unix)]
    {
        use std::os::unix::fs::OpenOptionsExt;
        options.custom_flags(libc::O_NOFOLLOW);
    }
    let mut text = Vec::new();
    options
        .open(&path)?
        .take(MARK_READ)
        .read_to_end(&mut text)?;
    if text.iter().all(|b| *b == 0) {
        return Ok(Mark::Empty);
    }
    let text = String::from_utf8_lossy(&text);
    let id = text.lines().find_map(|line| line.strip_prefix("id: "));
    Ok(match id.filter(|id| is_mark_id(id)) {
        Some(id) => Mark::Id(id.to_owned()),
        None => Mark::Strange,
    })
}

/// The id of `folder`, which was just chosen. One that has an id keeps it: another vault or another computer
/// may save there too. `wanted` is false once nobody waits for this.
pub fn mark(folder: &Path, wanted: &dyn Fn() -> bool) -> Result<String, Refused> {
    let cant = |_: io::Error| Refused::NotWritable;
    // Twice, for another PM that marks it in the same moment.
    for _ in 0..2 {
        match read_mark(folder).map_err(|_| Refused::StrangeMark)? {
            Mark::Id(id) => return Ok(id),
            Mark::Strange => return Err(Refused::StrangeMark),
            _ if !wanted() => return Err(Refused::NotThere),
            Mark::Empty => patiently(|| fs::remove_file(folder.join(MARK))).map_err(cant)?,
            Mark::Nothing => {}
        }
        let id = uuid::Uuid::new_v4().simple().to_string();
        let mut making = tempfile::Builder::new();
        making.prefix(".pm-try-");
        // As any new file there: another account may share the folder, and has to read this one.
        #[cfg(unix)]
        {
            use std::os::unix::fs::PermissionsExt;
            making.permissions(fs::Permissions::from_mode(0o666));
        }
        let mut file = making.tempfile_in(folder).map_err(cant)?;
        write!(file, "{MARK_SAYS}\nid: {id}\n").map_err(cant)?;
        flush(file.as_file(), File::sync_all).map_err(cant)?;
        // Closed first, and gone with `part` unless it gets its place.
        let part = file.into_temp_path();
        match take_place(&part, &folder.join(MARK)) {
            Ok(()) => {
                let _ = crate::mods::disk::sync_dir(folder);
                return Ok(id);
            }
            Err(e) if e.kind() == io::ErrorKind::AlreadyExists => {}
            Err(e) => return Err(cant(e)),
        }
    }
    Err(Refused::StrangeMark)
}

/// This vault doesn't save in `place` any more: take away what a crash left there of its own. The backups stay,
/// and so does PM's [`MARK`]: whoever else goes by it may not have saved anything there yet. Never an error,
/// and nothing when it isn't there. Blocking.
pub fn let_go(place: &Place, prefix: &str) {
    let (there, prefix) = (place.clone(), prefix.to_owned());
    let _ = change_there(&place.folder, move |wanted| {
        if there.is_it().is_ok() && wanted() {
            clear_leftovers(&there.folder, &prefix);
        }
    });
}

/// [`Looks::at`] for work that changes something in `folder`. It asks `wanted` before each change: when
/// nobody waits for it any more, it may be wrong by the time the folder answers.
pub fn change_there<T: Send + 'static>(
    folder: &Path,
    work: impl FnOnce(&dyn Fn() -> bool) -> T + Send + 'static,
) -> Option<T> {
    let wanted = Arc::new(AtomicBool::new(true));
    let still = Arc::clone(&wanted);
    let done = LOOKS.at(folder, PATIENT, move || {
        work(&|| still.load(Ordering::SeqCst))
    });
    wanted.store(false, Ordering::SeqCst);
    done
}

/// Why there is no backup in the folder.
#[derive(Debug)]
pub enum Failed {
    /// The person stopped it.
    Stopped,
    /// The folder isn't there.
    Away,
    /// Something is there, and it isn't the folder that was chosen ([`Place::is_it`]).
    NotIt,
    /// It was there and doesn't answer any more.
    NoAnswer,
    /// PM may not write there.
    Denied,
    /// What the backup takes, and what was free before it began; `None` when the disk filled on the way.
    NoRoom {
        need: u64,
        free: Option<u64>,
    },
    /// Not even a small file fits, and nobody has asked yet how much the backup takes.
    Full,
    /// The drive's file system has no files as big as this.
    TooBig {
        size: u64,
    },
    /// Something by the backup's name is there already.
    Taken,
    /// Whatever else the system said, and what kind of thing that was.
    System(String, io::ErrorKind),
    Other(String),
}

impl Failed {
    /// An error of the system's in `folder`, while an archive of `size` was on its way there, or 0 when none
    /// was. `fits` says that there was room enough for it before it began.
    fn of(e: &io::Error, folder: &Path, size: u64, fits: bool) -> Self {
        use io::ErrorKind as Kind;
        match e.kind() {
            // How Windows says that FAT32 has no files as big as this.
            Kind::StorageFull if fits && size > FAT32_MOST => Self::TooBig { size },
            Kind::StorageFull | Kind::QuotaExceeded if size == 0 => Self::Full,
            Kind::StorageFull | Kind::QuotaExceeded => Self::NoRoom {
                need: size,
                free: None,
            },
            Kind::FileTooLarge => Self::TooBig { size },
            // Asked again: a drive that is pulled out fails whatever is going on in ways of its own.
            _ if !folder.is_dir() => Self::Away,
            Kind::PermissionDenied | Kind::ReadOnlyFilesystem => Self::Denied,
            kind => Self::System(e.to_string(), kind),
        }
    }

    pub fn why(&self) -> Why {
        match self {
            Self::Away | Self::NoAnswer => Why::Away,
            Self::NotIt => Why::NotIt,
            Self::NoRoom { .. } | Self::Full => Why::NoRoom,
            Self::Denied => Why::NoAccess,
            Self::Stopped
            | Self::TooBig { .. }
            | Self::Taken
            | Self::System(..)
            | Self::Other(_) => Why::Failed,
        }
    }

    /// The reason without the folder's path, and without the system's own words, which can have it too.
    pub fn for_the_log(&self) -> String {
        match self {
            Self::Stopped => "stopped".into(),
            Self::Away => "it isn't there".into(),
            Self::NotIt => "another folder is in its place".into(),
            Self::NoAnswer => "it doesn't answer".into(),
            Self::Denied => "no permission to write".into(),
            Self::NoRoom { .. } => "not enough room".into(),
            Self::Full => "no room at all".into(),
            Self::TooBig { .. } => "the file is too big for its file system".into(),
            Self::Taken => "the name is taken".into(),
            Self::System(_, kind) => format!("{kind:?}"),
            Self::Other(_) => "another error".into(),
        }
    }

    pub fn into_error(self, folder: &Path) -> Error {
        let at = folder.display();
        Error::Other(match self {
            Self::Stopped => return Job::Backup.stopped(Stop::Asked),
            Self::Away => not_found(folder),
            Self::NotIt => NOT_IT.into(),
            Self::NoAnswer => {
                format!("{at} stopped answering. If it's on a drive or a network, check the connection.")
            }
            Self::Denied => format!("PM can't save anything in {at}."),
            Self::NoRoom {
                need,
                free: Some(free),
            } => {
                let (need, free) = figures(need, free);
                format!("There isn't enough room in {at}. This backup needs {need}, and there is {free}.")
            }
            Self::NoRoom { need, free: None } => format!(
                "There isn't enough room in {at}. This backup needs {}, and the disk filled up before all of \
                 it was there.",
                figures(need, 0).0
            ),
            Self::Full => format!(
                "There isn't any room left in {at}: the drive is full. Make some room on it, or choose \
                 another folder."
            ),
            Self::TooBig { size } => format!(
                "The drive with {at} can't hold a file as big as this backup ({}). Many USB drives stop at \
                 4 GB because of how they are formatted (FAT32). Choose another drive, or format this one as \
                 exFAT, which erases what is on it.",
                figures(size, 0).0
            ),
            Self::Taken => format!(
                "Something with this backup's name is in {at} already, so PM left it alone. Try again in a \
                 moment."
            ),
            Self::System(e, _) | Self::Other(e) => {
                format!("PM couldn't save the backup in {at}: {e}")
            }
        })
    }
}

/// The one sentence for a folder that isn't the one that was chosen, here and on the page
/// (`src/lib/backup.ts`).
const NOT_IT: &str =
    "This isn't the folder you chose, or its drive isn't connected. If it is the right one, \
                      choose it again.";

/// The one sentence for a folder that isn't there, here and on the page (`src/lib/backup.ts`).
pub fn not_found(folder: &Path) -> String {
    format!(
        "PM can't find {} now. If it's on a drive, connect the drive.",
        folder.display()
    )
}

/// What work in the folder says of itself, and hears.
pub struct Watch {
    /// Whoever waited has gone. It may finish nothing any more, and clears up after itself.
    given_up: AtomicBool,
    /// Goes up with each step that is done.
    steps: AtomicU64,
    asked: Box<dyn Fn() -> bool + Send + Sync>,
}

impl Watch {
    fn new(asked: impl Fn() -> bool + Send + Sync + 'static) -> Self {
        Self {
            given_up: AtomicBool::new(false),
            steps: AtomicU64::new(0),
            asked: Box::new(asked),
        }
    }

    fn stopped(&self) -> bool {
        self.given_up.load(Ordering::SeqCst) || (self.asked)()
    }

    fn step(&self) {
        self.steps.fetch_add(1, Ordering::SeqCst);
    }
}

/// How long work in the folder may go on without a step before PM takes it that nobody answers there. A flush
/// is the longest: [`FLUSH_EVERY`] on a very slow drive is a minute or two.
const SILENCE: Duration = Duration::from_secs(if cfg!(test) { 1 } else { 300 });
/// How long somebody who pressed Stop waits for the work to notice.
const GRACE: Duration = Duration::from_secs(if cfg!(test) { 1 } else { 10 });
const GLANCES: Duration = Duration::from_millis(if cfg!(test) { 20 } else { 200 });

/// `work` in the folder, until it is done, is stopped (`asked`) or doesn't get on any more. What a system call
/// is stuck in can't be ended, so then it is left behind with [`Watch::given_up`], and whoever waits goes on.
pub async fn attended<T: Send + 'static>(
    asked: impl Fn() -> bool + Send + Sync + 'static,
    work: impl FnOnce(&Watch) -> Result<T, Failed> + Send + 'static,
) -> Result<T, Failed> {
    let watch = Arc::new(Watch::new(asked));
    let at_work = Arc::clone(&watch);
    let task = spawn_blocking_result("backup", move || Ok(work(&at_work)));
    tokio::pin!(task);
    let (mut steps, mut stopping, mut since) = (0, false, Instant::now());
    loop {
        tokio::select! {
            done = &mut task => return done.unwrap_or_else(|e| Err(Failed::Other(e.to_string()))),
            () = tokio::time::sleep(GLANCES) => {}
        }
        let now = watch.steps.load(Ordering::SeqCst);
        if !stopping && (now != steps || watch.stopped()) {
            (steps, stopping, since) = (now, watch.stopped(), Instant::now());
        }
        if since.elapsed() >= if stopping { GRACE } else { SILENCE } {
            watch.given_up.store(true, Ordering::SeqCst);
            return Err(if stopping {
                Failed::Stopped
            } else {
                Failed::NoAnswer
            });
        }
    }
}

/// Where a test can look, or make the system fail.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
enum Step {
    Piece(u64),
    Flush,
    Place,
    Placed,
    Delete,
}

#[cfg(test)]
type AtStep = Box<dyn FnMut(Step) -> io::Result<()>>;
#[cfg(test)]
thread_local! {
    static AT_STEP: std::cell::RefCell<Option<AtStep>> = const { std::cell::RefCell::new(None) };
}

fn at(step: Step) -> io::Result<()> {
    #[cfg(test)]
    let gone_wrong =
        AT_STEP.with_borrow_mut(|look| look.as_mut().map_or(Ok(()), |look| look(step)));
    #[cfg(not(test))]
    let gone_wrong = {
        let _ = step;
        Ok(())
    };
    gone_wrong
}

/// Whether anything is at `path`, a link that leads nowhere included. Only "it isn't there" is no.
fn is_there(path: &Path) -> io::Result<bool> {
    match fs::symlink_metadata(path) {
        Ok(_) => Ok(true),
        Err(e) if e.kind() == io::ErrorKind::NotFound => Ok(false),
        Err(e) => Err(e),
    }
}

/// Copy the finished archive at `from` into the folder as `name`, by the rules above. `free` says how much
/// room there is, if that can be told.
pub fn put(
    place: &Place,
    from: &Path,
    name: &str,
    watch: &Watch,
    free: impl Fn(&Path) -> Option<u64>,
) -> Result<(), Failed> {
    let prefix = naming::prefix_of(name)
        .ok_or_else(|| Failed::Other("it has a name PM doesn't give a backup".into()))?;
    place.is_it()?;
    let folder = place.folder.as_path();
    // They take up room, so before that is asked.
    clear_leftovers(folder, prefix);
    watch.step();
    let of_pm = |e: io::Error| Failed::Other(e.to_string());
    let source = File::open(from).map_err(of_pm)?;
    let size = source.metadata().map_err(of_pm)?.len();
    let free = free(folder);
    let fits = free.is_some_and(|free| free >= size);
    let failed = |e: io::Error| Failed::of(&e, folder, size, fits);
    let place = folder.join(name);
    if is_there(&place).map_err(failed)? {
        return Err(Failed::Taken);
    }
    if free.is_some() && !fits {
        return Err(Failed::NoRoom { need: size, free });
    }
    let part = folder.join([name, PART].concat());
    // Never one that is there: it could be another PM's, or a link to something of the person's.
    let to = File::options()
        .write(true)
        .create_new(true)
        .open(&part)
        .map_err(|e| match e.kind() {
            io::ErrorKind::AlreadyExists => Failed::Taken,
            _ => failed(e),
        })?;
    // Takes it away on every way out of here, a panic's included. Once it has its place there is none.
    let part = tempfile::TempPath::try_from_path(part).map_err(failed)?;
    copy(source, to, &part, size, watch, &failed)?;
    if watch.stopped() {
        return Err(Failed::Stopped);
    }
    at(Step::Place)
        .and_then(|()| take_place(&part, &place))
        .map_err(|e| match e.kind() {
            io::ErrorKind::AlreadyExists => Failed::Taken,
            _ => failed(e),
        })?;
    // Best-effort, as elsewhere: some file systems refuse to flush a folder. The archive is whole either way.
    let _ = at(Step::Placed).and_then(|()| crate::mods::disk::sync_dir(folder));
    Ok(())
}

/// Copy `from` to `to`, which is the file `part`, and wait until the disk has all of it. `failed` says what an
/// error there means.
fn copy(
    mut from: File,
    mut to: File,
    part: &Path,
    size: u64,
    watch: &Watch,
    failed: &dyn Fn(io::Error) -> Failed,
) -> Result<(), Failed> {
    // Held until all of it is there, or this PM is gone, however it went: it tells another PM's copy that is
    // going on from what a crash left ([`clear_leftovers`]). Not every network has locks.
    let _ = to.try_lock();
    let mut piece = vec![0u8; 1 << 20];
    let (mut done, mut unflushed) = (0u64, 0u64);
    loop {
        if watch.stopped() {
            return Err(Failed::Stopped);
        }
        let n = from
            .read(&mut piece)
            .map_err(|e| Failed::Other(e.to_string()))?;
        if n == 0 {
            break;
        }
        at(Step::Piece(done))
            .and_then(|()| to.write_all(&piece[..n]))
            .map_err(failed)?;
        done += n as u64;
        unflushed += n as u64;
        if unflushed >= FLUSH_EVERY {
            flush(&to, File::sync_data).map_err(failed)?;
            unflushed = 0;
        }
        watch.step();
    }
    at(Step::Flush)
        .and_then(|()| flush(&to, File::sync_all))
        .map_err(failed)?;
    watch.step();
    let there = fs::metadata(part).map_err(failed)?.len();
    if done != size || there != size {
        return Err(Failed::Other(format!(
            "{there} of its {size} bytes arrived"
        )));
    }
    Ok(())
}

/// Wait until the disk has what was written to `file`. `full` is std's flush, which on a Mac only ever asks
/// for the one that empties the drive's own cache too. A file system that doesn't know that one, as some on a
/// network don't, is asked for the plain one.
fn flush(file: &File, full: fn(&File) -> io::Result<()>) -> io::Result<()> {
    match full(file) {
        #[cfg(unix)]
        Err(e)
            if a_plain_flush_will_do(
                e.raw_os_error(),
                [libc::ENOTSUP, libc::EINVAL, libc::ENOTTY],
            ) =>
        {
            plain_flush(file)
        }
        flushed => flushed,
    }
}

/// Whether this is the answer of a file system that has no full flush, and not of a disk that failed.
/// `not_supported` are the numbers this system has for that.
#[cfg(unix)]
fn a_plain_flush_will_do(code: Option<i32>, not_supported: [i32; 3]) -> bool {
    code.is_some_and(|code| not_supported.contains(&code))
}

#[cfg(unix)]
fn plain_flush(file: &File) -> io::Result<()> {
    use std::os::fd::AsRawFd;
    loop {
        // SAFETY: `file` is open for as long as the call takes, and nothing else is handed over.
        if unsafe { libc::fsync(file.as_raw_fd()) } == 0 {
            return Ok(());
        }
        let e = io::Error::last_os_error();
        if e.kind() != io::ErrorKind::Interrupted {
            return Err(e);
        }
    }
}

/// Give the file `part` the name `place`, and never put it over anything.
fn take_place(part: &Path, place: &Path) -> io::Result<()> {
    let placed = patiently(|| {
        tempfile::TempPath::try_from_path(part)?
            .persist_noclobber(place)
            .map_err(|e| {
                // For [`put`] to take away, or for the next try.
                let _ = e.path.keep();
                e.error
            })
    });
    match placed {
        // The name has this vault's id and the second in it, so a look will do.
        #[cfg(unix)]
        Err(e)
            if a_plain_rename_will_do(e.kind(), e.raw_os_error(), libc::ENOTSUP)
                && !is_there(place)? =>
        {
            fs::rename(part, place)
        }
        placed => placed,
    }
}

/// Whether this is the answer of a file system that can neither be told not to replace anything nor give a
/// file a second name: some networks, exFAT on a Mac. `not_supported` is this system's `ENOTSUP`, which has a
/// number of its own on a Mac that std has no kind for.
#[cfg(unix)]
fn a_plain_rename_will_do(kind: io::ErrorKind, code: Option<i32>, not_supported: i32) -> bool {
    matches!(
        kind,
        io::ErrorKind::PermissionDenied | io::ErrorKind::Unsupported
    ) || code == Some(not_supported)
}

/// Delete what a crash left of an archive of this vault that was on its way here. One that another PM is
/// writing this moment is locked, and stays; so does whatever can't be deleted.
fn clear_leftovers(folder: &Path, prefix: &str) {
    for entry in fs::read_dir(folder).into_iter().flatten().flatten() {
        let name = entry.file_name();
        let left = name
            .to_str()
            .and_then(|name| name.strip_suffix(PART))
            .is_some_and(|name| naming::own_stamp(name, prefix).is_some());
        if !left || !entry.file_type().is_ok_and(|kind| kind.is_file()) {
            continue;
        }
        let Ok(file) = File::options().write(true).open(entry.path()) else {
            continue;
        };
        if matches!(file.try_lock(), Err(fs::TryLockError::WouldBlock)) {
            continue;
        }
        drop(file);
        let _ = patiently(|| fs::remove_file(entry.path()));
    }
}

/// The backups in the folder, the newest first: this vault's, and any other the person keeps there.
pub fn list(place: &Place) -> Result<Vec<BackupEntry>, Failed> {
    place.is_it()?;
    let folder = place.folder.as_path();
    let failed = |e: io::Error| Failed::of(&e, folder, 0, false);
    let mut found = Vec::new();
    for entry in fs::read_dir(folder).map_err(failed)? {
        let entry = entry.map_err(failed)?;
        let Ok(name) = entry.file_name().into_string() else {
            continue;
        };
        if naming::valid_archive_name(&name) && entry.file_type().is_ok_and(|kind| kind.is_file()) {
            let size = entry.metadata().ok().map(|about| about.len());
            found.push(BackupEntry { name, size });
        }
    }
    found.sort_by(|a, b| b.name.cmp(&a.name));
    Ok(found)
}

/// Those of the backups `listed` in `folder` that are surely of the vault whose prefix this is, by the rules
/// above: what is kept to the last few, and what the page counts for that. One of another moment than the past
/// isn't: the clock was wrong when it was made, or is now, and it would push out the archive that was made
/// just before this. `step` is called after each.
fn own_among(
    folder: &Path,
    listed: &[BackupEntry],
    prefix: &str,
    now: DateTime<Utc>,
    step: impl Fn(),
) -> Vec<String> {
    let mut own = Vec::new();
    for BackupEntry { name, .. } in listed {
        let made = naming::own_stamp(name, prefix).is_some_and(|at| at <= now);
        if made && begins_as_an_archive(&folder.join(name)) {
            own.push(name.clone());
        }
        step();
    }
    own
}

/// The backups in the folder ([`list`]), and how many of them [`trim`] would count. Blocking.
pub fn list_and_count(place: &Place, prefix: &str) -> Result<(Vec<BackupEntry>, usize), Failed> {
    let (there, prefix) = (place.clone(), prefix.to_owned());
    LOOKS
        .at(&place.folder, PATIENT, move || {
            let listed = list(&there)?;
            let own = own_among(&there.folder, &listed, &prefix, Utc::now(), || ()).len();
            Ok((listed, own))
        })
        .unwrap_or(Err(Failed::NoAnswer))
}

/// Keep the newest `keep_n` archives of the vault whose prefix this is and delete the older ones, by the
/// rules above. Once it is stopped it deletes no more, which is no failure.
pub fn trim(
    place: &Place,
    keep_n: usize,
    prefix: &str,
    now: DateTime<Utc>,
    watch: &Watch,
) -> Result<RetentionOutcome, Failed> {
    let folder = place.folder.as_path();
    let own = own_among(folder, &list(place)?, prefix, now, || watch.step());
    let mut outcome = RetentionOutcome::default();
    for name in naming::select_for_deletion(&own, keep_n) {
        if watch.stopped() {
            break;
        }
        let file = folder.join(name);
        match patiently(|| at(Step::Delete).and_then(|()| fs::remove_file(&file))) {
            Ok(()) => outcome.trashed += 1,
            Err(e) if e.kind() == io::ErrorKind::NotFound => {}
            Err(_) => outcome.skipped += 1,
        }
        watch.step();
    }
    Ok(outcome)
}

/// Whether the file at `path` begins as every archive does. One that doesn't, whatever its name, is neither
/// deleted nor counted: an empty one that a power cut left would have a good one go in its place.
fn begins_as_an_archive(path: &Path) -> bool {
    let mut begins = [0u8; format::MAGIC.len()];
    File::open(path)
        .and_then(|mut file| file.read_exact(&mut begins))
        .is_ok_and(|()| &begins == format::MAGIC)
}

/// Whether PM can save in `folder` now, tried with a small file that is gone at once.
fn try_it(folder: &Path) -> Result<(), Failed> {
    if !folder.is_dir() {
        return Err(Failed::Away);
    }
    tempfile::Builder::new()
        .prefix(".pm-try-")
        .tempfile_in(folder)
        .and_then(tempfile::NamedTempFile::close)
        .map_err(|e| Failed::of(&e, folder, 0, false))
}

/// Whether a backup can go to `place` now. Asked before the vault is packed for it. Blocking.
pub fn ready(place: &Place) -> Result<(), Failed> {
    let there = place.clone();
    LOOKS
        .at(&place.folder, PATIENT, move || {
            there.is_it()?;
            try_it(&there.folder)
        })
        .unwrap_or(Err(Failed::NoAnswer))
}

/// Whether the folder that was chosen is there now, and if not, why. Blocking.
pub fn is_here(place: &Place) -> Result<(), Failed> {
    let there = place.clone();
    LOOKS
        .at(&place.folder, PATIENT, move || there.is_it())
        .unwrap_or(Err(Failed::NoAnswer))
}

/// Why a folder can't be the one for backups.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Refused {
    /// Not a whole path, or not one PM can write down.
    NoPath,
    NotThere,
    NotWritable,
    InOwn,
    AroundOwn,
    InVault,
    AroundVault,
    /// Something by the name of [`MARK`] is there that PM can't read, and nothing is ever replaced there.
    StrangeMark,
}

impl Refused {
    pub fn words(self) -> &'static str {
        match self {
            Self::NoPath => "PM can't tell where that folder is. Choose another folder.",
            Self::NotThere => {
                "PM can't find that folder. If it's on a drive, connect the drive and try again."
            }
            Self::NotWritable => "PM can't save anything in that folder. Choose another folder.",
            Self::InOwn => {
                "That's inside PM's own data folder, and your backups would go with it. Choose another folder."
            }
            Self::AroundOwn => {
                "PM's own data folder is inside that folder. Choose one that doesn't have PM's data in it, or \
                 make a new folder there for your backups."
            }
            Self::InVault => {
                "That's inside your vault, and your backups would go with it. Choose another folder."
            }
            Self::AroundVault => {
                "Your vault is inside that folder. Choose one that doesn't have your vault in it, or make a \
                 new folder there for your backups."
            }
            Self::StrangeMark => {
                "PM keeps a small file called .pm-backup-folder in the folder your backups go to. That folder \
                 has one PM can't read. Delete it and try again, or choose another folder."
            }
        }
    }
}

/// Whether backups may go to `folder`.`own` is PM's data folder and `vault` the open vault's, each where it
/// really is; so is `folder` compared, so a link to the vault is the vault. Leaves nothing behind.
pub fn check(folder: &Path, own: &Path, vault: &Path) -> Result<(), Refused> {
    if !folder.is_absolute() || folder.to_str().is_none() {
        return Err(Refused::NoPath);
    }
    let real = folder.canonicalize().map_err(|_| Refused::NotThere)?;
    if !real.is_dir() {
        return Err(Refused::NotThere);
    }
    // PM's own first: a vault nobody moved is in there too.
    for (fence, inside, around) in [
        (own, Refused::InOwn, Refused::AroundOwn),
        (vault, Refused::InVault, Refused::AroundVault),
    ] {
        if within_root(&real, fence) {
            return Err(inside);
        }
        if within_root(fence, &real) {
            return Err(around);
        }
    }
    try_it(folder).map_err(|e| match e {
        Failed::Away => Refused::NotThere,
        _ => Refused::NotWritable,
    })
}

/// How long the schedule leaves a folder alone after a try that came to nothing. Otherwise a full drive would
/// have PM pack the whole vault every few minutes.
const HELD_OFF: Duration = Duration::from_secs(3600);

/// The folders where the last try came to nothing, since PM started: when that was, and why, if the person
/// didn't stop it.
#[derive(Default)]
pub struct Tries(Mutex<HashMap<PathBuf, (Instant, Option<Why>)>>);

pub static TRIES: LazyLock<Tries> = LazyLock::new(Tries::default);

impl Tries {
    fn all(&self) -> MutexGuard<'_, HashMap<PathBuf, (Instant, Option<Why>)>> {
        self.0.lock().unwrap_or_else(PoisonError::into_inner)
    }

    pub fn failed(&self, folder: &Path, why: Option<Why>) {
        self.all().insert(folder.to_owned(), (Instant::now(), why));
    }

    /// The last one got there, or was none.
    pub fn clear(&self, folder: &Path) {
        self.all().remove(folder);
    }

    /// Why the last try came to nothing, if there was one and the schedule leaves the folder alone for it.
    pub fn held_off(&self, folder: &Path, now: Instant) -> Option<Option<Why>> {
        self.all()
            .get(folder)
            .filter(|(at, _)| now.saturating_duration_since(*at) < HELD_OFF)
            .map(|(_, why)| *why)
    }
}

#[cfg(test)]
#[path = "folder_tests.rs"]
mod tests;
