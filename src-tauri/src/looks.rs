// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

//! Asking a folder the person chose, without waiting for it for ever. It can be on a network share that
//! doesn't answer any more, and then a look at it never comes back: no call of the system's can be told to
//! give up. So each is made on a thread of its own, and whoever asked goes on without it. For the folders of
//! map areas (`map_data::shelf`) and the one backups go to (`backup::folder`).
//!
//! Such a share must not collect a thread each time it is asked, and the window asks every second while an
//! area comes in. So once a look has been out for longer than somebody would wait, they get their "no answer"
//! at once, until it is back. Looks that are in time don't wait for each other: a map asks for a dozen
//! squares together, and a slow folder that answers has to answer them all.

use std::path::{Path, PathBuf};
use std::sync::{mpsc, Arc, Mutex, MutexGuard, PoisonError};
use std::time::{Duration, Instant};

/// For what is only shown: the window has more to say than what is in that folder.
pub const GLANCE: Duration = Duration::from_secs(if cfg!(test) { 1 } else { 2 });
/// For what is to be done there or drawn from there. A disk that sleeps can take ten seconds to wake up, and
/// one on a network longer.
pub const PATIENT: Duration = Duration::from_secs(if cfg!(test) { 3 } else { 20 });

#[derive(Default)]
pub struct Looks(Arc<Mutex<Out>>);

/// The looks that aren't back.
#[derive(Default)]
struct Out {
    next: u64,
    looks: Vec<(u64, PathBuf, Instant)>,
}

fn lock(out: &Mutex<Out>) -> MutexGuard<'_, Out> {
    out.lock().unwrap_or_else(PoisonError::into_inner)
}

/// A look that is out. It is back when this goes, however it ended.
struct Look {
    out: Arc<Mutex<Out>>,
    nr: u64,
}

impl Drop for Look {
    fn drop(&mut self) {
        lock(&self.out).looks.retain(|(nr, ..)| *nr != self.nr);
    }
}

impl Looks {
    /// What `work` finds in `folder`, or `None` when that doesn't answer within `limit`. `work` then goes on
    /// by itself, so it may do nothing that would be wrong later. Hold no lock.
    pub fn at<T: Send + 'static>(
        &self,
        folder: &Path,
        limit: Duration,
        work: impl FnOnce() -> T + Send + 'static,
    ) -> Option<T> {
        let look = {
            let mut out = lock(&self.0);
            let hangs =
                |(_, at, since): &(u64, PathBuf, Instant)| at == folder && since.elapsed() >= limit;
            if out.looks.iter().any(hangs) {
                return None;
            }
            out.next += 1;
            let nr = out.next;
            out.looks.push((nr, folder.to_owned(), Instant::now()));
            Look {
                out: Arc::clone(&self.0),
                nr,
            }
        };
        let (tell, told) = mpsc::channel();
        // Where no thread can be started, `look` goes with the closure.
        let started = std::thread::Builder::new()
            .name("folder-look".into())
            .spawn(move || {
                let found = work();
                // Before the answer: whoever gets it may ask again straight away.
                drop(look);
                let _ = tell.send(found);
            });
        started.ok()?;
        told.recv_timeout(limit).ok()
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::sync::atomic::{AtomicUsize, Ordering};

    const SOON: Duration = Duration::from_millis(200);

    #[test]
    fn a_folder_that_doesnt_answer_costs_the_limit_once_and_one_thread() {
        let looks = Looks::default();
        let (share, other) = (Path::new("a share"), Path::new("a drive"));
        let (answer, answered) = mpsc::channel::<()>();
        let began = Instant::now();
        let first = looks.at(share, SOON, move || answered.recv().is_ok());
        assert!(first.is_none() && began.elapsed() >= SOON);
        let started = Arc::new(AtomicUsize::new(0));
        let began = Instant::now();
        for _ in 0..50 {
            let started = Arc::clone(&started);
            let next = looks.at(share, SOON, move || started.fetch_add(1, Ordering::SeqCst));
            assert!(next.is_none());
        }
        assert!(began.elapsed() < SOON, "at once");
        assert_eq!(started.load(Ordering::SeqCst), 0, "no second thread");
        assert_eq!(
            looks.at(other, SOON, || 7),
            Some(7),
            "and no other folder waits"
        );
        // Somebody who would wait longer than that still asks for themselves: the drive may only be asleep.
        assert_eq!(looks.at(share, PATIENT, || 7), Some(7));
        // It answers at last.
        answer.send(()).unwrap();
        let began = Instant::now();
        while looks.at(share, SOON, || 7) != Some(7) {
            assert!(began.elapsed() < Duration::from_secs(20));
            std::thread::sleep(Duration::from_millis(5));
        }
    }

    /// A map that is drawn from a slow folder asks for many squares together, and together they take longer
    /// than anybody waits.
    #[test]
    fn a_slow_folder_that_answers_answers_everybody() {
        let looks = Looks::default();
        std::thread::scope(|threads| {
            for n in 0..12 {
                let looks = &looks;
                threads.spawn(move || {
                    let found = looks.at(Path::new("a drive"), PATIENT, move || {
                        std::thread::sleep(Duration::from_millis(300));
                        n
                    });
                    assert_eq!(found, Some(n));
                });
            }
        });
    }

    /// A look that panics is over as well.
    #[test]
    fn a_look_that_fails_doesnt_keep_the_folder() {
        let looks = Looks::default();
        let folder = Path::new("a drive");
        let none: Option<()> = looks.at(folder, GLANCE, || std::panic::resume_unwind(Box::new(())));
        assert!(none.is_none());
        assert_eq!(looks.at(folder, GLANCE, || 7), Some(7));
    }
}
