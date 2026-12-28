// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

//! A person's links to the places their record came from (`person_sources`): a vCard file, or a
//! Google contact. This module owns the one rule that keeps those links from
//! outliving the person's data: [`retire`] and the tombstone it leaves (spec 2.2).
//!
//! A purge deletes the person, but an account's link (Google's, or any provider's) must not simply
//! vanish: the next sync would list that contact again and bring the person straight back. So an
//! account source is kept as a **tombstone** holding ids only (the provider's id for the contact,
//! the contact's source id, and the random `uid`s the person went by), and every file source is
//! deleted outright. No row with a name, an email or a note outlives its person.

use rusqlite::{params, Connection, OptionalExtension};
use serde::Serialize;
use serde_json::{json, Value};

use super::{
    deletes, require_transaction, unreadable, PROVIDER_ICLOUD, PROVIDER_VCARD, STATE_IGNORED,
    STATE_LINKED, STATE_PENDING_DELETE,
};
use crate::contacts_accounts::{self, Acct};
use crate::error::Result;

/// One link as the record shows it ("Imported from a file on 12-11-2026"). Never carries the
/// stored snapshot, which is a copy of the source's contact and so holds contact values.
#[derive(Clone, Serialize)]
pub struct SourceInfo {
    pub id: i64,
    pub provider: String,
    /// The account the link belongs to (a lowercased address; empty for a file).
    #[serde(rename = "account")]
    pub acct: String,
    pub state: String,
    pub synced_at: Option<String>,
    pub created_at: String,
    /// PM changed something since the last write to the source.
    pub dirty: bool,
    /// How many "same field changed" questions are open.
    pub open_conflicts: usize,
    /// A create PM sent was never found in a complete listing since: the record offers Retry
    /// (spec 7.5, Create).
    pub retry: bool,
    /// Fields Google would not keep for this link ("Google didn't keep: ..."): PM keeps its value
    /// and never sends them again. Field words, never values.
    pub didnt_keep: Vec<String>,
}

impl std::fmt::Debug for SourceInfo {
    /// Ids and a count only, like every type that sits near contact values.
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        f.debug_struct("SourceInfo")
            .field("id", &self.id)
            .field("open_conflicts", &self.open_conflicts)
            .finish_non_exhaustive()
    }
}

/// Every id a person goes by: their own `uid` first, then each uid folded into them by a merge.
/// `None` when no such person exists.
pub fn idents_of(conn: &Connection, person_id: i64) -> Result<Option<Vec<String>>> {
    let row: Option<(String, Option<String>)> = conn
        .query_row(
            "SELECT uid, merged_uids FROM people WHERE id = ?1",
            params![person_id],
            |r| Ok((r.get(0)?, r.get(1)?)),
        )
        .optional()?;
    Ok(row.map(|(own, folded)| {
        let mut all = vec![own];
        all.extend(parse_ident_list(folded.as_deref()));
        all
    }))
}

/// The strings of a JSON array column (`people.merged_uids`), or none for NULL or damage: a
/// malformed value must cost a lookup, never fail a purge.
pub fn parse_ident_list(json_text: Option<&str>) -> Vec<String> {
    json_text
        .and_then(|t| serde_json::from_str::<Value>(t).ok())
        .and_then(|v| match v {
            Value::Array(items) => Some(
                items
                    .into_iter()
                    .filter_map(|i| i.as_str().map(str::to_string))
                    .collect(),
            ),
            _ => None,
        })
        .unwrap_or_default()
}

/// Whether a snapshot already has the tombstone shape: an object holding `pm_uids` (an array) and
/// nothing beyond that and `source_id`.
pub fn is_tombstone(snapshot: &Value) -> bool {
    match snapshot.as_object() {
        Some(o) => {
            o.get("pm_uids").is_some_and(Value::is_array)
                && o.keys().all(|k| k == "pm_uids" || k == "source_id")
        }
        None => false,
    }
}

/// The Google CONTACT source id held in a stored snapshot (the Google person's `metadata.sources`
/// entry of type CONTACT), or `None`. Google's id for the contact survives a change of resource
/// name, which is why a tombstone keeps it.
fn contact_source_id(snapshot: &Value) -> Option<String> {
    let sources = snapshot
        .pointer("/metadata/sources")
        .or_else(|| snapshot.get("sources"))?
        .as_array()?;
    sources
        .iter()
        .find(|s| s.get("type").and_then(Value::as_str) == Some("CONTACT"))
        .and_then(|s| s.get("id"))
        .and_then(Value::as_str)
        .map(str::to_string)
}

