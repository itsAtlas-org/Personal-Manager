// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

//! One conversation with another device, from the moment the connection opens until it ends. It knows nothing
//! of connections: it is handed what came in, and says what goes out.
//!
//! A round is everything that changed since the other side last answered. The next one goes out only once the
//! answer is here, and the answer comes only once the round is in the other store. A connection that breaks
//! off at any point costs nothing but the round that was on its way: the first word on the next connection
//! says what arrived ([`Hello::had`]).

use std::collections::{BTreeMap, BTreeSet};

use rusqlite::{params, Connection, OptionalExtension};

use super::cards;
use super::say::{Again, Hello, Part, Say, Thing, Took, Upto, PART, VERSION};
use super::take::{self, Changed};
use super::{handed, health, keep, lend, store, tell};
use crate::error::{Error, Result};
use crate::marks::{self, CARD};

/// Whether this device takes the phone's health data. A row of `settings`.
pub(crate) const TAKES_HEALTH: &str = "link_takes_health";
/// How often a thing is asked for in a row.
const ASK: u32 = 5;
/// The longest name a device may have.
const NAME: usize = 60;

pub(crate) struct Talk {
    /// The connection's own name (`link_peers.link`).
    link: String,
    me: String,
    my_name: String,
    other: Option<Other>,
    round: u64,
    out: Option<(u64, Upto)>,
    /// What the other side has to send whole, from the parts of a round that came in so far.
    again: Vec<Again>,
    orders: take::Orders,
    /// How often the same was asked for, until a round left nothing to ask.
    asked: BTreeMap<(String, String), u32>,
    /// Whether this is the phone that reads Health Connect. Another device takes it from there.
    reads_health: bool,
    health: health::Said,
    handed: handed::Said,
    /// New devices that were named on this connection.
    named: BTreeSet<String>,
}

struct Other {
    device: String,
    name: String,
    takes: BTreeMap<String, Vec<String>>,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub(crate) enum LastWord {
    Bye { give_back: bool },
    GaveBack,
}

/// What came of a message.
#[derive(Debug, Default)]
pub(crate) struct Heard {
    pub answers: Vec<Vec<u8>>,
    pub changed: Changed,
    /// It named a device that was linked with it since.
    pub joined: bool,
}

impl Talk {
    /// Begin, with the first word to send.
    pub fn start(conn: &Connection, link: &str, my_name: &str) -> Result<(Talk, Vec<u8>)> {
        Self::start_as(conn, link, my_name, cfg!(mobile))
    }

    pub(super) fn start_as(
        conn: &Connection,
        link: &str,
        my_name: &str,
        reads_health: bool,
    ) -> Result<(Talk, Vec<u8>)> {
        let me = me(conn)?;
        let their: Option<String> = conn
            .query_row(
                "SELECT device FROM link_peers WHERE link = ?1",
                [link],
                |r| r.get(0),
            )
            .optional()?
            .flatten();
        let again = match &their {
            Some(device) => store::asks(conn, device)?,
            None => Vec::new(),
        };
        let had = match &their {
            Some(device) => numbers(conn, device, "had")?,
            None => BTreeMap::new(),
        };
        let mut takes = BTreeMap::new();
        for kind in tell::kinds() {
            if kind != CARD || cards::has_board(conn)? {
                let fields = marks::kind(kind).map(|k| k.carried).unwrap_or_default();
                takes.insert(
                    kind.to_owned(),
                    fields.iter().map(|f| (*f).to_owned()).collect(),
                );
            }
        }
        if !reads_health && crate::db::get_bool(conn, TAKES_HEALTH, true)? {
            takes.insert(health::KIND.to_owned(), Vec::new());
        }
        let own = if reads_health {
            lend::KIND
        } else {
            handed::KIND
        };
        takes.insert(own.to_owned(), Vec::new());
        let hello = Say::Hello(Hello {
            version: VERSION,
            device: me.clone(),
            name: my_name.to_owned(),
            takes,
            had_of: their,
            had,
            again,
        });
        let talk = Talk {
            link: link.to_owned(),
            me,
            my_name: my_name.to_owned(),
            other: None,
            round: 0,
            out: None,
            again: Vec::new(),
            orders: take::Orders::new(),
            asked: BTreeMap::new(),
            reads_health,
            health: health::Said::default(),
            handed: handed::Said::default(),
            named: BTreeSet::new(),
        };
        Ok((talk, bytes(&hello)?))
    }

