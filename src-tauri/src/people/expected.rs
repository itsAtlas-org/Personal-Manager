// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

//! Who a new meeting would have: the people the guest field and Google Meet offer before anything is
//! typed. Worked out from what PM already holds, with no model and nothing leaving PM.
//!
//! First those **expected at this meeting**, each for the first of these that fits:
//! 1. the title names them;
//! 2. they were put on the event with "@";
//! 3. they were at a good part of the earlier meetings with the same or nearly the same title;
//! 4. they are on the project the title names, or at a good part of its meetings;
//! 5. they are usually there when the guests already on the list are.
//!
//! Then **the people the user meets most**, lately and in small meetings above all.
//!
//! An earlier meeting is an ordinary event of the last year, in the calendar of an account the user
//! signs in to (never a subscription's or a quiet one's), with somebody else on it, that the user didn't
//! decline. Whoever declined wasn't there. Rooms, the user and anybody in Trash are never offered, nor
//! is a contact with no email address, who can't be a guest.
//!
//! Only offered: nobody is invited until the user picks them. Not model-path code (E13). No name, address
//! or title reaches a log or an error string; the types holding them don't derive `Debug`.

use std::collections::{HashMap, HashSet};

use chrono::{DateTime, Duration, NaiveDate, SecondsFormat, Utc};
use rusqlite::Connection;
use serde::{Deserialize, Serialize};

use super::fold::{clean_text, email_key, fold_key};
use super::meet::{address_of, is_other_human, my_addresses, names_the_user, the_user};
use super::name_check::{is_in, split};
use super::timeline::clip;
use super::{KIND_EMAIL, KIND_NICKNAME, KIND_WORK, VALUE_MAX};
use crate::calendar::{list_events_between, CalendarEvent};
use crate::error::Result;
use crate::event_kept;
use crate::event_projects::{guess, offered, split_from, uid_of, Answer, Links};

/// The most people one answer holds.
pub const MOST: usize = 6;
/// How far back a meeting still says something.
const DAYS_BACK: i64 = 365;
/// A meeting counts half as much for every so many days it lies back.
const HALF_LIFE_DAYS: f64 = 90.0;
/// With more guests than this it is an announcement: it says nothing of who meets whom.
const CROWD: usize = 25;
/// How alike two titles are, by their words, to be the same kind of meeting.
const ALIKE: f64 = 0.6;
/// The part of such meetings somebody was at to be expected at the next.
const OFTEN: f64 = 0.4;
/// The fewest meetings that make "often with" and "you meet" more than chance.
const TWICE: usize = 2;

/// The meeting being made.
#[derive(Default, Deserialize)]
pub struct Meeting {
    pub title: String,
    /// The addresses on its guest list already.
    pub guests: Vec<String>,
    /// The contacts put on it with "@".
    pub people: Vec<i64>,
}

/// Why somebody is offered, for the line under their name.
#[derive(Clone, PartialEq, Serialize)]
#[serde(tag = "kind", rename_all = "snake_case")]
pub enum Why {
    /// The title names them.
    Named,
    /// Put on the event with "@".
    Coming,
    /// At most of the earlier meetings with this title.
    Before {
        title: String,
    },
    Project {
        name: String,
    },
    /// Usually there when this guest is.
    With {
        name: String,
    },
    /// One of the people the user meets most: how many times in a year.
    Met {
        times: usize,
    },
}

/// Somebody to offer, by the address to invite them at.
#[derive(Clone, Serialize)]
pub struct Expected {
    pub email: String,
    pub name: Option<String>,
    pub why: Why,
}

/// Somebody who can be a guest: a contact, or an address on an earlier guest list.
struct Somebody {
    name: Option<String>,
    /// What a title may call them, folded: their first name or a nickname, and all of their name.
    called: Vec<String>,
    /// Where to invite them: where they were invited last, else their contact's first address.
    email: String,
    invited: bool,
    /// Meetings with them, and how much those count for "you meet most".
    times: usize,
    met: f64,
}

/// Everybody, each once however many addresses they have.
#[derive(Default)]
struct Everybody {
    all: Vec<Somebody>,
    by_key: HashMap<String, usize>,
    by_contact: HashMap<i64, usize>,
    trashed: HashSet<String>,
}

