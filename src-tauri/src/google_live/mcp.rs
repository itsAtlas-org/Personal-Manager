// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

//! One call to one of Google's own MCP servers: JSON-RPC over an authorised `POST`, and an answer in
//! JSON. The servers keep no session, so there is no handshake and nothing to close.
//!
//! Google's servers also have tools that write, share and delete. [`Tool`] names the ones PM may call,
//! and they only read; there is no other way in.

use std::future::Future;
use std::time::Duration;

use serde_json::{json, Value};
use tokio::time::{timeout_at, Instant};

use crate::error::{Error, Result};
use crate::google;
use crate::google_refusal::GoogleRefusal;

/// The most an answer may hold: a long document as text, or a page of results.
const MOST_BYTES: usize = 4 * 1024 * 1024;

/// What PM may ask Google's servers for. Reading tools only.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub(super) enum Tool {
    /// Files in Google Drive by words in them, with the part that matched.
    SearchFiles,
    /// A file's text.
    ReadFile,
    /// Conversations in Gmail by Google's search words, each with its last mails.
    SearchThreads,
    /// A conversation's mails with their text.
    ReadThread,
    /// Events of the account's own calendar by what they are about.
    SearchEvents,
    /// Its events between two moments.
    ListEvents,
}

impl Tool {
    #[cfg(test)]
    pub(super) const ALL: [Tool; 6] = [
        Tool::SearchFiles,
        Tool::ReadFile,
        Tool::SearchThreads,
        Tool::ReadThread,
        Tool::SearchEvents,
        Tool::ListEvents,
    ];

    pub(super) fn name(self) -> &'static str {
        match self {
            Tool::SearchFiles => "search_files",
            Tool::ReadFile => "read_file_content",
            Tool::SearchThreads => "search_threads",
            Tool::ReadThread => "get_thread",
            Tool::SearchEvents => "search_events",
            Tool::ListEvents => "list_events",
        }
    }

    /// The server's address. `v1self` is the one for a program that can't show a server's own forms.
    pub(super) fn url(self) -> &'static str {
        match self {
            Tool::SearchFiles | Tool::ReadFile => "https://drivemcp.googleapis.com/mcp/v1self",
            Tool::SearchThreads | Tool::ReadThread => "https://gmailmcp.googleapis.com/mcp/v1self",
            Tool::SearchEvents | Tool::ListEvents => {
                "https://calendarmcp.googleapis.com/mcp/v1self"
            }
        }
    }
}

/// Call `tool` as the account whose sign-in is under `token_key`.
pub(super) async fn call(
    token_key: &str,
    tool: Tool,
    arguments: Value,
    wait: Duration,
) -> Result<Value> {
    let body = json!({
        "jsonrpc": "2.0",
        "id": 1,
        "method": "tools/call",
        "params": { "name": tool.name(), "arguments": arguments },
    });
    let (status, reply) =
        google::authorized_post_text(token_key, tool.url(), &body, MOST_BYTES, wait).await?;
    answer(status, &reply)
}

/// Puts one question to Google's servers as an account. [`call`] does; a test has its own.
pub(super) trait Asking {
    fn ask(
        &self,
        account: String,
        tool: Tool,
        about: Value,
    ) -> impl Future<Output = Result<Value>> + Send;
}

impl<A, F> Asking for A
where
    A: Fn(String, Tool, Value) -> F,
    F: Future<Output = Result<Value>> + Send,
{
    fn ask(
        &self,
        account: String,
        tool: Tool,
        about: Value,
    ) -> impl Future<Output = Result<Value>> + Send {
        self(account, tool, about)
    }
}

/// What became of each account's first question.
pub(super) type Outcomes = Vec<(String, Result<()>)>;

