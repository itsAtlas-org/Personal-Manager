// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

//! The only code that changes a file or a document in the person's Google Drive (a backup's own folder is
//! `backup::gdrive`'s).
//!
//! A Google Doc is changed by its own API, which carries out a batch whole or not at all and refuses it
//! when the document isn't the one the batch was made for (`requiredRevisionId`). A file is uploaded as a
//! new version of itself. Drive has no such check for that, so PM asks once more, right before, whether the
//! file is still the one it read; Drive keeps the version before in the file's history either way.

use chrono::{DateTime, Utc};
use reqwest::{Client, RequestBuilder, StatusCode};
use serde_json::{json, Value};

use super::{kind_of, Doc, DocAbout, Files, Held, Home, Wrote};
use crate::error::{Error, Result};
use crate::google::{self, SendPolicy};
use crate::google_refusal::GoogleRefusal;

const API: &str = "https://www.googleapis.com";
const DOCS_API: &str = "https://docs.googleapis.com";
/// The most PM downloads of one file, as for the reader.
const MAX_BYTES: usize = 25 * 1024 * 1024;
const ABOUT: &str = "id,name,mimeType,trashed,md5Checksum,headRevisionId,resourceKey,\
                     modifiedTime,capabilities(canEdit,canModifyContent)";

const ONLY_READ: &str = "You can only read this file in Google Drive, so PM can't change it.";
const IN_THE_BIN: &str = "This file is in Google Drive's bin. Put it back to edit it.";

/// One file or document, and the sign-in that reaches it.
pub(crate) struct InDrive {
    pub token_key: String,
    pub id: String,
}

/// What Drive says of a file, without its content.
struct About {
    name: String,
    mime: String,
    /// `<id>/<key>`, for one shared by a link that wants it.
    resource_key: Option<String>,
    version: String,
    locked: Option<&'static str>,
    changed_at: Option<DateTime<Utc>>,
}

fn about(id: &str, said: &Value) -> About {
    let text = |key: &str| said[key].as_str().unwrap_or_default().to_string();
    let may = |what: &str| said["capabilities"][what] != false;
    About {
        name: text("name"),
        mime: text("mimeType"),
        resource_key: said["resourceKey"]
            .as_str()
            .map(|key| format!("{id}/{key}")),
        version: format!("{} {}", text("headRevisionId"), text("md5Checksum")),
        locked: if said["trashed"] == true {
            Some(IN_THE_BIN)
        } else if may("canEdit") && may("canModifyContent") {
            None
        } else {
            Some(ONLY_READ)
        },
        changed_at: text("modifiedTime").parse().ok(),
    }
}

fn comments_in(said: &Value) -> u64 {
    let all = |of: &Value| of.as_array().cloned().unwrap_or_default();
    let open = all(&said["comments"]);
    let open = open
        .iter()
        .filter(|one| one["resolved"] != true && one["deleted"] != true);
    open.map(|one| {
        let replies = all(&one["replies"]);
        1 + replies.iter().filter(|r| r["deleted"] != true).count() as u64
    })
    .sum()
}

/// Whether an address a Google Doc gives for one of its pictures is Google's. It needs no sign-in, and is
/// given none.
fn is_a_picture_of_googles(url: &reqwest::Url) -> bool {
    url.scheme() == "https"
        && url.username().is_empty()
        && url.password().is_none()
        && url.port().is_none()
        && url.host_str().is_some_and(|host| {
            let host = host.to_ascii_lowercase();
            host == "docs.google.com" || host.ends_with(".googleusercontent.com")
        })
}

