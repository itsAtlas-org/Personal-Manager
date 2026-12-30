// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

//! Where each thing PM shows of a person is stored: in PM alone, or in Google and iCloud too. The record
//! says it beside whatever isn't in every place, and once for the rest.
//!
//! **It is worked out, never looked up in a table of what a provider supports.** For each live link,
//! what PM has is merged against the copy the two last agreed on, exactly as a send would merge it
//! ([`merge`] with that copy on both other sides): what comes out as nothing to send is there, and what
//! comes out as a change isn't. Whether such a change would go is the outbound half's own answer
//! ([`plan::would_reach`], [`outbound::among_kept`], [`choices::label_difference_of`]), so this says what
//! PM will do and holds no second opinion about it. [`says`] is the whole of that, and is pure.
//!
//! **No promise PM can't keep.** A change reads as on its way ([`State::Waiting`]) only while PM is
//! sending for the account, the link is marked, and the change is one that goes. Otherwise it reads as
//! not there. A copy PM can't vouch for (switched off for this person, waiting to be deleted, an account
//! that is no longer linked) is no place at all; [`Stored::elsewhere`] says there may be one.
//!
//! Reads the store and nothing else: no network, no write. What comes out is field words, ids and
//! accounts, never a contact value, and like the rest of the address book it reaches no model, mod or
//! log (I-40).

use std::collections::{BTreeMap, HashMap, HashSet};

use rusqlite::{params, Connection};
use serde::Serialize;
use serde_json::json;

use super::apply::{self, PmSide};
use super::groups::{self, SeenVersion};
use super::matching::{self, SourceRow};
use super::outbound::{self, field_word};
use super::{choices, pass_icloud, SERVICE};
use crate::contacts_accounts::{self, Acct, AcctKey, SyncMode};
use crate::db;
use crate::error::Result;
use crate::people::card::{Card, CardDetail};
use crate::people::fold::{fold_key, value_key};
use crate::people::outbox::{self, OP_RENAME};
use crate::people::{
    self, unreadable, DETAIL_KINDS, PROVIDER_GOOGLE, PROVIDER_ICLOUD, PROVIDER_MICROSOFT,
    PROVIDER_VCARD, STATE_GONE, STATE_IGNORED, STATE_LINKED, STATE_PENDING_CREATE,
};
use crate::people_google::map::{new_item, Snap, ADDRESS_PARTS, BIRTHDAY_AS_WRITTEN, MAPPED_KINDS};
use crate::people_google::merge::{
    date_google_lacks, merge, Conflict, Send, Side, Single, LABEL_KIND,
};
use crate::people_google::plan::OneName;
use crate::people_icloud::{patch, plan};

/// `settings` key holding the links (`person_sources.id`) whose iCloud card Apple wouldn't give when a send
/// asked for it. Nothing goes to such a card until Apple does. (One it gives, and PM can't read as anybody,
/// is [`unreadable`]'s.)
const REFUSED_KEY: &str = "icloud_refused_cards";

fn refused(conn: &Connection) -> Result<Vec<i64>> {
    Ok(db::get_setting(conn, REFUSED_KEY)?
        .and_then(|t| serde_json::from_str(&t).ok())
        .unwrap_or_default())
}

/// Note whether a send was given a link's card just now (`is`: it wasn't). Says whether that is news.
pub(super) fn note_refused(conn: &Connection, link: i64, is: bool) -> Result<bool> {
    let mut links = refused(conn)?;
    if links.contains(&link) == is {
        return Ok(false);
    }
    links.retain(|l| *l != link);
    if is {
        links.push(link);
    }
    if links.is_empty() {
        db::delete_setting(conn, REFUSED_KEY)?;
    } else {
        db::set_setting(conn, REFUSED_KEY, &json!(links).to_string())?;
    }
    Ok(true)
}

/// How a thing PM has stands in one place. The order is how much of it is there: of two contacts one
/// person has on an account, the fuller one speaks for the account.
#[derive(Debug, Clone, Copy, PartialEq, Eq, PartialOrd, Ord, Serialize)]
#[serde(rename_all = "snake_case")]
pub enum State {
    /// The place says what PM says.
    Same,
    /// It is there without what the place has no box for ([`At::lacks`]).
    Partly,
    /// PM will send it: the account is sending, and nothing holds this change back.
    Waiting,
    /// PM sent it and has had no answer, so nobody can say.
    Unheard,
    /// A question about it is open in "Changes to check".
    Asked,
    /// It isn't there, and nothing says it is about to be.
    NotThere,
    /// Labels only: the account's lists and PM's labels aren't kept in step, so PM doesn't know.
    Apart,
}

