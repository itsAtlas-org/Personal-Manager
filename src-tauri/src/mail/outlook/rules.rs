// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

//! Outlook's own rules, for [`provider_rules`](crate::mail::provider_rules) and nothing else (INVARIANTS.md
//! I-47): list them, make one, and delete one. It works only with the sign-in a person gave when they turned
//! this on. Microsoft has no permission for rules alone: `MailboxSettings.ReadWrite` opens the mailbox's
//! other settings too, which is why [`microsoft::authorized_rules`] has the rules' address and no other.
//!
//! A rule PM makes moves mail to a folder or marks it read. [`asked`] is the one place that writes one, and it
//! has no word for forwarding or deleting.

use serde::Deserialize;
use serde_json::{json, Map, Value};

use super::{address, refusal, unasked, Answer, Ask, Client, Graph, DIDNT_UNDERSTAND};
use crate::app_language::{say, say_with};
use crate::mail::imap::MailError;
use crate::mail::provider_rules::{Spec, Theirs, NOT_ALLOWED};
use crate::microsoft::{self, GraphReply, RuleChange};

/// Changes the rules: at Graph, or in the tests in a made-up mailbox.
pub trait Rules: Ask {
    async fn change_rules(&self, change: RuleChange<'_>) -> Answer<GraphReply>;
}

impl Rules for Graph {
    async fn change_rules(&self, change: RuleChange<'_>) -> Answer<GraphReply> {
        microsoft::authorized_rules(&self.token_key, change)
            .await
            .map_err(unasked)
    }
}

/// The rule that does what the person's says.
fn asked(spec: &Spec) -> Value {
    let when = &spec.when;
    let mut conditions = Map::new();
    for (name, terms) in [
        ("senderContains", &when.from),
        ("recipientContains", &when.to),
        ("subjectContains", &when.subject),
    ] {
        if !terms.is_empty() {
            conditions.insert(name.into(), json!(terms));
        }
    }
    if when.files {
        conditions.insert("hasAttachments".into(), json!(true));
    }
    if when.newsletters {
        conditions.insert(
            "headerContains".into(),
            json!(["List-Unsubscribe:", "List-Id:"]),
        );
    }
    let mut actions = Map::new();
    if let Some(folder) = &spec.folder {
        actions.insert("moveToFolder".into(), json!(folder));
    }
    if spec.read {
        actions.insert("markAsRead".into(), json!(true));
    }
    json!({
        "displayName": spec.name,
        // After the ones that are there, whose order is the person's.
        "sequence": 100,
        "isEnabled": true,
        "conditions": conditions,
        "actions": actions,
    })
}

fn refused(status: u16, body: &str) -> MailError {
    match refusal(status, body) {
        MailError::SignedOut if status == 403 => NOT_ALLOWED,
        why => why,
    }
}

/// A rule as Outlook lists it.
#[derive(Debug, Clone, Default, Deserialize)]
#[serde(rename_all = "camelCase", default)]
pub struct Listed {
    pub id: String,
    display_name: Option<String>,
    is_enabled: Option<bool>,
    conditions: Option<Map<String, Value>>,
    actions: Option<Map<String, Value>>,
}

/// What a condition or an action that is set says, as words.
fn values(value: &Value) -> Option<Vec<String>> {
    match value {
        Value::Null | Value::Bool(false) => None,
        Value::Array(all) if all.is_empty() => None,
        Value::Array(all) => Some(
            all.iter()
                .filter_map(|v| {
                    v.as_str()
                        .or_else(|| v["emailAddress"]["address"].as_str())
                        .map(str::to_string)
                })
                .collect(),
        ),
        Value::String(one) => Some(vec![one.clone()]),
        _ => Some(Vec::new()),
    }
}

impl Listed {
    /// In words. `called` names a folder. What PM has no words for is said to be there.
    pub fn told(&self, called: impl Fn(&str) -> Option<String>) -> Theirs {
        let set = |of: &Option<Map<String, Value>>| -> Vec<(String, Vec<String>)> {
            of.iter()
                .flatten()
                .filter(|(name, _)| !name.starts_with('@'))
                .filter_map(|(name, value)| Some((name.clone(), values(value)?)))
                .collect()
        };
        let mut other = false;
        let mut which = Vec::new();
        for (name, terms) in set(&self.conditions) {
            let terms = terms.join(&say(" or "));
            which.push(match name.as_str() {
                "senderContains" | "fromAddresses" => say_with("from {who}", &[("who", &terms)]),
                "recipientContains" | "sentToAddresses" => say_with("to {who}", &[("who", &terms)]),
                "subjectContains" => say_with("with {words} in the subject", &[("words", &terms)]),
                "bodyContains" | "bodyOrSubjectContains" => {
                    say_with("with {words} in it", &[("words", &terms)])
                }
                "hasAttachments" => say("with files"),
                "sentToMe" => say("to you"),
                _ => {
                    other = true;
                    continue;
                }
            });
        }
        if other {
            which.push(say("with something more that Outlook looks at"));
        }
        let mut what = Vec::new();
        for (name, terms) in set(&self.actions) {
            what.push(match name.as_str() {
                "moveToFolder" | "copyToFolder" => {
                    let folder = terms
                        .first()
                        .and_then(|id| called(id))
                        .unwrap_or_else(|| say("a folder"));
                    let folder = [("folder", folder.as_str())];
                    if name.starts_with("move") {
                        say_with("goes to {folder}", &folder)
                    } else {
                        say_with("copied to {folder}", &folder)
                    }
                }
                "markAsRead" => say("marked as read"),
                "delete" | "permanentDelete" => say("deleted"),
                "forwardTo" | "forwardAsAttachmentTo" | "redirectTo" => {
                    say_with("forwarded to {who}", &[("who", &terms.join(", "))])
                }
                "markImportance" => say("given an importance"),
                "assignCategories" => {
                    say_with("in the category {name}", &[("name", &terms.join(", "))])
                }
                _ => continue,
            });
        }
        let mut told = Theirs::new(&self.id, which, what, self.is_enabled.unwrap_or(true));
        told.name = crate::mail::text::clean_line(self.display_name.as_deref().unwrap_or_default());
        told
    }
}

impl<A: Ask> Client<A> {
    pub async fn rules(&self) -> Answer<Vec<Listed>> {
        let first = address(&["mailFolders", "inbox", "messageRules"], &[])?;
        match self.all(first, &[]).await {
            // The sign-in is good for reading mail, which this account's pass finds out for itself.
            Err(MailError::SignedOut) => Err(NOT_ALLOWED),
            end => end,
        }
    }
}

impl<A: Rules> Client<A> {
    async fn change(&self, change: RuleChange<'_>) -> Answer<String> {
        let reply = self.ask.change_rules(change).await?;
        match reply.status {
            200..=299 => Ok(reply.body),
            status => Err(refused(status, &reply.body)),
        }
    }

