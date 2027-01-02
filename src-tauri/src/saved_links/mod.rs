// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

//! Links somebody saves from the web (#1691): a video, a post, an article. A saved link is a document like any
//! other, so it is filed, found and read as the rest is. Here is what makes it one: [`link`] brings its many
//! addresses down to one, [`look`] asks the site what it is, [`page`] reads an ordinary page, and [`markdown`]
//! writes the document. `commands/saved_links.rs` puts them together.
//!
//! Which document has which link is in `saved_links`, so that the same one isn't kept twice. A link whose
//! document was deleted counts as not saved.

pub mod link;
pub mod look;
pub mod page;

use rusqlite::{params, Connection, OptionalExtension};
use serde::Deserialize;

use crate::app_language::{say, say_with};
use crate::chat_documents::{as_typed, one_line};
use crate::error::Result;
use link::{host, Link, Site};

/// The most of a page's or a video's words that is kept, in bytes.
pub const MOST_TEXT: usize = 512 * 1024;
pub const MOST_NOTE: usize = 20_000;
/// As long as a document's title may be, in letters.
const LONGEST_TITLE: usize = 200;

/// How a link got here. The phone and the browser will hand theirs to the same command.
#[derive(Clone, Copy, PartialEq, Eq, Debug, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum CameFrom {
    Paste,
    Share,
    Browser,
}

impl CameFrom {
    fn column(self) -> &'static str {
        match self {
            Self::Paste => "paste",
            Self::Share => "share",
            Self::Browser => "browser",
        }
    }
}

/// The document a link is in: its row, its lasting name and its title.
#[derive(Clone, PartialEq, Eq, Debug)]
pub struct InPm {
    pub id: i64,
    pub document: String,
    pub title: String,
}

pub fn saved(conn: &Connection, url: &str) -> Result<Option<InPm>> {
    Ok(conn
        .query_row(
            "SELECT d.id, d.source_id, d.title FROM saved_links s \
             JOIN documents d ON d.source_id = s.document WHERE s.url = ?1",
            [url],
            |r| {
                Ok(InPm {
                    id: r.get(0)?,
                    document: r.get(1)?,
                    title: r.get(2)?,
                })
            },
        )
        .optional()?)
}

/// Write down which document has the link, and forget the links whose documents are gone.
pub fn remember(
    conn: &Connection,
    url: &str,
    from: CameFrom,
    document: &str,
    now: i64,
) -> Result<()> {
    conn.execute(
        "DELETE FROM saved_links WHERE NOT EXISTS \
         (SELECT 1 FROM documents d WHERE d.source_id = saved_links.document)",
        [],
    )?;
    conn.execute(
        "INSERT INTO saved_links(id, url, came_from, document, saved_at) VALUES (?1, ?2, ?3, ?4, ?5) \
         ON CONFLICT(url) DO UPDATE SET came_from = excluded.came_from, \
         document = excluded.document, saved_at = excluded.saved_at",
        params![uuid::Uuid::new_v4().to_string(), url, from.column(), document, now],
    )?;
    Ok(())
}

/// The document's title: the one on the page, or where the link goes.
pub fn title(typed: &str, link: &Link) -> String {
    let typed: String = one_line(typed).chars().take(LONGEST_TITLE).collect();
    if typed.trim().is_empty() {
        say_with("Link to {site}", &[("site", &site(link))])
    } else {
        typed
    }
}

fn site(link: &Link) -> String {
    match link.site {
        Site::Youtube => "YouTube".into(),
        Site::Instagram => "Instagram".into(),
        Site::Closed | Site::Page => host(&link.url),
    }
}

/// The document. The title, the channel and the text are other people's words, so all of it is written to show
/// as it is and to mean nothing in Markdown.
pub fn markdown(link: &Link, by: &str, note: &str, text: &str) -> String {
    let site = site(link);
    let by = one_line(by);
    let from = if by.is_empty() || by.eq_ignore_ascii_case(&site) {
        as_typed(&site)
    } else {
        format!("{} · {}", as_typed(&site), as_typed(&by))
    };
    // A browser's address has no `<`, `>` or space in it, so this one can't end early.
    let mut out = format!("<{}>\n\n{from}\n", link.url);
    let note = paragraphs(up_to(note, MOST_NOTE));
    if !note.is_empty() {
        out.push_str(&format!("\n## {}\n\n{note}\n", say("Your note")));
    }
    let text = paragraphs(up_to(text, MOST_TEXT));
    if !text.is_empty() {
        out.push_str(&format!("\n## {}\n\n{text}\n", say("What it says")));
    }
    out
}

/// A note for a link that is saved already, for the end of its document. `None` when there are no words in it.
pub fn another_note(note: &str, day: &str) -> Option<String> {
    let note = paragraphs(up_to(note, MOST_NOTE));
    let heading = say_with("Your note of {day}", &[("day", day)]);
    (!note.is_empty()).then(|| format!("\n## {heading}\n\n{note}\n"))
}

