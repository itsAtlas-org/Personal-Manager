// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

//! Bringing pages and databases over: each becomes a document that waits under To review.
//!
//! **It can end at any moment and go on later.** Every page is written down in the record as soon as its
//! document is there, so a run that was stopped, or a PM that was closed, begins again where it was, and what
//! is the same as last time is passed over by Notion's own date.
//!
//! **What the person wrote wins.** A page that changed at Notion is brought again only where its document
//! still says what PM put in it. A document somebody has worked on is left as it is, and named afterwards;
//! one they deleted stays deleted, unless they ask for it back.
//!
//! **A page's text is somebody's text.** It is stored and shown, and nothing in it tells PM to do anything.

use std::collections::{BTreeMap, HashMap, HashSet, VecDeque};
use std::path::PathBuf;
use std::sync::LazyLock;
use std::time::{Duration, Instant};

use chrono::{DateTime, Utc};
use regex::{Captures, Regex};
use serde::{Deserialize, Serialize};
use serde_json::Value;
use uuid::Uuid;

use super::api::{Ask, Fault};
use super::files::{Arriving, Bytes};
use super::id::PageId;
use super::inline::{one_line, plain, words, Stands};
use super::list::{gone, met_page, parent, Met, Shared, Source};
use super::markdown::{grid, pieces, Around, FileRef, Missed, Node, Placed, Target, DEEPEST};
use super::record::{self, Entry, How, Kind};
use super::rows::{self, columns, cut_short, has_files, without_empty, Column, Row};
use crate::app_language::{say, say_with};
use crate::error::Result;
use crate::ingest::edit::{hash_of, link_to_written, Arrival, MAX_TITLE_CHARS};
use crate::AppState;

/// A document is cut here, well under the most one can be saved with.
const DOCUMENT_BYTES: usize = 1024 * 1024;
/// How long a file's address that came with a row is used before the row is asked for again. Notion's are
/// good for an hour.
const FRESH: Duration = Duration::from_secs(30 * 60);
/// How many names the outcome keeps of each kind. The numbers are always whole.
const NAMED: usize = 200;

/// Why a page isn't written.
#[derive(Debug)]
pub enum Stop {
    /// This one can't be. The next may.
    This(String),
    /// None can, for now.
    All(String),
    /// The person said so.
    Pressed,
}

impl From<Fault> for Stop {
    fn from(fault: Fault) -> Stop {
        match fault {
            Fault::Stopped => Stop::Pressed,
            fault if fault.ends_it() => Stop::All(fault.words()),
            fault => Stop::This(fault.words()),
        }
    }
}

impl From<crate::error::Error> for Stop {
    fn from(e: crate::error::Error) -> Stop {
        Stop::All(e.to_string())
    }
}

type Step<T> = std::result::Result<T, Stop>;

/// What a changed page's document takes.
pub struct Change<'a> {
    pub id: i64,
    /// The text it has now ([`Desk::read`]).
    pub base: &'a str,
    pub title: Option<&'a str>,
    pub text: &'a str,
    pub at: Option<DateTime<Utc>>,
}

/// PM's side: what writes documents. The tests have a stand-in, since writing needs PM's engine.
pub trait Desk {
    fn create(&mut self, arrival: &Arrival) -> Step<()>;
    fn change(&mut self, change: &Change) -> Step<()>;
    /// A document's text. None: it can't be read or changed.
    fn read(&mut self, id: i64) -> Result<Option<String>>;
    /// Keep a picture, and say what it is called. None: PM can't show that kind.
    fn picture(&mut self, bytes: &[u8]) -> Result<Option<String>>;
}

/// A page named in the outcome.
#[derive(Clone, Debug, Default, PartialEq, Eq, Serialize, Deserialize)]
#[serde(default)]
pub struct Named {
    pub title: String,
    /// Its document, by its lasting name, where it has one.
    pub doc: Option<String>,
    /// Why it isn't there, in PM's words.
    pub why: Option<String>,
}

/// How far a run is, and what came of it.
#[derive(Clone, Debug, Default, PartialEq, Eq, Serialize, Deserialize)]
#[serde(default)]
pub struct Progress {
    /// Pages, rows and databases that were looked at, of those that are known so far.
    pub done: usize,
    pub known: usize,
    /// The one that is being read.
    pub now: Option<String>,
    pub added: usize,
    pub updated: usize,
    /// Nothing new at Notion.
    pub same: usize,
    /// Rows that are only in their database's table: they have no text of their own.
    pub inside: usize,
    /// The person deleted their documents.
    pub deleted: usize,
    pub pictures: usize,
    pub files: usize,
    /// Changed at Notion, and in PM by the person, so left as they are.
    pub kept: Vec<Named>,
    pub failed: Vec<Named>,
    pub failed_in_all: usize,
    pub missed: BTreeMap<String, usize>,
    pub missed_in: Vec<Named>,
}

