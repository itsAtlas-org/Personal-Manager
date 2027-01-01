// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

//! Looking in Google Drive for one question: the words it is asked with, the two searches they make,
//! and the files that come back, the best of them read.

use std::collections::HashSet;
use std::future::Future;
use std::time::Duration;

use serde_json::{json, Value};
use tokio::time::{timeout_at, Instant};

use super::mcp::Tool;
use crate::assistant::question::Question;
use crate::error::Result;
use crate::lang;

/// How many files an account's search brings, and how many of all of them are read. Each read is a
/// conversion at Google that somebody waits for; the others have the part that matched.
const FILES_FOUND: usize = 5;
const FILES_READ: usize = 2;

/// How many of a question's words are looked for, and how many of them all have to be in a file for the
/// first of the two searches.
const MOST_WORDS: usize = 6;
const WORDS_TOGETHER: usize = 4;

/// The most of a file's text PM looks through, about 80 pages.
const MOST_CHARS: usize = 200_000;

/// A file Google found.
#[derive(Clone, Debug, PartialEq, Eq)]
pub(super) struct FileFound {
    pub(super) id: String,
    pub(super) title: String,
    /// Its page at Google, checked ([`page_of`]).
    pub(super) url: Option<String>,
    /// Its text, or the part Google says matched.
    pub(super) text: String,
    /// `text` is all of it.
    pub(super) whole: bool,
}

/// The words of a question that name something, as they were typed, the longest first: Google looks for
/// whole words, and [`Question::words`] has them without their endings. Nothing but these leaves PM.
pub(super) fn words_of(question: &str) -> Vec<String> {
    let today = chrono::Utc::now().date_naive();
    let named = Question::read(question, today).words;
    let mut words: Vec<String> = Vec::new();
    for word in lang::words(question) {
        let folded = lang::fold(word);
        let is_named = if word.chars().any(lang::is_unspaced) {
            // Words that run together are kept in pairs of characters.
            named.iter().any(|n| folded.contains(n.as_str()))
        } else {
            named.iter().any(|n| {
                folded
                    .strip_prefix(n.as_str())
                    .is_some_and(|end| end.is_empty() || end == "s")
            })
        };
        if is_named && !words.iter().any(|w| lang::fold(w) == folded) {
            words.push(word.to_string());
        }
    }
    words.sort_by_key(|w| std::cmp::Reverse(w.chars().count()));
    words.truncate(MOST_WORDS);
    words
}

/// The searches for these words: files that have all of them, then files that have any.
fn searches(words: &[String]) -> Vec<String> {
    let has = |words: &[String], how: &str| {
        let each: Vec<String> = words
            .iter()
            .map(|w| {
                let word = w.replace('\\', "\\\\").replace('\'', "\\'");
                format!("fullText contains '{word}'")
            })
            .collect();
        format!(
            "({}) and mimeType != 'application/vnd.google-apps.folder'",
            each.join(how)
        )
    };
    match words {
        [] => Vec::new(),
        [_] => vec![has(words, " and ")],
        _ => vec![
            has(&words[..words.len().min(WORDS_TOGETHER)], " and "),
            has(words, " or "),
        ],
    }
}

/// Where a file's page is, if the address is one of Google's own: it is opened by a press.
fn page_of(url: &str) -> Option<String> {
    let page = reqwest::Url::parse(url).ok()?;
    let googles = matches!(
        page.host_str(),
        Some("drive.google.com" | "docs.google.com")
    );
    (page.scheme() == "https" && googles && page.username().is_empty() && page.port().is_none())
        .then(|| page.to_string())
}

/// The files of one page of results, without those that have no text to show.
fn files_in(results: &Value) -> Vec<FileFound> {
    let text = |file: &Value, key: &str| {
        file.get(key)
            .and_then(Value::as_str)
            .map(|s| s.trim().to_string())
            .filter(|s| !s.is_empty())
    };
    results
        .get("files")
        .and_then(Value::as_array)
        .into_iter()
        .flatten()
        .filter_map(|file| {
            Some(FileFound {
                id: text(file, "id")?,
                title: text(file, "title")?,
                url: text(file, "viewUrl").as_deref().and_then(page_of),
                text: text(file, "contentSnippet").unwrap_or_default(),
                whole: false,
            })
        })
        .collect()
}