/// Plain text as Markdown with the same paragraphs.
fn paragraphs(text: &str) -> String {
    let mut all: Vec<String> = Vec::new();
    let mut open = String::new();
    for line in text.lines().chain([""]) {
        if !line.trim().is_empty() {
            open.push_str(line);
            open.push('\n');
        } else if !open.is_empty() {
            let mut words = as_typed(&open);
            // The first line isn't behind a name here, as it is in a chat.
            if words.starts_with(['#', '>', '-', '+', '=', '|', '_']) {
                words.insert(0, '\\');
            }
            all.push(words);
            open.clear();
        }
    }
    all.join("\n\n")
}

fn up_to(text: &str, most: usize) -> &str {
    let mut end = text.len().min(most);
    while !text.is_char_boundary(end) {
        end -= 1;
    }
    &text[..end]
}

#[cfg(test)]
mod tests {
    use super::*;

    fn video() -> Link {
        link::find("https://youtu.be/aBc-123_xYz").unwrap()
    }

    #[test]
    fn a_document_has_the_link_who_made_it_the_note_and_the_words() {
        assert_eq!(
            markdown(
                &video(),
                "Ada's Channel",
                "For the garden\n\nAsk Ben",
                "First.\nSecond."
            ),
            "<https://www.youtube.com/watch?v=aBc-123_xYz>\n\nYouTube · Ada's Channel\n\n\
             ## Your note\n\nFor the garden\n\nAsk Ben\n\n## What it says\n\nFirst.\\\nSecond.\n"
        );
        assert_eq!(
            markdown(
                &link::find("https://example.org/a").unwrap(),
                "Example.org",
                "",
                " \n"
            ),
            "<https://example.org/a>\n\nexample.org\n",
            "what there is nothing of has no heading, and the site isn't named twice"
        );
    }

    #[test]
    fn nothing_somebody_else_wrote_is_markup_in_the_document() {
        let said = "# Big\n\n[click](https://evil.example) <img src=x> ![p](https://evil.example/p.png)\n\n- one";
        let text = markdown(&video(), "*A* [b](c)", "", said);
        assert!(text.contains(r"YouTube · \*A\* \[b](c)"), "{text}");
        assert!(text.contains(r"\# Big"), "{text}");
        assert!(
            text.contains(r"\[click](https://evil.example) \<img src=x> !\[p]"),
            "{text}"
        );
        assert!(text.contains(r"\- one"), "{text}");
    }

    #[test]
    fn a_long_text_is_cut_between_two_letters() {
        assert_eq!(up_to("añb", 2), "a");
        assert_eq!(up_to("añb", 3), "añ");
        assert_eq!(up_to("añb", 9), "añb");
    }

    #[test]
    fn a_title_is_one_line_of_a_length_a_document_can_have() {
        assert_eq!(title("  Two\nlines ", &video()), "Two lines");
        assert_eq!(title(" ", &video()), "Link to YouTube");
        assert_eq!(
            title(&"ä".repeat(300), &video()).chars().count(),
            LONGEST_TITLE
        );
    }

    #[test]
    fn another_note_is_only_written_when_it_has_words() {
        assert_eq!(another_note(" \n ", "01-01-2027"), None);
        assert_eq!(
            another_note("Seen", "01-01-2027").unwrap(),
            "\n## Your note of 01-01-2027\n\nSeen\n"
        );
    }

    #[test]
    fn a_link_is_saved_as_long_as_its_document_is_there() {
        let dir = tempfile::tempdir().unwrap();
        let conn = crate::db::open(&dir.path().join("t.sqlite"), &"00".repeat(32)).unwrap();
        let document = |id: &str| {
            conn.execute(
                "INSERT INTO documents(title, vault_path, content_hash, source_id) VALUES (?1, ?1, ?1, ?1)",
                [id],
            )
            .unwrap();
        };
        document("doc:1");
        remember(&conn, "https://example.org/a", CameFrom::Paste, "doc:1", 1).unwrap();
        let found = saved(&conn, "https://example.org/a").unwrap().unwrap();
        assert_eq!(
            (found.document.as_str(), found.title.as_str()),
            ("doc:1", "doc:1")
        );
        assert_eq!(saved(&conn, "https://example.org/b").unwrap(), None);

        conn.execute("DELETE FROM documents", []).unwrap();
        assert_eq!(saved(&conn, "https://example.org/a").unwrap(), None);
        document("doc:2");
        remember(&conn, "https://example.org/b", CameFrom::Share, "doc:2", 2).unwrap();
        let left: i64 = conn
            .query_row("SELECT count(*) FROM saved_links", [], |r| r.get(0))
            .unwrap();
        assert_eq!(left, 1, "the one whose document is gone is forgotten");
        document("doc:3");
        remember(
            &conn,
            "https://example.org/b",
            CameFrom::Browser,
            "doc:3",
            3,
        )
        .unwrap();
        let now = saved(&conn, "https://example.org/b").unwrap().unwrap();
        assert_eq!(now.document, "doc:3");
    }
}
