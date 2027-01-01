// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

//! What the screens read about the sync (spec 7.2 status lines, 7.4 and 7.3 "Changes to check"):
//! per account, its mode, when it last synced, whether Google signed it out, how many changes wait
//! for the user, and whether it is offline or backing off; and the list of those changes.
//!
//! "Changes to check" is derived, never stored as a list of its own: the open conflicts on a link,
//! a link whose contact was deleted in Google (`gone`), a contact that changed before PM could delete
//! it ([`crate::people::deletes`]) or an iCloud list that did, and the label notes of [`super::groups`]. Nothing resolves silently,
//! however old. A person in Trash raises none but the question about their own delete (they are out of
//! sight until restored). The answers to these are the write slice's.
//!
//! The items hold contact values (a conflict's two values, a person's name), so none of these types
//! derives `Debug`.

use std::collections::{BTreeMap, BTreeSet};

use rusqlite::{params, Connection};
use serde::Serialize;

use super::answers;
use super::groups::{self, NOTE_COLLIDES, NOTE_UNWRITABLE};
use super::outbound_icloud::lists;
use super::pass_icloud;
use crate::contacts_accounts::{self, AccountsRead, Acct, AcctKey, GivenUp, ListsMode, SyncMode};
use crate::error::Result;
use crate::people::fold::fold_key;
use crate::people::{
    deletes, outbox, unreadable, PROVIDER_VCARD, STATE_GONE, STATE_LINKED, STATE_PENDING_DELETE,
};
use crate::people_google::merge::{Conflict, LABEL_KIND};

/// What the runtime knows that the store doesn't (in memory, per account).
#[derive(Clone, Default)]
pub struct Live {
    /// The last pass couldn't reach Google: "Offline, last synced 09:14".
    pub offline: bool,
    /// Waiting out a rate limit or a failure before the next try.
    pub backing_off: bool,
    /// A pass for this account is running now.
    pub syncing: bool,
    /// The People API isn't turned on: the sentence that says where to turn it on.
    pub error: Option<String>,
}

/// One account as the sync status line shows it.
#[derive(Serialize)]
pub struct AccountStatus {
    pub provider: String,
    #[serde(rename = "account")]
    pub acct: String,
    pub mode: Option<SyncMode>,
    /// When the last pass finished, an ISO instant.
    pub last_synced_at: Option<String>,
    /// Google signed PM out (or the sign-in is gone): nothing syncs until the account is reconnected.
    pub signed_out: bool,
    /// Items in "Changes to check" for this account.
    pub changes_to_check: i64,
    /// Contacts the last complete full sync could not take (no room on the person, a value PM
    /// refuses): they are in Google and not in PM. A Copy once account keeps this after its sign-in
    /// goes, so the copy is never reported as whole when it wasn't. For an Apple account in sync, the
    /// cards PM has gone on without since are counted too, and one that has read since isn't.
    pub skipped: i64,
    /// Lists Apple never gave, so PM went on without them (never Google's, and none while the account's
    /// lists are left alone).
    pub skipped_lists: i64,
    pub offline: bool,
    pub backing_off: bool,
    pub syncing: bool,
    pub error: Option<String>,
    /// Since when Sync is Paused (an ISO instant); `None` when it is On.
    pub paused_since: Option<String>,
}

