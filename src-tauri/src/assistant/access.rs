// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

//! What a chat may see of PM (#1442). A chat can search the web and talks to a model that may be in the
//! cloud, so it sees **nothing** of PM until the person allows it (Atlas, 29-12-2026). PM asks when a
//! question needs something, for one kind of data at a time: for this chat, or for every chat from then on.
//!
//! The look-up takes an [`Access`] and reads nothing that isn't in it, so the check is here and not on the
//! screen. The assistant in Focus has a yes of its own (`super::Switches`) and never searches the web.
//!
//! The answers are settings: one for all chats, and one for each chat that has been given one, which goes
//! when the chat does. Conversation ids are never used twice.

use std::collections::{BTreeMap, BTreeSet, HashSet};

use rusqlite::Connection;
use serde::{Deserialize, Serialize};

use super::bundle::Kind;
use crate::db;
use crate::error::{Error, Result};

const EVERY_CHAT: &str = "chat_access";

fn one_chat(conversation: i64) -> String {
    format!("{EVERY_CHAT}:{conversation}")
}

/// One kind of data a chat is allowed or not.
#[derive(Clone, Copy, Debug, PartialEq, Eq, PartialOrd, Ord, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum Area {
    Calendar,
    /// Tasks, projects, milestones and what PM flags of them.
    Work,
    /// Files and past chats, which are searched together.
    Files,
    People,
    /// Pinboard notes and what the other mods keep.
    Notes,
    /// What PM has learned about how the person likes things.
    Learned,
    /// Mail of the accounts the person lets the assistant read, and of no other (#1499).
    Mail,
    /// Health figures. Not in [`Area::ALL`]: they are for the assistant's own answers in Focus, on a yes of their
    /// own (`super::health_yes`), so no chat can be given them, whatever is stored for it.
    Health,
}

impl Area {
    /// What a chat can be given.
    pub const ALL: [Area; 7] = [
        Area::Calendar,
        Area::Work,
        Area::Files,
        Area::People,
        Area::Notes,
        Area::Learned,
        Area::Mail,
    ];

    /// The area a part of the bundle belongs to. None for the assistant's own notes and plan, which are drawn from everything, what other AI apps say of
    /// their work, and the entries of watched documents: no chat sees them.
    pub fn of(kind: Kind) -> Option<Area> {
        Some(match kind {
            Kind::Calendar => Area::Calendar,
            Kind::Tasks | Kind::Milestones | Kind::Projects | Kind::Flags => Area::Work,
            Kind::Chats | Kind::Documents | Kind::Passages => Area::Files,
            Kind::People => Area::People,
            Kind::Pinboard | Kind::Mods => Area::Notes,
            Kind::Preferences => Area::Learned,
            Kind::Mail => Area::Mail,
            Kind::Health => Area::Health,
            Kind::Notes | Kind::Plan | Kind::PutAway | Kind::Work | Kind::Watched => return None,
            Kind::Guide | Kind::Here | Kind::Troubles | Kind::Public | Kind::Maker => return None,
        })
    }

    /// Its name for the model, as the screen words it.
    pub fn says(self) -> &'static str {
        match self {
            Area::Calendar => "calendar",
            Area::Work => "tasks and projects",
            Area::Files => "files and past chats",
            Area::People => "contacts",
            Area::Notes => "notes and mods",
            Area::Learned => "what PM learned about the user",
            Area::Mail => "mail",
            Area::Health => "health figures",
        }
    }
}

/// What one look-up may read.
#[derive(Clone, Debug, Default, PartialEq, Eq)]
pub struct Access(BTreeSet<Area>);

impl Access {
    pub fn of(areas: impl IntoIterator<Item = Area>) -> Self {
        Self(areas.into_iter().collect())
    }

    pub fn allows(&self, area: Area) -> bool {
        self.0.contains(&area)
    }

    pub fn is_nothing(&self) -> bool {
        self.0.is_empty()
    }
}

/// What the person has said of an area for all their chats.
#[derive(Clone, Copy, Debug, Default, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum Rule {
    #[default]
    Ask,
    Always,
    Never,
}

/// One area as the screen shows it.
#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize)]
pub struct AreaState {
    pub area: Area,
    pub rule: Rule,
    /// This chat's own answer, if it was given one.
    pub here: Option<bool>,
    pub allowed: bool,
}

