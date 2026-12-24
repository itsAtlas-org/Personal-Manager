// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

//! Labels under labels (v68).
//!
//! **A label's name is its whole path.** "Friends/University/Photography" is one label with one name, and
//! `parent_id` says which label it sits under: its name is then always that label's name, a "/", and a short
//! name of its own. So everything that knows a label by its name (the groups at Google, the lists at Apple,
//! the agreed copies, merges, Undo) needs no word for sublabels: to move one is to rename it, and to rename
//! one is to rename every label below it, all by the one path a rename takes ([`Tree::commit`]).
//!
//! **A "/" alone makes no sublabel.** A label with one in its name and no parent is an ordinary label. Only a
//! label that is new, or has just been given its name, is put under another by what its name says
//! ([`Tree::parent_named`]); one that was there before is the user's to put under another.
//!
//! A change is worked out whole on a copy of the labels ([`Tree`]) before any of it is written, so one that
//! can't be done changes nothing, and what it would do can be asked first ([`preview`]). A change the user
//! asks for is refused when a name is taken or too long. One that follows from something already done (a
//! parent deleted or merged in PM, or renamed at a provider) can't be: the sublabel that can't follow stays
//! as it was, by its full name, as an ordinary label.
//!
//! No refusal says a label's name (I-40): which name is taken is [`Preview::clash`], for the page to say.

use std::collections::{BTreeMap, HashMap, HashSet};

use rusqlite::{params, Connection};
use serde::{Deserialize, Serialize};

use super::fold::fold_key;
use super::{
    carriers_of, check_len, clean_label_name, label_people_saying, new_ident, now, outbox, refuse,
    require_transaction, touch_people,
};
use crate::contacts_accounts::{self, Acct, AcctKey};
use crate::contacts_sync::groups;
use crate::error::Result;

const SEPARATOR: char = '/';

/// The ids of a label and every label below it, to be put after an SQL `IN`: the label's id is its one
/// parameter. `UNION`, not `UNION ALL`, so rows that went round in a ring would still end.
pub(crate) const WITHIN: &str = "(WITH RECURSIVE within(id) AS (SELECT ? UNION \
     SELECT l.id FROM contact_labels l JOIN within w ON l.parent_id = w.id) SELECT id FROM within)";

fn join(parent: &str, short: &str) -> String {
    format!("{parent}{SEPARATOR}{short}")
}

/// What `name` is called under a label called `parent`: the rest of it, or `None` for a name that isn't
/// under that one. Compared folded, so "friends/Hiking" is under "Friends".
fn under<'a>(name: &'a str, parent: &str) -> Option<&'a str> {
    let key = fold_key(parent);
    let mut cuts = name.match_indices(SEPARATOR);
    let (at, _) = cuts.find(|(at, _)| fold_key(&name[..*at]) == key)?;
    let short = name[at + 1..].trim();
    (!short.is_empty()).then_some(short)
}

#[derive(Clone)]
struct Node {
    name: String,
    parent: Option<i64>,
    /// People added to a label under this one get this one too.
    inherit: bool,
}

/// Every label and where it sits, and what a change makes of them. Holds names, so it derives no `Debug`.
pub(crate) struct Tree {
    nodes: BTreeMap<i64, Node>,
    /// The labels as they were read.
    was: BTreeMap<i64, Node>,
    /// The labels a provider has just named itself: a parent's new name doesn't carry down to them.
    named_there: HashSet<i64>,
    /// The name that was taken, when a change was refused for one.
    clash: Option<String>,
}

/// Which accounts are owed the new names.
#[derive(Clone, Copy)]
pub(crate) enum Tell<'a> {
    /// All: the change is the user's own, made in PM.
    Everyone,
    /// It follows from a rename made in this account: this one, and those of other providers, which is
    /// where the rename itself goes ([`outbox::queue_label_rename_elsewhere`]).
    After(Acct<'a>),
}

impl Tree {
    pub(crate) fn load(conn: &Connection) -> Result<Tree> {
        let mut stmt = conn.prepare("SELECT id, name, parent_id, inherit FROM contact_labels")?;
        let nodes = stmt
            .query_map([], |r| {
                let node = Node {
                    name: r.get(1)?,
                    parent: r.get(2)?,
                    inherit: r.get(3)?,
                };
                Ok((r.get(0)?, node))
            })?
            .collect::<std::result::Result<BTreeMap<i64, Node>, _>>()?;
        Ok(Tree {
            was: nodes.clone(),
            nodes,
            named_there: HashSet::new(),
            clash: None,
        })
    }