/// [`State`], and what goes with it.
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
pub struct At {
    pub state: State,
    /// The place has something different for the same thing (an older address, another birthday).
    pub other: bool,
    /// What the place lacks of it: `"dates"`, `"date"` (one of its two), `"label"` or `"parts"`.
    pub lacks: Vec<&'static str>,
}

impl At {
    fn plain(state: State) -> At {
        At {
            state,
            other: false,
            lacks: Vec::new(),
        }
    }

    fn with_other(state: State, other: bool) -> At {
        At {
            other,
            ..At::plain(state)
        }
    }
}

/// Something the record shows.
#[derive(Debug, Clone, Copy, PartialEq, Eq, PartialOrd, Ord)]
pub enum What {
    /// The name, by its parts, or the whole of it for someone who has none.
    Name,
    /// A name typed over the one the parts make.
    ShownName,
    Birthday,
    Notes,
    Star,
    /// `person_details.id`.
    Detail(i64),
    /// `contact_labels.id`.
    Label(i64),
}

impl What {
    fn field(self) -> &'static str {
        match self {
            What::Name => "name",
            What::ShownName => "shown_name",
            What::Birthday => "birthday",
            What::Notes => "notes",
            What::Star => "star",
            What::Detail(_) => "detail",
            What::Label(_) => "label",
        }
    }

    fn id(self) -> Option<i64> {
        match self {
            What::Detail(id) | What::Label(id) => Some(id),
            _ => None,
        }
    }
}

/// An account whose contacts PM keeps in sync.
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
pub struct Account {
    pub provider: String,
    #[serde(rename = "account")]
    pub acct: String,
    /// PM is sending to it now.
    pub sends: bool,
    /// What it has no box for at all: kinds of detail, and `"met"` (where and when you met) and
    /// `"work_dates"` (when a job began and ended).
    pub no_box: Vec<&'static str>,
}

/// An account that has a copy of this person which PM keeps in step with.
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
pub struct Place {
    pub provider: String,
    #[serde(rename = "account")]
    pub acct: String,
    /// PM is reading it: signed in, and its Sync isn't Paused.
    pub current: bool,
    /// Its lists and PM's labels are kept in sync.
    pub labels: bool,
}

/// A thing that isn't the same in every place.
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
pub struct Thing {
    /// [`What::field`].
    pub field: &'static str,
    /// The detail's or the label's.
    pub id: Option<i64>,
    /// One for each of [`Stored::places`].
    pub at: Vec<At>,
}

/// What the record says of where a person is stored.
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
pub struct Stored {
    /// Every linked account, whether or not the person is in it.
    pub accounts: Vec<Account>,
    pub places: Vec<Place>,
    /// There is, or may be, a copy that is none of `places`: nothing is then "only in PM" for certain.
    pub elsewhere: bool,
    pub things: Vec<Thing>,
}

// --- one link --------------------------------------------------------------------------------------------

/// All that decides how one link stands to its person.
struct Link<'a> {
    provider: &'a str,
    pm: &'a PmSide,
    /// PM's name for them is the one their parts or details make: nobody typed it.
    follows: bool,
    /// What the two last agreed on.
    agreed: &'a Snap,
    open: &'a [Conflict],
    /// What the user has said stays in PM ([`outbox::kept_in_pm`]).
    kept: &'a [Conflict],
    /// The fields the provider wouldn't keep ([`outbox::pm_only_fields`]).
    pm_only: &'a [String],
    /// What PM called them before ([`outbox::former_names`]).
    former: &'a [String],
    /// PM is sending for the account, this link is marked, and its contact is one PM can read: what can go,
    /// goes.
    goes: bool,
}

/// How everything PM has of the person but their labels stands at the other end of `link`.
fn says(link: &Link<'_>) -> BTreeMap<What, At> {
    let agreed = compare(link, &link.agreed.card);
    let Some(sent) = &link.agreed.sent else {
        return agreed;
    };
    // The last write had no answer: the card says what was agreed before it, or what was sent.
    let arrived = compare(link, sent);
    let both = agreed.into_iter().map(|(what, before)| {
        let at = match arrived.get(&what) {
            Some(after) if after.state != before.state => At::plain(if link.goes {
                State::Waiting
            } else {
                State::Unheard
            }),
            _ => before,
        };
        (what, at)
    });
    both.collect()
}

