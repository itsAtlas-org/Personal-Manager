// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

//! What is written, as somebody would say it. A voice reads "02-01" as two numbers with a stroke between
//! them, and the small ones on this computer make a noise of "1,482.50". So days, times, amounts and numbers
//! become words first, in the language of the text: English, German, Hindi and Chinese, the ones PM speaks
//! itself. Any other text is read as it stands.

use std::sync::LazyLock;

use regex::{Captures, Regex};

/// The language of `text` in two letters, by its letters. In Latin ones `own` is the person's language, which
/// English and German words in the text overrule.
pub fn language_of(text: &str, own: &str) -> String {
    let mut counts = [0usize; 9];
    for c in text.chars() {
        let kind = match c {
            '\u{3040}'..='\u{30ff}' => 1,
            '\u{3400}'..='\u{9fff}' | '\u{f900}'..='\u{faff}' => 2,
            '\u{0900}'..='\u{097f}' => 3,
            '\u{ac00}'..='\u{d7af}' | '\u{1100}'..='\u{11ff}' => 4,
            '\u{0400}'..='\u{04ff}' => 5,
            '\u{0600}'..='\u{06ff}' => 6,
            '\u{0370}'..='\u{03ff}' => 7,
            _ if c.is_alphabetic() => 8,
            _ => continue,
        };
        // A word in Latin letters has several for what is one sign in Chinese.
        counts[kind] += if kind == 2 { 3 } else { 1 };
    }
    let most = (1..counts.len()).rev().max_by_key(|k| counts[*k]).unwrap();
    let own = own.split('-').next().unwrap_or_default();
    match most {
        _ if counts[most] == 0 => own,
        1 => "ja",
        2 if counts[1] > 0 => "ja",
        2 => "zh",
        3 if own == "mr" => own,
        3 => "hi",
        4 => "ko",
        5 if ["uk", "bg"].contains(&own) => own,
        5 => "ru",
        6 => "ar",
        7 => "el",
        _ => in_latin(text, own),
    }
    .to_owned()
}

fn in_latin<'a>(text: &str, own: &'a str) -> &'a str {
    // No word of both, as "in", "was" and "die" are.
    #[rustfmt::skip]
    const ENGLISH: [&str; 22] = [
        "the", "you", "your", "is", "are", "and", "of", "to", "it", "that", "this", "have", "has", "for",
        "with", "i", "i'm", "there", "today", "nothing", "done", "what",
    ];
    #[rustfmt::skip]
    const GERMAN: [&str; 33] = [
        "der", "das", "du", "dein", "deine", "deinem", "deinen", "dir", "ist", "sind", "und", "von", "zu", "im",
        "es", "ein", "eine", "nicht", "nichts", "für", "mit", "ich", "auf", "um", "hat", "hast", "heute",
        "morgen", "wird", "noch", "dem", "keine", "erledigt",
    ];
    let words: std::collections::HashSet<String> = text
        .split(|c: char| !c.is_alphabetic() && c != '\'')
        .map(str::to_lowercase)
        .collect();
    let many = |of: &[&str]| of.iter().filter(|word| words.contains(**word)).count();
    let (english, german) = (many(&ENGLISH), many(&GERMAN));
    // One word alone may be a name, or stand in a third language too.
    if english >= german + 2 {
        return "en";
    }
    if german >= english + 2 {
        return "de";
    }
    let in_other_letters = [
        "zh", "hi", "ja", "ko", "ru", "uk", "bg", "ar", "el", "mr", "",
    ];
    match own {
        _ if !in_other_letters.contains(&own) => own,
        _ if german > english => "de",
        _ => "en",
    }
}

#[derive(Clone, Copy, PartialEq)]
enum Tongue {
    English,
    German,
    Hindi,
    Chinese,
}
use Tongue::{Chinese, English, German, Hindi};

/// `text` with its days in words, and with `all` its times, amounts and numbers too. A day of `this_year`
/// goes without the year.
pub fn in_words(text: &str, language: &str, all: bool, this_year: i32) -> String {
    let tongue = match language {
        "en" => English,
        "de" => German,
        "hi" => Hindi,
        "zh" => Chinese,
        _ => return text.to_owned(),
    };
    let text = text.replace('→', tongue.of([" to ", " auf ", " से ", "到"]));
    let text = days(&ranges(&text, tongue), tongue, this_year);
    if !all {
        return text;
    }
    let text: String = text
        .chars()
        .map(|c| match c {
            '०'..='९' => char::from(b'0' + (c as u32 - '०' as u32) as u8),
            '\u{a0}' | '\u{202f}' | '\u{2009}' => ' ',
            _ => c,
        })
        .collect();
    let text = below_zero(&times(&text, tongue), tongue);
    let text = amounts(&text, tongue);
    if tongue == Chinese {
        // The voice has rules of its own for numbers, and a comma in one is a pause to it.
        return replace(&text, &PLAIN, |found, _, _| {
            let figure = found.get(0)?.as_str();
            grouped(figure).then(|| figure.replace(',', ""))
        });
    }
    signs(&numbers(&text, tongue), tongue)
}

impl Tongue {
    fn of<T>(self, each: [T; 4]) -> T {
        let [english, german, hindi, chinese] = each;
        match self {
            English => english,
            German => german,
            Hindi => hindi,
            Chinese => chinese,
        }
    }
}

/// Each match of `find` in `text` as `say` has it, given what stands before and after it. `None` leaves it.
fn replace(
    text: &str,
    find: &Regex,
    say: impl Fn(&Captures, &str, &str) -> Option<String>,
) -> String {
    let mut out = String::with_capacity(text.len() * 2);
    let mut from = 0;
    for found in find.captures_iter(text) {
        let all = found.get(0).unwrap();
        if let Some(words) = say(&found, &text[..all.start()], &text[all.end()..]) {
            out.push_str(&text[from..all.start()]);
            out.push_str(&words);
            from = all.end();
        }
    }
    out.push_str(&text[from..]);
    out
}

fn number<T: std::str::FromStr>(found: &Captures, at: usize) -> Option<T> {
    found.get(at)?.as_str().parse().ok()
}

/// Whether a number that begins after `before` stands for itself, and isn't a part of a word. Chinese has no
/// space before one.
fn stands_free(before: &str) -> bool {
    !before.ends_with(|c: char| {
        c.is_alphanumeric() && !crate::lang::is_unspaced(c) || matches!(c, '_' | '#')
    })
}

/// The last word of `text`, in small letters, when nothing but a space stands behind it.
fn last_word(text: &str) -> String {
    let word = text.trim_end().rsplit(|c: char| !c.is_alphabetic()).next();
    word.unwrap_or_default().to_lowercase()
}

// ---- Days and times -------------------------------------------------------------------------------

/// From one number to another: `10-12 minutes`, which isn't the tenth of December.
static RANGE: LazyLock<Regex> = LazyLock::new(|| Regex::new(r"(\d{1,4})-(\d{1,4})").unwrap());

