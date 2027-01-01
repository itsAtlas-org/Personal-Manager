// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

//! A database of Notion's: its columns, and what a row has in each.
//!
//! A value is written as somebody reads it in Notion, not as its interface says it: a percentage with its
//! sign, a person by name, a related page by a link. Notion keeps the columns in no order, so the titles come
//! first and the others by their names.

use std::collections::BTreeMap;

use serde_json::Value;

use super::id::PageId;
use super::inline::{address, inline, link, one_line, plain, words, Stands};
use super::markdown::{day_words, file_of, placed, Around, Missed};

/// A column of a data source.
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct Column {
    pub name: String,
    pub kind: String,
    /// How a number is shown: `percent`, `euro` and so on.
    format: String,
}

/// The columns of a data source that have something to say: a button has nothing.
pub fn columns(source: &Value) -> Vec<Column> {
    let mut all: Vec<Column> = source["properties"]
        .as_object()
        .into_iter()
        .flatten()
        .map(|(name, column)| Column {
            name: name.clone(),
            kind: column["type"].as_str().unwrap_or_default().to_string(),
            format: column["number"]["format"]
                .as_str()
                .unwrap_or_default()
                .to_string(),
        })
        .filter(|column| column.kind != "button")
        .collect();
    all.sort_by_key(|c| (c.kind != "title", c.name.to_lowercase(), c.name.clone()));
    all
}

/// The title of a page, which is the one property of that kind.
pub fn title(page: &Value) -> String {
    page["properties"]
        .as_object()
        .into_iter()
        .flatten()
        .find(|(_, property)| property["type"] == "title")
        .map(|(_, property)| plain(&property["title"]))
        .unwrap_or_default()
}

/// The properties of a page that hold more than a page shows at once, by their names: Notion gives 25 entries
/// of each, and the rest when it is asked.
pub fn cut_short(page: &Value) -> Vec<(String, String)> {
    let all = page["properties"].as_object().into_iter().flatten();
    all.filter_map(|(name, property)| {
        let kind = property["type"].as_str()?;
        let more = property["has_more"].as_bool().unwrap_or(false)
            || property[kind].as_array().is_some_and(|all| all.len() >= 25);
        let listed = matches!(kind, "title" | "rich_text" | "relation" | "people");
        (more && listed).then(|| {
            let id = property["id"].as_str().unwrap_or(name);
            (name.clone(), id.to_string())
        })
    })
    .collect()
}

/// Whether a row has a file of Notion's own, which has to be fetched.
pub fn has_files(page: &Value) -> bool {
    let all = page["properties"].as_object().into_iter().flatten();
    all.filter_map(|(_, property)| property["files"].as_array())
        .flatten()
        .any(|file| file["type"] == "file")
}

fn number(n: &Value, format: &str) -> String {
    let Some(n) = n.as_f64() else {
        return String::new();
    };
    // Without the tail a fraction gets in binary: 0.07 * 100 is 7.000000000000001.
    let said = |n: f64| {
        let text = format!("{n:.10}");
        let text = text.trim_end_matches('0').trim_end_matches('.');
        if text == "-0" {
            "0".to_string()
        } else {
            text.to_string()
        }
    };
    let sign = match format {
        "percent" => return format!("{}%", said(n * 100.0)),
        "dollar" => "$",
        "euro" => "€",
        "pound" => "£",
        "yen" => "¥",
        "rupee" => "₹",
        "yuan" => "CN¥",
        "won" => "₩",
        "australian_dollar" => "A$",
        "canadian_dollar" => "C$",
        "franc" => "CHF ",
        _ => "",
    };
    format!("{sign}{}", said(n))
}

/// A moment in the person's own time: Notion says when something was made or changed in UTC.
pub fn local_words(text: &str, zone: chrono_tz::Tz) -> String {
    match chrono::DateTime::parse_from_rfc3339(text) {
        Ok(at) => at.with_timezone(&zone).format("%d-%m-%Y %H:%M").to_string(),
        Err(_) => String::new(),
    }
}

