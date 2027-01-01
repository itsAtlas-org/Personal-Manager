// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

//! The moods somebody enters in PM itself, and what they can pick for a day: the tables `mood_groups`,
//! `mood_activities` and `mood_words`, and the only code that touches them.
//!
//! **One history.** An entry is a row of `mood_entries`, as one from another app's export is ([`super::moods`]), with
//! a source of PM's own ([`SourceKind::Pm`]). So whatever shows moods shows these too, and nothing adds them up twice.
//!
//! **An entry holds the ids of what was picked, never the words.** Renaming an activity is one row, and every day
//! that has it says the new name. What came from a file keeps the file's own words, because the next file is compared
//! with them; an activity that was taken over from there knows the word it had ([`take_over`]), and [`Words`] puts
//! both under one name wherever moods are read.
//!
//! **PM's own activities are in the code** ([`GROUPS`]), under ids that are the same on every device. A row in the
//! tables says only what the person changed about one. So two devices never make the same one twice, each says them in
//! its own language, and a later PM can bring more without a database step.
//!
//! What was picked on some day is never deleted with its activity: it is hidden, and that day still has it.

use std::collections::{BTreeMap, HashMap, HashSet};

use chrono::NaiveDate;
use rusqlite::{params, Connection, OptionalExtension, Transaction};
use serde::{Deserialize, Serialize};

use super::moods::{BEST, LOWEST};
use super::store::{Source, SourceKind};
use super::Days;
use crate::app_language::say;
use crate::error::{Error, Result};

/// A name of PM's own, in PM's language.
type Name = fn() -> String;

/// The words for the five steps, from the lowest on.
const STEPS: [Name; 5] = [
    || say("Awful"),
    || say("Low"),
    || say("Okay"),
    || say("Good"),
    || say("Great"),
];