/// A picture of a Google Doc. `None` when it is too large, or Google doesn't give it.
pub(crate) async fn picture(address: &str, most: usize) -> Result<Option<Vec<u8>>> {
    let Some(url) = reqwest::Url::parse(address)
        .ok()
        .filter(is_a_picture_of_googles)
    else {
        return Ok(None);
    };
    let to_google = |attempt: reqwest::redirect::Attempt<'_>| {
        if attempt.previous().len() < 4 && is_a_picture_of_googles(attempt.url()) {
            attempt.follow()
        } else {
            attempt.stop()
        }
    };
    let client = Client::builder()
        .connect_timeout(std::time::Duration::from_secs(30))
        .timeout(std::time::Duration::from_secs(120))
        .redirect(reqwest::redirect::Policy::custom(to_google))
        .build()?;
    let mut answer = client.get(url).send().await?;
    if !answer.status().is_success() {
        return Ok(None);
    }
    let mut bytes = Vec::new();
    while let Some(part) = answer.chunk().await? {
        if bytes.len() + part.len() > most {
            return Ok(None);
        }
        bytes.extend_from_slice(&part);
    }
    Ok(Some(bytes))
}

fn with_key(asked: RequestBuilder, key: Option<&str>) -> RequestBuilder {
    match key {
        Some(key) => asked.header("X-Goog-Drive-Resource-Keys", key),
        None => asked,
    }
}

/// The two requests of an upload: the first says what comes and answers with an address, the second
/// brings it there.
fn begin_upload(
    client: &Client,
    bearer: &str,
    api: &str,
    id: &str,
    mime: &str,
    size: usize,
    key: Option<&str>,
) -> RequestBuilder {
    let asked = client
        .patch(format!("{api}/upload/drive/v3/files/{id}"))
        .query(&[("uploadType", "resumable"), ("supportsAllDrives", "true")])
        .bearer_auth(bearer)
        .header("X-Upload-Content-Type", mime)
        .header("X-Upload-Content-Length", size.to_string())
        .json(&json!({}));
    with_key(asked, key)
}

fn ask_changes(
    client: &Client,
    bearer: &str,
    api: &str,
    id: &str,
    requests: &Value,
    revision: &str,
) -> RequestBuilder {
    client
        .post(format!("{api}/v1/documents/{id}:batchUpdate"))
        .bearer_auth(bearer)
        .json(&json!({
            "requests": requests,
            "writeControl": { "requiredRevisionId": revision },
        }))
}

/// Whether a refused batch was refused because the document has moved on.
fn moved_on(status: StatusCode, reply: &str) -> bool {
    status == StatusCode::BAD_REQUEST && reply.to_ascii_lowercase().contains("revision")
}

/// A client for a request that carries a whole file.
fn client() -> Result<Client> {
    Ok(Client::builder()
        .connect_timeout(std::time::Duration::from_secs(30))
        .timeout(std::time::Duration::from_secs(300))
        .build()?)
}

/// A refusal as an error, noted in the log by its status and reason codes only.
async fn refused(answer: reqwest::Response) -> Error {
    let status = answer.status();
    let asked = answer.url().clone();
    let refusal =
        GoogleRefusal::new(status, &answer.text().await.unwrap_or_default()).asked_of(&asked);
    eprintln!("{}", refusal.log_line());
    Error::Google(refusal)
}

impl InDrive {
    /// How many comments are still open, their answers included. At most a hundred threads are counted.
    pub(crate) async fn comments(&self) -> Result<u64> {
        let url = format!(
            "{API}/drive/v3/files/{}/comments?pageSize=100&fields=comments(resolved,deleted,replies(deleted))",
            self.id
        );
        Ok(comments_in(
            &google::authorized_get(&self.token_key, &url).await?,
        ))
    }

    async fn about(&self) -> Result<About> {
        let url = format!(
            "{API}/drive/v3/files/{}?fields={ABOUT}&supportsAllDrives=true",
            self.id
        );
        Ok(about(
            &self.id,
            &google::authorized_get(&self.token_key, &url).await?,
        ))
    }
}

impl Files for InDrive {
    fn home(&self) -> Home {
        Home::GoogleDrive
    }