    fn node(&self, id: i64) -> Result<&Node> {
        self.nodes
            .get(&id)
            .ok_or_else(|| refuse("That label isn't in PM any more."))
    }

    fn by_key(&self, key: &str) -> Option<i64> {
        let mut nodes = self.nodes.iter();
        nodes
            .find(|(_, n)| fold_key(&n.name) == key)
            .map(|(id, _)| *id)
    }

    fn children(&self, id: i64) -> Vec<i64> {
        let nodes = self.nodes.iter();
        nodes
            .filter(|(_, n)| n.parent == Some(id))
            .map(|(id, _)| *id)
            .collect()
    }

    /// Whether `id` is `top` or below it.
    fn is_within(&self, id: i64, top: i64) -> bool {
        let mut seen = HashSet::new();
        let mut at = Some(id);
        while let Some(id) = at.filter(|id| seen.insert(*id)) {
            if id == top {
                return true;
            }
            at = self.nodes.get(&id).and_then(|n| n.parent);
        }
        false
    }

    /// A label's own name: without its parent's, for one that has a parent.
    fn short(&self, id: i64) -> &str {
        let Some(node) = self.nodes.get(&id) else {
            return "";
        };
        let parent = node.parent.and_then(|p| self.nodes.get(&p));
        parent
            .and_then(|p| under(&node.name, &p.name))
            .unwrap_or(&node.name)
    }

    /// The label a name of its own accord puts it under, and the name it then has: everything before the last
    /// "/" is that label's whole name. `typed`: spaces around that "/" are a way of typing it; in a name a
    /// provider gave, they are part of the name.
    fn parent_named(&self, name: &str, typed: bool) -> Option<(i64, String)> {
        let (before, short) = name.rsplit_once(SEPARATOR)?;
        let (key, short) = (fold_key(before), short.trim());
        if key.is_empty() || short.is_empty() {
            return None;
        }
        let parent = self.by_key(&key)?;
        let whole = join(&self.nodes[&parent].name, short);
        (typed || fold_key(&whole) == fold_key(name)).then_some((parent, whole))
    }

    /// Put a label under `parent` (or at the top), by the whole name `name`, and rename every label below it
    /// with it. Nothing changes unless all of it can.
    fn place(&mut self, id: i64, parent: Option<i64>, name: String) -> Result<()> {
        let mut names = vec![(id, name)];
        let mut at = 0;
        let mut seen = HashSet::from([id]);
        while let Some((up, whole)) = names.get(at).cloned() {
            for child in self.children(up) {
                if !self.named_there.contains(&child) && seen.insert(child) {
                    names.push((child, join(&whole, self.short(child))));
                }
            }
            at += 1;
        }
        let held: HashMap<String, i64> = {
            let others = self.nodes.iter().filter(|(id, _)| !seen.contains(id));
            others.map(|(id, n)| (fold_key(&n.name), *id)).collect()
        };
        let mut taken = HashSet::new();
        for (n, (_, name)) in names.iter().enumerate() {
            check_len("label name", name)?;
            let key = fold_key(name);
            // As that label is written, not as this one would be.
            let there = held.get(&key).map(|id| self.nodes[id].name.clone());
            if there.is_some() || !taken.insert(key) {
                self.clash = Some(there.unwrap_or_else(|| name.clone()));
                return Err(refuse(if n == 0 {
                    "A label with that name already exists."
                } else {
                    "A label below this one would get the name of a label that already exists."
                }));
            }
        }
        for (id, name) in names {
            if let Some(node) = self.nodes.get_mut(&id) {
                node.name = name;
            }
        }
        if let Some(node) = self.nodes.get_mut(&id) {
            node.parent = parent;
        }
        Ok(())
    }