/// [`says`], if what is at the other end is `theirs`.
fn compare(link: &Link<'_>, theirs: &Card) -> BTreeMap<What, At> {
    let (pm, starred) = (link.pm, link.agreed.starred);
    let mine = Side {
        card: &pm.card,
        starred: pm.starred,
        src_keys: &pm.src_keys,
    };
    let there = Side {
        card: theirs,
        starred,
        src_keys: &[],
    };
    let merged = merge(Some(&there), &mine, &there, link.open, "");
    let sends = &merged.send;
    let known = plan::Known {
        shown: pm.card.display_name.clone(),
        former: link.former.to_vec(),
        kept: outbound::among_kept(link.kept, sends, &pm.card.notes, theirs, starred),
    };
    let reaches: Vec<bool> = if link.provider == PROVIDER_ICLOUD {
        plan::would_reach(theirs, sends, &known)
    } else {
        let kept = known.kept.iter();
        let could = sends.iter().map(google_could_take);
        could
            .zip(kept)
            .map(|(could, kept)| could && !kept)
            .collect()
    };
    let missing = |at: Option<usize>, other: bool| {
        let goes = at.is_some_and(|at| {
            link.goes && reaches[at] && !link.pm_only.contains(&field_word(&sends[at]))
        });
        let state = if goes {
            State::Waiting
        } else {
            State::NotThere
        };
        At::with_other(state, other)
    };

    let single = |field: Single| {
        let (mine, held) = (field.get(&pm.card, pm.starred), field.get(theirs, starred));
        if mine == held {
            return At::plain(State::Same);
        }
        let asked = |c: &Conflict| c.field == field.word() && c.item_key.is_none();
        if link.open.iter().any(asked) {
            return At::with_other(State::Asked, held.is_some());
        }
        // Google may hold a birthday PM can't read as a day, which PM shows as a detail.
        let written = |d: &CardDetail| field == Single::BornOn && d.label == BIRTHDAY_AS_WRITTEN;
        let other = held.is_some() || theirs.details.iter().any(written);
        let set = |s: &Send| matches!(s, Send::Set(f, _) if *f == field);
        missing(sends.iter().position(set), other)
    };

    let mut out = BTreeMap::new();
    for (what, field) in [
        (What::Birthday, Single::BornOn),
        (What::Notes, Single::Notes),
        (What::Star, Single::Starred),
    ] {
        if field.get(&pm.card, pm.starred).is_some() {
            out.insert(what, single(field));
        }
    }

    // The name is one thing to the reader: it stands as the part of it that is worst off.
    let parts = [
        Single::GivenName,
        Single::MiddleName,
        Single::FamilyName,
        Single::NamePrefix,
        Single::NameSuffix,
    ];
    let has_parts = parts.iter().any(|f| f.get(&pm.card, false).is_some());
    if has_parts || !link.follows {
        let mut name = At::plain(State::Same);
        for at in parts.into_iter().map(single) {
            let other = name.other || at.other;
            name = At::with_other(name.state.max(at.state), other);
        }
        let shown = if fold_key(&theirs.display_name) == fold_key(&pm.card.display_name) {
            At::plain(State::Same)
        } else {
            let takes_it = if link.provider == PROVIDER_ICLOUD {
                plan::would_rename(theirs, &known)
            } else {
                // Google makes a name of its parts, so it takes one text only for someone with none.
                let name = OneName {
                    now: pm.card.display_name.clone(),
                    former: link.former.to_vec(),
                    typed: !link.follows,
                };
                !has_parts && name.replaces(&theirs.display_name)
            };
            let state = if link.goes && takes_it {
                State::Waiting
            } else {
                State::NotThere
            };
            At::with_other(state, !theirs.display_name.is_empty())
        };
        if !has_parts {
            // The whole of their name is the one that shows. Parts the place still has, PM took off.
            out.insert(
                What::Name,
                if name.state == State::Same {
                    shown
                } else {
                    name
                },
            );
        } else {
            out.insert(What::Name, name);
            if !link.follows {
                out.insert(What::ShownName, At::plain(shown.state));
            }
        }
    }

    for (row, d) in pm.card.details.iter().enumerate() {
        if !MAPPED_KINDS.contains(&d.kind.as_str()) {
            continue;
        }
        let own = value_key(&d.kind, &d.value, d.parts.as_ref());
        let was = pm.src_keys.get(row).filter(|key| !key.is_empty());
        let about = |c: &Conflict| {
            let key = c.item_key.as_ref();
            c.field == d.kind && key.is_some_and(|key| Some(key) == was || *key == own)
        };
        let asked = link.open.iter().filter(|c| about(c));
        let asked = asked
            .filter(|c| c.attribute.is_some() || merged.frozen_rows.contains(&row))
            .collect::<Vec<_>>();
        let change = sends.iter().position(|s| {
            matches!(s, Send::AddItem { row: at, .. } | Send::EditItem { row: at, .. } if *at == row)
        });
        let at = if !asked.is_empty() {
            At::with_other(State::Asked, asked.iter().any(|c| !c.google.is_null()))
        } else {
            match change.map(|at| (at, &sends[at])) {
                Some((
                    at,
                    Send::EditItem {
                        attrs,
                        google_key,
                        nth,
                        ..
                    },
                )) => {
                    let mut items = theirs.details.iter().filter(|t| {
                        t.kind == d.kind
                            && value_key(&t.kind, &t.value, t.parts.as_ref()) == *google_key
                    });
                    let there = items.nth(*nth);
                    // A date Google can't keep. The one it still has in its place is yet to be taken off.
                    let no_date = |attr: &str| {
                        link.provider == PROVIDER_GOOGLE
                            && date_google_lacks(d, attr)
                            && !there.is_some_and(|t| match attr {
                                "from" => t.from_date.is_some(),
                                "to" => t.to_date.is_some(),
                                // Not a part of the entry but all of it: that isn't there.
                                _ => true,
                            })
                    };
                    let boxed =
                        |attr: &&String| has_box(link.provider, &d.kind, attr) && !no_date(attr);
                    // Which of several comes first is no part of what one says.
                    let mut attrs = attrs.iter().filter(|attr| *attr != "primary").peekable();
                    if attrs.peek().is_some() && attrs.clone().any(|attr| boxed(&attr)) {
                        missing(Some(at), true)
                    } else {
                        partly(d, attrs)
                    }
                }
                Some((at, _)) => missing(Some(at), false),
                // Nothing to send of it. That is agreement only if it is there: what the provider can't
                // hold comes to nothing to send as well.
                None => {
                    let same = |t: &CardDetail| {
                        t.kind == d.kind && value_key(&t.kind, &t.value, t.parts.as_ref()) == own
                    };
                    At::plain(if theirs.details.iter().any(same) {
                        State::Same
                    } else {
                        State::NotThere
                    })
                }
            }
        };
        if let Some(id) = pm.ids.get(row) {
            out.insert(What::Detail(*id), at);
        }
    }
    out
}

