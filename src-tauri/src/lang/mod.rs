// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

//! What PM's plain rules need to know of languages: where a word begins and ends in any script, and
//! how a line in German, Hindi or Chinese says what the rules look for.
//!
//! The rules that read a line without a model ("what is due tomorrow?", "remind me to …") are lists of
//! English words. Rather than write every list four times, a line in another language is **read into
//! English** first ([`Read`]): its words for days, tasks, mail and so on are replaced by the English
//! ones those lists know, and whatever isn't among them (names, and what the question is really about)
//! is kept as it was typed. It is no translation and no person ever sees it. What it misses, it misses
//! as PM did before: the line is still searched for by its own words, and a model still reads it.
//!
//! A line in English comes back untouched, so nothing here can change what English does.
//!
//! Pure: no model, no network, no database.

use std::collections::{HashMap, HashSet};
use std::sync::OnceLock;

use unicode_normalization::char::is_combining_mark;
use unicode_normalization::UnicodeNormalization;

mod chinese;
mod german;
mod hindi;

/// Whether `c` belongs to a word. In the scripts of India and some others a vowel is a mark on the letter
/// before it, which `char::is_alphanumeric` takes for the end of the word.
pub fn is_word_char(c: char) -> bool {
    c.is_alphanumeric()
        || (is_combining_mark(c)
            // The marks that turn a sign into an emoji belong to no word.
            && !matches!(c, '\u{fe00}'..='\u{fe0f}' | '\u{20d0}'..='\u{20ff}'))
}

/// Whether `c` belongs to a script written without spaces between the words.
pub fn is_unspaced(c: char) -> bool {
    matches!(c, '\u{0e00}'..='\u{0eff}' | '\u{3040}'..='\u{30ff}' | '\u{3400}'..='\u{9fff}')
}

/// The marks of Chinese and Japanese, which are as wide as a letter with the space already in them.
pub fn is_wide_mark(c: char) -> bool {
    matches!(c, '，' | '。' | '？' | '！' | '、' | '；' | '：')
}

/// What goes between two passages of speech: a space, but none in the middle of Chinese or Japanese.
pub fn between(before: &str, after: &str) -> &'static str {
    let wide = |c: char| matches!(c, '\u{3040}'..='\u{30ff}' | '\u{3400}'..='\u{9fff}');
    match (before.chars().next_back(), after.chars().next()) {
        (Some(b), _) if is_wide_mark(b) => "",
        (Some(b), Some(a)) if wide(b) && wide(a) => "",
        _ => " ",
    }
}

/// Passages of speech as one text.
pub fn joined(passages: &[String]) -> String {
    let mut all = String::new();
    for passage in passages {
        if !all.is_empty() {
            all.push_str(between(&all, passage));
        }
        all.push_str(passage);
    }
    all
}

/// The words of `text`. A run of Chinese is one word, apart from the Latin letters it touches: "PM能做什么"
/// is "PM" and the rest.
pub fn words(text: &str) -> impl Iterator<Item = &str> {
    let mut rest = text;
    std::iter::from_fn(move || {
        rest = rest.trim_start_matches(|c: char| !is_word_char(c));
        let first = rest.chars().next()?;
        let end = rest
            .find(|c: char| !is_word_char(c) || is_unspaced(c) != is_unspaced(first))
            .unwrap_or(rest.len());
        let (word, behind) = rest.split_at(end);
        rest = behind;
        Some(word)
    })
}

/// The words of `text` to compare it by: those of a script without spaces in pairs of characters.
pub fn pieces(text: &str) -> Vec<String> {
    words(text).flat_map(in_pairs).collect()
}

fn in_pairs(word: &str) -> Vec<String> {
    let chars: Vec<char> = word.chars().collect();
    if chars.len() < 2 || !chars.iter().any(|c| is_unspaced(*c)) {
        return vec![word.to_owned()];
    }
    chars.windows(2).map(|w| w.iter().collect()).collect()
}

/// `text` without letter case or Latin accents, and with a Hindi word in one of its spellings.
pub fn fold(text: &str) -> String {
    let folded: String = text
        .nfkd()
        .filter(|c| !('\u{0300}'..='\u{036f}').contains(c))
        .nfc()
        .collect::<String>()
        .to_lowercase();
    if folded.chars().any(is_indic) {
        one_spelling(&folded)
    } else {
        folded
    }
}

/// Whether `c` belongs to one of the scripts of India, Devanagari to Malayalam.
pub fn is_indic(c: char) -> bool {
    matches!(c, '\u{0900}'..='\u{0DFF}')
}