impl Everybody {
    /// The contacts who have an address.
    fn load(conn: &Connection) -> Result<Everybody> {
        let mut every = Everybody::default();
        let mut stmt = conn.prepare(
            "SELECT p.id, p.display_name, p.given_name, p.trashed_at IS NOT NULL, d.value, d.value_key, \
                    EXISTS(SELECT 1 FROM person_details w WHERE w.person_id = p.id AND w.kind = ?2 \
                            AND w.value = p.display_name) \
               FROM people p JOIN person_details d ON d.person_id = p.id AND d.kind = ?1 \
              ORDER BY p.id, d.position, d.id",
        )?;
        let mut rows = stmt.query([KIND_EMAIL, KIND_WORK])?;
        while let Some(r) = rows.next()? {
            let (id, key): (i64, String) = (r.get(0)?, r.get(5)?);
            let email = clean_text(&r.get::<_, String>(4)?);
            if !email.contains('@') || email.chars().count() > VALUE_MAX {
                continue;
            }
            if r.get(3)? {
                every.trashed.insert(key);
                continue;
            }
            let at = match every.by_contact.get(&id) {
                Some(at) => *at,
                None => {
                    let name: String = r.get(1)?;
                    // A company PM calls a contact by for want of a name is no name (`name_check`).
                    let whole = (!r.get::<_, bool>(6)?).then(|| name.clone());
                    let given: Option<String> = r.get(2)?;
                    let called = whole.iter().chain(&given).map(|n| fold_key(n)).collect();
                    every.all.push(Somebody {
                        name: Some(name),
                        called,
                        email,
                        invited: false,
                        times: 0,
                        met: 0.0,
                    });
                    every.by_contact.insert(id, every.all.len() - 1);
                    every.all.len() - 1
                }
            };
            // An address two contacts share is the first one's, as elsewhere in People.
            every.by_key.entry(key).or_insert(at);
        }
        let mut stmt =
            conn.prepare("SELECT person_id, value FROM person_details WHERE kind = ?1")?;
        let mut rows = stmt.query([KIND_NICKNAME])?;
        while let Some(r) = rows.next()? {
            if let Some(at) = every.by_contact.get(&r.get(0)?) {
                every.all[*at]
                    .called
                    .push(fold_key(&r.get::<_, String>(1)?));
            }
        }
        Ok(every)
    }

    /// The guest at `email`, met here for the first time or not; `None` for somebody in Trash.
    fn guest(&mut self, email: &str, name: Option<&str>) -> Option<usize> {
        let key = email_key(email);
        if let Some(at) = self.by_key.get(&key) {
            return Some(*at);
        }
        if self.trashed.contains(&key) {
            return None;
        }
        let name = clip(&clean_text(name.unwrap_or_default()), VALUE_MAX);
        // Many calendars give a guest's address for their name.
        let name = (!name.is_empty() && !name.contains('@')).then_some(name);
        let folded = name.as_deref().map(fold_key).unwrap_or_default();
        let first = split(&folded).first().map(|w| (*w).to_owned());
        self.all.push(Somebody {
            called: first.into_iter().chain([folded.clone()]).collect(),
            name,
            email: clip(&clean_text(email), VALUE_MAX),
            invited: false,
            times: 0,
            met: 0.0,
        });
        self.by_key.insert(key, self.all.len() - 1);
        Some(self.all.len() - 1)
    }
}

/// One earlier meeting, however many calendars show it.
struct Earlier {
    title: String,
    words: HashSet<String>,
    project: Option<String>,
    /// How much it counts by its age: 1 today, a half [`HALF_LIFE_DAYS`] ago.
    recent: f64,
    there: Vec<usize>,
    named: bool,
    all_declined: bool,
}

/// The words two titles are compared by. A number ("Sprint 14", a date) tells one such meeting from the
/// next, not the kind of meeting, so it only counts in a title of nothing else.
fn words_of(title: &str) -> HashSet<String> {
    let folded = fold_key(title);
    let all = split(&folded);
    let (numbers, words): (Vec<&str>, Vec<&str>) = all
        .into_iter()
        .partition(|w| w.chars().all(char::is_numeric));
    let kept = if words.is_empty() { numbers } else { words };
    kept.into_iter().map(str::to_owned).collect()
}

