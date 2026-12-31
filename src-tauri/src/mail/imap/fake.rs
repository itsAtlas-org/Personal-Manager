// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

//! A mail server for the tests, over a pipe in memory: enough IMAP to answer what PM says, with made-up
//! mail. It panics on anything that would change a mailbox, so every test that syncs is also a test that
//! a sync only reads. The tests of filing and of the copy in Sent ask for one that can be changed
//! ([`Mailbox::files`]), which still panics on anything that deletes.

use std::sync::{Arc, Mutex};

use base64::Engine;
use tokio::io::{AsyncBufReadExt, AsyncReadExt, AsyncWriteExt, BufReader, DuplexStream};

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
    /// The pictures sent for the page: the name of each, and the bytes.
    pub pictures: Vec<(&'static str, Vec<u8>)>,
    /// The files that came with a mail that has a page.
    pub files: Vec<(&'static str, Vec<u8>)>,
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
            pictures: Vec::new(),
            files: Vec::new(),
        }
    }
}

#[derive(Clone)]
pub struct Drawer {
    pub path: &'static str,
    pub marks: &'static str,
    pub validity: u32,
    pub letters: Vec<Letter>,
    /// The highest number a mail that left had: no other mail gets it.
    left: u32,
}

impl Drawer {
    pub fn new(path: &'static str, letters: Vec<Letter>) -> Drawer {
        Drawer {
            path,
            marks: "\\HasNoChildren",
            validity: 1,
            letters,
            left: 0,
        }
    }

    /// The number its next mail gets.
    fn next(&self) -> u32 {
        let highest = self.letters.iter().map(|l| l.uid).max().unwrap_or(0);
        highest.max(self.left) + 1
    }
}

/// How a mailbox that can be changed answers a move.
#[derive(Clone, Copy, PartialEq, Eq)]
pub enum Says {
    /// Where each mail is now, before the end of the command or in it.
    NewNumbers,
    NewNumbersAtTheEnd,
    /// Only that it is done.
    Nothing,
    /// It moves the mail and the line goes dead before it says so.
    HangsUp,
    No(&'static str),
}

/// How a server of another make goes about it. By default it is much like iCloud's.
#[derive(Clone, Copy)]
pub struct Manner {
    /// What it says it can do before anybody signed in, and after.
    pub can: [&'static str; 2],
    /// What stands between a folder and the one inside it.
    pub separator: &'static str,
    /// It says what a folder is for only to who asks for that. Otherwise each mark is shown.
    pub uses_when_asked: bool,
    /// It writes folder names as literals, and the names of headers in quotes.
    pub wordy: bool,
    /// It says nothing at all to a search that finds nothing.
    pub quiet: bool,
}

impl Default for Manner {
    fn default() -> Self {
        Manner {
            can: ["IMAP4rev1"; 2],
            separator: "/",
            uses_when_asked: false,
            wordy: false,
            quiet: false,
        }
    }
}

#[derive(Clone, Default)]
pub struct Mailbox {
    pub manner: Manner,
    /// The one password it takes, when it matters. In letters outside ASCII it comes after the line.
    pub password: Option<&'static str>,
    pub drawers: Vec<Drawer>,
    /// What the server says to a sign-in it refuses.
    pub refuses: Option<&'static str>,
    /// It hangs up at the first line that has these words.
    pub hangs_up_at: Option<&'static str>,
    /// It can be changed, and says this to a move. What it holds then is [`Mailbox::now`].
    pub files: Option<Says>,
    pub changed: Arc<Mutex<Option<Vec<Drawer>>>>,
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
        Client::greeted(self.line()).await.expect("it says hello")
    }

    /// A line to it, on which it is about to say hello.
    pub fn line(&self) -> DuplexStream {
        let (near, far) = tokio::io::duplex(4096);
        tokio::spawn(self.clone().serve(far));
        near
    }

    pub fn heard(&self) -> Vec<String> {
        self.heard.lock().unwrap().clone()
    }

    /// What it holds, with everything that was changed.
    pub fn now(&self) -> Vec<Drawer> {
        let changed = self.changed.lock().unwrap();
        changed.clone().unwrap_or_else(|| self.drawers.clone())
    }

    /// The subjects in a folder, for a test to look at.
    pub fn holds(&self, path: &str) -> Vec<String> {
        self.now()
            .iter()
            .filter(|d| d.path == path)
            .flat_map(|d| &d.letters)
            .map(|l| {
                let from = l.headers.split("Subject: ").nth(1).unwrap();
                from.split("\r\n").next().unwrap().to_string()
            })
            .collect()
    }