fn ranges(text: &str, tongue: Tongue) -> String {
    replace(text, &RANGE, |found, before, after| {
        let goes_on = |c: char| c.is_ascii_alphanumeric() || matches!(c, '-' | '/' | '_');
        if !stands_free(before)
            || before.ends_with(goes_on)
            || after.starts_with(['-', '/', '_', ':'])
        {
            return None;
        }
        let (from, to): (u32, u32) = (number(found, 1)?, number(found, 2)?);
        let of_years = |n: u32| (1500..2200).contains(&n);
        let signs = |at| found.get(at).map_or(0, |n| n.len());
        let is_one = counted(after, tongue)
            || of_years(from) && of_years(to)
            || match (signs(1), signs(2)) {
                // Only a day is written with a nought in front of it.
                (2, 2) if from < 10 => false,
                (2, 2) if to <= 12 => !a_day_stands_there(before, after, tongue),
                (one, other) => one <= 2 && other <= 2,
            };
        let to_ = tongue.of([" to ", " bis ", " से ", "到"]);
        (from < to && is_one).then(|| format!("{from}{to_}{to}"))
    })
}

/// Whether `after` begins with something that is counted or measured.
fn counted(after: &str, tongue: Tongue) -> bool {
    #[rustfmt::skip]
    const ENGLISH: &[&str] = &[
        "min", "mins", "minute", "minutes", "h", "hr", "hrs", "hour", "hours", "sec", "second", "seconds",
        "day", "days", "week", "weeks", "month", "months", "year", "years", "am", "pm", "a", "p", "people",
        "persons", "guests", "times", "percent", "degrees", "km", "kg", "m", "cm", "miles", "dollars",
        "euros", "pounds", "items", "tasks", "mails", "emails", "messages", "notes", "pages", "k",
    ];
    #[rustfmt::skip]
    const GERMAN: &[&str] = &[
        "min", "minute", "minuten", "std", "stunde", "stunden", "sekunden", "tag", "tage", "tagen", "woche",
        "wochen", "monat", "monate", "monaten", "jahr", "jahre", "jahren", "uhr", "leute", "leuten",
        "personen", "menschen", "gäste", "gästen", "mal", "prozent", "grad", "km", "kg", "m", "cm",
        "kilometer", "euro", "dollar", "pfund", "aufgaben", "mails", "nachrichten", "notizen", "seiten",
        "stück",
    ];
    #[rustfmt::skip]
    const HINDI: &[&str] = &[
        "मिनट", "घंटे", "घंटा", "घंटों", "सेकंड", "दिन", "दिनों", "हफ़्ते", "हफ्ते", "महीने", "साल", "बजे", "लोग", "लोगों",
        "बार", "प्रतिशत", "डिग्री", "किमी", "किलो", "किलोमीटर", "रुपये", "रुपए", "काम", "ईमेल", "मेल", "संदेश", "नोट",
        "पन्ने",
    ];
    const CHINESE: &[&str] = &[
        "分钟", "小时", "秒", "天", "周", "个", "年", "点", "人", "名", "位", "次", "条", "封",
        "页", "件", "项", "步", "岁", "号", "度", "公里", "公斤", "元", "美元", "欧元", "万", "千",
        "块",
    ];
    let after = after.trim_start_matches([' ', '\u{a0}', '\u{202f}']);
    if after.starts_with(['%', '°', '€', '$', '£', '₹', '¥', '℃']) {
        return true;
    }
    if tongue == Chinese {
        return CHINESE.iter().any(|unit| after.starts_with(unit));
    }
    // The signs for vowels and the dots of Hindi belong to the word, and aren't all letters.
    let word = after
        .split(|c: char| !c.is_alphabetic() && !('\u{0900}'..='\u{097f}').contains(&c))
        .next()
        .unwrap_or_default()
        .to_lowercase();
    let units = match tongue {
        English => ENGLISH,
        German => GERMAN,
        _ => HINDI,
    };
    units.contains(&word.as_str())
}

/// Whether `10-12` is a day and not "ten to twelve", by what stands around it. Only English and German count
/// things with any word at all behind a number, so only there it has to look like a day.
fn a_day_stands_there(before: &str, after: &str, tongue: Tongue) -> bool {
    #[rustfmt::skip]
    const IN_FRONT: &[&str] = &[
        "on", "due", "by", "until", "since", "before", "after", "the", "for", "to",
        "am", "der", "den", "dem", "vom", "zum", "bis", "ab", "seit", "vor", "nach", "fällig", "für",
    ];
    #[rustfmt::skip]
    const BEHIND: &[&str] = &[
        "at", "and", "or", "is", "was", "from", "until", "with", "in",
        "um", "und", "oder", "ist", "war", "von", "bis", "mit",
    ];
    #[rustfmt::skip]
    const OF_A_RANGE: &[&str] = &[
        "pages", "chapters", "rooms", "between", "about", "around",
        "seiten", "kapitel", "räume", "zwischen", "etwa", "rund", "ca",
    ];
    if tongue == Hindi || tongue == Chinese {
        return true;
    }
    if OF_A_RANGE.contains(&last_word(before).as_str()) {
        return false;
    }
    let then = after.trim_start();
    !then.starts_with(char::is_alphanumeric)
        || before.trim_end().ends_with([',', '(', ':'])
        || IN_FRONT.contains(&last_word(before).as_str())
        || BEHIND.contains(
            &then
                .split(|c: char| !c.is_alphabetic())
                .next()
                .unwrap_or_default(),
        )
}

#[rustfmt::skip]
const MONTHS: [[&str; 12]; 3] = [
    [
        "January", "February", "March", "April", "May", "June",
        "July", "August", "September", "October", "November", "December",
    ],
    [
        "Januar", "Februar", "März", "April", "Mai", "Juni",
        "Juli", "August", "September", "Oktober", "November", "Dezember",
    ],
    [
        "जनवरी", "फ़रवरी", "मार्च", "अप्रैल", "मई", "जून",
        "जुलाई", "अगस्त", "सितंबर", "अक्टूबर", "नवंबर", "दिसंबर",
    ],
];

/// `2027-01-02` as a model writes it, and `02-01-2027` and `02-01` as PM does.
static DAY: LazyLock<Regex> =
    LazyLock::new(|| Regex::new(r"(\d{4})-(\d{2})-(\d{2})|(\d{2})-(\d{2})(?:-(\d{4}))?").unwrap());
/// `14.10.` and `14.10.2027`, as German has it.
static GERMAN_DAY: LazyLock<Regex> =
    LazyLock::new(|| Regex::new(r"()()()(\d{1,2})\.(\d{1,2})\.(\d{4})?").unwrap());

fn days(text: &str, tongue: Tongue, this_year: i32) -> String {
    let text = days_as(text, &DAY, tongue, this_year);
    if tongue == German {
        return days_as(&text, &GERMAN_DAY, tongue, this_year);
    }
    text
}

fn days_as(text: &str, written: &Regex, tongue: Tongue, this_year: i32) -> String {
    replace(text, written, |found, before, after| {
        let goes_on = |c: char| c.is_ascii_alphanumeric() || matches!(c, '-' | '/' | '_');
        if !stands_free(before)
            || before.ends_with(goes_on)
            || after.starts_with(goes_on)
            || after.starts_with(':')
        {
            return None;
        }
        let (year, month, day): (Option<i32>, usize, u32) =
            if found.get(1).is_some_and(|y| !y.is_empty()) {
                (number(found, 1), number(found, 2)?, number(found, 3)?)
            } else {
                (number(found, 6), number(found, 5)?, number(found, 4)?)
            };
        chrono::NaiveDate::from_ymd_opt(year.unwrap_or(2024), month as u32, day)?;
        Some(a_day(
            day,
            month,
            year.filter(|y| *y != this_year),
            tongue,
            before,
        ))
    })
}