    async fn read(&self) -> Result<Held> {
        let about = InDrive::about(self).await?;
        let url = format!(
            "{API}/drive/v3/files/{}?alt=media&supportsAllDrives=true",
            self.id
        );
        let bytes = google::authorized_get_bytes_with_keys(
            &self.token_key,
            &url,
            MAX_BYTES,
            about.resource_key.as_deref(),
        )
        .await?;
        Ok(Held {
            kind: kind_of(&about.name, &about.mime),
            mime: about.mime,
            bytes,
            version: about.version,
            locked: about.locked,
            changed_at: about.changed_at,
        })
    }

    async fn write(&self, held: &Held, bytes: Vec<u8>) -> Result<Wrote> {
        let client = client()?;
        let about = InDrive::about(self).await?;
        if about.version != held.version || about.locked.is_some() {
            return Ok(Wrote::Changed);
        }
        let begun = google::authorized_send_with(
            &client,
            &self.token_key,
            SendPolicy::INTERACTIVE,
            |c, bearer| {
                begin_upload(
                    c,
                    bearer,
                    API,
                    &self.id,
                    &held.mime,
                    bytes.len(),
                    about.resource_key.as_deref(),
                )
            },
        )
        .await
        // Nothing of the file has gone yet, so a broken connection here is a plain failure.
        .map_err(nothing_sent)?;
        if !begun.status().is_success() {
            return Err(refused(begun).await);
        }
        let session = begun
            .headers()
            .get(reqwest::header::LOCATION)
            .and_then(|at| at.to_str().ok())
            .filter(|at| google::is_google_api_url(at))
            .map(String::from)
            .ok_or_else(|| Error::Other("Google Drive didn't take the file.".into()))?;
        // The address is the permission: the upload it names is this one's alone.
        let done = client
            .put(session)
            .header(reqwest::header::CONTENT_TYPE, &held.mime)
            .body(bytes)
            .send()
            .await?;
        if !done.status().is_success() {
            return Err(refused(done).await);
        }
        Ok(Wrote::Done)
    }
}

/// An error of a request before the one that changes anything.
pub(super) fn nothing_sent(e: Error) -> Error {
    match e {
        Error::Http(_) => Error::Other(
            "PM couldn't reach the file, so nothing was saved. Check your connection and try again."
                .into(),
        ),
        e => e,
    }
}

impl Doc for InDrive {
    async fn about(&self) -> Result<DocAbout> {
        let about = InDrive::about(self).await?;
        Ok(DocAbout {
            locked: about.locked,
            changed_at: about.changed_at,
        })
    }

    async fn read(&self) -> Result<Value> {
        let url = format!(
            "{DOCS_API}/v1/documents/{}?includeTabsContent=true\
             &suggestionsViewMode=SUGGESTIONS_INLINE",
            self.id
        );
        google::authorized_get(&self.token_key, &url).await
    }

