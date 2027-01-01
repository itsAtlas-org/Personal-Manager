// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

//! The Pinboard on the phone: the same board as on the computer, card by card.
//!
//! On the desktop the board is a mod's, which keeps it as one value. Mods don't run on a phone, so its page
//! shows the board itself, but the value is the same one in the same place. That is what lets a link tell the
//! two apart card by card (`marks`, `linked/cards.rs`) without knowing which of them is a phone.
//!
//! The page sends what somebody changed on a card, never the board: what it doesn't show (a game in a folder,
//! a property of a newer Pinboard) can't be lost that way, and two changes never overwrite one another.
//!
//! What only this phone knows of a card (`own`: when to remind, that it was spoken, where it was put on the
//! phone's narrow board) is a row of its own beside it, and never goes over a link.
//!
//! A note that was spoken while PM was locked may be anybody's. It isn't a card yet: it waits in a row of its own
//! (`WAIT`) until the person says in the open PM that it is theirs, so no other device and nothing that reads
//! the Pinboard takes a stranger's words for the person's. Once PM knows their voice it can tell for some of them
//! ([`recognised`], `voice.rs`): then unlocking PM is enough.

use std::collections::BTreeMap;

use rusqlite::{params, Connection};
use serde::{Deserialize, Serialize};
use serde_json::{json, Map, Value};

use crate::error::{Error, Result};
use crate::linked::cards::Board;
use crate::linked::store::Fields;
use crate::marks::{BOARD, CARD, HELD_BY};
use crate::phone::voice::Whose;

/// Another device changed a card.
#[cfg(mobile)]
pub const CHANGED: &str = "phone://board";

/// Where the phone's own row of a card is, among the settings.
const OWN: &str = "phone.card.";
/// Where notes were before there was a board on the phone.
const OLD: &str = "phone.note.";
/// Where a note is that was spoken behind the lock and isn't confirmed yet.
const WAIT: &str = "phone.wait.";
/// What the page says of such a note, in `own`. Without it the note becomes a card.
const WAITS: &str = "wait";
/// In `own` of a card that waited until PM knew the voice in it, so that the page can say so.
const KNOWN: &str = "voice";
/// How many of them there may be: whoever finds the phone can't fill it.
const MOST_WAITING: usize = 30;
/// The longest a card may be. A note is a few words; this is for one that somebody pasted a book into.
const MOST: usize = 1024 * 1024;
/// What the page may say of a card. The rest of it is the Pinboard's on the computer.
const SAYS: [&str; 5] = ["kind", "title", "text", "color", HELD_BY];

/// A card as the page shows it.
#[derive(Debug, Serialize)]
pub struct Card {
    id: String,
    /// The card it lies in, a folder.
    #[serde(rename = "in")]
    held_by: Option<String>,
    /// The card's own properties, without the cards in it.
    card: Value,
    /// When something about it changed last, on whichever device.
    at: Option<String>,
    own: Option<Value>,
    /// For one that waits: whose voice it is, once PM has judged that.
    #[serde(skip_serializing_if = "Option::is_none")]
    whose: Option<Whose>,
}

/// Make the place the board is kept in. A value of a mod needs the mod's row: this one says that it is only
/// here for its board, and a reason that isn't the ledger's keeps the ledger from looking for files
/// (`mods/policy.rs`, `startup_state`).
fn make_place(conn: &Connection) -> Result<()> {
    conn.execute(
        "INSERT INTO mods(id, name, version, tier, author, source_repo, source_commit, signed, install_id, \
                          installed_from, package_sha256, manifest, files, state, state_reason) \
         VALUES (?1, 'Pinboard', '0.0.0', 'first', 'Atlas', 'itsAtlas-org/Personal-Manager', ?2, 0, ?3, \
                 'file', ?4, '{}', '[]', 'parked', 'phone') \
         ON CONFLICT(id) DO NOTHING",
        params![BOARD.0, "0".repeat(40), "0".repeat(16), "0".repeat(64)],
    )?;
    Ok(())
}