/// The snapshot a tombstone holds: `{"pm_uids": [...], "source_id": ...}`, random ids only.
///
/// Idempotent: handed a snapshot that already is a tombstone it keeps that `source_id` and takes
/// the union of its `pm_uids` with `idents`, so retiring twice (a purge after a merge, a retry after
/// a crash) never loses the id that lets a later listing recognise the contact.
pub fn tombstone_snapshot(old: Option<&str>, idents: &[String]) -> String {
    let parsed: Option<Value> = old.and_then(|s| serde_json::from_str(s).ok());
    let mut pm_idents: Vec<String> = Vec::new();
    let mut source_id: Option<String> = None;
    if let Some(v) = &parsed {
        if is_tombstone(v) {
            pm_idents = v["pm_uids"]
                .as_array()
                .map(|a| {
                    a.iter()
                        .filter_map(|i| i.as_str().map(str::to_string))
                        .collect()
                })
                .unwrap_or_default();
            source_id = v
                .get("source_id")
                .and_then(Value::as_str)
                .map(str::to_string);
        } else {
            source_id = contact_source_id(v);
        }
    }
    for ident in idents {
        if !pm_idents.contains(ident) {
            pm_idents.push(ident.clone());
        }
    }
    json!({ "pm_uids": pm_idents, "source_id": source_id }).to_string()
}

/// Retire the sources of people about to be deleted (spec 2.2 step 2). Every file source is
/// deleted; every account source of any provider, a pending create included, becomes a tombstone:
/// `state` is
/// `ignored` (a `pending_delete` keeps its state, so the delete is still sent, and with it the version
/// PM agreed on and any question about the delete, which it is checked against: [`super::deletes`]),
/// `etag`, `conflicts` and `dirty_at` are cleared, and the snapshot is replaced by
/// [`tombstone_snapshot`]. The link row keeps its provider, account, external id and dates, which are
/// ids and not personal data.
///
/// Must run in the caller's transaction, before the people rows go (the FK then nulls `person_id`
/// on the tombstones). A person with no sources, or an unknown id, is a no-op.
pub fn retire(tx: &Connection, person_ids: &[i64]) -> Result<()> {
    require_transaction(tx)?;
    for &person_id in person_ids {
        let Some(idents) = idents_of(tx, person_id)? else {
            continue;
        };
        tx.execute(
            "DELETE FROM person_sources WHERE person_id = ?1 AND provider = ?2",
            params![person_id, PROVIDER_VCARD],
        )?;
        let mut stmt = tx.prepare(
            "SELECT id, state, snapshot, etag, conflicts FROM person_sources \
              WHERE person_id = ?1 AND provider <> ?2",
        )?;
        type Row = (i64, String, Option<String>, Option<String>, Option<String>);
        let rows = stmt
            .query_map(params![person_id, PROVIDER_VCARD], |r| {
                Ok((r.get(0)?, r.get(1)?, r.get(2)?, r.get(3)?, r.get(4)?))
            })?
            .collect::<std::result::Result<Vec<Row>, _>>()?;
        drop(stmt);
        for (source_id, state, snapshot, etag, conflicts) in rows {
            // What was noted beside the link holds the person's values and names.
            super::outbox::clear_pm_only(tx, source_id)?;
            let (next_state, version, question) = if state == STATE_PENDING_DELETE {
                (
                    STATE_PENDING_DELETE,
                    deletes::agreed_version(etag.as_deref(), snapshot.as_deref()),
                    deletes::only_the_question(conflicts.as_deref()),
                )
            } else {
                (STATE_IGNORED, None, None)
            };
            tx.execute(
                "UPDATE person_sources \
                    SET state = ?2, etag = ?4, conflicts = ?5, dirty_at = NULL, snapshot = ?3 \
                  WHERE id = ?1",
                params![
                    source_id,
                    next_state,
                    tombstone_snapshot(snapshot.as_deref(), &idents),
                    version,
                    question
                ],
            )?;
        }
    }
    Ok(())
}

/// How many links "Forget this account's links" removed.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize)]
pub struct ForgottenLinks {
    /// Rows of `person_sources`: linked, copied, waiting and tombstoned alike.
    pub people: usize,
    /// Rows of `label_sources`.
    pub labels: usize,
}

