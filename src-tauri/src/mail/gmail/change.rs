// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

//! The three questions that change a Gmail mailbox, for [`filing`](crate::mail::filing) and nothing else
//! (INVARIANTS.md I-47): put labels on a mail and take others off, the same for many mails at once, and make
//! a label. Gmail has no folders, so this is what moving a mail is there. It works only with the sign-in a
//! person gave when they turned filing on.
//!
//! What it can't ask: to delete for good, to send, or to put a mail among the spam. Google's permission rules
//! out the first two, and [`may_change`] the third. Into the bin and out of it again is a word of its own
//! ([`Bin`]), so no label that is moved around can come to mean it.

use serde::Deserialize;
use serde_json::{json, Value};

use super::odd::log_line;
use super::{
    cost, message_path, no_answer, odd, refusal, segment, Answer, Ask, Asked, Client, Google, How,
    API, MOST, WAIT,
};
use crate::google;
use crate::mail::imap::MailError;

/// How many mails one question may name: Gmail's own limit.
pub const MANY: usize = 1_000;

/// Google holds the sign-in good for reading, and refuses the change.
pub const NOT_ALLOWED: MailError = MailError::Failed(
    "Google doesn't let PM move mail in this account any more. Turn on filing for it again.",
);
/// A label in the question is gone, or was never one.
pub const NO_LABEL: MailError =
    MailError::Failed("That label isn't in Gmail any more, so nothing was moved to it.");
pub const NOT_A_NAME: MailError =
    MailError::Failed("Gmail doesn't take a label with this name. Choose another one.");

/// What is asked. Only these three have an address.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum What<'a> {
    /// Change the labels of one mail.
    One(&'a str),
    /// Change the labels of the mails that the question names.
    Many,
    NewLabel,
}

impl What<'_> {
    fn path(self) -> Answer<String> {
        Ok(match self {
            What::One(id) => format!("{}/modify", message_path(Asked::Change, id)?),
            What::Many => "messages/batchModify".into(),
            What::NewLabel => "labels".into(),
        })
    }
}

/// Sends a change: to Gmail, or in the tests to a made-up mailbox.
pub trait Change: Ask {
    /// The status and the body of a `POST` of `body`.
    async fn change(&self, what: What<'_>, body: &Value) -> Answer<(u16, String)>;
}

impl Change for Google {
    async fn change(&self, what: What<'_>, body: &Value) -> Answer<(u16, String)> {
        let url = format!("{API}{}", what.path()?);
        google::authorized_post_text(&self.token_key, &url, body, MOST, WAIT)
            .await
            .map_err(no_answer)
    }
}

/// The label of a mail that lies in the bin. Gmail empties that by itself after thirty days.
pub const BIN: &str = "TRASH";

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Bin {
    Into,
    OutOf,
}

/// Which labels to put on, and which to take off.
#[derive(Debug, Clone, Default, PartialEq, Eq)]
pub struct Labels<'a> {
    pub on: Vec<&'a str>,
    pub off: Vec<&'a str>,
    /// Said only for a press on Delete, and for taking that back.
    pub bin: Option<Bin>,
}

/// The labels filing has to do with: the person's own, the inbox, and whether a mail was read.
fn may_change(label: &str) -> bool {
    !matches!(label, "TRASH" | "SPAM" | "SENT" | "DRAFT") && segment(Asked::Change, label).is_ok()
}

impl Labels<'_> {
    fn asked(&self) -> Answer<Value> {
        if !self.on.iter().chain(&self.off).all(|l| may_change(l)) {
            return Err(odd(Asked::Change, How::Id));
        }
        let (mut on, mut off) = (self.on.clone(), self.off.clone());
        match self.bin {
            Some(Bin::Into) => on.push(BIN),
            Some(Bin::OutOf) => off.push(BIN),
            None => {}
        }
        Ok(json!({"addLabelIds": on, "removeLabelIds": off}))
    }
}

fn refused(asked: Asked, status: u16, body: &str) -> MailError {
    eprintln!("{}", log_line(asked, &[], status, body));
    match refusal(asked, status, body) {
        // Only a 401 says that the sign-in itself is over.
        MailError::SignedOut if status == 403 => NOT_ALLOWED,
        MailError::Odd(_) if status == 400 && asked == Asked::NewLabel => NOT_A_NAME,
        MailError::Odd(_) if status == 400 && body.to_lowercase().contains("label") => NO_LABEL,
        why => why,
    }
}

fn went_well(status: u16) -> bool {
    (200..300).contains(&status)
}

impl<A: Change> Client<A> {
    fn refused(&self, asked: Asked, status: u16, body: &str) -> MailError {
        self.note_refusal(status, body);
        refused(asked, status, body)
    }