fn own_of(conn: &Connection) -> Result<BTreeMap<String, Value>> {
    let mut rows = conn.prepare("SELECT key, value FROM settings WHERE substr(key, 1, ?1) = ?2")?;
    let found = rows
        .query_map(params![OWN.len() as i64, OWN], |r| {
            Ok((r.get::<_, String>(0)?, r.get::<_, String>(1)?))
        })?
        .collect::<rusqlite::Result<Vec<_>>>()?;
    Ok(found
        .into_iter()
        .filter_map(|(key, value)| {
            Some((
                key[OWN.len()..].to_owned(),
                serde_json::from_str(&value).ok()?,
            ))
        })
        .collect())
}

fn keep_own(conn: &Connection, id: &str, own: Option<&Value>) -> Result<()> {
    let key = format!("{OWN}{id}");
    match own {
        Some(own) => crate::db::set_setting(conn, &key, &own.to_string()),
        None => crate::db::delete_setting(conn, &key),
    }
}

/// When each card was changed last, on whichever device.
fn times(conn: &Connection) -> Result<BTreeMap<String, String>> {
    Ok(conn
        .prepare("SELECT uid, MAX(at) FROM sync_marks WHERE kind = ?1 GROUP BY uid")?
        .query_map([CARD], |r| Ok((r.get(0)?, r.get(1)?)))?
        .collect::<rusqlite::Result<_>>()?)
}

/// A note that waits: what will be its card, what the phone knows of it, and when it was written.
#[derive(Debug, Serialize, Deserialize)]
struct Waiting {
    card: Map<String, Value>,
    own: Value,
    at: String,
    /// Whose voice it is. Only `voice.rs` says so, never the page. Nothing for a note that wasn't judged.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    whose: Option<Whose>,
}

fn waiting(conn: &Connection, id: &str) -> Result<Option<Waiting>> {
    let row = crate::db::get_setting(conn, &format!("{WAIT}{id}"))?;
    Ok(row.and_then(|row| serde_json::from_str(&row).ok()))
}

fn keep_waiting(conn: &Connection, id: &str, note: &Waiting) -> Result<()> {
    crate::db::set_setting(conn, &format!("{WAIT}{id}"), &json!(note).to_string())
}

fn waiting_ids(conn: &Connection) -> Result<Vec<String>> {
    conn.prepare("SELECT key FROM settings WHERE substr(key, 1, ?1) = ?2 ORDER BY key")?
        .query_map(params![WAIT.len() as i64, WAIT], |r| r.get::<_, String>(0))?
        .map(|key| Ok(key?[WAIT.len()..].to_owned()))
        .collect()
}

fn all_waiting(conn: &Connection) -> Result<Vec<Card>> {
    let mut cards = Vec::new();
    for id in waiting_ids(conn)? {
        let Some(mut note) = waiting(conn, &id)? else {
            continue;
        };
        let held_by = note.card.remove(HELD_BY);
        cards.push(Card {
            id,
            held_by: held_by.and_then(|v| v.as_str().map(str::to_owned)),
            card: Value::Object(note.card),
            at: Some(note.at),
            own: Some(note.own),
            whose: note.whose,
        });
    }
    Ok(cards)
}

/// PM has judged whose voice a note is in. One that waits no longer has no use for that.
pub(super) fn judged(conn: &Connection, id: &str, whose: Whose) -> Result<()> {
    within(conn, |tx| match waiting(tx, id)? {
        Some(mut note) => {
            note.whose = Some(whose);
            keep_waiting(tx, id, &note)
        }
        None => Ok(()),
    })
}

/// The person has shown that it's them. What is surely in their voice becomes a card, and so does `spoke`, which
/// they said right before, unless it is clearly in another one. Gives back which ones.
pub(super) fn recognised(conn: &Connection, spoke: Option<&str>) -> Result<Vec<String>> {
    within(conn, |tx| {
        let mut cards = Vec::new();
        for id in waiting_ids(tx)? {
            let Some(note) = waiting(tx, &id)? else {
                continue;
            };
            let known = note.whose == Some(Whose::Mine);
            if !known && (spoke != Some(id.as_str()) || note.whose == Some(Whose::Other)) {
                continue;
            }
            let mut own = note.own;
            if let Some(own) = own.as_object_mut() {
                own.remove(WAITS);
                if known {
                    own.insert(KNOWN.into(), json!(1));
                }
            }
            write_in(tx, &id, None, Some(&own))?;
            cards.push(id);
        }
        Ok(cards)
    })
}

fn is_waiting(own: &Value) -> bool {
    own[WAITS].as_f64().is_some_and(|x| x != 0.0)
}

