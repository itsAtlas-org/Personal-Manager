// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

//! What another device of the person's has to be told of (INVARIANTS.md I-54): for every task, stack, project,
//! milestone, Pinboard card and thing PM remembers, an id that is the same on all devices, and when each part of it
//! last changed.
//!
//! Nothing is sent anywhere by this. It is what a link between two devices needs to have been kept all along:
//! a time can't be worked out afterwards, and a thing that is gone leaves nothing to read.
//!
//! **Triggers write it, not the code that changes a task.** Tasks, projects and milestones are written from a
//! dozen places, and SQLite itself changes them when a project or a stack goes (`ON DELETE SET NULL`). A
//! trigger misses none of these, and its mark is in the same transaction as the change. They are temporary
//! triggers, made on each connection by [`start`]: what is carried is one list here ([`KINDS`]), a new column
//! needs no database step, and a copy of the store that is opened to be stripped or looked at marks nothing.
//!
//! **Two tables.** `sync_ids` has a row for each thing: its kind, its key in PM's own table, its id for every
//! device, and whether it is still there. `sync_marks` has the times. The mark with no field is the thing
//! itself: made, brought back, or gone. A field has one only if it changed after that; without one it is as old
//! as the thing. `turn` counts up with every change, so that "what changed since" never asks a clock.
//!
//! A time is never earlier than the one it follows, even when a clock was put back or another device's runs
//! ahead: what was done later to one thing counts as later (`after`).
//!
//! What came from another device (`linked::take`) is written with the triggers told to be [`quietly`] there:
//! its marks are the ones that came with it, and `via` says from which device.
//!
//! No value is in either table, and no name once a thing is gone: only ids, fields and times.

use rusqlite::{params, Connection};

use crate::error::Result;

mod board;
pub(crate) use board::{changes as board_changes, HELD_BY, HOLDS};

#[cfg(test)]
mod tests;

/// One of PM's tables whose rows go to another device.
pub(crate) struct Kind {
    /// What `sync_ids.kind` says.
    pub name: &'static str,
    pub table: &'static str,
    /// The column the table knows a row by. It means nothing on another device, unless `own_id`.
    pub key: &'static str,
    /// Whether the key is an id for every device itself.
    pub own_id: bool,
    /// The columns that are carried, each with a time of its own.
    pub carried: &'static [&'static str],
    /// Those of them that say where a thing stands and not what it is. Such a change doesn't keep a thing
    /// that was deleted on another device, and isn't told of when two meet.
    pub light: &'static [&'static str],
    /// Those of them that name another thing, and its kind.
    pub names: &'static [(&'static str, &'static str)],
    /// Columns that are said once, with the thing.
    pub once: &'static [&'static str],
    /// The other columns, which aren't: a test holds the lists to the table, so that a new column is
    /// decided about.
    #[cfg_attr(not(test), allow(dead_code))]
    stays: &'static [&'static str],
}

pub(crate) const PROJECT: &str = "project";
pub(crate) const MILESTONE: &str = "milestone";
pub(crate) const STACK: &str = "stack";
pub(crate) const TASK: &str = "task";
/// What lost when two devices had changed the same (`linked::take`).
pub(crate) const CLASH: &str = "clash";

/// The mod storage that is the Pinboard, and the kind its cards have.
pub(crate) const BOARD: (&str, &str) = ("atlas.pinboard", "board");
pub(crate) const CARD: &str = "card";

/// What PM remembers about the person. It has its ids and marks, and the link neither sends nor takes it
/// (`linked::tell::kinds`, INVARIANTS.md I-61): that is a decision of its own.
pub(crate) const MEMORY: &str = "memory";

