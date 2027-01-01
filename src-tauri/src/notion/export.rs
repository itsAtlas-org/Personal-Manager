// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

//! Which pages an export has, and which lies in which. Every page is read once for that before anything is
//! brought over: a page is named by others that come before it, and the person sees first what there is.

use std::collections::{HashMap, HashSet};
use std::path::PathBuf;

use chrono::NaiveDateTime;
use uuid::Uuid;

use super::archive::{refuse, Archive};
use super::html::{self, is_web};
use super::id::{document_of, PageId};
use super::inline::one_line;
use super::page::{Leads, Page};
use crate::error::Result;

/// The most the text of a page may have.
const PAGE_BYTES: usize = 64 * 1024 * 1024;

const NOT_ONE: &str =
    "PM found no pages in that file. At Notion, choose Export and the format HTML, and choose the file it \
     makes here.";
const MARKDOWN: &str =
    "That is a Markdown export, which leaves out colours, columns and more. At Notion, choose Export again \
     and the format HTML.";

/// A page of the export.
#[derive(Debug)]
pub struct Sheet {
    /// Where its file is.
    pub place: String,
    /// What it is called for ever ([`document_of`]).
    pub key: String,
    pub title: String,
    /// The page it lies in.
    pub up: Option<usize>,
    /// The page with the table it is a row of, when it has nothing but its properties: then it has no document.
    pub only_in: Option<usize>,
    pub database: bool,
    pub created: Option<NaiveDateTime>,
    pub edited: Option<NaiveDateTime>,
}

pub struct Export {
    pub archive: Archive,
    pub sheets: Vec<Sheet>,
    by_place: HashMap<String, usize>,
    by_id: HashMap<PageId, usize>,
    /// Files that no page names, which stay in the export.
    pub unnamed: usize,
}

impl Export {
    /// Read what the person chose. `tell` hears how many of how many files are read, and says whether to go on.
    pub fn read(
        chosen: &[PathBuf],
        tell: &mut dyn FnMut(usize, usize) -> bool,
    ) -> Result<Option<Export>> {
        let archive = Archive::open(chosen)?;
        let all: Vec<String> = archive.places().into_iter().map(str::to_string).collect();
        let ends = |end: &str| {
            let of = |place: &&String| place.to_ascii_lowercase().ends_with(end);
            all.iter().filter(of).collect::<Vec<_>>()
        };
        let pages = ends(".html");
        let mut export = Export {
            archive,
            sheets: Vec::new(),
            by_place: HashMap::new(),
            by_id: HashMap::new(),
            unnamed: 0,
        };
        let mut leads: Vec<(Leads, bool)> = Vec::new();
        for (n, place) in pages.iter().enumerate() {
            if !tell(n, pages.len()) {
                return Ok(None);
            }
            // One that isn't a page is a file somebody put into one, or the list of the workspace.
            let Some((page, id)) = export.page_at(place)? else {
                continue;
            };
            let name = place.rsplit('/').next().unwrap_or_default();
            let (named, id) = match PageId::in_name(name) {
                Some((title, id)) => (title, Some(id)),
                None => (name.strip_suffix(".html").unwrap_or(name), id),
            };
            if let Some(&twice) = id.as_ref().and_then(|id| export.by_id.get(id)) {
                export.by_place.insert(place.to_string(), twice);
                continue;
            }
            let at = export.sheets.len();
            export.by_place.insert(place.to_string(), at);
            let key = match &id {
                Some(id) => id.as_str().to_string(),
                None => format!("path:{place}"),
            };
            if let Some(id) = id {
                export.by_id.insert(id, at);
            }
            leads.push((page.leads(), page.is_bare()));
            export.sheets.push(Sheet {
                place: place.to_string(),
                key,
                title: match page.title.is_empty() {
                    true => one_line(named),
                    false => page.title.clone(),
                },
                up: None,
                only_in: None,
                database: page.is_database(),
                created: page.created,
                edited: page.edited,
            });
        }
        if export.sheets.is_empty() {
            let markdown = ends(".md")
                .iter()
                .any(|place| PageId::in_name(place).is_some());
            return Err(refuse(if markdown { MARKDOWN } else { NOT_ONE }));
        }
        export.arrange(&leads);
        export.unnamed = export.count_unnamed(&all, &leads);
        Ok(Some(export))
    }

    /// What is on the page at a place, and its id where the page itself has one.
    fn page_at(&self, place: &str) -> Result<Option<(Page, Option<PageId>)>> {
        let Some(bytes) = self.archive.bytes(place, PAGE_BYTES)? else {
            return Ok(None);
        };
        let html = String::from_utf8_lossy(&bytes);
        let id = html
            .split_once("<article id=\"")
            .and_then(|(_, rest)| PageId::read(rest.split('"').next()?));
        Ok(html::read(&html).map(|page| (page, id)))
    }

