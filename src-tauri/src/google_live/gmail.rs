// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

//! Looking in Gmail for one question: Google's search words for it, and the conversations that come back,
//! the best of them read. Which of their mails fit is for `assistant/mail_found.rs` to say.

use chrono::{Days, NaiveDate};
use serde_json::{json, Value};
use tokio::time::Instant;

use super::mcp::{ask_each, Asking, Outcomes, Tool};

/// How many conversations an account's search brings, and how many of all of them are read.
const THREADS_FOUND: usize = 8;
const THREADS_READ: usize = 3;
/// The most of one mail that is looked at.
const MOST_CHARS: usize = 20_000;

/// What is looked for. With none of it, the newest of the inbox.
#[derive(Clone, Debug, Default, PartialEq, Eq)]
pub(crate) struct Sought {
    /// Words of the question, as they were typed.
    pub words: Vec<String>,
    /// The days it came or went on, the last one included.
    pub days: Option<(NaiveDate, NaiveDate)>,
    pub unread: bool,
    /// Where no mail has all the words, one that has some will do.
    pub some_will_do: bool,
}

/// A mail Google found. It is somebody's letter, so this has no `Debug`.
#[derive(Clone)]
pub(crate) struct Mail {
    /// Gmail's own id of it.
    pub id: String,
    /// The account it lies in.
    pub account: String,
    /// Name and address.
    pub from: (String, String),
    pub to: Vec<(String, String)>,
    pub sent: bool,
    pub unread: bool,
    pub subject: String,
    /// RFC 3339.
    pub at: String,
    /// Its text, or how it begins.
    pub text: String,
    /// Its page at Google, checked.
    pub url: Option<String>,
}

/// The searches for it: with all the words, and where that may be, with any of them.
fn searches(sought: &Sought) -> Vec<String> {
    let mut rest = Vec::new();
    if let Some((from, to)) = sought.days {
        let after = to.checked_add_days(Days::new(1)).unwrap_or(to);
        rest.push(format!("after:{}", from.format("%Y/%m/%d")));
        // Google leaves this day out.
        rest.push(format!("before:{}", after.format("%Y/%m/%d")));
    }
    if sought.unread {
        rest.push("is:unread in:inbox".to_string());
    }
    let words: Vec<String> = sought.words.iter().map(|w| word(w)).collect();
    if words.is_empty() && rest.is_empty() {
        return vec!["in:inbox".to_string()];
    }
    let with = |words: String| {
        let all = std::iter::once(words).chain(rest.iter().cloned());
        all.filter(|p| !p.is_empty()).collect::<Vec<_>>().join(" ")
    };
    let mut all = vec![with(words.join(" "))];
    if sought.some_will_do && words.len() > 1 {
        all.push(with(format!("{{{}}}", words.join(" "))));
    }
    all
}

/// A word that can be nothing but a word: no operator, and no "OR" between two others.
fn word(typed: &str) -> String {
    let plain = typed.to_lowercase();
    if plain.chars().all(char::is_alphanumeric) {
        return plain;
    }
    let inside: String = plain
        .chars()
        .map(|c| if c == '"' || c == '\\' { ' ' } else { c })
        .collect();
    format!("\"{}\"", inside.trim())
}

