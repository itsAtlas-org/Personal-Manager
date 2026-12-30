// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

//! What an IMAP server says, read as data (RFC 9051, 7). Pure: bytes in, values out, no network.
//!
//! One response is one buffer: its line, with any literal (`{12}` and twelve bytes) still in it where
//! the server put it. Everything here is somebody else's text, so nothing panics on it, nesting has a
//! limit, and what can't be read is `None`, which the caller says in fixed words.

/// How deep a response's lists may go. A real body structure stays under ten.
const MAX_DEPTH: usize = 40;

/// One value of a response.
#[derive(Clone, PartialEq, Eq)]
pub enum Value {
    Nil,
    /// A bare word: a number, a flag, a name, an item such as `BODY[1]<0>`.
    Atom(String),
    /// A quoted string or a literal, as its bytes.
    Text(Vec<u8>),
    List(Vec<Value>),
}

impl Value {
    pub fn list(&self) -> Option<&[Value]> {
        match self {
            Value::List(items) => Some(items),
            _ => None,
        }
    }

    pub fn number(&self) -> Option<u64> {
        match self {
            Value::Atom(word) => word.parse().ok(),
            _ => None,
        }
    }

    /// A word or a string as text. Bytes that aren't UTF-8 become the replacement character.
    pub fn text(&self) -> Option<String> {
        match self {
            Value::Atom(word) => Some(word.clone()),
            Value::Text(bytes) => Some(String::from_utf8_lossy(bytes).into_owned()),
            _ => None,
        }
    }

    pub fn bytes(&self) -> Option<&[u8]> {
        match self {
            Value::Text(bytes) => Some(bytes),
            Value::Atom(word) => Some(word.as_bytes()),
            _ => None,
        }
    }

    pub fn is(&self, word: &str) -> bool {
        match self {
            Value::Atom(w) => w.eq_ignore_ascii_case(word),
            Value::Text(b) => b.eq_ignore_ascii_case(word.as_bytes()),
            _ => false,
        }
    }
}

/// How a server answered a command, or what it says of itself.
#[derive(Clone, Copy, PartialEq, Eq, Debug)]
pub enum Verdict {
    Ok,
    No,
    Bad,
    Bye,
}

/// One response.
pub enum Response {
    /// The end of the command with this tag, with the values in its brackets.
    Done {
        tag: String,
        verdict: Verdict,
        code: Vec<Value>,
    },
    /// `* OK [...]`, `* BYE`: the server's own word on itself, with the code's values.
    Status { verdict: Verdict, code: Vec<Value> },
    /// Any other `*` line, as its values: `LIST ...`, `SEARCH 1 2`, `12 FETCH (...)`.
    Data(Vec<Value>),
    /// `+ ...`: the server waits for more. PM sends nothing that asks for it.
    More,
}

/// Read one whole response. `None` when it isn't one.
pub fn response(buffer: &[u8]) -> Option<Response> {
    let mut at = Reader { buffer, pos: 0 };
    let tag = at.word()?;
    if tag == "+" {
        return Some(Response::More);
    }
    at.space();
    let start = at.pos;
    let first = at.word().unwrap_or_default();
    let verdict = match first.to_ascii_uppercase().as_str() {
        "OK" | "PREAUTH" => Some(Verdict::Ok),
        "NO" => Some(Verdict::No),
        "BAD" => Some(Verdict::Bad),
        "BYE" => Some(Verdict::Bye),
        _ => None,
    };
    match (tag.as_str(), verdict) {
        // The words after the code are for a person to read: they hold anything, so they aren't parsed.
        ("*", Some(verdict)) => Some(Response::Status {
            verdict,
            code: at.code(),
        }),
        ("*", None) => {
            at.pos = start;
            Some(Response::Data(at.values(None, 0)?))
        }
        (_, Some(verdict)) => Some(Response::Done {
            verdict,
            code: at.code(),
            tag,
        }),
        (_, None) => None,
    }
}

