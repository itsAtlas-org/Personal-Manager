// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

//! The marks (`crate::marks`) and the rows they are about, as a link needs them: with ids that every device
//! knows, and never this store's own numbers.

use std::collections::BTreeMap;

use rusqlite::types::Value as Sql;
use rusqlite::{params, Connection, OptionalExtension};
use serde_json::{json, Value};

use super::say::{named, names, Again};
use crate::error::{Error, Result};
use crate::marks::{self, Kind, NEXT};

/// A thing's fields as they are sent. `None` is a card's property that isn't there.
pub(super) type Fields = BTreeMap<String, Option<Value>>;

#[derive(Clone, Debug)]
pub(super) struct Mark {
    pub at: String,
    pub turn: i64,
    /// The device it came from, or none if it was made here.
    pub via: Option<String>,
}

/// What is known of a thing.
#[derive(Debug)]
pub(super) struct Known {
    /// Its key in PM's own table.
    pub key: String,
    pub there: bool,
    pub it: Mark,
    /// The fields that changed after it was made.
    pub fields: BTreeMap<String, Mark>,
}

impl Known {
    pub fn of(&self, field: &str) -> &Mark {
        self.fields.get(field).unwrap_or(&self.it)
    }

    pub fn latest(&self) -> &str {
        let fields = self.fields.values().map(|m| m.at.as_str()).max();
        fields.unwrap_or_default().max(&self.it.at)
    }
}

pub(super) fn known(conn: &Connection, kind: &str, uid: &str) -> Result<Option<Known>> {
    let id: Option<(String, bool)> = conn
        .prepare_cached("SELECT key, there FROM sync_ids WHERE kind = ?1 AND uid = ?2")?
        .query_row(params![kind, uid], |r| Ok((r.get(0)?, r.get(1)?)))
        .optional()?;
    let Some((key, there)) = id else {
        return Ok(None);
    };
    let mut fields: BTreeMap<String, Mark> = conn
        .prepare_cached("SELECT field, at, turn, via FROM sync_marks WHERE kind = ?1 AND uid = ?2")?
        .query_map(params![kind, uid], |r| {
            let (at, turn, via) = (r.get(1)?, r.get(2)?, r.get(3)?);
            Ok((r.get(0)?, Mark { at, turn, via }))
        })?
        .collect::<rusqlite::Result<_>>()?;
    let it = fields.remove("").unwrap_or(Mark {
        at: String::new(),
        turn: 0,
        via: None,
    });
    Ok(Some(Known {
        key,
        there,
        it,
        fields,
    }))
}

/// The id of what has this key here.
pub(super) fn uid_of(conn: &Connection, kind: &str, key: &str) -> Result<Option<String>> {
    Ok(conn
        .prepare_cached("SELECT uid FROM sync_ids WHERE kind = ?1 AND key = ?2 AND there")?
        .query_row(params![kind, key], |r| r.get(0))
        .optional()?)
}

pub(super) fn key_of(conn: &Connection, kind: &str, uid: &str) -> Result<Option<String>> {
    let uid = meant(conn, kind, uid)?;
    Ok(conn
        .prepare_cached("SELECT key FROM sync_ids WHERE kind = ?1 AND uid = ?2 AND there")?
        .query_row(params![kind, uid], |r| r.get(0))
        .optional()?)
}

/// The id a thing goes by now: two projects of one name, made on two devices, became one.
pub(super) fn meant(conn: &Connection, kind: &str, uid: &str) -> Result<String> {
    Ok(conn
        .prepare_cached("SELECT means FROM sync_aliases WHERE kind = ?1 AND uid = ?2")?
        .query_row(params![kind, uid], |r| r.get(0))
        .optional()?
        .unwrap_or_else(|| uid.to_owned()))
}

/// The ids that now mean this one.
pub(super) fn other_ids(conn: &Connection, kind: &str, uid: &str) -> Result<Vec<String>> {
    Ok(conn
        .prepare_cached("SELECT uid FROM sync_aliases WHERE kind = ?1 AND means = ?2")?
        .query_map(params![kind, uid], |r| r.get(0))?
        .collect::<rusqlite::Result<_>>()?)
}

/// Know nothing of this id any more.
pub(super) fn forget(conn: &Connection, kind: &str, uid: &str) -> Result<()> {
    for table in ["sync_ids", "sync_marks"] {
        conn.execute(
            &format!("DELETE FROM {table} WHERE kind = ?1 AND uid = ?2"),
            params![kind, uid],
        )?;
    }
    Ok(())
}