    /// Do what `said` asks of a mailbox that can be changed: what it says to it, and how it ends.
    fn change(&self, said: &str, open: &str) -> (String, String) {
        let says = self.files.expect("PM tried to change a mailbox");
        let mut all = self.now();
        let ok = || (String::new(), "OK done".to_string());
        let end = if let Some(name) = said.strip_prefix("CREATE ") {
            let path = name.trim_matches('"').to_string();
            if all.iter().any(|d| d.path == path) {
                return (String::new(), "NO [ALREADYEXISTS] it is there".into());
            }
            all.push(Drawer::new(Box::leak(path.into_boxed_str()), Vec::new()));
            ok()
        } else if let Some(name) = said.strip_prefix("SUBSCRIBE ") {
            assert!(all.iter().any(|d| d.path == name.trim_matches('"')));
            ok()
        } else if let Some(rest) = said.strip_prefix("UID STORE ") {
            let (set, how) = rest.split_once(' ').unwrap();
            let seen = match how {
                "+FLAGS.SILENT (\\Seen)" => "\\Seen",
                "-FLAGS.SILENT (\\Seen)" => "",
                _ => panic!("PM may only change the read mark: {said}"),
            };
            for l in &mut named(&mut all, open).letters {
                if in_set(set, l.uid) {
                    l.flags = seen;
                }
            }
            ok()
        } else {
            let rest = said.strip_prefix("UID MOVE ").expect("a move");
            let (set, to) = rest.split_once(' ').unwrap();
            let to = to.trim_matches('"');
            if let Says::No(code) = says {
                return (String::new(), format!("NO {code}"));
            }
            if !all.iter().any(|d| d.path == to) {
                return (String::new(), "NO [TRYCREATE] no such folder".into());
            }
            let from = named(&mut all, open);
            from.left = from.next() - 1;
            let (go, stay): (Vec<_>, Vec<_>) =
                from.letters.drain(..).partition(|l| in_set(set, l.uid));
            from.letters = stay;
            let to = named(&mut all, to);
            let (mut was, mut is) = (Vec::new(), Vec::new());
            for mut l in go {
                was.push(l.uid.to_string());
                l.uid = to.next();
                is.push(l.uid.to_string());
                to.letters.push(l);
            }
            let told = format!(
                "OK [COPYUID {} {} {}] moved",
                to.validity,
                was.join(","),
                is.join(",")
            );
            match says {
                _ if was.is_empty() => ok(),
                Says::NewNumbers => (format!("* {told}\r\n* 1 EXPUNGE\r\n"), "OK done".into()),
                Says::NewNumbersAtTheEnd => ("* 1 EXPUNGE\r\n".into(), told),
                _ => ok(),
            }
        };
        *self.changed.lock().unwrap() = Some(all);
        end
    }