    /// The last word, when the person ends the link on this device.
    pub fn goodbye(give_back: bool) -> Vec<u8> {
        bytes(&Say::Bye { give_back }).unwrap_or_default()
    }

    pub fn gave_back() -> Vec<u8> {
        bytes(&Say::GaveBack).unwrap_or_default()
    }

    /// Whether it is the last word of the other device, or its answer to one.
    pub fn last_word(message: &[u8]) -> Option<LastWord> {
        match serde_json::from_slice(message) {
            Ok(Say::Bye { give_back }) => Some(LastWord::Bye { give_back }),
            Ok(Say::GaveBack) => Some(LastWord::GaveBack),
            _ => None,
        }
    }

    /// Whether everything that was sent is known to have arrived.
    pub fn is_settled(&self) -> bool {
        self.other.is_some() && self.out.is_none()
    }

    /// Whether it is a phone that can ask this computer's model.
    pub fn may_borrow(&self) -> bool {
        let phone = |other: &Other| other.takes.contains_key(lend::KIND);
        !self.reads_health && self.other.as_ref().is_some_and(phone)
    }

    /// Take a message in, and say what goes back. What it changes is in the store before the answer is out.
    /// `names` is called when a project's name or its aliases changed, with all of it in place, before it is
    /// for good.
    pub fn hear(
        &mut self,
        conn: &Connection,
        message: &[u8],
        names: &mut dyn FnMut(&Connection) -> Result<()>,
    ) -> Result<Heard> {
        let say: Say = serde_json::from_slice(message)
            .map_err(|_| Error::Other("the other device said something unreadable".into()))?;
        let mut heard = Heard::default();
        let tx = conn.unchecked_transaction()?;
        let mut answers = Vec::new();
        match say {
            Say::Hello(hello) => {
                self.hello(&tx, hello)?;
                answers = self.round(&tx)?;
                // What was left over, when PM was closed or the disk was full.
                heard.changed.links = !self.reads_health && handed::waits(&tx)?;
            }
            Say::Part(part) => {
                let (answer, changed) = self.part(&tx, part)?;
                answers.extend(answer);
                heard.changed = changed;
            }
            Say::Took(took) => {
                self.took(&tx, took)?;
                answers = self.round(&tx)?;
            }
            Say::Have(have) => {
                if self.takes_health(&tx)? {
                    let (want, less) = health::want(&tx, &mut self.health, have, now())?;
                    answers.extend(want.map(Say::Want));
                    heard.changed.health = less;
                }
            }
            Say::Want(want) => {
                if self.reads_health && self.other.is_some() {
                    answers.extend(health::months(&tx, &want)?.into_iter().map(Say::Month));
                }
            }
            Say::Month(month) => {
                heard.changed.health = self.takes_health(&tx)? && health::take(&tx, month, now())?;
            }
            Say::WebLink(link) => {
                if !self.reads_health && self.other.is_some() {
                    heard.changed.links = handed::take(&tx, &mut self.handed, link, now())?;
                }
            }
            Say::Filed(filed) => {
                heard.changed.links = self.reads_health && handed::hear(&tx, filed)?;
            }
            Say::Joined { name } => {
                if let Some(other) = &self.other {
                    let joined = keep::Joined {
                        name: name.chars().take(NAME).collect(),
                        with: other.name.clone(),
                    };
                    keep::say_joined(&tx, joined)?;
                    heard.joined = true;
                    answers.push(Say::Heard { name });
                }
            }
            Say::Heard { name } => keep::news_heard(&tx, &self.link, &name)?,
            Say::Bye { .. } | Say::GaveBack | Say::Unknown => {}
        }
        for answer in &answers {
            heard.answers.push(bytes(answer)?);
        }
        if heard.changed.projects {
            names(&tx)?;
        }
        tx.commit()?;
        Ok(heard)
    }

    /// What changed here and hasn't been told, unless a round is still out.
    pub fn more(&mut self, conn: &Connection) -> Result<Vec<Vec<u8>>> {
        let mut all = self.round(conn)?;
        let wants = |other: &Other| other.takes.contains_key(health::KIND);
        if self.reads_health && self.other.as_ref().is_some_and(wants) {
            all.extend(health::have(conn, &mut self.health)?.map(Say::Have));
        }
        let keeps = |other: &Other| other.takes.contains_key(handed::KIND);
        if !self.reads_health {
            let told = handed::to_tell(conn, &mut self.handed)?;
            all.extend(told.into_iter().map(Say::Filed));
        } else if self.other.as_ref().is_some_and(keeps) {
            let new = handed::to_say(conn, &mut self.handed)?;
            all.extend(new.into_iter().map(Say::WebLink));
        }
        if self.other.is_some() {
            for name in keep::news(conn, &self.link)? {
                if self.named.insert(name.clone()) {
                    all.push(Say::Joined { name });
                }
            }
        }
        all.iter().map(bytes).collect()
    }

