// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

//! A page as the editor sent it, for reading: with the looks and the pictures it doesn't send back, and as
//! Markdown, for a document of PM's own.

use std::collections::HashMap;
use std::fmt::Write;

use serde_json::{json, Value};

use super::join::{list, many, remove};

/// The blocks of an edit (`now`) with what the document it was made on (`base`) knows of each: how it looks,
/// and what a kept thing is.
pub(crate) fn dressed(base: &[Value], now: &[Value]) -> Vec<Value> {
    let mut known = Known::default();
    for block in base {
        known.learn(block);
    }
    let mut out = now.to_vec();
    for block in &mut out {
        known.dress(block);
    }
    out
}

#[derive(Default)]
struct Known<'a> {
    blocks: HashMap<i64, &'a Value>,
    kept: HashMap<i64, &'a Value>,
}

impl<'a> Known<'a> {
    fn learn(&mut self, block: &'a Value) {
        if let Some(k) = block["k"].as_i64() {
            self.blocks.insert(k, block);
        }
        for run in list(block, "r") {
            if let Some(at) = run["at"].as_i64() {
                self.kept.insert(at, run);
            }
        }
        for row in list(block, "rows") {
            for cell in list(row, "c") {
                if let Some(k) = cell["k"].as_i64() {
                    self.blocks.insert(k, cell);
                }
                for inner in list(cell, "b") {
                    self.learn(inner);
                }
            }
        }
    }

    fn dress(&self, block: &mut Value) {
        const OWN: [&str; 7] = ["k", "t", "s", "a", "li", "r", "rows"];
        let was = block["k"].as_i64().and_then(|k| self.blocks.get(&k));
        if let (Some(was), Some(own)) = (was.and_then(|was| was.as_object()), block.as_object_mut())
        {
            for (name, value) in was {
                if !OWN.contains(&name.as_str()) && name != "b" {
                    own.entry(name).or_insert_with(|| value.clone());
                }
            }
            // The editor doesn't say what a list's marks are, and nothing of what it can't edit.
            match own.get_mut("li") {
                Some(li) if li["m"].is_null() => {
                    let same = was.get("li").filter(|was| was["o"] == li["o"]);
                    li["m"] = same.map_or_else(|| mark_of(li), |was| was["m"].clone());
                }
                _ => {}
            }
            if matches!(was.get("t").and_then(Value::as_str), Some("keep" | "rule")) {
                *block = Value::Object(was.clone());
                return;
            }
        } else if block["li"].is_object() && block["li"]["m"].is_null() {
            block["li"]["m"] = mark_of(&block["li"]);
        }
        for run in many(block, "r") {
            if let Some(was) = run["at"].as_i64().and_then(|at| self.kept.get(&at)) {
                *run = (*was).clone();
            }
        }
        for row in many(block, "rows") {
            for cell in many(row, "c") {
                self.dress(cell);
                for inner in many(cell, "b") {
                    self.dress(inner);
                }
            }
        }
    }
}

fn mark_of(li: &Value) -> Value {
    if li["o"] == true { "1." } else { "•" }.into()
}

/// The blocks as the reader draws them (`pm_view`): what the editor only shows, and can't switch, is a look
/// like any other there.
pub(crate) fn for_reading(blocks: &[Value]) -> Vec<Value> {
    fn flat(block: &mut Value) {
        let look = block["look"].clone();
        remove(block, "look");
        for run in many(block, "r") {
            let own = run["look"].clone();
            remove(run, "look");
            for look in [&own, &look] {
                for (name, value) in look.as_object().into_iter().flatten() {
                    if value != "none" && run[name].is_null() {
                        run[name] = value.clone();
                    }
                }
            }
        }
        for row in many(block, "rows") {
            for cell in many(row, "c") {
                many(cell, "b").for_each(flat);
            }
        }
    }
    let mut out = blocks.to_vec();
    out.iter_mut().for_each(flat);
    out
}

/// A page to read, from the engine's answer for the editor.
pub(crate) fn page_to_read(page: &Value, blocks: &[Value]) -> Value {
    let or_none = |name: &str| match &page[name] {
        Value::Null => json!([]),
        held => held.clone(),
    };
    json!({
        "kind": "flow",
        "blocks": for_reading(blocks),
        "pictures": or_none("pictures"),
        "notes": or_none("notes"),
    })
}

// --- as Markdown ---------------------------------------------------------------------------------

/// The blocks as Markdown, with the tags of the document editor for what Markdown has no marks for
/// (`src/lib/markdownTags.ts`). A picture stays as its name.
pub(crate) fn markdown(blocks: &[Value]) -> String {
    let mut out = String::new();
    let mut in_list = false;
    for block in blocks {
        let listed = block["li"].is_object() && !heading(block);
        let text = match block["t"].as_str() {
            Some("p") => paragraph(block),
            Some("table") => table(block),
            Some("rule") => "---".into(),
            _ => markdown(list(block, "b")),
        };
        if text.trim().is_empty() {
            in_list = false;
            continue;
        }
        if !out.is_empty() {
            out.push_str(if listed && in_list { "\n" } else { "\n\n" });
        }
        out.push_str(&text);
        in_list = listed;
    }
    out
}

