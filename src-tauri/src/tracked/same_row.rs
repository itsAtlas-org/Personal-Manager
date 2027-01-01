// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

//! Which row of a list is which, from one reading to the next.
//!
//! Notion gives every row an id. A Google Sheet, an Excel file and a CSV don't: a row's number changes when one
//! is added above it or the list is sorted, and PM may only read, so it can't leave a mark. So PM gives each
//! row an id of its own and finds it again by comparing the list with what it was at the last reading
//! (INVARIANTS.md I-09, point 1: a connector whose source has no stable id defines its own correspondence).
//!
//! Everything here is a plain "equal or not". Nothing is scored by likeness, and no row is ever taken for a
//! milestone because the two have the same name: only rows of one list are compared, with each other.
//!
//! 1. A row that says the same as before is the same row, wherever it stands now.
//! 2. Of the rest, one with the same title is the same row, edited. Where several have that title, the pair with
//!    the most equal cells goes first, then the one that moved least.
//! 3. Of the rest, one that says the same but for its title, and still has the same neighbour, was renamed.
//!
//! Any other row is new, and one that nothing was found for is gone.

use std::collections::{HashMap, VecDeque};

use sha2::{Digest, Sha256};

/// What PM keeps of a cell to know it again: enough of its hash to tell two cells apart, and not its words.
/// An empty cell keeps nothing.
pub fn mark(cell: &str) -> String {
    let cell = cell.trim();
    if cell.is_empty() {
        return String::new();
    }
    hex::encode(&Sha256::digest(cell.as_bytes())[..8])
}

/// The columns two readings share, as their places in each: by name, and the second of two with one name
/// with the second. A column that was added or taken away doesn't make every row another one.
pub fn shared_columns(before: &[String], now: &[String]) -> Vec<(usize, usize)> {
    let mut taken = vec![false; now.len()];
    let mut shared = Vec::new();
    for (i, name) in before.iter().enumerate() {
        let found = (0..now.len()).find(|&j| !taken[j] && now[j].trim() == name.trim());
        if let Some(j) = found {
            taken[j] = true;
            shared.push((i, j));
        }
    }
    shared
}

/// For each row now, the row before that it is. Both are the marks of the shared columns, in one order, and
/// `title` is the place of the title among them.
pub fn same_rows(before: &[Vec<String>], now: &[Vec<String>], title: usize) -> Vec<Option<usize>> {
    let mut found: Vec<Option<usize>> = vec![None; now.len()];
    let mut taken = vec![false; before.len()];

    let mut whole: HashMap<&[String], VecDeque<usize>> = HashMap::new();
    for (i, row) in before.iter().enumerate() {
        whole.entry(row).or_default().push_back(i);
    }
    for (j, row) in now.iter().enumerate() {
        if let Some(i) = whole.get_mut(row.as_slice()).and_then(VecDeque::pop_front) {
            (found[j], taken[i]) = (Some(i), true);
        }
    }

    let mut titled: HashMap<&str, Vec<usize>> = HashMap::new();
    for (i, row) in before.iter().enumerate() {
        if !taken[i] && !row[title].is_empty() {
            titled.entry(&row[title]).or_default().push(i);
        }
    }
    let mut pairs = Vec::new();
    for (j, row) in now.iter().enumerate().filter(|(j, _)| found[*j].is_none()) {
        for &i in titled.get(row[title].as_str()).into_iter().flatten() {
            let differ = row.iter().zip(&before[i]).filter(|(a, b)| a != b).count();
            pairs.push((differ, i.abs_diff(j), i, j));
        }
    }
    pairs.sort_unstable();
    for (_, _, i, j) in pairs {
        if !taken[i] && found[j].is_none() {
            (found[j], taken[i]) = (Some(i), true);
        }
    }

    for j in 0..now.len() {
        if found[j].is_some() {
            continue;
        }
        // The row under the one above it, or above the one under it: before and now.
        let under = match j {
            0 => Some(0),
            _ => found[j - 1].map(|i| i + 1),
        };
        let above = match now.get(j + 1) {
            None => before.len().checked_sub(1),
            Some(_) => found[j + 1].and_then(|i| i.checked_sub(1)),
        };
        let renamed = [under, above].into_iter().flatten().find(|&i| {
            let but_title = |(at, (a, b)): (usize, (&String, &String))| at == title || a == b;
            i < before.len()
                && !taken[i]
                && now[j]
                    .iter()
                    .enumerate()
                    .any(|(at, c)| at != title && !c.is_empty())
                && now[j].iter().zip(&before[i]).enumerate().all(but_title)
        });
        if let Some(i) = renamed {
            (found[j], taken[i]) = (Some(i), true);
        }
    }
    found
}
