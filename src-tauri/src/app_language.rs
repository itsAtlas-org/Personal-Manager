// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

//! The language PM is shown in: chosen in setup or in Settings, General, and kept in a small file of this
//! computer's own, `data_dir/language.json`, `{"v":1,"language":"de"}`.
//!
//! Not in the store: the lock screen, a vault that won't open and the tray's menu speak before the store is
//! open. And two people who share a vault each have their own. A file that is missing or can't be read is
//! English, but for a PM that has never been used ([`decide`]), which starts in the computer's language.
//!
//! The page's own texts are translated in the page (`src/kit/lib/words.ts`). What Rust draws itself, the tray's
//! menu and the windows' names, it says through [`say`]. A log is always English.

use std::collections::HashMap;
use std::path::Path;
use std::sync::atomic::{AtomicBool, AtomicU8, Ordering};
use std::sync::OnceLock;

use serde::{Deserialize, Serialize};

use crate::error::{Error, Result};

const FILE: &str = "language.json";
const VERSION: u32 = 1;
/// Far more than PM ever writes; a bigger file isn't PM's.
const MAX_BYTES: u64 = 4 * 1024;

/// Told to every window when it changes: each loads its page again.
pub const CHANGED: &str = "language://changed";

/// The words match `APP_LANGUAGES` in `src/kit/lib/plainWords.ts` (a test reads that file).
#[derive(Clone, Copy, Debug, Default, PartialEq, Eq, Serialize, Deserialize)]
pub enum AppLanguage {
    #[default]
    #[serde(rename = "en")]
    English,
    #[serde(rename = "de")]
    German,
    #[serde(rename = "hi")]
    Hindi,
    #[serde(rename = "zh-Hans")]
    SimplifiedChinese,
}

impl AppLanguage {
    pub const ALL: [Self; 4] = [
        Self::English,
        Self::German,
        Self::Hindi,
        Self::SimplifiedChinese,
    ];

    pub fn code(self) -> &'static str {
        match self {
            Self::English => "en",
            Self::German => "de",
            Self::Hindi => "hi",
            Self::SimplifiedChinese => "zh-Hans",
        }
    }

    /// Its name in English, as a prompt says it.
    #[allow(dead_code)] // The prompts will: "Write in German."
    pub fn english_name(self) -> &'static str {
        match self {
            Self::English => "English",
            Self::German => "German",
            Self::Hindi => "Hindi",
            Self::SimplifiedChinese => "Simplified Chinese",
        }
    }

    /// The one a system's name for a language means (`de_AT.UTF-8`, `zh-CN`), if PM has it. Traditional
    /// Chinese isn't Simplified: someone who reads it is better off choosing.
    pub fn of_system(tag: &str) -> Option<Self> {
        let tag = tag.split(['.', '@']).next().unwrap_or_default();
        let mut parts = tag.split(['-', '_']);
        let first = parts.next()?.to_ascii_lowercase();
        let rest: Vec<String> = parts.map(str::to_ascii_lowercase).collect();
        match first.as_str() {
            "en" => Some(Self::English),
            "de" => Some(Self::German),
            "hi" => Some(Self::Hindi),
            "zh" => {
                let traditional = !rest.iter().any(|p| p == "hans")
                    && rest
                        .iter()
                        .any(|p| ["hant", "tw", "hk", "mo"].contains(&p.as_str()));
                (!traditional).then_some(Self::SimplifiedChinese)
            }
            _ => None,
        }
    }
}

#[derive(Serialize, Deserialize)]
struct File {
    v: u32,
    language: AppLanguage,
}

static CURRENT: AtomicU8 = AtomicU8::new(0);

/// The language PM is shown in. Needs no store and never waits.
pub fn current() -> AppLanguage {
    AppLanguage::ALL[usize::from(CURRENT.load(Ordering::Relaxed)).min(3)]
}