fn heading(block: &Value) -> bool {
    matches!(block["s"].as_str(), Some(s) if s.len() == 2 && s.starts_with('h'))
}

fn paragraph(block: &Value) -> String {
    let style = block["s"].as_str().unwrap_or_default();
    if style == "code" {
        let text: String = list(block, "r")
            .iter()
            .filter_map(|r| r["x"].as_str())
            .collect();
        return format!("```\n{text}\n```");
    }
    let text = line(block);
    if text.trim().is_empty() {
        return String::new();
    }
    let level = match style {
        "title" => 1,
        "subtitle" => 2,
        _ if heading(block) => style[1..].parse().unwrap_or(1),
        _ => 0,
    };
    if level > 0 {
        // A heading is one line.
        return format!("{} {}", "#".repeat(level), text.replace("\\\n", " "));
    }
    if block["li"].is_object() {
        let deep = usize::try_from(block["li"]["l"].as_u64().unwrap_or(0).min(8)).unwrap_or(0);
        let (mark, wide) = if block["li"]["o"] == true {
            ("1. ", 3)
        } else {
            ("- ", 2)
        };
        let inside = " ".repeat(deep * 3 + wide);
        let text = text.replace('\n', &format!("\n{inside}"));
        return format!("{}{mark}{text}", " ".repeat(deep * 3));
    }
    if style == "quote" {
        return format!("> {}", text.replace('\n', "\n> "));
    }
    text
}