    fn takes_health(&self, conn: &Connection) -> Result<bool> {
        Ok(!self.reads_health
            && self.other.is_some()
            && crate::db::get_bool(conn, TAKES_HEALTH, true)?)
    }

    fn hello(&mut self, conn: &Connection, hello: Hello) -> Result<()> {
        if hello.version != VERSION {
            return Err(Error::Other("the two devices need the same PM".into()));
        }
        if hello.device == self.me || hello.device.is_empty() {
            return Err(Error::Other("this is the same store".into()));
        }
        let name: String = hello.name.trim().chars().take(NAME).collect();
        let new: bool = conn.query_row(
            "SELECT NOT EXISTS(SELECT 1 FROM link_peers WHERE link = ?1 AND device IS NOT NULL)",
            [&self.link],
            |r| r.get(0),
        )?;
        if new {
            keep::joined(conn, &self.link, &hello.device, &name)?;
        }
        conn.execute(
            "UPDATE link_peers SET device = ?2, name = ?3, \
                 met_at = strftime('%Y-%m-%dT%H:%M:%fZ','now') WHERE link = ?1",
            params![self.link, hello.device, name],
        )?;
        let known = takes(conn, &hello.device)?;
        let last = store::last_turn(conn)?;
        for (kind, fields) in &hello.takes {
            let had = match hello.had_of.as_deref() == Some(self.me.as_str()) {
                true => hello.had.get(kind).copied().unwrap_or(0),
                false => 0,
            };
            // A field it didn't know before was never sent, and a number this store never reached is from
            // another life of it. Then everything goes once more.
            let more = known
                .get(kind)
                .is_none_or(|old| fields.iter().any(|f| !old.contains(f)));
            let sent = match more || had > last {
                true => 0,
                false => had,
            };
            conn.execute(
                "INSERT INTO link_kinds(device, kind, takes, sent) VALUES (?1, ?2, ?3, ?4) \
                 ON CONFLICT(device, kind) DO UPDATE SET takes = excluded.takes, sent = excluded.sent",
                params![hello.device, kind, text(fields)?, sent],
            )?;
        }
        if hello.had_of.as_deref() == Some(self.me.as_str()) {
            Self::once_more(conn, &hello.again)?;
        }
        self.out = None;
        self.again.clear();
        self.orders.clear();
        self.other = Some(Other {
            device: hello.device,
            name,
            takes: hello.takes,
        });
        Ok(())
    }