    /// Make a rule, and give back its id.
    pub async fn make_rule(&self, spec: &Spec) -> Answer<String> {
        let body = self.change(RuleChange::Make(&asked(spec))).await?;
        serde_json::from_str::<Listed>(&body)
            .ok()
            .map(|made| made.id)
            .filter(|id| !id.is_empty())
            .ok_or(DIDNT_UNDERSTAND)
    }

    /// Delete one. That it is gone already is as good.
    pub async fn delete_rule(&self, id: &str) -> Answer<()> {
        match self.change(RuleChange::Delete(id)).await {
            Ok(_) | Err(MailError::Gone) => Ok(()),
            Err(e) => Err(e),
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::mail::store::When;

    #[test]
    fn a_rule_moves_and_marks_and_does_nothing_else() {
        let spec = Spec {
            when: When {
                from: vec!["pier 4".into()],
                newsletters: true,
                files: true,
                ..When::default()
            },
            folder: Some("AAMk=".into()),
            read: true,
            name: "From pier 4".into(),
        };
        let rule = asked(&spec);
        assert_eq!(rule["displayName"], "From pier 4");
        assert_eq!(
            rule["actions"],
            json!({"moveToFolder": "AAMk=", "markAsRead": true})
        );
        assert_eq!(
            rule["conditions"],
            json!({
                "senderContains": ["pier 4"], "hasAttachments": true,
                "headerContains": ["List-Unsubscribe:", "List-Id:"]
            })
        );
    }

    #[test]
    fn a_rule_made_in_outlook_is_told_in_words() {
        let listed: Listed = serde_json::from_value(json!({
            "id": "r1", "displayName": "Boat\u{202e}", "isEnabled": false,
            "conditions": {"subjectContains": ["boat", "pier"], "sensitivity": "private", "hasAttachments": false},
            "actions": {"moveToFolder": "F", "forwardTo": [{"emailAddress": {"address": "ann@example.org"}}],
                        "stopProcessingRules": true}
        }))
        .unwrap();
        let told = listed.told(|id| (id == "F").then(|| "Trips".into()));
        assert_eq!(
            told.which,
            "With boat or pier in the subject, with something more that Outlook looks at"
        );
        assert_eq!(told.what, "Forwarded to ann@example.org, goes to Trips");
        assert!(!told.on && told.name.starts_with("Boat"));
    }

    #[test]
    fn a_refusal_says_what_it_means_for_a_rule() {
        let denied = r#"{"error":{"code":"ErrorAccessDenied"}}"#;
        assert_eq!(refused(403, denied), NOT_ALLOWED);
        assert_eq!(refused(401, ""), MailError::SignedOut);
        assert_eq!(refused(404, ""), MailError::Gone);
    }
}
