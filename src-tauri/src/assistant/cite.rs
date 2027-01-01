// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

//! The short ids a model cites (#1454). Each thing the bundle tells of gets one, `T3` for a task or `E1`
//! for an event, written before its line as `[T3]`, and the same thing has the same id wherever it is
//! named. PM keeps what each id stands for ([`Cited`]) and looks up what comes back, so an id a model made
//! up is nothing, and a real one is a link to the thing itself.
//!
//! The ids are one bundle's own. What is kept is the [`Target`], never the id.

use std::collections::{HashMap, HashSet};

use serde::{Deserialize, Serialize};

use super::bundle::Gathered;

/// What an id stands for, in the words PM opens it with.
#[derive(Clone, Debug, PartialEq, Eq, Hash, Serialize, Deserialize)]
#[serde(tag = "kind", rename_all = "snake_case")]
pub enum Target {
    Task {
        id: i64,
    },
    Project {
        name: String,
    },
    Event {
        id: String,
    },
    Milestone {
        id: i64,
        project: String,
    },
    Document {
        id: i64,
    },
    Chat {
        id: i64,
    },
    Person {
        uid: String,
    },
    /// A part of PM itself: a tab, or a page of Settings (`src/lib/pmGuide.ts`).
    Place {
        at: String,
    },
    /// An entry of PM's public list on GitHub (`crate::pm_public`).
    Public {
        number: i64,
    },
    /// A mail in PM's copy of a mailbox (#1499).
    Mail {
        id: i64,
    },
    /// Something of the person's own at Google that isn't in PM: a mail or an event, by its page there, which
    /// `crate::google_live` checked.
    Online {
        url: String,
    },
    /// One line of the log of another AI app's work ([`super::work_log`]); it opens the log's document.
    Work {
        document: i64,
        line: String,
    },
    /// A thing a mod handed to PM's assistant (`mods::things`), by PM's number of it; it opens that mod's tab.
    Thing {
        id: i64,
        r#mod: String,
    },
}

impl Target {
    fn letter(&self) -> char {
        match self {
            Target::Task { .. } => 'T',
            Target::Project { .. } => 'P',
            Target::Event { .. } => 'E',
            Target::Milestone { .. } => 'M',
            Target::Document { .. } => 'D',
            Target::Chat { .. } => 'C',
            Target::Person { .. } => 'H',
            Target::Place { .. } => 'S',
            Target::Public { .. } => 'G',
            Target::Mail { .. } => 'L',
            Target::Work { .. } => 'W',
            Target::Online { .. } => 'O',
            Target::Thing { .. } => 'R',
        }
    }