/// Keep what was said of a note that waits. True when that was all: one that no longer waits, and any other, is a
/// card. What a note says when it stops waiting comes back whole in `card`.
fn wait(
    conn: &Connection,
    id: &str,
    card: &mut Option<Map<String, Value>>,
    own: Option<&Value>,
) -> Result<bool> {
    let mut note = match waiting(conn, id)? {
        Some(note) => note,
        None => {
            let new = own.is_some_and(is_waiting)
                && !Board::load(conn)?.is_some_and(|board| board.has(id));
            if !new {
                return Ok(false);
            }
            if all_waiting(conn)?.len() >= MOST_WAITING {
                return Err(Error::Other(
                    "Too many notes are waiting. Unlock PM and sort them first.".into(),
                ));
            }
            Waiting {
                card: Map::new(),
                own: json!({}),
                at: String::new(),
                whose: None,
            }
        }
    };
    if let Some(card) = card.take() {
        for (name, value) in card {
            match value {
                Value::Null => note.card.remove(&name),
                value => note.card.insert(name, value),
            };
        }
        note.at = chrono::Utc::now().to_rfc3339();
    }
    if let Some(own) = own {
        note.own = own.clone();
    }
    if is_waiting(&note.own) {
        keep_waiting(conn, id, &note)?;
        return Ok(true);
    }
    crate::db::delete_setting(conn, &format!("{WAIT}{id}"))?;
    *card = Some(note.card);
    Ok(false)
}

/// Every card, a folder's own cards after it.
fn all(conn: &Connection) -> Result<Vec<Card>> {
    let Some(board) = Board::load(conn)? else {
        return Ok(Vec::new());
    };
    let times = times(conn)?;
    let mut own = own_of(conn)?;
    Ok(board
        .cards()
        .into_iter()
        .map(|(held_by, id, card)| Card {
            at: times.get(&id).cloned(),
            own: own.remove(&id),
            id,
            held_by,
            card,
            whose: None,
        })
        .collect())
}

fn is_id(id: &str) -> bool {
    (1..=80).contains(&id.len())
        && id
            .bytes()
            .all(|b| b.is_ascii_alphanumeric() || b == b'-' || b == b'_')
}

fn no() -> Error {
    Error::Other("PM can't keep that on the phone.".into())
}

/// Whether the page may say this of a card.
fn check(id: &str, says: &Map<String, Value>) -> Result<()> {
    let size: usize = says.values().filter_map(Value::as_str).map(str::len).sum();
    let fits = |(name, value): (&String, &Value)| {
        SAYS.contains(&name.as_str()) && (value.is_string() || value.is_null())
    };
    match is_id(id) && size <= MOST && says.iter().all(fits) {
        true => Ok(()),
        false => Err(no()),
    }
}

/// Write what changed on a card, and make it if it isn't there. A property that is null is taken away.
fn change(conn: &Connection, id: &str, says: &Map<String, Value>) -> Result<()> {
    check(id, says)?;
    let mut board = Board::load(conn)?.unwrap_or_else(Board::empty);
    let mut fields: Fields = says
        .iter()
        .map(|(name, value)| (name.clone(), (!value.is_null()).then(|| value.clone())))
        .collect();
    if board.has(id) {
        // What a card is doesn't change.
        fields.remove("kind");
        let held_by = board.held_by(id).map(str::to_owned);
        let to = says.get(HELD_BY).map(|v| v.as_str().map(str::to_owned));
        if to.is_some_and(|to| to.is_none() && held_by.is_some()) {
            // It comes back to the board from a folder, where its old place may be taken.
            fields.insert("rect".into(), Some(board.place_for(id)));
        }
        board.change(conn, id, &fields)?;
    } else {
        let folder = says.get("kind").and_then(Value::as_str) == Some("folder");
        // As large as the Pinboard makes a new one (`usePinboard.ts`).
        let (w, h) = if folder { (3, 3) } else { (7, 5) };
        fields.insert("rect".into(), Some(board.free(w, h)));
        fields.insert(
            "kind".into(),
            Some(json!(if folder { "folder" } else { "note" })),
        );
        if folder {
            fields.insert("children".into(), Some(json!([])));
            fields.insert("expandMode".into(), Some(json!("inline")));
        }
        board.make(conn, id, &fields)?;
    }
    board.save(conn)?;
    Ok(())
}