/// In the order in which one can name another.
pub(crate) const KINDS: [Kind; 6] = [
    Kind {
        name: PROJECT,
        table: "projects",
        key: "name",
        own_id: false,
        carried: &["name", "size", "blocked_by", "importance", "archived_at"],
        light: &[],
        names: &[("blocked_by", PROJECT)],
        once: &["created_at"],
        // `deadline` and `parent` are no longer read (milestones hold the one, #278 dropped the other).
        // `entity_id` is this store's own number for the name. `last_touched` is about this device.
        stays: &[
            "deadline",
            "parent",
            "entity_id",
            "last_touched",
            "updated_at",
        ],
    },
    Kind {
        name: MILESTONE,
        table: "project_milestones",
        key: "id",
        own_id: false,
        carried: &[
            "project_name",
            "label",
            "due_date",
            "event_uid",
            "state",
            "sort_order",
            "status",
            "source_type",
            "external_id",
            "status_changed_at",
            "in_progress_quiet_until",
        ],
        light: &[
            "project_name",
            "sort_order",
            "status_changed_at",
            "in_progress_quiet_until",
        ],
        names: &[("project_name", PROJECT)],
        once: &["created_at"],
        stays: &["id", "updated_at"],
    },
    Kind {
        name: STACK,
        table: "task_stacks",
        key: "id",
        own_id: false,
        carried: &["title", "kind", "note"],
        light: &[],
        names: &[],
        once: &["created_at"],
        stays: &["id", "updated_at"],
    },
    Kind {
        name: TASK,
        table: "tasks",
        key: "id",
        own_id: false,
        carried: &[
            "title",
            "why",
            "project_name",
            "milestone_id",
            "event_uid",
            "do_start",
            "do_end",
            "deadline",
            "deadline_kind",
            "deadline_from",
            "status",
            "completed_at",
            "lane",
            "stack_id",
            "parked",
            "ordinal",
        ],
        // SQLite takes the three links away itself when what they name is deleted.
        light: &[
            "project_name",
            "milestone_id",
            "stack_id",
            "ordinal",
            "completed_at",
        ],
        names: &[
            ("project_name", PROJECT),
            ("milestone_id", MILESTONE),
            ("stack_id", STACK),
        ],
        once: &["source", "created_at"],
        stays: &["id", "updated_at"],
    },
    Kind {
        name: CLASH,
        table: "sync_clashes",
        key: "id",
        own_id: true,
        carried: &["kind", "uid", "field", "kept", "lost", "lost_by", "at"],
        light: &[],
        names: &[],
        once: &[],
        stays: &["id"],
    },
    Kind {
        name: MEMORY,
        table: "preferences",
        key: "id",
        own_id: false,
        carried: &[
            "scope",
            "entity_id",
            "condition",
            "value",
            "user_confirmed",
            "kind",
            "person_id",
            "starts_on",
            "ends_on",
            "replaces",
        ],
        light: &[],
        names: &[],
        // Said once, with the memory. The chat it was said in is on this device.
        once: &["source", "created_at"],
        stays: &[
            "id",
            "confidence",
            "updated_at",
            "conversation_id",
            "message_id",
        ],
    },
];

const NOW: &str = "strftime('%Y-%m-%dT%H:%M:%fZ','now')";
/// Every writer leaves a mark with the number it took, so the highest one never goes away and no number is
/// given twice.
pub(crate) const NEXT: &str = "(SELECT COALESCE(MAX(turn), 0) + 1 FROM sync_marks)";
const OVER: &str =
    "ON CONFLICT(kind, uid, field) DO UPDATE SET at = excluded.at, turn = excluded.turn, via = NULL";
/// A row in it, and the triggers of this connection write nothing.
const QUIET: &str = "marks_quiet";

/// Now, or right after the latest mark that `which` picks where that is later than this device's clock.
fn after(which: &str) -> String {
    format!(
        "MAX({NOW}, COALESCE((SELECT strftime('%Y-%m-%dT%H:%M:%fZ', MAX(m.at), '+0.001 seconds') \
           FROM sync_marks m WHERE {which}), ''))"
    )
}

/// The kind of that name, if it is one of PM's tables.
pub(crate) fn kind(name: &str) -> Option<&'static Kind> {
    KINDS.iter().find(|k| k.name == name)
}

/// Do `what` without a mark: the caller writes them.
pub(crate) fn quietly<T>(conn: &Connection, what: impl FnOnce() -> Result<T>) -> Result<T> {
    conn.execute(&format!("INSERT INTO temp.{QUIET} VALUES (1)"), [])?;
    let done = what();
    conn.execute(&format!("DELETE FROM temp.{QUIET}"), [])?;
    done
}