/// Two ids turned out to be one thing. Every device keeps the lower one, whoever noticed first.
pub(super) fn same_thing(conn: &Connection, kind: &str, here: &str, there: &str) -> Result<String> {
    let (stays, goes) = match here < there {
        true => (here, there),
        false => (there, here),
    };
    if stays == goes {
        return Ok(stays.to_owned());
    }
    if goes == here {
        forget(conn, kind, stays)?;
        for table in ["sync_ids", "sync_marks"] {
            conn.execute(
                &format!("UPDATE {table} SET uid = ?3 WHERE kind = ?1 AND uid = ?2"),
                params![kind, goes, stays],
            )?;
        }
    }
    conn.execute(
        "UPDATE sync_aliases SET means = ?3 WHERE kind = ?1 AND means = ?2",
        params![kind, goes, stays],
    )?;
    conn.execute(
        "INSERT OR REPLACE INTO sync_aliases(kind, uid, means) VALUES (?1, ?2, ?3)",
        params![kind, goes, stays],
    )?;
    told_again(conn, kind, stays)?;
    Ok(stays.to_owned())
}

/// Everybody is told of this thing once more, without a new time. Who knows it by another id has to hear it.
pub(super) fn told_again(conn: &Connection, kind: &str, uid: &str) -> Result<()> {
    conn.execute(
        &format!(
            "UPDATE sync_marks SET turn = {NEXT}, via = NULL WHERE kind = ?1 AND uid = ?2 AND field = ''"
        ),
        params![kind, uid],
    )?;
    Ok(())
}

/// Write the mark of something that came from `via`.
pub(super) fn mark(
    conn: &Connection,
    kind: &str,
    uid: &str,
    field: &str,
    at: &str,
    via: &str,
) -> Result<()> {
    conn.prepare_cached(&format!(
        "INSERT INTO sync_marks(kind, uid, field, at, turn, via) VALUES (?1, ?2, ?3, ?4, {NEXT}, ?5) \
         ON CONFLICT(kind, uid, field) DO UPDATE SET at = excluded.at, turn = excluded.turn, via = excluded.via"
    ))?
    .execute(params![kind, uid, field, at, via])?;
    Ok(())
}

pub(super) fn unmark_fields(conn: &Connection, kind: &str, uid: &str) -> Result<()> {
    conn.prepare_cached("DELETE FROM sync_marks WHERE kind = ?1 AND uid = ?2 AND field <> ''")?
        .execute(params![kind, uid])?;
    Ok(())
}

pub(super) fn set_id(
    conn: &Connection,
    kind: &str,
    key: &str,
    uid: &str,
    there: bool,
) -> Result<()> {
    conn.prepare_cached("DELETE FROM sync_ids WHERE kind = ?1 AND (key = ?2 OR uid = ?3)")?
        .execute(params![kind, key, uid])?;
    conn.prepare_cached("INSERT INTO sync_ids(kind, key, uid, there) VALUES (?1, ?2, ?3, ?4)")?
        .execute(params![kind, key, uid, there])?;
    Ok(())
}

/// What `device` was asked for and hasn't sent yet.
pub(super) fn asks(conn: &Connection, device: &str) -> Result<Vec<Again>> {
    Ok(conn
        .prepare_cached("SELECT kind, uid, than FROM link_asks WHERE device = ?1")?
        .query_map([device], |r| {
            let (kind, uid, than) = (r.get(0)?, r.get(1)?, r.get(2)?);
            Ok(Again { kind, uid, than })
        })?
        .collect::<rusqlite::Result<_>>()?)
}

pub(super) fn ask(conn: &Connection, device: &str, again: &Again) -> Result<()> {
    conn.prepare_cached(
        "INSERT OR REPLACE INTO link_asks(device, kind, uid, than) VALUES (?1, ?2, ?3, ?4)",
    )?
    .execute(params![device, again.kind, again.uid, again.than])?;
    Ok(())
}

pub(super) fn answered(conn: &Connection, device: &str, kind: &str, uid: &str) -> Result<()> {
    conn.prepare_cached("DELETE FROM link_asks WHERE device = ?1 AND kind = ?2 AND uid = ?3")?
        .execute(params![device, kind, uid])?;
    Ok(())
}

pub(super) fn last_turn(conn: &Connection) -> Result<i64> {
    Ok(
        conn.query_row("SELECT COALESCE(MAX(turn), 0) FROM sync_marks", [], |r| {
            r.get(0)
        })?,
    )
}

fn said(value: Sql) -> Value {
    match value {
        Sql::Integer(x) => json!(x),
        Sql::Real(x) => json!(x),
        Sql::Text(x) => json!(x),
        Sql::Null | Sql::Blob(_) => Value::Null,
    }
}

fn kept(value: &Value) -> Result<Sql> {
    Ok(match value {
        Value::Null => Sql::Null,
        Value::String(x) => Sql::Text(x.clone()),
        Value::Bool(x) => Sql::Integer(i64::from(*x)),
        Value::Number(x) => match (x.as_i64(), x.as_f64()) {
            (Some(x), _) => Sql::Integer(x),
            (None, Some(x)) => Sql::Real(x),
            (None, None) => Sql::Null,
        },
        Value::Array(_) | Value::Object(_) => {
            return Err(Error::Other("a field of an unknown shape".into()))
        }
    })
}

