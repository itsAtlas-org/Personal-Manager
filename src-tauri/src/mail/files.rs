// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

//! The files that came with a mail, fetched only when the person asks for one: to save it, or to send it
//! along with a mail they hand on. PM keeps none of them, but for those of a draft (`outbox`).
//!
//! The page names a file by its place in the list PM showed. The list is read again from the server, and
//! where the file in that place isn't the one that was shown, nothing is fetched. What is in a file is never
//! looked at, shown or opened here.

use base64::{engine::general_purpose::STANDARD, Engine};
use tauri::{AppHandle, Manager};

use super::gmail::{self, parse as gmail_mail, Asked};
use super::imap::{Client, MailError, Wire, DIDNT_UNDERSTAND, TOO_LARGE};
use super::shape::{self, MailFile};
use super::store::{self, AtServer, Provider};
use super::{outlook, shown};
use crate::AppState;

type Answer<T> = std::result::Result<T, MailError>;

/// The largest file PM fetches. No mail provider lets a mail be larger.
const MOST: usize = 50 * 1024 * 1024;

const NOT_THE_SAME: MailError =
    MailError::Failed("This mail's files look different now. Open the mail again.");

/// Fetch files of a mail, by their places in `known`, the list PM has of them. All of them or none.
pub async fn fetch(
    app: &AppHandle,
    at: &AtServer,
    known: &[MailFile],
    wanted: &[usize],
) -> Answer<Vec<Vec<u8>>> {
    let account = {
        let state = app.state::<AppState>();
        let conn = state.conn().map_err(|_| MailError::StoreChanged)?;
        let account = store::account(&conn, &at.source_id).ok().flatten();
        account.ok_or(MailError::Gone)?
    };
    if account.refused {
        return Err(MailError::SignedOut);
    }
    match (account.provider, &at.remote_id) {
        (Provider::Gmail, Some(id)) => {
            of_gmail(&mut super::gmail_client(&account), id, known, wanted).await
        }
        (Provider::Outlook, Some(id)) => {
            of_outlook(&super::outlook_client(&account), id, known, wanted).await
        }
        (Provider::Gmail | Provider::Outlook, None) => Err(MailError::Gone),
        (Provider::Icloud | Provider::Server, _) => {
            let mut client = super::signed_in(&account).await?;
            let got = of_icloud(&mut client, at, known, wanted).await?;
            client.logout().await;
            Ok(got)
        }
    }
}

/// Those of the server's list that are wanted, if it is the list the person saw.
fn pick<T>(there: Vec<(MailFile, T)>, known: &[MailFile], wanted: &[usize]) -> Answer<Vec<T>> {
    let mut there: Vec<Option<(MailFile, T)>> = there.into_iter().map(Some).collect();
    wanted
        .iter()
        .map(|&n| {
            let (file, place) = there
                .get_mut(n)
                .and_then(Option::take)
                .ok_or(NOT_THE_SAME)?;
            if known.get(n).is_none_or(|k| k.name != file.name) {
                return Err(NOT_THE_SAME);
            }
            if file.size > MOST as u64 {
                return Err(TOO_LARGE);
            }
            Ok(place)
        })
        .collect()
}

async fn of_gmail<A: gmail::Ask>(
    client: &mut gmail::Client<A>,
    id: &str,
    known: &[MailFile],
    wanted: &[usize],
) -> Answer<Vec<Vec<u8>>> {
    let there = client.mail(id, gmail::Much::Whole).await?.files();
    let mut out = Vec::new();
    for piece in pick(there, known, wanted)? {
        out.push(match piece {
            Some(piece) => gmail_mail::file(&shown::whole(client, id, Asked::File, piece).await?)
                .ok_or(NOT_THE_SAME)?,
            // An empty file has no piece.
            None => Vec::new(),
        });
    }
    Ok(out)
}

async fn of_outlook<A: outlook::Ask>(
    client: &outlook::Client<A>,
    id: &str,
    known: &[MailFile],
    wanted: &[usize],
) -> Answer<Vec<Vec<u8>>> {
    let there = client.files(id).await?;
    let mut out = Vec::new();
    for file in pick(there, known, wanted)? {
        out.push(client.file(id, &file).await?);
    }
    Ok(out)
}

