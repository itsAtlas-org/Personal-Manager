// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

use std::slice::from_ref;

use super::*;

const MAP: &str = "pictures/0123456789abcdef0123456789abcdef.png";
const OWN: &str = "pictures/fedcba9876543210fedcba9876543210.jpg";

fn pictures() -> Pictures {
    HashMap::from([(1, MAP.to_string())])
}

fn p(k: i64, text: &str) -> Value {
    json!({ "t": "p", "k": k, "r": [{ "x": text }] })
}

fn cell(k: i64, text: &str) -> Value {
    json!({ "k": k, "b": [p(k + 1, text)] })
}

/// A document with all that one has: looks, a footnote, a picture, a table of contents, joined paragraphs.
fn original() -> Vec<Value> {
    vec![
        json!({ "t": "p", "k": 1, "s": "title", "look": { "ff": "serif" }, "r": [{ "x": "The plan" }] }),
        json!({ "t": "keep", "k": 2, "what": "contents", "b": [p(3, "1 Where")] }),
        json!({ "t": "p", "k": 4, "in": 20, "r": [
            { "x": "We meet at ", "look": { "f": 14 } }, { "x": "noon", "b": true }, { "at": 2, "what": "note", "x": "1" },
            { "x": " by the wall.", "look": { "f": 9 } }
        ] }),
        json!({ "t": "p", "k": 5, "r": [] }),
        json!({ "t": "p", "k": 6, "r": [{ "x": "Here is " }, { "at": 1, "what": "picture", "alt": "a map", "w": 300 }] }),
        json!({ "t": "p", "k": 7, "li": { "o": false, "l": 0, "m": "•" }, "r": [{ "x": "seeds" }] }),
        json!({ "t": "p", "k": 8, "li": { "o": false, "l": 1, "m": "☐" }, "r": [{ "x": "a spade" }] }),
        json!({ "t": "table", "k": 9, "rows": [
            { "k": 10, "h": true, "c": [cell(11, "bed"), cell(13, "crop")] },
            { "k": 15, "c": [
                { "k": 16, "bg": "#eeeeee", "b": [p(17, "south"), p(18, "wall")] },
                cell(19, "beans")
            ] }
        ] }),
        p(21, "The end."),
    ]
}

fn there<'a>(blocks: &'a [Value], pictures: &'a Pictures) -> There<'a> {
    There {
        blocks,
        pictures,
        google: false,
    }
}

const TEXT: &str = "# The plan\n\nWe meet at **noon** by the wall.\n\n\
    Here is ![a map|400](pictures/0123456789abcdef0123456789abcdef.png)\n\n- seeds\n   - [ ] a spade\n\n\
    | bed | crop |\n| --- | --- |\n| south wall | beans |\n\nThe end.";

#[test]
fn an_original_as_a_text() {
    let (blocks, pictures) = (original(), pictures());
    assert_eq!(as_text(there(&blocks, &pictures)), TEXT);
    assert_eq!(
        only_here(there(&blocks, &pictures), TEXT),
        OnlyHere::default()
    );
}

/// The original after `was` became `now` here, and which of its blocks aren't what they were.
fn sent(now: &str) -> (Vec<Value>, Vec<usize>) {
    let (blocks, pictures) = (original(), pictures());
    let out = edit_there(there(&blocks, &pictures), TEXT, now);
    let other = (0..out.len())
        .filter(|&n| blocks.get(n) != Some(&out[n]))
        .collect();
    (out, other)
}

#[test]
fn nothing_written_here_changes_nothing_there() {
    assert_eq!(sent(TEXT), (original(), vec![]));
    // Other Markdown for the same words.
    assert_eq!(
        sent(&TEXT.replace("- seeds", "* seeds").replace("**", "__")),
        (original(), vec![])
    );
}

