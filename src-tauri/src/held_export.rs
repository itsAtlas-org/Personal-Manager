// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

//! An export the person chose, kept in memory while its window is open: PM reads the file once, shows what is
//! in it, and writes only what is ticked. What is held is other people's data as much as the person's, so it
//! never reaches the disk, a log or an error, and it is let go as early as possible.

use std::sync::Arc;
use std::time::{Duration, Instant};

use crate::error::{Error, Result};

/// How long an export stays in memory after it was last used.
const HOLD: Duration = Duration::from_secs(30 * 60);

pub const STALE: &str =
    "That export was read a while ago, or PM has changed since. Choose the file again.";

struct Entry<T> {
    id: String,
    epoch: u64,
    used: Instant,
    export: Arc<T>,
}

/// The one export PM keeps in memory while its window is open. It goes with the window, with the store, and
/// after [`HOLD`].
pub struct Held<T> {
    entry: Option<Entry<T>>,
}

// Not derived: that would ask the same of the export.
impl<T> Default for Held<T> {
    fn default() -> Self {
        Self { entry: None }
    }
}

impl<T> Held<T> {
    pub fn put(&mut self, epoch: u64, export: Arc<T>, now: Instant) -> String {
        let id = uuid::Uuid::new_v4().to_string();
        self.entry = Some(Entry {
            id: id.clone(),
            epoch,
            used: now,
            export,
        });
        id
    }

    pub fn get(&mut self, id: &str, epoch: u64, now: Instant) -> Result<Arc<T>> {
        if self
            .entry
            .as_ref()
            .is_some_and(|e| now.saturating_duration_since(e.used) >= HOLD)
        {
            self.entry = None;
        }
        match &mut self.entry {
            Some(e) if e.id == id && e.epoch == epoch => {
                e.used = now;
                Ok(Arc::clone(&e.export))
            }
            _ => Err(Error::Other(STALE.into())),
        }
    }

    pub fn finish(&mut self, id: &str) {
        if self.entry.as_ref().is_some_and(|e| e.id == id) {
            self.entry = None;
        }
    }

    pub fn clear(&mut self) {
        self.entry = None;
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn an_export_is_let_go_with_its_window_its_store_or_after_a_while() {
        let now = Instant::now();
        let mut held = Held::<()>::default();
        let id = held.put(1, Arc::new(()), now);
        assert!(held.get(&id, 1, now + HOLD / 2).is_ok());
        // Using it starts the while again.
        assert!(held.get(&id, 1, now + HOLD).is_ok());
        assert!(held.get(&id, 2, now + HOLD).is_err());
        assert!(held.get(&id, 1, now + HOLD * 3).is_err());
        let id = held.put(1, Arc::new(()), now);
        held.finish("another");
        assert!(held.get(&id, 1, now).is_ok());
        held.finish(&id);
        assert!(held.get(&id, 1, now).is_err());
    }
}
