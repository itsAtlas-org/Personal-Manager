// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

//! What one side of a link says, in the words of the other, and an edit of either brought across.
//!
//! - **There** is the original as the document engine opened it: numbered blocks, with things PM only keeps.
//! - **Here** is PM's own document, a text in Markdown.
//!
//! Which block here is which there is worked out each time from what both say ([`aligned`]), so nothing has
//! to remember it.

use std::collections::{HashMap, HashSet};

use serde_json::{json, Value};

use super::carry::{carry, Carried};
use super::markdown::{self, as_said, joined, read, written, Piece, OPEN_BOX, TICKED};
use crate::connected_edit::join::{aligned, list, many, remove, same, words};

/// The pictures of the original that PM has: the number of each in the original (`at`), and its place in the
/// vault (`pictures/<name>`).
pub(crate) type Pictures = HashMap<i64, String>;

/// The original, as far as it is known here.
#[derive(Clone, Copy)]
pub(crate) struct There<'a> {
    pub blocks: &'a [Value],
    pub pictures: &'a Pictures,
    /// Google Docs has no quote, no code block, and lets nobody add a line across the page.
    pub google: bool,
}

// --- the original in PM's words ------------------------------------------------------------------

/// A block of the original. One that PM only keeps is its paragraphs, which are then `part` of it.
struct Flat {
    block: Value,
    part: Option<usize>,
}

fn flat(blocks: &[Value]) -> Vec<Flat> {
    let mut out = Vec::new();
    for (n, block) in blocks.iter().enumerate() {
        if block["t"] != "keep" {
            out.push(Flat {
                block: block.clone(),
                part: None,
            });
            continue;
        }
        let inner = list(block, "b");
        let shown = match block["what"].as_str() {
            Some("tab") => vec![json!({ "t": "p", "s": "h1", "r": [{ "x": block["x"] }] })],
            _ if inner.is_empty() || block["what"] == "contents" => vec![block.clone()],
            _ => inner.to_vec(),
        };
        out.extend(shown.into_iter().map(|block| Flat {
            block,
            part: Some(n),
        }));
    }
    out
}

/// The blocks again, with the kept ones whole.
fn whole(carried: Vec<Carried>, flat: &[Flat], blocks: &[Value]) -> Vec<Value> {
    let mut out = Vec::new();
    let mut had = HashSet::new();
    for one in carried {
        match one.from.and_then(|from| flat[from].part) {
            Some(part) => {
                if had.insert(part) {
                    out.push(blocks[part].clone());
                }
            }
            None => out.push(one.block),
        }
    }
    out
}

/// A block of the original as PM's document has it. `None` when it says nothing there.
fn here(block: &Value, pictures: &Pictures) -> Option<Value> {
    match block["t"].as_str()? {
        "p" => {
            let runs = runs_here(list(block, "r"), pictures);
            let only_a_line = list(block, "r").iter().any(|run| run["what"] == "rule")
                && runs
                    .iter()
                    .all(|run| run["x"].as_str().is_some_and(|x| x.trim().is_empty()));
            if only_a_line {
                return Some(json!({ "t": "rule" }));
            }
            let mut out = json!({ "t": "p", "r": runs });
            match block["s"].as_str() {
                Some("title") => out["s"] = "h1".into(),
                Some("subtitle") => out["s"] = "h2".into(),
                Some("caption") | None => {}
                Some(style) => out["s"] = style.into(),
            }
            if let Some(side @ ("center" | "right" | "justify")) = block["a"].as_str() {
                out["a"] = side.into();
            }
            let li = &block["li"];
            if li.is_object() {
                out["li"] = json!({ "o": li["o"] == true, "l": li["l"].as_u64().unwrap_or(0) });
                if li["m"] == "☐" {
                    if let Some(runs) = out["r"].as_array_mut() {
                        runs.insert(0, json!({ "x": OPEN_BOX }));
                    }
                }
            }
            as_said(&out)
        }
        "table" => as_said(&table_here(block, pictures)),
        "rule" => Some(json!({ "t": "rule" })),
        _ => None,
    }
}

fn runs_here(runs: &[Value], pictures: &Pictures) -> Vec<Value> {
    let mut out = Vec::new();
    for run in runs {
        if let Some(at) = run["at"].as_i64() {
            if let Some(place) = pictures.get(&at) {
                let mut picture = json!({ "at": 0, "what": place, "alt": run["alt"] });
                if let Some(wide) = run["w"].as_f64() {
                    // The original counts in points, the page in pixels.
                    picture["w"] = (wide * 4.0 / 3.0).round().into();
                }
                out.push(picture);
            } else if !matches!(
                run["what"].as_str(),
                Some("note" | "picture" | "page" | "rule")
            ) {
                // A field is the words it shows.
                if let Some(text) = run["x"].as_str().filter(|text| *text != "…") {
                    out.push(json!({ "x": text }));
                }
            }
            continue;
        }
        let mut run = run.clone();
        remove(&mut run, "look");
        if run["href"].is_string() {
            // Every link is blue and underlined.
            remove(&mut run, "u");
            remove(&mut run, "c");
        }
        if run["c"] == "#000000" {
            remove(&mut run, "c");
        }
        if run["h"] == "#ffffff" {
            remove(&mut run, "h");
        }
        out.push(run);
    }
    joined(out)
}

