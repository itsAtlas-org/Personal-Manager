// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

//! Who made a document's text out of its file, kept with the document (`documents.read_by`), so that after
//! an improvement PM can read again just the files it changes something for (#1703).
//!
//! Stored as one line, in the order they took part: `convert 1, ocr 1` is a PDF with scanned pages. It goes
//! with the document: in the front matter of its vault file, or in the index-only manifest (INVARIANTS.md
//! I-03). No line means that PM doesn't know: the document is from before this was noted, or its text didn't
//! come out of a file, or a person has changed it since.

/// One way PM makes text out of a file.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub(crate) enum Reader {
    /// The document engine's conversion (`convert`): PDF, Word, PowerPoint, HTML and the like.
    Convert,
    /// Text recognition: a photo, or the scanned pages of a PDF.
    Ocr,
    /// The rows of a spreadsheet, each with the names of its columns (`spreadsheets.rs`).
    Rows,
    /// What Google writes out of its own kinds of files (`drive::fetch_body`).
    Google,
    /// A text file, as it is.
    Plain,
    /// What a photo says about itself: its date, its place, its size.
    Photo,
}

impl Reader {
    const ALL: [Self; 6] = [
        Self::Convert,
        Self::Ocr,
        Self::Rows,
        Self::Google,
        Self::Plain,
        Self::Photo,
    ];

    /// What is stored. Never changes.
    fn name(self) -> &'static str {
        match self {
            Self::Convert => "convert",
            Self::Ocr => "ocr",
            Self::Rows => "rows",
            Self::Google => "google",
            Self::Plain => "plain",
            Self::Photo => "photo",
        }
    }

    /// Goes up when this reader makes better text of files it has read before. That reads every connected
    /// file it took part in again, once, so not for a newer package that reads the same.
    fn version(self) -> u32 {
        match self {
            Self::Convert | Self::Ocr | Self::Rows | Self::Google | Self::Plain | Self::Photo => 1,
        }
    }
}

/// A file's text, and who read it.
#[derive(Clone, Debug, PartialEq, Eq)]
pub(crate) struct ReadText {
    pub text: String,
    /// As [`line`] writes it.
    pub by: String,
}

impl ReadText {
    /// `text` without the space around it, or `None` when nothing is left.
    pub fn of(text: &str, by: &[Reader]) -> Option<Self> {
        let text = text.trim();
        (!text.is_empty()).then(|| Self {
            text: text.to_string(),
            by: line(by),
        })
    }
}

/// The line kept with a document that these read.
pub(crate) fn line(by: &[Reader]) -> String {
    let each: Vec<String> = by
        .iter()
        .map(|r| format!("{} {}", r.name(), r.version()))
        .collect();
    each.join(", ")
}

/// In which pictures the text can be read, and is wanted: both are `false` without text recognition.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub(crate) struct Pictures {
    /// The scanned pages of a PDF.
    pub scans: bool,
    pub photos: bool,
}

/// Whether a reader that took part has got better since. A file whose pictures aren't `seen` now is not
/// "better read" by reading it again, it would lose that text.
pub(crate) fn has_got_better(read_by: Option<&str>, seen: Pictures) -> bool {
    has_got_better_than(read_by, seen, Reader::version)
}

/// Whether text recognition took part.
pub(crate) fn took_ocr(read_by: Option<&str>) -> bool {
    took_part(&parts(read_by), Reader::Ocr)
}

fn took_part(parts: &[(Reader, u32)], reader: Reader) -> bool {
    parts.iter().any(|(r, _)| *r == reader)
}

/// What [`line`] wrote, without a name or a number this build doesn't know: that is a newer one's.
fn parts(read_by: Option<&str>) -> Vec<(Reader, u32)> {
    read_by
        .unwrap_or_default()
        .split(',')
        .filter_map(|part| {
            let (name, number) = part.trim().split_once(' ')?;
            let reader = Reader::ALL.into_iter().find(|r| r.name() == name)?;
            Some((reader, number.parse().ok()?))
        })
        .collect()
}

fn has_got_better_than(
    read_by: Option<&str>,
    seen: Pictures,
    version: impl Fn(Reader) -> u32,
) -> bool {
    let parts = parts(read_by);
    let is_seen = if took_part(&parts, Reader::Photo) {
        seen.photos
    } else {
        seen.scans
    };
    if took_part(&parts, Reader::Ocr) && !is_seen {
        return false;
    }
    parts.iter().any(|(reader, was)| *was < version(*reader))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn the_line_names_each_reader_and_its_version() {
        assert_eq!(line(&[Reader::Convert, Reader::Ocr]), "convert 1, ocr 1");
        assert_eq!(line(&[]), "");
        let names: std::collections::HashSet<_> = Reader::ALL.iter().map(|r| r.name()).collect();
        assert_eq!(names.len(), Reader::ALL.len());
    }

    #[test]
    fn only_what_a_better_reader_read_is_read_again() {
        let now = |r: Reader| if r == Reader::Ocr { 2 } else { 1 };
        let seen = |scans, photos| Pictures { scans, photos };
        let better = |by: &str, all| has_got_better_than(Some(by), seen(all, all), now);
        assert!(better("convert 1, ocr 1", true));
        assert!(better("photo 1, ocr 1", true));
        assert!(!better("convert 1", true));
        assert!(!better("convert 1, ocr 2", true));
        // It would come back without the text of its scanned pages.
        assert!(!better("convert 1, ocr 1", false));
        let photo =
            |photos: bool| has_got_better_than(Some("photo 1, ocr 1"), seen(!photos, photos), now);
        assert!(photo(true) && !photo(false));
        // A newer PM's, a person's, and one from before.
        for other in ["ocr 3", "seer 1", "", "ocr", "ocr one"] {
            assert!(!better(other, true), "{other}");
        }
        assert!(!has_got_better_than(None, seen(true, true), now));
    }

    #[test]
    fn a_text_of_nothing_is_none() {
        assert_eq!(ReadText::of(" \n", &[Reader::Plain]), None);
        let read = ReadText::of(" a\n", &[Reader::Plain]).unwrap();
        assert_eq!((read.text.as_str(), read.by.as_str()), ("a", "plain 1"));
    }
}