    /// [`Self::place`], for a change that can't be refused: a label that can't go there stays what it is
    /// called, as an ordinary label, and those below it with it. Says whether it went.
    fn place_or_leave(&mut self, id: i64, parent: Option<i64>, name: String) -> bool {
        let went = self.place(id, parent, name).is_ok();
        if let Some(node) = self.nodes.get_mut(&id).filter(|_| !went) {
            node.parent = None;
        }
        went
    }

    /// Rename a label by what was typed for it: a sublabel's own name (its whole name will do too), or, for one
    /// at the top, a name that may put it under another.
    fn rename(&mut self, id: i64, typed: &str) -> Result<()> {
        let typed = clean_label_name(typed)?;
        let node = self.node(id)?.clone();
        if let Some(up) = node.parent.and_then(|p| self.nodes.get(&p)) {
            let up = up.name.clone();
            let own = under(&typed, &up).unwrap_or(&typed);
            if own.contains(SEPARATOR) && own != self.short(id) {
                return Err(refuse(NO_SEPARATOR));
            }
            let name = join(&up, own);
            return self.place(id, node.parent, name);
        }
        let key = fold_key(&typed);
        if key != fold_key(&node.name) && self.by_key(&key).is_none() {
            if let Some((parent, name)) = self.parent_named(&typed, true) {
                if !self.is_within(parent, id) {
                    return self.place(id, Some(parent), name);
                }
            }
        }
        self.place(id, None, typed)
    }

    /// Put a label under `parent`, or at the top, by its own name.
    fn go_under(&mut self, id: i64, parent: Option<i64>) -> Result<()> {
        let node = self.node(id)?.clone();
        if node.parent == parent {
            return Ok(());
        }
        let Some(up) = parent else {
            let name = self.short(id).to_string();
            return self.place(id, None, name);
        };
        if self.is_within(up, id) {
            return Err(refuse(
                "A label can't go under itself, or under a label below it.",
            ));
        }
        let up = self.node(up)?.name.clone();
        // "Friends/Hiking" at the top, from before labels could go under others, is already called what it is
        // called under "Friends".
        let own = match node.parent {
            Some(_) => self.short(id),
            None => under(&node.name, &up).unwrap_or(&node.name),
        };
        let name = join(&up, own);
        self.place(id, parent, name)
    }

    /// Take a label out, and put its direct sublabels where it was.
    fn lift(&mut self, id: i64) -> Vec<Sublabel> {
        self.hand_over(id, |node, _| node.parent)
    }

    /// Take a label out, and put its direct sublabels under the one `heir` says (or at the top).
    fn hand_over(&mut self, id: i64, heir: impl Fn(&Node, &Tree) -> Option<i64>) -> Vec<Sublabel> {
        let children = self.children(id);
        let own: Vec<String> = children
            .iter()
            .map(|c| self.short(*c).to_string())
            .collect();
        let Some(node) = self.nodes.remove(&id) else {
            return Vec::new();
        };
        let heir = heir(&node, self).and_then(|p| Some((p, self.nodes.get(&p)?.name.clone())));
        let mut out = Vec::new();
        for (child, short) in children.into_iter().zip(own) {
            let (parent, name) = match &heir {
                Some((p, up)) => (Some(*p), join(up, &short)),
                None => (None, short.clone()),
            };
            let went = self.place_or_leave(child, parent, name);
            out.push(Sublabel {
                id: child,
                short,
                parent: self.nodes[&child].parent,
                left_as: self.short(child).to_string(),
                went,
            });
        }
        out
    }