fn table_here(table: &Value, pictures: &Pictures) -> Value {
    let rows: Vec<Value> = list(table, "rows")
        .iter()
        .map(|row| {
            let cells = list(row, "c").iter().map(|cell| {
                let mut runs: Vec<Value> = Vec::new();
                for inner in list(cell, "b") {
                    let own = match inner["t"].as_str() {
                        Some("p") => runs_here(list(inner, "r"), pictures),
                        _ => vec![json!({ "x": words(inner) })],
                    };
                    if !runs.is_empty() && !own.is_empty() {
                        runs.push(json!({ "x": " " }));
                    }
                    runs.extend(own);
                }
                json!({ "b": [{ "t": "p", "r": joined(runs) }] })
            });
            json!({ "c": cells.collect::<Value>() })
        })
        .collect();
    json!({ "t": "table", "rows": rows })
}

/// What the original says here, and which of its blocks says each.
fn said_here(there: There<'_>, flat: &[Flat]) -> (Vec<Value>, Vec<usize>) {
    let mut blocks = Vec::new();
    let mut from = Vec::new();
    for (n, one) in flat.iter().enumerate() {
        if let Some(block) = here(&one.block, there.pictures) {
            blocks.push(block);
            from.push(n);
        }
    }
    (blocks, from)
}

/// The whole original as a text of PM's.
pub(crate) fn as_text(there: There<'_>) -> String {
    let (blocks, _) = said_here(there, &flat(there.blocks));
    let text = markdown::markdown(&blocks);
    text.trim().to_string()
}

// --- PM's document in the original's words -------------------------------------------------------

fn back(block: &Value, there: There<'_>) -> Option<Value> {
    match block["t"].as_str()? {
        "p" => {
            let mut out = block.clone();
            let code = block["s"] == "code";
            out["r"] = runs_back(list(block, "r"), there, code && there.google).into();
            if there.google && matches!(block["s"].as_str(), Some("quote" | "code")) {
                remove(&mut out, "s");
            }
            let only_pictures = !list(block, "r").is_empty() && list(&out, "r").is_empty();
            (!only_pictures).then_some(out)
        }
        "table" => {
            let mut out = block.clone();
            for row in many(&mut out, "rows") {
                for cell in many(row, "c") {
                    for inner in many(cell, "b") {
                        inner["r"] = runs_back(list(inner, "r"), there, false).into();
                    }
                }
            }
            Some(out)
        }
        "rule" => (!there.google).then(|| block.clone()),
        _ => None,
    }
}

fn runs_back(runs: &[Value], there: There<'_>, code: bool) -> Vec<Value> {
    let own = runs.iter().filter_map(|run| {
        if run["at"].is_null() {
            let mut run = run.clone();
            if code {
                run["code"] = true.into();
            }
            // Only an address the original can have.
            let address = run["href"].as_str().map(str::to_ascii_lowercase);
            if address.is_some_and(|to| {
                !["https://", "http://", "mailto:"]
                    .iter()
                    .any(|how| to.starts_with(how))
            }) {
                remove(&mut run, "href");
            }
            return Some(run);
        }
        let at = there
            .pictures
            .iter()
            .filter(|(_, place)| run["what"] == place.as_str());
        let at = at.map(|(at, _)| *at).min()?;
        Some(json!({ "at": at, "what": "picture" }))
    });
    joined(own.collect())
}

/// The original with the edit that made `was` into `now` here: what the engine is to write there.
pub(crate) fn edit_there(there: There<'_>, was: &str, now: &str) -> Vec<Value> {
    let (was, now) = (read(was), read(now));
    let back = |placed: &[markdown::Placed]| -> Vec<Value> {
        placed
            .iter()
            .filter_map(|one| back(&one.block, there))
            .collect()
    };
    // Which block there each of these is, by what the original says here.
    let flat = flat(there.blocks);
    let (said, from) = said_here(there, &flat);
    let said: Vec<Option<Value>> = said.iter().map(|block| self::back(block, there)).collect();
    let (said, from): (Vec<Value>, Vec<usize>) = said
        .into_iter()
        .zip(from)
        .filter_map(|(block, from)| Some((block?, from)))
        .unzip();
    let (old, new) = (back(&was), back(&now));
    let mut home = vec![None; old.len()];
    for (n, at) in aligned(&said, &old).into_iter().enumerate() {
        if let Some((at, _)) = at {
            home[at] = Some(from[n]);
        }
    }
    let onto: Vec<Value> = flat.iter().map(|one| one.block.clone()).collect();
    let mut carried = carry(&old, &new, &onto, &home, &|n| {
        flat[n].part.is_some() || onto[n]["t"] == "keep"
    });
    for one in &mut carried {
        if one.changed && one.block["li"]["m"] == "☐" {
            without_a_box(&mut one.block);
        }
    }
    let mut out = whole(carried, &flat, there.blocks);
    each_once(&mut out, there.blocks);
    out
}

