// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

//! Gmail's own filters, for [`provider_rules`](crate::mail::provider_rules) and nothing else (INVARIANTS.md
//! I-47): list them, make one, and delete one. It works only with the sign-in a person gave when they turned
//! this on, which Google calls "Read, create, and delete your filters" and which opens nothing else.
//!
//! A filter PM makes puts mail in one label, takes it out of the inbox or marks it read. [`Filter::asked`] is
//! the one place that writes one, and it has no word for forwarding or deleting.

use serde::Deserialize;
use serde_json::{json, Value};

use super::odd::log_line;
use super::{cost, no_answer, odd, refusal, segment, Answer, Ask, Asked, Client, Google, How};
use super::{API, MOST, WAIT};
use crate::app_language::{say, say_with};
use crate::google;
use crate::mail::imap::MailError;
use crate::mail::provider_rules::{Spec, Theirs, ALREADY, NOT_ALLOWED};
use crate::mail::store::When;

const FILTERS: &str = "settings/filters";

/// Sends what changes the filters: to Gmail, or in the tests to a made-up mailbox.
pub trait Filters: Ask {
    /// The status and the body of a `POST` that makes one.
    async fn new_filter(&self, filter: &Value) -> Answer<(u16, String)>;
    /// Of a `DELETE`. `path` is [`path_of`]'s.
    async fn drop_filter(&self, path: &str) -> Answer<(u16, String)>;
}

impl Filters for Google {
    async fn new_filter(&self, filter: &Value) -> Answer<(u16, String)> {
        let url = format!("{API}{FILTERS}");
        google::authorized_post_text(&self.token_key, &url, filter, MOST, WAIT)
            .await
            .map_err(no_answer)
    }

    async fn drop_filter(&self, path: &str) -> Answer<(u16, String)> {
        google::authorized_delete_text(&self.token_key, &format!("{API}{path}"), MOST, WAIT)
            .await
            .map_err(no_answer)
    }
}

/// The address of one filter, and never of anything else.
fn path_of(id: &str) -> Answer<String> {
    Ok(format!("{FILTERS}/{}", segment(Asked::Filters, id)?))
}

/// Which mail, as Gmail's search box takes it. Every term is in quotes, so none of its letters mean anything
/// to the search, and `{ }` is Gmail's "one of these".
pub fn query(when: &When) -> String {
    let one_of = |fields: &[&str], terms: &[String]| -> Option<String> {
        let each: Vec<String> = terms
            .iter()
            .flat_map(|t| {
                let plain: String = t
                    .chars()
                    .map(|c| if c == '"' || c.is_control() { ' ' } else { c })
                    .collect();
                let plain = plain.split_whitespace().collect::<Vec<_>>().join(" ");
                fields.iter().map(move |f| format!("{f}:\"{plain}\""))
            })
            .collect();
        match each.len() {
            0 => None,
            1 => each.into_iter().next(),
            _ => Some(format!("{{{}}}", each.join(" "))),
        }
    };
    [
        one_of(&["from"], &when.from),
        one_of(&["to", "cc"], &when.to),
        one_of(&["subject"], &when.subject),
        when.files.then(|| "has:attachment".to_string()),
    ]
    .into_iter()
    .flatten()
    .collect::<Vec<_>>()
    .join(" ")
}

/// The filter that does what a rule says. No label to put on is Gmail's archive.
fn asked(spec: &Spec) -> Answer<Value> {
    let (mut on, mut off): (Vec<&str>, Vec<&str>) = Default::default();
    if let Some(label) = &spec.folder {
        off.push("INBOX");
        if !label.is_empty() {
            // Gmail's own labels are no place for filing: TRASH would delete.
            if ["INBOX", "TRASH", "SPAM", "SENT", "DRAFT"].contains(&label.as_str()) {
                return Err(odd(Asked::Filters, How::Id));
            }
            on.push(segment(Asked::Filters, label)?);
        }
    }
    if spec.read {
        off.push("UNREAD");
    }
    Ok(json!({
        "criteria": {"query": query(&spec.when)},
        "action": {"addLabelIds": on, "removeLabelIds": off},
    }))
}