    async fn serve(self, stream: DuplexStream) {
        let mut stream = BufReader::new(stream);
        let _ = stream.get_mut().write_all(b"* OK ready\r\n").await;
        let mut open: Option<Drawer> = None;
        let mut inside = false;
        loop {
            let mut line = String::new();
            if !matches!(stream.read_line(&mut line).await, Ok(n) if n > 0) {
                return;
            }
            let (tag, said) = line.trim_end().split_once(' ').expect("a tag");
            for word in ["COPY", "EXPUNGE", "DELETE", "RENAME", "BODY["] {
                assert!(!said.contains(word), "PM never says this: {said}");
            }
            for word in [
                "STORE",
                "MOVE",
                "CREATE",
                "SUBSCRIBE \"",
                "SELECT",
                "APPEND",
            ] {
                assert!(
                    self.files.is_some() || !said.contains(word),
                    "PM tried to change a mailbox: {said}"
                );
            }
            let now = self.now();
            // What an open folder holds is what it holds now.
            open = open.and_then(|o| now.iter().find(|d| d.path == o.path).cloned());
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
            if let Some(rest) = said.strip_prefix("LOGIN") {
                let given = match rest.strip_suffix('}').and_then(|r| r.rsplit_once(" {")) {
                    Some((_, size)) => {
                        stream.get_mut().write_all(b"+ go on\r\n").await.unwrap();
                        let mut secret = vec![0; size.parse::<usize>().unwrap() + 2];
                        stream.read_exact(&mut secret).await.unwrap();
                        String::from_utf8(secret).unwrap()
                    }
                    None => rest.rsplit(' ').next().unwrap().replace('"', ""),
                };
                if self.password.is_some_and(|p| given.trim_end() != p) {
                    verdict = "NO [AUTHENTICATIONFAILED] no".into();
                }
                if let Some(says) = self.refuses {
                    verdict = format!("NO {says}");
                }
                inside = true;
            } else if said == "CAPABILITY" {
                let can = self.manner.can[usize::from(inside)];
                out.extend(format!("* CAPABILITY {can}\r\n").bytes());
            } else if said.starts_with("LIST") {
                let asked = said.ends_with(" RETURN (SPECIAL-USE)");
                let sep = self.manner.separator;
                for d in &now {
                    let marks = match self.manner.uses_when_asked && !asked {
                        true => "",
                        false => d.marks,
                    };
                    let path = match self.manner.wordy {
                        true => format!("{{{}}}\r\n{}", d.path.len(), d.path),
                        false => format!("\"{}\"", d.path),
                    };
                    out.extend(format!("* LIST ({marks}) \"{sep}\" {path}\r\n").bytes());
                }
            } else if let Some(rest) = said.strip_prefix("STATUS ") {
                match find(&now, rest) {
                    Some(d) => {
                        out.extend(
                            format!(
                            "* STATUS \"{}\" (MESSAGES {} UIDNEXT {} UIDVALIDITY {} UNSEEN {})\r\n",
                            d.path,
                            d.letters.len(),
                            d.next(),
                            d.validity,
                            d.letters.iter().filter(|l| !l.flags.contains("Seen")).count()
                        )
                            .bytes(),
                        )
                    }
                    None => verdict = "NO [NONEXISTENT] no such folder".into(),
                }
            } else if let Some(rest) = said
                .strip_prefix("EXAMINE ")
                .or(said.strip_prefix("SELECT "))
            {
                open = find(&now, rest).cloned();
                match &open {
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
            } else if let Some(rest) = said.strip_prefix("APPEND ") {
                let (path, size) = rest.split_once(" (\\Seen) {").expect("a folder and a size");
                let size: usize = size.trim_end_matches('}').parse().unwrap();
                stream.get_mut().write_all(b"+ go on\r\n").await.unwrap();
                let mut mail = vec![0; size + 2];
                stream.read_exact(&mut mail).await.unwrap();
                assert_eq!(&mail[size..], b"\r\n", "the mail is as long as it said");
                let (headers, text) = std::str::from_utf8(&mail[..size])
                    .unwrap()
                    .split_once("\r\n\r\n")
                    .unwrap();
                let mut all = self.now();
                let drawer = named(&mut all, path.trim_matches('"'));
                drawer.letters.push(Letter {
                    uid: drawer.next(),
                    flags: "\\Seen",
                    received: "29-Dec-2026 12:00:00 +0000".into(),
                    headers: format!("{headers}\r\n\r\n"),
                    text: text.into(),
                    html: None,
                    pictures: Vec::new(),
                    files: Vec::new(),
                });
                *self.changed.lock().unwrap() = Some(all);
            } else if let Some(id) = said.strip_prefix("UID SEARCH HEADER MESSAGE-ID ") {
                let line = format!("Message-ID: {}\r\n", id.trim_matches('"'));
                let found: String = open
                    .iter()
                    .flat_map(|d| &d.letters)
                    .filter(|l| l.headers.contains(&line))
                    .map(|l| format!(" {}", l.uid))
                    .collect();
                out.extend(format!("* SEARCH{found}\r\n").bytes());
            } else if let Some(set) = said.strip_prefix("UID SEARCH UID ") {
                let found: String = open
                    .iter()
                    .flat_map(|d| &d.letters)
                    .filter(|l| in_set(set, l.uid))
                    .map(|l| format!(" {}", l.uid))
                    .collect();
                out.extend(format!("* SEARCH{found}\r\n").bytes());
            } else if let Some(which) = said.strip_prefix("UID SEARCH ") {
                let flag = match which {
                    "FLAGGED" => "Flagged",
                    "ANSWERED" => "Answered",
                    _ => "Seen",
                };
                let found: Vec<String> = open
                    .as_ref()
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
                if !(self.manner.quiet && found.is_empty()) {
                    out.extend(format!("* SEARCH {}\r\n", found.join(" ")).bytes());
                }
            } else if let Some(rest) = said.strip_prefix("UID FETCH ") {
                let set = rest.split(' ').next().unwrap();
                for l in &open.as_ref().expect("a folder is open").letters {
                    if in_set(set, l.uid) {
                        let mut one = Vec::new();
                        answer(&mut one, l, rest);
                        if self.manner.wordy {
                            let text = String::from_utf8(one).unwrap();
                            one = text
                                .replacen(
                                    "HEADER.FIELDS (FROM TO)",
                                    "HEADER.FIELDS (\"FROM\" \"TO\")",
                                    1,
                                )
                                .into_bytes();
                        }
                        out.extend(one);
                    }
                }
            } else if said != "LOGOUT" {
                let path = open.as_ref().map_or("", |d| d.path);
                let dies = self.files == Some(Says::HangsUp) && said.contains("MOVE");
                let (said, end) = self.change(said, path);
                if dies {
                    return;
                }
                out.extend(said.bytes());
                verdict = end;
            }
            out.extend(format!("{tag} {verdict}\r\n").bytes());
            if stream.get_mut().write_all(&out).await.is_err() {
                return;
            }
        }
    }
}

fn find<'d>(drawers: &'d [Drawer], rest: &str) -> Option<&'d Drawer> {
    let name = rest.strip_prefix('"')?.split('"').next()?;
    drawers.iter().find(|d| d.path == name)
}

