// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

//! Bringing the pages of an export over: each becomes a document that waits under To review.
//!
//! **It can end at any moment and go on later.** What a page's document is called follows from the page
//! ([`super::id`]), so a page whose document is in PM is passed over, whatever the person has made of it since.
//! Nothing that is in PM already is ever changed.
//!
//! **A page's text is somebody's text.** It is stored and shown, and nothing in it tells PM to do anything.

use std::path::{Path, PathBuf};

use chrono::{DateTime, NaiveDateTime, Utc};
use rusqlite::{Connection, OptionalExtension};
use serde::{Deserialize, Serialize};
use uuid::Uuid;

use super::export::{Export, Sheet};
use super::files::Arriving;
use super::inline::{inline, one_line, words, Stands};
use super::markdown::{above, name_in, pieces, Around, Missed, Placed, RowIs, Target};
use super::page::{Page, Property};
use crate::app_language::{say, say_with};
use crate::error::Result;
use crate::ingest::edit::{link_to_written, written_source_id, Arrival, MAX_TITLE_CHARS};
use crate::AppState;

/// A document is cut here, well under the most one can be saved with.
const DOCUMENT_BYTES: usize = 1024 * 1024;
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

impl From<crate::error::Error> for Stop {
    fn from(e: crate::error::Error) -> Stop {
        Stop::All(e.to_string())
    }
}

type Step<T> = std::result::Result<T, Stop>;

/// PM's side: what writes documents. The tests have a stand-in, since writing needs PM's engine.
pub trait Desk {
    fn create(&mut self, arrival: &Arrival) -> Step<()>;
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
    /// Pages that were looked at, of those that are wanted.
    pub done: usize,
    pub known: usize,
    /// The one that is being read.
    pub now: Option<String>,
    pub added: usize,
    /// In PM already.
    pub same: usize,
    /// Rows that are only in their database's table: they have no text of their own.
    pub inside: usize,
    pub pictures: usize,
    pub files: usize,
    pub failed: Vec<Named>,
    pub failed_in_all: usize,
    /// Files that pages name and that aren't in the export.
    pub missed: usize,
    pub missed_in: Vec<Named>,
}

/// What a run is given.
pub struct Wanted<'a> {
    pub export: &'a Export,
    /// The pages that were ticked. Everything in them comes too.
    pub roots: Vec<usize>,
    /// Where files go that aren't pictures.
    pub folder: Option<PathBuf>,
    pub stopped: &'a dyn Fn() -> bool,
}

pub struct Run<'a> {
    state: &'a AppState,
    epoch: u64,
    desk: &'a mut dyn Desk,
    tell: &'a mut dyn FnMut(&Progress),
    zone: chrono_tz::Tz,
    wanted: Wanted<'a>,
    /// What ended the page while its text was being written.
    ended: Option<Stop>,
    pub progress: Progress,
}