fn is_quiet(conn: &Connection) -> Result<bool> {
    let made: bool = conn.query_row(
        "SELECT EXISTS (SELECT 1 FROM temp.sqlite_master WHERE name = ?1)",
        [QUIET],
        |r| r.get(0),
    )?;
    Ok(made
        && conn.query_row(
            &format!("SELECT EXISTS (SELECT 1 FROM temp.{QUIET})"),
            [],
            |r| r.get(0),
        )?)
}

/// Say of a thing that it changed as a whole, just now and later than `than`.
pub(crate) fn again(conn: &Connection, kind: &str, uid: &str, than: &str) -> Result<()> {
    conn.execute(
        "UPDATE sync_marks SET at = ?3 WHERE kind = ?1 AND uid = ?2 AND field = '' AND at < ?3",
        params![kind, uid, than],
    )?;
    conn.execute(
        &format!(
            "INSERT INTO sync_marks(kind, uid, field, at, turn) \
               SELECT i.kind, i.uid, '', {}, {NEXT} FROM sync_ids i WHERE i.kind = ?1 AND i.uid = ?2 {OVER}",
            after("m.kind = i.kind AND m.uid = i.uid"),
        ),
        params![kind, uid],
    )?;
    conn.execute(
        "DELETE FROM sync_marks WHERE kind = ?1 AND uid = ?2 AND field <> ''",
        params![kind, uid],
    )?;
    Ok(())
}

/// Say of one field that it changed just now, and later than `than`.
pub(crate) fn field_again(
    conn: &Connection,
    kind: &str,
    uid: &str,
    field: &str,
    than: &str,
) -> Result<()> {
    conn.execute(
        &format!(
            "INSERT INTO sync_marks(kind, uid, field, at, turn) \
               SELECT i.kind, i.uid, ?3, MAX({}, COALESCE(strftime('%Y-%m-%dT%H:%M:%fZ', ?4, '+0.001 seconds'), '')), {NEXT} \
                 FROM sync_ids i WHERE i.kind = ?1 AND i.uid = ?2 {OVER}",
            after("m.kind = i.kind AND m.uid = i.uid AND m.field IN ('', ?3)"),
        ),
        params![kind, uid, field, than],
    )?;
    Ok(())
}

/// Mark every change on this connection from here on. For a store that is open to be used, after its database
/// steps ran.
pub(crate) fn start(conn: &Connection) -> Result<()> {
    let mut sql = format!("CREATE TEMP TABLE IF NOT EXISTS {QUIET} (on_ INTEGER);");
    for kind in &KINDS {
        sql.push_str(&triggers(kind));
    }
    sql.push_str(&board_triggers());
    conn.execute_batch(&sql)?;
    first_look_at_the_board(conn)
}

/// Mark nothing any more: for a test that takes the schema back to an older one.
#[cfg(test)]
pub(crate) fn stop(conn: &Connection) {
    let made: Vec<String> = conn
        .prepare(
            "SELECT name FROM temp.sqlite_master WHERE type = 'trigger' AND name LIKE 'marks_%'",
        )
        .unwrap()
        .query_map([], |r| r.get(0))
        .unwrap()
        .collect::<std::result::Result<_, _>>()
        .unwrap();
    for name in made {
        conn.execute_batch(&format!("DROP TRIGGER temp.{name}"))
            .unwrap();
    }
}

/// What every trigger asks first.
fn awake() -> String {
    format!("NOT EXISTS (SELECT 1 FROM temp.{QUIET})")
}

/// A mark for the thing itself, which takes the marks of its fields away.
fn itself(kind: &str, uid: &str) -> String {
    format!(
        "INSERT INTO sync_marks(kind, uid, field, at, turn) \
           SELECT i.kind, i.uid, '', {at}, {NEXT} FROM sync_ids i WHERE i.kind = '{kind}' AND i.uid = {uid} {OVER}; \
         DELETE FROM sync_marks WHERE kind = '{kind}' AND uid = {uid} AND field <> '';",
        at = after("m.kind = i.kind AND m.uid = i.uid"),
    )
}