fn hold(language: AppLanguage) {
    let at = AppLanguage::ALL.iter().position(|l| *l == language);
    CURRENT.store(at.unwrap_or(0) as u8, Ordering::Relaxed);
}

fn read(dir: &Path) -> Option<AppLanguage> {
    let path = dir.join(FILE);
    if !std::fs::metadata(&path).is_ok_and(|m| m.is_file() && m.len() <= MAX_BYTES) {
        return None;
    }
    let file: File = serde_json::from_slice(&std::fs::read(&path).ok()?).ok()?;
    (file.v == VERSION).then_some(file.language)
}

fn write(dir: &Path, language: AppLanguage) -> Result<()> {
    let bytes = serde_json::to_vec_pretty(&File {
        v: VERSION,
        language,
    })
    .map_err(|e| Error::Other(format!("encode the chosen language: {e}")))?;
    crate::vault::write_atomic(&dir.join(FILE), &bytes)?;
    Ok(())
}

/// A PM that nobody has used yet: its first window says what the computer's languages are ([`decide`]).
static UNDECIDED: AtomicBool = AtomicBool::new(false);

/// Whether PM has been used in this folder: it holds a file. A new one holds the empty folders
/// `paths::data_dir` makes and nothing else, as long as this is asked before anything writes there.
fn is_used(dir: &Path) -> bool {
    std::fs::read_dir(dir).is_ok_and(|mut found| {
        found.any(|entry| entry.is_ok_and(|e| !e.file_type().is_ok_and(|t| t.is_dir())))
    })
}

/// Before the first window and before anything writes in the data folder. Somebody who has had English
/// until now keeps it; a PM nobody has used waits for [`decide`].
pub fn at_launch(dir: &Path) {
    let chosen = read(dir);
    hold(chosen.unwrap_or_default());
    UNDECIDED.store(chosen.is_none() && !is_used(dir), Ordering::Relaxed);
}

/// The first of the computer's languages PM has, for a PM that nobody has used yet.
fn first_of(system: &[String]) -> AppLanguage {
    system
        .iter()
        .find_map(|tag| AppLanguage::of_system(tag))
        .unwrap_or_default()
}

/// The language a window starts in. `system` is what its web engine says the computer's languages are, the
/// preferred one first, and counts once: in a PM nobody has used yet. It is written down then, or the next
/// launch would take this PM for one that has been in English all along.
pub fn decide(dir: &Path, system: &[String]) -> AppLanguage {
    if UNDECIDED.swap(false, Ordering::Relaxed) {
        let language = first_of(system);
        hold(language);
        if let Err(e) = write(dir, language) {
            eprintln!("language: not written down ({e})");
        }
    }
    current()
}

/// The person's choice: written down first, so that a failure changes nothing.
pub fn choose(dir: &Path, language: AppLanguage) -> Result<()> {
    write(dir, language)?;
    hold(language);
    Ok(())
}

/// The words Rust says itself, by language, from the same folder as the page's. English is the key.
fn words(language: AppLanguage) -> Option<&'static HashMap<String, String>> {
    static GERMAN: OnceLock<HashMap<String, String>> = OnceLock::new();
    static HINDI: OnceLock<HashMap<String, String>> = OnceLock::new();
    static CHINESE: OnceLock<HashMap<String, String>> = OnceLock::new();
    let (held, text) = match language {
        AppLanguage::English => return None,
        AppLanguage::German => (&GERMAN, include_str!("../../src/locales/de/system.json")),
        AppLanguage::Hindi => (&HINDI, include_str!("../../src/locales/hi/system.json")),
        AppLanguage::SimplifiedChinese => (
            &CHINESE,
            include_str!("../../src/locales/zh-Hans/system.json"),
        ),
    };
    Some(held.get_or_init(|| serde_json::from_str(text).unwrap_or_default()))
}

fn said_in(language: AppLanguage, text: &str) -> String {
    words(language)
        .and_then(|words| words.get(text))
        .map_or(text, String::as_str)
        .to_owned()
}