/// The document with this name, if it is in PM.
pub fn document(conn: &Connection, doc: &Uuid) -> Result<Option<i64>> {
    let found = conn.query_row(
        "SELECT id FROM documents WHERE source_id = ?1",
        [written_source_id(doc)],
        |r| r.get(0),
    );
    Ok(found.optional()?)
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
pub fn title_of(title: &str) -> String {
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
        desk: &'a mut dyn Desk,
        tell: &'a mut dyn FnMut(&Progress),
        wanted: Wanted<'a>,
    ) -> Result<Run<'a>> {
        let (epoch, zone) = {
            let conn = state.conn()?;
            (state.store_epoch(), crate::commands::resolve_zone(&conn))
        };
        Ok(Run {
            state,
            epoch,
            desk,
            tell,
            zone,
            wanted,
            ended: None,
            progress: Progress::default(),
        })
    }

    /// Bring everything that is wanted. An error says why it ended early; what was brought stays.
    pub fn go(&mut self) -> Step<()> {
        let export = self.wanted.export;
        let mut all: Vec<(usize, &str, usize)> = (0..export.sheets.len())
            .filter(|&n| self.wanted.roots.contains(&export.root(n)))
            .map(|n| (export.path(n).len(), export.sheets[n].place.as_str(), n))
            .collect();
        // From the top down, so that a stopped run has the pages that lead to the others.
        all.sort_unstable();
        self.progress.known = all.len();
        for (_, _, n) in all {
            self.still_ours()?;
            let title = title_of(&export.sheets[n].title);
            self.progress.now = Some(title.clone());
            (self.tell)(&self.progress);
            let pictures = self.progress.pictures;
            match self.bring(n, &title) {
                Err(Stop::This(why)) => {
                    // They are in no document.
                    self.progress.pictures = pictures;
                    self.progress.failed_in_all += 1;
                    named(&mut self.progress.failed, &title, None, Some(why));
                }
                other => other?,
            }
            self.progress.done += 1;
        }
        self.progress.now = None;
        (self.tell)(&self.progress);
        Ok(())
    }

    /// The vault the run began in is still open, and nobody pressed Stop.
    fn still_ours(&self) -> Step<()> {
        if (self.wanted.stopped)() {
            return Err(Stop::Pressed);
        }
        if self.state.store_epoch() != self.epoch {
            return Err(Stop::All(
                "PM's vault was closed or switched, so bringing pages over stopped.".into(),
            ));
        }
        Ok(())
    }

    fn in_pm(&self, doc: &Uuid) -> Result<bool> {
        Ok(document(&*self.state.conn()?, doc)?.is_some())
    }

    fn bring(&mut self, n: usize, title: &str) -> Step<()> {
        let export = self.wanted.export;
        let sheet = &export.sheets[n];
        if sheet.only_in.is_some() {
            self.progress.inside += 1;
            return Ok(());
        }
        let doc = export.document(n, 1);
        if self.in_pm(&doc)? {
            self.progress.same += 1;
            return Ok(());
        }
        let page = export.page(n).map_err(|e| Stop::This(e.to_string()))?;
        let mut missed = Missed::default();
        let (top, pieces) = self.text(n, title, &page, &mut missed);
        if let Some(stop) = self.ended.take() {
            return Err(stop);
        }
        let texts = parts_of(&top, pieces);
        let moment = |at: Option<NaiveDateTime>| -> Option<DateTime<Utc>> {
            let at = at?.and_local_timezone(self.zone).earliest()?;
            Some(at.with_timezone(&Utc))
        };
        let created_at = moment(sheet.created);
        let last_activity = moment(sheet.edited).or(created_at);
        // The first part comes last: it says that the page is there.
        for (at, text) in texts.iter().enumerate().rev() {
            let uuid = export.document(n, at + 1);
            if at > 0 && self.in_pm(&uuid)? {
                continue;
            }
            let title = match texts.len() {
                1 => title.to_string(),
                _ => format!("{title} ({})", at + 1),
            };
            self.desk.create(&Arrival {
                uuid,
                title: &title,
                text,
                created_at,
                last_activity,
            })?;
        }
        self.progress.added += 1;
        if missed.0 > 0 {
            self.progress.missed += missed.0;
            named(&mut self.progress.missed_in, title, Some(&doc), None);
        }
        Ok(())
    }

    /// What goes above a page, and the page.
    fn text(
        &mut self,
        n: usize,
        title: &str,
        page: &Page,
        missed: &mut Missed,
    ) -> (String, Vec<String>) {
        let whole = one_line(&self.wanted.export.sheets[n].title);
        let origin = self.origin(n);
        let mut round = Round {
            run: self,
            n,
            folder: title,
        };
        let mut top = Vec::new();
        if title != whole && !whole.is_empty() {
            // The title was too long for one.
            top.push(words(&whole, Stands::default()));
        }
        top.push(origin);
        top.push(inline(&page.about, Stands::default(), &mut round, missed));
        top.push(above(&page.properties, &mut round, missed));
        top.retain(|text| !text.is_empty());
        (top.join("\n\n"), pieces(&page.blocks, &mut round, missed))
    }

    /// The line above a page: where it was.
    fn origin(&self, n: usize) -> String {
        let export = self.wanted.export;
        let mut path: Vec<String> = (export.path(n).into_iter().skip(1))
            .map(|up| title_of(&export.sheets[up].title))
            .collect();
        path.reverse();
        let text = match path.is_empty() {
            true => say("From Notion."),
            false => say_with("From Notion, in {path}.", &[("path", &path.join(" › "))]),
        };
        format!("*{}*", words(&text, Stands::default()))
    }
}