/// What a run is given.
pub struct Wanted {
    /// What to bring: these, and everything in them.
    pub roots: Vec<PageId>,
    pub shared: Shared,
    /// Where files go that aren't pictures.
    pub folder: Option<PathBuf>,
    /// Bring back what the person deleted in PM.
    pub again: bool,
}

pub struct Run<'a> {
    state: &'a AppState,
    epoch: u64,
    source: &'a dyn Source,
    desk: &'a mut dyn Desk,
    tell: &'a mut dyn FnMut(&Progress),
    zone: chrono_tz::Tz,
    shared: Shared,
    roots: HashSet<PageId>,
    folder: Option<PathBuf>,
    again: bool,
    queue: VecDeque<PageId>,
    /// Everything that was ever in the queue, or was brought with its database.
    asked: HashSet<PageId>,
    /// Ids that are no page PM can see, so that it doesn't ask again.
    unknown: HashSet<PageId>,
    blocks: HashMap<PageId, Option<PageId>>,
    databases: HashMap<PageId, Value>,
    /// What ended the page while its text was being written.
    ended: Option<Fault>,
    pub progress: Progress,
}

fn date(text: &Option<String>) -> Option<DateTime<Utc>> {
    let at = DateTime::parse_from_rfc3339(text.as_deref()?).ok()?;
    Some(at.with_timezone(&Utc))
}

fn named(list: &mut Vec<Named>, title: &str, doc: Option<&Uuid>, why: Option<String>) {
    if list.len() < NAMED {
        list.push(Named {
            title: title.to_string(),
            doc: doc.map(Uuid::to_string),
            why,
        });
    }
}

/// A title PM takes, with room for the number of a part.
fn title_of(title: &str) -> String {
    let title = one_line(title);
    if title.is_empty() {
        return say("Untitled");
    }
    if title.chars().count() <= MAX_TITLE_CHARS {
        return title;
    }
    let short: String = title.chars().take(MAX_TITLE_CHARS - 12).collect();
    format!("{}…", short.trim_end())
}

/// Put the pieces of a text together, into as many texts as it takes.
fn parts_of(top: &str, pieces: Vec<String>) -> Vec<String> {
    let mut out = vec![top.to_string()];
    for piece in pieces {
        // A single piece that is too long (a list of a hundred thousand lines) is cut between its lines.
        let small = if piece.len() <= DOCUMENT_BYTES {
            vec![piece]
        } else {
            let mut small = vec![String::new()];
            for line in piece.split('\n') {
                let last = small.last_mut().expect("there is one");
                if !last.is_empty() && last.len() + line.len() > DOCUMENT_BYTES {
                    small.push(line.to_string());
                } else {
                    if !last.is_empty() {
                        last.push('\n');
                    }
                    last.push_str(line);
                }
            }
            small
        };
        for piece in small {
            let last = out.last_mut().expect("there is one");
            if last.is_empty() {
                last.push_str(&piece);
            } else if last.len() + piece.len() > DOCUMENT_BYTES {
                out.push(piece);
            } else {
                last.push_str("\n\n");
                last.push_str(&piece);
            }
        }
    }
    out
}