/// The Devanagari nasals, each with the consonants before which "न्" and its kin may as well be written
/// as a dot: "हिन्दी" and "हिंदी" are one word.
const NASALS: [(char, std::ops::RangeInclusive<char>); 5] = [
    ('ङ', 'क'..='घ'),
    ('ञ', 'च'..='झ'),
    ('ण', 'ट'..='ढ'),
    ('न', 'त'..='ध'),
    ('म', 'प'..='भ'),
];
const VIRAMA: char = '\u{094D}';
const ANUSVARA: char = '\u{0902}';

/// `text` with the spellings a reader of Hindi takes for the same word written one way: without the dot
/// under a letter, which is often left out, with one of the two nasal signs, and with plain digits.
pub fn one_spelling(text: &str) -> String {
    let chars: Vec<char> = text.chars().collect();
    let mut out = String::with_capacity(text.len());
    let mut i = 0;
    while i < chars.len() {
        let c = chars[i];
        i += 1;
        out.push(match c {
            // The joiners only shape letters.
            '\u{200C}' | '\u{200D}' => continue,
            '\u{093C}' | '\u{09BC}' | '\u{0A3C}' | '\u{0ABC}' | '\u{0B3C}' | '\u{0CBC}' => continue,
            // The letters that have their dot in one character.
            '\u{0958}' => 'क',
            '\u{0959}' => 'ख',
            '\u{095A}' => 'ग',
            '\u{095B}' => 'ज',
            '\u{095C}' => 'ड',
            '\u{095D}' => 'ढ',
            '\u{095E}' => 'फ',
            '\u{095F}' => 'य',
            '\u{0901}' => ANUSVARA,
            '\u{0966}'..='\u{096F}' => char::from(b'0' + (c as u32 - 0x0966) as u8),
            nasal
                if chars.get(i) == Some(&VIRAMA)
                    && chars.get(i + 1).is_some_and(|next| {
                        let before = NASALS.iter().find(|(n, _)| *n == nasal);
                        before.is_some_and(|(_, before)| before.contains(next))
                    }) =>
            {
                i += 1;
                ANUSVARA
            }
            other => other,
        });
    }
    out
}

// --- reading a line into English -----------------------------------------------------------------

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
enum Lang {
    German,
    Hindi,
    Chinese,
}

/// A folded line as the rules read it.
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct Read {
    /// The line with the words the rules look for in English. The line itself where it is in English, or
    /// in a language PM's rules don't know.
    pub english: String,
    /// The words that name something, in the line's own language: all but those replaced.
    pub left: Vec<String>,
}

/// Read a line that went through [`fold`].
pub fn read(folded: &str) -> Read {
    match language(folded) {
        Some(lang) => into_english(folded, lang),
        None => Read {
            english: folded.to_owned(),
            left: words(folded).map(str::to_owned).collect(),
        },
    }
}

/// [`read`], where only the rules' words matter.
pub fn in_english(folded: &str) -> String {
    match language(folded) {
        Some(lang) => into_english(folded, lang).english,
        None => folded.to_owned(),
    }
}

/// The language the rules take `text` for, by its code: "en" for English and for one they don't know.
pub fn code(text: &str) -> &'static str {
    match language(&fold(text)) {
        Some(Lang::German) => "de",
        Some(Lang::Hindi) => "hi",
        Some(Lang::Chinese) => "zh",
        None => "en",
    }
}

/// What a folded German or Hindi word is to the rules, where it is one of theirs.
pub fn one_word(word: &str) -> Option<&'static str> {
    [Lang::German, Lang::Hindi]
        .iter()
        .find_map(|lang| table(*lang).phrases.get(word).copied())
}

/// The words of `text` that are plainly English, for telling it from German, which shares its letters.
const ENGLISH: &str = "the a is are was were be been i you he she it we they my your our their me us \
them this that these those what when where who whom whose which why how do does did has have had and \
or but not of to for from with on at by about into if then there any some all more next last today \
tomorrow yesterday week month year please show tell find add can could should would will need";