/// A group of PM's own: its id, its name, and its activities with theirs.
type Group = (&'static str, Name, &'static [(&'static str, Name)]);

/// An id is never used for something else and never leaves this list: entries hold it.
const GROUPS: [Group; 6] = [
    (
        "sleep",
        || say("Sleep"),
        &[
            ("sleep.good", || say("Slept well")),
            ("sleep.fair", || say("Slept okay")),
            ("sleep.bad", || say("Slept badly")),
            ("sleep.early", || say("Early to bed")),
        ],
    ),
    (
        "did",
        || say("What you did"),
        &[
            ("did.work", || say("Work")),
            ("did.study", || say("Studying")),
            ("did.sport", || say("Sport")),
            ("did.walk", || say("A walk")),
            ("did.reading", || say("Reading")),
            ("did.films", || say("Films and series")),
            ("did.gaming", || say("Gaming")),
            ("did.music", || say("Music")),
            ("did.cooking", || say("Cooking")),
            ("did.home", || say("Housework")),
            ("did.shopping", || say("Shopping")),
            ("did.travel", || say("Travelling")),
            ("did.rest", || say("Resting")),
        ],
    ),
    (
        "people",
        || say("Who you were with"),
        &[
            ("people.family", || say("Family")),
            ("people.partner", || say("Partner")),
            ("people.friends", || say("Friends")),
            ("people.colleagues", || say("Colleagues")),
            ("people.alone", || say("On my own")),
        ],
    ),
    (
        "productive",
        || say("How productive you were"),
        &[
            ("productive.very", || say("Very productive")),
            ("productive.fairly", || say("Fairly productive")),
            ("productive.little", || say("Not very productive")),
        ],
    ),
    (
        "felt",
        || say("How you felt"),
        &[
            ("felt.happy", || say("Happy")),
            ("felt.calm", || say("Calm")),
            ("felt.grateful", || say("Grateful")),
            ("felt.excited", || say("Excited")),
            ("felt.proud", || say("Proud")),
            ("felt.tired", || say("Tired")),
            ("felt.bored", || say("Bored")),
            ("felt.lonely", || say("Lonely")),
            ("felt.worried", || say("Worried")),
            ("felt.stressed", || say("Stressed")),
            ("felt.angry", || say("Angry")),
            ("felt.sad", || say("Sad")),
        ],
    ),
    (
        "weather",
        || say("Weather"),
        &[
            ("weather.sunny", || say("Sunny")),
            ("weather.cloudy", || say("Cloudy")),
            ("weather.rain", || say("Rain")),
            ("weather.storm", || say("Storm")),
            ("weather.snow", || say("Snow")),
            ("weather.hot", || say("Hot")),
            ("weather.cold", || say("Cold")),
        ],
    ),
];

/// Where activities go that come from another app. It is there once one has.
const TAKEN_OVER: (&str, Name) = ("taken_over", || say("From your other app"));

const NAME_MOST: usize = 60;
const GROUPS_MOST: usize = 40;
const ACTIVITIES_MOST: usize = 400;
/// Of an entry, in characters: pages of them.
const NOTE_MOST: usize = 50_000;

pub fn source() -> Source {
    Source::only(SourceKind::Pm)
}

fn refused<T>(why: &str) -> Result<T> {
    Err(Error::Other(why.into()))
}

// --- what can be picked ----------------------------------------------------------------------------------

/// One thing to pick, as it stands now.
#[derive(Clone, Debug, PartialEq, Eq, Serialize)]
pub struct Activity {
    pub id: String,
    pub name: String,
    /// Not offered any more. The days that have it still say it.
    pub hidden: bool,
    #[serde(skip)]
    group: String,
    #[serde(skip)]
    at: i64,
    /// Its word in the files of another app.
    #[serde(skip)]
    was: Option<String>,
}

#[derive(Clone, Debug, PartialEq, Eq, Serialize)]
pub struct Shelf {
    pub id: String,
    pub name: String,
    pub hidden: bool,
    pub activities: Vec<Activity>,
    #[serde(skip)]
    at: i64,
}

/// Everything a day can be given.
#[derive(Clone, Debug, PartialEq, Eq, Serialize)]
pub struct Choices {
    /// The words for the steps 1 to 5.
    pub words: Vec<String>,
    pub groups: Vec<Shelf>,
}

/// A name as it is, or PM's own in PM's language.
fn named(kept: Option<String>, own: Option<Name>) -> String {
    kept.or_else(|| own.map(|own| own())).unwrap_or_default()
}

fn words(conn: &Connection) -> Result<Vec<String>> {
    let mut stmt = conn.prepare("SELECT step, name FROM mood_words")?;
    let rows = stmt.query_map([], |r| Ok((r.get::<_, u8>(0)?, r.get(1)?)))?;
    let mut kept: HashMap<u8, String> = rows.collect::<std::result::Result<_, _>>()?;
    Ok((LOWEST..=BEST)
        .zip(STEPS)
        .map(|(step, own)| named(kept.remove(&step), Some(own)))
        .collect())
}

/// Every group in its order with its activities in theirs, the hidden ones too.
pub fn choices(conn: &Connection) -> Result<Choices> {
    struct Row {
        name: Option<String>,
        at: i64,
        hidden: bool,
    }
    let mut stmt = conn.prepare("SELECT id, name, ordinal, hidden FROM mood_groups")?;
    let rows = stmt.query_map([], |r| {
        let row = Row {
            name: r.get(1)?,
            at: r.get(2)?,
            hidden: r.get(3)?,
        };
        Ok((r.get::<_, String>(0)?, row))
    })?;
    let mut kept: BTreeMap<String, Row> = rows.collect::<std::result::Result<_, _>>()?;
    let own = GROUPS.iter().map(|(id, name, _)| (*id, *name));
    let mut groups: Vec<Shelf> = own
        .enumerate()
        .map(|(at, (id, name))| {
            let row = kept.remove(id).unwrap_or(Row {
                name: None,
                at: at as i64,
                hidden: false,
            });
            Shelf {
                id: id.into(),
                name: named(row.name, Some(name)),
                hidden: row.hidden,
                activities: Vec::new(),
                at: row.at,
            }
        })
        .collect();
    groups.extend(kept.into_iter().map(|(id, row)| Shelf {
        name: named(row.name, (id == TAKEN_OVER.0).then_some(TAKEN_OVER.1)),
        id,
        hidden: row.hidden,
        activities: Vec::new(),
        at: row.at,
    }));
    groups.sort_by(|a, b| (a.at, &a.id).cmp(&(b.at, &b.id)));
    for activity in activities(conn)? {
        // One whose group is gone from this device: the last group has it, and nothing is lost.
        let at = groups
            .iter()
            .position(|g| g.id == activity.group)
            .unwrap_or(groups.len() - 1);
        groups[at].activities.push(activity);
    }
    Ok(Choices {
        words: words(conn)?,
        groups,
    })
}

/// Every activity, in the order of its group.
fn activities(conn: &Connection) -> Result<Vec<Activity>> {
    let mut stmt =
        conn.prepare("SELECT id, group_id, name, ordinal, hidden, was FROM mood_activities")?;
    let rows = stmt.query_map([], |r| {
        let name: Option<String> = r.get(2)?;
        Ok(Activity {
            id: r.get(0)?,
            group: r.get(1)?,
            name: name.unwrap_or_default(),
            at: r.get(3)?,
            hidden: r.get(4)?,
            was: r.get(5)?,
        })
    })?;
    let mut kept: BTreeMap<String, Activity> = rows
        .map(|row| row.map(|a| (a.id.clone(), a)))
        .collect::<std::result::Result<_, _>>()?;
    let mut all = Vec::new();
    for (group, _, own) in GROUPS {
        for (at, (id, name)) in own.iter().enumerate() {
            let mut activity = kept.remove(*id).unwrap_or(Activity {
                id: (*id).into(),
                name: String::new(),
                hidden: false,
                group: group.into(),
                at: at as i64,
                was: None,
            });
            if activity.name.is_empty() {
                activity.name = name();
            }
            all.push(activity);
        }
    }
    all.extend(kept.into_values());
    all.sort_by(|a, b| (a.at, &a.id).cmp(&(b.at, &b.id)));
    Ok(all)
}

/// What moods are called wherever they are read, by everybody who reads them.
pub(super) struct Words {
    steps: Vec<String>,
    by_id: HashMap<String, String>,
    /// By the word that another app's file has for it.
    by_word: HashMap<String, String>,
}

fn folded(name: &str) -> String {
    name.trim().to_lowercase()
}

impl Words {
    pub(super) fn load(conn: &Connection) -> Result<Words> {
        let all = activities(conn)?;
        let mut by_word = HashMap::new();
        for activity in &all {
            if let Some(was) = &activity.was {
                by_word.insert(folded(was), activity.name.clone());
            }
        }
        Ok(Words {
            steps: words(conn)?,
            by_id: all.into_iter().map(|a| (a.id, a.name)).collect(),
            by_word,
        })
    }

    pub(super) fn step(&self, step: u8) -> String {
        let at = usize::from(step.clamp(LOWEST, BEST) - LOWEST);
        self.steps[at].clone()
    }

    /// The names of what an entry has. `from` is where the entry came from.
    pub(super) fn of(&self, from: SourceKind, kept: Vec<String>) -> Vec<String> {
        if from == SourceKind::Pm {
            // One that a newer PM has and this one doesn't has no name here.
            return kept
                .iter()
                .filter_map(|id| self.by_id.get(id).cloned())
                .collect();
        }
        let called = |word: String| self.by_word.get(&folded(&word)).cloned().unwrap_or(word);
        kept.into_iter().map(called).collect()
    }
}

// --- changing what can be picked -------------------------------------------------------------------------

/// One thing the person does to what can be picked.
#[derive(Clone, Debug, Deserialize)]
#[serde(tag = "kind", rename_all = "snake_case", deny_unknown_fields)]
pub enum Change {
    /// What a step is called. An empty name is PM's own again.
    Word {
        step: u8,
        name: String,
    },
    AddGroup {
        name: String,
    },
    RenameGroup {
        id: String,
        name: String,
    },
    /// One place up or down.
    MoveGroup {
        id: String,
        up: bool,
    },
    RemoveGroup {
        id: String,
    },
    AddActivity {
        group: String,
        name: String,
    },
    RenameActivity {
        id: String,
        name: String,
    },
    /// Into `group`, before the one that is at `at` there.
    MoveActivity {
        id: String,
        group: String,
        at: usize,
    },
    RemoveActivity {
        id: String,
    },
    BringBack {
        id: String,
    },
}

fn clean(name: &str) -> Result<String> {
    let name = name.split_whitespace().collect::<Vec<_>>().join(" ");
    if name.is_empty() {
        return refused("Give it a name.");
    }
    if name.chars().count() > NAME_MOST || name.chars().any(char::is_control) {
        return refused("That name is too long.");
    }
    Ok(name)
}

fn random_id(conn: &Connection) -> Result<String> {
    Ok(conn.query_row("SELECT lower(hex(randomblob(16)))", [], |r| r.get(0))?)
}

fn own_name(id: &str) -> Option<Name> {
    GROUPS
        .iter()
        .flat_map(|(_, _, own)| own.iter())
        .find(|(own, _)| *own == id)
        .map(|(_, name)| *name)
}

fn own_group(id: &str) -> bool {
    id == TAKEN_OVER.0 || GROUPS.iter().any(|(own, ..)| *own == id)
}

/// Write an activity as it is to be. A name that is PM's own isn't kept, so it follows PM's language.
fn put(conn: &Connection, activity: &Activity) -> Result<()> {
    let name = own_name(&activity.id)
        .is_none_or(|own| own() != activity.name)
        .then_some(&activity.name);
    conn.execute(
        "INSERT INTO mood_activities(id, group_id, name, ordinal, hidden, was) VALUES (?1, ?2, ?3, ?4, ?5, ?6) \
         ON CONFLICT(id) DO UPDATE SET group_id = excluded.group_id, name = excluded.name, \
             ordinal = excluded.ordinal, hidden = excluded.hidden, was = excluded.was",
        params![
            activity.id,
            activity.group,
            name,
            activity.at,
            activity.hidden,
            activity.was
        ],
    )?;
    Ok(())
}

fn put_group(conn: &Connection, group: &Shelf) -> Result<()> {
    let own = GROUPS.iter().find(|(id, ..)| *id == group.id);
    let own = own
        .map(|(_, name, _)| *name)
        .or((group.id == TAKEN_OVER.0).then_some(TAKEN_OVER.1));
    let name = own
        .is_none_or(|own| own() != group.name)
        .then_some(&group.name);
    conn.execute(
        "INSERT INTO mood_groups(id, name, ordinal, hidden) VALUES (?1, ?2, ?3, ?4) \
         ON CONFLICT(id) DO UPDATE SET name = excluded.name, ordinal = excluded.ordinal, hidden = excluded.hidden",
        params![group.id, name, group.at, group.hidden],
    )?;
    Ok(())
}

fn no_such<T>() -> Result<T> {
    refused("That isn't there any more.")
}

fn group_in<'a>(all: &'a mut Choices, id: &str) -> Result<&'a mut Shelf> {
    match all.groups.iter_mut().find(|g| g.id == id) {
        Some(group) => Ok(group),
        None => no_such(),
    }
}

fn find(all: &Choices, id: &str) -> Result<Activity> {
    let mut each = all.groups.iter().flat_map(|g| &g.activities);
    match each.find(|a| a.id == id) {
        Some(activity) => Ok(activity.clone()),
        None => no_such(),
    }
}

/// Another activity with this name, in any group.
fn namesake(all: &Choices, name: &str, but: Option<&str>) -> Option<Activity> {
    let name = folded(name);
    let mut each = all.groups.iter().flat_map(|g| &g.activities);
    each.find(|a| folded(&a.name) == name && Some(a.id.as_str()) != but)
        .cloned()
}

const TAKEN: &str = "You have an activity with that name already.";

/// Do one change, inside a transaction of the caller's.
pub fn change(tx: &Transaction<'_>, what: Change) -> Result<()> {
    let mut all = choices(tx)?;
    match what {
        Change::Word { step, name } => {
            let Some(at) = step.checked_sub(LOWEST).map(usize::from).filter(|n| *n < 5) else {
                return refused("A mood is one of five steps.");
            };
            if name.trim().is_empty() || clean(&name)? == STEPS[at]() {
                tx.execute("DELETE FROM mood_words WHERE step = ?1", [step])?;
                return Ok(());
            }
            tx.execute(
                "INSERT INTO mood_words(step, name) VALUES (?1, ?2) \
                 ON CONFLICT(step) DO UPDATE SET name = excluded.name",
                params![step, clean(&name)?],
            )?;
            Ok(())
        }
        Change::AddGroup { name } => {
            let name = clean(&name)?;
            let same = |g: &&mut Shelf| folded(&g.name) == folded(&name);
            if let Some(group) = all.groups.iter_mut().find(same) {
                if !group.hidden {
                    return refused("You have a group with that name already.");
                }
                group.hidden = false;
                return put_group(tx, group);
            }
            if all.groups.len() >= GROUPS_MOST {
                return refused("PM can't hold more groups than these.");
            }
            put_group(
                tx,
                &Shelf {
                    id: random_id(tx)?,
                    name,
                    hidden: false,
                    activities: Vec::new(),
                    at: last_of(all.groups.iter().map(|g| g.at)),
                },
            )
        }
        Change::RenameGroup { id, name } => {
            let group = group_in(&mut all, &id)?;
            group.name = clean(&name)?;
            put_group(tx, group)
        }
        Change::MoveGroup { id, up } => {
            // Past the next one that is to be seen.
            let seen: Vec<usize> = (0..all.groups.len())
                .filter(|n| !all.groups[*n].hidden)
                .collect();
            let Some(at) = seen.iter().position(|n| all.groups[*n].id == id) else {
                return no_such();
            };
            let to = if up { at.checked_sub(1) } else { Some(at + 1) };
            let Some(to) = to.and_then(|to| seen.get(to)) else {
                return Ok(());
            };
            let group = all.groups.remove(seen[at]);
            all.groups.insert(*to, group);
            for (at, group) in all.groups.iter_mut().enumerate() {
                group.at = at as i64;
                put_group(tx, group)?;
            }
            Ok(())
        }
        Change::RemoveGroup { id } => {
            let group = group_in(&mut all, &id)?.clone();
            let mut empty = true;
            for activity in &group.activities {
                empty &= remove(tx, activity)?;
            }
            if empty && !own_group(&id) {
                return delete_group(tx, &id);
            }
            put_group(
                tx,
                &Shelf {
                    hidden: true,
                    ..group
                },
            )
        }
        Change::AddActivity { group, name } => {
            let name = clean(&name)?;
            let at = last_of(group_in(&mut all, &group)?.activities.iter().map(|a| a.at));
            if let Some(same) = namesake(&all, &name, None) {
                if !same.hidden {
                    return refused(TAKEN);
                }
                return put(
                    tx,
                    &Activity {
                        hidden: false,
                        group,
                        at,
                        ..same
                    },
                );
            }
            if all.groups.iter().map(|g| g.activities.len()).sum::<usize>() >= ACTIVITIES_MOST {
                return refused("PM can't hold more activities than these.");
            }
            put(
                tx,
                &Activity {
                    id: random_id(tx)?,
                    name,
                    hidden: false,
                    group,
                    at,
                    was: None,
                },
            )
        }
        Change::RenameActivity { id, name } => {
            let name = clean(&name)?;
            if namesake(&all, &name, Some(&id)).is_some() {
                return refused(TAKEN);
            }
            let activity = find(&all, &id)?;
            put(tx, &Activity { name, ..activity })
        }
        Change::MoveActivity { id, group, at } => {
            let moved = find(&all, &id)?;
            let to = group_in(&mut all, &group)?;
            let mut row: Vec<Activity> = to.activities.drain(..).filter(|a| a.id != id).collect();
            // `at` counts what is to be seen.
            let seen: Vec<usize> = (0..row.len()).filter(|n| !row[*n].hidden).collect();
            let at = seen.get(at).copied().unwrap_or(row.len());
            row.insert(at, moved);
            for (at, activity) in row.into_iter().enumerate() {
                let (group, at) = (group.clone(), at as i64);
                put(
                    tx,
                    &Activity {
                        group,
                        at,
                        ..activity
                    },
                )?;
            }
            Ok(())
        }
        Change::RemoveActivity { id } => remove(tx, &find(&all, &id)?).map(|_| ()),
        Change::BringBack { id } => {
            let activity = find(&all, &id)?;
            let group = group_in(&mut all, &activity.group)?;
            if group.hidden {
                group.hidden = false;
                put_group(tx, group)?;
            }
            put(
                tx,
                &Activity {
                    hidden: false,
                    ..activity
                },
            )
        }
    }
}

fn last_of(all: impl Iterator<Item = i64>) -> i64 {
    all.max().map_or(0, |n| n + 1)
}

/// Don't offer it any more. True when it is gone for good: nobody ever picked it, and it isn't PM's.
fn remove(conn: &Connection, activity: &Activity) -> Result<bool> {
    if own_name(&activity.id).is_none() && !is_used(conn, activity)? {
        delete_activity(conn, &activity.id)?;
        return Ok(true);
    }
    put(
        conn,
        &Activity {
            hidden: true,
            ..activity.clone()
        },
    )?;
    Ok(false)
}

fn is_used(conn: &Connection, activity: &Activity) -> Result<bool> {
    // What was taken over belongs to the entries of the file it came from.
    if activity.was.is_some() {
        return Ok(true);
    }
    Ok(conn.query_row(
        "SELECT EXISTS (SELECT 1 FROM mood_entries m, json_each(m.activities) a \
                         WHERE m.source = ?1 AND a.value = ?2)",
        params![source().id, activity.id],
        |r| r.get(0),
    )?)
}

/// The one place where an activity is deleted, and the one below for a group.
fn delete_activity(conn: &Connection, id: &str) -> Result<()> {
    conn.execute("DELETE FROM mood_activities WHERE id = ?1", [id])?;
    Ok(())
}

fn delete_group(conn: &Connection, id: &str) -> Result<()> {
    conn.execute("DELETE FROM mood_groups WHERE id = ?1", [id])?;
    Ok(())
}

// --- from another app ------------------------------------------------------------------------------------

/// What the entries of other apps have that can't be picked in PM yet.
#[derive(Clone, Debug, Default, PartialEq, Eq, Serialize)]
pub struct Elsewhere {
    /// The activities' words, the one used most first.
    pub activities: Vec<String>,
}

pub fn elsewhere(conn: &Connection) -> Result<Elsewhere> {
    let known: HashSet<String> = activities(conn)?
        .into_iter()
        .filter_map(|a| a.was.map(|was| folded(&was)))
        .collect();
    let mut stmt = conn.prepare(
        "SELECT a.value, count(*) FROM mood_entries m, json_each(m.activities) a \
          WHERE m.source <> ?1 GROUP BY a.value ORDER BY count(*) DESC, a.value",
    )?;
    let rows = stmt.query_map([source().id], |r| r.get::<_, String>(0))?;
    let mut met = known;
    let mut words = Vec::new();
    for word in rows {
        let word = word?;
        if !word.trim().is_empty() && met.insert(folded(&word)) {
            words.push(word);
        }
    }
    Ok(Elsewhere { activities: words })
}

/// Make the activities and the words for the moods that the person had in their other app PM's own, inside a
/// transaction of the caller's. With `only`, those that PM came with and they never had are not offered any more.
/// Entries stay as they are: [`Words`] knows both.
pub fn take_over(tx: &Transaction<'_>, only: bool) -> Result<()> {
    let new = elsewhere(tx)?.activities;
    let mut all = choices(tx)?;
    if !all.groups.iter().any(|g| g.id == TAKEN_OVER.0) {
        let group = Shelf {
            id: TAKEN_OVER.0.into(),
            name: TAKEN_OVER.1(),
            hidden: false,
            activities: Vec::new(),
            // On top: it is what they know.
            at: all.groups.iter().map(|g| g.at).min().unwrap_or(0) - 1,
        };
        put_group(tx, &group)?;
        all.groups.insert(0, group);
    }
    let mut at = last_of(
        group_in(&mut all, TAKEN_OVER.0)?
            .activities
            .iter()
            .map(|a| a.at),
    );
    let mut theirs = HashSet::new();
    for word in new {
        // One that PM has under the same name is that one.
        let same = namesake(&all, &word, None).filter(|a| a.was.is_none());
        let taken = match same {
            Some(same) => Activity {
                hidden: false,
                was: Some(word),
                ..same
            },
            None => {
                at += 1;
                Activity {
                    id: random_id(tx)?,
                    name: word.chars().take(NAME_MOST).collect(),
                    hidden: false,
                    group: TAKEN_OVER.0.into(),
                    at,
                    was: Some(word),
                }
            }
        };
        theirs.insert(taken.id.clone());
        put(tx, &taken)?;
    }
    if only {
        for activity in all.groups.iter().flat_map(|g| &g.activities) {
            let pms = own_name(&activity.id).is_some() && activity.was.is_none();
            if pms && !theirs.contains(&activity.id) && !is_used(tx, activity)? {
                remove(tx, activity)?;
            }
        }
    }
    // Their word for a step, where they have said none in PM: the one they used most.
    tx.execute(
        "INSERT INTO mood_words(step, name) \
         SELECT step, name FROM (SELECT step, name, row_number() OVER \
                 (PARTITION BY step ORDER BY count(*) DESC, name) AS place \
             FROM mood_entries WHERE source <> ?1 AND length(name) BETWEEN 1 AND ?2 GROUP BY step, name) \
          WHERE place = 1 ON CONFLICT(step) DO NOTHING",
        params![source().id, NAME_MOST as i64],
    )?;
    Ok(())
}

// --- entries ---------------------------------------------------------------------------------------------

/// An entry as the person writes it.
#[derive(Clone, Debug, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct Draft {
    /// The entry it changes. None for a new one.
    pub id: Option<String>,
    /// The person's own day and time, in words, so that a trip to another time zone moves no mood.
    pub day: NaiveDate,
    pub time: Option<String>,
    pub step: u8,
    /// Ids.
    pub activities: Vec<String>,
    pub note: String,
}