fn named<'d>(drawers: &'d mut [Drawer], path: &str) -> &'d mut Drawer {
    drawers
        .iter_mut()
        .find(|d| d.path == path)
        .expect("a folder is open")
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
    // In lines, as a mail has them.
    let letters: Vec<String> = l
        .pictures
        .iter()
        .chain(&l.files)
        .map(|(_, bytes)| {
            let all = base64::engine::general_purpose::STANDARD.encode(bytes);
            let (a, b) = all.split_at(all.len() / 2);
            format!("{a}\r\n{b}\r\n")
        })
        .collect();
    let of_answers: String = l
        .headers
        .lines()
        .filter(|line| {
            ["Reply-To:", "References:", "In-Reply-To:"]
                .iter()
                .any(|name| line.starts_with(name))
        })
        .map(|line| format!("{line}\r\n"))
        .chain(["\r\n".to_string()])
        .collect();
    let (item, literal) = if asked.contains("(REPLY-TO REFERENCES IN-REPLY-TO)") {
        (
            "BODY[HEADER.FIELDS (REPLY-TO REFERENCES IN-REPLY-TO)]".to_string(),
            of_answers.as_str(),
        )
    } else if asked.contains("HEADER.FIELDS") {
        let pictures: String = l
            .pictures
            .iter()
            .zip(&letters)
            .map(|((name, _), data)| {
                format!(
                    "(\"IMAGE\" \"PNG\" NIL \"<{name}>\" NIL \"BASE64\" {} NIL (\"INLINE\" NIL) NIL NIL)",
                    data.len()
                )
            })
            .collect();
        let files: String = l
            .files
            .iter()
            .zip(&letters[l.pictures.len()..])
            .map(|((name, _), data)| {
                format!(
                    "(\"APPLICATION\" \"PDF\" NIL NIL NIL \"BASE64\" {} NIL (\"ATTACHMENT\" (\"FILENAME\" \"{name}\")) NIL NIL)",
                    data.len()
                )
            })
            .collect();
        let shape = match &l.html {
            Some(html) => format!(
                "({}{}{pictures}{files} \"ALTERNATIVE\")",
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
    } else if let Some((n, data)) =
        (letters.iter().enumerate()).find(|(n, _)| asked.contains(&format!("PEEK[{}]", n + 3)))
    {
        (format!("BODY[{}]<0>", n + 3), data.as_str())
    } else {
        ("BODY[1]<0>".to_string(), l.text.as_str())
    };
    // The piece that was asked for: `]<from.most>`.
    let piece = asked
        .split_once("]<")
        .and_then(|(_, p)| p.split_once('>')?.0.split_once('.'));
    let bytes = literal.as_bytes();
    let bytes = match piece {
        Some((from, most)) => {
            let from = from.parse::<usize>().unwrap().min(bytes.len());
            &bytes[from..bytes.len().min(from + most.parse::<usize>().unwrap())]
        }
        None => bytes,
    };
    out.extend(format!("* 1 FETCH (UID {} {item} {{{}}}\r\n", l.uid, bytes.len()).bytes());
    out.extend(bytes);
    out.extend(b")\r\n");
}