/// The language the rules know a line to be in, where it isn't English.
fn language(folded: &str) -> Option<Lang> {
    if folded.is_ascii() && !folded.contains(|c: char| c.is_ascii_alphabetic()) {
        return None;
    }
    // Kana is Japanese, which shares characters with Chinese and says other things with them.
    let is_kana = |c: char| ('\u{3040}'..='\u{30ff}').contains(&c);
    if folded.contains(|c: char| ('\u{4e00}'..='\u{9fff}').contains(&c)) {
        return (!folded.contains(is_kana)).then_some(Lang::Chinese);
    }
    if folded.contains(|c: char| ('\u{0900}'..='\u{097f}').contains(&c)) {
        return Some(Lang::Hindi);
    }
    static ENGLISH_WORDS: OnceLock<HashSet<&str>> = OnceLock::new();
    static BOTH: OnceLock<HashSet<&str>> = OnceLock::new();
    let english = ENGLISH_WORDS.get_or_init(|| ENGLISH.split_whitespace().collect());
    let both = BOTH.get_or_init(|| german::ENGLISH_TOO.split_whitespace().collect());
    let known = &table(Lang::German).words;
    let (mut of_german, mut of_english) = (0, 0);
    for word in words(folded).filter(|w| !both.contains(w)) {
        of_german += usize::from(known.contains(word));
        of_english += usize::from(english.contains(word));
    }
    (of_german > of_english).then_some(Lang::German)
}

/// The words and phrases of one language, folded, with what the rules call them.
struct Table {
    phrases: HashMap<String, &'static str>,
    /// Every word that is in one of them.
    words: HashSet<String>,
    /// How many words the longest phrase has.
    longest: usize,
    /// Two parts of a phrase with something between them, in this order: "steht heute an".
    apart: Vec<(Vec<String>, Vec<String>, &'static str)>,
}

fn table(lang: Lang) -> &'static Table {
    static TABLES: [OnceLock<Table>; 3] = [const { OnceLock::new() }; 3];
    TABLES[lang as usize].get_or_init(|| {
        let (phrases, apart, dropped) = match lang {
            Lang::German => (german::PHRASES, german::APART, german::DROPPED),
            Lang::Hindi => (hindi::PHRASES, hindi::APART, hindi::DROPPED),
            Lang::Chinese => (chinese::PHRASES, chinese::APART, chinese::DROPPED),
        };
        let mut table = Table {
            phrases: HashMap::new(),
            words: HashSet::new(),
            longest: 1,
            apart: Vec::new(),
        };
        let mut take = |said: &str, english: &'static str| {
            let key = key_of(said);
            table.longest = table.longest.max(key.len());
            table.words.extend(key.iter().cloned());
            table.phrases.insert(key.join(" "), english);
        };
        for word in dropped.split_whitespace() {
            take(word, "");
        }
        for (english, said) in phrases {
            for said in said.split('|') {
                take(said, english);
                // Typed without umlauts: "naechste".
                if lang == Lang::German && said.contains(['ä', 'ö', 'ü']) {
                    let plain = said.replace('ä', "ae").replace('ö', "oe");
                    take(&plain.replace('ü', "ue"), english);
                }
            }
        }
        for (english, said) in apart {
            for said in said.split('|') {
                let (first, then) = said.split_once('…').unwrap_or((said, ""));
                table.apart.push((key_of(first), key_of(then), english));
            }
        }
        table
    })
}

fn key_of(said: &str) -> Vec<String> {
    let items = items(&fold(said));
    items.into_iter().filter_map(Item::into_word).collect()
}

/// A line in its smallest parts: each Chinese character is one, and so is each word of other scripts.
#[derive(Clone, Debug, PartialEq, Eq)]
enum Item {
    Word(String),
    /// A sign between words, the only one of them that says something being the question mark.
    Sign(char),
}

impl Item {
    fn word(&self) -> Option<&str> {
        match self {
            Item::Word(word) => Some(word),
            Item::Sign(_) => None,
        }
    }

    fn into_word(self) -> Option<String> {
        match self {
            Item::Word(word) => Some(word),
            Item::Sign(_) => None,
        }
    }
}

fn items(folded: &str) -> Vec<Item> {
    let mut out = Vec::new();
    let mut rest = folded;
    while let Some(first) = rest.chars().next() {
        let len = if !is_word_char(first) {
            if !first.is_whitespace() {
                out.push(Item::Sign(first));
            }
            first.len_utf8()
        } else {
            let end = if is_unspaced(first) {
                first.len_utf8()
            } else {
                let digits = first.is_ascii_digit();
                // Numbers stand apart from what is written onto them: "3天", "12h".
                rest.find(|c: char| {
                    !is_word_char(c) || is_unspaced(c) || (digits && !c.is_ascii_digit())
                })
                .unwrap_or(rest.len())
            };
            out.push(Item::Word(rest[..end].to_owned()));
            end
        };
        rest = &rest[len..];
    }
    out
}