fn is_time(time: &str) -> bool {
    time.len() == 5 && chrono::NaiveTime::parse_from_str(time, "%H:%M").is_ok()
}

/// Keep an entry, inside a transaction of the caller's, and say its id. `latest` is the last day there can be.
pub fn save(tx: &Transaction<'_>, draft: &Draft, latest: NaiveDate, now: i64) -> Result<String> {
    if !(LOWEST..=BEST).contains(&draft.step) {
        return refused("A mood is one of five steps.");
    }
    if draft.day > latest {
        return refused("That day is still to come.");
    }
    if draft.time.as_deref().is_some_and(|t| !is_time(t)) {
        return refused("That isn't a time.");
    }
    let note = draft.note.trim();
    if note.chars().count() > NOTE_MOST {
        return refused("That note is too long.");
    }
    let there: HashSet<String> = activities(tx)?.into_iter().map(|a| a.id).collect();
    let mut met = HashSet::new();
    let picked: Vec<&String> = draft
        .activities
        .iter()
        .filter(|id| there.contains(*id) && met.insert(*id))
        .collect();
    let picked = serde_json::to_string(&picked).map_err(|e| Error::Other(e.to_string()))?;
    let note = (!note.is_empty()).then_some(note);
    let day = draft.day.to_string();
    let source = source();
    if let Some(id) = &draft.id {
        let changed = tx.execute(
            "UPDATE mood_entries SET day = ?3, time = ?4, step = ?5, activities = ?6, note = ?7 \
              WHERE id = ?1 AND source = ?2",
            params![id, source.id, day, draft.time, draft.step, picked, note],
        )?;
        return if changed == 1 {
            Ok(id.clone())
        } else {
            no_such()
        };
    }
    super::store::met(tx, &source, now)?;
    let id = random_id(tx)?;
    // No word for the mood: [`Words`] says the one it has now.
    tx.execute(
        "INSERT INTO mood_entries(id, source, day, time, name, step, activities, note, added_at) \
         VALUES (?1, ?2, ?3, ?4, '', ?5, ?6, ?7, ?8)",
        params![id, source.id, day, draft.time, draft.step, picked, note, now],
    )?;
    Ok(id)
}

