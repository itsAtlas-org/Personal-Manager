// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

//! The only code that changes a file in the person's OneDrive. The new version is uploaded in a session
//! of its own, which is asked for with the version PM read (`If-Match`): Microsoft documents that check
//! for a session, and refuses one for a file that has moved on.

use reqwest::{Client, RequestBuilder, StatusCode};
use serde_json::{json, Value};

use super::drive_io::nothing_sent;
use super::{kind_of, Files, Held, Home, Wrote};
use crate::error::{Error, Result};
use crate::google::SendPolicy;
use crate::microsoft;

const MAX_BYTES: usize = 25 * 1024 * 1024;

const IN_USE: &str =
    "This file is open in Word, which keeps others from saving it. Close it there, then save again.";

/// One file, and the sign-in that reaches it.
pub(crate) struct InOneDrive {
    pub token_key: String,
    pub id: String,
}

fn item_url(id: &str) -> String {
    format!("{}/me/drive/items/{id}", microsoft::GRAPH_API)
}

fn begin_upload(client: &Client, bearer: &str, url: &str, version: &str) -> RequestBuilder {
    client
        .post(url)
        .bearer_auth(bearer)
        .header(reqwest::header::IF_MATCH, version)
        .json(&json!({ "item": { "@microsoft.graph.conflictBehavior": "replace" } }))
}

/// The address it answers with holds its own permission, so the sign-in stays out of this one.
fn bring(client: &Client, to: &str, bytes: Vec<u8>) -> RequestBuilder {
    let size = bytes.len();
    client
        .put(to)
        .header(
            reqwest::header::CONTENT_RANGE,
            format!("bytes 0-{}/{size}", size.saturating_sub(1)),
        )
        .body(bytes)
}

/// What a refusal means, when it means one of two things a person can do something about.
fn told(status: StatusCode) -> Option<Wrote> {
    match status {
        StatusCode::PRECONDITION_FAILED | StatusCode::CONFLICT => Some(Wrote::Changed),
        StatusCode::LOCKED => Some(Wrote::InUse(IN_USE)),
        _ => None,
    }
}

async fn refused(answer: reqwest::Response) -> Result<Wrote> {
    let status = answer.status();
    if let Some(wrote) = told(status) {
        return Ok(wrote);
    }
    eprintln!("microsoft: a file upload was refused ({status})");
    let words = answer.text().await.unwrap_or_default();
    Err(Error::Other(why_not(status, &words)))
}

/// A refusal in words. They keep the status or the reason that tells one that may pass from one that won't
/// (`file_copies::source`).
fn why_not(status: StatusCode, words: &str) -> String {
    if status == StatusCode::INSUFFICIENT_STORAGE || words.contains("quotaLimitReached") {
        return "This OneDrive is full (quotaLimitReached), so nothing was saved there.".into();
    }
    if words.contains("activityLimitReached") {
        return "OneDrive is busy (activityLimitReached), so nothing was saved there.".into();
    }
    if status == StatusCode::FORBIDDEN {
        return format!(
            "Microsoft doesn't let you change this file ({status}), so nothing was saved."
        );
    }
    format!("OneDrive didn't take the file ({status}), so nothing was saved.")
}

impl Files for InOneDrive {
    fn home(&self) -> Home {
        Home::OneDrive
    }

    async fn read(&self) -> Result<Held> {
        let url = item_url(&self.id);
        // The version first: a change after it makes the write fail, never go through unseen.
        let said = microsoft::authorized_get(
            &self.token_key,
            &format!("{url}?$select=id,name,eTag,file,lastModifiedDateTime"),
        )
        .await?;
        let text = |v: &Value| v.as_str().unwrap_or_default().to_string();
        let mime = text(&said["file"]["mimeType"]);
        let content = format!("{url}/content");
        Ok(Held {
            kind: kind_of(&text(&said["name"]), &mime),
            mime,
            bytes: microsoft::authorized_get_bytes(&self.token_key, &content, MAX_BYTES).await?,
            version: text(&said["eTag"]),
            locked: None,
            changed_at: text(&said["lastModifiedDateTime"]).parse().ok(),
        })
    }

    async fn write(&self, held: &Held, bytes: Vec<u8>) -> Result<Wrote> {
        if held.version.is_empty() {
            return Err(Error::Other(
                "OneDrive didn't say which version of this file it is, so PM can't change it safely."
                    .into(),
            ));
        }
        if bytes.is_empty() {
            // An upload has at least one byte.
            return Err(Error::Other(
                "OneDrive can't take an empty file from PM, so nothing was saved.".into(),
            ));
        }
        let client = Client::builder()
            .connect_timeout(std::time::Duration::from_secs(30))
            .timeout(std::time::Duration::from_secs(300))
            .build()?;
        let url = format!("{}/createUploadSession", item_url(&self.id));
        let begun = microsoft::file_request(
            &client,
            &self.token_key,
            SendPolicy::INTERACTIVE,
            &url,
            |c, bearer| begin_upload(c, bearer, &url, &held.version),
        )
        .await
        .map_err(nothing_sent)?;
        if !begun.status().is_success() {
            return refused(begun).await;
        }
        let said: Value = begun.json().await.map_err(|e| nothing_sent(e.into()))?;
        let to = said["uploadUrl"]
            .as_str()
            .filter(|to| to.starts_with("https://"))
            .ok_or_else(|| Error::Other("OneDrive didn't take the file.".into()))?;
        let done = bring(&client, to, bytes).send().await?;
        if !done.status().is_success() {
            return refused(done).await;
        }
        Ok(Wrote::Done)
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::direct_test_support::{serve, Reply};

    #[tokio::test]
    async fn an_upload_names_the_version_it_replaces_and_only_the_first_request_is_signed() {
        let (api, seen) = serve(vec![
            Reply::Http(200, "{}".into()),
            Reply::Http(201, "{}".into()),
        ]);
        let client = Client::new();
        let url = format!("{api}/me/drive/items/I/createUploadSession");
        begin_upload(&client, "T", &url, "\"{A},4\"")
            .send()
            .await
            .unwrap();
        bring(&client, &format!("{api}/up/1"), b"hello".to_vec())
            .send()
            .await
            .unwrap();
        let sent = seen.lock().unwrap().clone();
        assert_eq!(sent[0].header("if-match"), Some("\"{A},4\""));
        assert_eq!(sent[0].header("authorization"), Some("Bearer T"));
        assert_eq!(sent[1].header("content-range"), Some("bytes 0-4/5"));
        assert_eq!(sent[1].header("authorization"), None);
        assert_eq!(sent[1].body, "hello");
    }

    #[test]
    fn a_refusal_says_what_can_be_done() {
        assert_eq!(told(StatusCode::PRECONDITION_FAILED), Some(Wrote::Changed));
        assert_eq!(told(StatusCode::LOCKED), Some(Wrote::InUse(IN_USE)));
        assert_eq!(told(StatusCode::FORBIDDEN), None);
    }

    #[test]
    fn a_refusal_that_passes_is_told_from_one_that_doesnt() {
        use crate::file_copies::source::{asks_to_wait, is_refused};
        let said = |status, words: &str| Error::Other(why_not(status, words));
        let full = said(StatusCode::INSUFFICIENT_STORAGE, "");
        let busy = said(StatusCode::FORBIDDEN, r#"{"code":"activityLimitReached"}"#);
        let never = said(StatusCode::FORBIDDEN, r#"{"code":"accessDenied"}"#);
        assert!(asks_to_wait(&full) && asks_to_wait(&busy));
        assert!(is_refused(&never) && !asks_to_wait(&never));
    }
}