/// How many bytes the literal that ends this line announces (`... {12}`), if it ends in one.
pub fn literal_at_end(line: &[u8]) -> Option<usize> {
    let line = line.strip_suffix(b"\r\n").or(line.strip_suffix(b"\n"))?;
    let open = line.strip_suffix(b"}")?;
    let start = open.iter().rposition(|b| *b == b'{')?;
    let digits = open[start + 1..]
        .strip_suffix(b"+")
        .unwrap_or(&open[start + 1..]);
    if digits.is_empty() || !digits.iter().all(u8::is_ascii_digit) {
        return None;
    }
    std::str::from_utf8(digits).ok()?.parse().ok()
}

struct Reader<'a> {
    buffer: &'a [u8],
    pos: usize,
}

impl Reader<'_> {
    fn peek(&self) -> Option<u8> {
        self.buffer.get(self.pos).copied()
    }

    fn space(&mut self) {
        while matches!(self.peek(), Some(b' ' | b'\r' | b'\n')) {
            self.pos += 1;
        }
    }

    /// A bare word up to a space or a bracket of a list. What stands in square brackets belongs to it,
    /// spaces included: `BODY[HEADER.FIELDS (FROM TO)]`.
    fn word(&mut self) -> Option<String> {
        let start = self.pos;
        let mut square = 0usize;
        while let Some(b) = self.peek() {
            match b {
                b'\r' | b'\n' => break,
                b'[' => square += 1,
                b']' if square == 0 => break,
                b']' => square -= 1,
                b' ' | b'(' | b')' | b'"' if square == 0 => break,
                _ => {}
            }
            self.pos += 1;
        }
        (self.pos > start)
            .then(|| String::from_utf8_lossy(&self.buffer[start..self.pos]).into_owned())
    }

    /// The values in the brackets after a verdict: `[UIDVALIDITY 12]`. Empty when there are none.
    fn code(&mut self) -> Vec<Value> {
        self.space();
        if self.peek() != Some(b'[') {
            return Vec::new();
        }
        self.pos += 1;
        self.values(Some(b']'), 0).unwrap_or_default()
    }

    /// Values up to `close`, which is taken, or to the end of the response when there is none to find.
    fn values(&mut self, close: Option<u8>, depth: usize) -> Option<Vec<Value>> {
        if depth > MAX_DEPTH {
            return None;
        }
        let mut out = Vec::new();
        loop {
            self.space();
            let Some(b) = self.peek() else {
                return close.is_none().then_some(out);
            };
            if Some(b) == close {
                self.pos += 1;
                return Some(out);
            }
            out.push(match b {
                b'(' => {
                    self.pos += 1;
                    Value::List(self.values(Some(b')'), depth + 1)?)
                }
                b'"' => self.quoted()?,
                b'{' => self.literal()?,
                b')' | b']' => return None,
                _ => {
                    let word = self.word()?;
                    if word.eq_ignore_ascii_case("NIL") {
                        Value::Nil
                    } else {
                        Value::Atom(word)
                    }
                }
            });
        }
    }

    fn quoted(&mut self) -> Option<Value> {
        self.pos += 1;
        let mut out = Vec::new();
        loop {
            let b = self.peek()?;
            self.pos += 1;
            match b {
                b'"' => return Some(Value::Text(out)),
                b'\\' => {
                    out.push(self.peek()?);
                    self.pos += 1;
                }
                b => out.push(b),
            }
        }
    }

    fn literal(&mut self) -> Option<Value> {
        let end = self.buffer[self.pos..].iter().position(|b| *b == b'\n')? + self.pos + 1;
        let size = literal_at_end(&self.buffer[self.pos..end])?;
        let stop = end.checked_add(size)?;
        let bytes = self.buffer.get(end..stop)?.to_vec();
        self.pos = stop;
        Some(Value::Text(bytes))
    }
}

/// The items of one `FETCH` answer, by name: `UID 5 FLAGS (\Seen)`.
pub struct Fetched(Vec<(String, Value)>);

impl Fetched {
    /// `12 FETCH (...)`, or `None` for any other data.
    pub fn from_data(data: &[Value]) -> Option<Fetched> {
        let [_, word, items] = data else {
            return None;
        };
        if !word.is("FETCH") {
            return None;
        }
        Some(Fetched(
            items
                .list()?
                .as_chunks::<2>()
                .0
                .iter()
                .filter_map(|pair| Some((pair[0].text()?.to_ascii_uppercase(), pair[1].clone())))
                .collect(),
        ))
    }