fn a_day(day: u32, month: usize, year: Option<i32>, tongue: Tongue, before: &str) -> String {
    if tongue == Chinese {
        let year = year.map(|y| format!("{y}年")).unwrap_or_default();
        return format!("{year}{month}月{day}日");
    }
    let month = MONTHS[tongue as usize][month - 1];
    let mut words = match tongue {
        English => format!("the {} of {month}", ordinal_en(u64::from(day))),
        German => {
            let day = ordinal_de(u64::from(day));
            if after_a_preposition(before) {
                format!("{day}n {month}")
            } else if last_word(before) == "der" {
                format!("{day} {month}")
            } else {
                format!("der {day} {month}")
            }
        }
        _ => format!("{} {month}", hindi(u64::from(day))),
    };
    if let Some(year) = year {
        words.push(' ');
        words.push_str(&a_year(year.unsigned_abs().into(), tongue));
    }
    words
}

/// Whether what stands there makes a German day "ersten" and not "erste".
fn after_a_preposition(before: &str) -> bool {
    let word = last_word(before);
    if word == "der" {
        // "In der 2. Woche", but "der 2. Platz".
        let before = before.trim_end();
        let front = last_word(&before[..before.len() - word.len()]);
        return [
            "in", "an", "auf", "aus", "bei", "mit", "nach", "seit", "von", "vor", "zu", "während",
        ]
        .contains(&front.as_str());
    }
    [
        "am", "im", "beim", "vom", "zum", "zur", "bis", "ab", "seit", "dem", "den", "des", "einem",
        "einen", "deinem", "deinen",
    ]
    .contains(&word.as_str())
}

/// A year, where it isn't said like any other number.
fn a_year(year: u64, tongue: Tongue) -> String {
    let (hundreds, rest) = (year / 100, year % 100);
    match tongue {
        English
            if (1100..2100).contains(&year) && hundreds != 20 || (2010..2100).contains(&year) =>
        {
            let rest = match rest {
                0 => "hundred".into(),
                1..=9 => format!("oh {}", english(rest)),
                _ => english(rest),
            };
            format!("{} {rest}", english(hundreds))
        }
        German if (1100..2000).contains(&year) => {
            let rest = if rest == 0 {
                String::new()
            } else {
                format!(" {}", german(rest))
            };
            format!("{}hundert{rest}", german(hundreds))
        }
        _ => cardinal(year, tongue),
    }
}

static TIME: LazyLock<Regex> = LazyLock::new(|| {
    Regex::new(r"(\d{1,2})[:.](\d{2})(?:\s?([AaPp])(?:\.\s?[Mm]\.?|[Mm]\b)|\s?(Uhr|बजे))?").unwrap()
});
/// An hour alone, as English has it.
static HOUR: LazyLock<Regex> =
    LazyLock::new(|| Regex::new(r"(\d{1,2})\s?([AaPp])(?:\.\s?[Mm]\.?|[Mm]\b)").unwrap());
/// From one to the other, in numbers.
static UNTIL: LazyLock<Regex> = LazyLock::new(|| Regex::new(r"\s?[–—-]\s?").unwrap());

fn times(text: &str, tongue: Tongue) -> String {
    let digit = |c: Option<char>| c.is_some_and(|c| c.is_ascii_digit());
    let text = replace(text, &UNTIL, |found, before, after| {
        let sign = found.get(0)?.as_str();
        let between = digit(before.chars().next_back()) && digit(after.chars().next());
        let of_times = || {
            before.len() > 2
                && before.is_char_boundary(before.len() - 3)
                && before[before.len() - 3..].starts_with(':')
        };
        (between && (!sign.contains('-') || of_times()))
            .then(|| tongue.of([" to ", " bis ", " से ", "到"]).to_owned())
    });
    let text = replace(&text, &TIME, |found, before, after| {
        let (hour, minute): (u64, u64) = (number(found, 1)?, number(found, 2)?);
        let half = found.get(3).map(|m| m.as_str().to_ascii_lowercase());
        let with_a_point = found.get(0)?.as_str().contains('.') && found.get(4).is_none();
        if hour > 24
            || minute > 59
            || with_a_point && (half.is_none() || tongue != English)
            || !stands_free(before)
            || before.ends_with([':', '.', ','])
            || after.starts_with(':')
            || after.starts_with(|c: char| c.is_ascii_digit())
        {
            return None;
        }
        let hour = match half.as_deref() {
            Some("p") if hour < 12 => hour + 12,
            Some("a") if hour == 12 => 0,
            _ => hour,
        };
        Some(match tongue {
            English => {
                let named = english(if hour % 12 == 0 { 12 } else { hour % 12 });
                let minutes = match minute {
                    0 => String::new(),
                    1..=9 => format!(" oh {}", english(minute)),
                    _ => format!(" {}", english(minute)),
                };
                // Up to noon it is said as it is written. "PM" comes as two letters, or it is read as a word.
                match half.is_some() || hour > 12 || hour == 0 {
                    true if hour % 24 < 12 => format!("{named}{minutes} A M"),
                    true => format!("{named}{minutes} P M"),
                    false if minute == 0 => format!("{named} o'clock"),
                    false => format!("{named}{minutes}"),
                }
            }
            German => {
                let hour = if hour == 1 {
                    "ein".into()
                } else {
                    german(hour)
                };
                match minute {
                    0 => format!("{hour} Uhr"),
                    _ => format!("{hour} Uhr {}", german(minute)),
                }
            }
            Hindi => {
                let written = ["सुबह", "दोपहर", "शाम", "रात", "तड़के", "सवेरे"];
                let before = before.trim_end();
                let part = match hour {
                    // "शाम 5:30" says it already, and its five isn't the morning's.
                    _ if written.iter().any(|part| before.ends_with(part)) => "",
                    4..=11 => "सुबह",
                    12..=15 => "दोपहर",
                    16..=19 => "शाम",
                    _ => "रात",
                };
                let named = hindi(if hour % 12 == 0 { 12 } else { hour % 12 });
                match minute {
                    0 => format!("{part} {named} बजे"),
                    _ => format!("{part} {named} बजकर {} मिनट", hindi(minute)),
                }
                .trim_start()
                .to_owned()
            }
            Chinese if minute == 0 => format!("{hour}点"),
            Chinese => format!("{hour}点{minute:02}分"),
        })
    });
    if tongue != English {
        return text;
    }
    replace(&text, &HOUR, |found, before, _| {
        let hour: u64 = number(found, 1)?;
        if !(1..=12).contains(&hour) || !stands_free(before) || before.ends_with([':', '.', ',']) {
            return None;
        }
        let half = found.get(2)?.as_str().to_ascii_uppercase();
        Some(format!("{} {half} M", english(hour)))
    })
}

