// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

//! Sending one mail through Gmail, for [`send`](crate::mail::send) and nothing else (INVARIANTS.md I-47). It
//! works only with the sign-in a person gave when they turned sending on for the account. Google reads
//! from the mail itself whom to send it to, and puts the copy in Sent.

use base64::{engine::general_purpose::URL_SAFE, Engine};
use serde_json::json;

use super::odd::log_line;
use super::{cost, no_answer, refusal, segment, Asked, Client, Google, API, MOST};
use crate::error::Error;
use crate::google;
use crate::mail::imap::MailError;
use crate::mail::send::{Fate, NOT_ALLOWED, NOT_TAKEN, TOO_MANY};

/// Hands a mail over: to Gmail, or in the tests to a made-up mailbox.
pub trait HandOver {
    /// The status and the body of a `POST` of `body`, or what became of it when there was no answer.
    async fn hand_over(&self, body: &serde_json::Value) -> Result<(u16, String), Fate>;
}

impl HandOver for Google {
    async fn hand_over(&self, body: &serde_json::Value) -> Result<(u16, String), Fate> {
        let url = format!("{API}messages/send");
        google::authorized_post_text(&self.token_key, &url, body, MOST)
            .await
            .map_err(|e| match e {
                // It may have arrived: only one that found no way there surely didn't.
                Error::Http(e) if !e.is_connect() => Fate::Unsure,
                e => Fate::No(no_answer(e)),
            })
    }
}

impl<A: HandOver> Client<A> {
    /// Send `mail`, in Gmail's conversation `thread` when it answers one.
    pub async fn send(&mut self, mail: &str, thread: Option<&str>) -> Fate {
        let thread = match thread.map(|t| segment(Asked::Send, t)).transpose() {
            Ok(thread) => thread,
            Err(e) => return Fate::No(e),
        };
        let fate = self.once(mail, thread).await;
        // The conversation was deleted: Gmail sent nothing, and the answer can go without it.
        if thread.is_some() && fate == Fate::No(MailError::Gone) {
            return self.once(mail, None).await;
        }
        fate
    }

    async fn once(&mut self, mail: &str, thread: Option<&str>) -> Fate {
        let mut body = json!({"raw": URL_SAFE.encode(mail)});
        if let Some(thread) = thread {
            body["threadId"] = json!(thread);
        }
        self.wait_for(cost::SEND).await;
        let (status, body) = match self.ask.hand_over(&body).await {
            Ok(answer) => answer,
            Err(fate) => return fate,
        };
        if (200..300).contains(&status) {
            return Fate::Sent;
        }
        eprintln!("{}", log_line(Asked::Send, &[], status, &body));
        // Google broke off somewhere on the way.
        if status >= 500 {
            return Fate::Unsure;
        }
        Fate::No(refused(status, &body))
    }
}

fn refused(status: u16, body: &str) -> MailError {
    match refusal(Asked::Send, status, body) {
        // Only a 401 says that the sign-in itself is over.
        MailError::SignedOut if status == 403 => NOT_ALLOWED,
        MailError::Busy => TOO_MANY,
        MailError::Odd(_) => NOT_TAKEN,
        why => why,
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::cell::RefCell;

    struct Made {
        says: RefCell<Vec<Result<(u16, &'static str), Fate>>>,
        heard: RefCell<Vec<serde_json::Value>>,
    }

    impl HandOver for &Made {
        async fn hand_over(&self, body: &serde_json::Value) -> Result<(u16, String), Fate> {
            self.heard.borrow_mut().push(body.clone());
            let (status, says) = self.says.borrow_mut().remove(0)?;
            Ok((status, says.to_string()))
        }
    }

    async fn sent(
        says: Vec<Result<(u16, &'static str), Fate>>,
        thread: Option<&str>,
    ) -> (Fate, Vec<serde_json::Value>) {
        let made = Made {
            says: RefCell::new(says),
            heard: RefCell::default(),
        };
        let mut client = Client {
            ask: &made,
            pace: super::super::Pace::new(),
        };
        let fate = client.send("To: Mia\r\n\r\nSix\u{3e}?\r\n", thread).await;
        (fate, made.heard.into_inner())
    }

    #[tokio::test]
    async fn a_mail_goes_out_as_it_was_written() {
        let (fate, heard) = sent(vec![Ok((200, "{}"))], Some("19b2f0")).await;
        assert_eq!(fate, Fate::Sent);
        assert_eq!(heard.len(), 1);
        assert_eq!(heard[0]["threadId"], "19b2f0");
        let raw = URL_SAFE.decode(heard[0]["raw"].as_str().unwrap()).unwrap();
        assert_eq!(raw, b"To: Mia\r\n\r\nSix>?\r\n");
    }

    #[tokio::test]
    async fn it_is_said_once_unless_the_conversation_is_gone() {
        let no = |e| Fate::No(e);
        for (says, means) in [
            (Err(Fate::Unsure), Fate::Unsure),
            (Err(no(MailError::Offline)), no(MailError::Offline)),
            (Ok((500, "")), Fate::Unsure),
            (Ok((401, "")), no(MailError::SignedOut)),
            (Ok((403, "insufficientPermissions")), no(NOT_ALLOWED)),
            (Ok((429, "")), no(TOO_MANY)),
            (
                Ok((400, r#"{"error":{"message":"mia@example.org"}}"#)),
                no(NOT_TAKEN),
            ),
        ] {
            let (fate, heard) = sent(vec![says], Some("19b2f0")).await;
            assert_eq!((fate, heard.len()), (means, 1));
        }
        let (fate, heard) = sent(vec![Ok((404, "")), Ok((200, ""))], Some("19b2f0")).await;
        assert_eq!((fate, heard.len()), (Fate::Sent, 2));
        assert!(heard[1].get("threadId").is_none());
        let (fate, heard) = sent(vec![], Some("../labels")).await;
        assert!(matches!(fate, Fate::No(_)) && heard.is_empty());
    }
}