    pub fn get(&self, name: &str) -> Option<&Value> {
        self.0.iter().find(|(n, _)| n == name).map(|(_, v)| v)
    }

    /// The one item that is a piece of the message: `BODY[...]`, whatever section it names.
    pub fn section(&self) -> Option<&Value> {
        self.0
            .iter()
            .find(|(n, _)| n.starts_with("BODY["))
            .map(|(_, v)| v)
    }

    pub fn uid(&self) -> Option<u32> {
        self.get("UID")?.number()?.try_into().ok()
    }
}

/// A folder's name as the server writes it (modified UTF-7, RFC 3501 5.1.3) in readable text. A name
/// that isn't written that way is given back as it is.
pub fn folder_name(raw: &str) -> String {
    use base64::Engine as _;
    let engine = base64::engine::general_purpose::STANDARD_NO_PAD;
    let mut out = String::new();
    let mut rest = raw;
    while let Some(at) = rest.find('&') {
        out.push_str(&rest[..at]);
        let Some(end) = rest[at..].find('-') else {
            return raw.to_string();
        };
        let run = &rest[at + 1..at + end];
        if run.is_empty() {
            out.push('&');
        } else {
            let Ok(bytes) = engine.decode(run.replace(',', "/").trim_end_matches('=')) else {
                return raw.to_string();
            };
            let units: Vec<u16> = bytes
                .as_chunks::<2>()
                .0
                .iter()
                .map(|p| u16::from_be_bytes([p[0], p[1]]))
                .collect();
            out.push_str(&String::from_utf16_lossy(&units));
        }
        rest = &rest[at + end + 1..];
    }
    out.push_str(rest);
    out
}

/// [`folder_name`] the other way: a name the person typed as the server wants it written.
pub fn folder_path(name: &str) -> String {
    use base64::Engine as _;
    let engine = base64::engine::general_purpose::STANDARD_NO_PAD;
    let plain = |c: char| (' '..='~').contains(&c);
    let mut out = String::new();
    let mut run: Vec<u8> = Vec::new();
    let end_run = |run: &mut Vec<u8>, out: &mut String| {
        if !run.is_empty() {
            out.push('&');
            out.push_str(&engine.encode(&run).replace('/', ","));
            out.push('-');
            run.clear();
        }
    };
    for c in name.chars() {
        if plain(c) {
            end_run(&mut run, &mut out);
            out.push(c);
            if c == '&' {
                out.push('-');
            }
        } else {
            let mut units = [0u16; 2];
            for unit in c.encode_utf16(&mut units) {
                run.extend(unit.to_be_bytes());
            }
        }
    }
    end_run(&mut run, &mut out);
    out
}

#[cfg(test)]
mod tests {
    use super::*;

    fn data(line: &[u8]) -> Vec<Value> {
        match response(line) {
            Some(Response::Data(values)) => values,
            _ => panic!("not data"),
        }
    }

    #[test]
    fn a_fetch_is_read_with_its_literals_and_its_named_sections() {
        let line = b"* 12 FETCH (UID 41 FLAGS (\\Seen \\Flagged) INTERNALDATE \"29-Dec-2026 09:12:33 +0100\" \
            BODY[HEADER.FIELDS (FROM TO)] {14}\r\nFrom: a (b\r\n\r\n RFC822.SIZE 900)\r\n";
        let got = Fetched::from_data(&data(line)).unwrap();
        assert_eq!(got.uid(), Some(41));
        assert_eq!(got.get("FLAGS").unwrap().list().unwrap().len(), 2);
        assert_eq!(
            got.section().unwrap().bytes().unwrap(),
            b"From: a (b\r\n\r\n"
        );
        assert_eq!(got.get("RFC822.SIZE").unwrap().number(), Some(900));
        // The origin after a partial fetch is part of the item's name.
        let part = data(b"* 1 FETCH (BODY[1.2]<0> \"hi \\\"you\\\"\" UID 9)\r\n");
        let got = Fetched::from_data(&part).unwrap();
        assert_eq!(got.section().unwrap().text().unwrap(), "hi \"you\"");
        assert!(Fetched::from_data(&data(b"* SEARCH 1 2\r\n")).is_none());
    }

