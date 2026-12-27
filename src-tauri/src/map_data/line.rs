// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

//! One at a time, and the others in the order they were asked for: the line for the one download of an area
//! there may be (`download.rs`), and the one for the lists (`lists.rs`).
//!
//! Whoever is in it is there for one press of the person's, and leaves for good when that has been seen to:
//! nothing in here puts anything in the line, or back in it. It is in memory alone, so it goes with PM.

use std::collections::VecDeque;
use std::sync::{Arc, Condvar, Mutex, MutexGuard, PoisonError};
use std::time::Duration;

use tokio::sync::watch;

type All<T> = VecDeque<Arc<T>>;

pub struct Line<T> {
    /// The first has its turn, and the others wait.
    all: Mutex<All<T>>,
    /// Somebody left, for those that wait their turn.
    moved: watch::Sender<()>,
    /// Somebody left, or something about the first changed, for whoever waits for that.
    stirred: Condvar,
}

impl<T> Default for Line<T> {
    fn default() -> Self {
        Self {
            all: Mutex::default(),
            moved: watch::Sender::new(()),
            stirred: Condvar::new(),
        }
    }
}

/// Who was taken out of the line, and the one who couldn't be, because it has its turn.
pub struct Out<T> {
    pub waited: Vec<Arc<T>>,
    pub first: Option<Arc<T>>,
}

impl<T> Line<T> {
    fn all(&self) -> MutexGuard<'_, All<T>> {
        self.all.lock().unwrap_or_else(PoisonError::into_inner)
    }

    /// A place at the end of it, unless one that is in it is `the_same`.
    pub fn join(self: &Arc<Self>, new: T, the_same: impl Fn(&T) -> bool) -> Option<Turn<T>> {
        let mut all = self.all();
        if all.iter().any(|one| the_same(one)) {
            return None;
        }
        let me = Arc::new(new);
        all.push_back(Arc::clone(&me));
        Some(Turn {
            line: Arc::clone(self),
            me,
        })
    }

    /// Everybody who is in it, the one that has its turn first.
    pub fn stand(&self) -> Vec<Arc<T>> {
        self.all().iter().cloned().collect()
    }

    /// Take out whoever is `which`. One that has its turn stays until it ends: whoever asks tells it to.
    pub fn take_out(&self, which: impl Fn(&T) -> bool) -> Out<T> {
        let mut all = self.all();
        let first = all.pop_front();
        let (waited, stay) = all.drain(..).partition(|one| which(one));
        *all = stay;
        if let Some(first) = &first {
            all.push_front(Arc::clone(first));
        }
        drop(all);
        self.moved.send_replace(());
        Out {
            waited: waited.into(),
            first: first.filter(|first| which(first)),
        }
    }

    /// Wait until the first isn't `still` so, or nobody is there, or for as long as `limit`. Blocking.
    pub fn wait_while(&self, limit: Duration, still: impl Fn(&Arc<T>) -> bool) {
        drop(
            self.stirred
                .wait_timeout_while(self.all(), limit, |all| all.front().is_some_and(&still)),
        );
    }

    /// Do `work` if nobody is in it, and let nobody in meanwhile.
    pub fn while_empty(&self, work: impl FnOnce()) {
        let all = self.all();
        if all.is_empty() {
            work();
        }
    }
}

/// A place in the line, until this is dropped or taken out of it.
pub struct Turn<T> {
    line: Arc<Line<T>>,
    pub me: Arc<T>,
}

impl<T> Turn<T> {
    /// Wait for it. False when it was taken out of the line.
    pub async fn comes(&self) -> bool {
        // Before the first look, so that nobody can leave unnoticed.
        let mut moved = self.line.moved.subscribe();
        loop {
            let place = {
                let all = self.line.all();
                all.iter().position(|one| Arc::ptr_eq(one, &self.me))
            };
            match place {
                None => return false,
                Some(0) => return true,
                Some(_) if moved.changed().await.is_err() => return false,
                Some(_) => {}
            }
        }
    }