/// The words of a paragraph with their marks.
fn line(block: &Value) -> String {
    let mut out = String::new();
    for run in list(block, "r") {
        let Some(text) = run["x"].as_str().filter(|_| run["at"].is_null()) else {
            let named = run["alt"].as_str().or(run["x"].as_str());
            if let Some(named) = named.filter(|named| !named.trim().is_empty()) {
                out.push_str(&escaped(named));
            }
            continue;
        };
        // Marks hold on to words, not to the spaces round them.
        let words = text.trim();
        if words.is_empty() {
            out.push_str(text);
            continue;
        }
        let at = text.len() - text.trim_start().len();
        out.push_str(&text[..at]);
        let on = |name: &str| run[name] == true;
        let mut inner = if on("code") {
            format!("`{}`", words.replace('`', "'"))
        } else {
            escaped(words).replace('\n', "\\\n")
        };
        for (is, with) in [(on("s"), "~~"), (on("i"), "*"), (on("b"), "**")] {
            if is {
                inner = format!("{with}{inner}{with}");
            }
        }
        if on("u") && !run["href"].is_string() {
            inner = format!("<u>{inner}</u>");
        }
        if let Some(tag @ ("sup" | "sub")) = run["v"].as_str() {
            inner = format!("<{tag}>{inner}</{tag}>");
        }
        if let Some(colour) = colour(&run["c"]).filter(|_| !run["href"].is_string()) {
            inner = format!(r#"<span style="color:{colour}">{inner}</span>"#);
        }
        if let Some(colour) = colour(&run["h"]) {
            inner = format!(r#"<mark style="background-color:{colour}">{inner}</mark>"#);
        }
        if let Some(href) = run["href"].as_str() {
            let href = href.replace(['<', '>', '\n'], "");
            inner = format!("[{inner}](<{href}>)");
        }
        out.push_str(&inner);
        out.push_str(&text[at + words.len()..]);
    }
    out
}

fn colour(value: &Value) -> Option<&str> {
    value.as_str().filter(|c| {
        c.len() == 7 && c.starts_with('#') && c[1..].chars().all(|c| c.is_ascii_hexdigit())
    })
}

fn table(block: &Value) -> String {
    let rows: Vec<Vec<String>> = list(block, "rows")
        .iter()
        .map(|row| {
            let cells = list(row, "c").iter();
            cells
                .map(|cell| {
                    let paragraphs = list(cell, "b").iter().map(|b| match b["t"].as_str() {
                        Some("p") => line(b).replace("\\\n", " "),
                        _ => escaped(&super::join::words(b)).replace('\n', " "),
                    });
                    let words: Vec<String> = paragraphs.filter(|p| !p.trim().is_empty()).collect();
                    words.join(" ").replace('|', "\\|")
                })
                .collect()
        })
        .collect();
    let wide = rows.iter().map(Vec::len).max().unwrap_or(0);
    let mut out = String::new();
    for (n, row) in rows.iter().enumerate() {
        let cells = (0..wide).map(|c| row.get(c).map_or("", String::as_str));
        let _ = writeln!(out, "| {} |", cells.collect::<Vec<_>>().join(" | "));
        if n == 0 {
            let _ = writeln!(out, "|{}", " --- |".repeat(wide));
        }
    }
    out.trim_end().to_string()
}

/// Text that stays text in Markdown.
fn escaped(text: &str) -> String {
    let mut out = String::with_capacity(text.len());
    for (n, line) in text.split('\n').enumerate() {
        if n > 0 {
            out.push('\n');
        }
        let digits = line.bytes().take_while(u8::is_ascii_digit).count();
        for (at, c) in line.char_indices() {
            let first = at == 0 && matches!(c, '#' | '-' | '+' | '>' | '=');
            let numbered = digits > 0 && at == digits && matches!(c, '.' | ')');
            if first || numbered || matches!(c, '\\' | '`' | '*' | '_' | '[' | ']' | '<' | '~') {
                out.push('\\');
            }
            out.push(c);
        }
    }
    out
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn an_edit_gets_back_what_the_editor_doesnt_send() {
        let base = [
            json!({ "t": "p", "k": 1, "in": 20, "li": { "m": "–", "l": 0, "o": false },
                    "r": [{ "x": "a" }, { "at": 1, "what": "picture", "img": 0 }] }),
            json!({ "t": "keep", "k": 2, "what": "contents", "b": [{ "t": "p", "r": [] }] }),
            json!({ "t": "table", "k": 3, "w": [10], "rows": [
                { "k": 4, "c": [{ "k": 5, "bg": "#eeeeee", "b": [{ "t": "p", "k": 6, "r": [] }] }] }
            ] }),
        ];
        let now = [
            json!({ "t": "p", "k": 1, "li": { "l": 0, "o": false }, "r": [{ "at": 1 }, { "x": "b" }] }),
            json!({ "t": "p", "li": { "l": 0, "o": true }, "r": [] }),
            json!({ "t": "keep", "k": 2 }),
            json!({ "t": "table", "k": 3, "rows": [
                { "k": 4, "c": [{ "k": 5, "b": [{ "t": "p", "k": 6, "r": [{ "x": "c" }] }] }] }
            ] }),
        ];
        let out = dressed(&base, &now);
        assert_eq!(
            (&out[0]["in"], &out[0]["li"]["m"]),
            (&json!(20), &json!("–"))
        );
        assert_eq!(
            (&out[0]["r"][0]["img"], &out[0]["r"][1]["x"]),
            (&json!(0), &json!("b"))
        );
        assert_eq!(out[1]["li"]["m"], "1.");
        assert_eq!(out[2], base[1]);
        assert_eq!(out[3]["w"], json!([10]));
        let cell = &out[3]["rows"][0]["c"][0];
        assert_eq!(
            (&cell["bg"], &cell["b"][0]["r"][0]["x"]),
            (&json!("#eeeeee"), &json!("c"))
        );
    }

    #[test]
    fn looks_are_flat_for_the_reader() {
        let blocks = [json!({ "t": "p", "look": { "f": 14, "b": true }, "r": [
            { "x": "a", "look": { "b": "none", "c": "#111111" } }, { "x": "b", "f": 9 }
        ] })];
        let out = for_reading(&blocks);
        assert_eq!(out[0]["r"][0]["f"], 14);
        assert_eq!(out[0]["r"][0]["c"], "#111111");
        assert_eq!(
            (&out[0]["r"][1]["f"], &out[0]["r"][1]["b"]),
            (&json!(9), &json!(true))
        );
        assert!(out[0]["look"].is_null());
    }

    #[test]
    fn a_page_as_markdown() {
        let blocks = [
            json!({ "t": "p", "s": "h2", "r": [{ "x": "The plan" }] }),
            json!({ "t": "p", "r": [
                { "x": "We " }, { "x": "meet ", "b": true }, { "x": "at 5 * 2", "i": true }, { "x": "", "b": true },
                { "x": " here", "href": "https://example.org/a b", "u": true, "c": "#0000ff" }
            ] }),
            json!({ "t": "p", "li": { "o": false, "l": 0 }, "r": [{ "x": "one" }] }),
            json!({ "t": "p", "li": { "o": true, "l": 1 }, "r": [{ "x": "two", "c": "#c5221f" }] }),
            json!({ "t": "p", "r": [] }),
            json!({ "t": "p", "r": [{ "x": "1. not a list\n# nor this" }, { "at": 3, "what": "picture", "alt": "A map" }] }),
            json!({ "t": "table", "rows": [
                { "c": [{ "b": [{ "t": "p", "r": [{ "x": "a|b" }] }] }, { "b": [] }] },
                { "c": [{ "b": [{ "t": "p", "r": [{ "x": "c" }] }] }, { "b": [{ "t": "p", "r": [{ "x": "d" }] }] }] }
            ] }),
            json!({ "t": "rule" }),
        ];
        assert_eq!(
            markdown(&blocks),
            "## The plan\n\n\
             We **meet** *at 5 \\* 2* [here](<https://example.org/a b>)\n\n\
             - one\n   1. <span style=\"color:#c5221f\">two</span>\n\n\
             1\\. not a list\\\n\\# nor thisA map\n\n\
             | a\\|b |  |\n| --- | --- |\n| c | d |\n\n---"
        );
    }
}
