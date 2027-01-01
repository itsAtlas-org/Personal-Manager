// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

//! A JSON file as a person would read it: a list of records as a table, and everything else as headings and
//! items with their names. No model is asked, and nothing of the file is left out; one that can't be shown
//! without changing a value stays as it is.

use serde::de::{Deserialize, Deserializer, Error as _, MapAccess, SeqAccess, Visitor};
use std::fmt;

use crate::notion::{plain_tables, plain_words};

/// A larger one is data for a program. It stays as it is.
const MOST_BYTES: usize = 8 * 1024 * 1024;
/// A table with more columns can't be read as one, so its rows are items.
const MOST_COLUMNS: usize = 30;

/// A value, with the members of an object in the order of the file, which `serde_json::Value` doesn't keep.
#[derive(Clone, Debug, PartialEq)]
enum Json {
    Plain(String),
    List(Vec<Json>),
    Object(Vec<(String, Json)>),
}

struct Reading;

impl<'de> Visitor<'de> for Reading {
    type Value = Json;

    fn expecting(&self, f: &mut fmt::Formatter) -> fmt::Result {
        f.write_str("JSON")
    }
    fn visit_unit<E>(self) -> Result<Json, E> {
        Ok(Json::Plain(String::new()))
    }
    fn visit_bool<E>(self, v: bool) -> Result<Json, E> {
        Ok(Json::Plain(v.to_string()))
    }
    fn visit_i64<E>(self, v: i64) -> Result<Json, E> {
        Ok(Json::Plain(v.to_string()))
    }
    fn visit_u64<E>(self, v: u64) -> Result<Json, E> {
        Ok(Json::Plain(v.to_string()))
    }
    fn visit_f64<E: serde::de::Error>(self, v: f64) -> Result<Json, E> {
        // A whole number too long for the kinds above has lost its last digits here.
        if v.abs() >= 1e15 {
            return Err(E::custom("a number PM can't keep exactly"));
        }
        Ok(Json::Plain(v.to_string()))
    }
    fn visit_str<E>(self, v: &str) -> Result<Json, E> {
        Ok(Json::Plain(v.to_string()))
    }
    fn visit_string<E>(self, v: String) -> Result<Json, E> {
        Ok(Json::Plain(v))
    }
    fn visit_seq<A: SeqAccess<'de>>(self, mut seq: A) -> Result<Json, A::Error> {
        let mut all = Vec::new();
        while let Some(one) = seq.next_element()? {
            all.push(one);
        }
        Ok(Json::List(all))
    }
    fn visit_map<A: MapAccess<'de>>(self, mut map: A) -> Result<Json, A::Error> {
        let mut all: Vec<(String, Json)> = Vec::new();
        let mut names = std::collections::HashSet::new();
        while let Some((name, value)) = map.next_entry::<String, Json>()? {
            if !names.insert(name.clone()) {
                return Err(A::Error::custom("a name twice"));
            }
            all.push((name, value));
        }
        Ok(Json::Object(all))
    }
}

impl<'de> Deserialize<'de> for Json {
    fn deserialize<D: Deserializer<'de>>(d: D) -> Result<Self, D::Error> {
        d.deserialize_any(Reading)
    }
}

impl Json {
    fn is_empty(&self) -> bool {
        match self {
            Self::Plain(text) => text.trim().is_empty(),
            Self::List(all) => all.iter().all(Self::is_empty),
            Self::Object(all) => all.iter().all(|(_, value)| value.is_empty()),
        }
    }

    /// On one line: a list with commas, an object with its names. One within another is in brackets.
    fn line(&self, inside: bool) -> String {
        let (each, between): (Vec<String>, _) = match self {
            Self::Plain(text) => return text.clone(),
            Self::List(all) => {
                let full = all.iter().filter(|one| !one.is_empty());
                (full.map(|one| one.line(true)).collect(), ", ")
            }
            Self::Object(all) => {
                let full = all.iter().filter(|(_, value)| !value.is_empty());
                let named = full.map(|(name, value)| format!("{name}: {}", value.line(true)));
                (named.collect(), "; ")
            }
        };
        match inside && each.len() > 1 {
            true => format!("({})", each.join(between)),
            false => each.join(between),
        }
    }
}

/// A JSON file's text as Markdown, or `None` for one that is better left as it is.
pub(crate) fn readable(text: &str) -> Option<String> {
    let text = text.trim_start_matches('\u{feff}').trim();
    if text.len() > MOST_BYTES || !text.starts_with(['{', '[']) {
        return None;
    }
    let json = serde_json::from_str::<Json>(text)
        .ok()
        .or_else(|| lines(text))?;
    let mut out = Vec::new();
    put(&json, 2, &mut out);
    let out = out.join("\n\n");
    (!out.trim().is_empty()).then_some(out)
}

/// A record on each line, as programs write what goes on and on.
fn lines(text: &str) -> Option<Json> {
    let each = text.lines().filter(|line| !line.trim().is_empty());
    let all: Vec<Json> = each
        .map(|line| serde_json::from_str(line).ok())
        .collect::<Option<_>>()?;
    Some(Json::List(all))
}