/// Look for `words` in each of `accounts`. `ask` puts one question to Google's server. What came back
/// until `until` is what there is; the second value is what became of each account's first search.
pub(super) async fn look<F>(
    accounts: &[String],
    words: &[String],
    until: Instant,
    ask: impl Fn(String, Tool, Value) -> F,
) -> (Vec<FileFound>, Vec<(String, Result<()>)>)
where
    F: Future<Output = Result<Value>>,
{
    let wanted: Vec<(&String, String)> = accounts
        .iter()
        .flat_map(|a| searches(words).into_iter().map(move |s| (a, s)))
        .collect();
    let asked = wanted.iter().map(|(account, query)| {
        let about = json!({
            "query": query,
            "pageSize": FILES_FOUND,
            "snippetVerbosity": "MEDIUM",
        });
        timeout_at(until, ask((*account).clone(), Tool::SearchFiles, about))
    });
    let answers = futures_util::future::join_all(asked).await;

    let mut pages: Vec<(String, Vec<FileFound>)> = Vec::new();
    let mut states: Vec<(String, Result<()>)> = Vec::new();
    for ((account, _), answer) in wanted.iter().zip(answers) {
        // Too slow says nothing about the account.
        let Ok(answer) = answer else { continue };
        let (files, state) = match answer {
            Ok(results) => (files_in(&results), Ok(())),
            Err(e) => (Vec::new(), Err(e)),
        };
        if !states.iter().any(|(a, _)| a == *account) {
            states.push(((*account).clone(), state));
        }
        pages.push(((*account).clone(), files));
    }

    let mut found = best_first(pages);
    let best = found.len().min(FILES_READ);
    let read = &mut found[..best];
    let reading = read.iter().map(|(account, file)| {
        timeout_at(
            until,
            ask(
                account.clone(),
                Tool::ReadFile,
                json!({ "fileId": file.id }),
            ),
        )
    });
    let texts = futures_util::future::join_all(reading).await;
    for ((_, file), text) in read.iter_mut().zip(texts) {
        let Ok(Ok(answer)) = text else { continue };
        let text = answer.get("fileContent").and_then(Value::as_str);
        if let Some(text) = text.filter(|t| !t.trim().is_empty()) {
            file.text = text.chars().take(MOST_CHARS).collect();
            file.whole = true;
        }
    }
    let found = found
        .into_iter()
        .map(|(_, file)| file)
        .filter(|f| !f.text.is_empty())
        .collect();
    (found, states)
}

/// The files of all pages, each once: every page's first, then every page's second, and so on. The pages
/// that had all the words come first as they were asked first, per account.
fn best_first(pages: Vec<(String, Vec<FileFound>)>) -> Vec<(String, FileFound)> {
    let mut seen = HashSet::new();
    let longest = pages
        .iter()
        .map(|(_, files)| files.len())
        .max()
        .unwrap_or(0);
    let mut found = Vec::new();
    for place in 0..longest {
        for (account, files) in &pages {
            if let Some(file) = files.get(place) {
                if seen.insert(file.id.clone()) {
                    found.push((account.clone(), file.clone()));
                }
            }
        }
    }
    found.truncate(FILES_FOUND);
    found
}

/// How long the whole look may hold up an answer.
pub(super) const TIME_LIMIT: Duration = Duration::from_secs(6);

#[cfg(test)]
mod tests {
    use super::*;
    use crate::error::Error;
    use std::sync::Mutex;

    fn words(question: &str) -> Vec<String> {
        words_of(question)
    }

    #[test]
    fn only_the_words_that_name_something_are_looked_for() {
        assert_eq!(
            words("What's the deposit for the Lisbon flat?"),
            ["deposit", "Lisbon", "flat"]
        );
        // As they were typed: Google looks for whole words.
        assert_eq!(words("show me my receipts"), ["receipts"]);
        assert!(words("what did I say about that?").is_empty());
        assert_eq!(words("deposit Deposit deposits").len(), 2);
        let long = "alpha bravo charlie delta echo foxtrot golf hotel india";
        assert_eq!(words(long).len(), MOST_WORDS);
        assert!(!words("押金是多少").is_empty());
    }

