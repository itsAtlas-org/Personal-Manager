// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

//! A table from somebody's export: lines of cells, in quotes or not, and the names over them.

use std::collections::HashMap;

/// The lines of `text`. A quoted cell may hold the separator, a line break and `""`.
pub fn lines(text: &str) -> Vec<Vec<String>> {
    let text = text.trim_start_matches('\u{feff}');
    let sep = separator(text);
    let mut all = Vec::new();
    let mut line = Vec::new();
    let mut cell = String::new();
    let mut quoted = false;
    let mut chars = text.chars().peekable();
    while let Some(c) = chars.next() {
        match c {
            '"' if quoted && chars.peek() == Some(&'"') => {
                chars.next();
                cell.push('"');
            }
            '"' if quoted => quoted = false,
            '"' if cell.is_empty() => quoted = true,
            '\r' if !quoted && chars.peek() == Some(&'\n') => {}
            '\n' if !quoted => {
                line.push(std::mem::take(&mut cell));
                push(&mut all, &mut line);
            }
            c if c == sep && !quoted => line.push(std::mem::take(&mut cell)),
            c => cell.push(c),
        }
    }
    line.push(cell);
    push(&mut all, &mut line);
    all
}

fn push(all: &mut Vec<Vec<String>>, line: &mut Vec<String>) {
    let line = std::mem::take(line);
    if line.iter().any(|c| !c.trim().is_empty()) {
        all.push(line);
    }
}

/// A comma, or a semicolon where the first line has more of them outside quotes.
fn separator(text: &str) -> char {
    let (mut commas, mut semicolons, mut quoted) = (0, 0, false);
    for c in text.chars() {
        match c {
            '"' => quoted = !quoted,
            '\n' if !quoted => break,
            ',' if !quoted => commas += 1,
            ';' if !quoted => semicolons += 1,
            _ => {}
        }
    }
    if semicolons > commas {
        ';'
    } else {
        ','
    }
}

/// Where each name stands. A name that comes twice has two places.
pub struct Names(HashMap<String, Vec<usize>>);

impl Names {
    pub fn of(line: &[String]) -> Names {
        let mut names: HashMap<String, Vec<usize>> = HashMap::new();
        for (n, cell) in line.iter().enumerate() {
            names.entry(plain(cell)).or_default().push(n);
        }
        Names(names)
    }

    pub fn has(&self, name: &str) -> bool {
        self.0.contains_key(name)
    }

    pub fn first(&self, name: &str) -> Option<usize> {
        self.0.get(name)?.first().copied()
    }

    /// The last column of that name: where an export has one twice, the later is the exact one.
    pub fn last(&self, name: &str) -> Option<usize> {
        self.0.get(name)?.last().copied()
    }
}

pub fn plain(cell: &str) -> String {
    cell.trim().to_lowercase()
}

/// The cell in `column`, when there is something in it.
pub fn cell(line: &[String], column: Option<usize>) -> Option<&str> {
    let said = line.get(column?)?.trim();
    (!said.is_empty()).then_some(said)
}

/// The number in it. `1,234.5` is one; so is `12,5`, as a German export writes it.
pub fn number(line: &[String], column: Option<usize>) -> Option<f64> {
    let said = cell(line, column)?.replace(['\u{a0}', '\u{202f}', ' '], "");
    let plain = match (said.rfind(','), said.rfind('.')) {
        (Some(c), Some(d)) if c > d => said.replace('.', "").replace(',', "."),
        (Some(_), Some(_)) => said.replace(',', ""),
        (Some(c), None) if said.len() - c != 4 && said.matches(',').count() == 1 => {
            said.replace(',', ".")
        }
        (Some(_), None) => said.replace(',', ""),
        _ => said,
    };
    plain.parse::<f64>().ok().filter(|n| n.is_finite())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn quotes_hold_separators_breaks_and_quotes() {
        let got = lines("\u{feff}a,\"b, c\",\"say \"\"hi\"\"\"\r\n1,\"two\nlines\",\n\n,,\n");
        assert_eq!(
            got,
            [vec!["a", "b, c", "say \"hi\""], vec!["1", "two\nlines", ""]]
        );
        assert_eq!(lines("a;b\n1,5;2"), [vec!["a", "b"], vec!["1,5", "2"]]);
        assert!(lines("").is_empty());
    }

    #[test]
    fn numbers_as_two_languages_write_them() {
        let n = |s: &str| number(&[s.to_string()], Some(0));
        for (said, is) in [
            ("12.5", 12.5),
            ("12,5", 12.5),
            ("1,234.5", 1234.5),
            ("1.234,5", 1234.5),
            ("1,234", 1234.0),
            (" 7 ", 7.0),
        ] {
            assert_eq!(n(said), Some(is), "{said}");
        }
        for none in ["", "--", "NaN", "abc", "inf"] {
            assert_eq!(n(none), None, "{none}");
        }
        assert_eq!(number(&[], Some(3)), None);
    }

    #[test]
    fn a_name_that_comes_twice_has_two_places() {
        let names = Names::of(&["Distance".into(), " distance ".into(), "Date".into()]);
        assert_eq!(
            (names.first("distance"), names.last("distance")),
            (Some(0), Some(1))
        );
        assert!(names.has("date") && !names.has("time"));
    }
}