/// Every account Contacts knows, with its sync state. `live` says what the runtime knows of one.
pub fn account_statuses(
    conn: &Connection,
    live: impl Fn(Acct<'_>) -> Live,
) -> Result<Vec<AccountStatus>> {
    let accounts = AccountsRead::read(conn)?.all(|_| None);
    let mut full_syncs = BTreeMap::new();
    for provider in contacts_accounts::providers() {
        for (email, at) in contacts_accounts::full_syncs_of(conn, provider)? {
            full_syncs.insert(Acct::new(provider, &email).key(), at);
        }
    }
    let mut out = Vec::with_capacity(accounts.len());
    for a in accounts {
        let this = Acct::new(&a.provider, &a.email);
        let (last_synced_at, state): (Option<String>, Option<String>) = conn
            .query_row(
                "SELECT last_synced_at, state FROM connector_sources WHERE id = ?1",
                params![contacts_accounts::source_id_for(this)],
                |r| Ok((r.get(0)?, r.get(1)?)),
            )
            .map(|(at, st): (Option<String>, String)| (at, Some(st)))
            .unwrap_or((None, None));
        let paused_since = contacts_accounts::paused_since_for(conn, this)?;
        // A paused account says it is paused, not what the last pass before the pause ran into.
        let live = if paused_since.is_some() {
            Live::default()
        } else {
            live(this)
        };
        // A finished Copy once has no row any more (it went with the sign-in): its date is the one
        // the full sync kept.
        let full = full_syncs.get(&this.key());
        let last_synced_at = last_synced_at.or_else(|| full.map(|f| f.at.clone()));
        // PM gives up on a card, or gets it after all, in any pass; the full sync's note is a week old
        // at most. The cursor has today's answer while the account has one.
        let noted = full.map_or(GivenUp::default(), |f| f.given_up);
        let given_up = pass_icloud::given_up(conn, this)?.unwrap_or(noted);
        // Lists the user told PM to leave alone aren't ones it went without.
        let leaves_lists = contacts_accounts::lists_for(conn, this)?.mode == ListsMode::Off;
        out.push(AccountStatus {
            skipped: full.map_or(0, |f| f.skipped) - noted.contacts + given_up.contacts,
            skipped_lists: if leaves_lists { 0 } else { given_up.lists },
            changes_to_check: changes(conn, Some(this))?
                .iter()
                .map(ChangeItem::weight)
                .sum(),
            mode: a.mode,
            last_synced_at,
            signed_out: state.as_deref() == Some("unreachable"),
            offline: live.offline,
            backing_off: live.backing_off,
            syncing: live.syncing,
            // Before what else went wrong in the pass that stopped the sending.
            error: match paused_since {
                None => super::sending_stopped::sentence(conn, this)?.or(live.error),
                Some(_) => live.error,
            },
            paused_since,
            provider: a.provider,
            acct: a.email,
        });
    }
    Ok(out)
}

/// One thing to look at.
#[derive(Serialize)]
#[serde(tag = "kind", rename_all = "snake_case")]
pub enum ChangeItem {
    /// Both sides changed a field (or an item's attribute) differently. Among them, with nothing to choose
    /// and only to be read once, that PM can't read the contact it has something for ([`unreadable`]).
    Conflicts {
        provider: String,
        #[serde(rename = "account")]
        acct: String,
        source_id: i64,
        person_id: i64,
        person_name: String,
        conflicts: Vec<Conflict>,
    },
    /// The contact was deleted in Google Contacts. PM keeps the person until the user decides.
    Deleted {
        provider: String,
        #[serde(rename = "account")]
        acct: String,
        source_id: i64,
        person_id: i64,
        person_name: String,
        /// When PM learned of it, an ISO instant.
        deleted_at: Option<String>,
    },
    /// The user deleted this contact in PM and asked PM to delete it at the provider too, where it has
    /// changed since: nothing was deleted there ([`crate::people::deletes`]). The person is in Trash, or
    /// gone from PM for good.
    DeleteChanged {
        provider: String,
        #[serde(rename = "account")]
        acct: String,
        source_id: i64,
        person_id: Option<i64>,
        /// `None` once the person has been deleted for good: PM no longer knows who it was.
        person_name: Option<String>,
        /// They are in Trash (switched off with the tick, they are still among everyone).
        in_trash: bool,
        /// When PM found it changed, an ISO instant.
        found_at: String,
        /// PM can't read what it says now, so it won't delete it: keeping it there is the one answer.
        unreadable: bool,
    },
    /// The user deleted this label in PM, and the iCloud list it was has changed since: nothing was
    /// deleted there ([`crate::people::outbox::ListCheck`]).
    ListDeleteChanged {
        provider: String,
        #[serde(rename = "account")]
        acct: String,
        /// The list's path, which the answer names it by. Not for showing.
        list: String,
        /// The label's name, as it was in PM.
        label_name: String,
        /// When PM found it changed, an ISO instant.
        found_at: String,
    },
    /// PM can't change this label's iCloud list without losing something of it: what the user did to the
    /// label stays in PM. Nothing to choose, only to be read once ([`groups::NOTE_UNWRITABLE`]).
    ListUnwritable {
        provider: String,
        #[serde(rename = "account")]
        acct: String,
        label_id: i64,
        label_name: String,
    },
    /// A group PM had linked to a label was deleted in Google.
    LabelDeleted {
        provider: String,
        #[serde(rename = "account")]
        acct: String,
        label_id: i64,
        label_name: String,
    },
    /// Google renamed a group to a name another PM label already has.
    LabelCollides {
        provider: String,
        #[serde(rename = "account")]
        acct: String,
        label_id: i64,
        label_name: String,
        google_name: String,
        /// Whether "Merge them" is on offer: the label that already has that name has no link on
        /// this account (the answer refuses otherwise), so the screen hides the button.
        can_merge: bool,
        /// The accounts where merging also deletes a list, because they have one for each of the two
        /// labels: the screen says so beside the button.
        also_deletes: Vec<answers::ListAt>,
    },
}

impl ChangeItem {
    /// How many changes this item counts as: each open question is one.
    fn weight(&self) -> i64 {
        match self {
            ChangeItem::Conflicts { conflicts, .. } => conflicts.len() as i64,
            _ => 1,
        }
    }
}

/// The questions about contacts that changed before PM deleted them, by person name.
fn changed_deletes(conn: &Connection, only: Option<&AcctKey>) -> Result<Vec<ChangeItem>> {
    let mut stmt = conn.prepare(
        "SELECT s.id, s.person_id, p.display_name, s.provider, s.account, s.conflicts, \
                p.trashed_at IS NOT NULL \
           FROM person_sources s LEFT JOIN people p ON p.id = s.person_id \
          WHERE s.provider <> ?1 AND s.state = ?2 AND s.conflicts IS NOT NULL \
            AND (?3 IS NULL OR (s.provider = ?3 AND s.account = ?4)) \
          ORDER BY p.sort_key IS NULL, p.sort_key, s.id",
    )?;
    let (provider, email) = (
        only.map(|a| a.provider.as_str()),
        only.map(|a| a.email.as_str()),
    );
    let rows = stmt
        .query_map(
            params![PROVIDER_VCARD, STATE_PENDING_DELETE, provider, email],
            |r| {
                let conflicts: Option<String> = r.get(5)?;
                let Some(asked) = deletes::asked(conflicts.as_deref()) else {
                    return Ok(None);
                };
                Ok(Some(ChangeItem::DeleteChanged {
                    source_id: r.get(0)?,
                    person_id: r.get(1)?,
                    person_name: r.get(2)?,
                    provider: r.get(3)?,
                    acct: r.get(4)?,
                    in_trash: r.get(6)?,
                    found_at: asked.at,
                    unreadable: asked.unreadable,
                }))
            },
        )?
        .collect::<std::result::Result<Vec<_>, _>>()?;
    Ok(rows.into_iter().flatten().collect())
}

/// The questions about iCloud lists that changed before PM deleted them. Like the label notes they wait,
/// unasked, while the account's lists aren't kept in sync.
fn changed_list_deletes(conn: &Connection, only: Option<&AcctKey>) -> Result<Vec<ChangeItem>> {
    let mut out = Vec::new();
    for (key, op) in outbox::list_deletes_asked(conn, only.map(AcctKey::as_acct))? {
        let check = op.check.unwrap_or_default();
        let Some((_, found_at)) = check.asked else {
            continue;
        };
        if contacts_accounts::sends_lists_for(conn, key.as_acct())? {
            out.push(ChangeItem::ListDeleteChanged {
                provider: key.provider,
                acct: key.email,
                list: op.external_id,
                label_name: check.name,
                found_at,
            });
        }
    }
    Ok(out)
}

/// The items waiting for the user, for one account or all of them: conflicts (a contact file's among them,
/// [`super::from_file`], on no account) and deleted contacts by person name, then the deletes PM held back (contacts, then lists), then label notes. People in Trash
/// are left out of all but the second.
pub fn changes(conn: &Connection, only: Option<Acct<'_>>) -> Result<Vec<ChangeItem>> {
    let only = only.map(|a| a.key());
    let mut stmt = conn.prepare(
        "SELECT s.id, s.person_id, p.display_name, s.provider, s.account, s.state, s.synced_at, \
                s.conflicts \
           FROM person_sources s JOIN people p ON p.id = s.person_id \
          WHERE p.trashed_at IS NULL \
            AND ((s.state = ?2 AND s.provider <> ?1) OR (s.conflicts IS NOT NULL AND s.state = ?3)) \
          ORDER BY p.sort_key, s.id",
    )?;
    type Row = (
        i64,
        i64,
        String,
        String,
        String,
        String,
        Option<String>,
        Option<String>,
    );
    let rows = stmt
        .query_map(params![PROVIDER_VCARD, STATE_GONE, STATE_LINKED], |r| {
            Ok((
                r.get(0)?,
                r.get(1)?,
                r.get(2)?,
                r.get(3)?,
                r.get(4)?,
                r.get(5)?,
                r.get(6)?,
                r.get(7)?,
            ))
        })?
        .collect::<std::result::Result<Vec<Row>, _>>()?;
    drop(stmt);
    let mut out = Vec::new();
    for (source_id, person_id, person_name, provider, acct, state, synced_at, conflicts) in rows {
        let this = AcctKey {
            provider: provider.clone(),
            email: acct.clone(),
        };
        if only.as_ref().is_some_and(|o| *o != this) {
            continue;
        }
        if state == STATE_GONE {
            out.push(ChangeItem::Deleted {
                provider,
                acct,
                source_id,
                person_id,
                person_name,
                deleted_at: synced_at,
            });
            continue;
        }
        let mut open: Vec<Conflict> = conflicts
            .as_deref()
            .and_then(|t| serde_json::from_str(t).ok())
            .unwrap_or_default();
        open.retain(|c| !unreadable::is_seen(c));
        // Lists left alone, or only copied: a question about a label waits, unasked, for Keep in sync
        // like the list notes below. Neither answer could be kept: the lists and the labels are apart.
        if open.iter().any(|c| c.field == LABEL_KIND)
            && !contacts_accounts::sends_lists_for(conn, this.as_acct())?
        {
            open.retain(|c| c.field != LABEL_KIND);
        }
        if !open.is_empty() {
            out.push(ChangeItem::Conflicts {
                provider,
                acct,
                source_id,
                person_id,
                person_name,
                conflicts: open,
            });
        }
    }
    out.extend(changed_deletes(conn, only.as_ref())?);
    out.extend(changed_list_deletes(conn, only.as_ref())?);
    let accounts: BTreeSet<AcctKey> = match only {
        Some(a) => BTreeSet::from([a]),
        None => {
            let mut stmt = conn.prepare(
                "SELECT DISTINCT provider, account FROM label_sources WHERE provider <> ?1 \
                    AND external_id IS NOT NULL",
            )?;
            let found = stmt
                .query_map(params![PROVIDER_VCARD], |r| {
                    Ok(AcctKey {
                        provider: r.get(0)?,
                        email: r.get(1)?,
                    })
                })?
                .collect::<std::result::Result<_, _>>()?;
            found
        }
    };
    for key in accounts {
        let acct = key.as_acct();
        // Lists left alone, or only copied: their notes wait, unasked, for Keep in sync.
        if !contacts_accounts::sends_lists_for(conn, acct)? {
            continue;
        }
        for note in groups::notes_of(conn, acct)? {
            let Ok(label_name) = conn.query_row(
                "SELECT name FROM contact_labels WHERE id = ?1",
                params![note.label_id],
                |r| r.get::<_, String>(0),
            ) else {
                continue;
            };
            if note.kind == NOTE_UNWRITABLE
                && (note.answered || !lists::is_apart(conn, acct, note.label_id, &label_name)?)
            {
                continue;
            }
            out.push(if note.kind == NOTE_UNWRITABLE {
                ChangeItem::ListUnwritable {
                    provider: key.provider.clone(),
                    acct: key.email.clone(),
                    label_id: note.label_id,
                    label_name,
                }
            } else if note.kind == NOTE_COLLIDES {
                // The same test `answer_label_collision` makes before it merges.
                let kept = match groups::label_by_key(conn, &fold_key(&note.name))? {
                    Some(kept)
                        if kept != note.label_id
                            && groups::link_row(conn, acct, kept)?.is_none() =>
                    {
                        Some(kept)
                    }
                    _ => None,
                };
                let also_deletes = match kept {
                    Some(kept) => answers::lists_a_merge_deletes(conn, note.label_id, kept)?,
                    None => Vec::new(),
                };
                ChangeItem::LabelCollides {
                    provider: key.provider.clone(),
                    acct: key.email.clone(),
                    label_id: note.label_id,
                    label_name,
                    google_name: note.name,
                    can_merge: kept.is_some(),
                    also_deletes,
                }
            } else {
                ChangeItem::LabelDeleted {
                    provider: key.provider.clone(),
                    acct: key.email.clone(),
                    label_id: note.label_id,
                    label_name,
                }
            });
        }
    }
    Ok(out)
}