#[test]
fn a_word_written_here_changes_that_word_there() {
    let (out, other) = sent(&TEXT.replace("noon", "one").replace("wall.", "old wall."));
    assert_eq!(other, [2]);
    // The footnote, the sizes and the indent are where they were.
    assert_eq!(
        out[2],
        json!({ "t": "p", "k": 4, "in": 20, "r": [
            { "x": "We meet at ", "look": { "f": 14 } }, { "at": 2, "what": "note", "x": "1" }, { "x": "one", "b": true },
            { "x": " by the", "look": { "f": 9 } }, { "x": " old" }, { "x": " wall.", "look": { "f": 9 } }
        ] })
    );
}

#[test]
fn marks_switched_here_switch_there() {
    let (out, other) = sent(
        &TEXT
            .replace("We meet", "*We* meet")
            .replace("**noon**", "noon"),
    );
    assert_eq!(other, [2]);
    assert_eq!(
        out[2]["r"][0],
        json!({ "x": "We", "i": true, "look": { "f": 14 } })
    );
    assert_eq!(out[2]["r"][2], json!({ "x": "noon" }));
}

#[test]
fn paragraphs_come_and_go() {
    let (out, _) = sent(
        &TEXT
            .replace("- seeds\n", "- seeds\n- water\n")
            .replace("\n\nHere is", "\n\nA new one.\n\nHere is")
            .replace("\n\nThe end.", ""),
    );
    let said: Vec<(Option<i64>, String)> = out
        .iter()
        .map(|block| (block["k"].as_i64(), words(block)))
        .collect();
    assert_eq!(said[3], (Some(5), String::new()));
    assert_eq!(said[4], (None, "A new one.".into()));
    assert_eq!(said[6].0, Some(7));
    assert_eq!(said[7], (None, "water".into()));
    assert_eq!(out[7]["li"], json!({ "o": false, "l": 0 }));
    assert_eq!(said[8], (Some(8), "a spade".into()));
    assert_eq!(said.len(), 10);
}

#[test]
fn a_box_ticked_here_writes_no_letter_there() {
    let (out, _) = sent(&TEXT.replace("[ ] a spade", "[x] two spades"));
    assert_eq!(words(&out[6]), "two spades");
    let (out, _) = sent(&TEXT.replace("- seeds", "- [x] seeds"));
    assert_eq!(words(&out[5]), "☑ seeds");
}

#[test]
fn a_cell_keeps_its_paragraphs_and_a_table_its_rows() {
    let (out, other) = sent(&TEXT.replace("south wall", "south brick wall"));
    assert_eq!(other, [7]);
    let cell = &out[7]["rows"][1]["c"][0];
    assert_eq!((&cell["bg"], &cell["k"]), (&json!("#eeeeee"), &json!(16)));
    assert_eq!(cell["b"][0], p(17, "south"));
    assert_eq!(cell["b"][1], p(18, "brick wall"));

    let (out, _) = sent(&TEXT.replace(
        "| south wall | beans |",
        "| north | peas |\n| south wall | beans |",
    ));
    let rows = list(&out[7], "rows");
    assert_eq!(
        rows.iter().map(|row| row["k"].as_i64()).collect::<Vec<_>>(),
        [Some(10), None, Some(15)]
    );
    assert_eq!(rows[2], original()[7]["rows"][1]);

    let wider = TEXT
        .replace(
            "| bed | crop |\n| --- | --- |",
            "| bed | when | crop |\n| --- | --- | --- |",
        )
        .replace("| south wall | beans |", "| south wall | May | beans |");
    let (out, _) = sent(&wider);
    let row = &out[7]["rows"][1];
    let keys: Vec<Option<i64>> = list(row, "c")
        .iter()
        .map(|cell| cell["k"].as_i64())
        .collect();
    assert_eq!(
        (row["k"].as_i64(), keys),
        (Some(15), vec![Some(16), None, Some(19)])
    );
}