/// `text` in PM's language, or as it is where the words have no translation of it. Only for what Rust draws
/// itself: what goes to the page is English and is translated there.
pub fn say(text: &str) -> String {
    said_in(current(), text)
}

/// [`say`], with each `{name}` in the text put in after it is translated.
pub fn say_with(text: &str, values: &[(&str, &str)]) -> String {
    let mut said = say(text);
    for (name, value) in values {
        said = said.replace(&format!("{{{name}}}"), value);
    }
    said
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_choice_reads_back_and_anything_else_is_no_choice() {
        let dir = tempfile::tempdir().unwrap();
        assert_eq!(read(dir.path()), None, "no file");
        for language in AppLanguage::ALL {
            write(dir.path(), language).unwrap();
            assert_eq!(read(dir.path()), Some(language));
        }
        for text in [
            "",
            "{}",
            r#"{"v":2,"language":"de"}"#,
            r#"{"v":1,"language":"fr"}"#,
        ] {
            std::fs::write(dir.path().join(FILE), text).unwrap();
            assert_eq!(read(dir.path()), None, "{text}");
        }
    }

    #[test]
    fn a_new_pm_has_folders_and_no_file() {
        let dir = tempfile::tempdir().unwrap();
        assert!(!is_used(dir.path()));
        std::fs::create_dir(dir.path().join("vault")).unwrap();
        assert!(!is_used(dir.path()), "what paths::data_dir makes");
        std::fs::write(dir.path().join("pm.sqlite"), "").unwrap();
        assert!(is_used(dir.path()));
        assert!(!is_used(&dir.path().join("gone")));
    }

    #[test]
    fn a_new_pm_takes_the_first_of_the_computers_languages_it_has() {
        let first =
            |tags: &[&str]| first_of(&tags.iter().map(|t| t.to_string()).collect::<Vec<_>>());
        assert_eq!(first(&["fr-FR", "de-AT", "en"]), AppLanguage::German);
        assert_eq!(first(&["fr-FR"]), AppLanguage::English);
        assert_eq!(first(&[]), AppLanguage::English);
    }

    #[test]
    fn a_systems_name_for_a_language() {
        use AppLanguage::*;
        for (tag, language) in [
            ("en-GB", Some(English)),
            ("de", Some(German)),
            ("hi_IN.UTF-8", Some(Hindi)),
            ("zh_CN.UTF-8", Some(SimplifiedChinese)),
            ("zh-Hans-HK", Some(SimplifiedChinese)),
            ("zh", Some(SimplifiedChinese)),
            ("zh-Hant-TW", None),
            ("zh_TW", None),
            ("C", None),
            ("", None),
        ] {
            assert_eq!(AppLanguage::of_system(tag), language, "{tag}");
        }
    }

    #[test]
    fn what_rust_says_has_its_translations() {
        for language in AppLanguage::ALL.into_iter().skip(1) {
            let words = words(language).expect("a file that reads");
            assert!(!words.is_empty(), "{language:?}");
            assert_ne!(said_in(language, "Quit PM"), "Quit PM");
            assert_eq!(
                said_in(language, "Not a text of PM's"),
                "Not a text of PM's"
            );
        }
        assert_eq!(said_in(AppLanguage::English, "Quit PM"), "Quit PM");
    }

    #[test]
    fn the_page_has_the_same_languages() {
        let page = include_str!("../../src/kit/lib/plainWords.ts");
        let codes: Vec<String> = AppLanguage::ALL
            .iter()
            .map(|l| format!("\"{}\"", l.code()))
            .collect();
        let line = format!("APP_LANGUAGES = [{}] as const", codes.join(", "));
        assert!(page.contains(&line), "{line}");
        for language in AppLanguage::ALL {
            let word = serde_json::to_string(&language).unwrap();
            assert_eq!(word, format!("\"{}\"", language.code()));
        }
    }
}