/// Take a card away. What lies in a folder comes out of it. Says what the card was, for `put_back`.
fn remove(conn: &Connection, id: &str) -> Result<Option<Fields>> {
    if let Some(note) = waiting(conn, id)? {
        crate::db::delete_setting(conn, &format!("{WAIT}{id}"))?;
        return Ok(Some(BTreeMap::from([(
            WAITS.to_owned(),
            Some(json!(note)),
        )])));
    }
    let mut was = None;
    if let Some(mut board) = Board::load(conn)? {
        was = board.fields(conn, id)?;
        for inside in board.cards_in(id) {
            let to = BTreeMap::from([
                ("rect".to_owned(), Some(board.place_for(&inside))),
                (HELD_BY.to_owned(), None),
            ]);
            board.change(conn, &inside, &to)?;
        }
        board.remove(id);
        board.save(conn)?;
    }
    keep_own(conn, id, None)?;
    Ok(was)
}

/// "Undo": the card as it was, with what the page doesn't show of it.
#[cfg_attr(not(mobile), allow(dead_code))]
fn put_back(conn: &Connection, id: &str, was: &Fields) -> Result<()> {
    let size: usize = was.values().flatten().map(|v| v.to_string().len()).sum();
    if !is_id(id) || size > 2 * MOST {
        return Err(no());
    }
    if let Some(Some(note)) = was.get(WAITS) {
        let mut note: Waiting = serde_json::from_value(note.clone()).map_err(|_| no())?;
        check(id, &note.card)?;
        // It was with the page, which has no say in that.
        note.whose = note.whose.filter(|whose| *whose != Whose::Mine);
        return keep_waiting(conn, id, &note);
    }
    within(conn, |tx| {
        make_place(tx)?;
        let mut board = Board::load(tx)?.unwrap_or_else(Board::empty);
        if !board.has(id) {
            board.make(tx, id, was)?;
            board.save(tx)?;
        }
        Ok(())
    })
}

/// The notes of a phone from before it had a board become cards. Once: their rows go with it.
fn take_old_notes(conn: &Connection) -> Result<()> {
    let old: Vec<(String, String)> = conn
        .prepare("SELECT key, value FROM settings WHERE substr(key, 1, ?1) = ?2")?
        .query_map(params![OLD.len() as i64, OLD], |r| {
            Ok((r.get(0)?, r.get(1)?))
        })?
        .collect::<rusqlite::Result<_>>()?;
    if old.is_empty() {
        return Ok(());
    }
    let mut notes: Vec<(String, Value)> = old
        .into_iter()
        // A row that can't be read is left alone, never taken away.
        .filter_map(|(key, value)| Some((key, serde_json::from_str(&value).ok()?)))
        .collect();
    // A folder is there before what lies in it, and the oldest gets the first place.
    notes.sort_by_key(|(_, note)| (note["k"] != "folder", note["at"].as_i64().unwrap_or(0)));
    let mut made = Vec::new();
    for (key, note) in notes {
        let id = key[OLD.len()..].to_owned();
        let mut says = Map::new();
        let folder = note["k"] == "folder";
        says.insert("kind".into(), json!(if folder { "folder" } else { "note" }));
        if let Some(title) = note["h"].as_str() {
            says.insert("title".into(), json!(title));
        }
        if !folder {
            says.insert("text".into(), json!(old_words(&note)));
        }
        if let Some(color) = old_color(note["c"].as_str()) {
            says.insert("color".into(), json!(color));
        }
        if let Some(held_by) = note["in"].as_str() {
            says.insert(HELD_BY.into(), json!(held_by));
        }
        change(conn, &id, &says)?;
        let mut own = Map::new();
        for name in ["fresh", "mic", "rem", "pos"] {
            if note[name].as_f64().is_some_and(|x| x != 0.0) {
                own.insert(name.into(), note[name].clone());
            }
        }
        crate::db::delete_setting(conn, &key)?;
        made.push((id, note["at"].clone(), own));
    }
    // All of them became cards at one moment (`then`). They were written before that (`was`).
    let times = times(conn)?;
    for (id, was, mut own) in made {
        own.insert("was".into(), was);
        own.insert("then".into(), json!(times.get(&id)));
        keep_own(conn, &id, Some(&Value::Object(own)))?;
    }
    Ok(())
}