fn refused(status: u16, body: &str) -> MailError {
    eprintln!("{}", log_line(Asked::Filters, &[], status, body));
    match refusal(Asked::Filters, status, body) {
        // Only a 401 says that the sign-in itself is over.
        MailError::SignedOut if status == 403 => NOT_ALLOWED,
        MailError::Odd(_) if body.to_lowercase().contains("already exists") => ALREADY,
        why => why,
    }
}

/// A filter as Gmail lists it.
#[derive(Debug, Clone, Default, PartialEq, Deserialize)]
#[serde(default)]
pub struct Listed {
    pub id: String,
    criteria: Criteria,
    action: Action,
}

#[derive(Debug, Clone, Default, PartialEq, Deserialize)]
#[serde(default, rename_all = "camelCase")]
struct Criteria {
    from: String,
    to: String,
    subject: String,
    query: String,
    negated_query: String,
    has_attachment: bool,
    size: Option<i64>,
}

#[derive(Debug, Clone, Default, PartialEq, Deserialize)]
#[serde(default, rename_all = "camelCase")]
struct Action {
    add_label_ids: Vec<String>,
    remove_label_ids: Vec<String>,
    forward: String,
}

impl Listed {
    /// In words. `called` names a label of the person's.
    pub fn told(&self, called: impl Fn(&str) -> Option<String>) -> Theirs {
        let (c, a) = (&self.criteria, &self.action);
        let some = |value: &str, words: &dyn Fn() -> String| (!value.is_empty()).then(words);
        let which = [
            some(&c.from, &|| say_with("from {who}", &[("who", &c.from)])),
            some(&c.to, &|| say_with("to {who}", &[("who", &c.to)])),
            some(&c.subject, &|| {
                say_with("with {words} in the subject", &[("words", &c.subject)])
            }),
            some(&c.query, &|| {
                say_with("that fits {search}", &[("search", &c.query)])
            }),
            some(&c.negated_query, &|| {
                say_with("that doesn't fit {search}", &[("search", &c.negated_query)])
            }),
            c.has_attachment.then(|| say("with files")),
            c.size.filter(|s| *s > 0).map(|_| say("of a certain size")),
        ];
        let on = a.add_label_ids.iter().map(|l| match l.as_str() {
            "TRASH" => say("deleted"),
            "STARRED" => say("starred"),
            "IMPORTANT" => say("marked as important"),
            "SPAM" => say("marked as spam"),
            l => match called(l) {
                Some(name) => say_with("labelled {name}", &[("name", &name)]),
                None => say("sorted by Gmail"),
            },
        });
        let off = a.remove_label_ids.iter().filter_map(|l| {
            Some(match l.as_str() {
                "INBOX" => say("kept out of the inbox"),
                "UNREAD" => say("marked as read"),
                "SPAM" => say("never marked as spam"),
                "IMPORTANT" => say("never marked as important"),
                _ => return None,
            })
        });
        let what: Vec<String> = on
            .chain(off)
            .chain(some(&a.forward, &|| {
                say_with("forwarded to {who}", &[("who", &a.forward)])
            }))
            .collect();
        Theirs::new(&self.id, which.into_iter().flatten().collect(), what, true)
    }
}

impl<A: Ask> Client<A> {
    pub async fn filters(&mut self) -> Answer<Vec<Listed>> {
        #[derive(Default, Deserialize)]
        #[serde(default)]
        struct Page {
            filter: Vec<Listed>,
        }
        let page = self
            .get::<Page>(Asked::Filters, cost::FILTERS, FILTERS, &[])
            .await;
        match page {
            Ok(page) => Ok(page.filter),
            // The sign-in is good for reading mail, which this account's pass finds out for itself.
            Err(MailError::SignedOut) => Err(NOT_ALLOWED),
            Err(e) => Err(e),
        }
    }
}

impl<A: Filters> Client<A> {
    /// Make a filter, and give back its id.
    pub async fn make_filter(&mut self, spec: &Spec) -> Answer<String> {
        #[derive(Deserialize)]
        struct Made {
            id: String,
        }
        let filter = asked(spec)?;
        self.wait_for(cost::FILTERS).await;
        let (status, body) = self.ask.new_filter(&filter).await?;
        if !(200..300).contains(&status) {
            self.note_refusal(status, &body);
            return Err(refused(status, &body));
        }
        serde_json::from_str::<Made>(&body)
            .map(|made| made.id)
            .map_err(|e| odd(Asked::Filters, How::json(&e)))
    }

