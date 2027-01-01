// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

//! An edit of one side, carried over to the other.
//!
//! The two sides of a link hold the same document in two ways, and each holds things the other can't: a
//! Google Doc a footnote, a typeface, a comment; PM's document a tick in a box, a picture of PM's own. So
//! neither is ever made from the other. What is carried is the edit alone, from how one side was (`old`) to
//! how it is (`new`), in the other's own words (`onto`): a letter that stayed keeps all it has there, and a
//! thing only that side knows stays where it stands.
//!
//! All three are blocks of the document engine. `old` and `new` have been put in the words of `onto`'s side
//! before (`super::crossing`).

use serde_json::{json, Map, Value};

use super::markdown::joined;
use crate::connected_edit::join::{aligned, common, list, plain, MARKS};

/// A block of the answer.
#[derive(Debug, Clone)]
pub(super) struct Carried {
    pub block: Value,
    /// Which block of `onto` it is.
    pub from: Option<usize>,
    /// It isn't what it was there.
    pub changed: bool,
}

/// `onto` with what changed from `old` to `new`. `home` says which block of `onto` each of `old` is, in
/// order. A block of `onto` that `stays` says yes to is never changed and never goes.
pub(super) fn carry(
    old: &[Value],
    new: &[Value],
    onto: &[Value],
    home: &[Option<usize>],
    stays: &dyn Fn(usize) -> bool,
) -> Vec<Carried> {
    let mut out = Vec::new();
    let mut next = 0;
    let keep = |to: usize, next: &mut usize, out: &mut Vec<Carried>| {
        // What only this side has, up to there.
        while *next < to {
            out.push(Carried {
                block: onto[*next].clone(),
                from: Some(*next),
                changed: false,
            });
            *next += 1;
        }
    };
    let fresh = |at: usize, out: &mut Vec<Carried>| {
        out.push(Carried {
            block: new[at].clone(),
            from: None,
            changed: true,
        });
    };
    let mut came = 0;
    for (i, now) in aligned(old, new).into_iter().enumerate() {
        let place = home.get(i).copied().flatten().filter(|at| *at >= next);
        if let Some(place) = place {
            keep(place, &mut next, &mut out);
        }
        if let Some((j, _)) = now {
            while came < j {
                fresh(came, &mut out);
                came += 1;
            }
            came = j + 1;
        }
        let Some(place) = place else {
            // The other side never had it, or has it no more. It comes when something in it is new.
            if let Some((j, false)) = now {
                fresh(j, &mut out);
            }
            continue;
        };
        next = place + 1;
        let was = &onto[place];
        match now {
            _ if stays(place) => out.push(Carried {
                block: was.clone(),
                from: Some(place),
                changed: false,
            }),
            None => {}
            Some((_, true)) => out.push(Carried {
                block: was.clone(),
                from: Some(place),
                changed: false,
            }),
            Some((j, false)) => out.push(Carried {
                block: block(&old[i], &new[j], was),
                from: Some(place),
                changed: true,
            }),
        }
    }
    keep(onto.len(), &mut next, &mut out);
    while came < new.len() {
        fresh(came, &mut out);
        came += 1;
    }
    out
}

/// One block with what changed of it.
fn block(old: &Value, new: &Value, onto: &Value) -> Value {
    match (new["t"].as_str(), onto["t"].as_str()) {
        (Some("p"), Some("p")) => paragraph(old, new, onto),
        (Some("table"), Some("table")) => table(old, new, onto),
        (Some(a), Some(b)) if a == b => onto.clone(),
        _ => new.clone(),
    }
}

fn paragraph(old: &Value, new: &Value, onto: &Value) -> Value {
    let mut out = onto.clone();
    for name in ["s", "a"] {
        if old[name] != new[name] {
            set(&mut out, name, &new[name]);
        }
    }
    let place = |of: &Value| {
        of["li"]
            .is_object()
            .then(|| (of["li"]["o"] == true, of["li"]["l"].clone()))
    };
    if place(old) != place(new) {
        set(&mut out, "li", &new["li"]);
    }
    out["r"] = said(&line(
        &atoms(list(old, "r")),
        &atoms(list(new, "r")),
        &atoms(list(onto, "r")),
    ))
    .into();
    out
}

fn set(of: &mut Value, name: &str, value: &Value) {
    if let Some(of) = of.as_object_mut() {
        if value.is_null() {
            of.remove(name);
        } else {
            of.insert(name.into(), value.clone());
        }
    }
}

// --- letters -------------------------------------------------------------------------------------

/// One letter, or one thing in a line, with all that is said of it.
#[derive(Debug, Clone)]
struct Atom {
    letter: Option<char>,
    /// The run without its text, or the whole thing.
    about: Map<String, Value>,
}