    async fn change(&self, requests: &Value, revision: &str) -> Result<Wrote> {
        let answer = google::authorized_send_with(
            &client()?,
            &self.token_key,
            SendPolicy::INTERACTIVE,
            |c, bearer| ask_changes(c, bearer, DOCS_API, &self.id, requests, revision),
        )
        .await?;
        let status = answer.status();
        if status.is_success() {
            return Ok(Wrote::Done);
        }
        let asked = answer.url().clone();
        let reply = answer.text().await.unwrap_or_default();
        if moved_on(status, &reply) {
            return Ok(Wrote::Changed);
        }
        let refusal = GoogleRefusal::new(status, &reply).asked_of(&asked);
        eprintln!("{}", refusal.log_line());
        Err(Error::Google(refusal))
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::direct_test_support::{serve, Reply};

    #[test]
    fn what_drive_says_of_a_file() {
        let said = json!({
            "name": "Plan.docx", "mimeType": "m", "resourceKey": "0-k", "headRevisionId": "r",
            "md5Checksum": "h", "modifiedTime": "2027-01-01T10:00:00.000Z", "capabilities": { "canEdit": true, "canModifyContent": true },
        });
        let open = about("F", &said);
        assert_eq!(open.locked, None);
        assert_eq!(open.version, "r h");
        assert_eq!(open.changed_at, "2027-01-01T10:00:00Z".parse().ok());
        assert_eq!(open.resource_key.as_deref(), Some("F/0-k"));
        for (more, why) in [
            (json!({ "capabilities": { "canEdit": false } }), ONLY_READ),
            (
                json!({ "capabilities": { "canEdit": true, "canModifyContent": false } }),
                ONLY_READ,
            ),
            (json!({ "trashed": true }), IN_THE_BIN),
        ] {
            assert_eq!(about("F", &more).locked, Some(why));
        }
    }

    #[test]
    fn open_comments_are_counted_with_their_answers() {
        let said = json!({ "comments": [
            { "replies": [{}, { "deleted": true }] }, { "resolved": true, "replies": [{}] }, { "deleted": true }, {},
        ] });
        assert_eq!(comments_in(&said), 3);
        assert_eq!(comments_in(&json!({})), 0);
    }

    #[test]
    fn a_picture_is_only_asked_of_google() {
        let is = |url: &str| is_a_picture_of_googles(&reqwest::Url::parse(url).unwrap());
        assert!(is("https://lh7-rt.googleusercontent.com/docsz/AD_4?key=x"));
        for other in [
            "http://lh7-rt.googleusercontent.com/x",
            "https://googleusercontent.com.example.org/x",
            "https://a@lh3.googleusercontent.com/x",
            "https://lh3.googleusercontent.com:8443/x",
            "https://127.0.0.1/x",
        ] {
            assert!(!is(other), "{other}");
        }
    }

    #[tokio::test]
    async fn a_batch_names_the_version_it_was_made_for() {
        let (api, seen) = serve(vec![Reply::Http(200, "{}".into())]);
        let requests = json!([{ "insertText": { "text": "x" } }]);
        ask_changes(&Client::new(), "T", &api, "D1", &requests, "rev-7")
            .send()
            .await
            .unwrap();
        let sent = seen.lock().unwrap()[0].clone();
        assert_eq!(sent.path, "/v1/documents/D1:batchUpdate");
        assert_eq!(sent.header("authorization"), Some("Bearer T"));
        assert_eq!(
            sent.json(),
            json!({ "requests": requests, "writeControl": { "requiredRevisionId": "rev-7" } })
        );
    }

    #[test]
    fn a_batch_for_an_older_version_is_told_from_a_bad_one() {
        let moved = "The required revision ID 'A' does not match the latest revision.";
        assert!(moved_on(StatusCode::BAD_REQUEST, moved));
        assert!(!moved_on(StatusCode::FORBIDDEN, moved));
        assert!(!moved_on(
            StatusCode::BAD_REQUEST,
            "Invalid requests[0].insertText"
        ));
    }

    #[tokio::test]
    async fn an_upload_is_a_new_version_of_the_same_file() {
        let (api, seen) = serve(vec![Reply::Http(200, "{}".into())]);
        begin_upload(
            &Client::new(),
            "T",
            &api,
            "F1",
            "text/plain",
            12,
            Some("F1/k"),
        )
        .send()
        .await
        .unwrap();
        let sent = seen.lock().unwrap()[0].clone();
        assert_eq!(
            sent.path,
            "/upload/drive/v3/files/F1?uploadType=resumable&supportsAllDrives=true"
        );
        assert_eq!(sent.header("x-upload-content-type"), Some("text/plain"));
        assert_eq!(sent.header("x-upload-content-length"), Some("12"));
        assert_eq!(sent.header("x-goog-drive-resource-keys"), Some("F1/k"));
        // No name, no folder: only the content changes.
        assert_eq!(sent.json(), json!({}));
    }
}