#[test]
fn pictures_stay_go_and_come() {
    let picture = "![a map|400](pictures/0123456789abcdef0123456789abcdef.png)";
    let (out, _) = sent(&TEXT.replace(picture, "nothing"));
    assert_eq!(words(&out[4]), "Here is nothing");
    assert!(list(&out[4], "r").iter().all(|run| run["at"].is_null()));
    // Moved into another paragraph it is the same one, and a second one stays here.
    let moved = TEXT.replace(picture, "it").replace(
        "The end.",
        &format!("The end. {picture} {picture} ![mine]({OWN})"),
    );
    let (out, _) = sent(&moved);
    let things: Vec<Value> = out
        .iter()
        .flat_map(|block| list(block, "r").to_vec())
        .filter(|run| run["at"] == 1)
        .collect();
    assert_eq!(things, [original()[4]["r"][1].clone()]);
    let (blocks, pictures) = (original(), pictures());
    assert_eq!(
        only_here(there(&blocks, &pictures), &moved),
        OnlyHere {
            pictures: 2,
            lines: 0
        }
    );
}

#[test]
fn what_pm_only_keeps_there_cant_be_changed_from_here() {
    let pictures = Pictures::new();
    let blocks = [
        json!({ "t": "keep", "k": 1, "what": "tab", "x": "First tab" }),
        p(2, "one"),
        json!({ "t": "keep", "k": 3, "b": [p(4, "a form"), p(5, "to fill in")] }),
        p(6, "two"),
    ];
    let there = there(&blocks, &pictures);
    let text = as_text(there);
    assert_eq!(text, "# First tab\n\none\n\na form\n\nto fill in\n\ntwo");
    let out = edit_there(there, &text, "one\n\na FORM\n\ntwo and three");
    assert_eq!(out[..3], blocks[..3]);
    assert_eq!(words(&out[3]), "two and three");
}

#[test]
fn a_google_doc_gets_only_what_it_can_have() {
    let (blocks, pictures) = ([p(1, "one")], Pictures::new());
    let there = There {
        google: true,
        ..there(&blocks, &pictures)
    };
    let text = "one\n\n> said\n\n---\n\n```\ncode\n```\n\n[a](other.md) [b](https://example.org)";
    let out = edit_there(there, "one", text);
    assert_eq!(
        out[1..],
        [
            json!({ "t": "p", "r": [{ "x": "said" }] }),
            json!({ "t": "p", "r": [{ "x": "code", "code": true }] }),
            json!({ "t": "p", "r": [{ "x": "a " }, { "x": "b", "href": "https://example.org" }] }),
        ]
    );
    assert_eq!(only_here(there, text).lines, 1);
}

#[test]
fn a_change_there_changes_its_paragraph_here() {
    let pictures = pictures();
    let was = original();
    let mut now = was.clone();
    now[2]["r"][3]["x"] = " by the gate.".into();
    now.insert(5, p(30, "And *this*."));
    now.remove(9);
    // The text as the person has it: with a tick, a picture of its own, and its own way of writing.
    let text = TEXT
        .replace("- seeds", "* seeds")
        .replace("[ ] a spade", "[x] a spade")
        .replace("The end.", &format!("The end.\n\n![mine]({OWN})"));
    assert_eq!(
        edit_here(there(&was, &pictures), there(&now, &pictures), &text),
        text.replace("the wall.", "the gate.")
            .replace("\n\n* seeds", "\n\nAnd \\*this\\*.\n\n* seeds")
            .replace("\n\nThe end.", "")
    );
    let mut now = was.clone();
    now[6]["r"][0]["x"] = "a fork".into();
    let out = edit_here(there(&was, &pictures), there(&now, &pictures), &text);
    assert!(out.contains("   - [x] a fork\n"), "{out}");
    assert_eq!(
        edit_here(there(&was, &pictures), there(&was, &pictures), &text),
        text
    );
}

// --- many made-up documents ----------------------------------------------------------------------

struct Dice(u64);