/// The mails of a conversation as `account` has them, in Google's order.
fn mails_in(account: &str, thread: &Value) -> Vec<Mail> {
    let text = |of: &Value, key: &str| {
        let found = of.get(key).and_then(Value::as_str).unwrap_or_default();
        found.trim().to_string()
    };
    let each = thread.get("messages").and_then(Value::as_array);
    each.into_iter()
        .flatten()
        .filter_map(|mail| {
            let names = mail.get("addressDisplayNames").and_then(Value::as_array);
            let named = |address: &str| {
                let name = names
                    .into_iter()
                    .flatten()
                    .find(|n| text(n, "emailAddress").eq_ignore_ascii_case(address))
                    .map(|n| text(n, "displayName"));
                (name.unwrap_or_default(), address.to_string())
            };
            let labels = mail.get("labelIds").and_then(Value::as_array);
            let wears = |label: &str| labels.is_some_and(|all| all.iter().any(|l| l == label));
            let to = mail.get("toRecipients").and_then(Value::as_array);
            let body = text(mail, "plaintextBody");
            let body = match body.is_empty() {
                true => text(mail, "snippet"),
                false => body.chars().take(MOST_CHARS).collect(),
            };
            let id = text(mail, "id");
            (!id.is_empty() && !wears("SPAM") && !wears("TRASH") && !wears("DRAFT")).then(|| Mail {
                id,
                account: account.to_string(),
                from: named(&text(mail, "sender")),
                to: to
                    .into_iter()
                    .flatten()
                    .filter_map(Value::as_str)
                    .map(named)
                    .collect(),
                sent: wears("SENT"),
                unread: wears("UNREAD"),
                subject: text(mail, "subject"),
                at: text(mail, "date"),
                text: body,
                url: super::page_at(&text(mail, "viewUrl"), &["mail.google.com"]),
            })
        })
        .collect()
}