/// What holds for one chat, or for a chat that isn't there yet.
pub struct Answers {
    rules: BTreeMap<Area, Rule>,
    here: BTreeMap<Area, bool>,
}

/// What is stored under `key`. An area this PM doesn't know is skipped, and a value it can't read is no yes.
fn stored<T: serde::de::DeserializeOwned>(
    conn: &Connection,
    key: &str,
) -> Result<BTreeMap<Area, T>> {
    let raw = db::get_setting(conn, key)?.unwrap_or_default();
    let all: BTreeMap<String, serde_json::Value> = serde_json::from_str(&raw).unwrap_or_default();
    Ok(all
        .into_iter()
        .filter_map(|(area, value)| {
            let area = serde_json::from_value(serde_json::Value::String(area)).ok()?;
            Some((area, serde_json::from_value(value).ok()?))
        })
        .collect())
}

fn store<T: Serialize>(conn: &Connection, key: &str, all: &BTreeMap<Area, T>) -> Result<()> {
    if all.is_empty() {
        return db::delete_setting(conn, key);
    }
    let raw = serde_json::to_string(all).map_err(|e| Error::Other(e.to_string()))?;
    db::set_setting(conn, key, &raw)
}

impl Answers {
    pub fn read(conn: &Connection, conversation: Option<i64>) -> Result<Self> {
        Ok(Self {
            rules: stored(conn, EVERY_CHAT)?,
            here: match conversation {
                Some(id) => stored(conn, &one_chat(id))?,
                None => BTreeMap::new(),
            },
        })
    }

    pub fn state(&self, area: Area) -> AreaState {
        let rule = self.rules.get(&area).copied().unwrap_or_default();
        let here = self.here.get(&area).copied();
        AreaState {
            area,
            rule,
            here,
            // "Never" is for every chat, also one that was allowed before.
            allowed: rule != Rule::Never && here.unwrap_or(rule == Rule::Always),
        }
    }

    pub fn states(&self) -> Vec<AreaState> {
        Area::ALL.iter().map(|a| self.state(*a)).collect()
    }

    pub fn access(&self) -> Access {
        Access::of(Area::ALL.into_iter().filter(|a| self.state(*a).allowed))
    }

    /// Whether PM should ask before it answers without `area`.
    pub fn is_open(&self, area: Area) -> bool {
        let state = self.state(area);
        state.rule == Rule::Ask && state.here.is_none()
    }
}

/// This chat's own answer for `areas`. `None` takes it back, so that the rule for every chat holds again.
pub fn answer_here(
    conn: &Connection,
    conversation: i64,
    areas: &[Area],
    allow: Option<bool>,
) -> Result<()> {
    let there: bool = conn.query_row(
        "SELECT EXISTS(SELECT 1 FROM conversations WHERE id = ?1)",
        [conversation],
        |r| r.get(0),
    )?;
    if !there {
        return Err(Error::Other("That chat isn't there any more.".into()));
    }
    let key = one_chat(conversation);
    let mut here: BTreeMap<Area, bool> = stored(conn, &key)?;
    for area in areas {
        match allow {
            Some(allow) => here.insert(*area, allow),
            None => here.remove(area),
        };
    }
    store(conn, &key, &here)
}

/// The rule for every chat.
pub fn set_rule(conn: &Connection, areas: &[Area], rule: Rule) -> Result<()> {
    let mut rules: BTreeMap<Area, Rule> = stored(conn, EVERY_CHAT)?;
    for area in areas {
        rules.insert(*area, rule);
    }
    rules.retain(|_, rule| *rule != Rule::Ask);
    store(conn, EVERY_CHAT, &rules)
}

const TOLD_OF_MAIL: &str = "chat_told_of_mail:";

/// This chat was given mail for an answer. What it wrote may hold words of it, so from then on its own text is
/// found for another chat, and for the assistant, only where mail may be seen ([`told_of_mail`]).
pub fn note_told_of_mail(conn: &Connection, conversation: i64) -> Result<()> {
    db::set_setting(conn, &format!("{TOLD_OF_MAIL}{conversation}"), "1")
}