fn person(who: &Value) -> Option<String> {
    let name = who["name"].as_str().map(one_line)?;
    (!name.is_empty()).then_some(name)
}

/// What stands round a value.
pub struct Row<'a> {
    pub around: &'a mut dyn Around,
    pub missed: &'a mut Missed,
    pub zone: chrono_tz::Tz,
    /// Its files are fetched and shown. In the table they are only named: the row has a document of its own
    /// then, and they are there.
    pub files: bool,
}

impl Row<'_> {
    /// One property as Markdown, or nothing where it is empty.
    pub fn value(&mut self, property: &Value, column: Option<&Column>, stands: Stands) -> String {
        let kind = property["type"].as_str().unwrap_or_default();
        let own = &property[kind];
        let say = |text: String| words(&one_line(&text), stands);
        let names = |all: &Value| {
            let all = all.as_array().into_iter().flatten();
            let names: Vec<String> = all.filter_map(person).collect();
            names.join(", ")
        };
        match kind {
            "title" | "rich_text" => inline(own, stands, self.around),
            "number" => {
                let format = column.map(|c| c.format.as_str());
                say(number(own, format.unwrap_or_default()))
            }
            "select" | "status" => say(own["name"].as_str().unwrap_or_default().into()),
            "multi_select" => say(names(own)),
            "people" => say(names(own)),
            "created_by" | "last_edited_by" => say(person(own).unwrap_or_default()),
            "checkbox" => say(if own.as_bool() == Some(true) {
                "✓"
            } else {
                "✗"
            }
            .into()),
            "url" => self.linked(own.as_str().unwrap_or_default(), "", stands),
            "email" => self.linked(own.as_str().unwrap_or_default(), "mailto:", stands),
            "phone_number" => say(own.as_str().unwrap_or_default().into()),
            "date" => say(day_words(own)),
            "created_time" | "last_edited_time" | "last_visited_time" => {
                say(local_words(own.as_str().unwrap_or_default(), self.zone))
            }
            "unique_id" => {
                let n = own["number"].as_i64().map(|n| n.to_string());
                let prefix = own["prefix"].as_str().filter(|p| !p.is_empty());
                say(match (prefix, n) {
                    (Some(prefix), Some(n)) => format!("{prefix}-{n}"),
                    (None, Some(n)) => n,
                    _ => String::new(),
                })
            }
            "verification" => say(match own["state"].as_str() {
                Some("verified") => "✓".into(),
                _ => String::new(),
            }),
            "place" | "location" => {
                let named = ["name", "address"]
                    .iter()
                    .filter_map(|part| own[part].as_str());
                let named: Vec<&str> = named.filter(|part| !part.is_empty()).collect();
                let at = || {
                    Some(format!(
                        "{}, {}",
                        own["lat"].as_f64()?,
                        own["lon"].as_f64()?
                    ))
                };
                say(if named.is_empty() {
                    at().unwrap_or_default()
                } else {
                    named.join(", ")
                })
            }
            "formula" => match own["type"].as_str().unwrap_or_default() {
                "string" => say(own["string"].as_str().unwrap_or_default().into()),
                "number" => say(number(&own["number"], "")),
                "boolean" => match own["boolean"].as_bool() {
                    Some(yes) => say(if yes { "✓" } else { "✗" }.into()),
                    None => String::new(),
                },
                "date" => say(day_words(&own["date"])),
                _ => String::new(),
            },
            "rollup" => match own["type"].as_str().unwrap_or_default() {
                "number" => say(number(&own["number"], "")),
                "date" => say(day_words(&own["date"])),
                "array" => {
                    let all = own["array"].as_array().into_iter().flatten();
                    let all: Vec<String> = all.map(|one| self.value(one, None, stands)).collect();
                    joined(all)
                }
                _ => String::new(),
            },
            "relation" => {
                let ids = own.as_array().into_iter().flatten();
                let ids: Vec<PageId> = ids
                    .filter_map(|one| PageId::read(one["id"].as_str()?))
                    .collect();
                let all = ids.iter().map(|id| {
                    let to = self.around.page(id, None);
                    let title = to
                        .title
                        .unwrap_or_else(|| crate::app_language::say("A page in Notion"));
                    link(&title, &to.address, stands)
                });
                joined(all.collect())
            }
            "files" => {
                let files = own.as_array().into_iter().flatten();
                let all = files.filter_map(|file| {
                    let (url, name) = file_of(file)?;
                    if file["type"] == "external" {
                        return Some(link(&name, &address(url)?, stands));
                    }
                    if !self.files {
                        return Some(words(&name, stands));
                    }
                    let picture = is_picture(&name);
                    Some(placed(self.around, self.missed, (url, &name, picture), ""))
                });
                joined(all.collect())
            }
            _ => String::new(),
        }
    }

    fn linked(&self, text: &str, scheme: &str, stands: Stands) -> String {
        let text = one_line(text);
        match address(&format!("{scheme}{text}")) {
            Some(to) => link(&text, &to, stands),
            None => words(&text, stands),
        }
    }

    /// The properties of a row above its own text. Its title is the document's.
    pub fn above(&mut self, page: &Value, columns: &[Column]) -> String {
        let mut lines = Vec::new();
        for column in columns.iter().filter(|c| c.kind != "title") {
            let text = self.value(
                &page["properties"][&column.name],
                Some(column),
                Stands::default(),
            );
            if text.is_empty() {
                continue;
            }
            let name = words(
                &one_line(&column.name),
                Stands {
                    bold: true,
                    ..Stands::default()
                },
            );
            // A text of several lines stays inside its point.
            lines.push(format!("- {name}: {}", text.replace('\n', "\n  ")));
        }
        lines.join("\n")
    }

    /// A row of the table, its title a link where it has a document of its own.
    pub fn cells(&mut self, page: &Value, columns: &[Column], own: Option<&str>) -> Vec<String> {
        let stands = Stands {
            cell: true,
            ..Stands::default()
        };
        let cells = columns.iter().map(|column| match own {
            Some(to) if column.kind == "title" => {
                let title = title(page);
                let untitled = crate::app_language::say("Untitled");
                let title = if title.is_empty() { &untitled } else { &title };
                link(title, to, stands)
            }
            _ => self.value(&page["properties"][&column.name], Some(column), stands),
        });
        cells.collect()
    }
}

fn joined(all: Vec<String>) -> String {
    let all: Vec<String> = all.into_iter().filter(|one| !one.is_empty()).collect();
    all.join(", ")
}

/// By its name, since a property doesn't say what its files are.
fn is_picture(name: &str) -> bool {
    let end = name.rsplit('.').next().unwrap_or_default().to_lowercase();
    ["png", "jpg", "jpeg", "gif", "webp"].contains(&end.as_str())
}

/// The table without the columns that are empty in every row, and its titles.
pub fn without_empty(columns: &[Column], rows: &[Vec<String>]) -> (Vec<String>, Vec<Vec<String>>) {
    let used: BTreeMap<usize, String> = columns
        .iter()
        .enumerate()
        .filter(|(i, column)| column.kind == "title" || rows.iter().any(|row| !row[*i].is_empty()))
        .map(|(i, column)| {
            let stands = Stands {
                cell: true,
                ..Stands::default()
            };
            (i, words(&one_line(&column.name), stands))
        })
        .collect();
    let rows = rows
        .iter()
        .map(|row| used.keys().map(|i| row[*i].clone()).collect())
        .collect();
    (used.into_values().collect(), rows)
}

#[cfg(test)]
#[path = "rows_tests.rs"]
mod tests;
