// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

//! Which of PM's help fits a question about PM, by its words and with no model.
//!
//! [`super::question`] reads a question for what to look up among the person's own things, and there "task",
//! "mail" or "document" says which kind and not which one. About PM itself such a word is the whole question
//! ("how do I add a task?"), so this reads the line for itself. A word counts for more the fewer parts have it,
//! and for more in a part's name, or among the words people ask for it with, than in its text.
//!
//! A request holds few parts, and what isn't among them the assistant says PM can't do. To try questions against
//! the real help: `write_the_requests_for_a_trial` in `about_pm_tests.rs`.

use std::collections::HashSet;

use super::about_pm::Part;
use super::question::stem;
use crate::lang::{self, fold, is_unspaced, words as split};

const IN_NAME: f64 = 3.0;
const IN_WORDS: f64 = 2.0;
const IN_TEXT: f64 = 0.5;
/// What a word counts that only begins the same: "connect" and "connected".
const ALIKE: f64 = 0.6;
const ALIKE_FROM: usize = 4;
const ALIKE_ENDING: usize = 3;
/// Of a part's score this much is its own, and the rest goes by how many of the question's words it has.
const ANYHOW: f64 = 0.4;

/// Words that are in a question whatever it is about, in the languages PM's own texts are in. Chinese has no
/// spaces to find them by.
const EMPTY: &str = "a an and are as at be been being but by can could do does did done for from had has have \
having he her his how i if in into is isn it its just like may me might my of on or our s she should so some t \
than that the their them then there these they this those to us was we were what when where which who whom \
whose why will with would you your yours don doesn didn won let lets please pm app want need know tell here get \
got make makes use using any all also about instead \
der die das den dem des ein eine einen einem einer und oder ich du er sie es wir ihr mein meine meinen meinem \
meiner dein deine ist sind war kann kannst können soll will wie was wo wann warum wer welche welcher welches mit \
von zu zum zur im in an auf für aus bei nicht kein keine gibt man mir mich dir dich sich \
मैं मेरा मेरी मेरे में का की के को से है हैं क्या कैसे कहाँ और या यह वह पर हो करें करूँ सकता सकते";

/// The words of `text`, each once, without a plural. A run of Chinese is taken two characters at a time.
fn words(text: &str) -> HashSet<String> {
    let mut all = HashSet::new();
    for word in split(&fold(text)) {
        if word.chars().any(is_unspaced) {
            let chars: Vec<char> = word.chars().collect();
            all.extend(chars.windows(2).map(|two| two.iter().collect::<String>()));
        } else {
            all.insert(stem(word).to_owned());
        }
    }
    all
}

/// What `asked` is about: its words as typed, and in English those PM knows in another language.
fn looked_for(asked: &str) -> Vec<String> {
    let empty: HashSet<String> = EMPTY
        .split_whitespace()
        .map(|w| stem(&fold(w)).to_owned())
        .collect();
    let typed = fold(asked);
    let mut all = words(&typed);
    all.extend(words(&lang::in_english(&typed)));
    all.retain(|word| word.chars().count() > 1 && !empty.contains(word));
    let mut all: Vec<String> = all.into_iter().collect();
    // So that equal scores come out the same each time.
    all.sort_unstable();
    all
}

/// How well `word` is among `words`.
fn among(word: &str, words: &HashSet<String>) -> f64 {
    if words.contains(word) {
        return 1.0;
    }
    let long = word.chars().count();
    let alike = |other: &String| {
        let others = other.chars().count();
        let (short, whole) = if long < others {
            (word, other.as_str())
        } else {
            (other.as_str(), word)
        };
        long.min(others) >= ALIKE_FROM
            && long.abs_diff(others) <= ALIKE_ENDING
            && whole.starts_with(short)
    };
    if words.iter().any(alike) {
        ALIKE
    } else {
        0.0
    }
}

/// How well each of `parts` fits what was `asked`: 0 where none of its words is in it.
pub(super) fn scores(asked: &str, parts: &[Part]) -> Vec<f64> {
    let read: Vec<[HashSet<String>; 3]> = parts
        .iter()
        .map(|p| [words(&p.name), words(&p.words), words(&p.text)])
        .collect();
    let looked_for = looked_for(asked);
    let mut scores = vec![0.0; parts.len()];
    let mut has = vec![0_u32; parts.len()];
    for word in &looked_for {
        let fits: Vec<f64> = read
            .iter()
            .map(|[name, asked_with, text]| {
                let named = match among(word, name) {
                    0.0 => IN_WORDS * among(word, asked_with),
                    fits => IN_NAME * fits,
                };
                named + IN_TEXT * among(word, text)
            })
            .collect();
        let found = fits.iter().filter(|f| **f > 0.0).count();
        if found == 0 {
            continue;
        }
        let worth = (1.0 + parts.len() as f64 / found as f64).ln();
        for (i, fit) in fits.iter().enumerate().filter(|(_, fit)| **fit > 0.0) {
            scores[i] += worth * fit;
            has[i] += 1;
        }
    }
    for (score, has) in scores.iter_mut().zip(has) {
        *score *= ANYHOW + (1.0 - ANYHOW) * f64::from(has) / looked_for.len().max(1) as f64;
    }
    scores
}

#[cfg(test)]
mod tests {
    use super::*;

    fn part(name: &str, words: &str, text: &str) -> Part {
        Part {
            name: name.into(),
            text: text.into(),
            words: words.into(),
            place: None,
            way: None,
        }
    }

    fn best(asked: &str) -> String {
        let parts = [
            part("New task", "to-do create add", "Give it a name and a day."),
            part(
                "Calendar editing",
                "",
                "Lets PM change events in Google Calendar.",
            ),
            part("Devices", "phone mobile", "Link another computer."),
            part("Encrypted backup", "back up", "Saves everything in PM."),
            part("日历编辑", "更改 活动", "让 PM 更改活动。"),
        ];
        let scores = scores(asked, &parts);
        let best = (0..parts.len()).max_by(|a, b| scores[*a].total_cmp(&scores[*b]));
        let best = best.filter(|i| scores[*i] > 0.0);
        best.map_or_else(String::new, |i| parts[i].name.clone())
    }

    #[test]
    fn a_question_finds_the_help_for_it() {
        for (asked, wanted) in [
            // "Task" and "calendar" say nothing among somebody's own things, and everything here.
            ("how do I add a task?", "New task"),
            ("can I edit events in my calendar", "Calendar editing"),
            ("does it work with my phone", "Devices"),
            ("where are the backups", "Encrypted backup"),
            ("how do I back up everything", "Encrypted backup"),
            ("怎么编辑日历", "日历编辑"),
            ("what can you do for me?", ""),
        ] {
            assert_eq!(best(asked), wanted, "{asked}");
        }
    }
}
