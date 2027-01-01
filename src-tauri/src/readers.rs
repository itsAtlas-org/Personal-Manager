// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

//! Who made a document's text out of its file, kept with the document (`documents.read_by`), so that after
//! an improvement PM can read again just the files it changes something for (#1703).
//!
//! Stored as one line, in the order they took part: `convert 1, ocr 1` is a PDF with scanned pages. It goes
//! with the document: in the front matter of its vault file, or in the index-only manifest (INVARIANTS.md
//! I-03). No line means that PM doesn't know: the document is from before this was noted, or its text didn't
//! come out of a file, or a person has changed it since.

use serde::{Deserialize, Serialize};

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
    /// The model that says what a photo shows (`sidecar/pm_describe.py`).
    Describe,
}

impl Reader {
    const ALL: [Self; 7] = [
        Self::Convert,
        Self::Ocr,
        Self::Rows,
        Self::Google,
        Self::Plain,
        Self::Photo,
        Self::Describe,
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
            Self::Describe => "describe",
        }
    }

    /// Goes up when this reader makes better text of files it has read before. That reads every connected
    /// file it took part in again, once, so not for a newer package that reads the same.
    fn version(self) -> u32 {
        match self {
            // 2: a scanned page's columns and tables in order (`sidecar/pm_page.py`).
            Self::Ocr => 2,
            Self::Convert
            | Self::Rows
            | Self::Google
            | Self::Plain
            | Self::Photo
            | Self::Describe => 1,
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

/// Which photos PM says what they show of.
#[derive(Clone, Copy, Debug, Default, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum Describing {
    #[default]
    Off,
    /// The ones PM sees for the first time.
    New,
    /// Those it already had too.
    All,
}

/// What PM can do with pictures now, and is wanted to: nothing without text recognition, and no
/// description without the model for it.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub(crate) struct Pictures {
    /// Read the scanned pages of a PDF.
    pub scans: bool,
    /// Read the text in photos.
    pub photos: bool,
    pub describe: Describing,
}

/// Whether a reader that took part has got better since, or a photo is to be described that isn't. A file
/// whose pictures aren't `seen` now is not "better read" by reading it again, it would lose that text.
pub(crate) fn has_got_better(read_by: Option<&str>, seen: Pictures) -> bool {
    has_got_better_than(read_by, seen, Reader::version)
}

/// Whether text recognition took part.
pub(crate) fn took_ocr(read_by: Option<&str>) -> bool {
    took_part(&parts(read_by), Reader::Ocr)
}

/// Whether the photo was described.
pub(crate) fn is_described(read_by: Option<&str>) -> bool {
    took_part(&parts(read_by), Reader::Describe)
}

/// [`line`] with the model that describes photos added to it. It may be the only one, in a photo from
/// before PM noted who read a file.
pub(crate) fn with_describe(read_by: Option<&str>) -> String {
    let new = line(&[Reader::Describe]);
    match read_by.map(str::trim) {
        None | Some("") => new,
        Some(was) => format!("{was}, {new}"),
    }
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
    let described = took_part(&parts, Reader::Describe);
    if (took_part(&parts, Reader::Ocr) && !is_seen)
        || (described && seen.describe == Describing::Off)
    {
        return false;
    }
    if took_part(&parts, Reader::Photo) && !described && seen.describe == Describing::All {
        return true;
    }
    parts.iter().any(|(reader, was)| *was < version(*reader))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn the_line_names_each_reader_and_its_version() {
        assert_eq!(line(&[Reader::Convert, Reader::Ocr]), "convert 1, ocr 2");
        assert_eq!(line(&[]), "");
        let names: std::collections::HashSet<_> = Reader::ALL.iter().map(|r| r.name()).collect();
        assert_eq!(names.len(), Reader::ALL.len());
    }

    #[test]
    fn only_what_a_better_reader_read_is_read_again() {
        let now = |r: Reader| if r == Reader::Ocr { 2 } else { 1 };
        let seen = |scans, photos| Pictures {
            scans,
            photos,
            describe: Describing::Off,
        };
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
    fn an_older_photo_is_read_again_to_be_described_only_when_that_was_asked_for() {
        let again = |by: &str, photos, describe| {
            let seen = Pictures {
                scans: true,
                photos,
                describe,
            };
            has_got_better(Some(by), seen)
        };
        let (read, described) = ("photo 1, ocr 2", "photo 1, ocr 2, describe 1");
        assert!(again(read, true, Describing::All));
        assert!(!again(read, true, Describing::New));
        // Without the text recognition it would lose its text.
        assert!(!again(read, false, Describing::All));
        assert!(!again(described, true, Describing::All));
        assert!(!again("convert 1, ocr 2", true, Describing::All));
        assert!(
            again("convert 1, ocr 1", true, Describing::Off),
            "a scan from before its columns"
        );
        // A better text recognition, while the photo would lose its description.
        let now = |r: Reader| if r == Reader::Ocr { 3 } else { 1 };
        for (describe, is_better) in [(Describing::Off, false), (Describing::New, true)] {
            let seen = Pictures {
                scans: true,
                photos: true,
                describe,
            };
            assert_eq!(has_got_better_than(Some(described), seen, now), is_better);
        }
    }

    #[test]
    fn a_description_is_added_to_who_read_the_photo() {
        assert_eq!(
            with_describe(Some("photo 1, ocr 1")),
            "photo 1, ocr 1, describe 1"
        );
        for unknown in [None, Some("")] {
            assert_eq!(with_describe(unknown), "describe 1");
            assert!(!is_described(unknown));
        }
        assert!(is_described(Some("describe 1")));
    }

    #[test]
    fn a_text_of_nothing_is_none() {
        assert_eq!(ReadText::of(" \n", &[Reader::Plain]), None);
        let read = ReadText::of(" a\n", &[Reader::Plain]).unwrap();
        assert_eq!((read.text.as_str(), read.by.as_str()), ("a", "plain 1"));
    }
}
