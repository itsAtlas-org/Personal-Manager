// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

//! What the installed mods keep in PM, as short lines. Each mod stores what it likes in the shape it likes
//! (News its saved stories and briefings, the Map a table of coordinates), so PM doesn't read any one
//! mod's format: it takes the words a person could read out of the JSON and nothing else. The one exception
//! is [`saved_news`], for the line of the day (#1514), which needs a story's address too. A mod that is
//! switched off is left out, as on the Calendar, and its secrets are never read.

use rusqlite::{params, Connection, OptionalExtension};
use serde_json::Value;

use super::entries::{plain, web_link};
use crate::error::Result;
use crate::mods::overlay::{self, Overlay};
use crate::mods::refs::is_wrong_type;
use crate::mods::store::{STATE_INSTALLING, STATE_PAUSED};
use crate::pinboard_legacy::PINBOARD_MOD_ID;

/// A stored value longer than this isn't opened: it is a table of numbers or a cache, not notes.
const VALUE_MAX_BYTES: i64 = 1_000_000;
/// The most stored values read, and the most lines one of them gives: a few for the whole picture, and
/// more where a question is looked up in them.
const VALUES_MOST: i64 = 60;
pub const LINES_MOST: usize = 12;
pub const LINES_SEARCHED: usize = 400;
/// The deepest nesting followed.
const DEPTH_MOST: usize = 8;
const STORY_CHARS: usize = 200;

/// One line of a mod's, with whether the person made it (`content`) or the mod could fetch it again.
pub struct Said {
    pub text: String,
    pub own: bool,
}

/// The dates the mods put on the Calendar.
pub fn dates(conn: &Connection) -> Result<Vec<Overlay>> {
    overlay::overlays(conn)
}

/// The names of the mods that say something here, the Pinboard aside.
pub fn names(conn: &Connection) -> Result<Vec<String>> {
    let mut stmt = conn.prepare(
        "SELECT substr(name, 1, 40) FROM mods \
          WHERE id <> ?1 AND state NOT IN (?2, ?3) ORDER BY name",
    )?;
    let names = stmt.query_map(
        params![PINBOARD_MOD_ID, STATE_PAUSED, STATE_INSTALLING],
        |r| r.get(0),
    )?;
    Ok(names.collect::<std::result::Result<_, _>>()?)
}

/// How a storage key begins that a mod keeps from the assistant, such as Finances's bank payments: what is
/// read here may go to an AI model in the cloud.
const PRIVATE_KEY: &str = "private-";

/// The words in what each mod has stored, at most `lines` of each value. A key with a colon in it is PM's own
/// note of the mod, such as the places it left for a map (`mods::api::layer_calls`), and isn't read either. The Pinboard's board has a section
/// of its own, so it isn't here.
pub fn stored(conn: &Connection, lines: usize) -> Result<Vec<Said>> {
    let mut stmt = conn.prepare(
        "SELECT substr(m.name, 1, 40), kv.class = 'content', kv.value \
           FROM mod_kv kv JOIN mods m ON m.id = kv.mod_id \
          WHERE m.id <> ?1 AND m.state NOT IN (?2, ?3) AND length(CAST(kv.value AS BLOB)) <= ?4 \
            AND substr(kv.key, 1, length(?6)) <> ?6 AND instr(kv.key, ':') = 0 \
          ORDER BY kv.class = 'content' DESC, kv.updated_at DESC, kv.mod_id, kv.key LIMIT ?5",
    )?;
    let rows = stmt.query_map(
        params![
            PINBOARD_MOD_ID,
            STATE_PAUSED,
            STATE_INSTALLING,
            VALUE_MAX_BYTES,
            VALUES_MOST,
            PRIVATE_KEY
        ],
        |r| {
            Ok((
                r.get::<_, String>(0)?,
                r.get::<_, bool>(1)?,
                r.get::<_, String>(2)?,
            ))
        },
    )?;
    let mut out = Vec::new();
    for row in rows {
        let (name, own, value) = match row {
            Ok(row) => row,
            Err(e) if is_wrong_type(&e) => continue,
            Err(e) => return Err(e.into()),
        };
        let words = words_of(&value, lines);
        out.extend(words.into_iter().map(|text| Said {
            text: format!("{name}: {text}"),
            own,
        }));
    }
    Ok(out)
}

/// A story the person saved in the News mod.
#[derive(Clone, Debug, PartialEq)]
pub struct Story {
    pub title: String,
    pub link: String,
    pub source: String,
}

/// Atlas's News mod (`mods/atlas.news`, `src/news/stored.ts`). Only Atlas can sign a mod with this name.
const NEWS: (&str, &str) = ("atlas.news", "saved");

/// The stories the person saved in News, while it runs. What isn't in the form News writes is left out.
pub fn saved_news(conn: &Connection) -> Result<Vec<Story>> {
    let (id, key) = NEWS;
    let found = conn
        .query_row(
            "SELECT kv.value FROM mod_kv kv JOIN mods m ON m.id = kv.mod_id \
              WHERE m.id = ?1 AND kv.key = ?2 AND m.state NOT IN (?3, ?4) \
                AND length(CAST(kv.value AS BLOB)) <= ?5",
            params![id, key, STATE_PAUSED, STATE_INSTALLING, VALUE_MAX_BYTES],
            |r| r.get::<_, String>(0),
        )
        .optional();
    let raw = match found {
        Ok(raw) => raw.unwrap_or_default(),
        Err(e) if is_wrong_type(&e) => String::new(),
        Err(e) => return Err(e.into()),
    };
    let value: Value = serde_json::from_str(&raw).unwrap_or_default();
    let stories = value["stories"].as_array().into_iter().flatten();
    let read = |s: &Value| {
        let words = |name: &str| plain(s[name].as_str().unwrap_or_default(), STORY_CHARS);
        Some(Story {
            title: Some(words("title")).filter(|t| !t.is_empty())?,
            link: web_link(s["url"].as_str()?)?,
            source: words("sourceName"),
        })
    };
    Ok(stories.filter_map(read).collect())
}