pub fn told_of_mail(conn: &Connection) -> Result<HashSet<i64>> {
    let mut stmt = conn.prepare("SELECT key FROM settings WHERE key >= ?1 AND key < ?2")?;
    let past = TOLD_OF_MAIL.replace(':', ";");
    let keys = stmt.query_map([TOLD_OF_MAIL, &past], |r| r.get::<_, String>(0))?;
    let mut chats = HashSet::new();
    for key in keys {
        let id = key?;
        chats.extend(
            id.strip_prefix(TOLD_OF_MAIL)
                .and_then(|id| id.parse::<i64>().ok()),
        );
    }
    Ok(chats)
}

/// Forget what a chat was allowed, with the chat.
pub fn forget(conn: &Connection, conversation: i64) -> Result<()> {
    db::delete_setting(conn, &format!("{TOLD_OF_MAIL}{conversation}"))?;
    db::delete_setting(conn, &one_chat(conversation))
}

#[cfg(test)]
mod tests {
    use super::*;

    fn store_of_one_chat() -> (tempfile::TempDir, Connection, i64) {
        let dir = tempfile::tempdir().unwrap();
        let conn = db::open(
            &dir.path().join("pm.sqlite"),
            "00112233445566778899aabbccddeeff00112233445566778899aabbccddeeff",
        )
        .unwrap();
        conn.execute("INSERT INTO conversations DEFAULT VALUES", [])
            .unwrap();
        let id = conn.last_insert_rowid();
        (dir, conn, id)
    }

    fn allowed(conn: &Connection, chat: Option<i64>) -> Access {
        Answers::read(conn, chat).unwrap().access()
    }

    #[test]
    fn a_chat_sees_nothing_until_it_is_allowed_and_only_that_chat_does() {
        let (_dir, conn, id) = store_of_one_chat();
        assert!(allowed(&conn, Some(id)).is_nothing());
        assert!(Answers::read(&conn, Some(id))
            .unwrap()
            .is_open(Area::Calendar));

        answer_here(&conn, id, &[Area::Calendar], Some(true)).unwrap();
        assert_eq!(allowed(&conn, Some(id)), Access::of([Area::Calendar]));
        assert!(allowed(&conn, Some(id + 1)).is_nothing());
        assert!(allowed(&conn, None).is_nothing());

        answer_here(&conn, id, &[Area::Calendar], None).unwrap();
        assert!(allowed(&conn, Some(id)).is_nothing());
    }

    #[test]
    fn a_no_in_one_chat_beats_always_and_never_beats_a_yes_in_one_chat() {
        let (_dir, conn, id) = store_of_one_chat();
        set_rule(&conn, &[Area::Files, Area::People], Rule::Always).unwrap();
        answer_here(&conn, id, &[Area::Files], Some(false)).unwrap();
        assert_eq!(allowed(&conn, Some(id)), Access::of([Area::People]));

        answer_here(&conn, id, &[Area::Work], Some(true)).unwrap();
        set_rule(&conn, &[Area::Work, Area::People], Rule::Never).unwrap();
        assert!(allowed(&conn, Some(id)).is_nothing());
        let answers = Answers::read(&conn, Some(id)).unwrap();
        assert!(!answers.is_open(Area::Work), "never isn't asked again");
        assert!(!answers.is_open(Area::Files), "nor is a no in this chat");
    }

    #[test]
    fn what_cannot_be_read_is_no_yes() {
        let (_dir, conn, id) = store_of_one_chat();
        for raw in [
            "",
            "yes",
            "[]",
            r#"{"calendar":true,"post":"always","files":"sometimes"}"#,
        ] {
            db::set_setting(&conn, EVERY_CHAT, raw).unwrap();
            assert!(allowed(&conn, Some(id)).is_nothing(), "{raw}");
        }
    }

    #[test]
    fn a_chat_that_goes_takes_its_answers_with_it() {
        let (dir, conn, id) = store_of_one_chat();
        answer_here(&conn, id, &[Area::People], Some(true)).unwrap();
        crate::chat::delete_conversation_inner(&conn, dir.path(), id).unwrap();
        assert_eq!(db::get_setting(&conn, &one_chat(id)).unwrap(), None);
        assert!(answer_here(&conn, id, &[Area::People], Some(true)).is_err());
    }
}