/// Delete every link of one account: its `person_sources` (tombstones and waiting deletes too) and
/// its `label_sources`. The provider and the lowercased address are the account the rows are stored
/// under, so another provider's account at the same address is not touched.
///
/// Only the links go. No person, label, detail or timeline row is touched, and nothing is sent to
/// the provider, so a waiting delete is dropped rather than carried out. The caller stops the account's
/// sync first, or the next pass would list every contact again and bring each one back as a new
/// person. Must run in the caller's transaction.
pub fn forget_account_links_in(tx: &Connection, acct: Acct) -> Result<ForgottenLinks> {
    require_transaction(tx)?;
    // What the links owed or noted goes with them: a rename for a group PM no longer knows, and the
    // fields Google would not keep for sources that are about to go.
    let source_ids: Vec<i64> = {
        let mut stmt =
            tx.prepare("SELECT id FROM person_sources WHERE provider = ?1 AND account = ?2")?;
        let rows = stmt
            .query_map(params![acct.provider, acct.email], |r| r.get(0))?
            .collect::<std::result::Result<Vec<i64>, _>>()?;
        rows
    };
    for id in source_ids {
        super::outbox::clear_pm_only(tx, id)?;
    }
    super::outbox::drop_account_ops(tx, acct)?;
    crate::contacts_sync::groups::forget_account(tx, acct)?;
    let people = tx.execute(
        "DELETE FROM person_sources WHERE provider = ?1 AND account = ?2",
        params![acct.provider, acct.email],
    )?;
    let labels = tx.execute(
        "DELETE FROM label_sources WHERE provider = ?1 AND account = ?2",
        params![acct.provider, acct.email],
    )?;
    Ok(ForgottenLinks { people, labels })
}

/// [`forget_account_links_in`] in a transaction of its own.
pub fn forget_account_links(conn: &Connection, acct: Acct) -> Result<ForgottenLinks> {
    super::in_tx(conn, |tx| forget_account_links_in(tx, acct))
}

/// A person's links, oldest first.
pub fn sources_of(conn: &Connection, person_id: i64) -> Result<Vec<SourceInfo>> {
    let mut stmt = conn.prepare(
        "SELECT id, provider, account, state, synced_at, created_at, dirty_at IS NOT NULL, conflicts \
           FROM person_sources WHERE person_id = ?1 ORDER BY id",
    )?;
    let mut rows = stmt
        .query_map(params![person_id], |r| {
            let conflicts: Option<String> = r.get(7)?;
            // Of a link waiting to be deleted, only the question about that is open.
            let open_conflicts = if r.get::<_, String>(3)? == STATE_PENDING_DELETE {
                usize::from(deletes::asked(conflicts.as_deref()).is_some())
            } else {
                let seen = unreadable::is_answered(conflicts.as_deref());
                parse_ident_list_len(conflicts.as_deref()) - usize::from(seen)
            };
            Ok(SourceInfo {
                id: r.get(0)?,
                provider: r.get(1)?,
                acct: r.get(2)?,
                state: r.get(3)?,
                synced_at: r.get(4)?,
                created_at: r.get(5)?,
                dirty: r.get(6)?,
                open_conflicts,
                retry: false,
                didnt_keep: Vec::new(),
            })
        })?
        .collect::<std::result::Result<Vec<_>, _>>()?;
    drop(stmt);
    for row in &mut rows {
        if row.provider == PROVIDER_VCARD {
            continue;
        }
        row.didnt_keep = super::outbox::pm_only_fields(conn, row.id)?;
        row.retry = retry_offered(conn, row)?;
    }
    Ok(rows)
}

/// Whether a create PM sent is still unanswered after a complete listing that began after it was
/// sent: nothing in Google carries its `pm.uid`, so the record offers Retry.
fn retry_offered(conn: &Connection, row: &SourceInfo) -> Result<bool> {
    retry_offered_for(
        conn,
        Acct::new(&row.provider, &row.acct),
        &row.state,
        row.dirty,
        row.synced_at.as_deref(),
    )
}

/// Whether Retry is offered for the source with `source_id` (the command checks before it acts).
pub fn retry_ready(conn: &Connection, source_id: i64) -> Result<bool> {
    let row: Option<(String, String, String, bool, Option<String>)> = conn
        .query_row(
            "SELECT provider, account, state, dirty_at IS NOT NULL, synced_at FROM person_sources \
              WHERE id = ?1 AND provider <> ?2",
            params![source_id, PROVIDER_VCARD],
            |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?, r.get(3)?, r.get(4)?)),
        )
        .optional()?;
    match row {
        Some((provider, email, state, dirty, synced)) => retry_offered_for(
            conn,
            Acct::new(&provider, &email),
            &state,
            dirty,
            synced.as_deref(),
        ),
        None => Ok(false),
    }
}