    #[test]
    fn a_verdict_keeps_its_code_and_ignores_the_words_after_it() {
        let Some(Response::Done { tag, verdict, code }) =
            response(b"p3 NO [AUTHENTICATIONFAILED] Don't \"quote (me\r\n")
        else {
            panic!("not the end of a command")
        };
        assert_eq!((tag.as_str(), verdict), ("p3", Verdict::No));
        assert!(code.len() == 1 && code[0].is("AUTHENTICATIONFAILED"));
        let Some(Response::Status { verdict, code }) =
            response(b"* OK [UIDVALIDITY 1700000000] UIDs valid\r\n")
        else {
            panic!("not a status")
        };
        assert_eq!(verdict, Verdict::Ok);
        assert!(code[0].is("uidvalidity"));
        assert_eq!(code[1].number(), Some(1_700_000_000));
        assert!(matches!(response(b"+ go on\r\n"), Some(Response::More)));
    }

    #[test]
    fn what_is_not_a_response_is_none_and_never_a_panic() {
        for bad in [
            &b""[..],
            b"\r\n",
            b"p1 WHAT\r\n",
            b"* 1 FETCH (UID 4\r\n",
            b"* LIST (\\A \"/\r\n",
            b"* 1 FETCH (BODY[1] {90}\r\nshort)\r\n",
            b"* 1 FETCH (BODY[1] {99999999999999999999}\r\nx)\r\n",
            b"* )\r\n",
            b"* \"\\",
        ] {
            assert!(response(bad).is_none(), "{}", String::from_utf8_lossy(bad));
        }
        let deep = [b"* ".to_vec(), vec![b'('; 5000], b"\r\n".to_vec()].concat();
        assert!(response(&deep).is_none());
        // Every cut of a real answer is refused or read, and none of them panics.
        let whole = b"* 2 FETCH (UID 7 BODYSTRUCTURE ((\"TEXT\" \"PLAIN\" NIL NIL NIL \"7BIT\" 3 1) \"MIXED\") BODY[1] {3}\r\nabc)\r\n";
        for end in 0..whole.len() {
            let _ = response(&whole[..end]);
        }
    }

    #[test]
    fn a_literal_is_announced_only_at_the_end_of_a_line() {
        assert_eq!(literal_at_end(b"* 1 FETCH (BODY[1] {12}\r\n"), Some(12));
        assert_eq!(literal_at_end(b"x {0}\r\n"), Some(0));
        for none in [
            &b"x {12} y\r\n"[..],
            b"x {}\r\n",
            b"x {1a}\r\n",
            b"x {12}",
            b"}\r\n",
        ] {
            assert_eq!(literal_at_end(none), None);
        }
    }

    #[test]
    fn a_typed_folder_name_is_written_as_the_server_reads_it() {
        assert_eq!(folder_path("Trips/Rome"), "Trips/Rome");
        assert_eq!(folder_path("R&D"), "R&-D");
        assert_eq!(folder_path("Entw\u{fc}rfe"), "Entw&APw-rfe");
        for name in [
            "R&D",
            "&",
            "\u{65e5}\u{672c}\u{8a9e} 2",
            "\u{1f4ec} post",
            "\u{e9}\u{e9} & \u{e9}",
        ] {
            let path = folder_path(name);
            assert!(path.is_ascii());
            assert_eq!(folder_name(&path), name);
        }
    }

    #[test]
    fn a_folder_name_is_readable() {
        assert_eq!(folder_name("Entw&APw-rfe"), "Entwürfe");
        assert_eq!(folder_name("&ZeVnLIqe-"), "日本語");
        assert_eq!(folder_name("Food &- Drink"), "Food & Drink");
        // Not written that way: as it is.
        assert_eq!(folder_name("R&D"), "R&D");
        assert_eq!(folder_name("Receipts"), "Receipts");
    }
}