    /// Delete one. That it is gone already is as good.
    pub async fn delete_filter(&mut self, id: &str) -> Answer<()> {
        let path = path_of(id)?;
        self.wait_for(cost::FILTERS).await;
        let (status, body) = self.ask.drop_filter(&path).await?;
        if (200..300).contains(&status) {
            return Ok(());
        }
        self.note_refusal(status, &body);
        match refused(status, &body) {
            MailError::Gone => Ok(()),
            e => Err(e),
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn terms(all: &[&str]) -> Vec<String> {
        all.iter().map(|t| t.to_string()).collect()
    }

    fn spec(folder: Option<&str>, read: bool) -> Spec {
        Spec {
            when: When {
                from: terms(&["pier 4"]),
                ..When::default()
            },
            folder: folder.map(str::to_string),
            read,
            name: String::new(),
        }
    }

    #[test]
    fn a_rule_is_a_search_that_nobody_can_break_out_of() {
        let when = When {
            from: terms(&["Pier 4", "tom@pier4.example"]),
            to: terms(&["mia@example.org"]),
            subject: terms(&["receipt"]),
            files: true,
            newsletters: false,
        };
        assert_eq!(
            query(&when),
            "{from:\"Pier 4\" from:\"tom@pier4.example\"} {to:\"mia@example.org\" cc:\"mia@example.org\"} \
             subject:\"receipt\" has:attachment"
        );
        let sly = When {
            subject: terms(&["a\" OR in:anywhere \"b"]),
            ..When::default()
        };
        assert_eq!(query(&sly), "subject:\"a OR in:anywhere b\"");
    }

    #[test]
    fn a_filter_files_archives_and_marks_and_does_nothing_else() {
        let action = |s: &Spec| asked(s).unwrap()["action"].clone();
        assert_eq!(
            action(&spec(Some("Label_7"), true)),
            json!({"addLabelIds": ["Label_7"], "removeLabelIds": ["INBOX", "UNREAD"]})
        );
        assert_eq!(
            action(&spec(Some(""), false)),
            json!({"addLabelIds": [], "removeLabelIds": ["INBOX"]})
        );
        assert_eq!(
            action(&spec(None, true)),
            json!({"addLabelIds": [], "removeLabelIds": ["UNREAD"]})
        );
        for bad in ["TRASH", "SPAM", "INBOX", "a/b"] {
            assert!(asked(&spec(Some(bad), false)).is_err(), "{bad}");
        }
        assert_eq!(path_of("ANe1").unwrap(), "settings/filters/ANe1");
        for bad in ["", "../labels/Label_7", "a?b"] {
            assert!(path_of(bad).is_err(), "{bad}");
        }
    }

    #[test]
    fn a_filter_made_elsewhere_is_told_in_words() {
        let listed: Listed = serde_json::from_value(json!({
            "id": "ANe1",
            "criteria": {"from": "tom@pier4.example", "hasAttachment": true, "sizeComparison": "larger"},
            "action": {"addLabelIds": ["Label_7", "STARRED"], "removeLabelIds": ["INBOX"], "forward": "ann@example.org"}
        }))
        .unwrap();
        let told = listed.told(|id| (id == "Label_7").then(|| "Boat".into()));
        assert_eq!(told.which, "From tom@pier4.example, with files");
        assert_eq!(
            told.what,
            "Labelled Boat, starred, kept out of the inbox, forwarded to ann@example.org"
        );
    }

    #[test]
    fn a_refusal_says_what_it_means_for_a_rule() {
        assert_eq!(
            refused(400, r#"{"error":{"message":"Filter already exists"}}"#),
            ALREADY
        );
        assert_eq!(
            refused(403, r#"{"error":{"status":"PERMISSION_DENIED"}}"#),
            NOT_ALLOWED
        );
        assert_eq!(refused(401, ""), MailError::SignedOut);
        assert_eq!(refused(404, ""), MailError::Gone);
        assert_eq!(refused(503, ""), MailError::Busy);
    }
}