    /// Write what has changed: the new names, with everyone who carries those labels, what each account is
    /// owed for them, and the agreed copies of its contacts; and which label is under which. `hushed`: labels
    /// that only took their parent's spelling of a name a provider gave them, which nobody is told of. The
    /// transaction is the caller's. Says whether anything changed.
    fn commit(self, tx: &Connection, tell: Tell, hushed: &HashSet<i64>) -> Result<bool> {
        require_transaction(tx)?;
        let before = |id: &i64| self.was.get(id);
        let renamed: Vec<(i64, &str, &str)> = self
            .nodes
            .iter()
            .filter_map(|(id, n)| Some((*id, &*before(id)?.name, &*n.name)))
            .filter(|(_, was, name)| was != name)
            .collect();
        // One may take the name another is leaving, so all of them leave theirs first. (No label's own key
        // can have this character: `clean_text` takes it out.)
        for (id, ..) in &renamed {
            tx.execute(
                "UPDATE contact_labels SET name_key = char(31) || id WHERE id = ?1",
                params![id],
            )?;
        }
        let mut carriers = Vec::new();
        for (id, _, name) in &renamed {
            tx.execute(
                "UPDATE contact_labels SET name = ?2, name_key = ?3 WHERE id = ?1",
                params![id, name, fold_key(name)],
            )?;
            carriers.extend(carriers_of(tx, *id)?);
        }
        carriers.sort_unstable();
        carriers.dedup();
        touch_people(tx, &carriers)?;
        for (id, was, name) in &renamed {
            if hushed.contains(id) && fold_key(was) == fold_key(name) {
                continue;
            }
            // Each account's group is owed the new name (sent when the account is sending); the name it has
            // now is remembered, so a listing that only moved the group's version can't undo the rename.
            match tell {
                Tell::Everyone => outbox::queue_label_rename(tx, *id, was)?,
                Tell::After(acct) => outbox::queue_label_rename_after(tx, *id, acct, was)?,
            }
        }
        // The agreed copy of each contact's lists names labels, so it is renamed with them.
        let names = renamed
            .iter()
            .map(|(_, was, name)| (fold_key(was), name.to_string()));
        groups::rename_all_agreed(tx, None, &names.collect())?;
        let mut moved = false;
        for (id, node) in &self.nodes {
            if before(id).is_some_and(|was| was.parent != node.parent) {
                tx.execute(
                    "UPDATE contact_labels SET parent_id = ?2 WHERE id = ?1",
                    params![id, node.parent],
                )?;
                moved = true;
            }
        }
        Ok(moved || !renamed.is_empty())
    }

    /// [`Self::commit`] for what the user did.
    fn save(self, tx: &Connection) -> Result<()> {
        self.commit(tx, Tell::Everyone, &HashSet::new()).map(drop)
    }
}

const NO_SEPARATOR: &str = "The name of a label under another one can't have a / in it.";

/// A direct sublabel of a label that went, and where that left it.
pub(crate) struct Sublabel {
    pub(crate) id: i64,
    /// Its own name, under the label that went.
    short: String,
    /// The label it was left under, and its own name there.
    parent: Option<i64>,
    left_as: String,
    /// `false`: it couldn't, and kept its whole name.
    went: bool,
}

// --- making, renaming, moving ---------------------------------------------------------------------------

/// Make a label under `parent`, by its own name; or, with none, by a name that may itself put it under one
/// (`typed`: see [`Tree::parent_named`]).
pub(crate) fn create_in(
    tx: &Connection,
    name: &str,
    parent: Option<i64>,
    typed: bool,
) -> Result<i64> {
    require_transaction(tx)?;
    let name = clean_label_name(name)?;
    let tree = Tree::load(tx)?;
    let (parent, name) = match parent {
        Some(up) if name.contains(SEPARATOR) => {
            tree.node(up)?;
            return Err(refuse(NO_SEPARATOR));
        }
        Some(up) => (Some(up), join(&tree.node(up)?.name, &name)),
        None if tree.by_key(&fold_key(&name)).is_some() => (None, name),
        None => match tree.parent_named(&name, typed) {
            Some((up, name)) => (Some(up), name),
            None => (None, name),
        },
    };
    add(tx, &tree, parent, &name)
}

/// Make a label at the top, whatever its name says: a provider's, until all of its groups have been read
/// ([`settle_in`]).
pub(crate) fn create_alone_in(tx: &Connection, name: &str) -> Result<i64> {
    require_transaction(tx)?;
    add(tx, &Tree::load(tx)?, None, &clean_label_name(name)?)
}

fn add(tx: &Connection, tree: &Tree, parent: Option<i64>, name: &str) -> Result<i64> {
    check_len("label name", name)?;
    let key = fold_key(name);
    if tree.by_key(&key).is_some() {
        return Err(refuse("A label with that name already exists."));
    }
    tx.execute(
        "INSERT INTO contact_labels(uid, name, name_key, created_at, parent_id) \
         VALUES (?1, ?2, ?3, ?4, ?5)",
        params![new_ident()?, name, key, now(tx)?, parent],
    )?;
    Ok(tx.last_insert_rowid())
}

