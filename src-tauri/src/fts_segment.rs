// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

//! How text is cut into words for the keyword search, in every script PM is used in (audit F-33).
//!
//! `chunks_fts` is `fts5(content)` with SQLite's default `unicode61` tokenizer, which knows two things
//! about words: they end at a space or a sign, and they are made of letters and digits. Both fail
//! outside Europe:
//!
//! - Chinese, Japanese, Korean and Thai run on without spaces, so a whole sentence is one word and a
//!   search for a part of it finds nothing. Such a run is stored as overlapping **pairs** of characters.
//! - Hindi and the other scripts of India write most vowels as marks on a letter, and `unicode61` ends
//!   a word at every mark: "मीटिंग" falls into "म", "ट" and "ग". Those words stay whole here: each mark is
//!   stored as a private-use character, which `unicode61` takes for a letter.
//!
//! Rather than change the tokenizer (a rewrite of an existing derived index), the text it is fed is cut
//! beforehand. The **same** function runs when text is indexed ([`fts_row`]) and when it is searched
//! ([`fts_tokens`], each token quoted), so the two can never drift apart. Text with neither kind of
//! script is stored exactly as written, so an English vault's rows are what they always were.
//!
//! The cut doesn't depend on the vault's embedder: a Chinese note in a vault whose search model only
//! knows English has nothing but its words to be found by.

use std::borrow::Cow;

use rusqlite::{params, Connection};
use unicode_normalization::char::is_combining_mark;

use crate::error::Result;
use crate::lang::{is_indic, one_spelling};

/// Whether `c` is written in a script that omits spaces between words, so FTS needs a
/// character-level fallback. Deliberately scoped to the non-segmented scripts: Latin, Cyrillic,
/// Greek, Arabic, etc. are space-delimited and `unicode61` already tokenises them word-by-word,
/// so bigramming them would only *lose* recall (an indexed `hello` token would no longer match
/// the whole word). Covers the CJK ideograph blocks + Japanese kana + Korean Hangul + Thai.
pub(crate) fn is_segmentable(c: char) -> bool {
    matches!(
        c as u32,
        0x3400..=0x4DBF        // CJK Unified Ideographs Extension A
        | 0x4E00..=0x9FFF      // CJK Unified Ideographs
        | 0xF900..=0xFAFF      // CJK Compatibility Ideographs
        | 0x3040..=0x309F      // Hiragana
        | 0x30A0..=0x30FF      // Katakana
        | 0x31F0..=0x31FF      // Katakana Phonetic Extensions
        | 0xAC00..=0xD7A3      // Hangul Syllables
        | 0x0E00..=0x0E7F      // Thai
        | 0x20000..=0x2A6DF    // CJK Unified Ideographs Extension B
        | 0x2A700..=0x2EBEF    // CJK Unified Ideographs Extensions C–F
    )
}

/// An accent written as a character of its own, as a Mac writes "ü" in a file's name. `unicode61` folds
/// it away, so it must not end the word before that.
fn is_accent(c: char) -> bool {
    matches!(c, '\u{0300}'..='\u{036F}')
}

/// Where the private-use characters that stand for the marks of [`is_indic`] begin.
const MARKS: u32 = 0xE000;

/// A word of an Indic script as it is stored: spelling variants that a reader takes for the same word
/// written one way, and every mark a character `unicode61` keeps.
fn indic_word(word: &[char]) -> String {
    let word: String = word.iter().collect();
    let marked = |c: char| match is_indic(c) && is_combining_mark(c) {
        true => char::from_u32(MARKS + (c as u32 - 0x0900)).unwrap_or(c),
        false => c,
    };
    one_spelling(&word).chars().map(marked).collect()
}