fn triggers(kind: &Kind) -> String {
    let Kind {
        name,
        table,
        key,
        carried,
        own_id,
        ..
    } = kind;
    let uid = |row: &str| {
        format!(
            "(SELECT uid FROM sync_ids WHERE kind = '{name}' AND key = CAST({row}.{key} AS TEXT))"
        )
    };
    let changed: Vec<String> = carried
        .iter()
        .map(|field| {
            let mut when = format!("old.{field} IS NOT new.{field}");
            if *field == "project_name" {
                // A project that was renamed is the same project ([`project_renamed`]), and nothing moved.
                when.push_str(&format!(
                    " AND (old.{field} IS NULL OR EXISTS \
                        (SELECT 1 FROM sync_ids WHERE kind = '{PROJECT}' AND key = old.{field}))"
                ));
            }
            format!("SELECT '{field}' AS field WHERE {when}")
        })
        .collect();
    // A task that is put back has its number again, and so its id. A project's key is its name, which is not
    // kept once the project is gone: one made later with that name is another project.
    let gone_key = match *name == PROJECT {
        true => ", key = uid",
        false => "",
    };
    let new_uid = match own_id {
        true => format!("new.{key}"),
        false => "lower(hex(randomblob(16)))".to_owned(),
    };
    format!(
        "CREATE TEMP TRIGGER IF NOT EXISTS marks_{name}_made AFTER INSERT ON main.{table} WHEN {awake} BEGIN \
           INSERT INTO sync_ids(kind, key, uid) \
             VALUES ('{name}', CAST(new.{key} AS TEXT), {new_uid}) \
             ON CONFLICT(kind, key) DO UPDATE SET there = 1; \
           {made} \
         END; \
         CREATE TEMP TRIGGER IF NOT EXISTS marks_{name}_changed AFTER UPDATE OF {columns} ON main.{table} \
           WHEN {awake} BEGIN \
           INSERT INTO sync_marks(kind, uid, field, at, turn) \
             SELECT i.kind, i.uid, f.field, {at}, {NEXT} \
               FROM ({changed}) f, sync_ids i \
              WHERE i.kind = '{name}' AND i.key = CAST(new.{key} AS TEXT) {OVER}; \
         END; \
         CREATE TEMP TRIGGER IF NOT EXISTS marks_{name}_gone AFTER DELETE ON main.{table} WHEN {awake} BEGIN \
           {gone} \
           UPDATE sync_ids SET there = 0{gone_key} \
            WHERE kind = '{name}' AND key = CAST(old.{key} AS TEXT); \
         END;",
        made = itself(name, &uid("new")),
        gone = itself(name, &uid("old")),
        columns = carried.join(", "),
        changed = changed.join(" UNION ALL "),
        awake = awake(),
        at = after("m.kind = i.kind AND m.uid = i.uid AND m.field IN ('', f.field)"),
    )
}

/// The Pinboard is one value, the whole board, and stays so: [`board_changes`] says which of its cards
/// changed. A board that goes as a whole (the mod was uninstalled) deletes no card on another device.
fn board_triggers() -> String {
    let (mod_id, key) = BOARD;
    let body = |old: &str, only_new: &str| {
        let found = format!(
            "(SELECT json_extract(value, '$[0]') AS id, json_extract(value, '$[1]') AS field, \
                     json_extract(value, '$[2]') AS there \
                FROM json_each(pm_board_changes({old}, new.value))) c"
        );
        format!(
            "INSERT INTO sync_marks(kind, uid, field, at, turn) \
               SELECT '{CARD}', c.id, c.field, {at}, {NEXT} FROM {found} WHERE {only_new} {OVER}; \
             DELETE FROM sync_marks WHERE kind = '{CARD}' AND field <> '' \
                AND uid IN (SELECT c.id FROM {found} WHERE c.field = '' AND {only_new}); \
             INSERT INTO sync_ids(kind, key, uid, there) \
               SELECT '{CARD}', c.id, c.id, c.there FROM {found} WHERE c.field = '' AND {only_new} \
               ON CONFLICT(kind, key) DO UPDATE SET there = excluded.there;",
            at = after(&format!(
                "m.kind = '{CARD}' AND m.uid = c.id AND (c.field = '' OR m.field IN ('', c.field))"
            )),
        )
    };
    let this = format!(
        "new.mod_id = '{mod_id}' AND new.key = '{key}' AND {}",
        awake()
    );
    format!(
        "CREATE TEMP TRIGGER IF NOT EXISTS marks_board_made AFTER INSERT ON main.mod_kv WHEN {this} BEGIN \
           {made} \
         END; \
         CREATE TEMP TRIGGER IF NOT EXISTS marks_board_changed AFTER UPDATE OF value ON main.mod_kv \
           WHEN {this} AND old.value IS NOT new.value BEGIN \
           {changed} \
         END;",
        // A board that comes back may hold cards that are known.
        made = body(
            "NULL",
            &format!(
                "NOT EXISTS (SELECT 1 FROM sync_ids k WHERE k.kind = '{CARD}' AND k.key = c.id AND k.there)"
            )
        ),
        changed = body("old.value", "1"),
    )
}