/// Look for it in each of `accounts`: the conversations, the best first, and what became of each
/// account's search.
pub(super) async fn look(
    accounts: &[String],
    sought: &Sought,
    until: Instant,
    ask: &impl Asking,
) -> (Vec<Vec<Mail>>, Outcomes) {
    let queries = searches(sought);
    let wanted: Vec<_> = accounts
        .iter()
        .flat_map(|account| {
            queries.iter().map(|query| {
                let about = json!({ "query": query, "pageSize": THREADS_FOUND });
                (account.clone(), Tool::SearchThreads, about)
            })
        })
        .collect();
    let (pages, outcomes) = ask_each(&wanted, until, ask).await;

    // For each account the first search that brought something.
    let mut found: Vec<(String, String, Vec<Mail>)> = Vec::new();
    let mut per_account = Vec::new();
    for (account, pages) in accounts.iter().zip(pages.chunks(queries.len())) {
        let threads = pages
            .iter()
            .flatten()
            .filter_map(|page| page.get("threads")?.as_array())
            .find(|threads| !threads.is_empty());
        per_account.push((account, threads.into_iter().flatten()));
    }
    // One of each account in turn.
    for _ in 0..THREADS_FOUND {
        for (account, threads) in &mut per_account {
            let Some(thread) = threads.next() else {
                continue;
            };
            let id = thread.get("id").and_then(Value::as_str).unwrap_or_default();
            found.push((
                (*account).clone(),
                id.to_string(),
                mails_in(account, thread),
            ));
        }
    }
    found.truncate(THREADS_FOUND);

    // A list needs no more than how each begins.
    let read = match sought.words.is_empty() {
        true => 0,
        false => found.len().min(THREADS_READ),
    };
    let wanted: Vec<_> = found[..read]
        .iter()
        .map(|(account, id, _)| {
            let about = json!({ "threadId": id, "messageFormat": "PLAIN_TEXT" });
            (account.clone(), Tool::ReadThread, about)
        })
        .collect();
    let (texts, _) = ask_each(&wanted, until, ask).await;
    for ((account, _, mails), thread) in found.iter_mut().zip(texts) {
        let whole = thread.map(|t| mails_in(account, t.get("thread").unwrap_or(&t)));
        if let Some(whole) = whole.filter(|m| !m.is_empty()) {
            *mails = whole;
        }
    }
    let threads = found.into_iter().map(|(_, _, mails)| mails);
    (threads.filter(|m| !m.is_empty()).collect(), outcomes)
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::error::Error;
    use std::sync::Mutex;
    use std::time::Duration;

    fn day(text: &str) -> NaiveDate {
        text.parse().unwrap()
    }

    #[test]
    fn a_question_becomes_googles_search_words() {
        let all = Sought {
            words: vec!["Deposit".into(), "Lisbon".into()],
            days: Some((day("2026-02-01"), day("2026-02-05"))),
            unread: false,
            some_will_do: true,
        };
        assert_eq!(
            searches(&all),
            [
                "deposit lisbon after:2026/02/01 before:2026/02/06",
                "{deposit lisbon} after:2026/02/01 before:2026/02/06"
            ]
        );
        assert_eq!(searches(&Sought::default()), ["in:inbox"]);
        let new = Sought {
            unread: true,
            ..Sought::default()
        };
        assert_eq!(searches(&new), ["is:unread in:inbox"]);
    }

    #[test]
    fn a_word_is_never_an_operator() {
        for (typed, sent) in [
            ("OR", "or"),
            ("O'Brien", "\"o'brien\""),
            ("from:bank", "\"from:bank\""),
            ("a\" in:trash \"b", "\"a  in:trash  b\""),
            ("押金", "押金"),
        ] {
            assert_eq!(word(typed), sent);
        }
    }

    fn mail(id: &str, labels: &[&str], body: Option<&str>) -> Value {
        json!({
            "id": id, "sender": "tom@pier4.example", "toRecipients": ["mia@example.org"],
            "addressDisplayNames": [{ "emailAddress": "Tom@pier4.example", "displayName": "Tom" }],
            "date": "2026-02-03T09:00:00Z", "labelIds": labels, "subject": "The flat",
            "snippet": "How it begins", "plaintextBody": body,
            "viewUrl": format!("https://mail.google.com/mail/#all/{id}"),
        })
    }

    #[test]
    fn a_mail_is_read_as_google_gives_it() {
        let thread = json!({ "messages": [
            mail("m1", &["INBOX", "UNREAD"], None),
            mail("m2", &["SENT"], Some("All of it")),
            mail("m3", &["DRAFT"], None),
            mail("m4", &["TRASH"], None),
        ]});
        let mails = mails_in("mia@example.org", &thread);
        assert_eq!(mails.len(), 2, "no draft, and nothing from the bin");
        assert_eq!(
            mails[0].from,
            ("Tom".to_string(), "tom@pier4.example".to_string())
        );
        assert!(mails[0].unread && !mails[0].sent && mails[1].sent);
        assert_eq!(mails[0].text, "How it begins");
        assert_eq!(mails[1].text, "All of it");
        assert!(mails[0].url.is_some());
    }

    #[tokio::test]
    async fn some_of_the_words_will_do_where_no_mail_has_them_all() {
        let calls = Mutex::new(Vec::new());
        let ask = |account: String, tool: Tool, about: Value| {
            calls.lock().unwrap().push(tool);
            async move {
                if account == "out@example.org" {
                    return Err(Error::Reauth("out".into()));
                }
                Ok(match tool {
                    Tool::SearchThreads if about["query"].as_str().unwrap().starts_with('{') => {
                        json!({ "threads": [{ "id": "t1", "messages": [mail("m1", &[], None)] }] })
                    }
                    Tool::SearchThreads => json!({}),
                    _ => json!({ "id": "t1", "messages": [mail("m1", &[], Some("All of it"))] }),
                })
            }
        };
        let accounts = ["out@example.org", "mia@example.org"].map(String::from);
        let sought = Sought {
            words: vec!["deposit".into(), "lisbon".into()],
            some_will_do: true,
            ..Sought::default()
        };
        let until = Instant::now() + Duration::from_secs(5);
        let (threads, outcomes) = look(&accounts, &sought, until, &ask).await;
        assert_eq!(threads.len(), 1);
        assert_eq!(threads[0][0].text, "All of it");
        assert_eq!(threads[0][0].account, "mia@example.org");
        let went: Vec<bool> = outcomes.iter().map(|(_, o)| o.is_ok()).collect();
        assert_eq!(went, [false, true]);

        // A list is told of by how each mail begins.
        calls.lock().unwrap().clear();
        look(&accounts[1..], &Sought::default(), until, &ask).await;
        assert_eq!(*calls.lock().unwrap(), [Tool::SearchThreads]);
    }
}