/// Split `text` into FTS-matchable tokens. Runs of a [`is_segmentable`] script become overlapping
/// character bigrams (a length-1 run emits the lone character, so a single-glyph term stays
/// findable); every other maximal run of letters, digits and the marks on them is emitted as a
/// whole word; punctuation, whitespace and emoji are separators and drop out — mirroring what
/// `unicode61` itself does, so an ASCII/Latin input yields the same tokens the raw index would.
///
/// Tokens are returned **case-preserved**: the index side inserts them and lets `unicode61`
/// lowercase on write, while the query side lowercases each token as it quotes it — so both sides
/// converge on the same lowercased tokens. They are for comparing, not for showing: a Hindi word's
/// marks are stand-ins ([`indic_word`]).
pub(crate) fn fts_tokens(text: &str) -> Vec<String> {
    let chars: Vec<char> = text.chars().collect();
    let mut out: Vec<String> = Vec::new();
    let mut i = 0;
    while i < chars.len() {
        if is_segmentable(chars[i]) {
            let start = i;
            while i < chars.len() && is_segmentable(chars[i]) {
                i += 1;
            }
            push_bigrams(&chars[start..i], &mut out);
        } else if chars[i].is_alphanumeric() {
            // A whole word in a space-delimited script (Latin, Cyrillic, …) or a digit run. Stops
            // at the first segmentable char, so "GPT模型" splits into the word "GPT" then the CJK
            // run "模型" — without that split unicode61 would fuse them into one unmatchable token.
            let start = i;
            let mut indic = false;
            while i < chars.len() && in_word(chars[i], indic) && !is_segmentable(chars[i]) {
                indic |= is_indic(chars[i]);
                i += 1;
            }
            out.push(if indic {
                indic_word(&chars[start..i])
            } else {
                chars[start..i].iter().collect()
            });
        } else {
            i += 1; // separator
        }
    }
    out
}

/// Whether `c` goes on with a word that has begun, `indic` when that word is in an Indic script.
fn in_word(c: char, indic: bool) -> bool {
    c.is_alphanumeric()
        || is_accent(c)
        || (is_indic(c) && is_combining_mark(c))
        || (indic && matches!(c, '\u{200C}' | '\u{200D}'))
}

/// Whether `unicode61` would cut `text` wrongly, so that its words must be stored one by one.
fn needs_cutting(text: &str) -> bool {
    text.chars().any(|c| is_segmentable(c) || is_indic(c))
}

/// What `chunks_fts` stores for a passage: the text itself where `unicode61` cuts it well, and its
/// [`fts_tokens`] where it doesn't.
pub(crate) fn fts_row(text: &str) -> Cow<'_, str> {
    if needs_cutting(text) {
        fts_tokens(text).join(" ").into()
    } else {
        text.into()
    }
}

/// Bring the word search of a store an older PM indexed up to [`fts_row`], when the words are all that
/// changed. Returns how many passages were stored anew. Reads every passage once, ever: the store's
/// stamp says afterwards that it is done.
///
/// An index made for an English search model holds the text as it was written, so it can be cut again
/// from itself. One made for the multilingual model holds words already cut, where a Hindi word's
/// marks are lost: with any of those the stamp stays old, and PM offers the Rebuild that reads the
/// documents again. Everything else in such an index is as it should be.
pub(crate) fn refresh(conn: &mut Connection) -> Result<usize> {
    let Some(stored) = crate::db::get_retrieval_stamp(conn)? else {
        return Ok(0);
    };
    let current =
        crate::retrieval_config::RetrievalConfig::current_for(&crate::db::selected_embedder(conn)?);
    let words_only = crate::retrieval_config::RetrievalConfig {
        fts_segmentation: current.fts_segmentation.clone(),
        ..stored.clone()
    };
    if stored == current || words_only != current {
        return Ok(0);
    }
    let as_written = stored.fts_segmentation == crate::retrieval_config::WORDS_AS_WRITTEN;
    let tx = conn.transaction()?;
    let mut changed = Vec::new();
    {
        let mut stmt = tx.prepare("SELECT rowid, content FROM chunks_fts")?;
        let mut rows = stmt.query([])?;
        while let Some(row) = rows.next()? {
            let content = row.get_ref(1)?.as_str().unwrap_or_default();
            if as_written {
                if let Cow::Owned(cut) = fts_row(content) {
                    changed.push((row.get::<_, i64>(0)?, cut));
                }
            } else if content.chars().any(is_indic) {
                return Ok(0);
            }
        }
    }
    for (rowid, cut) in &changed {
        tx.prepare_cached("UPDATE chunks_fts SET content = ?2 WHERE rowid = ?1")?
            .execute(params![rowid, cut])?;
    }
    crate::db::set_retrieval_stamp(&tx, &current)?;
    tx.commit()?;
    Ok(changed.len())
}