    pub fn page(&self, n: usize) -> Result<Page> {
        match self.page_at(&self.sheets[n].place)? {
            Some((page, _)) => Ok(page),
            None => Err(refuse("PM couldn't read this page.")),
        }
    }

    /// The page that page `from` names by `at`.
    pub fn named(&self, from: usize, at: &str) -> Option<usize> {
        if is_web(at) {
            return self.by_id.get(&PageId::in_address(at)?).copied();
        }
        if let Some(place) = self.archive.find(&self.sheets[from].place, at) {
            return self.by_place.get(place).copied();
        }
        let name = super::markdown::name_in(at.split('#').next()?);
        self.by_id.get(&PageId::in_name(&name)?.1).copied()
    }

    /// Work out what lies in what: by the folders, and where Notion made none, by which page names another.
    fn arrange(&mut self, leads: &[(Leads, bool)]) {
        // A folder is called as its page is, and newer ones are without the page's id.
        let mut folders: HashMap<String, Option<usize>> = HashMap::new();
        for (n, sheet) in self.sheets.iter().enumerate() {
            let (dir, name) = sheet.place.rsplit_once('/').unwrap_or(("", &sheet.place));
            let stem = name.strip_suffix(".html").unwrap_or(name);
            let short = PageId::in_name(name).map(|(title, _)| title);
            for name in [Some(stem), short.filter(|s| !s.is_empty())]
                .into_iter()
                .flatten()
            {
                folders
                    .entry(format!("{dir}/{name}"))
                    .and_modify(|two| *two = two.filter(|one| *one == n))
                    .or_insert(Some(n));
            }
        }
        for n in 0..self.sheets.len() {
            let mut at = self.sheets[n].place.as_str();
            let mut up = None;
            while let Some((dir, _)) = at.rsplit_once('/') {
                let (above, name) = dir.rsplit_once('/').unwrap_or(("", dir));
                up = folders.get(&format!("{above}/{name}")).copied().flatten();
                if up.is_some() {
                    break;
                }
                at = dir;
            }
            self.sheets[n].up = up.filter(|up| *up != n);
        }
        for (n, (lead, _)) in leads.iter().enumerate() {
            for (at, row) in (lead.rows.iter().map(|at| (at, true)))
                .chain(lead.pages.iter().map(|at| (at, false)))
            {
                let Some(to) = self.named(n, at).filter(|to| *to != n) else {
                    continue;
                };
                if row && leads[to].1 && self.sheets[to].only_in.is_none() {
                    self.sheets[to].only_in = Some(n);
                }
                if self.sheets[to].up.is_none() && !self.path(n).contains(&to) {
                    self.sheets[to].up = Some(n);
                }
            }
        }
    }

    fn count_unnamed(&self, all: &[String], leads: &[(Leads, bool)]) -> usize {
        let mut named = HashSet::new();
        for (n, (lead, _)) in leads.iter().enumerate() {
            for at in &lead.files {
                named.extend(self.archive.find(&self.sheets[n].place, at));
            }
        }
        let own = |place: &str| {
            let place = place.to_ascii_lowercase();
            // What Notion writes beside the pages: the rows of its databases again, and the list of the workspace.
            place.ends_with(".csv") || place == "index.html" || place.ends_with(".css")
        };
        all.iter()
            .filter(|place| !self.by_place.contains_key(*place))
            .filter(|place| !named.contains(place.as_str()) && !own(place))
            .count()
    }

    /// The pages a page lies in, the nearest first, and itself at the front.
    pub fn path(&self, n: usize) -> Vec<usize> {
        let mut path = vec![n];
        while let Some(up) = self.sheets[path[path.len() - 1]].up {
            if path.contains(&up) {
                break;
            }
            path.push(up);
        }
        path
    }

    /// The page at the top of the one that this lies in.
    pub fn root(&self, n: usize) -> usize {
        self.path(n).pop().unwrap_or(n)
    }

    /// The page whose document has this one's words: itself, or the one with the table it is a line of.
    pub fn holder(&self, n: usize) -> usize {
        match self.sheets[n].only_in {
            // A row that is nothing else can't hold a table, so this is the end.
            Some(table) => table,
            None => n,
        }
    }

    pub fn document(&self, n: usize, part: usize) -> Uuid {
        document_of(&self.sheets[n].key, part)
    }
}

#[cfg(test)]
#[path = "export_tests.rs"]
pub(super) mod tests;