/// A note's words as the Pinboard writes them: a box is `[] `, a point is `. ` (`notesMarkdown.ts`).
fn old_words(note: &Value) -> String {
    if note["k"] == "list" {
        let lines = note["items"].as_array().into_iter().flatten().map(|item| {
            let done = item[1].as_i64() == Some(1) || item[1] == true;
            let sign = if done { "[x] " } else { "[] " };
            format!("{sign}{}", item[0].as_str().unwrap_or(""))
        });
        return lines.collect::<Vec<_>>().join("\n");
    }
    let words = note["txt"].as_str().unwrap_or("");
    let line = |line: &str| match line.strip_prefix('•') {
        Some(rest) => format!(". {}", rest.trim_start()),
        None => line.to_owned(),
    };
    words.split('\n').map(line).collect::<Vec<_>>().join("\n")
}

fn old_color(name: Option<&str>) -> Option<&'static str> {
    Some(match name? {
        "sage" => "st-quick",
        "coral" => "st-due",
        "amber" => "st-look",
        "stone" => "st-track",
        "teal" => "st-part",
        _ => return None,
    })
}

fn within<T>(conn: &Connection, what: impl FnOnce(&Connection) -> Result<T>) -> Result<T> {
    let tx = conn.unchecked_transaction()?;
    let done = what(&tx)?;
    tx.commit()?;
    Ok(done)
}

/// The board as it is, and the place for it if there is none yet.
fn open(conn: &Connection) -> Result<Vec<Card>> {
    within(conn, |tx| {
        make_place(tx)?;
        take_old_notes(tx)
    })?;
    let mut cards = all(conn)?;
    // What this phone knew of a card that was deleted on the computer.
    for id in own_of(conn)?.into_keys() {
        if !cards.iter().any(|card| card.id == id) {
            keep_own(conn, &id, None)?;
        }
    }
    cards.extend(all_waiting(conn)?);
    Ok(cards)
}

#[cfg(mobile)]
#[tauri::command(async)]
pub fn phone_board(state: tauri::State<'_, crate::AppState>) -> Result<Vec<Card>> {
    open(&*state.conn()?)
}

/// Keep what changed on a card (`card`), and what this phone alone knows of it (`own`). `take` is the recording
/// its words are from, when PM is to tell whose voice that is.
#[cfg(mobile)]
#[tauri::command(async)]
pub fn phone_card(
    state: tauri::State<'_, crate::AppState>,
    id: String,
    card: Option<Map<String, Value>>,
    own: Option<Value>,
    take: Option<u32>,
) -> Result<()> {
    write(&*state.conn()?, &id, card.as_ref(), own.as_ref())?;
    if let Some(take) = take {
        super::voice::is_in(take, &id);
    }
    Ok(())
}

#[cfg_attr(not(mobile), allow(dead_code))]
fn write(
    conn: &Connection,
    id: &str,
    card: Option<&Map<String, Value>>,
    own: Option<&Value>,
) -> Result<()> {
    within(conn, |tx| write_in(tx, id, card, own))
}

fn write_in(
    tx: &Connection,
    id: &str,
    card: Option<&Map<String, Value>>,
    own: Option<&Value>,
) -> Result<()> {
    if !is_id(id) || own.is_some_and(|own| !own.is_object() || own.to_string().len() > 2000) {
        return Err(no());
    }
    let mut card = card.cloned();
    if let Some(card) = &card {
        check(id, card)?;
    }
    if wait(tx, id, &mut card, own)? {
        return Ok(());
    }
    if let Some(card) = &card {
        make_place(tx)?;
        change(tx, id, card)?;
    }
    match own {
        Some(own) => keep_own(tx, id, Some(own)),
        None => Ok(()),
    }
}

#[cfg(mobile)]
#[tauri::command(async)]
pub fn phone_card_gone(
    state: tauri::State<'_, crate::AppState>,
    id: String,
) -> Result<Option<Fields>> {
    within(&*state.conn()?, |tx| remove(tx, &id))
}

#[cfg(mobile)]
#[tauri::command(async)]
pub fn phone_card_back(
    state: tauri::State<'_, crate::AppState>,
    id: String,
    was: Fields,
) -> Result<()> {
    put_back(&*state.conn()?, &id, &was)
}

#[cfg(test)]
#[path = "board_tests.rs"]
mod tests;