// ---- Amounts and numbers --------------------------------------------------------------------------

const FIGURE: &str = r"\d+(?:[.,]\d+)*";

struct Money {
    signs: &'static [&'static str],
    /// One of it, several, and the small coin, in each language.
    names: [[&'static str; 3]; 4],
}

const MONEY: [Money; 5] = [
    Money {
        signs: &["US$", "$", "USD"],
        names: [
            ["dollar", "dollars", "cents"],
            ["Dollar", "Dollar", "Cent"],
            ["डॉलर", "डॉलर", "सेंट"],
            ["美元", "美元", ""],
        ],
    },
    Money {
        signs: &["€", "EUR"],
        names: [
            ["euro", "euros", "cents"],
            ["Euro", "Euro", "Cent"],
            ["यूरो", "यूरो", "सेंट"],
            ["欧元", "欧元", ""],
        ],
    },
    Money {
        signs: &["£", "GBP"],
        names: [
            ["pound", "pounds", "pence"],
            ["Pfund", "Pfund", "Pence"],
            ["पाउंड", "पाउंड", "पेंस"],
            ["英镑", "英镑", ""],
        ],
    },
    Money {
        signs: &["₹", "INR"],
        names: [
            ["rupee", "rupees", "paise"],
            ["Rupie", "Rupien", "Paise"],
            ["रुपया", "रुपये", "पैसे"],
            ["卢比", "卢比", ""],
        ],
    },
    Money {
        signs: &["¥", "CNY", "RMB"],
        names: [
            ["yuan", "yuan", "fen"],
            ["Yuan", "Yuan", "Fen"],
            ["युआन", "युआन", "फ़ेन"],
            ["元", "元", ""],
        ],
    },
];

/// What makes an amount a thousand times more, or a million: as it is written, and how each language says
/// one of it and several.
const TIMES_MORE: [(&[&str], [[&str; 2]; 4]); 7] = [
    (
        &[
            "k",
            "K",
            "Tsd.",
            "thousand",
            "tausend",
            "हज़ार",
            "हजार",
            "千",
        ],
        [["thousand"; 2], ["tausend"; 2], ["हज़ार"; 2], ["千"; 2]],
    ),
    (
        &["lakh", "लाख"],
        [["lakh"; 2], ["Lakh"; 2], ["लाख"; 2], ["十万"; 2]],
    ),
    (
        &[
            "M",
            "m",
            "mn",
            "Mio.",
            "Mio",
            "million",
            "Million",
            "Millionen",
            "मिलियन",
            "百万",
        ],
        [
            ["million"; 2],
            ["Million", "Millionen"],
            ["मिलियन"; 2],
            ["百万"; 2],
        ],
    ),
    (
        &["crore", "करोड़"],
        [["crore"; 2], ["Crore"; 2], ["करोड़"; 2], ["千万"; 2]],
    ),
    (
        &[
            "B",
            "bn",
            "Mrd.",
            "Mrd",
            "billion",
            "Milliarde",
            "Milliarden",
            "अरब",
        ],
        [
            ["billion"; 2],
            ["Milliarde", "Milliarden"],
            ["अरब"; 2],
            ["十亿"; 2],
        ],
    ),
    // Only Chinese counts in these.
    (
        &["万"],
        [
            ["times ten thousand"; 2],
            ["mal zehntausend"; 2],
            ["गुणा दस हज़ार"; 2],
            ["万"; 2],
        ],
    ),
    (
        &["亿"],
        [
            ["times a hundred million"; 2],
            ["mal hundert Millionen"; 2],
            ["गुणा दस करोड़"; 2],
            ["亿"; 2],
        ],
    ),
];

/// `$1,482.50` and `$2.5M`: the sign, the figure, and how many times more.
static SIGN_FIRST: LazyLock<Regex> = LazyLock::new(|| {
    Regex::new(&format!(
        r"({})\s?({FIGURE})(?:\s?({}))?",
        signs_of_money(),
        times_more()
    ))
    .unwrap()
});
/// `1.482,50 €`, and what else is measured.
static SIGN_LAST: LazyLock<Regex> = LazyLock::new(|| {
    Regex::new(&format!(
        r"({FIGURE})(?:\s?({}))?\s?({}|%|°C|°|km/h|km|kg)",
        times_more(),
        signs_of_money()
    ))
    .unwrap()
});
static PLAIN: LazyLock<Regex> = LazyLock::new(|| Regex::new(FIGURE).unwrap());

fn signs_of_money() -> String {
    let signs = MONEY.iter().flat_map(|m| m.signs.iter());
    signs
        .map(|s| regex::escape(s))
        .collect::<Vec<_>>()
        .join("|")
}

/// The longer ones first, so that "Mio." isn't "M".
fn times_more() -> String {
    let mut all: Vec<&str> = TIMES_MORE
        .iter()
        .flat_map(|(w, _)| w.iter().copied())
        .collect();
    all.sort_by_key(|w| std::cmp::Reverse(w.len()));
    all.iter()
        .map(|w| regex::escape(w))
        .collect::<Vec<_>>()
        .join("|")
}

/// Whether `after` goes on with the word that was found. Chinese has no space behind one.
fn goes_on(after: &str) -> bool {
    after.starts_with(|c: char| c.is_alphanumeric() && !crate::lang::is_unspaced(c))
}

static BELOW: LazyLock<Regex> = LazyLock::new(|| Regex::new("[-−]").unwrap());

/// The sign of "-5 °C", which a voice would pass over in silence.
fn below_zero(text: &str, tongue: Tongue) -> String {
    replace(text, &BELOW, |_, before, after| {
        let begins = before.is_empty()
            || before.ends_with(|c: char| {
                c.is_whitespace()
                    || matches!(c, '(' | '[')
                    || crate::lang::is_unspaced(c)
                    || crate::lang::is_wide_mark(c)
            });
        let of_a_number = after.starts_with(|c: char| c.is_ascii_digit())
            || MONEY
                .iter()
                .flat_map(|m| m.signs)
                .any(|s| after.starts_with(s));
        let word = ["minus ", "minus ", "माइनस ", "负"];
        (begins && of_a_number).then(|| tongue.of(word).to_owned())
    })
}

fn amounts(text: &str, tongue: Tongue) -> String {
    let text = replace(text, &SIGN_FIRST, |found, before, after| {
        let sign = found.get(1)?;
        // In "5 € 20 €" the first sign belongs to the five.
        let of_the_one_before = found.get(2)?.start() > sign.end()
            && before.trim_end().ends_with(|c: char| c.is_ascii_digit());
        if !stands_free(before) || of_the_one_before {
            return None;
        }
        // "$5 meetings" has no million in it, and is an amount all the same.
        let (more, rest) = match found.get(3) {
            Some(more) if goes_on(after) => (None, &text[found.get(2)?.end()..more.end()]),
            more => (more.map(|m| m.as_str()), ""),
        };
        let said = an_amount(sign.as_str(), found.get(2)?.as_str(), more, tongue)?;
        Some(format!("{said}{rest}"))
    });
    replace(&text, &SIGN_LAST, |found, before, after| {
        let sign = found.get(3)?.as_str();
        if !stands_free(before) || sign.ends_with(char::is_alphabetic) && goes_on(after) {
            return None;
        }
        let more = found.get(2).map(|m| m.as_str());
        an_amount(sign, found.get(1)?.as_str(), more, tongue)
    })
}

/// `figure` of what `sign` stands for, and `more` of it: "million".
fn an_amount(sign: &str, figure: &str, more: Option<&str>, tongue: Tongue) -> Option<String> {
    let Figure {
        whole,
        part,
        digits,
    } = Figure::read(figure, tongue);
    let more = more.and_then(|more| {
        TIMES_MORE
            .iter()
            .find(|(written, _)| written.contains(&more))
    });
    let only_one = whole == 1 && part.is_empty();
    let money = MONEY.iter().find(|m| m.signs.contains(&sign));
    let [one, several, coin] = match (money, sign) {
        (Some(money), _) => tongue.of(money.names),
        (None, "%") => tongue.of([["percent"; 3], ["Prozent"; 3], ["प्रतिशत"; 3], ["百分之"; 3]]),
        (None, "°C" | "°") => tongue.of([
            ["degree", "degrees", ""],
            ["Grad"; 3],
            ["डिग्री"; 3],
            ["度"; 3],
        ]),
        (None, "km/h") => tongue.of([
            ["kilometre an hour", "kilometres an hour", ""],
            ["Kilometer pro Stunde"; 3],
            ["किलोमीटर प्रति घंटा"; 3],
            ["公里每小时"; 3],
        ]),
        (None, "km") => tongue.of([
            ["kilometre", "kilometres", ""],
            ["Kilometer"; 3],
            ["किलोमीटर"; 3],
            ["公里"; 3],
        ]),
        _ => tongue.of([["kilo", "kilos", ""], ["Kilo"; 3], ["किलो"; 3], ["公斤"; 3]]),
    };
    let more = more.map(|(_, names)| tongue.of(*names));
    if tongue == Chinese {
        let more = more.map_or("", |[one, _]| one);
        return Some(match sign {
            "%" => format!("{several}{digits}{more}"),
            _ => format!("{digits}{more}{several}"),
        });
    }
    if let Some([once, often]) = more {
        let more = if only_one { once } else { often };
        let figure = match only_one {
            true => before_a_noun(1, more, tongue),
            false => with_part(whole, &part, tongue),
        };
        return Some(format!("{figure} {more} {several}"));
    }
    let coins: u64 = match part.len() {
        0..=2 if money.is_some() => format!("{part:0<2}").parse().ok()?,
        0 => 0,
        _ => return Some(format!("{} {several}", with_part(whole, &part, tongue))),
    };
    let name = if whole == 1 { one } else { several };
    let coin = match coin {
        "cents" if coins == 1 => "cent",
        "pence" if coins == 1 => "penny",
        _ => coin,
    };
    let of_one = before_a_noun(whole, name, tongue);
    Some(match (coins, tongue) {
        (0, _) => format!("{of_one} {name}"),
        _ if whole == 0 => format!("{} {coin}", before_a_noun(coins, coin, tongue)),
        (_, English) => format!("{of_one} {name} and {} {coin}", english(coins)),
        (_, German) => format!("{of_one} {name} {}", german(coins)),
        _ => format!("{of_one} {name} {} {coin}", hindi(coins)),
    })
}

/// "ein Euro" and "eine Aufgabe", and not "eins".
fn before_a_noun(n: u64, noun: &str, tongue: Tongue) -> String {
    if tongue != German || n != 1 {
        return cardinal(n, tongue);
    }
    #[rustfmt::skip]
    const SHE: &[&str] = &[
        "Nachricht", "Antwort", "Person", "Frist", "Notiz", "Firma", "Fahrt", "Nacht", "Arbeit", "Zeit",
    ];
    const NOT_SHE: &[&str] = &["Name", "Kunde", "Kollege", "Gedanke", "Ende", "Gebäude"];
    // Of "E-Mail" the last part says it.
    let noun = noun
        .trim_start()
        .split(|c: char| !c.is_alphabetic() && c != '-')
        .next()
        .and_then(|word| word.rsplit('-').next())
        .unwrap_or_default();
    let ends = ["e", "ung", "heit", "keit", "ion", "tät", "ei", "ail"];
    let she = SHE
        .iter()
        .any(|n| noun.ends_with(n) || noun.ends_with(&n.to_lowercase()))
        || ends.iter().any(|end| noun.ends_with(end)) && !NOT_SHE.contains(&noun);
    if she { "eine" } else { "ein" }.into()
}

/// A German "1" in a sentence: "eine Aufgabe" and "ein neues Dokument", but "Raum eins" and "es ist nur eins".
fn one_in_german(before: &str, after: &str) -> String {
    #[rustfmt::skip]
    const NUMBERED: &[&str] = &[
        "raum", "zimmer", "seite", "punkt", "kapitel", "platz", "gleis", "nummer", "nr", "stufe", "teil",
        "schritt", "woche", "tag", "version", "phase", "tor", "halle", "gate", "terminal", "haus", "block",
        "gruppe", "klasse", "frage", "option", "liste", "zeile", "spalte", "abschnitt", "runde", "team",
    ];
    let small = [
        "oder", "aber", "über", "unter", "wieder", "sowie", "weitere",
    ];
    let mut words = after.split_whitespace();
    let (next, then) = (
        words.next().unwrap_or_default(),
        words.next().unwrap_or_default(),
    );
    let is_noun = |word: &str| word.starts_with(char::is_uppercase);
    if !after.starts_with(' ') || NUMBERED.contains(&last_word(before).as_str()) {
        return german(1);
    }
    if is_noun(next) {
        return before_a_noun(1, next, German);
    }
    if is_noun(then) && !small.contains(&next) {
        for (end, one) in [("e", "eine"), ("er", "ein"), ("es", "ein"), ("en", "einen")] {
            if next.ends_with(end) {
                return one.into();
            }
        }
    }
    german(1)
}

/// A number as it is written, with the separators of its language.
struct Figure {
    whole: u64,
    /// What stands behind the point.
    part: String,
    /// The same without what groups its digits.
    digits: String,
}

impl Figure {
    fn read(figure: &str, tongue: Tongue) -> Self {
        let last = figure.rfind(['.', ',']);
        let split = last.filter(|at| {
            let sign = &figure[*at..=*at];
            let others = figure[..*at].contains(['.', ',']);
            let same = figure[..*at].contains(sign);
            let point = if tongue == German { "," } else { "." };
            let groups = figure.len() - at - 1 == 3;
            // "1.482,50" is the same everywhere, and "1,482" is a point only where a point is a comma.
            !same && (others || sign == point || !groups)
        });
        let plain = |s: &str| s.replace(['.', ','], "");
        let (whole, part) = match split {
            Some(at) => (plain(&figure[..at]), figure[at + 1..].to_owned()),
            None => (plain(figure), String::new()),
        };
        let digits = match part.as_str() {
            "" => whole.clone(),
            part => format!("{whole}.{part}"),
        };
        Self {
            whole: whole.parse().unwrap_or(u64::MAX),
            part,
            digits,
        }
    }
}

/// A number with what stands behind its point, one digit after the other.
fn with_part(whole: u64, part: &str, tongue: Tongue) -> String {
    let whole = cardinal(whole, tongue);
    if part.is_empty() {
        return whole;
    }
    let point = tongue.of(["point", "Komma", "दशमलव", "点"]);
    format!("{whole} {point} {}", one_by_one(part, tongue))
}

fn one_by_one(digits: &str, tongue: Tongue) -> String {
    let each = digits.chars().filter_map(|c| c.to_digit(10));
    each.map(|d| cardinal(u64::from(d), tongue))
        .collect::<Vec<_>>()
        .join(" ")
}

/// A telephone number, and then any other.
static NUMBER: LazyLock<Regex> = LazyLock::new(|| {
    Regex::new(&format!(
        r"(\+\d[\d ()/-]{{6,}}\d|\b0\d[\d ()/-]{{5,}}\d)|({FIGURE})(st\b|nd\b|rd\b|th\b|\.)?"
    ))
    .unwrap()
});

fn numbers(text: &str, tongue: Tongue) -> String {
    replace(text, &NUMBER, |found, before, after| {
        // "F1" and "12B" are said as what they are made of.
        let apart = if before.ends_with(char::is_alphabetic) {
            " "
        } else {
            ""
        };
        if let Some(phone) = found.get(1) {
            let phone = phone.as_str();
            let plus = if phone.starts_with('+') { "plus " } else { "" };
            let groups = phone.split(|c: char| !c.is_ascii_digit());
            let groups: Vec<_> = groups
                .filter(|g| !g.is_empty())
                .map(|g| one_by_one(g, tongue))
                .collect();
            return Some(format!("{apart}{plus}{}", groups.join(", ")));
        }
        let figure = found.get(2)?.as_str();
        let behind = found.get(3).map_or("", |m| m.as_str());
        let Figure { whole, part, .. } = Figure::read(figure, tongue);
        let plain = !figure.contains(['.', ',']);
        let words = if figure.matches(['.', ',']).count() > 1 && part.is_empty() && !grouped(figure)
        {
            // A version, or an address.
            let parts = figure.split(['.', ',']).map(|n| one_by_one(n, tongue));
            parts
                .collect::<Vec<_>>()
                .join(tongue.of([" point ", " Punkt ", " पॉइंट ", "点"]))
        } else if figure.len() > 15 || plain && figure.starts_with('0') && figure.len() > 1 {
            one_by_one(figure, tongue)
        } else if behind.len() == 2 && tongue == English {
            ordinal_en(whole)
        } else if behind == "." && tongue == German && plain && whole < 100 && a_noun_follows(after)
        {
            let day = ordinal_de(whole);
            let day = if after_a_preposition(before) {
                format!("{day}n")
            } else {
                day
            };
            return Some(format!("{apart}{day}"));
        } else if plain && figure.len() == 4 {
            a_year(whole, tongue)
        } else if tongue == German && whole == 1 && part.is_empty() && behind.is_empty() {
            one_in_german(before, after)
        } else {
            with_part(whole, &part, tongue)
        };
        let behind = if behind == "." { "." } else { "" };
        let then = if after.starts_with(char::is_alphabetic) && behind.is_empty() {
            " "
        } else {
            ""
        };
        Some(format!("{apart}{words}{behind}{then}"))
    })
}

/// Whether the separators stand where they group a number's digits, as in `1,234,567` and `12,34,567`.
fn grouped(figure: &str) -> bool {
    let groups: Vec<&str> = figure.split(['.', ',']).collect();
    let (first, others) = groups.split_first().unwrap();
    let Some((last, middle)) = others.split_last() else {
        return false;
    };
    (1..=3).contains(&first.len())
        && last.len() == 3
        && middle.iter().all(|g| (2..=3).contains(&g.len()))
}

/// "14. Oktober", and not the end of a sentence.
fn a_noun_follows(after: &str) -> bool {
    let word: String = after
        .trim_start_matches(' ')
        .chars()
        .take_while(|c| c.is_alphabetic())
        .collect();
    after.starts_with(' ')
        && (MONTHS[1].iter().any(|m| word == *m)
            || [
                "Stock",
                "Mal",
                "Platz",
                "Tag",
                "Woche",
                "Geburtstag",
                "Etage",
                "Quartal",
                "Halbjahr",
                "Jahrhundert",
                "Kapitel",
                "Runde",
                "Klasse",
                "Weihnachtstag",
                "Advent",
            ]
            .contains(&word.as_str()))
}

fn signs(text: &str, tongue: Tongue) -> String {
    let mut out = String::with_capacity(text.len());
    for c in text.chars() {
        let word = match c {
            '&' => tongue.of(["and", "und", "और", "和"]),
            '=' => tongue.of(["equals", "gleich", "बराबर", "等于"]),
            '+' => "plus",
            '−' => tongue.of(["minus", "minus", "माइनस", "负"]),
            '×' => tongue.of(["times", "mal", "गुणा", "乘"]),
            '@' => tongue.of(["at", "ät", "ऐट", "at"]),
            _ => {
                out.push(c);
                continue;
            }
        };
        out.push(' ');
        out.push_str(word);
        out.push(' ');
    }
    out.split(' ')
        .filter(|w| !w.is_empty())
        .collect::<Vec<_>>()
        .join(" ")
}

fn cardinal(n: u64, tongue: Tongue) -> String {
    match tongue {
        English => english(n),
        German => german(n),
        Hindi => hindi(n),
        Chinese => n.to_string(),
    }
}

#[rustfmt::skip]
const ONES_EN: [&str; 20] = [
    "zero", "one", "two", "three", "four", "five", "six", "seven", "eight", "nine", "ten",
    "eleven", "twelve", "thirteen", "fourteen", "fifteen", "sixteen", "seventeen", "eighteen",
    "nineteen",
];
#[rustfmt::skip]
const TENS_EN: [&str; 10] = [
    "", "", "twenty", "thirty", "forty", "fifty", "sixty", "seventy", "eighty", "ninety",
];

fn english(n: u64) -> String {
    let over = |per: u64, name: &str| {
        let rest = if n.is_multiple_of(per) {
            String::new()
        } else {
            format!(" {}", english(n % per))
        };
        format!("{} {name}{rest}", english(n / per))
    };
    match n {
        0..=19 => ONES_EN[n as usize].into(),
        20..=99 if n.is_multiple_of(10) => TENS_EN[n as usize / 10].into(),
        20..=99 => format!("{}-{}", TENS_EN[n as usize / 10], ONES_EN[n as usize % 10]),
        100..=999 => over(100, "hundred"),
        1_000..=999_999 => over(1_000, "thousand"),
        1_000_000..=999_999_999 => over(1_000_000, "million"),
        _ => over(1_000_000_000, "billion"),
    }
}

fn ordinal_en(n: u64) -> String {
    let words = english(n);
    let at = words.rfind([' ', '-']).map_or(0, |at| at + 1);
    let (head, last) = words.split_at(at);
    let last = match last {
        "one" => "first".into(),
        "two" => "second".into(),
        "three" => "third".into(),
        "five" => "fifth".into(),
        "eight" => "eighth".into(),
        "nine" => "ninth".into(),
        "twelve" => "twelfth".into(),
        ty if ty.ends_with('y') => format!("{}ieth", ty.trim_end_matches('y')),
        other => format!("{other}th"),
    };
    format!("{head}{last}")
}

#[rustfmt::skip]
const ONES_DE: [&str; 20] = [
    "null", "eins", "zwei", "drei", "vier", "fünf", "sechs", "sieben", "acht", "neun", "zehn",
    "elf", "zwölf", "dreizehn", "vierzehn", "fünfzehn", "sechzehn", "siebzehn", "achtzehn",
    "neunzehn",
];
#[rustfmt::skip]
const TENS_DE: [&str; 10] = [
    "", "", "zwanzig", "dreißig", "vierzig", "fünfzig", "sechzig", "siebzig", "achtzig", "neunzig",
];

fn german(n: u64) -> String {
    // "ein" in front of another word, where it ends in "eins".
    let front = |n: u64| {
        german(n)
            .strip_suffix('s')
            .filter(|_| n % 100 == 1)
            .map_or_else(|| german(n), Into::into)
    };
    let rest = |n: u64| if n == 0 { String::new() } else { german(n) };
    let big = |per: u64, one: &str, several: &str| {
        let head = match n / per {
            1 => format!("eine {one}"),
            many => format!("{} {several}", german(many)),
        };
        format!("{head} {}", rest(n % per)).trim_end().to_owned()
    };
    match n {
        0..=19 => ONES_DE[n as usize].into(),
        20..=99 if n.is_multiple_of(10) => TENS_DE[n as usize / 10].into(),
        20..=99 => format!("{}und{}", front(n % 10), TENS_DE[n as usize / 10]),
        // In words of their own, though it is written as one: a voice stumbles over the whole.
        100..=999 => format!("{}hundert {}", front(n / 100), rest(n % 100))
            .trim_end()
            .to_owned(),
        1_000..=999_999 => format!("{}tausend {}", front(n / 1_000), rest(n % 1_000))
            .trim_end()
            .to_owned(),
        1_000_000..=999_999_999 => big(1_000_000, "Million", "Millionen"),
        _ => big(1_000_000_000, "Milliarde", "Milliarden"),
    }
}

fn ordinal_de(n: u64) -> String {
    match n {
        1 => "erste".into(),
        3 => "dritte".into(),
        7 => "siebte".into(),
        8 => "achte".into(),
        0..=19 => format!("{}te", german(n)),
        _ => format!("{}ste", german(n)),
    }
}

/// Each number up to a hundred has a word of its own.
#[rustfmt::skip]
const HINDI: [&str; 100] = [
    "शून्य", "एक", "दो", "तीन", "चार", "पाँच", "छह", "सात", "आठ", "नौ", "दस", "ग्यारह", "बारह",
    "तेरह", "चौदह", "पंद्रह", "सोलह", "सत्रह", "अठारह", "उन्नीस", "बीस", "इक्कीस", "बाईस", "तेईस",
    "चौबीस", "पच्चीस", "छब्बीस", "सत्ताईस", "अट्ठाईस", "उनतीस", "तीस", "इकतीस", "बत्तीस", "तैंतीस",
    "चौंतीस", "पैंतीस", "छत्तीस", "सैंतीस", "अड़तीस", "उनतालीस", "चालीस", "इकतालीस", "बयालीस",
    "तैंतालीस", "चौवालीस", "पैंतालीस", "छियालीस", "सैंतालीस", "अड़तालीस", "उनचास", "पचास",
    "इक्यावन", "बावन", "तिरपन", "चौवन", "पचपन", "छप्पन", "सत्तावन", "अट्ठावन", "उनसठ", "साठ",
    "इकसठ", "बासठ", "तिरसठ", "चौंसठ", "पैंसठ", "छियासठ", "सड़सठ", "अड़सठ", "उनहत्तर", "सत्तर",
    "इकहत्तर", "बहत्तर", "तिहत्तर", "चौहत्तर", "पचहत्तर", "छिहत्तर", "सतहत्तर", "अठहत्तर",
    "उन्यासी", "अस्सी", "इक्यासी", "बयासी", "तिरासी", "चौरासी", "पचासी", "छियासी", "सत्तासी",
    "अट्ठासी", "नवासी", "नब्बे", "इक्यानवे", "बानवे", "तिरानवे", "चौरानवे", "पचानवे", "छियानवे",
    "सत्तानवे", "अट्ठानवे", "निन्यानवे",
];

fn hindi(n: u64) -> String {
    let over = |per: u64, name: &str| {
        let rest = if n.is_multiple_of(per) {
            String::new()
        } else {
            format!(" {}", hindi(n % per))
        };
        format!("{} {name}{rest}", hindi(n / per))
    };
    match n {
        0..=99 => HINDI[n as usize].into(),
        100..=999 => over(100, "सौ"),
        1_000..=99_999 => over(1_000, "हज़ार"),
        100_000..=9_999_999 => over(100_000, "लाख"),
        _ => over(10_000_000, "करोड़"),
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn all(language: &str, pairs: &[(&str, &str)]) {
        for (written, said) in pairs {
            assert_eq!(in_words(written, language, true, 2027), *said, "{written}");
        }
    }

    #[test]
    fn english_is_said_as_somebody_would() {
        all(
            "en",
            &[
                ("The call is on 2027-01-02.", "The call is on the second of January."),
                ("It was due 31-12-2026.", "It was due the thirty-first of December twenty twenty-six."),
                ("Due 05-03, then 2031-10-20.", "Due the fifth of March, then the twentieth of October twenty thirty-one."),
                ("From 9:30 to 15:45", "From nine thirty to three forty-five P M"),
                ("9:00–10:05, 3:30 PM, 12:00 a.m. and 00:10", "nine o'clock to ten oh five, three thirty P M, twelve A M and twelve ten A M"),
                ("It is $1,482.50.", "It is one thousand four hundred eighty-two dollars and fifty cents."),
                ("€1, £20, 3.5% and 12 km", "one euro, twenty pounds, three point five percent and twelve kilometres"),
                ("The $3 million", "The three million dollars"),
                ("They raised $2.5M, then €500k and $1.2bn.", "They raised two point five million dollars, then five hundred thousand euros and one point two billion dollars."),
                ("$1.20, $0.50, £1.01 and $5 meetings", "one dollar and twenty cents, fifty cents, one pound and one penny and five dollars meetings"),
                ("In 2026 $1,200 went to rent.", "In twenty twenty-six one thousand two hundred dollars went to rent."),
                ("It is -5 °C, and −3.5% of (-€200).", "It is minus five degrees, and minus three point five percent of (minus two hundred euros)."),
                ("1 km, 1 kg and 1%", "one kilometre, one kilo and one percent"),
                ("It takes 10-12 minutes.", "It takes ten to twelve minutes."),
                ("10-12 people, 08-10 AM and 5-10 pages", "ten to twelve people, eight to ten A M and five to ten pages"),
                ("On 10-12 at 9:30, or 11-12.", "On the tenth of December at nine thirty, or the eleventh of December."),
                ("From 2019-2021", "From twenty nineteen to twenty twenty-one"),
                ("Pages 10-12 and 3-4, at 20 km/h", "Pages ten to twelve and three to four, at twenty kilometres an hour"),
                ("At 10 AM or 3pm", "At ten A M or three P M"),
                ("You have 3 tasks, 1 mail and 120 notes.", "You have three tasks, one mail and one hundred twenty notes."),
                ("In 1999, 2005 and 2026.", "In nineteen ninety-nine, two thousand five and twenty twenty-six."),
                ("The 21st, the 2nd and the 30th", "The twenty-first, the second and the thirtieth"),
                ("Room 12B, flight LH400", "Room twelve B, flight LH four hundred"),
                ("Call +44 20 7946 0958.", "Call plus four four, two zero, seven nine four six, zero nine five eight."),
                ("Version 3.408.1", "Version three point four zero eight point one"),
                ("1,234,567 and 0.5", "one million two hundred thirty-four thousand five hundred sixty-seven and zero point five"),
                ("Sam & Ana", "Sam and Ana"),
                ("99-99 and 2027-13-45", "ninety-nine-ninety-nine and twenty twenty-seven-thirteen-forty-five"),
            ],
        );
    }

    #[test]
    fn german_is_said_as_somebody_would() {
        all(
            "de",
            &[
                (
                    "Am 2027-01-02 um 15:45 Uhr.",
                    "Am zweiten Januar um fünfzehn Uhr fünfundvierzig.",
                ),
                (
                    "Freitag, 01-03-2028",
                    "Freitag, der erste März zweitausend achtundzwanzig",
                ),
                (
                    "Es kostet 1.482,50 € oder 1 €.",
                    "Es kostet eintausend vierhundert zweiundachtzig Euro fünfzig oder ein Euro.",
                ),
                (
                    "3,5 % von 21 Stück",
                    "drei Komma fünf Prozent von einundzwanzig Stück",
                ),
                (
                    "Am 14. Oktober 1984 waren es 2.",
                    "Am vierzehnten Oktober neunzehnhundert vierundachtzig waren es zwei.",
                ),
                (
                    "Der 3. Mai, 1 Aufgabe, 101 Dinge",
                    "Der dritte Mai, eine Aufgabe, einhundert eins Dinge",
                ),
                ("2.000.000 und 1:05", "zwei Millionen und ein Uhr fünf"),
                (
                    "Am 14.10. fällig, Version 1.2.3",
                    "Am vierzehnten Oktober fällig, Version eins Punkt zwei Punkt drei",
                ),
                ("Um 1 Uhr", "Um ein Uhr"),
                ("Der 14.10. passt.", "Der vierzehnte Oktober passt."),
                (
                    "Raum 1 ist frei, Seite 1 und 2",
                    "Raum eins ist frei, Seite eins und zwei",
                ),
                (
                    "1 Nachricht, 1 neue E-Mail, 1 E-Mail, 1 neues Dokument, 1 Termin",
                    "eine Nachricht, eine neue E-Mail, eine E-Mail, ein neues Dokument, ein Termin",
                ),
                ("1 % und 1 km", "ein Prozent und ein Kilometer"),
                (
                    "Im 2. Stock, im 3. Quartal, in der 2. Woche und der 1. Platz",
                    "Im zweiten Stock, im dritten Quartal, in der zweiten Woche und der erste Platz",
                ),
                (
                    "2,5 Mio. € und 1 Mrd. $",
                    "zwei Komma fünf Millionen Euro und eine Milliarde Dollar",
                ),
                (
                    "Es dauert 10-12 Minuten bei -5 °C.",
                    "Es dauert zehn bis zwölf Minuten bei minus fünf Grad.",
                ),
            ],
        );
    }

    #[test]
    fn hindi_is_said_as_somebody_would() {
        all(
            "hi",
            &[
                (
                    "2027-01-14 को 15:45 बजे",
                    "चौदह जनवरी को दोपहर तीन बजकर पैंतालीस मिनट",
                ),
                ("सुबह 9:00 बजे", "सुबह नौ बजे"),
                (
                    "शाम 5:30 बजे या रात 9:00 बजे",
                    "शाम पाँच बजकर तीस मिनट या रात नौ बजे",
                ),
                (
                    "10-12 मिनट, -5°C और ₹5 लाख",
                    "दस से बारह मिनट, माइनस पाँच डिग्री और पाँच लाख रुपये",
                ),
                (
                    "₹1,23,482 और १२ काम",
                    "एक लाख तेईस हज़ार चार सौ बयासी रुपये और बारह काम",
                ),
                (
                    "2026 में 3.5% बढ़ा",
                    "दो हज़ार छब्बीस में तीन दशमलव पाँच प्रतिशत बढ़ा",
                ),
            ],
        );
    }

    #[test]
    fn chinese_keeps_the_numbers_its_voice_reads_itself() {
        all(
            "zh",
            &[
                ("2027-01-02的15:30开会", "1月2日的15点30分开会"),
                ("2028-10-14，9:00", "2028年10月14日，9点"),
                (
                    "账单是$1,482.50，涨了20%",
                    "账单是1482.50美元，涨了百分之20",
                ),
                (
                    "预算¥50万，共1,482个，$3万",
                    "预算50万元，共1482个，3万美元",
                ),
                ("25°C左右，12km左右，-5°C", "25度左右，12公里左右，负5度"),
                ("需要10-12分钟，10-12开会", "需要10到12分钟，12月10日开会"),
            ],
        );
    }

    #[test]
    fn a_company_gets_only_the_days_in_words_and_another_language_nothing() {
        let text = "On 02-01 at 9:30 you pay $20.";
        let said = "On the second of January at 9:30 you pay $20.";
        assert_eq!(in_words(text, "en", false, 2027), said);
        assert_eq!(in_words(text, "fr", true, 2027), text);
        // A range, a part of a word and a path stay.
        for text in [
            "A02-01",
            "x-02-01",
            "02-01-x",
            "02-30",
            "a/02-01/b",
            "2027-01-02T10",
        ] {
            assert_eq!(in_words(text, "en", false, 2027), text);
        }
    }

    #[test]
    fn the_language_is_the_texts_own() {
        for (text, own, language) in [
            ("You have three things today.", "de-DE", "en"),
            ("Du hast heute drei Termine.", "en-US", "de"),
            ("आज आपके तीन काम हैं।", "en-US", "hi"),
            ("你今天有三件事，包括 Anna 的 meeting。", "en-US", "zh"),
            ("今日は3つの予定があります。", "en-US", "ja"),
            ("Привет", "en-US", "ru"),
            ("Привіт", "uk-UA", "uk"),
            ("Was steht morgen an?", "de-DE", "de"),
            ("Anna hat in Hamburg angerufen.", "de-DE", "de"),
            (
                "Heute stehen um 15:30 drei Termine in deinem Kalender.",
                "de-DE",
                "de",
            ),
            ("I am done.", "en-US", "en"),
            ("Trois choses", "fr-FR", "fr"),
            ("Il est à la maison du roi.", "fr-FR", "fr"),
            ("OK", "zh-CN", "en"),
            ("OK", "de-DE", "de"),
            ("12", "hi-IN", "hi"),
            ("", "", ""),
        ] {
            assert_eq!(language_of(text, own), language, "{text}");
        }
    }
}