    /// Change something about it that somebody may be waiting for.
    pub fn change(&self, how: impl FnOnce(&T)) {
        let _all = self.line.all();
        how(&self.me);
        self.line.stirred.notify_all();
    }
}

impl<T> Drop for Turn<T> {
    fn drop(&mut self) {
        self.line.all().retain(|one| !Arc::ptr_eq(one, &self.me));
        self.line.moved.send_replace(());
        self.line.stirred.notify_all();
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn join(line: &Arc<Line<&'static str>>, name: &'static str) -> Turn<&'static str> {
        line.join(name, |one| *one == name).unwrap()
    }

    fn names(line: &Line<&'static str>) -> Vec<&'static str> {
        line.stand().iter().map(|one| **one).collect()
    }

    /// Whether it comes without anybody else having to leave first.
    async fn has_come(turn: &Turn<&'static str>) -> bool {
        tokio::time::timeout(Duration::from_secs(1), turn.comes())
            .await
            .unwrap_or(false)
    }

    #[tokio::test(start_paused = true)]
    async fn turns_come_in_the_order_they_were_asked_for() {
        let line = Arc::new(Line::default());
        let (a, b, c) = (join(&line, "a"), join(&line, "b"), join(&line, "c"));
        assert!(line.join("b", |one| *one == "b").is_none(), "once each");
        assert!(has_come(&a).await && !has_come(&b).await && !has_come(&c).await);
        let waits = tokio::spawn(async move {
            assert!(b.comes().await);
            b
        });
        tokio::time::sleep(Duration::from_secs(1)).await;
        assert!(!waits.is_finished());
        drop(a);
        let b = waits.await.unwrap();
        assert_eq!(names(&line), ["b", "c"]);
        drop(b);
        assert!(has_come(&c).await);
        // One that left can ask again, at the end.
        let _b = join(&line, "b");
        assert_eq!(names(&line), ["c", "b"]);
    }

    /// The one that has its turn ends by itself, and is named to whoever wants it gone.
    #[tokio::test(start_paused = true)]
    async fn one_that_waits_can_be_taken_out_and_one_that_has_its_turn_cant() {
        let line = Arc::new(Line::default());
        let (a, b, c) = (join(&line, "a"), join(&line, "b"), join(&line, "c"));
        let out = line.take_out(|one| *one == "b");
        assert!(out.first.is_none());
        assert_eq!(
            out.waited.iter().map(|one| **one).collect::<Vec<_>>(),
            ["b"]
        );
        assert!(!has_come(&b).await, "it never comes");
        drop(b);
        assert_eq!(names(&line), ["a", "c"]);
        let out = line.take_out(|one| *one == "a");
        assert!(out.waited.is_empty() && out.first.is_some());
        assert!(has_come(&a).await && !has_come(&c).await);
        let out = line.take_out(|_| true);
        assert_eq!((out.waited.len(), out.first.is_some()), (1, true));
        assert_eq!(names(&line), ["a"]);
        drop((a, c));
        assert!(names(&line).is_empty());
    }

    #[test]
    fn whoever_waits_for_the_first_hears_when_it_leaves_or_changes() {
        for leaves in [true, false] {
            let line = Arc::new(Line::<Mutex<bool>>::default());
            let turn = line.join(Mutex::new(false), |_| false).unwrap();
            let waits = {
                let line = Arc::clone(&line);
                std::thread::spawn(move || {
                    let began = std::time::Instant::now();
                    line.wait_while(Duration::from_secs(20), |first| !*first.lock().unwrap());
                    began.elapsed()
                })
            };
            std::thread::sleep(Duration::from_millis(50));
            let kept = if leaves {
                drop(turn);
                None
            } else {
                turn.change(|changed| *changed.lock().unwrap() = true);
                Some(turn)
            };
            assert!(waits.join().unwrap() < Duration::from_secs(10));
            drop(kept);
        }
        let line = Arc::new(Line::default());
        let turn = join(&line, "a");
        line.while_empty(|| panic!("somebody is in it"));
        drop(turn);
        let mut done = false;
        line.while_empty(|| done = true);
        assert!(done);
    }
}