/// Rename a label and every label below it. A sublabel is given its own name; one at the top may be put under
/// another by its new name, as a new one is.
pub(crate) fn rename_in(tx: &Connection, label: i64, name: &str) -> Result<()> {
    let mut tree = Tree::load(tx)?;
    tree.rename(label, name)?;
    tree.save(tx)
}

/// Put a label under another, or (`None`) at the top. It keeps its own name, so it and every label below it are
/// renamed.
pub fn move_label(conn: &Connection, label: i64, parent: Option<i64>) -> Result<()> {
    super::in_tx(conn, |tx| {
        let mut tree = Tree::load(tx)?;
        tree.go_under(label, parent)?;
        tree.save(tx)
    })
}

/// Say whether people added to a label below this one get this one too. Adds nobody by itself.
pub fn set_inherit(conn: &Connection, label: i64, on: bool) -> Result<()> {
    let found = conn.execute(
        "UPDATE contact_labels SET inherit = ?2 WHERE id = ?1",
        params![label, on],
    )?;
    if found == 0 {
        return Err(refuse("That label isn't in PM any more."));
    }
    Ok(())
}

/// The labels just made (`new`) that have no parent yet, put under the one their name says: a file, like a
/// provider, may name a label before the one it goes under.
pub(crate) fn place_new_in(tx: &Connection, new: &[i64]) -> Result<()> {
    let mut tree = Tree::load(tx)?;
    let new: HashSet<i64> = new.iter().copied().collect();
    tree.find_places(&new, &new);
    tree.save(tx)
}

// --- a label gone ------------------------------------------------------------------------------------------

/// What a label's going makes of its sublabels: worked out while it is there, and written once it isn't
/// ([`Orphans::settle`]), since one of them may take its name.
pub(crate) struct Orphans {
    tree: Tree,
    sublabels: Vec<Sublabel>,
}

impl Orphans {
    /// The label has gone: its sublabels go where they were to go.
    pub(crate) fn settle(self, tx: &Connection) -> Result<Vec<Sublabel>> {
        self.tree.save(tx)?;
        Ok(self.sublabels)
    }
}

/// The label is about to be deleted: its direct sublabels go up to its own parent, or to the top.
pub(crate) fn orphans_of(conn: &Connection, label: i64) -> Result<Orphans> {
    let mut tree = Tree::load(conn)?;
    let sublabels = tree.lift(label);
    Ok(Orphans { tree, sublabels })
}

/// `label` is about to go, merged into `kept`: its direct sublabels are the kept one's now. The kept one stays
/// what it is called, whatever it was under: that name is the one the merge was asked about.
pub(crate) fn orphans_merged(conn: &Connection, label: i64, kept: i64) -> Result<Orphans> {
    let mut tree = Tree::load(conn)?;
    if tree.is_within(kept, label) {
        // It was below the one that goes: it stays under what that one was under, if it still reads so.
        let up = tree.nodes.get(&label).and_then(|n| n.parent);
        let named_so = |up: &i64| {
            let up = tree.nodes.get(up);
            up.is_some_and(|up| under(&tree.nodes[&kept].name, &up.name).is_some())
        };
        let up = up.filter(named_so);
        if let Some(node) = tree.nodes.get_mut(&kept) {
            node.parent = up;
        }
    }
    let sublabels = tree.hand_over(label, |_, _| Some(kept));
    Ok(Orphans { tree, sublabels })
}

/// Where a deleted label was, for its Undo.
pub(crate) struct Spot {
    parent: Option<i64>,
    short: String,
    name: String,
    pub(crate) inherit: bool,
}

pub(crate) fn spot_of(conn: &Connection, label: i64) -> Result<Spot> {
    let tree = Tree::load(conn)?;
    let node = tree.node(label)?;
    Ok(Spot {
        parent: node.parent,
        short: tree.short(label).to_string(),
        name: node.name.clone(),
        inherit: node.inherit,
    })
}