/// Push the overlapping bigrams of one segmentable run. A single-character run emits that
/// character alone (there is no bigram to form), keeping a one-glyph run findable.
fn push_bigrams(run: &[char], out: &mut Vec<String>) {
    if run.len() == 1 {
        out.push(run[0].to_string());
        return;
    }
    for w in run.windows(2) {
        out.push(w.iter().collect());
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn latin_passes_through_as_whole_words() {
        // The English path must be untouched: same tokens the raw unicode61 index produces.
        assert_eq!(fts_tokens("hello world"), vec!["hello", "world"]);
        assert_eq!(
            fts_tokens("the launch is May 1"),
            vec!["the", "launch", "is", "May", "1"]
        );
    }

    #[test]
    fn space_delimited_non_latin_is_not_bigrammed() {
        // Cyrillic is space-segmented, so unicode61 already tokenises it — bigramming would lose
        // recall. It must stay whole-word, proving is_segmentable is scoped to non-spaced scripts.
        assert_eq!(fts_tokens("привет мир"), vec!["привет", "мир"]);
    }

    #[test]
    fn cjk_run_becomes_overlapping_bigrams() {
        assert_eq!(
            fts_tokens("東京タワー"),
            vec!["東京", "京タ", "タワ", "ワー"]
        );
        assert_eq!(fts_tokens("机器学习"), vec!["机器", "器学", "学习"]);
        assert_eq!(fts_tokens("한국어"), vec!["한국", "국어"]);
    }

    #[test]
    fn mixed_script_run_splits_at_the_boundary() {
        // The whole point: a Latin token adjacent to a CJK run must not fuse into one token.
        assert_eq!(
            fts_tokens("GPT模型很好"),
            vec!["GPT", "模型", "型很", "很好"]
        );
        assert_eq!(fts_tokens("3个苹果"), vec!["3", "个苹", "苹果"]);
    }

    #[test]
    fn single_char_run_emits_the_char_alone() {
        assert_eq!(fts_tokens("水"), vec!["水"]);
        // A lone CJK char between separators still becomes its own token.
        assert_eq!(fts_tokens("买 水 果"), vec!["买", "水", "果"]);
    }

    #[test]
    fn punctuation_and_emoji_are_separators() {
        assert_eq!(fts_tokens("北京，上海！"), vec!["北京", "上海"]);
        assert_eq!(fts_tokens("好👍的"), vec!["好", "的"]);
        assert!(fts_tokens("！？。 …").is_empty());
    }

    #[test]
    fn index_and_query_shapes_agree() {
        // Index side joins with spaces; a query bigram must equal one of those space-delimited
        // tokens, which is what makes the FTS MATCH land. (unicode61 lowercases on both sides.)
        let indexed = fts_tokens("学习机器学习").join(" ");
        assert!(indexed.split(' ').any(|t| t == "机器"));
        assert_eq!(fts_tokens("机器"), vec!["机器"]);
    }

    #[test]
    fn a_hindi_word_stays_whole_and_its_spellings_are_one() {
        let one = |text: &str| {
            let words = fts_tokens(text);
            assert_eq!(words.len(), 1, "{text}: {words:?}");
            words[0].clone()
        };
        let word = one("मीटिंग");
        assert!(word.chars().all(|c| !is_combining_mark(c)));
        assert_ne!(word, one("मटग"));
        assert_ne!(one("कल"), one("काल"));
        for (a, b) in [
            ("हिन्दी", "हिंदी"),
            ("सम्बन्ध", "संबंध"),
            ("ज़रूरी", "जरूरी"),
            // The dot in the letter and as a character of its own.
            ("\u{095B}रूरी", "ज\u{093C}रूरी"),
            ("पाँच", "पांच"),
            ("क्\u{200D}ष", "क्ष"),
        ] {
            assert_eq!(one(a), one(b), "{a} {b}");
        }
        assert_eq!(fts_tokens("कल 3 बजे, Atlas से").len(), 5);
        assert_eq!(fts_tokens("Bu\u{0308}ro am Main").len(), 3);
    }

    #[test]
    fn a_row_is_the_text_itself_where_the_tokenizer_cuts_it_well() {
        for text in ["Hello, world! ID-12:34", "Übung für später", "привет мир"] {
            assert!(matches!(fts_row(text), Cow::Borrowed(t) if t == text));
        }
        assert_eq!(fts_row("GPT模型, ok"), "GPT 模型 ok");
    }

    /// How many of the rows hold a word of `question`.
    fn found(conn: &Connection, question: &str) -> i64 {
        let words: Vec<String> = fts_tokens(question)
            .iter()
            .map(|w| format!("\"{}\"", w.to_lowercase()))
            .collect();
        conn.query_row(
            "SELECT count(*) FROM chunks_fts WHERE chunks_fts MATCH ?1",
            [words.join(" OR ")],
            |r| r.get(0),
        )
        .unwrap()
    }

    const KEY: &str = "00112233445566778899aabbccddeeff00112233445566778899aabbccddeeff";

    fn store(stamp: &str, rows: &[&str]) -> (tempfile::TempDir, Connection) {
        let dir = tempfile::tempdir().unwrap();
        let conn = crate::db::open(&dir.path().join("t.db"), KEY).unwrap();
        for row in rows {
            conn.execute("INSERT INTO chunks_fts(content) VALUES (?1)", [row])
                .unwrap();
        }
        let mut config = crate::retrieval_config::RetrievalConfig::current();
        config.fts_segmentation = stamp.into();
        crate::db::set_retrieval_stamp(&conn, &config).unwrap();
        (dir, conn)
    }

    #[test]
    fn an_older_index_learns_the_words_once_and_asks_for_nothing() {
        let (_dir, mut conn) = store(
            crate::retrieval_config::WORDS_AS_WRITTEN,
            &[
                "the launch date",
                "我们下周讨论预算。",
                "कल की मीटिंग ज़रूरी है",
            ],
        );
        assert_eq!((found(&conn, "预算"), found(&conn, "मीटिंग")), (0, 0));
        assert_eq!(refresh(&mut conn).unwrap(), 2);
        assert_eq!((found(&conn, "预算"), found(&conn, "मीटिंग")), (1, 1));
        assert_eq!((found(&conn, "launch"), found(&conn, "मटग")), (1, 0));
        assert_eq!(
            crate::db::get_retrieval_stamp(&conn).unwrap(),
            Some(crate::retrieval_config::RetrievalConfig::current())
        );
        assert_eq!(refresh(&mut conn).unwrap(), 0);
    }

    #[test]
    fn an_index_that_lost_hindi_marks_keeps_asking_for_a_rebuild() {
        let stale = |conn: &Connection| {
            crate::db::get_retrieval_stamp(conn).unwrap()
                != Some(crate::retrieval_config::RetrievalConfig::current())
        };
        let (_dir, mut conn) = store("cjk-bigram-v1", &["我们 们下 下周", "hello world"]);
        assert_eq!(refresh(&mut conn).unwrap(), 0);
        assert!(!stale(&conn), "nothing in it was cut wrongly");
        let (_dir, mut conn) = store("cjk-bigram-v1", &["ज रूरी"]);
        assert_eq!(refresh(&mut conn).unwrap(), 0);
        assert!(stale(&conn));
        // Another difference is the Rebuild's to settle, words and all.
        let (_dir, mut conn) = store(crate::retrieval_config::WORDS_AS_WRITTEN, &["预算会议"]);
        let mut old = crate::db::get_retrieval_stamp(&conn).unwrap().unwrap();
        old.splitter_version += 1;
        crate::db::set_retrieval_stamp(&conn, &old).unwrap();
        assert_eq!(refresh(&mut conn).unwrap(), 0);
        assert_eq!(found(&conn, "会议"), 0);
        assert!(stale(&conn));
    }
}
