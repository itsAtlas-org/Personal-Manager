// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

//! The places cloud files are read from, as the copies and the reader ask them: one account of Google Drive
//! or OneDrive, and one file in it. A provider's own questions stay in its module.

use futures_util::future::{Either, TryFutureExt};
use futures_util::Stream;
use rusqlite::Connection;
use tauri::AppHandle;

use crate::error::{Error, Result};
use crate::file_reading::How;
use crate::readers::ReadText;
use crate::{drive, onedrive, AppState};

/// The places of cloud files in `document_locations l`.
pub(super) const IN_THE_CLOUD: &str =
    "(l.source_id LIKE 'gdrive:%' OR l.source_id LIKE 'onedrive:%')";

/// The account a place is read with, as `connector_sources` names it, whether or not it is connected.
pub(super) fn account_id_of(conn: &Connection, source_id: &str) -> Result<Option<String>> {
    if let Some(email) = onedrive::account_of(source_id) {
        return Ok(Some(onedrive::account_id(&email)));
    }
    Ok(drive::account_for_source(conn, source_id)?.map(|email| drive::account_id(&email)))
}

/// Every connected account that reaches a place.
pub fn reached_by(conn: &Connection, source_id: &str) -> Result<Vec<String>> {
    if let Some(email) = onedrive::account_of(source_id) {
        let mut all = onedrive::list_accounts(conn)?;
        all.retain(|account| account.email == email);
        return Ok(all.into_iter().map(|account| account.id).collect());
    }
    drive::accounts_reaching(conn, source_id)
}

/// Whether other people's files are what this place is among.
pub(super) fn is_shared(source_id: &str) -> bool {
    drive::swm_root_of(source_id).is_some()
}

/// An account's sign-in, and where it leads.
#[derive(Clone, Debug, PartialEq, Eq)]
pub enum Source {
    Google(String),
    OneDrive(String),
}

/// A file as its provider describes it now.
#[derive(Clone, Debug)]
pub enum Remote {
    Google(drive::DriveFile),
    OneDrive(onedrive::DriveItem),
}

/// How a file is got to be kept.
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct Plan {
    /// The type its provider writes it out as. `None`: it is downloaded as it is.
    pub export: Option<&'static str>,
    pub ext: String,
}

impl Source {
    pub(super) fn of_account(account_id: &str) -> Option<Self> {
        if let Some(email) = account_id.strip_prefix("gdrive:") {
            return Some(Self::Google(drive::account_token_key(email)));
        }
        let email = account_id.strip_prefix("onedrive:")?;
        Some(Self::OneDrive(onedrive::account_token_key(email)))
    }

    /// The source of a place, and the file's id there. `None` when PM has no account that reads it.
    pub fn of_place(conn: &Connection, source_id: &str) -> Result<Option<(Self, String)>> {
        let Some((_, id)) = source_id.rsplit_once(':') else {
            return Ok(None);
        };
        let source = account_id_of(conn, source_id)?.and_then(|id| Self::of_account(&id));
        Ok(source.map(|source| (source, id.to_string())))
    }

    /// What people call it.
    pub fn name(&self) -> &'static str {
        match self {
            Self::Google(_) => "Google Drive",
            Self::OneDrive(_) => "OneDrive",
        }
    }

    pub async fn file(&self, id: &str) -> Result<Remote> {
        Ok(match self {
            Self::Google(key) => Remote::Google(drive::fetch_file(key, id).await?),
            Self::OneDrive(key) => Remote::OneDrive(onedrive::fetch_item(key, id).await?),
        })
    }

    /// A file for the reader, with its extension. `None` when PM has no formatted view of its kind.
    pub async fn show(&self, file: &Remote) -> Result<Option<(Vec<u8>, String)>> {
        match (self, file) {
            (Self::Google(key), Remote::Google(file)) => drive::fetch_to_show(key, file).await,
            (Self::OneDrive(key), Remote::OneDrive(item)) => {
                onedrive::fetch_to_show(key, item).await
            }
            _ => Err(mixed_up()),
        }
    }

    /// The text PM indexes of a file.
    pub async fn text(
        &self,
        state: &AppState,
        file: &Remote,
        how: &How,
    ) -> Result<Option<ReadText>> {
        match (self, file) {
            (Self::Google(key), Remote::Google(file)) => {
                drive::fetch_body(state, key, file, how).await
            }
            (Self::OneDrive(key), Remote::OneDrive(item)) => {
                onedrive::fetch_body(state, key, item, how).await
            }
            _ => Err(mixed_up()),
        }
    }

    /// A file as its provider writes it out ([`Plan::export`]).
    pub(super) async fn export(&self, file: &Remote, export: &str) -> Result<Vec<u8>> {
        match (self, file) {
            (Self::Google(key), Remote::Google(file)) => {
                drive::export_to_keep(key, file, export).await
            }
            _ => Err(mixed_up()),
        }
    }

    /// A file of any size from its byte `from` on, as it arrives.
    pub(super) async fn download(
        &self,
        file: &Remote,
        from: u64,
    ) -> Result<impl Stream<Item = Result<Vec<u8>>> + Unpin> {
        match (self, file) {
            (Self::Google(key), Remote::Google(file)) => {
                drive::download(key, file, from).map_ok(Either::Left).await
            }
            (Self::OneDrive(key), Remote::OneDrive(item)) => {
                onedrive::download(key, item, from)
                    .map_ok(Either::Right)
                    .await
            }
            _ => Err(mixed_up()),
        }
    }

    /// What is kept beside the file itself ([`super::Copy::beside`]). `None` when there is nothing, or it
    /// can't be had: the copy is worth keeping without it.
    pub(super) async fn beside(
        &self,
        app: &AppHandle,
        source_id: &str,
        file: &Remote,
    ) -> Option<Vec<u8>> {
        match (self, file) {
            (Self::Google(_), Remote::Google(file)) if file.is_google_doc() => {
                crate::commands::doc_to_edit(app, source_id).await
            }
            (Self::OneDrive(key), Remote::OneDrive(item)) => onedrive::as_pdf(key, item).await,
            _ => None,
        }
    }
}