impl Spot {
    /// Where the label goes back, and by what name: under the label it was under, whatever that is called
    /// now; or at the top, by the whole name it had, once that label is gone.
    pub(crate) fn now(&self, conn: &Connection) -> Result<(Option<i64>, String)> {
        let tree = Tree::load(conn)?;
        let up = self.parent.and_then(|p| Some((p, tree.nodes.get(&p)?)));
        let back = up.map(|(p, up)| (Some(p), join(&up.name, &self.short)));
        let fits = back.filter(|(_, name)| check_len("label name", name).is_ok());
        Ok(fits.unwrap_or_else(|| (None, self.name.clone())))
    }
}

/// `label` is back. It goes to its `spot`, if it was made anew meanwhile and is nowhere; and so do its
/// `sublabels` that are still where its going left them, wherever there is still room for their names.
pub(crate) fn reunite_in(
    tx: &Connection,
    label: i64,
    (parent, name): (Option<i64>, String),
    sublabels: &[Sublabel],
) -> Result<()> {
    let mut tree = Tree::load(tx)?;
    let alone = tree.node(label)?.parent.is_none();
    if let Some(up) = parent.filter(|up| alone && !tree.is_within(*up, label)) {
        // (Its name may be taken by now. Then it stays as it is.)
        let _ = tree.place(label, Some(up), name);
    }
    for sub in sublabels {
        let stayed = tree
            .nodes
            .get(&sub.id)
            .is_some_and(|n| n.parent == sub.parent && tree.short(sub.id) == sub.left_as);
        if stayed && !tree.is_within(label, sub.id) {
            let name = join(&tree.node(label)?.name, &sub.short);
            let _ = tree.place(sub.id, Some(label), name);
        }
    }
    tree.save(tx)
}

// --- what a provider's groups say ---------------------------------------------------------------------------

/// What reading an account's groups did to the labels.
#[derive(Default)]
pub(crate) struct Came {
    /// The labels made for a group, and those a group gave another name: each goes under the label its name
    /// says, or comes out from under one it no longer names.
    pub(crate) new: HashSet<i64>,
    /// The labels a group renamed (even if only in how the name is written), and the name each had.
    pub(crate) renamed: BTreeMap<i64, String>,
}

/// Put the labels in order once all of an account's groups have been read, so the order they came in says
/// nothing: every label below a renamed one follows it, and each new or renamed one finds its parent.
/// `earlier` are those that came before in the same pass and may have met no parent yet. A label that was
/// there before the pass is never put under another here, whatever it is called.
pub(crate) fn settle_in(
    tx: &Connection,
    acct: Acct,
    came: &Came,
    earlier: &HashSet<i64>,
) -> Result<bool> {
    if came.new.is_empty() && came.renamed.is_empty() {
        return Ok(false);
    }
    let mut tree = Tree::load(tx)?;
    // (One only written another way there still goes with its parent.)
    tree.named_there = came.new.clone();
    for (&id, was) in &came.renamed {
        let Some(name) = tree.nodes.get(&id).map(|n| n.name.clone()) else {
            continue;
        };
        for child in tree.children(id) {
            if !tree.named_there.contains(&child) {
                let own = under(&tree.nodes[&child].name, was).map(str::to_string);
                let own = own.unwrap_or_else(|| tree.short(child).to_string());
                tree.place_or_leave(child, Some(id), join(&name, &own));
            }
        }
    }
    tree.named_there.clear();
    let all: HashSet<i64> = came.new.union(earlier).copied().collect();
    // (One renamed again since the earlier reading goes by its name now.)
    let waiting: HashSet<i64> = earlier.difference(&came.new).copied().collect();
    tree.find_places(&all, &waiting);
    tree.commit(tx, Tell::After(acct), &all)
}