/// A detail that is there, but for these attributes the place has no box for. Only what PM has to show
/// of them counts: that a job is a current one is what its being there says.
fn partly<'a>(d: &CardDetail, attrs: impl Iterator<Item = &'a String>) -> At {
    let mut lacks = Vec::new();
    let attrs: Vec<&String> = attrs.collect();
    let both = d.from_date.is_some() && d.to_date.is_some();
    // One of the two is there.
    let dates = if both
        && ["from", "to"]
            .iter()
            .any(|end| !attrs.iter().any(|a| *a == end))
    {
        "date"
    } else {
        "dates"
    };
    for attr in attrs {
        let word = match attr.as_str() {
            "from" if d.from_date.is_some() => dates,
            "to" if d.to_date.is_some() => dates,
            // The record shows no label on a job.
            "label" if d.kind != "work" && !d.label.is_empty() => "label",
            a if a.starts_with("parts.") => "parts",
            _ => continue,
        };
        if !lacks.contains(&word) {
            lacks.push(word);
        }
    }
    At {
        lacks: lacks.clone(),
        ..At::plain(if lacks.is_empty() {
            State::Same
        } else {
            State::Partly
        })
    }
}

/// Whether the provider has a box for this attribute of a detail.
fn has_box(provider: &str, kind: &str, attr: &str) -> bool {
    if provider == PROVIDER_ICLOUD {
        return patch::has_place(kind, attr);
    }
    if provider == PROVIDER_MICROSOFT {
        return crate::people_microsoft::map::has_place(kind, attr);
    }
    match attr.strip_prefix("parts.") {
        Some(part) if kind == "address" => ADDRESS_PARTS.iter().any(|(ours, _)| *ours == part),
        _ => MAPPED_KINDS.contains(&kind),
    }
}