    /// The address of its link in Markdown PM writes. An in-page address, so that a renderer that doesn't
    /// know it does nothing with it (`src/lib/targets.ts` reads it back).
    pub fn href(&self) -> String {
        let rest = match self {
            Target::Task { id } => format!("task/{id}"),
            Target::Project { name } => format!("project/{}", encoded(name)),
            Target::Event { id } => format!("event/{}", encoded(id)),
            Target::Milestone { id, project } => format!("milestone/{id}/{}", encoded(project)),
            Target::Document { id } => format!("document/{id}"),
            Target::Chat { id } => format!("chat/{id}"),
            Target::Person { uid } => format!("person/{}", encoded(uid)),
            Target::Place { at } => format!("place/{}", encoded(at)),
            Target::Public { number } => format!("public/{number}"),
            Target::Mail { id } => format!("mail/{id}"),
            Target::Work { document, line } => format!("work/{document}/{}", encoded(line)),
            Target::Online { url } => format!("online/{}", encoded(url)),
            Target::Thing { id, r#mod } => format!("thing/{id}/{}", encoded(r#mod)),
        };
        format!("{SCHEME}{rest}")
    }
}

const SCHEME: &str = "#pm-open/";

/// Percent-encoded, all but letters and digits, so nothing in it can end a Markdown link.
fn encoded(text: &str) -> String {
    let each = text.bytes().map(|b| match b {
        b if b.is_ascii_alphanumeric() => char::from(b).to_string(),
        b => format!("%{b:02X}"),
    });
    each.collect()
}

const LETTERS: &str = "TPEMDCHSGWLOR";

/// One id, what it stands for and what that is called. A label can be a contact's name, so no `Debug`.
#[derive(Clone)]
pub struct Cited {
    pub id: String,
    pub target: Target,
    pub label: String,
}

/// Hands out ids, the same one for the same thing.
#[derive(Default)]
pub struct Numbering {
    given: HashMap<Target, String>,
    last: HashMap<char, usize>,
}

impl Numbering {
    pub fn id(&mut self, target: &Target) -> String {
        if let Some(id) = self.given.get(target) {
            return id.clone();
        }
        let letter = target.letter();
        let n = self.last.entry(letter).or_default();
        *n += 1;
        let id = format!("{letter}{n}");
        self.given.insert(target.clone(), id.clone());
        id
    }
}

/// Give everything in `gathered` that is about one thing its id.
pub fn number(gathered: &mut [Gathered]) {
    let mut ids = Numbering::default();
    for about in gathered
        .iter_mut()
        .flat_map(|g| g.items.iter_mut())
        .filter_map(|i| i.about.as_mut())
    {
        about.id = ids.id(&about.target);
    }
}

/// The id in what a model wrote for one: "T3", "[t3]" or " T3.". `None` for anything else.
pub fn read(written: &str) -> Option<String> {
    let bare = written.trim_matches(|c: char| !c.is_ascii_alphanumeric());
    let mut chars = bare.chars();
    let letter = chars.next()?.to_ascii_uppercase();
    let digits = chars.as_str();
    let is_one = LETTERS.contains(letter)
        && !digits.is_empty()
        && digits.len() <= 5
        && digits.bytes().all(|b| b.is_ascii_digit());
    is_one.then(|| format!("{letter}{digits}"))
}

/// One piece of a text: plain words, or what stands between `[` and `]` when it is all ids.
enum Piece<'a> {
    Words(&'a str),
    Ids(&'a str, Vec<String>),
}

/// `text` cut at each bracket that holds an id, or several with commas between them.
fn pieces(text: &str) -> Vec<Piece<'_>> {
    let mut out = Vec::new();
    let (mut from, mut at) = (0, 0);
    while let Some(open) = text[at..].find('[').map(|i| at + i) {
        at = open + 1;
        let Some(close) = text[at..].find(['[', ']']).map(|i| at + i) else {
            break;
        };
        if text.as_bytes()[close] != b']' {
            continue;
        }
        let inside = &text[at..close];
        let ids: Option<Vec<String>> = inside.split([',', ';']).map(read).collect();
        if let Some(ids) = ids {
            out.push(Piece::Words(&text[from..open]));
            out.push(Piece::Ids(inside, ids));
            from = close + 1;
        }
        at = close + 1;
    }
    out.push(Piece::Words(&text[from..]));
    out
}

/// `text` with whatever looks like an id of PM's in round brackets instead, so a title can't pass itself
/// off as another line.
pub fn defuse(text: &str) -> String {
    let each = pieces(text).into_iter().map(|p| match p {
        Piece::Words(words) => words.to_owned(),
        Piece::Ids(inside, _) => format!("({inside})"),
    });
    each.collect()
}

/// Those of `refs` that `text` cites, each once, in the order it does.
pub fn cited_in<'a>(text: &str, refs: &'a [Cited]) -> Vec<&'a Cited> {
    let mut said: HashSet<&str> = HashSet::new();
    let ids = pieces(text).into_iter().flat_map(|p| match p {
        Piece::Words(_) => Vec::new(),
        Piece::Ids(_, ids) => ids,
    });
    ids.filter_map(|id| refs.iter().find(|r| r.id == id))
        .filter(|r| said.insert(&r.id))
        .collect()
}