impl Tree {
    /// Put each of `labels` under the one its name says. One that no longer names the label it is under comes
    /// out; but one of `waiting` that has a parent has been seen to.
    fn find_places(&mut self, labels: &HashSet<i64>, waiting: &HashSet<i64>) {
        let depth = |n: &Node| n.name.matches(SEPARATOR).count();
        let mut labels: Vec<(usize, i64)> = labels
            .iter()
            .filter_map(|id| Some((depth(self.nodes.get(id)?), *id)))
            .collect();
        // From the top down: a label is written as its parent is, whose own spelling comes first.
        labels.sort_unstable();
        for (_, id) in labels {
            let node = self.nodes[&id].clone();
            let found = self.parent_named(&node.name, false);
            if let Some((up, name)) = found.filter(|(up, _)| !self.is_within(*up, id)) {
                if node.parent != Some(up) || node.name != name {
                    self.place_or_leave(id, Some(up), name);
                }
                continue;
            }
            let Some(up) = node.parent.filter(|_| !waiting.contains(&id)) else {
                continue;
            };
            // "Friends/Alps/Hiking" is still under "Friends", with no "Friends/Alps" to be under.
            let still = self.nodes.get(&up).and_then(|up| {
                let name = join(&up.name, under(&node.name, &up.name)?);
                (fold_key(&name) == fold_key(&node.name)).then_some(name)
            });
            match still {
                Some(name) => {
                    self.place_or_leave(id, Some(up), name);
                }
                None => {
                    if let Some(node) = self.nodes.get_mut(&id) {
                        node.parent = None;
                    }
                }
            }
        }
    }
}

/// A name a provider's group has, written as PM writes it for this label: under a label, the parent's part of
/// it is spelled as the parent is. Any other name is as it is.
pub(crate) fn as_written(conn: &Connection, label: i64, name: &str) -> Result<String> {
    let tree = Tree::load(conn)?;
    let node = tree.node(label)?;
    let Some(parent) = node.parent.and_then(|p| tree.nodes.get(&p)) else {
        return Ok(name.to_string());
    };
    let whole = under(name, &parent.name).map(|own| join(&parent.name, own));
    let same = whole.filter(|w| fold_key(w) == fold_key(name));
    // (A name can read the same with another script's slash in it, and then it is no path.)
    let slashes = |name: &str| name.matches(SEPARATOR).count();
    let is_path = slashes(name) == slashes(&node.name);
    Ok(same.unwrap_or_else(|| if is_path { name } else { &node.name }.to_string()))
}

// --- who is in a label ----------------------------------------------------------------------------------------

/// The labels someone put on `label` in PM is put on too: its parent, if that one asks for the people of the
/// labels under it, and so on up to the first that doesn't.
pub(crate) fn inherited(conn: &Connection, label: i64) -> Result<Vec<i64>> {
    let tree = Tree::load(conn)?;
    let mut up = Vec::new();
    let mut at = tree.nodes.get(&label);
    while let Some(id) = at.and_then(|n| n.parent) {
        let parent = tree.nodes.get(&id).filter(|p| p.inherit);
        if parent.is_none() || id == label || up.contains(&id) {
            break;
        }
        up.push(id);
        at = parent;
    }
    Ok(up)
}

/// Those outside Trash who are on a label below this one, and not on it.
fn only_below(conn: &Connection, label: i64) -> Result<Vec<i64>> {
    Tree::load(conn)?.node(label)?;
    let sql = format!(
        "SELECT DISTINCT p.id FROM people p JOIN person_labels pl ON pl.person_id = p.id \
          WHERE p.trashed_at IS NULL AND pl.label_id IN {WITHIN} \
            AND NOT EXISTS (SELECT 1 FROM person_labels o \
                             WHERE o.person_id = p.id AND o.label_id = ?) ORDER BY p.id"
    );
    let mut stmt = conn.prepare(&sql)?;
    let ids = stmt
        .query_map(params![label, label], |r| r.get(0))?
        .collect::<std::result::Result<Vec<_>, _>>()?;
    Ok(ids)
}

/// How many people [`add_from_below`] would add.
pub fn count_below(conn: &Connection, label: i64) -> Result<usize> {
    Ok(only_below(conn, label)?.len())
}

/// The people just put on a label, so they can be taken off it again.
#[derive(Clone, PartialEq, Eq, Debug, Serialize)]
pub struct Gained {
    pub label_id: i64,
    pub people: Vec<i64>,
}

/// Put everyone who is on a label below this one on it too, as the user adding them would. Returns who
/// gained it, and then who gained each label it is under.
pub fn add_from_below(conn: &Connection, label: i64) -> Result<Vec<Gained>> {
    super::in_tx(conn, |tx| {
        label_people_saying(tx, &only_below(tx, label)?, label)
    })
}

/// A label's place, for the list of labels.
pub(crate) struct Place {
    pub(crate) short: String,
    pub(crate) parent: Option<i64>,
    pub(crate) inherit: bool,
}

