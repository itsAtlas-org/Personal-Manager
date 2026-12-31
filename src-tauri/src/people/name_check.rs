// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

//! Whether a web search PM chose by itself would send the name of somebody the person knows. A model
//! that is shown "when is Ramit's birthday?" can take Ramit for a celebrity and ask to search for it, and
//! that a first name belongs to a friend is something only the address book knows.
//!
//! The one thing the chat may ask of People (I-40): words in, yes or no out. No name leaves this file,
//! by a return value, an error or a log, and `scripts/check-contacts-write-fence.mjs` holds
//! `web_decide.rs` to this one function.

use rusqlite::Connection;

use super::fold::fold_key;
use super::{KIND_NICKNAME, KIND_WORK};
use crate::error::Result;

/// Whether `words` holds a contact's first name, a nickname, or everything PM calls them, as whole
/// words. A family name alone doesn't count (it is as often a shop's), nor a company PM calls a contact
/// by for want of a name, nor anybody in Trash.
pub fn names_a_contact(conn: &Connection, words: &str) -> Result<bool> {
    let text = fold_key(words);
    let said = split(&text);
    let mut stmt = conn.prepare(
        "SELECT given_name FROM people WHERE trashed_at IS NULL AND given_name IS NOT NULL \
         UNION SELECT p.display_name FROM people p WHERE p.trashed_at IS NULL AND NOT EXISTS \
           (SELECT 1 FROM person_details d WHERE d.person_id = p.id AND d.kind = ?1 \
             AND d.value = p.display_name) \
         UNION SELECT d.value FROM person_details d JOIN people p ON p.id = d.person_id \
           WHERE p.trashed_at IS NULL AND d.kind = ?2",
    )?;
    let mut rows = stmt.query([KIND_WORK, KIND_NICKNAME])?;
    while let Some(row) = rows.next()? {
        if is_in(&fold_key(&row.get::<_, String>(0)?), &text, &said) {
            return Ok(true);
        }
    }
    Ok(false)
}

/// Whether the folded `name` is in the folded `text`, whose words are `said`.
pub(super) fn is_in(name: &str, text: &str, said: &[&str]) -> bool {
    let name_words = split(name);
    // An initial is in every other sentence.
    if name_words.iter().map(|w| w.chars().count()).sum::<usize>() < 2 {
        return false;
    }
    // Chinese and Japanese are written without spaces, so a name is found inside a word too.
    if name.chars().any(|c| ('\u{3040}'..='\u{9fff}').contains(&c)) {
        return text.contains(name);
    }
    said.windows(name_words.len()).any(|w| w == name_words)
}

/// The words of a folded text: "ramit's" is "ramit" and "s".
pub(super) fn split(text: &str) -> Vec<&str> {
    text.split(|c: char| !crate::lang::is_word_char(c))
        .filter(|w| !w.is_empty())
        .collect()
}

#[cfg(test)]
mod tests {
    use super::super::tests::{detail, draft, person, store};
    use super::super::{create_person, PersonDraft};
    use super::*;

    #[test]
    fn a_contact_s_name_in_the_words_is_found() {
        let (_dir, conn) = store();
        let asks = |words: &str| names_a_contact(&conn, words).unwrap();
        assert!(!asks("Ramit Sethi birthday"), "nobody is known yet");
        person(&conn, "Ramit", "Example");
        person(&conn, "Élodie", "Example");
        person(&conn, "Mary Ann", "Example");
        person(&conn, "J", "Example");
        person(&conn, "小明", "王");
        let nick = PersonDraft {
            details: vec![detail(KIND_NICKNAME, "Addie")],
            ..draft("Ada", "Example")
        };
        create_person(&conn, &nick).unwrap();
        for words in [
            "Ramit Sethi birthday",
            "ramit's birthday",
            "elodie concert",
            "mary ann singer",
            "Addie birthday",
            "小明的生日",
        ] {
            assert!(asks(words), "{words}");
        }
        for words in [
            "ramitan 2026",
            "Mary Poppins showtimes",
            "Ann Arbor weather",
            "J cup sizes",
            "example news",
            "Tauri latest version",
            "",
        ] {
            assert!(!asks(words), "{words}");
        }
    }

    #[test]
    fn a_company_and_somebody_in_trash_are_no_name() {
        let (_dir, conn) = store();
        let shop = PersonDraft {
            details: vec![detail(KIND_WORK, "Corner Bakery")],
            ..Default::default()
        };
        create_person(&conn, &shop).unwrap();
        assert!(!names_a_contact(&conn, "Corner Bakery opening hours").unwrap());
        let id = person(&conn, "Ramit", "Example");
        conn.execute(
            "UPDATE people SET trashed_at = '2026-12-27' WHERE id = ?1",
            [id],
        )
        .unwrap();
        assert!(!names_a_contact(&conn, "Ramit birthday").unwrap());
    }
}