/// Whether Google could take this change: it has a field for all that the merge compares, but for a
/// detail that makes no item of its ([`new_item`]), and a date it can't keep.
fn google_could_take(change: &Send) -> bool {
    match change {
        Send::AddItem { detail, .. } => new_item(detail).is_some(),
        _ => !change.keeps_a_date_back(),
    }
}

/// What a provider has no box for at all ([`Account::no_box`]). It is asked for the notes beside a field
/// being filled in, so for a provider PM never sends to there is nothing to say.
fn no_box(provider: &str) -> Vec<&'static str> {
    if !contacts_accounts::can_send(provider) {
        return Vec::new();
    }
    let mut none: Vec<&'static str> = DETAIL_KINDS
        .into_iter()
        .filter(|kind| !has_box(provider, kind, "value"))
        .collect();
    if !has_box(provider, "work", "from") {
        none.push("work_dates");
    }
    // Neither the merge nor a send knows of it: where you met someone is PM's own.
    none.push("met");
    none
}

// --- labels ----------------------------------------------------------------------------------------------

/// What an account knows of PM's labels, read once for all of the person's links on it.
struct Lists {
    /// They are kept in sync ([`contacts_accounts::sends_lists_for`]), or for a provider PM only reads,
    /// they are read.
    kept: bool,
    /// Labels with no list there to be on, folded: kept in PM only, or the list was deleted there.
    held: HashSet<String>,
    /// Those the user is being asked about, by label id: the list was deleted, or took another's name.
    deleted: HashSet<i64>,
    colliding: HashSet<String>,
    /// Labels whose list still has an older name, by id, and whether the new one goes.
    renamed: HashMap<i64, bool>,
}

fn lists_of(conn: &Connection, acct: Acct) -> Result<Lists> {
    let notes = groups::notes_of(conn, acct)?.into_iter();
    let deleted = notes.filter(|n| n.kind == groups::NOTE_DELETED);
    let ops = outbox::label_ops(conn, acct)?;
    let goes = outbound::to_be_sent(conn, acct, ops.clone())?;
    let mut renamed = HashMap::new();
    for op in ops.iter().filter(|o| o.kind == OP_RENAME) {
        let Some(label) = op.label_id else { continue };
        let name = groups::label_name(conn, label)?;
        if op.from != name {
            renamed.insert(label, goes.contains(op));
        }
    }
    Ok(Lists {
        kept: if contacts_accounts::can_send(acct.provider) {
            contacts_accounts::sends_lists_for(conn, acct)?
        } else {
            contacts_accounts::reads_lists_for(conn, acct)?
        },
        held: groups::label_map(conn, acct)?.held,
        deleted: deleted.map(|n| n.label_id).collect(),
        colliding: groups::colliding(conn, acct)?,
        renamed,
    })
}

/// The links a list was last sent with, while no answer to that has come.
fn unheard_on(conn: &Connection, acct: Acct, label: i64) -> Result<Vec<i64>> {
    let mut stmt = conn.prepare_cached(
        "SELECT etag FROM label_sources WHERE provider = ?1 AND account = ?2 AND label_id = ?3",
    )?;
    let stored = stmt
        .query_map(params![acct.provider, acct.email, label], |r| r.get(0))?
        .collect::<std::result::Result<Vec<Option<String>>, _>>()?;
    let sent = stored.iter().filter_map(|text| {
        let version = SeenVersion::parse(text.as_deref())?;
        Some(version.sent?.on)
    });
    Ok(sent.flatten().collect())
}

