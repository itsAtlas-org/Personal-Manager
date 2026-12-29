// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

//! A mail server for the tests, over a pipe in memory: enough IMAP to answer what PM says, with made-up
//! mail. It panics on anything that would change a mailbox, so every test that syncs is also a test that
//! PM only reads.

use std::sync::{Arc, Mutex};

use tokio::io::{AsyncBufReadExt, AsyncWriteExt, BufReader, DuplexStream};

use super::Client;

#[derive(Clone)]
pub struct Letter {
    pub uid: u32,
    pub flags: &'static str,
    /// As the server writes it: `29-Dec-2026 09:12:33 +0100`.
    pub received: String,
    pub headers: String,
    pub text: String,
    /// The page beside the text, when the mail has one.
    pub html: Option<String>,
}

impl Letter {
    pub fn new(uid: u32, from: &str, subject: &str, received: &str, text: &str) -> Letter {
        Letter {
            uid,
            flags: "",
            received: received.into(),
            headers: format!(
                "From: {from}\r\nTo: sam@example.org\r\nSubject: {subject}\r\nMessage-ID: <{uid}@example.org>\r\n\r\n"
            ),
            text: text.into(),
            html: None,
        }
    }
}

#[derive(Clone)]
pub struct Drawer {
    pub path: &'static str,
    pub marks: &'static str,
    pub validity: u32,
    pub letters: Vec<Letter>,
}

impl Drawer {
    pub fn new(path: &'static str, letters: Vec<Letter>) -> Drawer {
        Drawer {
            path,
            marks: "\\HasNoChildren",
            validity: 1,
            letters,
        }
    }
}

#[derive(Clone, Default)]
pub struct Mailbox {
    pub drawers: Vec<Drawer>,
    /// What the server says to a sign-in it refuses.
    pub refuses: Option<&'static str>,
    /// It hangs up at the first line that has these words.
    pub hangs_up_at: Option<&'static str>,
    /// Every line PM sent, less the password's.
    pub heard: Arc<Mutex<Vec<String>>>,
}

impl Mailbox {
    pub fn with(drawers: Vec<Drawer>) -> Mailbox {
        Mailbox {
            drawers,
            ..Mailbox::default()
        }
    }

    /// Connect to it.
    pub async fn open(&self) -> Client<DuplexStream> {
        let (near, far) = tokio::io::duplex(4096);
        tokio::spawn(self.clone().serve(far));
        Client::greeted(near).await.expect("it says hello")
    }

    pub fn heard(&self) -> Vec<String> {
        self.heard.lock().unwrap().clone()
    }