/// The cards of a board from before there were marks: as old as the board's last change. A database step
/// can't do it, as SQL alone doesn't know a card.
fn first_look_at_the_board(conn: &Connection) -> Result<()> {
    let (mod_id, key) = BOARD;
    let none: bool = conn.query_row(
        "SELECT NOT EXISTS (SELECT 1 FROM sync_ids WHERE kind = ?1)",
        [CARD],
        |r| r.get(0),
    )?;
    if !none {
        return Ok(());
    }
    let tx = conn.unchecked_transaction()?;
    let cards = "FROM mod_kv b, json_each(pm_board_changes(NULL, b.value)) c \
                 WHERE b.mod_id = ?1 AND b.key = ?2";
    tx.execute(
        &format!(
            "INSERT INTO sync_marks(kind, uid, field, at, turn) \
               SELECT '{CARD}', json_extract(c.value, '$[0]'), '', b.updated_at, {NEXT} {cards}"
        ),
        params![mod_id, key],
    )?;
    tx.execute(
        &format!(
            "INSERT INTO sync_ids(kind, key, uid) \
               SELECT '{CARD}', json_extract(c.value, '$[0]'), json_extract(c.value, '$[0]') {cards}"
        ),
        params![mod_id, key],
    )?;
    tx.commit()?;
    Ok(())
}

/// A rename makes a row of the new name and deletes the old one (`projects::rename_project_satellites`). Said
/// between the two, this makes the new row the same project under another name. The old name is then nobody's,
/// by which the triggers see that the tasks and milestones which change name didn't move.
pub(crate) fn project_renamed(conn: &Connection, old: &str, new: &str) -> Result<()> {
    let known: bool = conn.query_row(
        "SELECT EXISTS (SELECT 1 FROM sync_ids WHERE kind = ?1 AND key = ?2)",
        params![PROJECT, old],
        |r| r.get(0),
    )?;
    if !known {
        return Ok(());
    }
    conn.execute(
        "DELETE FROM sync_marks WHERE kind = ?1 \
            AND uid = (SELECT uid FROM sync_ids WHERE kind = ?1 AND key = ?2)",
        params![PROJECT, new],
    )?;
    conn.execute(
        "DELETE FROM sync_ids WHERE kind = ?1 AND key = ?2",
        params![PROJECT, new],
    )?;
    conn.execute(
        "UPDATE sync_ids SET key = ?3 WHERE kind = ?1 AND key = ?2",
        params![PROJECT, old, new],
    )?;
    if is_quiet(conn)? {
        return Ok(());
    }
    conn.execute(
        &format!(
            "INSERT INTO sync_marks(kind, uid, field, at, turn) \
               SELECT i.kind, i.uid, 'name', {}, {NEXT} FROM sync_ids i WHERE i.kind = ?1 AND i.key = ?2 {OVER}",
            after("m.kind = i.kind AND m.uid = i.uid AND m.field IN ('', 'name')"),
        ),
        params![PROJECT, new],
    )?;
    Ok(())
}