fn retry_offered_for(
    conn: &Connection,
    acct: Acct,
    state: &str,
    dirty: bool,
    synced_at: Option<&str>,
) -> Result<bool> {
    if state != super::STATE_PENDING_CREATE || dirty {
        return Ok(false);
    }
    let Some(sent) = synced_at else {
        return Ok(false);
    };
    let cursor: Option<Option<String>> = conn
        .query_row(
            "SELECT cursor FROM connector_sources WHERE id = ?1",
            params![contacts_accounts::source_id_for(acct)],
            |r| r.get(0),
        )
        .optional()?;
    let full_at = cursor
        .flatten()
        .and_then(|t| serde_json::from_str::<Value>(&t).ok())
        .and_then(|v| v.get("full_at").and_then(Value::as_str).map(str::to_string));
    let at = |t: &str| chrono::DateTime::parse_from_rfc3339(t).ok();
    Ok(match (full_at.as_deref().and_then(at), at(sent)) {
        // A listing that finished after the send, and a quarter of an hour after it.
        (Some(listed), Some(sent)) => {
            listed > sent && listed - sent >= chrono::Duration::minutes(15)
        }
        _ => false,
    })
}

/// A link PM had stopped reading (switched off, or waiting to be deleted) is live again. What changed
/// at the provider meanwhile was passed over, and no later change list will name it: the link is marked,
/// so the next send reads the contact and merges it. An Apple link lets go of its version too, which has
/// the next pass read the card and the lists it is in, whether or not anything is sent
/// (`contacts_sync::pass_icloud`), and of what PM's last write was to be checked against: by now nobody can
/// tell what Apple made of it from what a person has done there since.
pub fn live_again(tx: &Connection, source_id: i64) -> Result<()> {
    require_transaction(tx)?;
    unreadable::forget(tx, source_id)?;
    tx.execute(
        "UPDATE person_sources SET state = ?2, dirty_at = ?3, \
                snapshot = CASE WHEN json_valid(snapshot) \
                    THEN json_remove(snapshot, '$.unchecked') ELSE snapshot END, \
                etag = CASE WHEN provider = ?4 THEN NULL ELSE etag END \
          WHERE id = ?1",
        params![source_id, STATE_LINKED, super::now(tx)?, PROVIDER_ICLOUD],
    )?;
    Ok(())
}

/// A source whose delete Google confirmed (or that Google no longer has): it becomes a stripped
/// `ignored` tombstone (ids only, spec 2.2), kept with its person until the purge, so a late echo of
/// the contact never re-links or resurrects anyone. Idempotent. Must run in the caller's
/// transaction.
pub fn confirm_delete(tx: &Connection, source_id: i64, stamp: &str) -> Result<()> {
    require_transaction(tx)?;
    let row: Option<(Option<i64>, Option<String>)> = tx
        .query_row(
            "SELECT person_id, snapshot FROM person_sources WHERE id = ?1",
            params![source_id],
            |r| Ok((r.get(0)?, r.get(1)?)),
        )
        .optional()?;
    let Some((person, snapshot)) = row else {
        return Ok(());
    };
    let idents = match person {
        Some(p) => idents_of(tx, p)?.unwrap_or_default(),
        None => Vec::new(),
    };
    tx.execute(
        "UPDATE person_sources \
            SET state = ?2, etag = NULL, conflicts = NULL, dirty_at = NULL, snapshot = ?3, synced_at = ?4 \
          WHERE id = ?1",
        params![
            source_id,
            STATE_IGNORED,
            tombstone_snapshot(snapshot.as_deref(), &idents),
            stamp
        ],
    )?;
    super::outbox::clear_pm_only(tx, source_id)?;
    Ok(())
}

/// The length of a JSON array column, 0 for NULL or damage.
fn parse_ident_list_len(json_text: Option<&str>) -> usize {
    json_text
        .and_then(|t| serde_json::from_str::<Value>(t).ok())
        .and_then(|v| v.as_array().map(Vec::len))
        .unwrap_or(0)
}