/// How each of the person's labels stands at one link: whether the account sends, whether it does for
/// this person (not for one in Trash), and whether this link has something to go.
fn label_states(
    conn: &Connection,
    acct: Acct,
    row: &SourceRow,
    lists: &Lists,
    labels: &[people::LabelRef],
    (agreed, open): (&Snap, &[Conflict]),
    (acct_sends, sending, goes): (bool, bool, bool),
) -> Result<BTreeMap<What, At>> {
    if labels.is_empty() {
        return Ok(BTreeMap::new());
    }
    if !lists.kept {
        let apart = |l: &people::LabelRef| (What::Label(l.id), At::plain(State::Apart));
        return Ok(labels.iter().map(apart).collect());
    }
    let agreed: HashSet<String> = agreed.card.labels.iter().map(|l| fold_key(l)).collect();
    let owed = choices::label_difference_of(conn, acct, row.id)?;
    let owed: HashSet<String> = owed.map_or(HashSet::new(), |d| d.put_on.into_iter().collect());
    // An iCloud list is sent for what differs, whatever became of the person's mark.
    let goes = if acct.provider == PROVIDER_ICLOUD {
        sending
    } else {
        goes
    };
    let refused = outbox::pm_only_fields(conn, row.id)?
        .iter()
        .any(|f| f == LABEL_KIND);
    let mut out = BTreeMap::new();
    for label in labels {
        let key = fold_key(&label.name);
        let asked = |c: &Conflict| c.field == LABEL_KIND && c.item_key.as_ref() == Some(&key);
        let at = if lists.deleted.contains(&label.id) {
            At::plain(State::Asked)
        } else if lists.held.contains(&key) {
            At::plain(State::NotThere)
        } else if open.iter().any(asked) || lists.colliding.contains(&key) {
            At::plain(State::Asked)
        } else if agreed.contains(&key) {
            match lists.renamed.get(&label.id) {
                None => At::plain(State::Same),
                // A rename is the label's own, and goes whoever is in Trash.
                Some(true) if acct_sends => At::with_other(State::Waiting, true),
                Some(_) => At::with_other(State::NotThere, true),
            }
        } else if goes && !refused && owed.contains(&key) {
            At::plain(State::Waiting)
        } else if unheard_on(conn, acct, label.id)?.contains(&row.id) {
            At::plain(State::Unheard)
        } else {
            At::plain(State::NotThere)
        };
        out.insert(What::Label(label.id), at);
    }
    Ok(out)
}

// --- the person ------------------------------------------------------------------------------------------

/// The accounts kept in sync, and whether PM is reading each now.
fn linked_accounts(conn: &Connection) -> Result<Vec<(AcctKey, bool)>> {
    let mut out = Vec::new();
    for provider in contacts_accounts::providers() {
        let mut stmt = conn.prepare(
            "SELECT account_email, state = 'ok' FROM connector_sources \
              WHERE provider = ?1 AND service = ?2 AND account_email IS NOT NULL \
              ORDER BY created_at",
        )?;
        let rows = stmt
            .query_map(params![provider, SERVICE], |r| {
                Ok((r.get::<_, String>(0)?, r.get::<_, bool>(1)?))
            })?
            .collect::<std::result::Result<Vec<_>, _>>()?;
        for (email, signed_in) in rows {
            let acct = Acct::new(provider, &email);
            // A Copy once account is linked only until its copy is done, and is never kept in step.
            if contacts_accounts::sync_mode_for(conn, acct)? != Some(SyncMode::Live) {
                continue;
            }
            let paused = contacts_accounts::paused_since_for(conn, acct)?.is_some();
            out.push((acct.key(), signed_in && !paused));
        }
    }
    Ok(out)
}

/// The person's account links: each with whether it is marked.
fn links_of(conn: &Connection, person_id: i64) -> Result<Vec<(i64, AcctKey, bool)>> {
    let mut stmt = conn.prepare(
        "SELECT id, provider, account, dirty_at IS NOT NULL FROM person_sources \
          WHERE person_id = ?1 AND provider <> ?2 ORDER BY id",
    )?;
    let rows = stmt
        .query_map(params![person_id, PROVIDER_VCARD], |r| {
            let acct = AcctKey {
                provider: r.get(1)?,
                email: r.get(2)?,
            };
            Ok((r.get(0)?, acct, r.get(3)?))
        })?
        .collect::<std::result::Result<Vec<_>, _>>()?;
    Ok(rows)
}