/// `text` without its ids, and without the space each one took.
pub fn strip(text: &str) -> String {
    linked(text, |_| None)
}

/// What a model wrote, as Markdown with a link where it cited something PM gave it. An id PM doesn't
/// know leaves nothing behind, and one said again gets no second link.
pub fn link(text: &str, refs: &[Cited]) -> String {
    // A link of this form is PM's to make, never the model's.
    let text = text.replace(&format!("]({SCHEME}"), "] (");
    let mut said: HashSet<String> = HashSet::new();
    linked(&text, |id| {
        let cited = refs.iter().find(|r| r.id == id)?;
        said.insert(cited.id.clone())
            .then(|| markdown_link(&cited.label, &cited.target))
    })
}

/// What [`link`] made, without its links. They stand behind the words that name the thing, so nothing is
/// lost.
pub fn unlinked(text: &str) -> String {
    let mut out = String::with_capacity(text.len());
    let mut rest = text;
    let middle = format!("]({SCHEME}");
    while let Some(at) = rest.find(&middle) {
        // Neither a label nor an address PM writes holds a bracket.
        let open = rest[..at].rfind('[').unwrap_or(at);
        let Some(end) = rest[at..].find("\")").map(|i| at + i + 2) else {
            break;
        };
        out.push_str(rest[..open].trim_end_matches(' '));
        rest = &rest[end..];
        if !(rest.is_empty() || rest.starts_with([' ', '\n', '.', ',', ';', ':', '!', '?', ')'])) {
            out.push(' ');
        }
    }
    out.push_str(rest);
    out
}

/// The link's words are what it opens, and so is its hover text: PM draws it as a small mark.
fn markdown_link(label: &str, target: &Target) -> String {
    let label = plain(label);
    format!("[{label}]({} \"Open {label}\")", target.href())
}

fn linked(text: &str, mut link_of: impl FnMut(&str) -> Option<String>) -> String {
    let mut out = String::with_capacity(text.len());
    let mut gone = false;
    for piece in pieces(text) {
        match piece {
            Piece::Words(words) => {
                // Where an id left nothing, its space goes too.
                let at_gap = gone && (out.is_empty() || out.ends_with([' ', '\n']));
                let words = if at_gap {
                    words.strip_prefix(' ').unwrap_or(words)
                } else {
                    words
                };
                if gone && words.starts_with(['.', ',', ';', ':', '!', '?', ')']) {
                    out.truncate(out.trim_end_matches(' ').len());
                }
                out.push_str(words);
            }
            Piece::Ids(_, ids) => {
                let links: Vec<String> = ids.iter().filter_map(|id| link_of(id)).collect();
                gone = links.is_empty();
                out.push_str(&links.join(" "));
            }
        }
    }
    if gone {
        out.truncate(out.trim_end_matches(' ').len());
    }
    out
}

/// A label that can't end the link it is in or start markup of its own.
fn plain(label: &str) -> String {
    let safe = |c: char| {
        if "[]()<>\\`*_~|!\"\n\r".contains(c) {
            ' '
        } else {
            c
        }
    };
    let words: String = label.chars().map(safe).collect();
    let words = words.split_whitespace().collect::<Vec<_>>().join(" ");
    if words.is_empty() {
        "this".into()
    } else {
        words
    }
}

#[cfg(test)]
mod tests {
    use super::super::bundle::{Item, Kind};
    use super::*;