async fn of_icloud<W: Wire>(
    client: &mut Client<W>,
    at: &AtServer,
    known: &[MailFile],
    wanted: &[usize],
) -> Answer<Vec<Vec<u8>>> {
    // In another life of the folder the number is another mail's.
    if Some(client.examine(&at.path).await?) != at.uid_validity {
        return Err(MailError::Gone);
    }
    let there = client
        .heads(&[at.uid])
        .await?
        .iter()
        .find(|f| f.uid() == Some(at.uid))
        .and_then(|f| f.get("BODYSTRUCTURE"))
        .map(shape::files)
        .ok_or(MailError::Gone)?;
    let there = there.into_iter().map(|p| (p.file.clone(), p)).collect();
    let mut out = Vec::new();
    for file in pick(there, known, wanted)? {
        // As letters a file is a third larger, and has line ends.
        let bytes = client.whole(at.uid, &file.part, MOST / 2 * 3).await?;
        out.push(undone(&file.encoding, bytes).ok_or(DIDNT_UNDERSTAND)?);
    }
    Ok(out)
}

/// The bytes behind the way they were written for the mail.
fn undone(encoding: &str, mut bytes: Vec<u8>) -> Option<Vec<u8>> {
    match encoding {
        "base64" => {
            bytes.retain(|b| !b.is_ascii_whitespace());
            STANDARD.decode(bytes).ok()
        }
        "quoted-printable" => {
            let undone = mail_parser::Encoding::QuotedPrintable.decode(&bytes);
            Some(undone.into_owned())
        }
        _ => Some(bytes),
    }
}

/// A file's name as one the computer can have: no folder in it, nothing hidden, and not one of the few names
/// Windows keeps for itself. What it ends in stays, as that says what it is.
pub fn plain_name(name: &str) -> String {
    let name: String = name
        .chars()
        .map(|c| match c {
            '/' | '\\' | ':' | '*' | '?' | '"' | '<' | '>' | '|' => '_',
            c if c.is_control() => '_',
            c => c,
        })
        .collect();
    let name = name
        .trim_start_matches(['.', ' '])
        .trim_end_matches(['.', ' ']);
    let (stem, end) = match name.rsplit_once('.') {
        Some((stem, end)) if end.chars().count() <= 12 => (stem, format!(".{end}")),
        _ => (name, String::new()),
    };
    // As long as every disk takes, in letters of any alphabet.
    let mut stem = stem.to_string();
    while stem.len() > 180 {
        stem.pop();
    }
    let first = stem
        .split('.')
        .next()
        .unwrap_or_default()
        .to_ascii_uppercase();
    let kept = ["CON", "PRN", "AUX", "NUL"].contains(&first.as_str())
        || ["COM", "LPT"].iter().any(|k| {
            first
                .strip_prefix(k)
                .is_some_and(|n| n.len() == 1 && n.as_bytes()[0].is_ascii_digit())
        });
    match (stem.is_empty(), kept) {
        (true, _) => format!("File{end}"),
        (_, true) => format!("_{stem}{end}"),
        _ => format!("{stem}{end}"),
    }
}

/// Write a file of a mail where the person said, marked as one that came from somebody else: Windows and
/// macOS then ask before they run it.
pub fn write(to: &std::path::Path, bytes: &[u8]) -> std::io::Result<()> {
    crate::vault::write_atomic(to, bytes)?;
    // A disk that can't hold the mark (a memory stick) holds the file all the same.
    mark(to);
    Ok(())
}

#[cfg(windows)]
fn mark(file: &std::path::Path) {
    let mut stream = file.as_os_str().to_owned();
    stream.push(":Zone.Identifier");
    let _ = std::fs::write(stream, "[ZoneTransfer]\r\nZoneId=3\r\n");
}

#[cfg(target_os = "macos")]
fn mark(file: &std::path::Path) {
    use std::os::unix::ffi::OsStrExt;
    let Ok(path) = std::ffi::CString::new(file.as_os_str().as_bytes()) else {
        return;
    };
    let value = format!("0081;{:x};PM;", chrono::Utc::now().timestamp());
    // SAFETY: both names end in a zero byte and `value` is `value.len()` bytes long, all alive for the call,
    // which keeps none of them.
    unsafe {
        libc::setxattr(
            path.as_ptr(),
            c"com.apple.quarantine".as_ptr(),
            value.as_ptr().cast(),
            value.len(),
            0,
            0,
        );
    }
}

#[cfg(not(any(windows, target_os = "macos")))]
fn mark(_: &std::path::Path) {}

#[cfg(test)]
#[path = "files_tests.rs"]
mod tests;
