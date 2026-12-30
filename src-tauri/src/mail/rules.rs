// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

//! Carrying out the rules a person made for their mail (#1495): after each look at a mailbox, what came in
//! goes where its rule says ([`store::rules`] says which mail and what). Beside a press of the person's this
//! is the only thing that changes a mailbox (INVARIANTS.md I-47), and it can do three things: file a mail in
//! a folder, mark it read, and put a tag of PM's own on it. It deletes nothing and sends nothing.
//!
//! No model is asked here. One may have turned the person's words into the rule, once, and they said yes to
//! what came of it. Nothing a mail says can make or change a rule.

use chrono::Utc;
use tauri::{AppHandle, Manager};

use super::filed::Wanted;
use super::filing::{self, Filed};
use super::store::{self, Rule, Work};
use super::{announce, filed};
use crate::error::{Error, Result};
use crate::AppState;

/// Do what an account's rules say with the mail that came. Called by the pass that just read the account,
/// which is the only one that reads it, so nothing else moves its mail about meanwhile.
pub(super) async fn run(app: &AppHandle, source_id: &str) {
    let work = {
        let state = app.state::<AppState>();
        let Ok(conn) = state.conn() else { return };
        store::work(&conn, source_id, Utc::now())
    };
    match work {
        Ok(work) if work.is_empty() => {}
        Ok(work) => {
            if let Err(e) = carry_out(app, source_id, &work, filing::By::Rule).await {
                // PM's own words, and none of a mail.
                eprintln!("mail: the rules stopped: {e}");
            }
            announce(app);
        }
        Err(_) => eprintln!("mail: the rules can't be read"),
    }
}

/// The same for the mail that is in the inbox already, because the person asked for it when they made the
/// rule. What it moved can be taken back as one press.
pub async fn run_now(app: &AppHandle, rule: i64) -> Result<Filed> {
    let (source_id, work) = {
        let state = app.state::<AppState>();
        let conn = state.conn()?;
        let rule: Rule = store::rule(&conn, rule)?
            .ok_or_else(|| Error::Other("That rule isn't there any more.".into()))?;
        let work = store::work_now(&conn, &rule)?;
        (rule.source_id, work)
    };
    let done = carry_out(app, &source_id, &work, filing::By::Person).await;
    announce(app);
    done
}

async fn carry_out(
    app: &AppHandle,
    source_id: &str,
    work: &[Work],
    by: filing::By,
) -> Result<Filed> {
    let state = app.state::<AppState>();
    let epoch = state.store_epoch();
    let (moves, reads) = {
        let conn = state.conn()?;
        // What is PM's own first: no server can refuse it.
        for one in work {
            for tag in &one.tags {
                store::put_tag(&conn, one.mail, *tag, true)?;
            }
            if one.read {
                store::put_opened(&conn, one.mail, true)?;
            }
        }
        parts(work)
    };
    let mut done = Filed::default();
    if !moves.is_empty() {
        done = filing::file_by_rule(app, &moves, by).await?;
    }
    if !reads.is_empty() && done.stopped.is_none() {
        done.stopped = filing::mark_read(app, source_id, &reads).await?;
    }
    let conn = state.conn()?;
    if state.store_epoch() != epoch {
        return Ok(done);
    }
    let settled: Vec<&Work> = work
        .iter()
        .filter(|w| match w.folder {
            Some(_) => done.moved.contains(&w.mail) || done.stopped.is_none(),
            None => !reads.contains(&w.mail) || done.stopped.is_none(),
        })
        .collect();
    store::worked(&conn, &settled, Utc::now())?;
    if let Some(why) = &done.stopped {
        let mut rules: Vec<i64> = work
            .iter()
            .filter(|w| !settled.iter().any(|s| s.mail == w.mail))
            .flat_map(|w| w.rules.clone())
            .collect();
        rules.sort_unstable();
        rules.dedup();
        store::note_trouble(&conn, &rules, why)?;
    }
    Ok(done)
}

/// What the server is asked: the mails to move, and those that are only marked read. One that moves is
/// marked on the way.
fn parts(work: &[Work]) -> (Vec<Wanted>, Vec<i64>) {
    let moves = work
        .iter()
        .filter_map(|w| {
            Some(Wanted {
                id: w.mail,
                folder: w.folder?,
                from: None,
            })
        })
        .collect();
    let reads = work
        .iter()
        .filter(|w| w.folder.is_none() && w.read)
        .map(|w| w.mail)
        .collect();
    (moves, reads)
}

/// Whether PM can do in the account what a rule asks. A tag is PM's own and goes on any mail.
pub fn can_do(conn: &rusqlite::Connection, draft: &store::RuleDraft) -> Result<()> {
    if draft.does.folder.is_some() || draft.does.read {
        filed::must_file(conn, &draft.source_id)?;
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_mail_that_moves_is_marked_on_the_way_and_others_by_themselves() {
        let work = |mail, folder, read| store::Work::made_up(mail, folder, read);
        let (moves, reads) = parts(&[
            work(1, Some(7), true),
            work(2, None, true),
            work(3, None, false),
            work(4, Some(8), false),
        ]);
        let moves: Vec<(i64, i64)> = moves.iter().map(|w| (w.id, w.folder)).collect();
        assert_eq!(moves, [(1, 7), (4, 8)]);
        assert_eq!(reads, [2]);
    }
}