fn atoms(runs: &[Value]) -> Vec<Atom> {
    let mut out = Vec::new();
    for run in runs {
        let Some(run) = run.as_object() else { continue };
        let text = run.get("x").and_then(Value::as_str);
        match text.filter(|_| !run.contains_key("at")) {
            Some(text) => {
                let mut about = run.clone();
                about.remove("x");
                out.extend(text.chars().map(|letter| Atom {
                    letter: Some(letter),
                    about: about.clone(),
                }));
            }
            None => out.push(Atom {
                letter: None,
                about: run.clone(),
            }),
        }
    }
    out
}

fn said(atoms: &[Atom]) -> Vec<Value> {
    let mut out: Vec<Value> = Vec::new();
    let mut last: Option<&Map<String, Value>> = None;
    for atom in atoms {
        let Some(letter) = atom.letter else {
            out.push(Value::Object(atom.about.clone()));
            last = None;
            continue;
        };
        if let Some(run) = out.last_mut().filter(|_| last == Some(&atom.about)) {
            if let Some(Value::String(text)) = run.get_mut("x") {
                text.push(letter);
                continue;
            }
        }
        let mut run = atom.about.clone();
        run.insert("x".into(), letter.to_string().into());
        out.push(Value::Object(run));
        last = Some(&atom.about);
    }
    joined(out)
}

/// The words of a line, each with where it ends. A space, a sign and a thing are words of their own, so that
/// a new word isn't pieced together from letters of an old one.
fn words(atoms: &[Atom]) -> (Vec<String>, Vec<usize>) {
    let (mut out, mut ends): (Vec<String>, Vec<usize>) = (Vec::new(), Vec::new());
    let mut within = false;
    for (n, atom) in atoms.iter().enumerate() {
        match atom.letter {
            Some(letter) if letter.is_alphanumeric() && !is_a_word_alone(letter) => {
                if let Some(word) = out.last_mut().filter(|_| within) {
                    word.push(letter);
                    if let Some(end) = ends.last_mut() {
                        *end = n + 1;
                    }
                } else {
                    out.push(letter.to_string());
                    ends.push(n + 1);
                }
                within = true;
            }
            Some(letter) => {
                out.push(letter.to_string());
                ends.push(n + 1);
                within = false;
            }
            None => {
                let what = atom.about.get("what").and_then(Value::as_str);
                let at = atom.about.get("at").and_then(Value::as_i64);
                out.push(format!("\0{} {at:?}", what.unwrap_or_default()));
                ends.push(n + 1);
                within = false;
            }
        }
    }
    (out, ends)
}

/// Whether a script writes without spaces, so that each letter counts alone.
fn is_a_word_alone(letter: char) -> bool {
    matches!(u32::from(letter), 0x0E00..=0x0EFF | 0x1000..=0x109F | 0x1780..=0x17FF
        | 0x3040..=0x30FF | 0x3400..=0x4DBF | 0x4E00..=0x9FFF | 0x2_0000..=0x3_FFFF)
}

/// For each atom of `a`, the one of `b` it is.
fn stayed(a: &[Atom], b: &[Atom]) -> Vec<Option<usize>> {
    let ((a_words, a_ends), (b_words, b_ends)) = (words(a), words(b));
    let mut pairs = Vec::new();
    common(&a_words, &b_words, 0, 0, &mut pairs);
    pairs.sort_unstable();
    let mut out = vec![None; a.len()];
    for (n, &(i, j)) in pairs.iter().enumerate() {
        // One space alone in the middle of a rewritten sentence says nothing.
        let alone = (n == 0 || pairs[n - 1] != (i.wrapping_sub(1), j.wrapping_sub(1)))
            && pairs.get(n + 1) != Some(&(i + 1, j + 1));
        if a_words[i] == " " && alone && a_words.len() > 1 {
            continue;
        }
        let from = |ends: &[usize], n: usize| if n == 0 { 0 } else { ends[n - 1] };
        let (from_a, from_b) = (from(&a_ends, i), from(&b_ends, j));
        for at in 0..a_ends[i] - from_a {
            out[from_a + at] = Some(from_b + at);
        }
    }
    out
}

/// For each atom of `onto`, the one of `old` it is. Both say the same, but for what only one side can say, so
/// between the words that are in both it goes letter by letter.
fn the_same(onto: &[Atom], old: &[Atom]) -> Vec<Option<usize>> {
    let mut out = stayed(onto, old);
    let letters = |atoms: &[Atom]| -> Vec<String> {
        let one = atoms.iter().map(|atom| match atom.letter {
            Some(letter) => letter.to_string(),
            None => words(std::slice::from_ref(atom)).0.concat(),
        });
        one.collect()
    };
    let (mut i, mut j) = (0, 0);
    for n in 0..=onto.len() {
        let to = if n == onto.len() {
            Some(old.len())
        } else {
            out[n]
        };
        let Some(to) = to else { continue };
        if i < n && j < to {
            let mut pairs = Vec::new();
            common(
                &letters(&onto[i..n]),
                &letters(&old[j..to]),
                i,
                j,
                &mut pairs,
            );
            for (a, b) in pairs {
                out[a] = Some(b);
            }
        }
        (i, j) = (n + 1, to + 1);
    }
    out
}

