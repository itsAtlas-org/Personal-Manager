// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

//! What the person types about their mail ("put receipts in Receipts and mark them as read"), made into the
//! lines of a rule (#1495). A model is asked once and sees nothing but these words: no mail, no folder and no
//! address of theirs. What it says fills in a form, which the person can change and says yes to. After that
//! the rule needs no model.

use serde::{Deserialize, Serialize};
use serde_json::json;

use super::entries::plain;
use crate::error::{Error, Result};
use crate::openrouter::{background_user_message, ChatMessage};
use crate::reply_shape::{list_of, object, ReplyShape};

/// Letters in what somebody types.
const TYPED: usize = 500;
/// Of what a model says: the entries of a line, and the letters of one and of a name.
const TERMS: usize = 12;
const TERM: usize = 60;
const NAME: usize = 80;
const LEFT_OUT: usize = 200;

const HOW: &str = "\
You turn what a user of PM, their personal manager, says about their email into one rule for email that comes \
in. The rule is carried out by a program that only compares words. You see no email. Reply with ONLY a JSON \
object, no prose or code fences.\n\
Which email the rule is for. Of one list any entry is enough, and every list that isn't empty must fit:\n\
- from: names, addresses or web domains of senders the user names, as they would stand in the sender's name or \
address. \"the GitHub mails\" is [\"github\"].\n\
- to: the same for who the email went to. Only when the user says so.\n\
- subject: words that stand in the subject. For a kind of email, such as receipts or invitations, give the few \
words that its subjects mostly have, one or two words each, with the plural where it is another word: receipts \
are [\"receipt\", \"receipts\", \"invoice\", \"order confirmation\"]. Add them in the user's language too, if \
that isn't English. Leave it empty when from already says which email is meant.\n\
- files: true only when the user speaks of email with files or attachments.\n\
- newsletters: true when the user means newsletters or mailing lists as a kind. Then subject stays empty.\n\
What happens to it:\n\
- folder: the name of the folder or label it goes to, as the user writes it. Empty when they name none.\n\
- archive: true when it leaves the inbox and no folder is named (\"archive\", \"keep out of my inbox\").\n\
- read: true when it is marked as read.\n\
- tag: the name of a tag, only when the user says tag.\n\
left_out: what the user asks that such a rule can't do, in one short sentence to the user, else empty. It can't \
delete, forward or answer email, can't look at the time or at what the email says inside, and has no exceptions.\n\
Never add what the user doesn't ask.";

const REPLY: &str = "\
Read the user's words as the rule they want. Reply with ONLY this JSON object: \
{\"from\": [string], \"to\": [string], \"subject\": [string], \"files\": true or false, \
\"newsletters\": true or false, \"folder\": string, \"archive\": true or false, \"read\": true or false, \
\"tag\": string, \"left_out\": string}";

/// The lines of a rule, as a model read them out of the words.
#[derive(Debug, Clone, Default, PartialEq, Eq, Serialize, Deserialize)]
#[serde(default)]
pub struct RuleWords {
    pub from: Vec<String>,
    pub to: Vec<String>,
    pub subject: Vec<String>,
    pub files: bool,
    pub newsletters: bool,
    /// The name of a folder. Whether there is one of this name is for the page to see.
    pub folder: String,
    pub archive: bool,
    pub read: bool,
    pub tag: String,
    /// What the rule can't do of what they asked, for them to read.
    pub left_out: String,
}

/// What somebody typed, or why it can't be asked.
pub fn typed(text: &str) -> Result<String> {
    let text = plain(text, usize::MAX);
    if text.is_empty() {
        return Err(Error::Other("Say what the rule should do.".into()));
    }
    if text.chars().count() > TYPED {
        return Err(Error::Other(
            "That is too long for one rule. Say it in a sentence or two.".into(),
        ));
    }
    Ok(text)
}

pub fn messages(typed: &str) -> Vec<ChatMessage> {
    vec![
        ChatMessage {
            role: "system".into(),
            content: HOW.into(),
        },
        background_user_message(&format!("The user typed: {typed}"), REPLY),
    ]
}

pub fn reply_shape() -> ReplyShape {
    let text = || json!({ "type": "string" });
    let yes_no = || json!({ "enum": [true, false] });
    ReplyShape {
        name: "mail_rule",
        schema: object(&[
            ("from", list_of(text())),
            ("to", list_of(text())),
            ("subject", list_of(text())),
            ("files", yes_no()),
            ("newsletters", yes_no()),
            ("folder", text()),
            ("archive", yes_no()),
            ("read", yes_no()),
            ("tag", text()),
            ("left_out", text()),
        ]),
    }
}

/// The rule in a model's reply. `None` when it can't be read, or says nothing at all.
pub fn read_reply(raw: &str) -> Option<RuleWords> {
    let (from, to) = raw.find('{').zip(raw.rfind('}')).filter(|(a, b)| a < b)?;
    let said: RuleWords = serde_json::from_str(&raw[from..=to]).ok()?;
    let line = |terms: Vec<String>| -> Vec<String> {
        let mut out: Vec<String> = Vec::new();
        for term in terms {
            let term = plain(&term, TERM);
            if !term.is_empty() && !out.iter().any(|t| t.eq_ignore_ascii_case(&term)) {
                out.push(term);
            }
        }
        out.truncate(TERMS);
        out
    };
    let words = RuleWords {
        from: line(said.from),
        to: line(said.to),
        subject: line(said.subject),
        folder: plain(&said.folder, NAME),
        tag: plain(&said.tag, NAME),
        left_out: plain(&said.left_out, LEFT_OUT),
        // With a folder it leaves the inbox anyway.
        archive: said.archive && said.folder.trim().is_empty(),
        ..said
    };
    (words != RuleWords::default()).then_some(words)
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::reply_shape::check;

    #[test]
    fn the_request_is_the_words_and_nothing_else() {
        let words = typed("  Put receipts in Receipts \n").unwrap();
        let request = messages(&words);
        check::assert_follows_the_prompt(&reply_shape(), &request);
        assert_eq!(request.len(), 2);
        assert!(request[1]
            .content
            .starts_with("The user typed: Put receipts in Receipts\n\n"));
        assert!(typed(" \n ").is_err());
        assert!(typed(&"a".repeat(TYPED + 1)).is_err());
    }

    #[test]
    fn a_reply_becomes_the_lines_of_a_rule() {
        let reply = r#"{"from": [], "to": [], "subject": ["receipt", " Receipt ", "order  confirmation", ""],
            "files": false, "newsletters": false, "folder": "Receipts", "archive": true, "read": true,
            "tag": "", "left_out": ""}"#;
        check::assert_fits(&reply_shape(), reply);
        let rule = read_reply(&format!("```json\n{reply}\n```")).unwrap();
        assert_eq!(rule.subject, ["receipt", "order confirmation"]);
        assert_eq!((rule.folder.as_str(), rule.read), ("Receipts", true));
        assert!(!rule.archive, "a folder says as much");
        // What a model leaves out is nothing, and a reply that says nothing is no rule.
        assert!(read_reply(r#"{"archive": true}"#).unwrap().archive);
        for none in ["", "I can't", "{}", r#"{"from": "ann"}"#] {
            assert_eq!(read_reply(none), None, "{none}");
        }
    }
}
