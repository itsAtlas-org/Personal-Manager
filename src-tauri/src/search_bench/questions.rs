// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

//! The made-up files of one language and the questions about them, from `tests/search-bench/<language>.json`.
//!
//! Every kind of paper (a lease, a quote, a manual) has twelve that are alike but for the name and the
//! values, which is what makes a search hard: eight are files of their own, and four stand in two long
//! folders. Every other file is a connected one. No number is drawn at random, so a run can be compared
//! with the one before.

use serde::Deserialize;
use sha2::{Digest, Sha256};

pub(super) const LANGUAGES: [&str; 4] = ["en", "de", "hi", "zh"];

/// How many of a kind's papers are a file of their own. The others are in the two long folders.
const FILES: usize = 8;
/// Kinds of paper that also have a first version, which a newer one replaced, and for how many of them.
const WITH_OLD: [&str; 2] = ["insurance", "quote"];
const OLD: usize = 4;
/// The section only the first version has.
const ONLY_IN_OLD: usize = 4;
/// How many questions are asked about each article.
const PER_ARTICLE: usize = 2;

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct Texts {
    language: String,
    filler: Vec<String>,
    binder: String,
    old_version: String,
    reference: String,
    ask_reference: Vec<String>,
    ask_nothing: Vec<String>,
    kinds: Vec<Kind>,
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct Kind {
    kind: String,
    title: String,
    names: Vec<String>,
    nobody: Vec<String>,
    compare: Compare,
    sections: Vec<Section>,
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct Compare {
    section: usize,
    ask: String,
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct Section {
    heading: String,
    fact: String,
    values: Vec<String>,
    ask: String,
    other_words: String,
    goes_on: String,
    beside: Vec<String>,
}

pub(super) struct File {
    pub(super) title: String,
    pub(super) text: String,
    pub(super) connected: bool,
    /// The file that replaced this one.
    pub(super) replaced_by: Option<usize>,
}

/// A passage that answers: the file it is in, and what it has to say.
#[derive(Clone)]
pub(super) struct Needed {
    pub(super) file: usize,
    pub(super) words: String,
}

pub(super) struct Question {
    pub(super) kind: &'static str,
    pub(super) before: Option<String>,
    pub(super) text: String,
    /// All of them are needed. None for a question no file answers.
    pub(super) needs: Vec<Needed>,
    /// The file whose replaced version says the same with other values.
    pub(super) old: Option<Needed>,
}

pub(super) struct Bench {
    pub(super) files: Vec<File>,
    pub(super) questions: Vec<Question>,
}

/// A number that stays the same from run to run.
fn number(of: &str, below: usize) -> usize {
    let digest = Sha256::digest(of.as_bytes());
    let bytes: [u8; 8] = digest[..8].try_into().expect("eight of 32 bytes");
    usize::try_from(u64::from_le_bytes(bytes) % below as u64).expect("below a usize")
}

fn named(template: &str, name: &str) -> String {
    template.replace("{n}", name)
}

impl Section {
    fn fact(&self, name: &str, at: usize) -> String {
        named(&self.fact, name).replace("{v}", &self.values[at % self.values.len()])
    }
}

impl Texts {
    fn of(language: &str) -> Self {
        let file = format!("../tests/search-bench/{language}.json");
        let file = std::path::Path::new(env!("CARGO_MANIFEST_DIR")).join(file);
        let texts: Self = serde_json::from_slice(&std::fs::read(file).unwrap()).unwrap();
        assert_eq!(texts.language, language);
        texts
    }

    fn filler(&self, key: &str, many: usize) -> String {
        let from = number(key, self.filler.len());
        let lines = (0..many).map(|i| self.filler[(from + i * 5) % self.filler.len()].as_str());
        lines.collect::<Vec<_>>().join(" ")
    }

    /// Two letters and five digits, which no other paper has.
    fn code(kind: &Kind, at: usize) -> String {
        let key = format!("{}{at}", kind.kind);
        let letter = |salt: &str| {
            let at = number(&format!("{key}{salt}"), 20);
            char::from(b"BCDFGHJKLMNPQRSTVWXZ"[at])
        };
        let digits = 10_000 + number(&key, 90_000);
        format!("{}{}-{digits}", letter("a"), letter("b"))
    }

    /// One paper, its values those of `value`, with headings `deeper` than usual. A first version has
    /// another paper's values, and a reference of its own.
    fn paper(
        &self,
        kind: &Kind,
        at: usize,
        value: usize,
        sections: std::ops::Range<usize>,
        deeper: &str,
    ) -> String {
        let name = &kind.names[at];
        let title = named(&kind.title, name);
        let code = Self::code(kind, if value == at { at } else { 100 + at });
        let reference = self.reference.replace("{c}", &code);
        let opening = self.filler(&title, 3);
        let mut text = format!("{deeper}# {title}\n\n{reference}\n\n{opening}\n");
        for section in &kind.sections[sections] {
            let key = format!("{title}{}", section.heading);
            text += &format!(
                "\n{deeper}## {}\n\n{} {} {}\n\n{} {}\n",
                section.heading,
                section.beside[0],
                section.fact(name, value),
                section.beside[1],
                self.filler(&key, 2),
                self.filler(&format!("{key}2"), 1),
            );
        }
        text
    }
}

impl Bench {
    pub(super) fn of(language: &str) -> Self {
        let texts = Texts::of(language);
        let mut bench = Self {
            files: Vec::new(),
            questions: Vec::new(),
        };
        let places = bench.add_papers(&texts);
        bench.ask(&texts, &places);
        bench
    }

    fn file(&mut self, title: String, text: String, connected: bool) -> usize {
        self.files.push(File {
            title,
            text,
            connected,
            replaced_by: None,
        });
        self.files.len() - 1
    }

    /// Writes the papers, and says in which file each paper of each kind is.
    fn add_papers(&mut self, texts: &Texts) -> Vec<Vec<usize>> {
        let mut places = Vec::new();
        let mut folders = [String::new(), String::new()];
        for (k, kind) in texts.kinds.iter().enumerate() {
            let replaced = WITH_OLD.contains(&kind.kind.as_str());
            let mut of_kind = Vec::new();
            for at in 0..FILES {
                let title = named(&kind.title, &kind.names[at]);
                let connected = (k + at) % 2 == 1;
                let old = replaced && at < OLD;
                let sections = 0..if old {
                    ONLY_IN_OLD
                } else {
                    kind.sections.len()
                };
                let text = texts.paper(kind, at, at, sections, "");
                let file = self.file(title.clone(), text, connected);
                of_kind.push(file);
                if old {
                    let title = texts.old_version.replace("{t}", &title);
                    let text = texts.paper(kind, at, at + 5, 0..kind.sections.len(), "");
                    let first = self.file(title, text, connected);
                    self.files[first].replaced_by = Some(file);
                }
            }
            for at in FILES..kind.names.len() {
                let folder = &mut folders[at % 2];
                *folder += &texts.paper(kind, at, at, 0..kind.sections.len(), "#");
                *folder += "\n";
            }
            places.push(of_kind);
        }
        for (n, text) in folders.into_iter().enumerate() {
            let title = format!("{} {}", texts.binder, n + 1);
            let folder = self.file(title.clone(), format!("# {title}\n\n{text}"), n == 1);
            for (kind, places) in texts.kinds.iter().zip(&mut places) {
                // In two steps, because the papers go to the folders in turns.
                places.resize(kind.names.len(), folder);
                for at in (FILES..kind.names.len()).filter(|at| at % 2 == n) {
                    places[at] = folder;
                }
            }
        }
        places
    }

    fn ask(&mut self, texts: &Texts, places: &[Vec<usize>]) {
        for (k, kind) in texts.kinds.iter().enumerate() {
            let replaced = WITH_OLD.contains(&kind.kind.as_str());
            let has_old = |at: usize| replaced && at < OLD;
            let needed = |section: usize, at: usize| Needed {
                file: places[k][at],
                words: kind.sections[section].fact(&kind.names[at], at),
            };
            let mut add = |what, before: Option<String>, text, needs| {
                self.questions.push(Question {
                    kind: what,
                    before,
                    text,
                    needs,
                    old: None,
                });
            };
            // A paper this section is still in.
            let pick = |section: usize, from: usize| {
                let at = from % FILES;
                match has_old(at) && section >= ONLY_IN_OLD {
                    true => at + OLD,
                    false => at,
                }
            };
            for (s, section) in kind.sections.iter().enumerate() {
                let at = pick(s, k + s * 3);
                let ask = named(&section.ask, &kind.names[at]);
                add("same words", None, ask, vec![needed(s, at)]);
                let at = pick(s, k + s * 3 + 4);
                let ask = named(&section.other_words, &kind.names[at]);
                add("other words", None, ask, vec![needed(s, at)]);
            }
            for s in [0, 2, 4] {
                let (section, at) = (&kind.sections[s], FILES + (k + s / 2) % 4);
                let ask = if s == 2 {
                    &section.other_words
                } else {
                    &section.ask
                };
                let ask = named(ask, &kind.names[at]);
                add("in a long file", None, ask, vec![needed(s, at)]);
            }
            for s in [0, 1] {
                let at = pick(0, k * 3 + s * 2 + 5);
                let (first, second) = (&kind.sections[s], &kind.sections[s + 2]);
                let first = named(&first.ask, &kind.names[at]);
                let ask = format!("{first} {}", second.goes_on);
                let needs = vec![needed(s, at), needed(s + 2, at)];
                add("two parts", None, ask, needs);
                add(
                    "goes on",
                    Some(first),
                    second.goes_on.clone(),
                    vec![needed(s + 2, at)],
                );

                let (a, b) = (at, (at + 3) % FILES);
                let ask = kind.compare.ask.replace("{a}", &kind.names[a]);
                let ask = ask.replace("{b}", &kind.names[b]);
                let s = kind.compare.section;
                add("two files", None, ask, vec![needed(s, a), needed(s, b)]);
            }
            for (n, at) in [(k * 5 + 1) % FILES, FILES + k % 4].into_iter().enumerate() {
                let code = Texts::code(kind, at);
                let ask = texts.ask_reference[n].replace("{c}", &code);
                let file = places[k][at];
                add("a code", None, ask, vec![Needed { file, words: code }]);
            }
            for (n, name) in kind.nobody.iter().enumerate() {
                let section = &kind.sections[(k + n * 2) % kind.sections.len()];
                add("no answer", None, named(&section.ask, name), Vec::new());
            }
            if !replaced {
                continue;
            }
            for at in 0..OLD {
                let (name, file) = (&kind.names[at], places[k][at] + 1);
                let old = |s: usize| Needed {
                    file,
                    words: kind.sections[s].fact(name, at + 5),
                };
                for (s, section) in kind.sections[..ONLY_IN_OLD].iter().enumerate() {
                    let ask = if s % 2 == 0 {
                        &section.ask
                    } else {
                        &section.other_words
                    };
                    self.questions.push(Question {
                        kind: "two versions",
                        before: None,
                        text: named(ask, name),
                        needs: vec![needed(s, at)],
                        old: Some(old(s)),
                    });
                }
                self.questions.push(Question {
                    kind: "only in the old version",
                    before: None,
                    text: named(&kind.sections[ONLY_IN_OLD].ask, name),
                    needs: vec![old(ONLY_IN_OLD)],
                    old: None,
                });
            }
        }
        for ask in &texts.ask_nothing {
            self.questions.push(Question {
                kind: "no answer",
                before: None,
                text: ask.clone(),
                needs: Vec::new(),
                old: None,
            });
        }
    }

    /// Adds the articles of XQuAD in the same language (CC BY-SA 4.0), which people wrote and asked about.
    /// They are not in this repository: `scripts/search-bench.mjs` downloads them.
    pub(super) fn add_articles(&mut self, squad: &serde_json::Value) {
        for (n, article) in squad["data"].as_array().unwrap().iter().enumerate() {
            let title = article["title"].as_str().unwrap().replace('_', " ");
            let paragraphs = article["paragraphs"].as_array().unwrap();
            let text = |p: &serde_json::Value| p["context"].as_str().unwrap().trim().to_owned();
            let whole = paragraphs.iter().map(text).collect::<Vec<_>>().join("\n\n");
            let file = self.file(title.clone(), format!("# {title}\n\n{whole}"), n % 2 == 1);
            for i in 0..PER_ARTICLE {
                let paragraph = &paragraphs[(n + i * 2) % paragraphs.len()];
                let asked = paragraph["qas"].as_array().unwrap();
                let asked = &asked[number(&format!("{title}{i}"), asked.len())];
                let (answer, context) = (&asked["answers"][0], text(paragraph));
                let start = usize::try_from(answer["answer_start"].as_u64().unwrap()).unwrap();
                let long = answer["text"].as_str().unwrap().chars().count();
                // With a little of what is around it, because a short answer stands in other places too.
                let from = start.saturating_sub(15);
                let words = context.chars().skip(from).take(start - from + long + 10);
                self.questions.push(Question {
                    kind: "articles",
                    before: None,
                    text: asked["question"].as_str().unwrap().trim().to_owned(),
                    needs: vec![Needed {
                        file,
                        words: words.collect(),
                    }],
                    old: None,
                });
            }
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    /// A question whose answer isn't there would count against the search for ever.
    #[test]
    fn every_question_has_its_answer_in_the_file_it_names_and_nowhere_else() {
        let mut shapes = Vec::new();
        for language in LANGUAGES {
            let bench = Bench::of(language);
            let holding = |words: &str| -> Vec<usize> {
                let files = bench.files.iter().enumerate();
                let with = files.filter(|(_, f)| f.text.contains(words));
                with.map(|(at, _)| at).collect()
            };
            for question in &bench.questions {
                for needed in question.needs.iter().chain(&question.old) {
                    assert_eq!(
                        holding(&needed.words),
                        [needed.file],
                        "{language}: {} ({})",
                        question.text,
                        needed.words,
                    );
                }
                assert!(!question.text.contains('{'), "{}", question.text);
            }
            let kinds: Vec<_> = bench.questions.iter().map(|q| q.kind).collect();
            shapes.push((bench.files.len(), kinds));
        }
        assert!(
            shapes.windows(2).all(|two| two[0] == two[1]),
            "the languages ask the same, so that they can be compared"
        );
    }
}