fn line(old: &[Atom], new: &[Atom], onto: &[Atom]) -> Vec<Atom> {
    let now = stayed(old, new);
    // Where each letter of `old` stands in `onto`.
    let mut here = vec![None; old.len()];
    for (at, was) in the_same(onto, old).into_iter().enumerate() {
        if let Some(was) = was {
            here[was] = Some(at);
        }
    }
    let space = |atom: &Atom| atom.letter.is_some_and(char::is_whitespace);
    let mut out: Vec<Atom> = Vec::new();
    let (mut next, mut came) = (0, 0);
    for i in 0..old.len() {
        if let Some(at) = here[i] {
            // What only this side knows of: a footnote, a page's end. A second space goes with its word.
            let goes = now[i].is_none() || (i > 0 && now[i - 1].is_none());
            let only_here = onto[next..at].iter();
            out.extend(only_here.filter(|atom| !goes || !space(atom)).cloned());
            next = at + 1;
        }
        let Some(j) = now[i] else { continue };
        out.extend(new[came..j].iter().cloned());
        came = j + 1;
        if let Some(at) = here[i] {
            out.push(switched(&old[i], &new[j], &onto[at]));
        }
    }
    // Spaces at the end of a paragraph, which the other side doesn't have, stay at its end.
    let rest = &onto[next..];
    let spaces = rest.iter().rev().take_while(|atom| space(atom)).count();
    let (rest, spaces) = rest.split_at(rest.len() - spaces);
    let goes = now.last().is_some_and(Option::is_none);
    out.extend(rest.iter().filter(|atom| !goes || !space(atom)).cloned());
    if came == new.len() {
        out.extend(spaces.iter().cloned());
    }
    out.extend(new[came..].iter().cloned());
    out
}

/// A letter with the marks that were switched on or off.
fn switched(old: &Atom, new: &Atom, onto: &Atom) -> Atom {
    let mut out = onto.clone();
    if out.letter.is_none() {
        return out;
    }
    let on = |atom: &Atom, name: &str| {
        let value = atom.about.get(name).cloned().unwrap_or(Value::Null);
        if value == false || value == "" {
            Value::Null
        } else {
            value
        }
    };
    for name in MARKS {
        let value = on(new, name);
        if on(old, name) == value {
            continue;
        }
        if value.is_null() {
            out.about.remove(name);
        } else {
            out.about.insert(name.into(), value);
        }
    }
    out
}

// --- tables --------------------------------------------------------------------------------------

/// For each row (or column) of `new`, the one of `old` it is. `keys` are what they say.
fn lines_of(old: &[String], new: &[String]) -> Vec<Option<usize>> {
    let mut out = vec![None; new.len()];
    let mut pairs = Vec::new();
    common(old, new, 0, 0, &mut pairs);
    pairs.sort_unstable();
    pairs.push((old.len(), new.len()));
    let (mut i, mut j) = (0, 0);
    for (to_i, to_j) in pairs {
        // Between two that stayed, the first is the first, whatever it says now.
        for (x, y) in (i..to_i).zip(j..to_j) {
            out[y] = Some(x);
        }
        if to_j < new.len() {
            out[to_j] = Some(to_i);
        }
        (i, j) = (to_i + 1, to_j + 1);
    }
    out
}

fn cells(row: &Value) -> &[Value] {
    list(row, "c")
}

fn column_keys(table: &Value, wide: usize) -> Vec<String> {
    (0..wide)
        .map(|c| {
            let column = list(table, "rows").iter().map(|row| {
                let cell = cells(row).get(c);
                cell.map_or_else(String::new, |cell| said_by(cell).to_string())
            });
            column.collect::<Vec<_>>().join("\n")
        })
        .collect()
}

fn said_by(cell: &Value) -> Value {
    list(cell, "b").iter().map(plain).collect()
}