impl<'a> Run<'a> {
    pub fn new(
        state: &'a AppState,
        source: &'a dyn Source,
        desk: &'a mut dyn Desk,
        tell: &'a mut dyn FnMut(&Progress),
        wanted: Wanted,
    ) -> Result<Run<'a>> {
        let (epoch, zone) = {
            let conn = state.conn()?;
            (state.store_epoch(), crate::commands::resolve_zone(&conn))
        };
        Ok(Run {
            state,
            epoch,
            source,
            desk,
            tell,
            zone,
            shared: wanted.shared,
            roots: wanted.roots.into_iter().collect(),
            folder: wanted.folder,
            again: wanted.again,
            queue: VecDeque::new(),
            asked: HashSet::new(),
            unknown: HashSet::new(),
            blocks: HashMap::new(),
            databases: HashMap::new(),
            ended: None,
            progress: Progress::default(),
        })
    }

    /// Bring everything that is wanted. An error says why it ended early; what was brought stays.
    pub fn go(&mut self) -> Step<()> {
        self.begin()?;
        while let Some(id) = self.queue.pop_front() {
            self.still_ours()?;
            let title = self.title(&id);
            self.progress.now = Some(title.clone());
            (self.tell)(&self.progress);
            let pictures = self.progress.pictures;
            let done = match self.shared.met.get(&id).map(|met| met.kind) {
                Some(Kind::Database) => self.database(&id),
                _ => self.page(&id),
            };
            if done.is_err() {
                // They are in no document.
                self.progress.pictures = pictures;
            }
            self.settle(&title, done)?;
        }
        self.progress.now = None;
        if self.progress.added > 0 {
            self.mend()?;
        }
        (self.tell)(&self.progress);
        Ok(())
    }

    /// Count something as looked at, and go on where only this one went wrong.
    fn settle(&mut self, title: &str, done: Step<()>) -> Step<()> {
        match done {
            Err(Stop::This(why)) => {
                self.progress.failed_in_all += 1;
                named(&mut self.progress.failed, title, None, Some(why));
            }
            other => other?,
        }
        self.progress.done += 1;
        Ok(())
    }

    /// The vault the run began in is still open, and nobody pressed Stop.
    fn still_ours(&self) -> Step<()> {
        if self.source.stopped() {
            return Err(Stop::Pressed);
        }
        if self.state.store_epoch() != self.epoch {
            return Err(Stop::All(
                "PM's vault was closed or switched, so bringing pages over stopped.".into(),
            ));
        }
        Ok(())
    }

    fn begin(&mut self) -> Step<()> {
        // What an earlier run met and didn't get to: not everything is in Notion's list.
        let left: Vec<Entry> = record::all(&*self.state.conn()?)?
            .into_iter()
            .filter(|e| e.how == How::Named && e.kind != Kind::Row)
            .collect();
        for e in left {
            self.shared.met.entry(e.page).or_insert(Met {
                kind: e.kind,
                title: e.title,
                parent: e.parent,
                created: None,
                edited: None,
            });
        }
        let mut all: Vec<(usize, PageId)> = Vec::new();
        for (id, met) in &self.shared.met {
            // A row comes with its database, where that is shared.
            let with_table = met.kind == Kind::Row
                && met
                    .parent
                    .as_ref()
                    .is_some_and(|up| self.shared.met.contains_key(up));
            if self.wanted(id) && !with_table {
                all.push((self.shared.path(id).len(), id.clone()));
            }
        }
        // From the top down, so that a stopped run has the pages that lead to the others.
        all.sort();
        for (_, id) in all {
            self.enqueue(id);
        }
        Ok(())
    }

    fn enqueue(&mut self, id: PageId) {
        if self.asked.insert(id.clone()) {
            self.queue.push_back(id);
            self.progress.known += 1;
        }
    }

    /// Whether it lies in something the person ticked.
    fn wanted(&self, id: &PageId) -> bool {
        let mut at = id;
        for _ in 0..1000 {
            if self.roots.contains(at) {
                return true;
            }
            match self.shared.met.get(at).and_then(|met| met.parent.as_ref()) {
                Some(up) => at = up,
                None => return false,
            }
        }
        false
    }

    fn title(&self, id: &PageId) -> String {
        let title = self.shared.met.get(id).map(|met| met.title.as_str());
        title_of(title.unwrap_or_default())
    }

    // --- a page -----------------------------------------------------------------------------------

    fn page(&mut self, id: &PageId) -> Step<()> {
        let known = self.shared.met.get(id);
        // A list says all there is to know of a page but the properties of one in a database.
        let whole = known.is_some_and(|met| met.edited.is_some() && met.kind == Kind::Page);
        let mut value = Value::Null;
        if !whole {
            value = self.source.ask(&Ask::Page(id.clone()))?;
            if gone(&value) {
                return Ok(());
            }
            let met = met_page(self.source, &value, &mut self.blocks)?;
            self.shared.met.insert(id.clone(), met);
        }
        let columns = own_columns(&value);
        self.bring(id, value, &columns, Instant::now()).map(|_| ())
    }

    /// Bring one page, and say where its document is, if it has one of its own.
    fn bring(
        &mut self,
        id: &PageId,
        mut value: Value,
        columns: &[Column],
        since: Instant,
    ) -> Step<Option<String>> {
        let met = self.shared.met.get(id).cloned();
        let Some(met) = met else { return Ok(None) };
        let before = self.parts(id)?;
        let first = before.first().cloned();
        let link = |e: &Entry| Some(link_to_written(&e.doc));
        if let Some(e) = &first {
            let there = self.document(&e.doc)?.is_some();
            match e.how {
                How::Imported | How::InStep if !there && !self.again => {
                    self.progress.deleted += 1;
                    return Ok(None);
                }
                // Kept in step is somebody else's work, when there is such a thing.
                How::InStep => {
                    self.progress.same += 1;
                    return Ok(link(e));
                }
                How::Imported if there && e.edited.is_some() && e.edited == met.edited => {
                    self.progress.same += 1;
                    return Ok(link(e));
                }
                How::Inside if e.edited.is_some() && e.edited == met.edited => {
                    self.progress.inside += 1;
                    return Ok(None);
                }
                _ => {}
            }
        }

        let nodes = self.tree(id, 0)?;
        let files = has_files(&value);
        if met.kind == Kind::Row && nodes.is_empty() && !files {
            let entry = self.entry(id, &met, first.as_ref(), How::Inside)?;
            // One that had a text, and a document, keeps the document.
            let had = first.as_ref().map(|e| e.how);
            if had.is_none_or(|how| matches!(how, How::Named | How::Inside)) {
                record::put(&*self.state.conn()?, &entry)?;
                self.progress.inside += 1;
                return Ok(None);
            }
        }
        if files && since.elapsed() > FRESH {
            value = self.source.ask(&Ask::Page(id.clone()))?;
        }
        self.complete(id, &mut value)?;

        let mut missed = Missed::default();
        let title = title_of(&met.title);
        let (above, pieces) = {
            let zone = self.zone;
            let mut round = Round {
                run: self,
                page: title.clone(),
            };
            let above = Row {
                around: &mut round,
                missed: &mut missed,
                zone,
                files: true,
            }
            .above(&value, columns);
            (above, pieces(&nodes, &mut round, &mut missed))
        };
        if let Some(fault) = self.ended.take() {
            return Err(fault.into());
        }
        let mut top = self.origin(id, &met);
        if title != one_line(&met.title) && !met.title.trim().is_empty() {
            // The title was too long for one.
            top = format!("{}\n\n{top}", words(&met.title, Stands::default()));
        }
        if !above.is_empty() {
            top = format!("{top}\n\n{above}");
        }
        let texts = parts_of(&top, pieces);
        let doc = self.keep(id, &met, before, texts, &missed)?;
        Ok(doc.map(|doc| link_to_written(&doc)))
    }

    /// The line above a page: where it was, and how old it is.
    fn origin(&self, id: &PageId, met: &Met) -> String {
        let day = |at: &Option<String>| {
            date(at).map(|at| at.with_timezone(&self.zone).format("%d-%m-%Y").to_string())
        };
        let path = self.shared.path(id).join(" › ");
        let mut text = if path.is_empty() {
            say("From Notion.")
        } else {
            say_with("From Notion, in {path}.", &[("path", &path)])
        };
        if let (Some(made), Some(changed)) = (day(&met.created), day(&met.edited)) {
            text.push(' ');
            text.push_str(&say_with(
                "Made on {made}, last changed on {changed}.",
                &[("made", &made), ("changed", &changed)],
            ));
        }
        format!("*{}*", words(&text, Stands::default()))
    }

    /// The blocks of a page, with all in them.
    fn tree(&mut self, id: &PageId, deep: usize) -> std::result::Result<Vec<Node>, Fault> {
        let mut nodes = Vec::new();
        let mut from = None;
        loop {
            let answer = self.source.ask(&Ask::Inside {
                block: id.clone(),
                from: from.clone(),
            })?;
            for block in answer["results"].as_array().into_iter().flatten() {
                if !gone(block) {
                    nodes.push(self.node(block, deep)?);
                }
            }
            let next = answer["next_cursor"].as_str().map(str::to_string);
            if next.is_none() || next == from {
                return Ok(nodes);
            }
            from = next;
        }
    }

    fn node(&mut self, block: &Value, deep: usize) -> std::result::Result<Node, Fault> {
        let mut node = Node {
            block: block.clone(),
            ..Node::default()
        };
        let kind = block["type"].as_str().unwrap_or_default();
        let id = block["id"].as_str().and_then(PageId::read);
        match kind {
            "child_page" | "child_database" => {
                if let Some(id) = id {
                    node.shut = !self.child(&id, block, kind == "child_database")?;
                }
                return Ok(node);
            }
            "meeting_notes" | "transcription" => {
                let parts = &block[kind]["children"];
                for part in ["summary", "notes", "transcript"] {
                    let id = parts[format!("{part}_block_id")].as_str();
                    let Some(id) = id.and_then(PageId::read) else {
                        continue;
                    };
                    let inside = self.inside(&id, deep, &mut node.shut)?;
                    node.inside.push(Node {
                        block: serde_json::json!({ "part": part }),
                        inside,
                        shut: false,
                    });
                }
                if !node.inside.is_empty() {
                    return Ok(node);
                }
            }
            _ => {}
        }
        if let (true, Some(id)) = (block["has_children"].as_bool() == Some(true), id) {
            node.inside = self.inside(&id, deep, &mut node.shut)?;
        }
        Ok(node)
    }

    /// What is in a block. Where Notion won't say (a synced block whose original isn't shared), the page is
    /// brought without it.
    fn inside(
        &mut self,
        id: &PageId,
        deep: usize,
        shut: &mut bool,
    ) -> std::result::Result<Vec<Node>, Fault> {
        if deep >= DEEPEST {
            *shut = true;
            return Ok(Vec::new());
        }
        match self.tree(id, deep + 1) {
            Ok(nodes) => Ok(nodes),
            Err(fault) if fault.ends_it() => Err(fault),
            Err(_) => {
                *shut = true;
                Ok(Vec::new())
            }
        }
    }

    /// A page or a database that lies in the one being read. It comes too. False: it is only a view of a
    /// database that lives somewhere else.
    fn child(
        &mut self,
        id: &PageId,
        block: &Value,
        database: bool,
    ) -> std::result::Result<bool, Fault> {
        let mut blocks = std::mem::take(&mut self.blocks);
        let up = parent(self.source, &block["parent"], &mut blocks);
        self.blocks = blocks;
        let up = up?;
        let (kind, name) = if database {
            match self.source.ask(&Ask::Database(id.clone())) {
                Ok(value)
                    if value["data_sources"]
                        .as_array()
                        .is_some_and(|s| !s.is_empty()) =>
                {
                    self.databases.insert(id.clone(), value);
                }
                Err(fault) if fault.ends_it() => return Err(fault),
                _ => return Ok(false),
            }
            (Kind::Database, "child_database")
        } else {
            (Kind::Page, "child_page")
        };
        let title = block[name]["title"].as_str().unwrap_or_default();
        self.shared.met.entry(id.clone()).or_insert_with(|| Met {
            kind,
            title: one_line(title),
            parent: up,
            created: None,
            edited: None,
        });
        if self.wanted(id) {
            self.enqueue(id.clone());
        }
        Ok(true)
    }

    /// Put in what a page holds back of its longest properties.
    fn complete(&mut self, id: &PageId, page: &mut Value) -> Step<()> {
        for (name, property) in cut_short(page) {
            let kind = page["properties"][&name]["type"]
                .as_str()
                .unwrap_or_default()
                .to_string();
            let mut all = Vec::new();
            let mut from = None;
            loop {
                let answer = self.source.ask(&Ask::Property {
                    page: id.clone(),
                    property: property.clone(),
                    from: from.clone(),
                })?;
                let items = answer["results"].as_array().into_iter().flatten();
                all.extend(items.map(|item| item[&kind].clone()));
                let next = answer["next_cursor"].as_str().map(str::to_string);
                if next.is_none() || next == from {
                    break;
                }
                from = next;
            }
            let held = page["properties"][&name][&kind]
                .as_array()
                .map_or(0, Vec::len);
            if all.len() >= held {
                page["properties"][&name][&kind] = Value::Array(all);
            }
        }
        Ok(())
    }

    // --- a database -------------------------------------------------------------------------------

    fn database(&mut self, id: &PageId) -> Step<()> {
        let value = match self.databases.remove(id) {
            Some(value) => value,
            None => self.source.ask(&Ask::Database(id.clone()))?,
        };
        if gone(&value) {
            return Ok(());
        }
        let up = parent(self.source, &value["parent"], &mut self.blocks)?;
        let text = |key: &str| value[key].as_str().map(str::to_string);
        let met = Met {
            kind: Kind::Database,
            title: plain(&value["title"]),
            parent: up,
            created: text("created_time"),
            edited: text("last_edited_time"),
        };
        self.shared.met.insert(id.clone(), met.clone());
        // Its name is wanted by the rows, whose line says where they are.
        self.entry(id, &met, None, How::Named)?;

        let sources: Vec<(PageId, String)> = value["data_sources"]
            .as_array()
            .into_iter()
            .flatten()
            .filter_map(|s| {
                let name = one_line(s["name"].as_str().unwrap_or_default());
                Some((PageId::read(s["id"].as_str()?)?, name))
            })
            .collect();
        let mut missed = Missed::default();
        let mut pieces = Vec::new();
        let about = {
            let mut round = Round {
                run: self,
                page: String::new(),
            };
            super::inline::inline(&value["description"], Stands::default(), &mut round)
        };
        if !about.is_empty() {
            pieces.push(about);
        }
        for (source, name) in &sources {
            let schema = self.source.ask(&Ask::DataSource(source.clone()))?;
            let columns = columns(&schema);
            if sources.len() > 1 && !name.is_empty() {
                let name = words(
                    name,
                    Stands {
                        heading: true,
                        ..Stands::default()
                    },
                );
                pieces.push(format!("## {name}"));
            }
            pieces.extend(self.table(id, source, &columns, &mut missed)?);
        }
        let texts = parts_of(&self.origin(id, &met), pieces);
        let before = self.parts(id)?;
        if let Some(e) = before.first().filter(|e| e.how != How::Named) {
            if self.document(&e.doc)?.is_none() && !self.again {
                self.progress.deleted += 1;
                return Ok(());
            }
        }
        self.keep(id, &met, before, texts, &missed)?;
        Ok(())
    }

    /// Every row of a data source, oldest first. Notion ends such a list at ten thousand, and goes on when it
    /// is asked for those made from the last one's moment on.
    fn all_rows(&mut self, source: &PageId) -> Step<Vec<(Value, Instant)>> {
        let mut rows: Vec<(Value, Instant)> = Vec::new();
        let mut had = HashSet::new();
        let mut since: Option<String> = None;
        loop {
            let mut from = None;
            let before = rows.len();
            let cut = loop {
                let answer = self.source.ask(&Ask::Rows {
                    source: source.clone(),
                    since: since.clone(),
                    from: from.clone(),
                })?;
                for row in answer["results"].as_array().into_iter().flatten() {
                    let id = row["id"].as_str().unwrap_or_default();
                    if row["object"] == "page" && !gone(row) && had.insert(id.to_string()) {
                        rows.push((row.clone(), Instant::now()));
                    }
                }
                let next = answer["next_cursor"].as_str().map(str::to_string);
                if next.is_none() || next == from {
                    break answer["request_status"]["type"] == "incomplete";
                }
                from = next;
            };
            if !cut || rows.len() == before {
                return Ok(rows);
            }
            since = rows
                .last()
                .and_then(|(row, _)| row["created_time"].as_str().map(str::to_string));
        }
    }

    /// The rows of a data source, each with its own text brought, as one table, or more when it is long.
    fn table(
        &mut self,
        database: &PageId,
        source: &PageId,
        columns: &[Column],
        missed: &mut Missed,
    ) -> Step<Vec<String>> {
        let mut rows = self.all_rows(source)?;
        // All are known before the first is read: rows link to each other.
        for (row, _) in &rows {
            let Some(id) = row["id"].as_str().and_then(PageId::read) else {
                continue;
            };
            let text = |key: &str| row[key].as_str().map(str::to_string);
            let met = Met {
                kind: Kind::Row,
                title: rows::title(row),
                parent: Some(database.clone()),
                created: text("created_time"),
                edited: text("last_edited_time"),
            };
            self.shared.met.insert(id.clone(), met);
            if self.asked.insert(id) {
                self.progress.known += 1;
            }
        }
        let mut cells = Vec::new();
        for (row, since) in &mut rows {
            let Some(id) = row["id"].as_str().and_then(PageId::read) else {
                continue;
            };
            self.still_ours()?;
            let title = self.title(&id);
            self.progress.now = Some(title.clone());
            (self.tell)(&self.progress);
            let mut own = None;
            let pictures = self.progress.pictures;
            let done = self
                .bring(&id, row.clone(), columns, *since)
                .map(|link| own = link);
            if done.is_err() {
                self.progress.pictures = pictures;
            }
            self.settle(&title, done)?;
            self.complete(&id, row)?;
            let zone = self.zone;
            let mut round = Round {
                run: self,
                page: title,
            };
            let mut line = Row {
                around: &mut round,
                missed,
                zone,
                files: false,
            };
            cells.push(line.cells(row, columns, own.as_deref()));
            if let Some(fault) = self.ended.take() {
                return Err(fault.into());
            }
        }
        if cells.is_empty() {
            return Ok(Vec::new());
        }
        let (head, cells) = without_empty(columns, &cells);
        let mut tables = Vec::new();
        let mut some: Vec<Vec<String>> = Vec::new();
        let mut size = 0;
        for row in cells {
            let wide: usize = row.iter().map(|cell| cell.len() + 3).sum();
            if size + wide > DOCUMENT_BYTES / 2 && !some.is_empty() {
                tables.push(grid(&head, &some, head.len()));
                some.clear();
                size = 0;
            }
            size += wide;
            some.push(row);
        }
        tables.push(grid(&head, &some, head.len()));
        Ok(tables)
    }

    // --- writing ----------------------------------------------------------------------------------

    fn parts(&self, id: &PageId) -> Result<Vec<Entry>> {
        record::parts(&*self.state.conn()?, id)
    }

    fn document(&self, doc: &Uuid) -> Result<Option<i64>> {
        record::document(&*self.state.conn()?, doc)
    }

    /// A page's entry as it will be, with the name it has or gets now.
    fn entry(&self, id: &PageId, met: &Met, was: Option<&Entry>, how: How) -> Result<Entry> {
        let doc = match was {
            Some(e) => e.doc,
            None => {
                let conn = self.state.conn()?;
                record::name_for(&conn, id, met.kind, &met.title, met.parent.as_ref())?
            }
        };
        Ok(Entry {
            page: id.clone(),
            part: 1,
            kind: met.kind,
            title: met.title.clone(),
            parent: met.parent.clone(),
            doc,
            how,
            edited: met.edited.clone(),
            text: None,
        })
    }

    /// Write a page's texts: new documents, or over the ones it has. Says the name of the first.
    fn keep(
        &mut self,
        id: &PageId,
        met: &Met,
        before: Vec<Entry>,
        texts: Vec<String>,
        missed: &Missed,
    ) -> Step<Option<Uuid>> {
        let title = title_of(&met.title);
        let first = self.entry(id, met, before.first(), How::Imported)?;
        // One that only has its name can have a document all the same: PM was closed between the two.
        let was_there = match before.first() {
            Some(e) if e.how == How::Imported => self.document(&e.doc)?.is_some(),
            _ => false,
        };
        // A file that didn't come is tried again next time, whether or not the page changes.
        let edited = (!missed.0.contains_key(super::markdown::FILE))
            .then(|| met.edited.clone())
            .flatten();
        let several = texts.len() > 1;
        let called = |part: usize| {
            if several {
                format!("{title} ({part})")
            } else {
                title.clone()
            }
        };
        if was_there {
            // All of it or nothing: half a page that is new and half that is old is neither.
            let mut changes = Vec::new();
            let mut theirs = before.len() != texts.len();
            for (e, text) in before.iter().zip(&texts) {
                let Some(row) = self.document(&e.doc)? else {
                    theirs = true;
                    break;
                };
                let now = self.desk.read(row)?;
                match now.map(|now| hash_of(&now)) {
                    Some(now) if Some(&now) == e.text.as_ref() => changes.push((e, row, now, text)),
                    _ => theirs = true,
                }
            }
            if theirs {
                named(&mut self.progress.kept, &title, Some(&first.doc), None);
                return Ok(Some(first.doc));
            }
            let mut wrote = false;
            for (n, (e, row, now, text)) in changes.into_iter().enumerate() {
                let hash = hash_of(text);
                let renamed = e.title != met.title;
                if hash != now || renamed {
                    let called = called(n + 1);
                    self.desk.change(&Change {
                        id: row,
                        base: &now,
                        title: renamed.then_some(called.as_str()),
                        text,
                        at: date(&met.edited),
                    })?;
                    wrote = true;
                }
                let entry = Entry {
                    part: e.part,
                    doc: e.doc,
                    edited: edited.clone(),
                    text: Some(hash),
                    ..first.clone()
                };
                record::put(&*self.state.conn()?, &entry)?;
            }
            if wrote {
                self.progress.updated += 1;
            } else {
                self.progress.same += 1;
            }
        } else {
            let mut whole = None;
            for (n, text) in texts.iter().enumerate() {
                let doc = match (n, before.get(n)) {
                    (0, _) => first.doc,
                    (_, Some(e)) => e.doc,
                    _ => Uuid::new_v4(),
                };
                let mut entry = Entry {
                    part: n as u32 + 1,
                    doc,
                    // Not before the last part is there: until then the page is still to come.
                    edited: None,
                    text: Some(hash_of(text)),
                    ..first.clone()
                };
                if let Some(row) = self.document(&doc)? {
                    // From a run that ended just after it. If it says something else by now, it is the
                    // person's, as one they changed is.
                    let now = self.desk.read(row)?.map(|now| hash_of(&now));
                    entry.text = entry.text.filter(|text| Some(text) == now.as_ref());
                } else {
                    self.desk.create(&Arrival {
                        uuid: doc,
                        title: &called(n + 1),
                        text,
                        created_at: date(&met.created),
                        last_activity: date(&met.edited),
                    })?;
                }
                if n > 0 {
                    record::put(&*self.state.conn()?, &entry)?;
                } else {
                    whole = Some(entry);
                }
            }
            // The first is written down last, for the same reason.
            if let Some(mut entry) = whole {
                entry.edited = edited;
                record::put(&*self.state.conn()?, &entry)?;
            }
            self.progress.added += 1;
        }
        if !missed.0.is_empty() {
            let mut all = Missed(std::mem::take(&mut self.progress.missed));
            all.join(missed);
            self.progress.missed = all.0;
            named(&mut self.progress.missed_in, &title, Some(&first.doc), None);
        }
        Ok(Some(first.doc))
    }

    /// Links that still lead to Notion, to pages that are in PM by now: they came later, or in another run.
    fn mend(&mut self) -> Step<()> {
        static TO_NOTION: LazyLock<Regex> = LazyLock::new(|| {
            Regex::new(r"\]\((https://(?:[a-z0-9-]+\.)*notion\.(?:so|com|site)/[^\s)]+)\)")
                .expect("a valid pattern")
        });
        let all = record::all(&*self.state.conn()?)?;
        for e in all.iter().filter(|e| e.how == How::Imported) {
            self.still_ours()?;
            let Some(row) = self.document(&e.doc)? else {
                continue;
            };
            let Some(text) = self.desk.read(row)? else {
                continue;
            };
            let was = hash_of(&text);
            if Some(&was) != e.text.as_ref() || !text.contains("](https://") {
                continue;
            }
            let conn = self.state.conn()?;
            let new = TO_NOTION.replace_all(&text, |found: &Captures| {
                let to = PageId::in_address(&found[1]);
                let here = to.and_then(|to| {
                    let e = record::of(&conn, &to).ok()??;
                    record::document_behind(&conn, &e.doc).ok()??;
                    Some(link_to_written(&e.doc))
                });
                match here {
                    Some(here) => format!("]({here})"),
                    None => found[0].to_string(),
                }
            });
            drop(conn);
            if new == text {
                continue;
            }
            let done = self.desk.change(&Change {
                id: row,
                base: &was,
                title: None,
                text: &new,
                at: None,
            });
            match done {
                Ok(()) => record::rewritten(&*self.state.conn()?, &e.doc, &hash_of(&new))?,
                // The link leads to Notion, as it did.
                Err(Stop::This(_)) => {}
                Err(stop) => return Err(stop),
            }
        }
        Ok(())
    }
}