/// The world round one page, for the text that is made of it.
struct Round<'r, 'a> {
    run: &'r mut Run<'a>,
    n: usize,
    /// What its files are put under.
    folder: &'r str,
}

impl Round<'_, '_> {
    fn put_in_folder(&mut self, folder: &Path, place: &str) -> Result<String> {
        let mut arriving = Arriving::new(folder, self.folder, &name_in(place))?;
        let archive = &self.run.wanted.export.archive;
        archive.read(place, |from| arriving.take(from))?;
        arriving.done()
    }

    fn end(&mut self, why: Stop) -> Placed {
        self.run.ended.get_or_insert(why);
        Placed::Nowhere
    }
}

impl Around for Round<'_, '_> {
    fn page(&mut self, at: &str) -> Option<Target> {
        let export = self.run.wanted.export;
        let to = export.named(self.n, at)?;
        let Sheet { title, .. } = &export.sheets[to];
        Some(Target {
            title: title_of(title),
            address: link_to_written(&export.document(export.holder(to), 1)),
        })
    }

    fn row(&mut self, at: &str) -> RowIs {
        let export = self.run.wanted.export;
        let Some(to) = export.named(self.n, at) else {
            return RowIs::Elsewhere;
        };
        if export.sheets[to].only_in.is_none() {
            return RowIs::Document(link_to_written(&export.document(to, 1)));
        }
        match export.page(to) {
            Ok(page) => RowIs::Only(page.properties),
            Err(_) => RowIs::Elsewhere,
        }
    }

    fn properties(&mut self, at: &str) -> Vec<Property> {
        let export = self.run.wanted.export;
        let page = export.named(self.n, at).map(|to| export.page(to));
        page.and_then(Result::ok)
            .map_or_else(Vec::new, |page| page.properties)
    }

    fn file(&mut self, at: &str, picture: bool) -> Placed {
        if self.run.ended.is_some() {
            return Placed::Nowhere;
        }
        let export = self.run.wanted.export;
        let from = &export.sheets[self.n].place;
        let Some(place) = export.archive.find(from, at) else {
            return Placed::Nowhere;
        };
        if picture {
            let most = crate::pictures::MAX_BYTES as usize;
            let bytes = match export.archive.bytes(place, most) {
                Ok(bytes) => bytes,
                Err(e) => return self.end(Stop::This(e.to_string())),
            };
            // One that is too large to show, or of a kind PM can't show, is a file like any other.
            let kept = bytes.map(|bytes| self.run.desk.picture(&bytes));
            match kept.transpose() {
                Ok(Some(Some(name))) => {
                    self.run.progress.pictures += 1;
                    return Placed::Picture(name);
                }
                Ok(_) => {}
                Err(e) => return self.end(e.into()),
            }
        }
        let Some(folder) = self.run.wanted.folder.clone() else {
            let why = "Choose a folder for the files first.";
            return self.end(Stop::All(why.into()));
        };
        match self.put_in_folder(&folder, place) {
            Ok(path) => {
                self.run.progress.files += 1;
                Placed::InFolder(path)
            }
            Err(e) => self.end(Stop::All(format!(
                "PM couldn't put a file into the folder for the files: {e}"
            ))),
        }
    }
}

#[cfg(test)]
#[path = "bring_tests.rs"]
mod tests;
