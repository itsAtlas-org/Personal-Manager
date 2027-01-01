// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

//! Moving a mail to another folder, marking it read or unread, and making a folder, for
//! [`filing`](crate::mail::filing) and nothing else (INVARIANTS.md I-47). It works only with the sign-in a
//! person gave when they turned filing on. That one would also allow deleting: what can be asked with it are
//! the steps of [`FilingStep`], and none of them deletes.
//!
//! Graph takes [`MANY`] steps in one go and answers to each by itself, so one mail that is gone doesn't keep
//! the others from moving.

use std::time::Duration;

use serde::Deserialize;

use super::{refusal, unasked, Answer, Ask, Client, Graph, DIDNT_UNDERSTAND};
use crate::mail::imap::MailError;
use crate::microsoft::{self, FilingStep, GraphReply};

/// How many mails one question may name.
pub const MANY: usize = microsoft::STEPS_AT_ONCE;
/// How often a step that Graph was too busy for is asked again, and the longest wait for it: somebody is
/// looking at the mail they moved.
const TRIES: usize = 3;
const LONGEST_WAIT: u64 = 10;

/// Microsoft holds the sign-in good for reading, and refuses the change.
pub const NOT_ALLOWED: MailError = MailError::Failed(
    "Microsoft doesn't let PM move mail in this account any more. Turn on filing for it again.",
);
pub const NOT_A_NAME: MailError =
    MailError::Failed("Outlook doesn't take a folder with this name. Choose another one.");

/// Sends the steps: to Graph, or in the tests to a made-up mailbox.
pub trait Change: Ask {
    /// What was answered to each, in their order.
    async fn change(&self, steps: &[FilingStep<'_>]) -> Answer<Vec<GraphReply>>;
}

impl Change for Graph {
    async fn change(&self, steps: &[FilingStep<'_>]) -> Answer<Vec<GraphReply>> {
        microsoft::authorized_filing(&self.token_key, steps)
            .await
            .map_err(unasked)
    }
}

/// The answer to one step, or what its refusal means.
fn said(reply: &GraphReply) -> Answer<&str> {
    match reply.status {
        200..=299 => Ok(&reply.body),
        // Only a 401 says that the sign-in itself is over.
        403 => Err(match refusal(403, &reply.body) {
            MailError::SignedOut => NOT_ALLOWED,
            why => why,
        }),
        status => Err(refusal(status, &reply.body)),
    }
}

impl<A: Change> Client<A> {
    /// Ask the steps, those again that Graph was too busy for. What was done stays done, so each has an answer
    /// of its own.
    async fn steps(&self, steps: &[FilingStep<'_>]) -> Answer<Vec<GraphReply>> {
        let mut out = self.ask.change(steps).await?;
        for _ in 1..TRIES {
            let busy: Vec<usize> = (0..steps.len()).filter(|n| out[*n].status == 429).collect();
            let wait = busy.iter().map(|n| out[*n].retry_after.unwrap_or(1)).max();
            let Some(wait) = wait.filter(|w| *w <= LONGEST_WAIT) else {
                break;
            };
            tokio::time::sleep(Duration::from_secs(wait)).await;
            let again: Vec<FilingStep<'_>> = busy.iter().map(|n| steps[*n]).collect();
            // What the first ones came to is known, whatever becomes of these.
            let Ok(replies) = self.ask.change(&again).await else {
                break;
            };
            for (n, reply) in busy.into_iter().zip(replies) {
                out[n] = reply;
            }
        }
        Ok(out)
    }

    /// The folder each mail lies in now, and `None` for one that is gone.
    pub async fn lies_in(&self, mails: &[&str]) -> Answer<Vec<Option<String>>> {
        #[derive(Deserialize)]
        #[serde(rename_all = "camelCase")]
        struct Lies {
            parent_folder_id: String,
        }
        let steps: Vec<_> = mails
            .iter()
            .map(|mail| FilingStep::LiesIn { mail })
            .collect();
        self.steps(&steps)
            .await?
            .iter()
            .map(|reply| match said(reply) {
                Ok(body) => serde_json::from_str::<Lies>(body)
                    .map(|l| Some(l.parent_folder_id))
                    .map_err(|_| DIDNT_UNDERSTAND),
                Err(MailError::Gone) => Ok(None),
                Err(e) => Err(e),
            })
            .collect()
    }

    /// Move mails to a folder. Each that is there now has the id it goes by from here on: the same one, as
    /// Microsoft promises for a move within a mailbox, unless the answer says another.
    pub async fn move_to(&self, mails: &[&str], to: &str) -> Answer<Vec<Answer<String>>> {
        #[derive(Deserialize)]
        struct Moved {
            id: String,
        }
        let steps: Vec<_> = mails
            .iter()
            .map(|mail| FilingStep::Move { mail, to })
            .collect();
        let replies = self.steps(&steps).await?;
        Ok(mails
            .iter()
            .zip(&replies)
            .map(|(mail, reply)| {
                let body = said(reply)?;
                // It is done, whatever the answer looks like.
                Ok(serde_json::from_str::<Moved>(body)
                    .ok()
                    .map(|m| m.id)
                    .filter(|id| !id.is_empty())
                    .unwrap_or_else(|| mail.to_string()))
            })
            .collect())
    }

    /// Mark mails read or unread where they are.
    pub async fn mark_seen(&self, mails: &[&str], read: bool) -> Answer<Vec<Answer<()>>> {
        let steps: Vec<_> = mails
            .iter()
            .map(|mail| FilingStep::Mark { mail, read })
            .collect();
        let replies = self.steps(&steps).await?;
        Ok(replies.iter().map(|r| said(r).map(|_| ())).collect())
    }

    /// Make a folder, `inside` another one or beside the inbox, and give back its id.
    pub async fn make_folder(&self, inside: Option<&str>, name: &str) -> Answer<String> {
        #[derive(Deserialize)]
        struct Made {
            id: String,
        }
        let replies = self
            .steps(&[FilingStep::NewFolder { inside, name }])
            .await?;
        let reply = replies.first().ok_or(DIDNT_UNDERSTAND)?;
        match reply.status {
            // A name it won't have, or one that a folder has which PM doesn't show.
            400 | 409 | 422 => return Err(NOT_A_NAME),
            _ => {}
        }
        serde_json::from_str::<Made>(said(reply)?)
            .map(|made| made.id)
            .map_err(|_| DIDNT_UNDERSTAND)
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_refused_step_says_what_to_do_about_it() {
        let reply = |status, code: &str| GraphReply {
            status,
            body: format!(r#"{{"error":{{"code":"{code}","message":"mia@example.org"}}}}"#),
            retry_after: None,
        };
        let refused = |status, code| said(&reply(status, code)).unwrap_err();
        assert_eq!(refused(403, "ErrorAccessDenied"), NOT_ALLOWED);
        assert_eq!(
            refused(403, "MailboxNotEnabledForRESTAPI"),
            super::super::NO_MAILBOX
        );
        assert_eq!(refused(401, ""), MailError::SignedOut);
        assert_eq!(refused(404, "ErrorItemNotFound"), MailError::Gone);
        assert_eq!(refused(429, ""), MailError::Busy);
        assert_eq!(refused(503, ""), MailError::Busy);
        assert_eq!(refused(400, "ErrorInvalidRequest"), DIDNT_UNDERSTAND);
        assert!(said(&reply(201, "")).is_ok());
    }
}
