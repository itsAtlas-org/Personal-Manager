// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

//! What the person shared with PM's connection: the pages and databases it can see, and which lies in which.
//!
//! Notion's search is how one asks, and it isn't whole: a page shared a moment ago can be missing. So this is
//! what PM shows and starts from. What lies inside a page is found again when the page is read.

use std::collections::{HashMap, HashSet};

use serde_json::Value;

use super::api::{Answer, Ask, Fault, Sink};
use super::id::PageId;
use super::inline::plain;
use super::record::Kind;
use super::rows;

/// Who answers PM's questions: Notion, or a stand-in in the tests.
pub trait Source {
    fn ask(&self, ask: &Ask) -> Answer<Value>;
    fn fetch(&self, url: &str, sink: &mut dyn Sink) -> Answer<bool>;
    fn stopped(&self) -> bool;
}

/// A page or a database PM has heard of.
#[derive(Clone, Debug)]
pub struct Met {
    pub kind: Kind,
    pub title: String,
    pub parent: Option<PageId>,
    pub created: Option<String>,
    pub edited: Option<String>,
}

#[derive(Clone, Default, Debug)]
pub struct Shared {
    pub met: HashMap<PageId, Met>,
    /// As Notion gave them: changed last, first.
    order: Vec<PageId>,
}

/// Something at the top: what it lies in isn't shared.
pub struct Root {
    pub id: PageId,
    /// It and all that is known to be in it.
    pub all: Vec<PageId>,
}

fn text(value: &Value) -> Option<String> {
    value.as_str().map(str::to_string)
}

pub fn gone(value: &Value) -> bool {
    ["in_trash", "archived"]
        .iter()
        .any(|flag| value[flag].as_bool() == Some(true))
}

/// The page or the database that something lies in, through the blocks between them. `seen` keeps what was
/// asked about a block: many lie in the same one.
pub fn parent(
    source: &dyn Source,
    parent: &Value,
    seen: &mut HashMap<PageId, Option<PageId>>,
) -> Answer<Option<PageId>> {
    let of = |kind: &str| parent[kind].as_str().and_then(PageId::read);
    // A row says both, and the database is what has a document.
    if let Some(id) = of("database_id").or_else(|| of("page_id")) {
        return Ok(Some(id));
    }
    let Some(first) = of("block_id") else {
        return Ok(None);
    };
    let mut way = vec![first];
    let found = loop {
        let at = way.last().expect("it begins with one").clone();
        if let Some(known) = seen.get(&at) {
            break known.clone();
        }
        if way.len() > super::markdown::DEEPEST {
            break None;
        }
        let block = match source.ask(&Ask::Block(at)) {
            Ok(block) => block,
            Err(fault) if fault.ends_it() => return Err(fault),
            Err(_) => break None,
        };
        let up = &block["parent"];
        match ["page_id", "database_id"]
            .iter()
            .find_map(|k| up[k].as_str())
        {
            Some(id) => break PageId::read(id),
            None => match up["block_id"].as_str().and_then(PageId::read) {
                Some(next) => way.push(next),
                None => break None,
            },
        }
    };
    for at in way {
        seen.insert(at, found.clone());
    }
    Ok(found)
}

/// A page as Notion describes it.
pub fn met_page(
    source: &dyn Source,
    page: &Value,
    seen: &mut HashMap<PageId, Option<PageId>>,
) -> Answer<Met> {
    let up = parent(source, &page["parent"], seen)?;
    let row =
        page["parent"]["data_source_id"].is_string() || page["parent"]["database_id"].is_string();
    Ok(Met {
        kind: if row { Kind::Row } else { Kind::Page },
        title: rows::title(page),
        parent: up,
        created: text(&page["created_time"]),
        edited: text(&page["last_edited_time"]),
    })
}

/// Everything the key can see. `tell` hears how much there is so far.
pub fn look(source: &dyn Source, tell: &mut dyn FnMut(usize)) -> Answer<Shared> {
    let mut shared = Shared::default();
    let mut seen = HashMap::new();
    let mut from = None;
    let mut asked = HashSet::new();
    loop {
        let answer = source.ask(&Ask::Search { from: from.clone() })?;
        for one in answer["results"].as_array().into_iter().flatten() {
            if gone(one) {
                continue;
            }
            let (id, met) = match one["object"].as_str() {
                Some("page") => (one["id"].as_str(), met_page(source, one, &mut seen)?),
                Some("data_source") => (
                    one["parent"]["database_id"].as_str(),
                    Met {
                        kind: Kind::Database,
                        title: plain(&one["title"]),
                        parent: parent(source, &one["database_parent"], &mut seen)?,
                        created: text(&one["created_time"]),
                        edited: text(&one["last_edited_time"]),
                    },
                ),
                _ => continue,
            };
            let Some(id) = id.and_then(PageId::read) else {
                continue;
            };
            if shared.met.insert(id.clone(), met).is_none() {
                shared.order.push(id);
            }
        }
        tell(shared.met.len());
        from = text(&answer["next_cursor"]);
        // The same place twice would be a list without an end.
        match &from {
            Some(next) if asked.insert(next.clone()) => {}
            _ => return Ok(shared),
        }
        if source.stopped() {
            return Err(Fault::Stopped);
        }
    }
}

impl Shared {
    /// The highest thing that is known above `id`, or itself.
    pub fn top(&self, id: &PageId) -> PageId {
        let mut at = id.clone();
        let mut been = HashSet::from([at.clone()]);
        while let Some(up) = self.met.get(&at).and_then(|met| met.parent.clone()) {
            if !self.met.contains_key(&up) || !been.insert(up.clone()) {
                break;
            }
            at = up;
        }
        at
    }

    /// What is at the top, each with all in it, in the order Notion gave.
    pub fn roots(&self) -> Vec<Root> {
        let mut roots: Vec<Root> = Vec::new();
        let mut at = HashMap::new();
        for id in &self.order {
            let top = self.top(id);
            let n = *at.entry(top.clone()).or_insert_with(|| {
                roots.push(Root {
                    id: top.clone(),
                    all: vec![top.clone()],
                });
                roots.len() - 1
            });
            if *id != top {
                roots[n].all.push(id.clone());
            }
        }
        roots
    }

    /// The titles of what `id` lies in, the outermost first.
    pub fn path(&self, id: &PageId) -> Vec<String> {
        let mut path = Vec::new();
        let mut been = HashSet::from([id.clone()]);
        let mut at = id.clone();
        while let Some(up) = self.met.get(&at).and_then(|met| met.parent.clone()) {
            let Some(met) = self.met.get(&up) else { break };
            if !been.insert(up.clone()) {
                break;
            }
            path.push(met.title.clone());
            at = up;
        }
        path.reverse();
        path.retain(|title| !title.is_empty());
        path
    }
}