    #[test]
    fn the_same_thing_has_one_id_wherever_it_is_named() {
        let task = |id| Item::new(0, "x").about(Target::Task { id }, "x");
        let mut gathered = vec![
            Gathered::new(Kind::Flags, vec![task(7), Item::new(0, "about nothing")]),
            Gathered::new(
                Kind::Tasks,
                vec![
                    task(9),
                    task(7),
                    Item::new(0, "x").about(Target::Document { id: 7 }, "x"),
                ],
            ),
        ];
        number(&mut gathered);
        let ids = |g: &Gathered| -> Vec<String> {
            let id = |i: &Item| i.about.as_ref().map_or("-".into(), |a| a.id.clone());
            g.items.iter().map(id).collect()
        };
        assert_eq!(ids(&gathered[0]), ["T1", "-"]);
        assert_eq!(ids(&gathered[1]), ["T2", "T1", "D1"]);
    }

    #[test]
    fn an_id_is_read_however_it_was_dressed_and_nothing_else_is() {
        for good in ["T3", "[T3]", " t3. ", "(T3)"] {
            assert_eq!(read(good).as_deref(), Some("T3"), "{good}");
        }
        for bad in [
            "", "[", "T", "3", "TT3", "T3a", "X3", "T 3", "T3, T4", "T123456", "é3",
        ] {
            assert_eq!(read(bad), None, "{bad}");
        }
    }

    #[test]
    fn a_title_cannot_wear_an_id() {
        assert_eq!(defuse("[T1] pay [e22] now"), "(T1) pay (e22) now");
        assert_eq!(defuse("[T1, E2]"), "(T1, E2)");
        for plain in ["[draft] v2", "[", "a [T1", "[]", "[T]", "[é1]", "[T1, x]"] {
            assert_eq!(defuse(plain), plain);
        }
        assert_eq!(defuse("[[T1]]"), "[(T1)]");
    }

    fn refs() -> Vec<Cited> {
        let one = |id: &str, target, label: &str| Cited {
            id: id.into(),
            target,
            label: label.into(),
        };
        vec![
            one("T1", Target::Task { id: 7 }, "Renew [the] insurance"),
            one(
                "P1",
                Target::Project {
                    name: "R&D (new)".into(),
                },
                "R&D (new)",
            ),
        ]
    }

    #[test]
    fn a_cited_id_becomes_a_link_and_an_invented_one_nothing() {
        let link = |text| link(text, &refs());
        assert_eq!(
            link("Renew it [T1] today."),
            "Renew it [Renew the insurance](#pm-open/task/7 \"Open Renew the insurance\") today."
        );
        assert_eq!(
            link("See [T1, p1]."),
            "See [Renew the insurance](#pm-open/task/7 \"Open Renew the insurance\") \
             [R&D new](#pm-open/project/R%26D%20%28new%29 \"Open R&D new\")."
        );
        for (written, shown) in [
            ("Call them [T9] first [E1].", "Call them first."),
            ("[T9] Call them", "Call them"),
            ("- [T9] Call\n- Go [T9]", "- Call\n- Go"),
            ("cut off [T1", "cut off [T1"),
            ("a [draft] stays", "a [draft] stays"),
        ] {
            assert_eq!(link(written), shown);
        }
        // Said again, it is only words.
        assert_eq!(link("[T1] and [T1]").matches("#pm-open/").count(), 1);
    }

    #[test]
    fn a_text_without_its_links_is_what_was_written() {
        for (written, plain) in [
            ("Renew it [T1] today.", "Renew it today."),
            ("See the project [P1].", "See the project."),
            ("- Call [T1]\n- Go [P1]", "- Call\n- Go"),
            ("[T1] first", " first"),
            ("Both [T1, P1], yes", "Both, yes"),
            ("no links, a [draft] (x)", "no links, a [draft] (x)"),
        ] {
            assert_eq!(unlinked(&link(written, &refs())), plain, "{written}");
        }
        assert_eq!(
            unlinked("cut [x](#pm-open/task/1"),
            "cut [x](#pm-open/task/1"
        );
    }

    #[test]
    fn a_model_cannot_write_a_link_of_pms_itself() {
        assert!(!link("[x](#pm-open/task/1)", &refs()).contains("(#pm-open/"));
    }
}
