// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

//! A Markdown or plain text file: what the editor is shown of it, and the file again with the edit in it.
//! Its encoding, its byte-order mark, its line ends and the blank lines at either end stay as they were:
//! a line nobody touched is the same bytes afterwards.

use super::{no, Answer, Because};
use crate::ingest::edit::MAX_TEXT_BYTES;

#[derive(Clone, Copy, PartialEq, Eq, Debug)]
enum Encoding {
    Utf8,
    Utf8Marked,
    Utf16Le,
    Utf16Be,
}

fn decode(bytes: &[u8]) -> Answer<(Encoding, String)> {
    let cant = || {
        no(
            Because::NotEditable,
            "This file is in an older text encoding PM can't write safely. Save it as UTF-8 in a text \
             editor to edit it here.",
        )
    };
    let wide = |rest: &[u8], unit: fn([u8; 2]) -> u16| {
        let (pairs, []) = rest.as_chunks::<2>() else {
            return Err(cant());
        };
        let units: Vec<u16> = pairs.iter().map(|pair| unit(*pair)).collect();
        String::from_utf16(&units).map_err(|_| cant())
    };
    let (encoding, text) = match bytes {
        [0xef, 0xbb, 0xbf, rest @ ..] => (
            Encoding::Utf8Marked,
            String::from_utf8(rest.to_vec()).map_err(|_| cant())?,
        ),
        [0xff, 0xfe, rest @ ..] => (Encoding::Utf16Le, wide(rest, u16::from_le_bytes)?),
        [0xfe, 0xff, rest @ ..] => (Encoding::Utf16Be, wide(rest, u16::from_be_bytes)?),
        all => (
            Encoding::Utf8,
            String::from_utf8(all.to_vec()).map_err(|_| cant())?,
        ),
    };
    // UTF-16 without its mark reads as text with a zero in every other place.
    if text.contains('\0') {
        return Err(cant());
    }
    Ok((encoding, text))
}

fn encode(encoding: Encoding, text: &str) -> Vec<u8> {
    match encoding {
        Encoding::Utf8 => text.as_bytes().to_vec(),
        Encoding::Utf8Marked => [b"\xef\xbb\xbf", text.as_bytes()].concat(),
        Encoding::Utf16Le => [0xfeff]
            .into_iter()
            .chain(text.encode_utf16())
            .flat_map(u16::to_le_bytes)
            .collect(),
        Encoding::Utf16Be => [0xfeff]
            .into_iter()
            .chain(text.encode_utf16())
            .flat_map(u16::to_be_bytes)
            .collect(),
    }
}

/// The lines of a text, each with the end it has.
fn lines(text: &str) -> Vec<(&str, &str)> {
    let mut out = Vec::new();
    let mut rest = text;
    while let Some(at) = rest.find(['\n', '\r']) {
        let end = if rest[at..].starts_with("\r\n") { 2 } else { 1 };
        out.push((&rest[..at], &rest[at..at + end]));
        rest = &rest[at + end..];
    }
    out.push((rest, ""));
    out
}

/// Which of the lines the editor is shown: all but the empty ones at either end.
fn shown_lines(all: &[(&str, &str)]) -> std::ops::Range<usize> {
    let filled = |(line, _): &(&str, &str)| !line.is_empty();
    match all.iter().position(filled) {
        Some(first) => first..all.iter().rposition(filled).unwrap_or(first) + 1,
        None => 0..0,
    }
}

/// The text as the editor has it: line feeds only, and no blank lines at either end, as a vault document's.
pub(super) fn shown(bytes: &[u8]) -> Answer<String> {
    let (_, text) = decode(bytes)?;
    if text.len() > MAX_TEXT_BYTES {
        return Err(too_long());
    }
    let all = lines(&text);
    let shown: Vec<&str> = all[shown_lines(&all)]
        .iter()
        .map(|(line, _)| *line)
        .collect();
    Ok(shown.join("\n"))
}

fn too_long() -> super::No {
    no(
        Because::TooLong,
        "This is too long to edit in PM (the most is 2 MB of text).",
    )
}