fn started(ev: &CalendarEvent) -> Option<DateTime<Utc>> {
    if let Ok(at) = DateTime::parse_from_rfc3339(&ev.start) {
        return Some(at.with_timezone(&Utc));
    }
    let day = NaiveDate::parse_from_str(ev.start.get(0..10)?, "%Y-%m-%d").ok()?;
    Some(day.and_hms_opt(0, 0, 0)?.and_utc())
}

/// The calendars whose meetings count, each with its account's address.
fn own_calendars(conn: &Connection) -> Result<HashMap<String, Option<String>>> {
    let mut stmt = conn.prepare(&format!(
        "SELECT c.id, s.account_email FROM calendars c JOIN connector_sources s ON s.id = c.source_id \
          WHERE c.quiet = 0 AND s.provider IN {}",
        crate::calendar::signed_in_providers_sql()
    ))?;
    let rows = stmt.query_map([], |r| {
        Ok((r.get::<_, String>(0)?, r.get::<_, Option<String>>(1)?))
    })?;
    let mut calendars = HashMap::new();
    for row in rows {
        let (id, account) = row?;
        let account = account.map(|a| email_key(&a)).filter(|a| !a.is_empty());
        calendars.insert(id, account);
    }
    Ok(calendars)
}

/// The meetings of the last year, newest first, and everybody in them.
fn earlier(
    conn: &Connection,
    mine: &HashSet<String>,
    projects: &[String],
    every: &mut Everybody,
    now: DateTime<Utc>,
) -> Result<Vec<Earlier>> {
    let rfc = |t: DateTime<Utc>| t.to_rfc3339_opts(SecondsFormat::Secs, true);
    let calendars = own_calendars(conn)?;
    let links = Links::load(conn)?;
    let with_people: HashSet<String> = conn
        .prepare("SELECT DISTINCT event_uid FROM event_people")?
        .query_map([], |r| r.get(0))?
        .collect::<rusqlite::Result<_>>()?;
    let from = rfc(now - Duration::days(DAYS_BACK));
    let events = list_events_between(conn, Some(&from), Some(&rfc(now)), None)?;

    let mut at: HashMap<(String, DateTime<Utc>), usize> = HashMap::new();
    let mut found: Vec<Earlier> = Vec::new();
    for ev in events.iter().rev() {
        let Some(account) = calendars.get(&ev.calendar_id) else {
            continue;
        };
        if !matches!(ev.event_type.as_deref(), None | Some("" | "default")) {
            continue;
        }
        let Some(start) = started(ev) else { continue };
        let mut there: Vec<usize> = ev
            .attendees
            .iter()
            .filter(|a| is_other_human(a, mine) && a.response.as_deref() != Some("declined"))
            .filter_map(|a| {
                let email = address_of(a)?;
                let who = every.guest(email, a.name.as_deref())?;
                // Newest first, so the first address seen is the one they were last invited at.
                if !every.all[who].invited {
                    every.all[who].invited = true;
                    every.all[who].email = clip(&clean_text(email), VALUE_MAX);
                }
                Some(who)
            })
            .collect();
        let uid = uid_of(ev).map(str::to_owned);
        let kept = |uid: &String| with_people.contains(uid);
        let split = ev.series_id.as_deref().and_then(split_from);
        if uid.iter().chain(&split).any(kept) {
            for coming in event_kept::people_on(conn, ev)? {
                there.extend(every.by_contact.get(&coming.person));
            }
        }
        // By the instant: two services write one time two ways.
        let key = (uid.unwrap_or_else(|| ev.id.clone()), start);
        let slot = *at.entry(key).or_insert_with(|| {
            let days = (now - start).num_hours().max(0) as f64 / 24.0;
            let title = clip(&clean_text(&ev.summary), VALUE_MAX);
            found.push(Earlier {
                words: words_of(&title),
                project: match links.answer(ev) {
                    Answer::Project { name, .. } => Some(name.to_owned()),
                    Answer::NoProject { .. } => None,
                    Answer::Unasked => guess(&title, projects).map(str::to_owned),
                },
                title,
                recent: 0.5_f64.powf(days / HALF_LIFE_DAYS),
                there: Vec::new(),
                named: false,
                all_declined: true,
            });
            found.len() - 1
        });
        let one = &mut found[slot];
        if let Some(me) = the_user(&ev.attendees, account.as_deref()) {
            one.named = true;
            one.all_declined &= me.response.as_deref() == Some("declined");
        } else if names_the_user(&ev.attendees, account.as_deref(), mine) {
            one.named = true;
            one.all_declined = false;
        }
        for who in there {
            if !one.there.contains(&who) {
                one.there.push(who);
            }
        }
    }
    found.retain(|m| !(m.there.is_empty() || m.there.len() > CROWD || (m.named && m.all_declined)));
    for m in &found {
        // Two people over lunch say more of who meets whom than twenty in a hall, and a meeting that
        // doesn't name the user (a shared calendar's) says less.
        let counts = m.recent / (m.there.len() as f64).sqrt() * if m.named { 1.0 } else { 0.5 };
        for who in &m.there {
            every.all[*who].times += 1;
            every.all[*who].met += counts;
        }
    }
    Ok(found)
}