/// Where each thing of a person is stored. `sending` are the accounts PM is sending for now. With no
/// person, the accounts alone: what a new person could be added to.
pub fn stored_where(
    conn: &Connection,
    person_id: Option<i64>,
    sending: &[AcctKey],
) -> Result<Stored> {
    let linked = linked_accounts(conn)?;
    let accounts = linked.iter().map(|(acct, current)| Account {
        provider: acct.provider.clone(),
        acct: acct.email.clone(),
        sends: *current && sending.contains(acct),
        no_box: no_box(&acct.provider),
    });
    let mut stored = Stored {
        accounts: accounts.collect(),
        places: Vec::new(),
        elsewhere: false,
        things: Vec::new(),
    };
    let Some(person_id) = person_id else {
        return Ok(stored);
    };
    let person = people::get_person_core(conn, person_id)?;
    let follows = people::display_follows_parts(conn, person_id)?;
    // By account, in the order the accounts are listed in.
    let mut found: BTreeMap<usize, BTreeMap<What, At>> = BTreeMap::new();
    let mut lists: HashMap<usize, Lists> = HashMap::new();
    // The accounts whose copy PM can't read as it is now.
    let mut unread: HashSet<usize> = HashSet::new();
    for (id, key, marked) in links_of(conn, person_id)? {
        let Some(row) = matching::source_by_row(conn, id)? else {
            continue;
        };
        let account = linked.iter().position(|(acct, _)| *acct == key);
        let agreed = row.snapshot.as_deref().and_then(Snap::parse);
        let live = row.state == STATE_LINKED && row.external_id.is_some();
        let (Some(at), Some(agreed), true) = (account, agreed, live) else {
            // Deleted there (`ignored` while the person is in PM: the provider said so, or PM's own delete
            // went), or never sent: no copy. Any other may be one, and PM can't say of what.
            let none = matches!(row.state.as_str(), STATE_GONE | STATE_IGNORED)
                || (row.state == STATE_PENDING_CREATE && marked);
            stored.elsewhere |= !none;
            continue;
        };
        let acct = key.as_acct();
        // Nothing is sent for someone in Trash.
        let sends = stored.accounts[at].sends && person.trashed_at.is_none();
        let open: Vec<Conflict> = row
            .conflicts
            .as_deref()
            .and_then(|t| serde_json::from_str(t).ok())
            .unwrap_or_default();
        // A contact PM can't read is never written to, so nothing is on its way there.
        let stuck = unreadable::noted(row.conflicts.as_deref())
            || acct.provider == PROVIDER_ICLOUD
                && (refused(conn)?.contains(&id)
                    || match &row.external_id {
                        Some(path) => pass_icloud::is_unread(conn, acct, path)?,
                        None => false,
                    });
        if stuck {
            unread.insert(at);
        }
        let link = Link {
            provider: acct.provider,
            pm: &apply::load_pm(conn, person_id, Some(id))?,
            follows,
            agreed: &agreed,
            open: &open,
            kept: &outbox::kept_in_pm(conn, id)?,
            pm_only: &outbox::pm_only_fields(conn, id)?,
            former: &outbox::former_names(conn, id)?,
            goes: sends && marked && !stuck,
        };
        let mut here = says(&link);
        if let std::collections::hash_map::Entry::Vacant(new) = lists.entry(at) {
            new.insert(lists_of(conn, acct)?);
        }
        here.extend(label_states(
            conn,
            acct,
            &row,
            &lists[&at],
            &person.labels,
            (&agreed, &open),
            (stored.accounts[at].sends, sends, sends && marked),
        )?);
        // Two people merged into one can have two contacts on one account: what either has is there.
        let all = found.entry(at).or_default();
        for (what, new) in here {
            match all.get(&what) {
                Some(held) if held.state <= new.state => {}
                _ => {
                    all.insert(what, new);
                }
            }
        }
    }

    let mut things: BTreeMap<What, Vec<At>> = BTreeMap::new();
    for (at, here) in found {
        let (acct, current) = &linked[at];
        stored.places.push(Place {
            provider: acct.provider.clone(),
            acct: acct.email.clone(),
            current: *current && !unread.contains(&at),
            labels: lists.get(&at).is_some_and(|l| l.kept),
        });
        for (what, at) in here {
            things.entry(what).or_default().push(at);
        }
    }
    let apart = |at: &At| !matches!(at.state, State::Same | State::Apart);
    things.retain(|_, at| at.iter().any(apart));
    let things = things.into_iter().map(|(what, at)| Thing {
        field: what.field(),
        id: what.id(),
        at,
    });
    stored.things = things.collect();
    Ok(stored)
}

#[cfg(test)]
#[path = "stored_where_tests.rs"]
mod tests;