/// The columns of a row whose database isn't shared, by what the row itself says.
fn own_columns(page: &Value) -> Vec<Column> {
    if page["properties"]
        .as_object()
        .is_none_or(|all| all.len() < 2)
    {
        return Vec::new();
    }
    columns(page)
}

/// The world round one page, for the text that is made of it.
struct Round<'r, 'a> {
    run: &'r mut Run<'a>,
    /// What its files are put under.
    page: String,
}

impl Round<'_, '_> {
    /// What PM knows of a page, asking Notion where it has never heard of it: its list isn't whole.
    fn met(&mut self, id: &PageId) -> Option<Met> {
        let run = &mut *self.run;
        if let Some(met) = run.shared.met.get(id) {
            return Some(met.clone());
        }
        if run.ended.is_some() || run.unknown.contains(id) {
            return None;
        }
        let found = run
            .source
            .ask(&Ask::Page(id.clone()))
            .and_then(|page| met_page(run.source, &page, &mut run.blocks));
        match found {
            Ok(met) => {
                run.shared.met.insert(id.clone(), met.clone());
                Some(met)
            }
            Err(fault) => {
                if fault.ends_it() {
                    run.ended = Some(fault);
                } else {
                    run.unknown.insert(id.clone());
                }
                None
            }
        }
    }