    #[test]
    fn a_word_cant_say_more_than_itself() {
        let odd = vec!["O'Brien\\".to_string()];
        assert_eq!(
            searches(&odd),
            ["(fullText contains 'O\\'Brien\\\\') and mimeType != 'application/vnd.google-apps.folder'"]
        );
        let two = searches(&["key".into(), "deposit".into()]);
        assert!(two[0].contains("'key' and fullText") && two[1].contains("'key' or fullText"));
        assert!(searches(&[]).is_empty());
    }

    #[test]
    fn a_page_is_googles_own_or_none() {
        for good in [
            "https://docs.google.com/document/d/abc/edit",
            "https://drive.google.com/file/d/abc/view",
        ] {
            assert_eq!(page_of(good).as_deref(), Some(good));
        }
        for bad in [
            "http://docs.google.com/x",
            "https://docs.google.com.example.org/x",
            "https://someone@docs.google.com/x",
            "javascript:alert(1)",
            "",
        ] {
            assert_eq!(page_of(bad), None, "{bad}");
        }
    }

    fn file(id: &str, snippet: &str) -> Value {
        json!({ "id": id, "title": format!("File {id}"), "contentSnippet": snippet,
                "viewUrl": format!("https://docs.google.com/document/d/{id}/edit") })
    }

    fn soon() -> Instant {
        Instant::now() + Duration::from_millis(300)
    }

    /// Two searches for an account, each file once, the best two read and the rest by what matched.
    #[tokio::test]
    async fn the_best_files_are_read_and_the_others_show_what_matched() {
        let calls = Mutex::new(Vec::new());
        let (found, states) = look(
            &["mia@example.org".into()],
            &["key".into(), "deposit".into()],
            soon(),
            |account, tool, about| {
                calls.lock().unwrap().push((account, tool, about.clone()));
                async move {
                    Ok(match tool {
                        Tool::SearchFiles if about["query"].to_string().contains(" or ") => {
                            json!({ "files": [file("B", "b matched"), file("C", "c matched"),
                                              file("D", "")] })
                        }
                        Tool::SearchFiles => json!({ "files": [file("A", "a matched")] }),
                        Tool::ReadFile if about["fileId"] == "A" => {
                            json!({ "fileContent": "All of A" })
                        }
                        // Google has no text of it.
                        Tool::ReadFile => json!({ "textFormattingNotSupported": true }),
                    })
                }
            },
        )
        .await;
        let shown: Vec<_> = found
            .iter()
            .map(|f| (f.id.as_str(), f.text.as_str(), f.whole))
            .collect();
        assert_eq!(
            shown,
            [
                ("A", "All of A", true),
                ("B", "b matched", false),
                ("C", "c matched", false)
            ]
        );
        assert_eq!(calls.lock().unwrap().len(), 4);
        assert!(matches!(&states[..], [(a, Ok(()))] if a == "mia@example.org"));
    }

    /// One account that is refused, or too slow, takes nothing from the others.
    #[tokio::test]
    async fn what_fails_or_is_slow_leaves_the_rest() {
        let accounts = ["a@example.org", "b@example.org", "c@example.org"].map(String::from);
        let asked = Instant::now();
        let (found, states) = look(
            &accounts,
            &["deposit".into()],
            soon(),
            |account, tool, _| async move {
                match (account.as_str(), tool) {
                    ("a@example.org", _) => Err(Error::Reauth("out".into())),
                    ("b@example.org", Tool::SearchFiles) => {
                        Ok(json!({ "files": [file("B", "b matched")] }))
                    }
                    _ => {
                        tokio::time::sleep(Duration::from_secs(60)).await;
                        Ok(json!({}))
                    }
                }
            },
        )
        .await;
        assert!(asked.elapsed() < Duration::from_secs(5));
        assert_eq!(found.len(), 1);
        assert_eq!(found[0].text, "b matched");
        let of = |who: &str| {
            states
                .iter()
                .find(|(a, _)| a == who)
                .map(|(_, s)| s.is_ok())
        };
        assert_eq!(of("a@example.org"), Some(false));
        assert_eq!(of("b@example.org"), Some(true));
        assert_eq!(
            of("c@example.org"),
            None,
            "slow says nothing of its sign-in"
        );
    }
}