/// The person a provider's item is linked to: `(provider, account, external id)` is unique among
/// links that have an id. A purged tombstone (no person) answers `None`; a `state = 'ignored'`
/// tombstone of a delete Google confirmed keeps its `person_id` until the purge, so it still
/// answers `Some`. The Google sync finds its people through its own query, which carries `state`
/// (`contacts_sync::matching`), so it never re-links a tombstone through this; [`sources_of`] and
/// the list's `link_states` likewise report such a row as the person's link.
pub fn person_for_source(
    conn: &Connection,
    provider: &str,
    acct: &str,
    external_id: &str,
) -> Result<Option<i64>> {
    Ok(conn
        .query_row(
            "SELECT person_id FROM person_sources \
              WHERE provider = ?1 AND account = ?2 AND external_id = ?3 AND person_id IS NOT NULL",
            params![provider, acct, external_id],
            |r| r.get(0),
        )
        .optional()?)
}

/// The person an id belongs to, and whether they are in Trash: their own `uid`, or a uid folded
/// into them by a merge (so a file exported before the merge still finds the survivor). A person in
/// Trash is still found: restoring them is the import's job (E4). The import asks the two halves
/// apart (own uid, then folded uids); this is the one-call form the tests pin.
#[cfg(test)]
pub fn person_for_ident(conn: &Connection, ident: &str) -> Result<Option<(i64, bool)>> {
    if let Some(found) = person_for_own_ident(conn, ident)? {
        return Ok(Some(found));
    }
    Ok(conn
        .query_row(
            "SELECT id, trashed_at IS NOT NULL FROM people \
              WHERE merged_uids IS NOT NULL \
                AND EXISTS (SELECT 1 FROM json_each(merged_uids) WHERE value = ?1) LIMIT 1",
            params![ident],
            |r| Ok((r.get(0)?, r.get(1)?)),
        )
        .optional()?)
}

/// The person whose own `uid` this is (an index lookup), and whether they are in Trash. A bulk
/// caller asks this per card and takes the folded ids from [`merged_ident_owners`] once, because
/// the folded ids sit in a JSON column no index reaches.
pub fn person_for_own_ident(conn: &Connection, ident: &str) -> Result<Option<(i64, bool)>> {
    Ok(conn
        .query_row(
            "SELECT id, trashed_at IS NOT NULL FROM people WHERE uid = ?1",
            params![ident],
            |r| Ok((r.get(0)?, r.get(1)?)),
        )
        .optional()?)
}

/// Every uid a merge folded into someone, and the person it folded into.
pub fn merged_ident_owners(conn: &Connection) -> Result<std::collections::HashMap<String, i64>> {
    let mut stmt = conn.prepare(
        "SELECT j.value, p.id FROM people p, json_each(p.merged_uids) j \
          WHERE p.merged_uids IS NOT NULL ORDER BY p.id DESC",
    )?;
    let rows = stmt
        .query_map([], |r| Ok((r.get::<_, String>(0)?, r.get::<_, i64>(1)?)))?
        .collect::<std::result::Result<Vec<_>, _>>()?;
    Ok(rows.into_iter().collect())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_contact_source_id_is_read_from_the_google_shape() {
        let snap = json!({"metadata": {"sources": [
            {"type": "PROFILE", "id": "p1"},
            {"type": "CONTACT", "id": "c42", "etag": "e"}
        ]}, "names": [{"givenName": "Invented"}]})
        .to_string();
        let out: Value =
            serde_json::from_str(&tombstone_snapshot(Some(&snap), &["u1".to_string()])).unwrap();
        assert_eq!(out["source_id"], "c42");
        assert_eq!(out["pm_uids"], json!(["u1"]));
        assert_eq!(out.as_object().unwrap().len(), 2, "ids only");
    }

    #[test]
    fn a_tombstone_is_recognised_by_its_shape() {
        assert!(is_tombstone(&json!({"pm_uids": [], "source_id": null})));
        assert!(is_tombstone(&json!({"pm_uids": ["a"]})));
        assert!(!is_tombstone(&json!({"pm_uids": [], "names": []})));
        assert!(!is_tombstone(&json!([1])));
    }

    #[test]
    fn a_damaged_snapshot_still_leaves_a_clean_tombstone() {
        let out: Value =
            serde_json::from_str(&tombstone_snapshot(Some("{not json"), &["u1".to_string()]))
                .unwrap();
        assert_eq!(out, json!({"pm_uids": ["u1"], "source_id": null}));
    }
}