pub(crate) fn places(conn: &Connection) -> Result<HashMap<i64, Place>> {
    let tree = Tree::load(conn)?;
    let place = |(id, node): (&i64, &Node)| {
        let place = Place {
            short: tree.short(*id).to_string(),
            parent: node.parent,
            inherit: node.inherit,
        };
        (*id, place)
    };
    Ok(tree.nodes.iter().map(place).collect())
}

// --- what a change would do ---------------------------------------------------------------------------------

/// Something the user is about to do to a label.
#[derive(Clone, Deserialize)]
#[serde(tag = "kind", rename_all = "snake_case")]
pub enum Change {
    Rename { name: String },
    Move { parent_id: Option<i64> },
    Delete,
}

/// The lists (or Google labels) an account has for the labels that will be renamed.
#[derive(Clone, PartialEq, Eq, Debug, Serialize)]
pub struct RenamedLists {
    pub provider: String,
    #[serde(rename = "account")]
    pub acct: String,
    pub lists: usize,
    /// Whether PM is sending for the account now. If not, they are renamed when it is.
    pub sending: bool,
}

/// What a change would do, before it is done. Holds names, so it derives no `Debug`.
#[derive(Clone, Default, Serialize)]
pub struct Preview {
    /// What the label will be called, whole. `None` when it is to be deleted.
    pub name: Option<String>,
    /// How many labels will be renamed, the label itself among them.
    pub labels: usize,
    /// How many labels are directly under it.
    pub sublabels: usize,
    /// Of those, how many can't take the name they would get when it is deleted, and will keep their whole
    /// name.
    pub staying: usize,
    pub accounts: Vec<RenamedLists>,
    /// The whole name that is another label's already. The change would be refused, and nothing else here is
    /// said.
    pub clash: Option<String>,
}

/// What a change would do. Refused as the change itself would be, but for a name that is taken, which is said.
pub fn preview(
    conn: &Connection,
    label: i64,
    change: &Change,
    sending: &[AcctKey],
) -> Result<Preview> {
    let mut tree = Tree::load(conn)?;
    tree.node(label)?;
    let mut out = Preview {
        sublabels: tree.children(label).len(),
        ..Preview::default()
    };
    let done = match change {
        Change::Rename { name } => tree.rename(label, name),
        Change::Move { parent_id } => tree.go_under(label, *parent_id),
        Change::Delete => {
            let left = tree.lift(label);
            out.staying = left.iter().filter(|s| !s.went).count();
            Ok(())
        }
    };
    if let Err(refused) = done {
        return match tree.clash {
            Some(name) => Ok(Preview {
                clash: Some(name),
                ..Preview::default()
            }),
            None => Err(refused),
        };
    }
    out.name = tree.nodes.get(&label).map(|n| n.name.clone());
    let renamed = tree.nodes.iter().filter(|(id, n)| {
        let was = tree.was.get(id);
        was.is_some_and(|was| was.name != n.name)
    });
    let renamed: Vec<i64> = renamed.map(|(id, _)| *id).collect();
    out.labels = renamed.len();
    let mut lists: BTreeMap<(String, String), usize> = BTreeMap::new();
    let mut stmt = conn.prepare(
        "SELECT provider, account FROM label_sources \
          WHERE label_id = ?1 AND external_id IS NOT NULL",
    )?;
    for id in renamed {
        let on = stmt
            .query_map(params![id], |r| Ok((r.get(0)?, r.get(1)?)))?
            .collect::<std::result::Result<Vec<(String, String)>, _>>()?;
        for (provider, email) in on {
            let acct = Acct::new(&provider, &email);
            // Not one PM leaves alone, one the account has deleted, or one PM can't change.
            let will = contacts_accounts::sends_lists_for(conn, acct)?
                && groups::live_group(conn, acct, id)?.is_some()
                && !groups::unwritable(conn, acct)?.contains(&id);
            if will {
                *lists.entry((provider, email)).or_default() += 1;
            }
        }
    }
    out.accounts = lists
        .into_iter()
        .map(|((provider, acct), lists)| RenamedLists {
            sending: sending.contains(&Acct::new(&provider, &acct).key()),
            provider,
            acct,
            lists,
        })
        .collect();
    Ok(out)
}