/// The file with `new` for the text [`shown`] gave.
pub(super) fn rewritten(bytes: &[u8], new: &str) -> Answer<Vec<u8>> {
    if new.len() > MAX_TEXT_BYTES {
        return Err(too_long());
    }
    let (encoding, text) = decode(bytes)?;
    let all = lines(&text);
    let part = shown_lines(&all);
    let old = &all[part.clone()];
    let wanted = new.replace("\r\n", "\n").replace('\r', "\n");
    let wanted: Vec<&str> = wanted.trim_matches('\n').split('\n').collect();

    // The lines at the start and at the end that nobody touched keep their own ends. The others get the
    // one most of the file has.
    let same = |(a, b): (&(&str, &str), &&str)| a.0 == *b;
    let head = old.iter().zip(&wanted).take_while(|p| same(*p)).count();
    let most = old.len().min(wanted.len()) - head;
    let tail = old
        .iter()
        .rev()
        .zip(wanted.iter().rev())
        .take(most)
        .take_while(|p| same(*p))
        .count();
    let count = |end: &str| all.iter().filter(|(_, e)| *e == end).count();
    let usual = ["\n", "\r\n", "\r"]
        .into_iter()
        .rev()
        .max_by_key(|end| count(end))
        .unwrap_or("\n");

    let mut out = String::with_capacity(text.len() + new.len());
    for (line, end) in &all[..part.start] {
        out.push_str(line);
        out.push_str(end);
    }
    let last = wanted.len() - 1;
    for (n, line) in wanted.iter().enumerate() {
        out.push_str(line);
        if n == last {
            break;
        }
        let kept = if n < head {
            old.get(n)
        } else if n >= wanted.len() - tail {
            old.get(old.len() - (wanted.len() - n))
        } else {
            None
        };
        out.push_str(match kept {
            Some((_, end)) if !end.is_empty() => end,
            _ => usual,
        });
    }
    // How the file ended is how it ends.
    let after = part.end.checked_sub(1).and_then(|n| all.get(n));
    out.push_str(after.map_or("", |(_, end)| end));
    for (line, end) in &all[part.end..] {
        out.push_str(line);
        out.push_str(end);
    }
    Ok(encode(encoding, &out))
}

#[cfg(test)]
mod tests {
    use super::*;

    fn again(file: &[u8], new: &str) -> Vec<u8> {
        rewritten(file, new).unwrap()
    }

    #[test]
    fn a_text_nobody_changed_is_the_same_bytes() {
        for file in [
            &b"one\ntwo\n"[..],
            b"",
            b"\n\n",
            b"\r\n one\r\ntwo\nthree\r\n\r\n",
            b"no end",
            b"\xef\xbb\xbfmarked\r\n",
            b"\xff\xfeh\0i\0\r\0\n\0",
            b"\xfe\xff\0h\0i",
        ] {
            assert_eq!(again(file, &shown(file).unwrap()), file, "{file:?}");
        }
    }

    #[test]
    fn a_new_line_gets_the_ends_the_file_has_and_the_others_keep_theirs() {
        let file = b"\r\none\r\ntwo\nthree\r\nfour\r\n\r\n";
        assert_eq!(shown(file).unwrap(), "one\ntwo\nthree\nfour");
        assert_eq!(
            again(file, "one\ntwo\nnew\nthree 3\nfour"),
            b"\r\none\r\ntwo\nnew\r\nthree 3\r\nfour\r\n\r\n"
        );
        assert_eq!(again(b"a\nb", "a"), b"a");
        assert_eq!(again(b"a\r\na\r\n", "a\na\na"), b"a\r\na\r\na\r\n");
        assert_eq!(again(b"", "new"), b"new");
    }

    #[test]
    fn the_encoding_stays_and_one_pm_cant_write_is_refused() {
        assert_eq!(again(b"\xff\xfeh\0i\0", "h\u{e9}"), b"\xff\xfeh\0\xe9\0");
        for file in [&b"caf\xe9"[..], b"h\0i\0", b"\xff\xfeh"] {
            assert_eq!(shown(file).unwrap_err().because, Because::NotEditable);
            assert!(rewritten(file, "x").is_err());
        }
        let long = "x".repeat(MAX_TEXT_BYTES + 1);
        assert_eq!(
            shown(long.as_bytes()).unwrap_err().because,
            Because::TooLong
        );
    }
}