impl Dice {
    fn roll(&mut self, sides: u64) -> u64 {
        self.0 = self
            .0
            .wrapping_mul(6_364_136_223_846_793_005)
            .wrapping_add(1_442_695_040_888_963_407);
        (self.0 >> 33) % sides
    }
    fn pick<'a, T: ?Sized>(&mut self, of: &[&'a T]) -> &'a T {
        let n = self.roll(of.len() as u64) as usize;
        of[n]
    }
    fn words(&mut self) -> String {
        let all = [
            "garden",
            "wall",
            "a*b",
            "1.",
            "#",
            "-",
            "sun_light",
            "beans",
            "<u>",
            "the",
            "&amp;",
            "`x`",
            "water",
            "(seed)",
            "[1]",
            "späte",
            "花园",
            "two",
            "|",
            "~",
            ">",
            "never",
            "\\",
            "of",
            "it,",
            "on",
        ];
        let many = 1 + self.roll(6);
        (0..many)
            .map(|_| self.pick(&all))
            .collect::<Vec<_>>()
            .join(" ")
    }
    fn runs(&mut self, atoms: &mut i64) -> Value {
        let many = self.roll(4);
        let mut out = Vec::new();
        for _ in 0..many {
            let mut run =
                json!({ "x": format!("{}{}", self.words(), self.pick(&["", " ", " ", ". "])) });
            match self.roll(14) {
                0 | 1 => run["b"] = true.into(),
                2 => run["i"] = true.into(),
                3 => run["u"] = true.into(),
                4 => run["c"] = "#c5221f".into(),
                5 => run["href"] = "https://example.org/a_b".into(),
                6 => run["look"] = json!({ "f": 14 }),
                7 => run["h"] = "#fff176".into(),
                8 => run["s"] = true.into(),
                9 => {
                    *atoms += 1;
                    run = json!({ "at": *atoms, "what": "note", "x": "1" });
                }
                _ => {}
            }
            out.push(run);
        }
        out.into()
    }
    fn block(&mut self, k: &mut i64, atoms: &mut i64) -> Value {
        *k += 1;
        let own = *k;
        let mut out = json!({ "t": "p", "k": own, "r": self.runs(atoms) });
        match self.roll(12) {
            0 => out["s"] = "h2".into(),
            1 => out["s"] = "title".into(),
            2..=4 => {
                out["li"] = json!({ "o": self.roll(3) == 0, "l": 0, "m": "•" });
            }
            5 => out["a"] = "center".into(),
            6 => out["s"] = "quote".into(),
            7 => {
                let (rows, columns) = (1 + self.roll(3), 1 + self.roll(3));
                let rows: Vec<Value> = (0..rows)
                    .map(|_| {
                        *k += 1;
                        let row = *k;
                        let cells: Vec<Value> = (0..columns)
                            .map(|_| {
                                *k += 2;
                                json!({ "k": *k - 1, "b": [{ "t": "p", "k": *k, "r": self.runs(atoms) }] })
                            })
                            .collect();
                        json!({ "k": row, "c": cells })
                    })
                    .collect();
                out = json!({ "t": "table", "k": own, "rows": rows });
            }
            8 => out = json!({ "t": "rule", "k": own }),
            _ => {}
        }
        out
    }
    fn document(&mut self) -> Vec<Value> {
        let (mut k, mut atoms) = (0, 0);
        let many = 1 + self.roll(9);
        (0..many).map(|_| self.block(&mut k, &mut atoms)).collect()
    }
    fn edited(&mut self, was: &[Value]) -> Vec<Value> {
        let (mut k, mut atoms) = (1000, 1000);
        let mut out = was.to_vec();
        for _ in 0..1 + self.roll(3) {
            let at = self.roll(out.len() as u64 + 1) as usize;
            match self.roll(4) {
                0 => {
                    let new = self.block(&mut k, &mut atoms);
                    out.insert(at, new);
                }
                1 if at < out.len() => {
                    out.remove(at);
                }
                _ => {
                    if let Some(block) = out.get_mut(at).filter(|block| block["t"] == "p") {
                        let words = self.words();
                        if let Some(run) = many(block, "r").find(|run| run["at"].is_null()) {
                            run["x"] = format!("{} {words}", run["x"].as_str().unwrap()).into();
                        }
                    }
                }
            }
        }
        out
    }
}

