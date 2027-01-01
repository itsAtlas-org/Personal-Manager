// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

//! What the person read in PM, and what they marked unread again, told to their mailbox (INVARIANTS.md I-47),
//! so that it says the same in Gmail or on their phone. Both are presses of theirs in the Mail tab
//! (`commands/mail.rs`), and nothing else leads here.
//!
//! **PM's copy is the list of what is left to tell** ([`filed::owed`]). A press is written there first, so it
//! isn't lost when the line is dead or PM is closed a moment later: it is told after the next pass that gets
//! through. What can't be told at all (an Outlook account, or a Gmail one in which PM may not file) stays in PM
//! until it can.
//!
//! **Beside a pass.** One that is reading the account may have asked for its marks before they were changed, and
//! would then put the old ones back here. So a press waits for the end of a pass, and where one began
//! meanwhile the account is read once more.

use std::collections::HashMap;
use std::sync::Mutex;

use tauri::{AppHandle, Manager};

use super::{announce, filed, filing, start, store};
use crate::AppState;

/// What may be left to tell, by the accounts' rows' ids, with the store epoch that is true in. Without it each
/// press and each pass would have to look through all mail. Of an account that isn't here nothing is known, as
/// at the start.
#[derive(Default)]
pub struct Told(Mutex<HashMap<String, (u64, Vec<i64>)>>);

/// The mails to look at for what is left to tell: these, or all there are.
type Among = Option<Vec<i64>>;

impl Told {
    fn owes(&self, source_id: &str, epoch: u64, mails: Among) {
        let Ok(mut all) = self.0.lock() else { return };
        match (all.get_mut(source_id), mails) {
            (Some((e, owed)), Some(mails)) if *e == epoch => owed.extend(mails),
            _ => {
                all.remove(source_id);
            }
        }
    }

    /// What to look at, if anything. Whoever takes it goes and tells it, and says [`Told::owes`] when that
    /// didn't work.
    fn take(&self, source_id: &str, epoch: u64) -> Option<Among> {
        let had = self
            .0
            .lock()
            .ok()?
            .insert(source_id.to_string(), (epoch, Vec::new()));
        match had {
            Some((e, mails)) if e == epoch => (!mails.is_empty()).then_some(Some(mails)),
            _ => Some(None),
        }
    }
}

/// The person read these mails or marked them unread, and PM's copy has it. Answers at once.
pub fn pressed(app: &AppHandle, mails: &[i64]) {
    let state = app.state::<AppState>();
    let (epoch, accounts) = {
        let Ok(conn) = state.conn() else { return };
        (
            state.store_epoch(),
            filed::to_tell(&conn, mails).unwrap_or_default(),
        )
    };
    for (source_id, mails) in accounts {
        state.mail.told.owes(&source_id, epoch, Some(mails));
        // A pass that is on tells it at its end.
        if !state.mail.is_reading(&source_id) {
            let app = app.clone();
            tauri::async_runtime::spawn(async move { tell(&app, &source_id).await });
        }
    }
}

/// Tell an account's mailbox what it wasn't told yet.
pub(super) async fn tell(app: &AppHandle, source_id: &str) {
    let state = app.state::<AppState>();
    let epoch = {
        let Ok(conn) = state.conn() else { return };
        let account = store::account(&conn, source_id).ok().flatten();
        if !account.is_some_and(|a| !a.refused && filed::can_mark(&a)) {
            return;
        }
        state.store_epoch()
    };
    let Some(among) = state.mail.told.take(source_id, epoch) else {
        return;
    };
    match filing::tell_marks(app, epoch, source_id, among.as_deref()).await {
        Ok(0) => {}
        Ok(_) => {
            if state.mail.is_reading(source_id) {
                start(app, Some(source_id.to_string()));
            }
        }
        Err(e) => {
            state.mail.told.owes(source_id, epoch, among);
            // Fixed words, no address.
            eprintln!("mail: telling what was read stopped: {}", e.words());
            if !may_still(app, source_id) {
                announce(app);
            }
        }
    }
}

/// Whether PM may still tell it: a provider that refuses turns filing off.
fn may_still(app: &AppHandle, source_id: &str) -> bool {
    let state = app.state::<AppState>();
    let Ok(conn) = state.conn() else { return true };
    store::account(&conn, source_id)
        .ok()
        .flatten()
        .is_some_and(|a| filed::can_mark(&a))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn an_account_is_looked_through_once_until_there_is_something_to_tell() {
        let told = Told::default();
        assert_eq!(
            told.take("a", 1),
            Some(None),
            "nothing is known at the start"
        );
        assert_eq!(told.take("a", 1), None);
        told.owes("a", 1, Some(vec![4]));
        told.owes("a", 1, Some(vec![5, 6]));
        assert_eq!(told.take("a", 1), Some(Some(vec![4, 5, 6])));
        assert_eq!(told.take("a", 1), None);
        // A press before the first look, or a first look that didn't get through: still all of it.
        told.owes("b", 1, Some(vec![7]));
        assert_eq!(told.take("b", 1), Some(None));
        told.owes("b", 1, None);
        told.owes("b", 1, Some(vec![8]));
        assert_eq!(told.take("b", 1), Some(None));
        // Another vault was opened.
        told.owes("a", 2, Some(vec![4]));
        assert_eq!(told.take("a", 2), Some(None));
        assert_eq!(told.take("b", 2), Some(None));
    }
}