/// Put all of `wanted` at once: (the account, the tool, what it is asked). The answers come in that order,
/// `None` for one that was refused or hadn't come by `until`.
pub(super) async fn ask_each(
    wanted: &[(String, Tool, Value)],
    until: Instant,
    ask: &impl Asking,
) -> (Vec<Option<Value>>, Outcomes) {
    let asked = wanted.iter().map(|(account, tool, about)| {
        timeout_at(until, ask.ask(account.clone(), *tool, about.clone()))
    });
    let answers = futures_util::future::join_all(asked).await;
    let mut outcomes: Outcomes = Vec::new();
    let mut given = Vec::new();
    for ((account, _, _), answer) in wanted.iter().zip(answers) {
        // Too slow says nothing about the account.
        let Ok(answer) = answer else {
            given.push(None);
            continue;
        };
        let (answer, outcome) = match answer {
            Ok(answer) => (Some(answer), Ok(())),
            Err(e) => (None, Err(e)),
        };
        if !outcomes.iter().any(|(a, _)| a == account) {
            outcomes.push((account.clone(), outcome));
        }
        given.push(answer);
    }
    (given, outcomes)
}

/// What the tool gave, out of the server's reply. A refusal keeps Google's reasons for PM's own checks
/// and says none of its words. PURE.
fn answer(status: u16, reply: &str) -> Result<Value> {
    let refused = |status: u16| {
        let status = reqwest::StatusCode::from_u16(status)
            .unwrap_or(reqwest::StatusCode::INTERNAL_SERVER_ERROR);
        Error::Google(GoogleRefusal::new(status, reply))
    };
    if !(200..300).contains(&status) {
        return Err(refused(status));
    }
    let reply: Value = serde_json::from_str(reply).map_err(|_| unreadable())?;
    let result = reply.get("result").ok_or_else(|| refused(400))?;
    if result.get("isError").and_then(Value::as_bool) == Some(true) {
        return Err(refused(400));
    }
    if let Some(given) = result.get("structuredContent").filter(|v| v.is_object()) {
        return Ok(given.clone());
    }
    // The same as text, which every server has to send.
    result
        .get("content")
        .and_then(Value::as_array)
        .into_iter()
        .flatten()
        .filter_map(|part| part.get("text")?.as_str())
        .find_map(|text| serde_json::from_str(text).ok())
        .ok_or_else(unreadable)
}

fn unreadable() -> Error {
    Error::Other("Google answered with something PM can't read.".into())
}

#[cfg(test)]
mod tests {
    use super::*;

    /// A tool that isn't on this list can't be called, and none on it changes anything.
    #[test]
    fn only_reading_tools_on_googles_own_servers() {
        for tool in Tool::ALL {
            let verb = tool.name().split('_').next().unwrap();
            assert!(
                ["search", "read", "get", "list"].contains(&verb),
                "{tool:?}"
            );
            assert!(google::is_google_api_url(tool.url()), "{tool:?}");
        }
    }

    #[test]
    fn an_answer_is_read_either_way_it_comes() {
        let given = json!({ "files": [{ "id": "F1" }] });
        let both = json!({ "jsonrpc": "2.0", "id": 1, "result": {
            "content": [{ "type": "text", "text": "ignored" }], "structuredContent": given,
        }});
        let text = json!({ "jsonrpc": "2.0", "id": 1, "result": {
            "content": [{ "type": "text", "text": given.to_string() }],
        }});
        for reply in [both, text] {
            assert_eq!(answer(200, &reply.to_string()).unwrap(), given);
        }
        for reply in [
            "",
            "<html>",
            r#"{"result":{"content":[{"type":"text","text":"hm"}]}}"#,
        ] {
            assert!(answer(200, reply).is_err());
        }
    }

    /// Google says what is wrong inside an answer that looks fine, too.
    #[test]
    fn a_refusal_says_what_to_do_and_repeats_nothing() {
        let off = "Drive MCP API has not been used in project 123 before or it is disabled. Enable it \
                   by visiting https://console.developers.google.com/apis/api/drivemcp.googleapis.com/\
                   overview?project=123 then retry.";
        let inside = json!({ "jsonrpc": "2.0", "id": 1, "result": {
            "content": [{ "type": "text", "text": off }], "isError": true,
        }});
        for (status, reply) in [(403, inside.to_string()), (200, inside.to_string())] {
            let said = answer(status, &reply).unwrap_err().to_string();
            assert!(said.contains("drivemcp.googleapis.com/overview"), "{said}");
        }
        let odd = json!({ "jsonrpc": "2.0", "id": 1,
            "error": { "code": -32602, "message": "no such file: Mia's diary" } });
        let said = answer(200, &odd.to_string()).unwrap_err().to_string();
        assert!(!said.contains("Mia"), "{said}");
    }
}