    fn in_pm(&mut self, id: &PageId, met: Option<&Met>) -> Result<Option<Uuid>> {
        let conn = self.run.state.conn()?;
        if let Some(e) = record::of(&conn, id)? {
            if record::document_behind(&conn, &e.doc)?.is_some() {
                return Ok(Some(e.doc));
            }
            // Deleted by the person, so it doesn't come, unless they want it back.
            if e.how == How::Imported && !self.run.again {
                return Ok(None);
            }
        }
        match met {
            Some(met) if self.run.wanted(id) => {
                let up = met.parent.as_ref();
                record::name_for(&conn, id, met.kind, &met.title, up).map(Some)
            }
            _ => Ok(None),
        }
    }

    fn put_in_folder(&mut self, file: &FileRef, bytes: Option<&[u8]>) -> Option<String> {
        use super::api::Sink;
        let folder = self.run.folder.clone()?;
        let mut arriving = Arriving::new(&folder, &self.page, &file.name).ok()?;
        match bytes {
            Some(bytes) => {
                arriving.take(bytes).ok()?;
            }
            None => {
                let done = self.run.source.fetch(file.url, &mut arriving);
                self.whole(done)?;
            }
        }
        let at = arriving.done().ok()?;
        self.run.progress.files += 1;
        Some(at)
    }