/// How much each of the people at `meetings` was there: their part of all of them, by how much each
/// counts, held back while there has only been one. With how many they were at.
fn parts<'a>(meetings: impl Iterator<Item = (&'a Earlier, f64)>) -> Vec<(usize, f64, usize)> {
    let (mut all, mut n) = (0.0, 0_usize);
    let mut by: HashMap<usize, (f64, usize)> = HashMap::new();
    for (m, counts) in meetings {
        all += counts;
        n += 1;
        for who in &m.there {
            let one = by.entry(*who).or_default();
            one.0 += counts;
            one.1 += 1;
        }
    }
    if all <= 0.0 {
        return Vec::new();
    }
    let sure = if n < TWICE { 0.5 } else { 1.0 };
    by.into_iter()
        .map(|(who, (sum, times))| (who, sum / all * sure, times))
        .collect()
}

/// The people a title names. A whole name leaves out the others with the same first name.
fn named_in(title: &str, every: &Everybody) -> Vec<usize> {
    let text = fold_key(title);
    let said = split(&text);
    let mut hits: Vec<(usize, &str)> = Vec::new();
    for (who, one) in every.all.iter().enumerate() {
        let longest = one
            .called
            .iter()
            .filter(|name| is_in(name, &text, &said))
            .max_by_key(|name| split(name).len());
        if let Some(name) = longest {
            hits.push((who, name));
        }
    }
    let whole: Vec<&str> = hits
        .iter()
        .map(|(_, name)| *name)
        .filter(|name| split(name).len() > 1)
        .collect();
    hits.iter()
        .filter(|(_, name)| split(name).len() > 1 || !whole.iter().any(|w| split(w).contains(name)))
        .map(|(who, _)| *who)
        .collect()
}

/// How alike two titles' words are, 0 to 1: rare words ("Apollo") count for more than common ones
/// ("meeting"), by how many different titles have them.
fn alike(a: &HashSet<String>, b: &HashSet<String>, rare: &impl Fn(&String) -> f64) -> f64 {
    let both: f64 = a.intersection(b).map(rare).sum();
    let either: f64 = a.union(b).map(rare).sum();
    if either > 0.0 {
        both / either
    } else {
        0.0
    }
}

