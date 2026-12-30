// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

//! The three questions that change a Gmail mailbox, for [`filing`](crate::mail::filing) and nothing else
//! (INVARIANTS.md I-47): put labels on a mail and take others off, the same for many mails at once, and make
//! a label. Gmail has no folders, so this is what moving a mail is there. It works only with the sign-in a
//! person gave when they turned filing on.
//!
//! What it can't ask: to delete, to send, or to put a mail in the bin or among the spam. Google's
//! permission rules out the first two, and [`may_change`] the third.

use serde::Deserialize;
use serde_json::{json, Value};

use super::{
    cost, message_path, no_answer, refusal, segment, Answer, Ask, Client, Google, API,
    DIDNT_UNDERSTAND, MOST,
};
use crate::google;
use crate::mail::imap::MailError;

/// How many mails one question may name: Gmail's own limit.
pub const MANY: usize = 1_000;

/// Google holds the sign-in good for reading, and refuses the change.
pub const NOT_ALLOWED: MailError = MailError::Failed(
    "Google doesn't let PM move mail in this account any more. Turn on filing for it again.",
);
/// Gmail didn't take the question: a label in it is gone, or was never one.
pub const NO_LABEL: MailError =
    MailError::Failed("That label isn't in Gmail any more, so nothing was moved to it.");
pub const NOT_A_NAME: MailError =
    MailError::Failed("Gmail doesn't take a label with this name. Choose another one.");

/// What is asked. Only these three have an address.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Asked<'a> {
    /// Change the labels of one mail.
    One(&'a str),
    /// Change the labels of the mails that the question names.
    Many,
    NewLabel,
}

impl Asked<'_> {
    fn path(self) -> Answer<String> {
        Ok(match self {
            Asked::One(id) => format!("{}/modify", message_path(id)?),
            Asked::Many => "messages/batchModify".into(),
            Asked::NewLabel => "labels".into(),
        })
    }
}

/// Sends a change: to Gmail, or in the tests to a made-up mailbox.
pub trait Change: Ask {
    /// The status and the body of a `POST` of `body`.
    async fn change(&self, what: Asked<'_>, body: &Value) -> Answer<(u16, String)>;
}

impl Change for Google {
    async fn change(&self, what: Asked<'_>, body: &Value) -> Answer<(u16, String)> {
        let url = format!("{API}{}", what.path()?);
        google::authorized_post_text(&self.token_key, &url, body, MOST)
            .await
            .map_err(no_answer)
    }
}

/// Which labels to put on, and which to take off.
#[derive(Debug, Clone, Default, PartialEq, Eq)]
pub struct Labels<'a> {
    pub on: Vec<&'a str>,
    pub off: Vec<&'a str>,
}

/// The labels filing has to do with: the person's own, the inbox, and whether a mail was read.
fn may_change(label: &str) -> bool {
    !matches!(label, "TRASH" | "SPAM" | "SENT" | "DRAFT") && segment(label).is_ok()
}

impl Labels<'_> {
    fn asked(&self) -> Answer<Value> {
        if !self.on.iter().chain(&self.off).all(|l| may_change(l)) {
            return Err(DIDNT_UNDERSTAND);
        }
        Ok(json!({"addLabelIds": self.on, "removeLabelIds": self.off}))
    }
}

fn refused(status: u16, body: &str) -> MailError {
    match refusal(status, body) {
        // Only a 401 says that the sign-in itself is over.
        MailError::SignedOut if status == 403 => NOT_ALLOWED,
        DIDNT_UNDERSTAND if status == 400 => NO_LABEL,
        why => why,
    }
}

impl<A: Change> Client<A> {
    /// Change the labels of one mail. [`MailError::Gone`] when it is deleted, or in the bin or among the
    /// spam, where a label doesn't take it out.
    pub async fn relabel(&mut self, id: &str, labels: &Labels<'_>) -> Answer<()> {
        #[derive(Default, Deserialize)]
        #[serde(default, rename_all = "camelCase")]
        struct Now {
            label_ids: Vec<String>,
        }
        let asked = labels.asked()?;
        self.wait_for(cost::CHANGE).await;
        let (status, body) = self.ask.change(Asked::One(id), &asked).await?;
        if status != 200 {
            return Err(refused(status, &body));
        }
        let now: Now = serde_json::from_str(&body).map_err(|_| DIDNT_UNDERSTAND)?;
        if now.label_ids.iter().any(|l| l == "TRASH" || l == "SPAM") {
            return Err(MailError::Gone);
        }
        Ok(())
    }

    /// The same for up to [`MANY`] mails, all or none.
    pub async fn relabel_many(&mut self, ids: &[&str], labels: &Labels<'_>) -> Answer<()> {
        let mut asked = labels.asked()?;
        for id in ids {
            segment(id)?;
        }
        asked["ids"] = json!(ids);
        self.wait_for(cost::CHANGE_MANY).await;
        let (status, body) = self.ask.change(Asked::Many, &asked).await?;
        match status {
            200 | 204 => Ok(()),
            _ => Err(refused(status, &body)),
        }
    }

    /// Make a label. One that has this name already is as good.
    pub async fn make_label(&mut self, name: &str) -> Answer<()> {
        let asked = json!({
            "name": name,
            "labelListVisibility": "labelShow",
            "messageListVisibility": "show",
        });
        self.wait_for(cost::NEW_LABEL).await;
        let (status, body) = self.ask.change(Asked::NewLabel, &asked).await?;
        match status {
            200 | 409 => Ok(()),
            400 => Err(NOT_A_NAME),
            _ => Err(refused(status, &body)),
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_change_can_only_be_one_of_three() {
        let path = |what: Asked<'_>| what.path();
        assert_eq!(path(Asked::One("19b2")).unwrap(), "messages/19b2/modify");
        assert_eq!(path(Asked::Many).unwrap(), "messages/batchModify");
        assert_eq!(path(Asked::NewLabel).unwrap(), "labels");
        for bad in ["", "19b2/trash?", "../drafts"] {
            assert_eq!(path(Asked::One(bad)), Err(DIDNT_UNDERSTAND), "{bad}");
        }
        for bad in ["TRASH", "SPAM", "SENT", "DRAFT", "", "a b"] {
            let on = Labels {
                on: vec![bad],
                off: vec![],
            };
            let off = Labels {
                on: vec![],
                off: vec!["INBOX", bad],
            };
            assert!(on.asked().is_err() && off.asked().is_err(), "{bad}");
        }
    }

    #[test]
    fn a_refused_change_says_what_to_do_about_it() {
        let denied = r#"{"error":{"status":"PERMISSION_DENIED"}}"#;
        let limit = r#"{"error":{"errors":[{"reason":"userRateLimitExceeded"}]}}"#;
        assert_eq!(refused(403, denied), NOT_ALLOWED);
        assert_eq!(refused(403, limit), MailError::Busy);
        assert_eq!(refused(401, ""), MailError::SignedOut);
        assert_eq!(refused(404, ""), MailError::Gone);
        assert_eq!(refused(400, "Trips"), NO_LABEL);
        assert_eq!(refused(500, ""), MailError::Busy);
        assert_eq!(refused(418, ""), DIDNT_UNDERSTAND);
    }
}
