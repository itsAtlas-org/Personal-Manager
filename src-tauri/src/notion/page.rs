// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

//! A page of a Notion export, as far as PM keeps it: what [`super::html`] reads and [`super::markdown`] writes.
//! An address in here is the one the export has: a web address, or the way to another file of the export.

use chrono::NaiveDateTime;

/// Text that looks the same throughout.
#[derive(Clone, Debug, Default, PartialEq, Eq)]
pub struct Run {
    pub text: String,
    pub bold: bool,
    pub italic: bool,
    pub strike: bool,
    pub under: bool,
    /// Code, and a formula in a line.
    pub code: bool,
    /// In Notion's words: `red`, `red_background`.
    pub colour: Option<String>,
    pub link: Option<String>,
    /// A file of the export stands here, and the text is its name.
    pub file: bool,
}

impl Run {
    pub fn plain(text: impl Into<String>) -> Run {
        Run {
            text: text.into(),
            ..Run::default()
        }
    }
}

pub type Runs = Vec<Run>;

#[derive(Clone, Debug, PartialEq, Eq)]
pub enum Block {
    Text {
        runs: Runs,
        colour: Option<String>,
    },
    Heading {
        level: usize,
        runs: Runs,
        colour: Option<String>,
    },
    Item {
        mark: Mark,
        runs: Runs,
        colour: Option<String>,
        inside: Vec<Block>,
    },
    /// A quote, and a callout with its sign.
    Quote {
        icon: Option<String>,
        inside: Vec<Block>,
    },
    Code {
        text: String,
        language: String,
    },
    Formula(String),
    Line,
    Table {
        head: Option<Vec<Runs>>,
        rows: Vec<Vec<Runs>>,
        /// The first cell of each row is its title.
        titles: bool,
    },
    Database(Database),
    /// A file of the export.
    File {
        at: String,
        picture: bool,
        said: Runs,
    },
    /// A web page, or a file that lies on the web.
    Web {
        at: String,
        said: String,
    },
    /// Another page of the export, that this one holds or leads to.
    Page {
        at: String,
        title: String,
    },
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Mark {
    Bullet,
    Number(u64),
    Box(bool),
}

/// A database, as the table of the view it was exported in.
#[derive(Clone, Debug, Default, PartialEq, Eq)]
pub struct Database {
    /// What stands above the table, where the database is part of a page.
    pub title: Runs,
    pub columns: Vec<String>,
    pub rows: Vec<Row>,
}

#[derive(Clone, Debug, Default, PartialEq, Eq)]
pub struct Row {
    /// The page of this row.
    pub page: Option<String>,
    pub cells: Vec<Runs>,
    /// Which cell has the title.
    pub title: usize,
}

/// A property of a page in a database.
#[derive(Clone, Debug, Default, PartialEq, Eq)]
pub struct Property {
    pub name: String,
    /// In Notion's words: `created_time`, `relation`.
    pub kind: String,
    pub value: Runs,
}

#[derive(Clone, Debug, Default, PartialEq, Eq)]
pub struct Page {
    pub title: String,
    /// The line some databases have under their title.
    pub about: Runs,
    pub properties: Vec<Property>,
    pub blocks: Vec<Block>,
    /// Its cover and its sign, which stay behind.
    pub looks: Vec<String>,
    /// From the properties, in the time of whoever exported it: an export says no more about a page's age.
    pub created: Option<NaiveDateTime>,
    pub edited: Option<NaiveDateTime>,
}

impl Page {
    /// Nothing but a title and properties.
    pub fn is_bare(&self) -> bool {
        self.blocks.is_empty()
            && !self
                .properties
                .iter()
                .any(|p| p.value.iter().any(|run| run.file))
    }

    /// It is a database and nothing else.
    pub fn is_database(&self) -> bool {
        matches!(self.blocks.as_slice(), [Block::Database(_)])
    }
}

/// Every address in a page.
#[derive(Debug, Default, PartialEq, Eq)]
pub struct Leads {
    /// Pages this one holds or leads to, as blocks of their own.
    pub pages: Vec<String>,
    /// The pages of the rows in its databases.
    pub rows: Vec<String>,
    pub files: Vec<String>,
}

impl Page {
    pub fn leads(&self) -> Leads {
        let mut all = Leads::default();
        all.files.extend(self.looks.iter().cloned());
        for property in &self.properties {
            all.runs(&property.value);
        }
        all.blocks(&self.blocks);
        all
    }
}

impl Leads {
    fn runs(&mut self, runs: &[Run]) {
        let files = runs.iter().filter(|run| run.file);
        self.files.extend(files.filter_map(|run| run.link.clone()));
    }

    fn blocks(&mut self, blocks: &[Block]) {
        for block in blocks {
            match block {
                Block::Text { runs, .. } | Block::Heading { runs, .. } => self.runs(runs),
                Block::Item { runs, inside, .. } => {
                    self.runs(runs);
                    self.blocks(inside);
                }
                Block::Quote { inside, .. } => self.blocks(inside),
                Block::File { at, .. } => self.files.push(at.clone()),
                Block::Page { at, .. } => self.pages.push(at.clone()),
                Block::Table { head, rows, .. } => {
                    let cells = head.iter().chain(rows).flatten();
                    cells.for_each(|cell| self.runs(cell));
                }
                Block::Database(database) => {
                    for row in &database.rows {
                        self.rows.extend(row.page.clone());
                        row.cells.iter().for_each(|cell| self.runs(cell));
                    }
                }
                Block::Code { .. } | Block::Formula(_) | Block::Line | Block::Web { .. } => {}
            }
        }
    }
}
