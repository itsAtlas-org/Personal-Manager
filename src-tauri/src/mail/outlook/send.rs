// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

//! Sending one mail through Microsoft Graph, for [`send`](crate::mail::send) and nothing else
//! (INVARIANTS.md I-47). It works only with the sign-in a person gave when they turned sending on for the
//! account. Microsoft reads from the mail itself whom to send it to, and puts the copy in Sent.

use base64::{engine::general_purpose::STANDARD, Engine};

use super::{refusal, unasked, Client, Graph};
use crate::error::Error;
use crate::mail::imap::MailError;
use crate::mail::send::{Fate, NOT_ALLOWED, NOT_TAKEN, TOO_MANY};
use crate::microsoft::{self, GraphReply};

/// Hands a mail over: to Graph, or in the tests to a made-up mailbox.
pub trait HandOver {
    /// What Graph said to the mail in base64, or what became of it when there was no answer.
    async fn hand_over(&self, mail: String) -> Result<GraphReply, Fate>;
}

impl HandOver for Graph {
    async fn hand_over(&self, mail: String) -> Result<GraphReply, Fate> {
        microsoft::authorized_send_mail(&self.token_key, mail)
            .await
            .map_err(|e| match e {
                // It may have arrived: only one that found no way there surely didn't.
                Error::Http(e) if !e.is_connect() => Fate::Unsure,
                e => Fate::No(unasked(e)),
            })
    }
}

impl<A: HandOver> Client<A> {
    pub async fn send(&self, mail: &str) -> Fate {
        let reply = match self.ask.hand_over(STANDARD.encode(mail)).await {
            Ok(reply) => reply,
            Err(fate) => return fate,
        };
        match reply.status {
            200..=299 => Fate::Sent,
            // Microsoft broke off somewhere on the way.
            500..=599 => Fate::Unsure,
            401 => Fate::No(MailError::SignedOut),
            403 => Fate::No(match refusal(403, &reply.body) {
                MailError::SignedOut => NOT_ALLOWED,
                why => why,
            }),
            429 => Fate::No(TOO_MANY),
            _ => Fate::No(NOT_TAKEN),
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::cell::RefCell;

    struct Made {
        says: RefCell<Option<Result<u16, Fate>>>,
        heard: RefCell<Vec<String>>,
    }

    impl HandOver for Made {
        async fn hand_over(&self, mail: String) -> Result<GraphReply, Fate> {
            self.heard.borrow_mut().push(mail);
            Ok(GraphReply {
                status: self.says.take().expect("PM says it once")?,
                body: r#"{"error":{"code":"ErrorAccessDenied"}}"#.into(),
                retry_after: None,
            })
        }
    }

    #[tokio::test]
    async fn a_mail_goes_out_once_and_pm_knows_when_it_did_not() {
        for (says, means) in [
            (Ok(202), Fate::Sent),
            (Ok(400), Fate::No(NOT_TAKEN)),
            (Ok(401), Fate::No(MailError::SignedOut)),
            (Ok(403), Fate::No(NOT_ALLOWED)),
            (Ok(429), Fate::No(TOO_MANY)),
            (Ok(503), Fate::Unsure),
            (Err(Fate::Unsure), Fate::Unsure),
            (
                Err(Fate::No(MailError::Offline)),
                Fate::No(MailError::Offline),
            ),
        ] {
            let client = Client {
                ask: Made {
                    says: RefCell::new(Some(says)),
                    heard: RefCell::default(),
                },
            };
            assert_eq!(client.send("To: Mia\r\n\r\nSix?\r\n").await, means);
            let heard = client.ask.heard.borrow();
            assert_eq!(*heard, [STANDARD.encode("To: Mia\r\n\r\nSix?\r\n")]);
        }
    }
}
