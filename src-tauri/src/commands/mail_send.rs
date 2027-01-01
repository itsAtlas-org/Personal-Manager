// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

//! Writing and sending mail: thin commands over [`crate::mail::outbox`] and [`crate::mail::send`], the one
//! part of PM a mail leaves by (INVARIANTS.md I-47). Sending takes two presses: [`look_at_mail_draft`] says
//! exactly what would go out, and [`send_mail_draft`] sends that and nothing else. Every command belongs to
//! PM's main window and the vault's owner, as with every mail command.

use chrono::{DateTime, Utc};
use tauri::{AppHandle, Manager};

use crate::error::{Error, Result};
use crate::mail::imap::MailError;
use crate::mail::outbox::{self, Draft, Edit, Goes, Kind, Look};
use crate::mail::send::{self, Outcome};
use crate::mail::store::{self, Account, Mail};
use crate::mail::text::{Answering, Party};
use crate::mail::{self, announce};
use crate::AppState;

use super::mail::require_own_mail;

fn account(conn: &rusqlite::Connection, source_id: &str) -> Result<Account> {
    store::account(conn, source_id)?
        .ok_or_else(|| Error::Other("This mail account isn't in PM any more.".into()))
}

/// Every mail being written, or that PM isn't sure went out.
#[tauri::command(async)]
pub fn mail_drafts(window: tauri::Window, app: AppHandle) -> Result<Vec<Draft>> {
    require_own_mail(&window, &app)?;
    let state = app.state::<AppState>();
    let conn = state.conn()?;
    outbox::look_after(&conn, &state.mail.on_the_way())?;
    outbox::drafts(&conn)
}

/// People the person wrote to before, by a few letters of a name or an address.
#[tauri::command(async)]
pub fn mail_people(window: tauri::Window, app: AppHandle, words: String) -> Result<Vec<Party>> {
    require_own_mail(&window, &app)?;
    let state = app.state::<AppState>();
    let conn = state.conn()?;
    store::written_to(&conn, &words)
}

/// Start a mail: a new one from `source_id`, or one about the mail `about`, from the account that mail
/// came to.
#[tauri::command]
pub async fn start_mail_draft(
    window: tauri::Window,
    app: AppHandle,
    kind: Kind,
    source_id: Option<String>,
    about: Option<i64>,
) -> Result<Draft> {
    require_own_mail(&window, &app)?;
    let state = app.state::<AppState>();
    let epoch = state.store_epoch();
    let (Some(about), false) = (about, kind == Kind::New) else {
        let conn = state.conn()?;
        let account = account(&conn, &source_id.unwrap_or_default())?;
        let id = outbox::start_new(&conn, &account)?;
        return outbox::draft(&conn, id);
    };
    let (mail, at) = store::mail(&*state.conn()?, about)?
        .ok_or_else(|| Error::Other("This mail isn't in PM any more.".into()))?;
    let (text, asked) = about_it(&app, &mail, at.as_ref(), kind).await?;
    let conn = state.conn()?;
    state.check_same_vault(epoch)?;
    // Read again: opening it may have told PM more about it.
    let mail = store::mail(&conn, about)?.map_or(mail, |(now, _)| now);
    let own: Vec<String> = store::accounts(&conn)?
        .into_iter()
        .flat_map(|a| [a.sign_in.address, a.owner])
        .collect();
    let account = account(&conn, &mail.row.source_id)?;
    let id = outbox::start_about(&conn, &account, kind, &mail, &text, asked.as_ref(), &own)?;
    outbox::draft(&conn, id)
}

/// The words of a mail and, for an answer, where it asks to be answered. From the server where PM hasn't
/// got them. Without a connection an answer begins all the same, and that is asked before it goes out.
async fn about_it(
    app: &AppHandle,
    mail: &Mail,
    at: Option<&store::AtServer>,
    kind: Kind,
) -> Result<(String, Option<Answering>)> {
    let Some(at) = at else {
        let text = mail.text.clone().unwrap_or_default();
        return Ok((text, Some(Answering::default())));
    };
    let text = match &mail.text {
        Some(text) => text.clone(),
        None => {
            mail::fetch_text(app, at, &mail.row.received_at)
                .await?
                .text
                .text
        }
    };
    if !kind.answers() {
        return Ok((text, Some(Answering::default())));
    }
    match send::answering(app, at).await {
        Ok(asked) => Ok((text, Some(asked))),
        Err(MailError::Offline | MailError::Busy) => Ok((text, None)),
        Err(e) => Err(e.into()),
    }
}

/// Keep what was changed in a draft.
#[tauri::command(async)]
pub fn save_mail_draft(
    window: tauri::Window,
    app: AppHandle,
    id: i64,
    edit: Edit,
) -> Result<Draft> {
    require_own_mail(&window, &app)?;
    let state = app.state::<AppState>();
    let conn = state.conn()?;
    outbox::save(&conn, id, &edit)
}

/// Throw a draft away. Nothing was sent, and nothing is.
#[tauri::command(async)]
pub fn discard_mail_draft(window: tauri::Window, app: AppHandle, id: i64) -> Result<()> {
    require_own_mail(&window, &app)?;
    let state = app.state::<AppState>();
    outbox::discard(&*state.conn()?, id)?;
    announce(&app);
    Ok(())
}