/// The one place where an entry of PM's own is deleted. One from a file goes with the file's data.
pub fn delete(conn: &Connection, id: &str) -> Result<()> {
    let gone = conn.execute(
        "DELETE FROM mood_entries WHERE id = ?1 AND source = ?2",
        params![id, source().id],
    )?;
    if gone == 1 {
        Ok(())
    } else {
        no_such()
    }
}

/// An entry as the diary shows it.
#[derive(Clone, Debug, PartialEq, Eq, Serialize)]
pub struct Written {
    pub id: String,
    pub day: String,
    pub time: Option<String>,
    pub step: u8,
    /// What the mood and the activities are called now.
    pub name: String,
    pub activities: Vec<String>,
    /// The activities' ids. None for an entry of another app, which can't be changed here.
    pub picked: Option<Vec<String>>,
    pub title: Option<String>,
    pub note: Option<String>,
    pub from: SourceKind,
}

/// Every entry of `days`, wherever it came from, the first one first.
pub fn read(conn: &Connection, days: Days) -> Result<Vec<Written>> {
    let words = Words::load(conn)?;
    let mut stmt = conn.prepare(
        "SELECT m.id, m.day, m.time, m.name, m.step, m.activities, m.title, m.note, s.id, s.kind \
           FROM mood_entries m JOIN health_sources s ON s.id = m.source \
          WHERE m.day >= ?1 AND m.day < ?2 ORDER BY m.day, m.time, m.rowid",
    )?;
    let mut rows = stmt.query(params![days.from.to_string(), days.to.to_string()])?;
    let mut all = Vec::new();
    while let Some(r) = rows.next()? {
        // A kind from a newer PM: nothing here can say what it is.
        let Some(source) = Source::from_row(r.get(8)?, &r.get::<_, String>(9)?) else {
            continue;
        };
        let kept: Vec<String> = serde_json::from_str(&r.get::<_, String>(5)?).unwrap_or_default();
        let own = source.kind == SourceKind::Pm;
        let step = r.get(4)?;
        all.push(Written {
            id: r.get(0)?,
            day: r.get(1)?,
            time: r.get(2)?,
            step,
            name: if own { words.step(step) } else { r.get(3)? },
            picked: own.then(|| kept.clone()),
            activities: words.of(source.kind, kept),
            title: r.get(6)?,
            note: r.get(7)?,
            from: source.kind,
        });
    }
    Ok(all)
}

/// Whether `day` has a mood, from anywhere.
pub fn has(conn: &Connection, day: NaiveDate) -> Result<bool> {
    Ok(conn
        .query_row(
            "SELECT 1 FROM mood_entries WHERE day = ?1 LIMIT 1",
            [day.to_string()],
            |_| Ok(()),
        )
        .optional()?
        .is_some())
}

#[cfg(test)]
#[path = "diary_tests.rs"]
mod tests;