/// Who to offer for `meeting`: those expected first, then those the user meets most. [`MOST`] at most.
pub fn expected(conn: &Connection, meeting: &Meeting, now: DateTime<Utc>) -> Result<Vec<Expected>> {
    let mine = my_addresses(conn)?;
    let you = super::me::me(conn)?;
    let projects = offered(conn)?;
    let mut every = Everybody::load(conn)?;
    let before = earlier(conn, &mine, &projects, &mut every, now)?;
    let on_list: HashSet<usize> = meeting
        .guests
        .iter()
        .filter_map(|email| every.guest(email, None))
        .collect();

    let mut taken = on_list.clone();
    taken.extend(you.and_then(|id| every.by_contact.get(&id)));
    let mut out: Vec<Expected> = Vec::new();
    // One reason's people, the surest first and, where that says nothing, those met most.
    let mut offer = |mut who: Vec<(usize, f64)>, why: &dyn Fn(usize) -> Why| {
        who.sort_by(|a, b| {
            let (x, y) = (&every.all[a.0], &every.all[b.0]);
            b.1.total_cmp(&a.1)
                .then(y.met.total_cmp(&x.met))
                .then_with(|| x.email.cmp(&y.email))
        });
        for (at, _) in who {
            let one = &every.all[at];
            // The user can be on a guest list at an address that is only their contact's.
            if out.len() < MOST && !mine.contains(&email_key(&one.email)) && taken.insert(at) {
                out.push(Expected {
                    email: one.email.clone(),
                    name: one.name.clone(),
                    why: why(at),
                });
            }
        }
    };

    let named = named_in(&meeting.title, &every);
    offer(named.iter().map(|who| (*who, 0.0)).collect(), &|_| {
        Why::Named
    });
    let coming = meeting
        .people
        .iter()
        .filter_map(|id| every.by_contact.get(id));
    offer(coming.map(|who| (*who, 0.0)).collect(), &|_| Why::Coming);

    let words = words_of(&meeting.title);
    if !words.is_empty() {
        let titles: HashMap<&str, &HashSet<String>> = before
            .iter()
            .map(|m| (m.title.as_str(), &m.words))
            .collect();
        let mut with: HashMap<&String, usize> = HashMap::new();
        for word in titles.values().copied().flatten() {
            *with.entry(word).or_default() += 1;
        }
        let rare = |word: &String| {
            let with = with.get(word).copied().unwrap_or(1);
            (1.0 + titles.len() as f64 / with as f64).ln()
        };
        let mut like: HashMap<&str, f64> = HashMap::new();
        for (title, theirs) in &titles {
            let how = alike(&words, theirs, &rare);
            if how >= ALIKE {
                like.insert(title, how);
            }
        }
        let same = before
            .iter()
            .filter_map(|m| Some((m, like.get(m.title.as_str())? * m.recent)));
        let most = parts(same)
            .into_iter()
            .filter(|(_, part, _)| *part >= OFTEN)
            .map(|(who, part, _)| (who, part))
            .collect();
        // The newest of those they were at, for the words.
        offer(most, &|who| Why::Before {
            title: before
                .iter()
                .find(|m| like.contains_key(m.title.as_str()) && m.there.contains(&who))
                .map(|m| m.title.clone())
                .unwrap_or_default(),
        });
    }

    if let Some(project) = guess(&meeting.title, &projects) {
        let of = before
            .iter()
            .filter(|m| m.project.as_deref() == Some(project))
            .map(|m| (m, m.recent));
        let mut theirs: HashMap<usize, f64> = parts(of)
            .into_iter()
            .filter(|(_, part, _)| *part >= OFTEN)
            .map(|(who, part, _)| (who, part))
            .collect();
        let mut stmt =
            conn.prepare("SELECT person_id FROM person_projects WHERE project_name = ?1")?;
        let mut rows = stmt.query([project])?;
        while let Some(r) = rows.next()? {
            if let Some(who) = every.by_contact.get(&r.get(0)?) {
                *theirs.entry(*who).or_default() += 1.0;
            }
        }
        offer(theirs.into_iter().collect(), &|_| Why::Project {
            name: project.to_owned(),
        });
    }

    for guest in meeting
        .guests
        .iter()
        .filter_map(|e| every.by_key.get(&email_key(e)))
    {
        let with = before
            .iter()
            .filter(|m| m.there.contains(guest))
            .map(|m| (m, m.recent));
        let often = parts(with)
            .into_iter()
            .filter(|(_, part, times)| *part >= OFTEN && *times >= TWICE)
            .map(|(who, part, _)| (who, part))
            .collect();
        let one = &every.all[*guest];
        let name = one.name.as_ref().unwrap_or(&one.email);
        offer(often, &|_| Why::With { name: name.clone() });
    }

    let most = every.all.iter().enumerate();
    let most = most
        .filter(|(_, one)| one.times >= TWICE)
        .map(|(who, one)| (who, one.met))
        .collect();
    offer(most, &|who| Why::Met {
        times: every.all[who].times,
    });
    Ok(out)
}