    async fn serve(self, stream: DuplexStream) {
        let mut stream = BufReader::new(stream);
        let _ = stream.get_mut().write_all(b"* OK ready\r\n").await;
        let mut open: Option<&Drawer> = None;
        loop {
            let mut line = String::new();
            if !matches!(stream.read_line(&mut line).await, Ok(n) if n > 0) {
                return;
            }
            let (tag, said) = line.trim_end().split_once(' ').expect("a tag");
            for word in [
                "STORE", "COPY", "MOVE", "EXPUNGE", "APPEND", "SELECT", "BODY[",
            ] {
                assert!(!said.contains(word), "PM tried to change a mailbox: {said}");
            }
            self.heard
                .lock()
                .unwrap()
                .push(if said.starts_with("LOGIN") {
                    "LOGIN".into()
                } else {
                    said.to_string()
                });
            if self.hangs_up_at.is_some_and(|w| said.contains(w)) {
                return;
            }
            let mut out = Vec::new();
            let mut verdict = "OK done".to_string();
            if said.starts_with("LOGIN") {
                if let Some(says) = self.refuses {
                    verdict = format!("NO {says}");
                }
            } else if said.starts_with("LIST") {
                for d in &self.drawers {
                    out.extend(format!("* LIST ({}) \"/\" \"{}\"\r\n", d.marks, d.path).bytes());
                }
            } else if let Some(rest) = said.strip_prefix("STATUS ") {
                match self.named(rest) {
                    Some(d) => {
                        out.extend(
                            format!(
                            "* STATUS \"{}\" (MESSAGES {} UIDNEXT {} UIDVALIDITY {} UNSEEN {})\r\n",
                            d.path,
                            d.letters.len(),
                            d.letters.iter().map(|l| l.uid).max().unwrap_or(0) + 1,
                            d.validity,
                            d.letters.iter().filter(|l| !l.flags.contains("Seen")).count()
                        )
                            .bytes(),
                        )
                    }
                    None => verdict = "NO [NONEXISTENT] no such folder".into(),
                }
            } else if let Some(rest) = said.strip_prefix("EXAMINE ") {
                open = self.named(rest);
                match open {
                    Some(d) => out.extend(
                        format!(
                            "* {} EXISTS\r\n* OK [UIDVALIDITY {}] ok\r\n",
                            d.letters.len(),
                            d.validity
                        )
                        .bytes(),
                    ),
                    None => verdict = "NO no such folder".into(),
                }
            } else if let Some(which) = said.strip_prefix("UID SEARCH ") {
                let flag = match which {
                    "FLAGGED" => "Flagged",
                    "ANSWERED" => "Answered",
                    _ => "Seen",
                };
                let found: Vec<String> = open
                    .expect("a folder is open")
                    .letters
                    .iter()
                    .filter(|l| match which {
                        "ALL" => true,
                        "UNSEEN" => !l.flags.contains(flag),
                        _ => l.flags.contains(flag),
                    })
                    .map(|l| l.uid.to_string())
                    .collect();
                out.extend(format!("* SEARCH {}\r\n", found.join(" ")).bytes());
            } else if let Some(rest) = said.strip_prefix("UID FETCH ") {
                let set = rest.split(' ').next().unwrap();
                for l in &open.expect("a folder is open").letters {
                    if in_set(set, l.uid) {
                        answer(&mut out, l, rest);
                    }
                }
            }
            out.extend(format!("{tag} {verdict}\r\n").bytes());
            if stream.get_mut().write_all(&out).await.is_err() {
                return;
            }
        }
    }

    fn named(&self, rest: &str) -> Option<&Drawer> {
        let name = rest.strip_prefix('"')?.split('"').next()?;
        self.drawers.iter().find(|d| d.path == name)
    }
}

fn in_set(set: &str, uid: u32) -> bool {
    set.split(',').any(|run| {
        let (a, b) = run.split_once(':').unwrap_or((run, run));
        (a.parse::<u32>().unwrap()..=b.parse::<u32>().unwrap()).contains(&uid)
    })
}

fn answer(out: &mut Vec<u8>, l: &Letter, asked: &str) {
    let leaf = |kind: &str, text: &str| {
        format!(
            "(\"TEXT\" \"{kind}\" (\"CHARSET\" \"utf-8\") NIL NIL \"8BIT\" {} 1 NIL NIL NIL NIL)",
            text.len()
        )
    };
    let (item, literal) = if asked.contains("HEADER.FIELDS") {
        let shape = match &l.html {
            Some(html) => format!(
                "({}{} \"ALTERNATIVE\")",
                leaf("PLAIN", &l.text),
                leaf("HTML", html)
            ),
            None => leaf("PLAIN", &l.text),
        };
        (
            format!(
                "FLAGS ({}) INTERNALDATE \"{}\" RFC822.SIZE 900 BODYSTRUCTURE {shape} BODY[HEADER.FIELDS (FROM TO)]",
                l.flags, l.received
            ),
            l.headers.as_str(),
        )
    } else if asked.contains("PEEK[2]") {
        (
            "BODY[2]<0>".to_string(),
            l.html.as_deref().unwrap_or_default(),
        )
    } else {
        ("BODY[1]<0>".to_string(), l.text.as_str())
    };
    out.extend(
        format!(
            "* 1 FETCH (UID {} {item} {{{}}}\r\n{literal})\r\n",
            l.uid,
            literal.len()
        )
        .bytes(),
    );
}