    /// Whether a fetch brought all of a file. One that didn't because nothing can be reached any more ends the
    /// page, or it would be written down as brought without its files.
    fn whole(&mut self, done: std::result::Result<bool, Fault>) -> Option<bool> {
        let fault = match done {
            Ok(whole) => return Some(whole),
            Err(fault) => fault,
        };
        self.run.ended = match fault {
            Fault::Unreachable => self.run.source.ask(&Ask::Me).err().filter(Fault::ends_it),
            fault if fault.ends_it() => Some(fault),
            _ => None,
        };
        None
    }
}

impl Around for Round<'_, '_> {
    fn page(&mut self, id: &PageId, written: Option<&str>) -> Target {
        let met = self.met(id);
        let title = met
            .as_ref()
            .map(|met| met.title.clone())
            .filter(|title| !title.is_empty());
        let here = self.in_pm(id, met.as_ref()).ok().flatten();
        Target {
            title,
            address: match here {
                Some(doc) => link_to_written(&doc),
                None => written
                    .and_then(super::inline::address)
                    .unwrap_or_else(|| id.at_notion()),
            },
        }
    }

    fn file(&mut self, file: &FileRef) -> Placed {
        if self.run.ended.is_some() {
            return Placed::Nowhere;
        }
        if file.picture {
            let mut bytes = Bytes::default();
            let done = self.run.source.fetch(file.url, &mut bytes);
            match self.whole(done) {
                Some(true) => {
                    match self.run.desk.picture(&bytes.0) {
                        Ok(Some(name)) => {
                            self.run.progress.pictures += 1;
                            return Placed::Picture(name);
                        }
                        Ok(None) => {}
                        Err(_) => return Placed::Nowhere,
                    }
                    let at = self.put_in_folder(file, Some(&bytes.0));
                    return at.map_or(Placed::Nowhere, Placed::InFolder);
                }
                // Too large to show.
                Some(false) => {}
                None => return Placed::Nowhere,
            }
        }
        let at = self.put_in_folder(file, None);
        at.map_or(Placed::Nowhere, Placed::InFolder)
    }
}

#[cfg(test)]
#[path = "bring_tests.rs"]
mod tests;