/// How many items may stand between the two parts of [`Table::apart`].
const APART_MOST: usize = 14;

/// These name a thing as often as they ask after a part of PM, so they are looked for as well.
/// So are the people somebody has one of.
const NAMES_A_THING: [&str; 10] = [
    "flight",
    "trip",
    "invitation",
    "mother",
    "father",
    "sister",
    "brother",
    "wife",
    "husband",
    "boss",
];

const ASKING: [&str; 8] = [
    "what", "when", "where", "who", "which", "why", "how", "whose",
];

const MONTHS: [&str; 12] = [
    "january",
    "february",
    "march",
    "april",
    "may",
    "june",
    "july",
    "august",
    "september",
    "october",
    "november",
    "december",
];

/// What a day is asked about that can only be the person's own.
const MINE: &[&str] = &[
    "meeting",
    "meetings",
    "appointment",
    "schedule",
    "calendar",
    "task",
    "tasks",
    "deadline",
    "due",
];

const DAYS: &[&str] = &[
    "today",
    "tonight",
    "tomorrow",
    "yesterday",
    "week",
    "weekend",
    "month",
    "monday",
    "tuesday",
    "wednesday",
    "thursday",
    "friday",
    "saturday",
    "sunday",
];

/// The words of a line's English and what is left of it, as they come together.
#[derive(Default)]
struct Out {
    english: Vec<String>,
    left: Vec<String>,
    /// Chinese characters no phrase took, in a row.
    run: String,
}

impl Out {
    fn say(&mut self, english: &str) {
        self.end_run();
        for word in english.split_whitespace() {
            // "In" makes a month of a word that is one of its own in English, unless a day does.
            let is_month = MONTHS.contains(&word);
            let of_day = self
                .english
                .last()
                .is_some_and(|w| w.starts_with(|c: char| c.is_ascii_digit()) || is_before_month(w));
            if is_month && !of_day {
                self.english.push("in".into());
            }
            self.english.push(word.to_owned());
        }
    }

    fn leave(&mut self, word: &str) {
        if word.chars().all(is_unspaced) {
            self.run.push_str(word);
        } else {
            self.end_run();
            self.english.push(word.to_owned());
            self.left.push(word.to_owned());
        }
    }

    fn end_run(&mut self) {
        let run = std::mem::take(&mut self.run);
        // "和小明的" is about 小明.
        let run = run.trim_matches(|c| chinese::SINGLE.iter().any(|(single, _)| *single == c));
        if !run.is_empty() {
            self.english.push(run.to_owned());
            self.left.push(run.to_owned());
        }
    }
}

fn is_before_month(word: &str) -> bool {
    [
        "in", "of", "this", "next", "last", "since", "until", "by", "early", "late", "mid", "from",
    ]
    .contains(&word)
}