fn mixed_up() -> Error {
    Error::Other("That file isn't in this account.".into())
}

impl Remote {
    pub(super) fn id(&self) -> &str {
        match self {
            Self::Google(file) => &file.id,
            Self::OneDrive(item) => &item.id,
        }
    }

    pub fn name(&self) -> &str {
        match self {
            Self::Google(file) => &file.name,
            Self::OneDrive(item) => &item.name,
        }
    }

    pub fn mime(&self) -> &str {
        match self {
            Self::Google(file) => &file.mime_type,
            Self::OneDrive(item) => &item.mime_type,
        }
    }

    pub fn size(&self) -> Option<u64> {
        let size = match self {
            Self::Google(file) => file.size_bytes,
            Self::OneDrive(item) => item.size,
        };
        size.map(i64::unsigned_abs)
    }

    /// The source's word for what is in it now, as the sync writes it down.
    pub fn version(&self) -> Option<String> {
        match self {
            Self::Google(file) => file.content_hash(),
            Self::OneDrive(item) => item.content_hash(),
        }
    }

    /// Whether what [`Source::show`] gave is what PM keeps of it. Otherwise only [`super::fetch`] can.
    pub fn kept_as_shown(&self, ext: &str) -> bool {
        match self {
            Self::Google(_) => true,
            Self::OneDrive(item) => onedrive::keep_ext(item) == ext,
        }
    }

    /// The provider makes a file of a document of its own: what arrives isn't the source's.
    pub fn is_written_out(&self) -> bool {
        matches!(self, Self::Google(file) if file.md5.is_none())
    }

    pub(super) fn may_be_downloaded(&self) -> bool {
        !matches!(self, Self::Google(file) if file.can_download == Some(false))
    }

    /// `None` for what has no file.
    pub(super) fn plan(&self) -> Option<Plan> {
        match self {
            Self::Google(file) => drive::keep_plan(file).map(|(export, ext)| Plan { export, ext }),
            Self::OneDrive(item) => item.is_file.then(|| Plan {
                export: None,
                ext: onedrive::keep_ext(item),
            }),
        }
    }
}

// --- what an error says ---------------------------------------------------------------------------

/// The provider wants to be asked later.
pub(crate) fn asks_to_wait(e: &Error) -> bool {
    let words = e.technical();
    drive::is_rate_limited(e)
        || onedrive::is_throttled(e)
        || words.contains("(429")
        || words.contains("(503")
}

/// The sign-in isn't good any more.
pub(crate) fn is_signed_out(e: &Error) -> bool {
    matches!(e, Error::Reauth(_)) || e.technical().contains("(401")
}

/// The file isn't there any more.
pub(crate) fn is_gone(e: &Error) -> bool {
    drive::is_item_missing(e) || e.technical().contains("(410")
}

/// The provider won't give or change this one file.
pub(crate) fn is_refused(e: &Error) -> bool {
    !asks_to_wait(e) && (is_gone(e) || onedrive::is_item_unfetchable(e))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn an_account_says_where_its_files_are() {
        let of = |id: &str| Source::of_account(id);
        assert!(matches!(of("gdrive:a@b.com"), Some(Source::Google(_))));
        assert!(matches!(of("onedrive:a@b.com"), Some(Source::OneDrive(_))));
        assert_eq!(of("icloud:a@b.com"), None);
    }

    #[test]
    fn what_either_provider_answers_is_told_apart() {
        let error = |words: &str| Error::Other(format!("Microsoft Graph request failed {words}"));
        let busy = error("(403 Forbidden): activityLimitReached");
        assert!(asks_to_wait(&busy) && !is_refused(&busy));
        assert!(asks_to_wait(&error("(429 Too Many Requests): ")));
        assert!(is_refused(&error("(403 Forbidden): accessDenied")));
        assert!(is_gone(&error("(404 Not Found): itemNotFound")));
        assert!(is_signed_out(&error("(401 Unauthorized): ")));
        assert!(!is_refused(&error("(500 Internal Server Error): ")));
    }
}