    /// Change the labels of one mail, and say which it has now. [`MailError::Gone`] when it is deleted, or in
    /// the bin or among the spam, where a label doesn't take it out.
    pub async fn relabel(&mut self, id: &str, labels: &Labels<'_>) -> Answer<Vec<String>> {
        #[derive(Default, Deserialize)]
        #[serde(default, rename_all = "camelCase")]
        struct Now {
            label_ids: Vec<String>,
        }
        let asked = labels.asked()?;
        self.wait_for(cost::CHANGE).await;
        let (status, body) = self.ask.change(What::One(id), &asked).await?;
        if !went_well(status) {
            return Err(self.refused(Asked::Change, status, &body));
        }
        // It is done, whatever Gmail says of it.
        let now: Now = serde_json::from_str(&body).unwrap_or_default();
        let into_bin = labels.bin == Some(Bin::Into);
        if now
            .label_ids
            .iter()
            .any(|l| l == "SPAM" || (l == BIN && !into_bin))
        {
            return Err(MailError::Gone);
        }
        Ok(now.label_ids)
    }

    /// The same for up to [`MANY`] mails, all or none.
    pub async fn relabel_many(&mut self, ids: &[&str], labels: &Labels<'_>) -> Answer<()> {
        let mut asked = labels.asked()?;
        for id in ids {
            segment(Asked::Change, id)?;
        }
        asked["ids"] = json!(ids);
        self.wait_for(cost::CHANGE_MANY).await;
        let (status, body) = self.ask.change(What::Many, &asked).await?;
        if !went_well(status) {
            return Err(self.refused(Asked::Change, status, &body));
        }
        Ok(())
    }

    /// Make a label. One that has this name already is as good.
    pub async fn make_label(&mut self, name: &str) -> Answer<()> {
        let asked = json!({
            "name": name,
            "labelListVisibility": "labelShow",
            "messageListVisibility": "show",
        });
        self.wait_for(cost::NEW_LABEL).await;
        let (status, body) = self.ask.change(What::NewLabel, &asked).await?;
        if !went_well(status) && status != 409 {
            return Err(self.refused(Asked::NewLabel, status, &body));
        }
        Ok(())
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_change_can_only_be_one_of_three() {
        let path = |what: What<'_>| what.path();
        assert_eq!(path(What::One("19b2")).unwrap(), "messages/19b2/modify");
        assert_eq!(path(What::Many).unwrap(), "messages/batchModify");
        assert_eq!(path(What::NewLabel).unwrap(), "labels");
        for bad in ["", "19b2/trash?", "../drafts"] {
            let not_an_id = Err(odd(Asked::Change, How::Id));
            assert_eq!(path(What::One(bad)), not_an_id, "{bad}");
        }
        for bad in ["TRASH", "SPAM", "SENT", "DRAFT", "", "a b"] {
            let on = Labels {
                on: vec![bad],
                ..Labels::default()
            };
            let off = Labels {
                off: vec!["INBOX", bad],
                ..Labels::default()
            };
            assert!(on.asked().is_err() && off.asked().is_err(), "{bad}");
        }
    }

    #[test]
    fn the_bin_is_a_word_of_its_own() {
        let labels = |bin| Labels {
            off: vec!["INBOX"],
            bin,
            ..Labels::default()
        };
        assert_eq!(
            labels(Some(Bin::Into)).asked().unwrap(),
            json!({"addLabelIds": ["TRASH"], "removeLabelIds": ["INBOX"]})
        );
        assert_eq!(
            labels(Some(Bin::OutOf)).asked().unwrap(),
            json!({"addLabelIds": [], "removeLabelIds": ["INBOX", "TRASH"]})
        );
        assert_eq!(
            labels(None).asked().unwrap(),
            json!({"addLabelIds": [], "removeLabelIds": ["INBOX"]})
        );
    }

    #[test]
    fn a_refused_change_says_what_to_do_about_it() {
        let denied = r#"{"error":{"status":"PERMISSION_DENIED"}}"#;
        let limit = r#"{"error":{"errors":[{"reason":"userRateLimitExceeded"}]}}"#;
        let refused = |status, body| super::refused(Asked::Change, status, body);
        assert_eq!(refused(403, denied), NOT_ALLOWED);
        assert_eq!(refused(403, limit), MailError::Busy);
        assert_eq!(refused(401, ""), MailError::SignedOut);
        assert_eq!(refused(404, ""), MailError::Gone);
        assert_eq!(refused(400, "labelId not found"), NO_LABEL);
        assert_eq!(
            super::refused(Asked::NewLabel, 400, "Invalid label name"),
            NOT_A_NAME
        );
        assert_eq!(refused(500, ""), MailError::Busy);
        // Anything else has a code the person can pass on.
        let said = refused(400, r#"{"reason":"failedPrecondition"}"#).words();
        assert!(said.contains("change-400-failedPrecondition"), "{said}");
    }
}