/// The row's carried columns, as they are sent.
pub(super) fn row(conn: &Connection, kind: &Kind, key: &str) -> Result<Option<Fields>> {
    let Some(mut fields) = columns(conn, kind, kind.carried, key)? else {
        return Ok(None);
    };
    for (field, names_a) in kind.names {
        let Some(Some(value)) = fields.get_mut(*field) else {
            continue;
        };
        let key = match &*value {
            Value::String(key) => key.clone(),
            Value::Number(key) => key.to_string(),
            _ => continue,
        };
        match uid_of(conn, names_a, &key)? {
            Some(uid) => *value = names(&uid),
            // A name that was only typed stays a name. A number means nothing elsewhere.
            None if value.is_string() => {}
            None => *value = Value::Null,
        }
    }
    Ok(Some(fields))
}

pub(super) fn columns(
    conn: &Connection,
    kind: &Kind,
    which: &[&str],
    key: &str,
) -> Result<Option<Fields>> {
    if which.is_empty() {
        return Ok(Some(Fields::new()));
    }
    let sql = format!(
        "SELECT {} FROM {} WHERE CAST({} AS TEXT) = ?1",
        which.join(", "),
        kind.table,
        kind.key
    );
    Ok(conn
        .prepare_cached(&sql)?
        .query_row([key], |r| {
            let mut fields = Fields::new();
            for (at, column) in which.iter().enumerate() {
                fields.insert((*column).to_owned(), Some(said(r.get(at)?)));
            }
            Ok(fields)
        })
        .optional()?)
}

/// A field's value for this store's own column. Something that isn't here is nothing.
fn column(conn: &Connection, kind: &Kind, field: &str, value: Option<&Value>) -> Result<Sql> {
    let Some(value) = value else {
        return Ok(Sql::Null);
    };
    let Some((_, names_a)) = kind.names.iter().find(|(f, _)| *f == field) else {
        return kept(value);
    };
    let Some(uid) = named(value) else {
        // A project's name that was only typed.
        return match marks::kind(names_a).is_some_and(|k| k.key == "name")
            && field != "project_name"
        {
            true => kept(value),
            false => Ok(Sql::Null),
        };
    };
    Ok(match key_of(conn, names_a, uid)? {
        None => Sql::Null,
        Some(key) => match marks::kind(names_a).map(|k| k.key) {
            Some("id") => Sql::Integer(key.parse().map_err(|_| Error::Other("no number".into()))?),
            _ => Sql::Text(key),
        },
    })
}

/// Write fields of a row that is there.
pub(super) fn update(conn: &Connection, kind: &Kind, key: &str, changes: &Fields) -> Result<()> {
    let mut set = Vec::new();
    let mut values = Vec::new();
    for (field, value) in changes {
        values.push(column(conn, kind, field, value.as_ref())?);
        set.push(format!("{field} = ?{}", values.len()));
    }
    if set.is_empty() {
        return Ok(());
    }
    if !kind.own_id {
        set.push("updated_at = strftime('%Y-%m-%dT%H:%M:%fZ','now')".into());
    }
    values.push(Sql::Text(key.to_owned()));
    conn.execute(
        &format!(
            "UPDATE {} SET {} WHERE CAST({} AS TEXT) = ?{}",
            kind.table,
            set.join(", "),
            kind.key,
            values.len()
        ),
        rusqlite::params_from_iter(values),
    )?;
    Ok(())
}

/// Make a row, and say its key.
pub(super) fn insert(conn: &Connection, kind: &Kind, uid: &str, fields: &Fields) -> Result<String> {
    let mut columns: Vec<&str> = Vec::new();
    let mut values = Vec::new();
    if kind.own_id {
        columns.push(kind.key);
        values.push(Sql::Text(uid.to_owned()));
    }
    let known = || kind.carried.iter().chain(kind.once).copied();
    for name in known() {
        if let Some(value) = fields.get(name) {
            let value = column(conn, kind, name, value.as_ref())?;
            // What the table fills in itself.
            if value != Sql::Null {
                columns.push(name);
                values.push(value);
            }
        }
    }
    let places: Vec<String> = (1..=values.len()).map(|n| format!("?{n}")).collect();
    conn.execute(
        &format!(
            "INSERT INTO {}({}) VALUES ({})",
            kind.table,
            columns.join(", "),
            places.join(", ")
        ),
        rusqlite::params_from_iter(values),
    )?;
    Ok(match kind.own_id {
        true => uid.to_owned(),
        false => conn.last_insert_rowid().to_string(),
    })
}