/// The pieces of `json`, whose own headings are of `level`.
fn put(json: &Json, level: usize, out: &mut Vec<String>) {
    match json {
        Json::Plain(text) if !text.trim().is_empty() => out.push(plain_words(text)),
        Json::Plain(_) => {}
        Json::List(all) => put_list(all, out),
        Json::Object(all) => {
            // What is short comes first, so that it doesn't stand under the heading of what is long.
            let (long, short): (Vec<_>, Vec<_>) = all
                .iter()
                .filter(|(_, value)| !value.is_empty())
                .partition(|(_, value)| is_long(value));
            let items: Vec<String> = short
                .iter()
                .map(|(name, value)| item(&format!("{name}: {}", value.line(false))))
                .collect();
            if !items.is_empty() {
                out.push(items.join("\n"));
            }
            for (name, value) in long {
                let mark = "#".repeat(level.min(6));
                out.push(format!("{mark} {}", plain_words(name)));
                put(value, level + 1, out);
            }
        }
    }
}

/// Needs a heading and room of its own.
fn is_long(value: &Json) -> bool {
    match value {
        Json::Plain(_) => false,
        Json::Object(_) => true,
        Json::List(all) => {
            all.iter().any(|one| !matches!(one, Json::Plain(_))) || value.line(false).len() > 200
        }
    }
}

fn item(text: &str) -> String {
    format!("- {}", plain_words(text))
}

fn put_list(all: &[Json], out: &mut Vec<String>) {
    let full: Vec<&Json> = all.iter().filter(|one| !one.is_empty()).collect();
    if let Some((columns, rows)) = table(&full) {
        out.extend(plain_tables(&columns, rows));
    } else if !full.is_empty() {
        let items: Vec<String> = full.iter().map(|one| item(&one.line(false))).collect();
        out.push(items.join("\n"));
    }
}

/// A list of objects as a table, its columns in the order they first come.
fn table(all: &[&Json]) -> Option<(Vec<String>, Vec<Vec<String>>)> {
    let records: Vec<&Vec<(String, Json)>> = all
        .iter()
        .map(|one| match one {
            Json::Object(members) => Some(members),
            _ => None,
        })
        .collect::<Option<_>>()?;
    let mut columns: Vec<String> = Vec::new();
    for (name, value) in records.iter().flat_map(|record| record.iter()) {
        if !value.is_empty() && !columns.contains(name) {
            columns.push(name.clone());
            if columns.len() > MOST_COLUMNS {
                return None;
            }
        }
    }
    let rows = records.iter().map(|record| {
        let cell = |column: &String| {
            let found = record.iter().find(|(name, _)| name == column);
            found
                .map(|(_, value)| value.line(false))
                .unwrap_or_default()
        };
        columns.iter().map(cell).collect()
    });
    let rows = rows.collect();
    (!columns.is_empty()).then_some((columns, rows))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_list_of_records_is_a_table_in_the_order_of_the_file() {
        let text = r#"[
          {"quote": "Slow is *smooth*", "author": "A. Person", "tags": ["calm", "work"], "none": null},
          {"year": 2019, "quote": "Either | or\nboth", "from": {"book": "One", "page": 3}}
        ]"#;
        assert_eq!(
            readable(text).unwrap(),
            "| quote | author | tags | year | from |\n\
             | --- | --- | --- | --- | --- |\n\
             | Slow is \\*smooth\\* | A. Person | calm, work |  |  |\n\
             | Either \\| or both |  |  | 2019 | book: One; page: 3 |"
        );
    }

    #[test]
    fn an_object_is_items_and_headings_with_what_is_short_first() {
        let text = r#"{"places": [{"town": "Oslo", "year": 2018}], "name": "Trips", "years": [2018, 2019],
          "home": {"town": "Bergen", "past": {"towns": ["Rome"]}}, "empty": {}, "mixed": [1, {"a": true}]}"#;
        assert_eq!(
            readable(text).unwrap(),
            "- name: Trips\n- years: 2018, 2019\n\n## places\n\n| town | year |\n| --- | --- |\n\
             | Oslo | 2018 |\n\n## home\n\n- town: Bergen\n\n### past\n\n- towns: Rome\n\n\
             ## mixed\n\n- 1\n- a: true"
        );
    }

    #[test]
    fn a_plain_list_is_items_and_a_record_a_line_is_a_table() {
        assert_eq!(
            readable(r##"["One", "# Two", "", "1. Three"]"##).unwrap(),
            "- One\n- \\# Two\n- 1\\. Three"
        );
        assert_eq!(
            readable("{\"a\": 1}\n\n{\"a\": 2}\n").unwrap(),
            "| a |\n| --- |\n| 1 |\n| 2 |"
        );
    }

    #[test]
    fn nothing_is_lost_in_a_table_that_would_be_too_wide() {
        let wide: Vec<String> = (0..MOST_COLUMNS + 1)
            .map(|n| format!("\"c{n}\": {n}"))
            .collect();
        let read = readable(&format!("[{{{}}}]", wide.join(", "))).unwrap();
        assert!(
            read.starts_with("- c0: 0; c1: 1") && read.ends_with("c30: 30"),
            "{read}"
        );
    }

    #[test]
    fn what_cant_be_kept_exactly_stays_as_it_is() {
        for as_it_is in [
            "no json",
            "\"only text\"",
            "{\"a\": 1",
            "{\"a\": 1, \"a\": 2}",
            "[123456789012345678901234567890]",
            "[]",
            "{\"a\": null}",
        ] {
            assert_eq!(readable(as_it_is), None, "{as_it_is}");
        }
        assert!(readable("[18446744073709551615, 0.25, -3]").is_some());
    }

    #[test]
    fn a_very_deep_one_is_refused_and_does_not_take_pm_down() {
        assert_eq!(readable(&"[".repeat(100_000)), None);
        let deep = format!("{}1{}", "[".repeat(100), "]".repeat(100));
        assert_eq!(readable(&deep).unwrap(), "- 1");
    }
}