    fn round(&mut self, conn: &Connection) -> Result<Vec<Say>> {
        let Some(other) = self.other.as_ref().filter(|_| self.out.is_none()) else {
            return Ok(Vec::new());
        };
        let sent = numbers(conn, &other.device, "sent")?;
        let last = store::last_turn(conn)?;
        let wanted: Vec<(&'static str, i64, &[String])> = tell::kinds()
            .filter_map(|kind| {
                let takes = other.takes.get(kind)?;
                let sent = sent.get(kind).copied().unwrap_or(0);
                (sent < last).then_some((kind, sent, takes.as_slice()))
            })
            .collect();
        if wanted.is_empty() {
            return Ok(Vec::new());
        }
        let things = tell::all(conn, &other.device, &wanted)?;
        let first: Vec<String> = wanted
            .iter()
            .filter(|(_, sent, _)| *sent == 0)
            .map(|(kind, ..)| (*kind).to_owned())
            .collect();
        let upto = Upto {
            turn: last,
            kinds: wanted.iter().map(|(k, ..)| (*k).to_owned()).collect(),
        };
        if things.is_empty() && first.is_empty() {
            // Only what came from there. It doesn't have to be told that, but the count moves on.
            set(conn, &other.device, "sent", &upto)?;
            return Ok(Vec::new());
        }
        self.round += 1;
        self.out = Some((self.round, upto.clone()));
        let mut parts: Vec<Vec<Thing>> = vec![Vec::new()];
        let mut size = 0;
        for thing in things {
            let this = text(&thing)?.len();
            if size > 0 && size + this > PART {
                parts.push(Vec::new());
                size = 0;
            }
            size += this;
            if let Some(part) = parts.last_mut() {
                part.push(thing);
            }
        }
        let all = parts.len();
        Ok(parts
            .into_iter()
            .enumerate()
            .map(|(n, things)| {
                Say::Part(Part {
                    round: self.round,
                    first: first.clone(),
                    things,
                    upto: (n + 1 == all).then(|| upto.clone()),
                })
            })
            .collect())
    }

    fn part(&mut self, conn: &Connection, part: Part) -> Result<(Option<Say>, Changed)> {
        let other = self
            .other
            .as_ref()
            .ok_or_else(|| Error::Other("changes before a hello".into()))?;
        let sent = numbers(conn, &other.device, "sent")?;
        let from = take::From {
            device: &other.device,
            name: &other.name,
            me: &self.my_name,
            sent: &|kind| sent.get(kind).copied().unwrap_or(0),
            first: &part.first,
        };
        let (again, changed) = take::take(
            conn,
            &from,
            &part.things,
            &mut self.orders,
            part.upto.is_some(),
        )?;
        self.again.extend(again);
        let Some(upto) = part.upto else {
            return Ok((None, changed));
        };
        set(conn, &other.device, "had", &upto)?;
        if self.again.is_empty() {
            self.asked.clear();
        }
        // Something this store can't take would be asked for and sent for ever.
        self.again.retain(|a| {
            let times = self
                .asked
                .entry((a.kind.clone(), a.uid.clone()))
                .or_default();
            *times += 1;
            *times <= ASK
        });
        let took = Say::Took(Took {
            round: part.round,
            upto,
            again: std::mem::take(&mut self.again),
        });
        Ok((Some(took), changed))
    }

    fn took(&mut self, conn: &Connection, took: Took) -> Result<()> {
        let (Some(other), Some((round, upto))) = (&self.other, &self.out) else {
            return Ok(());
        };
        if *round != took.round || *upto != took.upto {
            return Ok(());
        }
        set(conn, &other.device, "sent", upto)?;
        self.out = None;
        Self::once_more(conn, &took.again)
    }

    fn once_more(conn: &Connection, asked: &[Again]) -> Result<()> {
        for Again { kind, uid, than } in asked {
            if store::known(conn, kind, uid)?.is_some_and(|known| known.there) {
                marks::again(conn, kind, uid, than)?;
            }
        }
        Ok(())
    }
}

fn now() -> i64 {
    chrono::Utc::now().timestamp()
}

/// This store's own name among the person's devices. A copy of the store doesn't have it (`backup::strip`):
/// what is brought back from one is another device to those that were linked, which tell it everything.
fn me(conn: &Connection) -> Result<String> {
    conn.execute(
        "INSERT OR IGNORE INTO link_me(one, device) VALUES (1, lower(hex(randomblob(16))))",
        [],
    )?;
    Ok(conn.query_row("SELECT device FROM link_me", [], |r| r.get(0))?)
}

fn numbers(conn: &Connection, device: &str, which: &str) -> Result<BTreeMap<String, i64>> {
    Ok(conn
        .prepare(&format!(
            "SELECT kind, {which} FROM link_kinds WHERE device = ?1"
        ))?
        .query_map([device], |r| Ok((r.get(0)?, r.get(1)?)))?
        .collect::<rusqlite::Result<_>>()?)
}

fn takes(conn: &Connection, device: &str) -> Result<BTreeMap<String, Vec<String>>> {
    let rows: Vec<(String, String)> = conn
        .prepare("SELECT kind, takes FROM link_kinds WHERE device = ?1 AND takes <> ''")?
        .query_map([device], |r| Ok((r.get(0)?, r.get(1)?)))?
        .collect::<rusqlite::Result<_>>()?;
    Ok(rows
        .into_iter()
        .filter_map(|(kind, takes)| Some((kind, serde_json::from_str(&takes).ok()?)))
        .collect())
}

fn set(conn: &Connection, device: &str, which: &str, upto: &Upto) -> Result<()> {
    for kind in &upto.kinds {
        conn.execute(
            &format!(
                "INSERT INTO link_kinds(device, kind, takes, {which}) VALUES (?1, ?2, '', ?3) \
                 ON CONFLICT(device, kind) DO UPDATE SET {which} = excluded.{which}"
            ),
            params![device, kind, upto.turn],
        )?;
    }
    Ok(())
}

fn text(of: &impl serde::Serialize) -> Result<String> {
    serde_json::to_string(of).map_err(|e| Error::Other(format!("can't be written down: {e}")))
}

fn bytes(say: &Say) -> Result<Vec<u8>> {
    Ok(text(say)?.into_bytes())
}