fn into_english(folded: &str, lang: Lang) -> Read {
    let table = table(lang);
    let items = items(folded);
    let is_over = lang == Lang::Hindi && hindi::is_over(&items);
    let mut out = Out::default();
    let mut asks = false;
    let mut at = 0;
    while at < items.len() {
        let Item::Word(word) = &items[at] else {
            out.end_run();
            match items[at] {
                Item::Sign('?') => asks = true,
                // "Neue Aufgabe:", as "new task:" is written.
                Item::Sign(':') => {
                    if let Some(last) = out.english.last_mut() {
                        last.push(':');
                    }
                }
                _ => {}
            }
            at += 1;
            continue;
        };
        if let Some((used, date)) = written_date(&items[at..]) {
            out.leave(&date);
            at += used;
            continue;
        }
        let number = match lang {
            Lang::German => german::number(&items[at..]),
            Lang::Hindi => hindi::number(&items[at..]),
            Lang::Chinese => chinese::number(&items[at..]),
        };
        if let Some((used, english)) = number {
            out.say(&english);
            at += used;
            continue;
        }
        let phrase = (1..=table.longest).rev().find_map(|len| {
            let row = items.get(at..at + len)?;
            let words: Option<Vec<&str>> = row.iter().map(Item::word).collect();
            let english = table.phrases.get(&words?.join(" "))?;
            Some((len, *english))
        });
        let single = |word: &str| {
            let found = chinese::SINGLE.iter().find(|(c, _)| word.starts_with(*c));
            found.filter(|_| lang == Lang::Chinese)
        };
        let Some((len, english)) = phrase else {
            if let Some((_, english)) = single(word) {
                out.english
                    .extend(english.split_whitespace().map(str::to_owned));
            }
            out.leave(word);
            at += 1;
            continue;
        };
        out.say(if is_over {
            hindi::when_over(english)
        } else {
            english
        });
        if english.split(' ').any(|w| NAMES_A_THING.contains(&w)) {
            let said = items[at..at + len].iter().filter_map(Item::word);
            let glue = if lang == Lang::Chinese { "" } else { " " };
            out.left.push(said.collect::<Vec<_>>().join(glue));
        }
        at += len;
    }
    out.end_run();
    let Out {
        mut english, left, ..
    } = out;

    for (first, then, meant) in &table.apart {
        if stands_apart(&items, first, then) {
            english.extend(meant.split_whitespace().map(str::to_owned));
        }
    }
    let words: Vec<&str> = items.iter().filter_map(Item::word).collect();
    // Who is asked about is often left out: "今天有会议吗？", "कल कोई मीटिंग है?".
    let has = |any: &[&str]| english.iter().any(|w| any.contains(&w.as_str()));
    let is_there = match lang {
        Lang::German => false,
        Lang::Hindi => words.iter().any(|w| matches!(*w, "है" | "हैं")),
        Lang::Chinese => words.contains(&"有"),
    };
    if is_there && has(MINE) && has(DAYS) {
        english.extend(["do", "i", "have"].map(str::to_owned));
    }
    // Hindi and Chinese ask with a word somewhere in the line, or with one at its end, and seldom with the
    // first. The rules look for it there.
    if lang != Lang::German {
        let asked_with = english.iter().find(|w| ASKING.contains(&w.as_str()));
        let leads = |w: &String| ASKING.contains(&w.as_str());
        let asked_with = asked_with
            .cloned()
            .filter(|_| !english.first().is_some_and(leads));
        let is_told = english
            .first()
            .is_some_and(|w| matches!(w.as_str(), "add" | "new" | "remind" | "todo"));
        asks |= english.iter().any(|w| w == "?" || (!is_told && leads(w)));
        if let Some(word) = asked_with.filter(|_| !is_told) {
            english.insert(0, word);
        }
    }
    // "那周四呢？"
    if lang == Lang::Chinese && (words.first() == Some(&"那") || words.last() == Some(&"呢")) {
        english.splice(0..0, ["how".to_owned(), "about".to_owned()]);
    }
    english.retain(|w| w != "?");
    // "待办：买牛奶" is a list's own way of saying it.
    if let Some(first) = english
        .first_mut()
        .filter(|w| matches!(w.as_str(), "task:" | "tasks:"))
    {
        *first = "todo:".into();
    }
    let mut english = english.join(" ");
    if asks {
        // "Remind me what I have tomorrow?" asks, and tells PM nothing to remember.
        if let Some(rest) = english.strip_prefix("remind me to ") {
            english = format!("tell me {rest}");
        }
        english.push('?');
    }
    Read { english, left }
}

/// "2027-01-05" and "5/1" are one word each, as the rules read them.
fn written_date(items: &[Item]) -> Option<(usize, String)> {
    let number = |at: usize| {
        let word = items.get(at)?.word()?;
        word.bytes().all(|b| b.is_ascii_digit()).then_some(word)
    };
    let mut date = number(0)?.to_owned();
    let mut used = 1;
    while used < 5 {
        let (Some(Item::Sign(sign @ ('-' | '/'))), Some(next)) =
            (items.get(used), number(used + 1))
        else {
            break;
        };
        date.push(*sign);
        date.push_str(next);
        used += 2;
    }
    (used > 1).then_some((used, date))
}

/// Whether `first` and, a little later, `then` are in `items`.
fn stands_apart(items: &[Item], first: &[String], then: &[String]) -> bool {
    let is_at = |at: usize, words: &[String]| {
        items.get(at..at + words.len()).is_some_and(|row| {
            row.iter()
                .zip(words)
                .all(|(item, word)| item.word() == Some(word.as_str()))
        })
    };
    (0..items.len()).any(|at| {
        is_at(at, first) && {
            let from = at + first.len();
            (from..=from + APART_MOST).any(|at| is_at(at, then))
        }
    })
}

/// "3 days ago" and "in 3 days", for the numbers of each language.
fn ago(n: &str, unit: &str) -> String {
    format!("{n} {unit} ago")
}

fn ahead(n: &str, unit: &str) -> String {
    format!("in {n} {unit}")
}

#[cfg(test)]
mod tests;