fn table(old: &Value, new: &Value, onto: &Value) -> Value {
    let wide = |of: &Value| {
        let rows = list(of, "rows").iter();
        rows.map(|row| cells(row).len()).max().unwrap_or(0)
    };
    let (old_wide, new_wide) = (wide(old), wide(new));
    let row_keys = |of: &Value| -> Vec<String> {
        list(of, "rows")
            .iter()
            .map(|row| {
                cells(row)
                    .iter()
                    .map(said_by)
                    .collect::<Value>()
                    .to_string()
            })
            .collect()
    };
    let (old_rows, new_rows) = (list(old, "rows"), list(new, "rows"));
    let rows = if old_rows.len() == new_rows.len() && old_wide != new_wide {
        (0..new_rows.len()).map(Some).collect()
    } else {
        lines_of(&row_keys(old), &row_keys(new))
    };
    let columns: Vec<Option<usize>> = if old_wide == new_wide {
        (0..new_wide).map(Some).collect()
    } else {
        lines_of(&column_keys(old, old_wide), &column_keys(new, new_wide))
    };
    let same_columns = old_wide == new_wide;

    let mut out = onto.clone();
    let made: Vec<Value> = new_rows
        .iter()
        .zip(rows)
        .map(|(row, was)| {
            let fresh = |cell: &Value| json!({ "b": cell["b"] });
            let held = was.and_then(|was| Some((old_rows.get(was)?, list(onto, "rows").get(was)?)));
            let Some((old_row, onto_row)) = held else {
                return json!({ "c": cells(row).iter().map(fresh).collect::<Value>() });
            };
            let mut made = onto_row.clone();
            let carried = |c: usize, onto_cell: &Value| {
                let none = Value::Null;
                let (was, now) = (
                    cells(old_row).get(c).unwrap_or(&none),
                    cells(row).get(c).unwrap_or(&none),
                );
                cell(was, now, onto_cell)
            };
            made["c"] = if same_columns {
                // Joined cells make a row shorter here than it looks there.
                cells(onto_row)
                    .iter()
                    .enumerate()
                    .map(|(c, held)| carried(c, held))
                    .collect()
            } else {
                let none = Value::Null;
                cells(row)
                    .iter()
                    .zip(&columns)
                    .map(|(now, was)| {
                        match was.and_then(|was| Some((was, cells(onto_row).get(was)?))) {
                            Some((was, held)) => {
                                cell(cells(old_row).get(was).unwrap_or(&none), now, held)
                            }
                            None => fresh(now),
                        }
                    })
                    .collect()
            };
            made
        })
        .collect();
    out["rows"] = made.into();
    out
}

/// The end of a paragraph inside a cell, as a thing in its line.
const END: &str = "paragraph's end";

fn cell(old: &Value, new: &Value, onto: &Value) -> Value {
    if said_by(old) == said_by(new) {
        return onto.clone();
    }
    // A cell of PM's is one line, and the other side's can be several paragraphs, or have a table in it.
    let mut onto_line: Vec<Atom> = Vec::new();
    let held = list(onto, "b");
    for (n, inner) in held.iter().enumerate() {
        if inner["t"] == "p" {
            onto_line.extend(atoms(list(inner, "r")));
        }
        if n + 1 < held.len() || inner["t"] != "p" {
            let about = json!({ "at": n, "what": END });
            onto_line.push(Atom {
                letter: None,
                about: about.as_object().cloned().unwrap_or_default(),
            });
        }
    }
    let flat = |of: &Value| -> Vec<Atom> {
        list(of, "b")
            .iter()
            .flat_map(|inner| atoms(list(inner, "r")))
            .collect()
    };
    let carried = line(&flat(old), &flat(new), &onto_line);

    let mut blocks: Vec<Value> = Vec::new();
    let mut words: Vec<Atom> = Vec::new();
    let put = |n: Option<usize>, words: &mut Vec<Atom>, blocks: &mut Vec<Value>| {
        let paragraph = n
            .and_then(|n| held.get(n))
            .filter(|inner| inner["t"] == "p");
        let mut block = match paragraph {
            Some(inner) => inner.clone(),
            None if words.is_empty() => return,
            None => json!({ "t": "p" }),
        };
        block["r"] = said(words).into();
        words.clear();
        blocks.push(block);
    };
    for atom in carried {
        let end = atom.letter.is_none() && atom.about.get("what").is_some_and(|what| what == END);
        if !end {
            words.push(atom);
            continue;
        }
        let n = atom
            .about
            .get("at")
            .and_then(Value::as_u64)
            .and_then(|n| usize::try_from(n).ok());
        put(n, &mut words, &mut blocks);
        if let Some(other) = n
            .and_then(|n| held.get(n))
            .filter(|inner| inner["t"] != "p")
        {
            blocks.push(other.clone());
        }
    }
    put(held.len().checked_sub(1), &mut words, &mut blocks);
    if blocks.is_empty() {
        blocks.push(json!({ "t": "p", "r": [] }));
    }
    let mut out = onto.clone();
    out["b"] = blocks.into();
    out
}

#[cfg(test)]
#[path = "carry_tests.rs"]
mod tests;