/// What would go out now: from whom, to everybody by name, and every word. Sends nothing.
#[tauri::command(async)]
pub fn look_at_mail_draft(window: tauri::Window, app: AppHandle, id: i64) -> Result<Look> {
    require_own_mail(&window, &app)?;
    let state = app.state::<AppState>();
    let conn = state.conn()?;
    outbox::look(&conn, id)
}

/// Send a draft. `seal` is that of the look the person said yes to: a draft that changed since is not sent.
#[tauri::command]
pub async fn send_mail_draft(
    window: tauri::Window,
    app: AppHandle,
    id: i64,
    seal: String,
) -> Result<Outcome> {
    require_own_mail(&window, &app)?;
    send::send(&app, id, &seal).await
}

/// Have a draft go out later: once there is a connection, at the time `at`, or when the person says so once
/// more. `seal` as in [`send_mail_draft`]. From then on it can't be changed until it is taken back.
#[tauri::command(async)]
pub fn hold_mail_draft(
    window: tauri::Window,
    app: AppHandle,
    id: i64,
    seal: String,
    goes: Goes,
    at: Option<DateTime<Utc>>,
) -> Result<Draft> {
    require_own_mail(&window, &app)?;
    let state = app.state::<AppState>();
    let draft = outbox::hold(&*state.conn()?, id, &seal, goes, at, Utc::now())?;
    announce(&app);
    Ok(draft)
}

/// Take a mail that waits back: it is a draft again.
#[tauri::command(async)]
pub fn hold_back_mail_draft(window: tauri::Window, app: AppHandle, id: i64) -> Result<Draft> {
    require_own_mail(&window, &app)?;
    let state = app.state::<AppState>();
    let draft = outbox::hold_back(&*state.conn()?, id)?;
    announce(&app);
    Ok(draft)
}

/// Send mails that wait now, each as the person saw it when they had it wait. What came of each is in
/// [`mail_drafts`].
#[tauri::command]
pub async fn send_held_mail(window: tauri::Window, app: AppHandle, ids: Vec<i64>) -> Result<()> {
    require_own_mail(&window, &app)?;
    send::send_these(&app, &ids).await
}

/// The person looked, and says whether a mail PM isn't sure of went out.
#[tauri::command(async)]
pub fn decide_mail_draft(window: tauri::Window, app: AppHandle, id: i64, went: bool) -> Result<()> {
    require_own_mail(&window, &app)?;
    let state = app.state::<AppState>();
    outbox::decide(&*state.conn()?, id, went)?;
    announce(&app);
    Ok(())
}

/// Let PM send from an account, or not any more. Turning it on is Apple's to answer here; Gmail and Outlook
/// ask for a permission first, on their own page (`link_google_mail`, `link_outlook_mail`).
#[tauri::command]
pub async fn let_mail_send(
    window: tauri::Window,
    app: AppHandle,
    source_id: String,
    on: bool,
) -> Result<()> {
    require_own_mail(&window, &app)?;
    if on {
        send::turn_on_for_icloud(&app, &source_id).await?;
    } else {
        let state = app.state::<AppState>();
        store::let_send(&*state.conn()?, &source_id, false)?;
    }
    announce(&app);
    Ok(())
}

#[cfg(test)]
mod tests {
    /// Every command opens with mail's one guard, and nothing else in PM can send a mail: the only caller
    /// of `mail::send::send` is the press above, and what claims a draft is `send` alone.
    #[test]
    fn only_the_persons_press_sends_a_mail() {
        let source = include_str!("mail_send.rs");
        let shipped = source
            .split("#[cfg(test)]\nmod tests {")
            .next()
            .unwrap_or_default();
        let commands: Vec<&str> = shipped.split("#[tauri::command").skip(1).collect();
        assert_eq!(commands.len(), 12);
        for chunk in commands {
            let body = chunk.split_once("{\n").expect("a body").1;
            assert!(
                body.trim_start()
                    .starts_with("require_own_mail(&window, &app)?;"),
                "{chunk}"
            );
        }
        let ways = [
            (r"\bsend::send\(", "mail_send.rs"),
            (r"\bsend::send_these\(", "mail_send.rs"),
            // Only what the person had wait: by the clock, and after a pass that got through.
            (r"\bsend::send_due\(", "mod.rs"),
            (r"\boutbox::hold\(", "mail_send.rs"),
            (r"\boutbox::claim\(", "send.rs"),
            (r"\bauthorized_send_mail\(&", "send.rs"),
            (r"messages/send", "send.rs"),
            (r"\bsmtp::send\(", "send.rs"),
        ];
        fn walk(dir: &std::path::Path, out: &mut Vec<std::path::PathBuf>) {
            for entry in std::fs::read_dir(dir).unwrap() {
                let path = entry.unwrap().path();
                if path.is_dir() {
                    walk(&path, out);
                } else if path.extension().is_some_and(|e| e == "rs") {
                    out.push(path);
                }
            }
        }
        let mut files = Vec::new();
        walk(
            &std::path::Path::new(env!("CARGO_MANIFEST_DIR")).join("src"),
            &mut files,
        );
        for (way, only) in ways {
            let way = regex::Regex::new(way).unwrap();
            let callers: Vec<String> = files
                .iter()
                .filter(|p| !p.ends_with("outbox_tests.rs"))
                .filter(|p| {
                    let source = std::fs::read_to_string(p).unwrap();
                    way.is_match(source.split("#[cfg(test)]\nmod tests {").next().unwrap())
                })
                .map(|p| p.file_name().unwrap().to_string_lossy().into_owned())
                .collect();
            assert_eq!(callers, [only], "{way}");
        }
    }
}