/// A box that is a bullet there isn't also a letter.
fn without_a_box(block: &mut Value) {
    let Some(first) = many(block, "r").next() else {
        return;
    };
    let text = first["x"].as_str().unwrap_or_default();
    if let Some(rest) = text.strip_prefix(OPEN_BOX).or(text.strip_prefix(TICKED)) {
        first["x"] = rest.into();
    }
    let runs = joined(list(block, "r").to_vec());
    block["r"] = runs.into();
}

/// A picture is in the original once. A second one of it, made here, can't be put there.
fn each_once(blocks: &mut [Value], original: &[Value]) {
    fn runs(block: &mut Value, with: &mut dyn FnMut(&mut Value)) {
        with(block);
        for row in many(block, "rows") {
            for cell in many(row, "c") {
                for inner in many(cell, "b") {
                    runs(inner, with);
                }
            }
        }
    }
    let mut things: HashMap<i64, Value> = HashMap::new();
    for block in original {
        runs(&mut block.clone(), &mut |block| {
            for run in list(block, "r") {
                if let Some(at) = run["at"].as_i64() {
                    things.insert(at, run.clone());
                }
            }
        });
    }
    let mut had = HashSet::new();
    for block in blocks {
        runs(block, &mut |block| {
            let Some(own) = block.get_mut("r").and_then(Value::as_array_mut) else {
                return;
            };
            own.retain(|run| run["at"].as_i64().is_none_or(|at| had.insert(at)));
            for run in own {
                if let Some(thing) = run["at"].as_i64().and_then(|at| things.get(&at)) {
                    *run = thing.clone();
                }
            }
        });
    }
}

/// PM's document `text` with what changed in the original from `was` to `now`. `text` already has all that
/// `was` has.
pub(crate) fn edit_here(was: There<'_>, now: There<'_>, text: &str) -> String {
    let (old, _) = said_here(was, &flat(was.blocks));
    let (new, _) = said_here(now, &flat(now.blocks));
    within(&old, &new, text)
}

/// The same when all three are texts of PM's.
pub(crate) fn edit_within(was: &str, now: &str, text: &str) -> String {
    let blocks =
        |text: &str| -> Vec<Value> { read(text).into_iter().map(|one| one.block).collect() };
    within(&blocks(was), &blocks(now), text)
}

fn within(old: &[Value], new: &[Value], text: &str) -> String {
    if same(old, new) {
        return text.to_string();
    }
    let placed = read(text);
    let onto: Vec<Value> = placed.iter().map(|one| one.block.clone()).collect();
    let home: Vec<Option<usize>> = aligned(old, &onto)
        .into_iter()
        .map(|at| at.map(|(at, _)| at))
        .collect();
    let carried = carry(old, new, &onto, &home, &|_| false);
    let mut pieces = Vec::new();
    let mut shall = Vec::new();
    for one in carried {
        match one.from.filter(|_| !one.changed) {
            Some(from) => {
                shall.push(onto[from].clone());
                pieces.push(Piece::Kept(from));
            }
            None => {
                let Some(block) = as_said(&one.block) else {
                    continue;
                };
                shall.push(block.clone());
                pieces.push(Piece::New(block));
            }
        }
    }
    let out = written(text, &placed, &pieces);
    if markdown::says(&out, &shall) {
        out
    } else {
        // Something round the changed lines makes them read as something else. Then it is written anew.
        markdown::markdown(&shall)
    }
}

/// What PM's document has and the original can't be given.
#[derive(Debug, Clone, Copy, Default, PartialEq, Eq, serde::Serialize)]
pub struct OnlyHere {
    pub pictures: usize,
    /// Lines across the page.
    pub lines: usize,
}

pub(crate) fn only_here(there: There<'_>, text: &str) -> OnlyHere {
    let mut out = OnlyHere::default();
    let (said, _) = said_here(there, &flat(there.blocks));
    let rules = |blocks: &[Value]| blocks.iter().filter(|block| block["t"] == "rule").count();
    let blocks: Vec<Value> = read(text).into_iter().map(|one| one.block).collect();
    out.lines = rules(&blocks).saturating_sub(rules(&said));
    fn pictures<'a>(block: &'a Value, found: &mut Vec<&'a str>) {
        found.extend(
            list(block, "r")
                .iter()
                .filter_map(|run| run["what"].as_str()),
        );
        for row in list(block, "rows") {
            for cell in list(row, "c") {
                for inner in list(cell, "b") {
                    pictures(inner, found);
                }
            }
        }
    }
    let (mut ours, mut theirs) = (Vec::new(), Vec::new());
    blocks.iter().for_each(|block| pictures(block, &mut ours));
    said.iter().for_each(|block| pictures(block, &mut theirs));
    for one in ours {
        match theirs.iter().position(|other| *other == one) {
            Some(at) => {
                theirs.swap_remove(at);
            }
            None => out.pictures += 1,
        }
    }
    out
}

#[cfg(test)]
#[path = "crossing_tests.rs"]
mod tests;