fn outline(blocks: &[Value]) -> Vec<(String, String)> {
    blocks
        .iter()
        .map(|block| {
            let words = words(block)
                .split_whitespace()
                .collect::<Vec<_>>()
                .join(" ");
            (format!("{}{}", block["t"], block["s"]), words)
        })
        .collect()
}

/// The first place where the two aren't the same.
fn agree(got: &[Value], want: &[Value], about: &str) {
    let (got, want) = (outline(got), outline(want));
    for (n, (got, want)) in got.iter().zip(&want).enumerate() {
        assert_eq!(got, want, "{about}: block {n}");
    }
    assert_eq!(got.len(), want.len(), "{about}\n{got:#?}\n{want:#?}");
}

#[test]
fn both_sides_say_the_same_after_an_edit_of_either() {
    let many = if cfg!(debug_assertions) { 600 } else { 60_000 };
    std::thread::scope(|scope| {
        for part in 0..4 {
            scope.spawn(move || try_documents((part..many).step_by(4)));
        }
    });
}

fn try_documents(seeds: impl Iterator<Item = u64>) {
    let pictures = Pictures::new();
    let seen = |blocks: &[Value]| said_here(there(blocks, &pictures), &flat(blocks)).0;
    for seed in seeds {
        let mut dice = Dice(seed * 7919 + 1);
        let was = dice.document();
        let text = as_text(there(&was, &pictures));
        let read_here: Vec<Value> = read(&text).into_iter().map(|one| one.block).collect();
        let wanted = seen(&was);
        for (got, want) in read_here.iter().zip(&wanted) {
            assert!(
                same(from_ref(got), from_ref(want)),
                "seed {seed}\n{got}\n{want}\n{text}"
            );
        }
        assert_eq!(read_here.len(), wanted.len(), "seed {seed}\n{text}");

        // Changed there: here it reads as the original does.
        let now = dice.edited(&was);
        let out = edit_here(there(&was, &pictures), there(&now, &pictures), &text);
        let got: Vec<Value> = read(&out).into_iter().map(|one| one.block).collect();
        agree(
            &got,
            &seen(&now),
            &format!("there, seed {seed}\n{text}\n\n>>>\n{out}"),
        );

        // Changed here: the original says what the text does, and every note is still in it.
        let shall = as_text(there(&dice.edited(&was), &pictures));
        let out = edit_there(there(&was, &pictures), &text, &shall);
        let wanted: Vec<Value> = read(&shall).into_iter().map(|one| one.block).collect();
        agree(
            &seen(&out),
            &wanted,
            &format!("here, seed {seed}\n{text}\n\n>>>\n{shall}"),
        );
        let keys: Vec<i64> = out.iter().filter_map(|block| block["k"].as_i64()).collect();
        assert_eq!(
            keys.len(),
            keys.iter().collect::<HashSet<_>>().len(),
            "seed {seed}"
        );
        for (block, old) in out.iter().filter_map(|b| {
            Some((
                b,
                was.iter().find(|o| o["k"] == b["k"] && !b["k"].is_null())?,
            ))
        }) {
            let notes = |of: &Value| {
                list(of, "r")
                    .iter()
                    .filter(|run| !run["at"].is_null())
                    .count()
            };
            assert_eq!(notes(block), notes(old), "seed {seed}");
        }
        // What reads the same as before is what it was, to the last look.
        for block in &out {
            let old = was.iter().find(|old| old["k"] == block["k"]);
            if let Some(old) = old.filter(|_| !block["k"].is_null()) {
                let (now, then) = (here(block, &pictures), here(old, &pictures));
                let alike = now.is_none() == then.is_none()
                    && now
                        .iter()
                        .zip(&then)
                        .all(|(a, b)| same(from_ref(a), from_ref(b)));
                assert!(!alike || block == old, "seed {seed}\n{old}\n{block}");
            }
        }
    }
}