/// The readable words in a stored value: one line for each object that has some, its strings joined.
/// Anything that isn't JSON has none.
fn words_of(raw: &str, most: usize) -> Vec<String> {
    let Ok(value) = serde_json::from_str::<Value>(raw) else {
        return Vec::new();
    };
    let mut out = Vec::new();
    collect(&value, 0, most, &mut out);
    out.truncate(most);
    out
}

fn collect(value: &Value, depth: usize, most: usize, out: &mut Vec<String>) {
    if depth > DEPTH_MOST || out.len() >= most {
        return;
    }
    match value {
        Value::String(s) if is_words(s) => out.push(s.clone()),
        Value::Array(items) => items.iter().for_each(|v| collect(v, depth + 1, most, out)),
        Value::Object(map) => {
            let said: Vec<&str> = map
                .values()
                .filter_map(Value::as_str)
                .filter(|s| is_words(s))
                .collect();
            if !said.is_empty() {
                out.push(said.join(" / "));
            }
            map.values()
                .filter(|v| !v.is_string())
                .for_each(|v| collect(v, depth + 1, most, out));
        }
        _ => {}
    }
}

/// Whether a string is something a person would read, and not an id, a link, a date or a colour: at least
/// two words, mostly letters. Chinese and Japanese are written without spaces, so a few characters of
/// those are words too.
fn is_words(s: &str) -> bool {
    let letters = s.chars().filter(|c| c.is_alphabetic()).count();
    let spaced = s.split_whitespace().nth(1).is_some();
    let wide = s
        .chars()
        .filter(|c| ('\u{3040}'..='\u{9fff}').contains(c))
        .count();
    letters * 2 > s.chars().count() && ((spaced && letters >= 6) || wide >= 4)
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::mods::api::test_support::{insert_mod, ModRow};

    #[test]
    fn only_what_a_person_could_read_is_taken() {
        let raw = r##"{"saved":[{"id":"a1b2","url":"https://news.example/x","title":"Trains run late again",
            "at":"2026-12-01T10:00:00Z","colour":"#ff0000"}],"coords":[[0.1,0.2],[0.3,0.4]],"on":true}"##;
        assert_eq!(words_of(raw, LINES_MOST), ["Trains run late again"]);
        assert_eq!(words_of(r#"["東京の天気は晴れ"]"#, LINES_MOST).len(), 1);
        assert!(words_of("not json", LINES_MOST).is_empty());
        assert!(words_of("[1,2,3]", LINES_MOST).is_empty());
    }

    #[test]
    fn a_large_or_deep_value_is_cut() {
        let many: Vec<String> = (0..500)
            .map(|i| format!("story number {i} of many"))
            .collect();
        assert_eq!(
            words_of(&serde_json::to_string(&many).unwrap(), LINES_MOST).len(),
            LINES_MOST
        );
        let deep = format!("{}\"far too deep\"{}", "[".repeat(60), "]".repeat(60));
        assert!(words_of(&deep, LINES_MOST).is_empty());
    }

    #[test]
    fn a_mod_that_is_off_says_nothing() {
        let dir = tempfile::tempdir().unwrap();
        let conn = crate::db::open(&dir.path().join("t.sqlite"), &"00".repeat(32)).unwrap();
        let store = |id: &'static str, class: &str, value: &str| {
            insert_mod(&conn, &ModRow::signed(id, "first", &["storage"]));
            conn.execute(
                "INSERT INTO mod_kv(mod_id, key, class, value) VALUES (?1, 'k', ?2, ?3)",
                params![id, class, value],
            )
            .unwrap();
        };
        store("atlas.news", "cache", r#"["Fetched from a site"]"#);
        store("acme.notes", "content", r#"["Written by the person"]"#);
        store("acme.off", "content", r#"["Should not be read"]"#);
        store(PINBOARD_MOD_ID, "content", r#"["Has its own section"]"#);
        for (key, value) in [
            ("private-payments", r#"["Kept from the assistant"]"#),
            ("privately", r#"["Only begins alike"]"#),
            ("pm:map-layer", r#"["PM's own note of the mod"]"#),
        ] {
            conn.execute(
                "INSERT INTO mod_kv(mod_id, key, class, value) \
                 VALUES ('atlas.news', ?1, 'cache', ?2)",
                params![key, value],
            )
            .unwrap();
        }
        // The newest is read first, and these were all written within a moment.
        conn.execute("UPDATE mod_kv SET updated_at = '2026-06-01'", [])
            .unwrap();
        conn.execute("UPDATE mods SET state = 'paused' WHERE id = 'acme.off'", [])
            .unwrap();
        let said = stored(&conn, LINES_MOST).unwrap();
        let lines: Vec<&str> = said.iter().map(|s| s.text.as_str()).collect();
        assert_eq!(
            lines,
            [
                "Test: Written by the person",
                "Test: Fetched from a site",
                "Test: Only begins alike"
            ]
        );
        assert!(said[0].own && !said[1].own);
    }
}
