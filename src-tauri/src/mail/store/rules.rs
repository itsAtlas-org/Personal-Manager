// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

//! The rules a person made for their mail (#1495), and which mails one catches: the only code that touches
//! `mail_rules` and `mail_ruled`. No network and no model: a rule is a few words to look for and what to do.
//! [`rules`](crate::mail::rules) carries it out.
//!
//! **How words are looked for.** Whole words in their order, whatever their case: "pier 4" is in "News from
//! Pier 4" and in `news@pier-4.example`, and "ann" isn't in "Joanna". A whole address is that address alone.
//!
//! **A rule is for what comes after it was made**, or changed, or switched on again. What it did with a mail is
//! remembered, so a mail the person puts back stays where they put it.
//!
//! One that runs at the provider ([`provider_rules`](crate::mail::provider_rules)) stands here too, with the
//! provider's id for it, and [`work`] passes it over.

use std::collections::HashMap;

use chrono::{DateTime, Duration, SecondsFormat, Utc};
use rusqlite::{params, Connection, OptionalExtension};
use serde::{Deserialize, Serialize};

use super::tags::KEY;
use super::{json, MailRow, Recipients, Result, Role, AWAY, FROM, ROW};
use crate::error::Error;
use crate::mail::text::Party;

/// The most words or addresses in one line of a rule, and letters in one of them.
const TERMS: usize = 20;
const TERM: usize = 100;
/// Letters in what the person typed to make it.
const SAID: usize = 500;
/// The most rules.
const RULES: i64 = 200;
/// How far back a pass looks for mail a rule hasn't seen, which is far longer than PM stays closed as a rule.
const LOOKS_BACK_DAYS: i64 = 30;
/// The mails shown before a rule is made, and the most in the inbox it is carried out on at once.
const SHOWN: usize = 6;
const AT_ONCE: usize = 500;

/// Which mail a rule is for. Of one line any word will do, and every line that has something must fit.
#[derive(Debug, Clone, Default, PartialEq, Eq, Serialize, Deserialize)]
#[serde(default)]
pub struct When {
    /// In the sender's name or address.
    pub from: Vec<String>,
    /// In the name or address of somebody it went to.
    pub to: Vec<String>,
    pub subject: Vec<String>,
    /// It brings a file.
    pub files: bool,
    /// It came through a mailing list, or can be unsubscribed from.
    pub newsletters: bool,
}

/// What happens to it.
#[derive(Debug, Clone, Default, PartialEq, Eq, Serialize, Deserialize)]
#[serde(default)]
pub struct Does {
    /// The folder it goes to. To archive it is one too.
    pub folder: Option<i64>,
    pub read: bool,
    pub tag: Option<i64>,
}

/// A rule as the page makes it.
#[derive(Debug, Clone, Default, Deserialize)]
pub struct RuleDraft {
    pub source_id: String,
    /// What the person typed. Empty when they filled the lines in by hand.
    #[serde(default)]
    pub said: String,
    pub when: When,
    pub does: Does,
    /// It runs in Gmail or Outlook itself.
    #[serde(default)]
    pub at_provider: bool,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
pub struct Rule {
    pub id: i64,
    pub source_id: String,
    pub said: String,
    pub when: When,
    pub does: Does,
    pub on: bool,
    /// How many mails it did something with, and when it last did.
    pub caught: i64,
    pub last_at: Option<String>,
    /// Why it can't do its work, in PM's own words.
    pub trouble: Option<String>,
    /// Its folder or its tag is gone: it does nothing until it gets another one.
    pub lost: bool,
    /// It runs in Gmail or Outlook itself.
    pub at_provider: bool,
    /// The provider's id for it. None while it is off, or runs in PM.
    #[serde(skip)]
    pub there: Option<String>,
}

impl Rule {
    pub fn draft(&self) -> RuleDraft {
        RuleDraft {
            source_id: self.source_id.clone(),
            said: self.said.clone(),
            when: self.when.clone(),
            does: self.does.clone(),
            at_provider: self.at_provider,
        }
    }
}

// --- which mail it is for --------------------------------------------------------------------------------

/// The words of a line, in small letters.
fn words(line: &str) -> Vec<String> {
    line.split(|c: char| !crate::lang::is_word_char(c))
        .filter(|w| !w.is_empty())
        .map(str::to_lowercase)
        .collect()
}

fn has(line: &[String], term: &[String]) -> bool {
    !term.is_empty() && line.windows(term.len()).any(|w| w == term)
}

/// What a rule looks at of a mail.
struct Known {
    from: Party,
    to: Vec<Party>,
    subject: String,
    files: bool,
    newsletter: bool,
}

/// [`When`], its words split once for many mails.
struct Looks<'w> {
    when: &'w When,
    /// Any letters in a row fit, as Outlook's own rules have it: "ann" is in "Joanna".
    letters: bool,
    from: Vec<Vec<String>>,
    to: Vec<Vec<String>>,
    subject: Vec<Vec<String>>,
}

impl<'w> Looks<'w> {
    fn new(when: &'w When) -> Self {
        let split = |terms: &[String]| terms.iter().map(|t| words(t)).collect();
        Looks {
            when,
            letters: false,
            from: split(&when.from),
            to: split(&when.to),
            subject: split(&when.subject),
        }
    }

    fn fits(&self, mail: &Known) -> bool {
        let when = self.when;
        let one_of = |terms: &[String], split: &[Vec<String>], who: &[Party]| {
            terms.is_empty()
                || who.iter().any(|p| {
                    if self.letters && (letters_in(terms, &p.name) || letters_in(terms, &p.address))
                    {
                        return true;
                    }
                    let (name, address) = (words(&p.name), words(&p.address));
                    terms.iter().zip(split).any(|(term, term_words)| {
                        if is_address(term) {
                            return p.address.eq_ignore_ascii_case(term);
                        }
                        has(&name, term_words) || has(&address, term_words)
                    })
                })
        };
        when.has_something()
            && (!when.files || mail.files)
            && (!when.newsletters || mail.newsletter)
            && (when.subject.is_empty() || {
                let line = words(&mail.subject);
                self.subject.iter().any(|term| has(&line, term))
                    || (self.letters && letters_in(&when.subject, &mail.subject))
            })
            && one_of(&when.from, &self.from, std::slice::from_ref(&mail.from))
            && one_of(&when.to, &self.to, &mail.to)
    }
}

fn letters_in(terms: &[String], line: &str) -> bool {
    let line = line.to_lowercase();
    terms.iter().any(|t| line.contains(&t.to_lowercase()))
}

/// A whole address, and not a part of one.
fn is_address(term: &str) -> bool {
    term.split_once('@')
        .is_some_and(|(who, at)| !who.is_empty() && at.contains('.') && !term.contains(' '))
}

impl When {
    /// A rule for every mail there is would be a mistake.
    fn has_something(&self) -> bool {
        self.files
            || self.newsletters
            || !(self.from.is_empty() && self.to.is_empty() && self.subject.is_empty())
    }

    fn cleaned(&self) -> Result<When> {
        let line = |terms: &[String]| -> Result<Vec<String>> {
            let mut out: Vec<String> = Vec::new();
            for term in terms {
                let term = crate::mail::text::clean_line(term);
                if words(&term).is_empty()
                    || out.iter().any(|t| t.to_lowercase() == term.to_lowercase())
                {
                    continue;
                }
                if term.chars().count() > TERM {
                    return refuse("One of the words in this rule is too long.");
                }
                out.push(term);
            }
            if out.len() > TERMS {
                return refuse("That is too many words for one rule.");
            }
            Ok(out)
        };
        let when = When {
            from: line(&self.from)?,
            to: line(&self.to)?,
            subject: line(&self.subject)?,
            ..*self
        };
        if !when.has_something() {
            return refuse("Say which mail the rule is for.");
        }
        Ok(when)
    }
}

fn refuse<T>(why: &str) -> Result<T> {
    Err(Error::Other(why.into()))
}

/// Mail that is somebody's to the person: not away, and not what they sent themselves.
fn came_in() -> String {
    let labelled = |role: &str| {
        format!(
            "EXISTS (SELECT 1 FROM mail_labels l JOIN mail_folders i ON i.id = l.folder_id \
                      WHERE l.message_id = m.id AND i.role = '{role}')"
        )
    };
    format!(
        "f.source_id = ?1 AND f.role NOT IN {AWAY} AND f.role <> 'sent' \
         AND ({} OR NOT {})",
        in_inbox(),
        labelled("sent")
    )
}

pub(super) fn in_inbox() -> &'static str {
    "(f.role = 'inbox' OR EXISTS (SELECT 1 FROM mail_labels l JOIN mail_folders i ON i.id = l.folder_id \
        WHERE l.message_id = m.id AND i.role = 'inbox'))"
}

/// Go through mail, newest first: `each` gets its row, its own id, whether it is in the inbox, and what a rule
/// looks at. Until `each` says that it has enough.
fn look_through(
    conn: &Connection,
    and: &str,
    values: &[&dyn rusqlite::ToSql],
    mut each: impl FnMut(i64, String, bool, &Known) -> Result<bool>,
) -> Result<()> {
    let mut stmt = conn.prepare(&format!(
        "SELECT m.id, {KEY}, {}, m.from_name, m.from_address, m.recipients, m.subject, m.files, \
                m.list_id IS NOT NULL {FROM} \
          WHERE {} {and} ORDER BY m.received_at DESC, m.id DESC",
        in_inbox(),
        came_in()
    ))?;
    let mut rows = stmt.query(values)?;
    while let Some(r) = rows.next()? {
        let to: Recipients = serde_json::from_str(&r.get::<_, String>(5)?).unwrap_or_default();
        let known = Known {
            from: Party {
                name: r.get(3)?,
                address: r.get(4)?,
            },
            to: to.to.into_iter().chain(to.cc).collect(),
            subject: r.get(6)?,
            files: r.get::<_, String>(7)?.trim() != "[]",
            newsletter: r.get(8)?,
        };
        if !each(r.get(0)?, r.get(1)?, r.get(2)?, &known)? {
            break;
        }
    }
    Ok(())
}

/// What a rule would have caught of the mail that is here now.
#[derive(Default, Serialize)]
pub struct Caught {
    pub count: usize,
    /// Of them, how many are in the inbox.
    pub inbox: usize,
    /// The newest few.
    pub some: Vec<MailRow>,
}

/// `there`: as its provider would have, which for Outlook means any letters in a row.
pub fn would_catch(conn: &Connection, source_id: &str, when: &When, there: bool) -> Result<Caught> {
    let when = when.cleaned()?;
    let mut looks = Looks::new(&when);
    looks.letters = there && source_id.starts_with(super::OUTLOOK_ID_PREFIX);
    let mut out = Caught::default();
    let mut first = Vec::new();
    look_through(conn, "", params![source_id], |id, _, inbox, mail| {
        if looks.fits(mail) {
            out.count += 1;
            out.inbox += usize::from(inbox);
            if first.len() < SHOWN {
                first.push(id);
            }
        }
        Ok(true)
    })?;
    for id in first {
        out.some.push(conn.query_row(
            &format!("{} WHERE m.id = ?1", *ROW),
            [id],
            super::mail_row,
        )?);
    }
    Ok(out)
}

// --- the rules -------------------------------------------------------------------------------------------

const RULE: &str =
    "SELECT id, source_id, said, looks_for, folder_id, moves, reads, tag_id, tags, is_on, \
                           caught, last_at, trouble, at_provider, there FROM mail_rules";

fn read_rule(r: &rusqlite::Row<'_>) -> rusqlite::Result<Rule> {
    let does = Does {
        folder: r.get(4)?,
        read: r.get(6)?,
        tag: r.get(7)?,
    };
    let (moves, tags): (bool, bool) = (r.get(5)?, r.get(8)?);
    // One that can't be read is for no mail at all.
    let when = serde_json::from_str(&r.get::<_, String>(3)?).unwrap_or_default();
    Ok(Rule {
        id: r.get(0)?,
        source_id: r.get(1)?,
        said: r.get(2)?,
        when,
        lost: (moves && does.folder.is_none()) || (tags && does.tag.is_none()),
        does,
        on: r.get(9)?,
        caught: r.get(10)?,
        last_at: r.get(11)?,
        trouble: r.get(12)?,
        at_provider: r.get(13)?,
        there: r.get(14)?,
    })
}

/// All of them, in the order they were made.
pub fn rules(conn: &Connection) -> Result<Vec<Rule>> {
    Ok(conn
        .prepare(&format!("{RULE} ORDER BY id"))?
        .query_map([], read_rule)?
        .collect::<std::result::Result<_, _>>()?)
}

pub fn rule(conn: &Connection, id: i64) -> Result<Option<Rule>> {
    Ok(conn
        .query_row(&format!("{RULE} WHERE id = ?1"), [id], read_rule)
        .optional()?)
}

fn stamp(now: DateTime<Utc>) -> String {
    now.to_rfc3339_opts(SecondsFormat::Millis, true)
}

pub fn no_such_rule() -> Error {
    Error::Other("That rule isn't there any more.".into())
}

/// A rule's words as they are looked for, and what it does, or why it can't be one.
pub fn checked<'d>(conn: &Connection, draft: &'d RuleDraft) -> Result<(When, &'d Does)> {
    let (when, does) = (draft.when.cleaned()?, &draft.does);
    if does.folder.is_none() && does.tag.is_none() && !does.read {
        return refuse("Say what the rule does with the mail.");
    }
    if let Some(folder) = does.folder {
        let there: Option<String> = conn
            .query_row(
                "SELECT role FROM mail_folders WHERE id = ?1 AND source_id = ?2",
                params![folder, draft.source_id],
                |r| r.get(0),
            )
            .optional()?;
        match there.as_deref().map(Role::read) {
            None => return refuse("That folder isn't in PM any more."),
            Some(Role::Other | Role::Archive | Role::All) => {}
            Some(_) => return refuse("PM doesn't file mail in that folder."),
        }
    }
    Ok((when, does))
}

/// What the provider calls a folder: a label's id in Gmail, and nothing at all for its All mail.
pub fn folder_path(conn: &Connection, id: i64) -> Result<String> {
    Ok(
        conn.query_row("SELECT path FROM mail_folders WHERE id = ?1", [id], |r| {
            r.get(0)
        })?,
    )
}

/// The names of an account's folders, by what the provider calls them.
pub fn folder_names(conn: &Connection, source_id: &str) -> Result<HashMap<String, String>> {
    Ok(conn
        .prepare("SELECT path, name FROM mail_folders WHERE source_id = ?1")?
        .query_map([source_id], |r| Ok((r.get(0)?, r.get(1)?)))?
        .collect::<std::result::Result<_, _>>()?)
}

/// Keep a rule: a new one, or `id` changed. From now on, in both cases. `there` is the provider's id for one
/// that runs there.
pub fn save_rule(
    conn: &Connection,
    id: Option<i64>,
    draft: &RuleDraft,
    there: Option<&str>,
    now: DateTime<Utc>,
) -> Result<i64> {
    let (when, does) = checked(conn, draft)?;
    let said: String = crate::mail::text::clean_line(&draft.said)
        .chars()
        .take(SAID)
        .collect();
    let looks_for = json(&when)?;
    let values = params![
        id,
        draft.source_id,
        said,
        looks_for,
        does.folder,
        does.folder.is_some(),
        does.read,
        does.tag,
        does.tag.is_some(),
        stamp(now),
        draft.at_provider,
        there,
    ];
    if let Some(id) = id {
        let changed = conn.execute(
            "UPDATE mail_rules SET source_id = ?2, said = ?3, looks_for = ?4, folder_id = ?5, moves = ?6, \
                    reads = ?7, tag_id = ?8, tags = ?9, is_on = 1, since = ?10, trouble = NULL, \
                    at_provider = ?11, there = ?12 WHERE id = ?1",
            values,
        )?;
        if changed == 0 {
            return Err(no_such_rule());
        }
        return Ok(id);
    }
    let have: i64 = conn.query_row("SELECT COUNT(*) FROM mail_rules", [], |r| r.get(0))?;
    if have >= RULES {
        return refuse("There are too many rules. Delete one you don't need.");
    }
    conn.execute(
        "INSERT INTO mail_rules(id, source_id, said, looks_for, folder_id, moves, reads, tag_id, tags, since, \
                                at_provider, there) \
         VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10, ?11, ?12)",
        values,
    )?;
    Ok(conn.last_insert_rowid())
}

/// Switch a rule on or off. On again, it is for what comes from now on. `there` as in [`save_rule`].
pub fn turn_rule(
    conn: &Connection,
    id: i64,
    on: bool,
    there: Option<&str>,
    now: DateTime<Utc>,
) -> Result<()> {
    conn.execute(
        "UPDATE mail_rules SET is_on = ?2, trouble = NULL, there = ?4, \
                since = CASE WHEN ?2 AND NOT is_on THEN ?3 ELSE since END WHERE id = ?1",
        params![id, on, stamp(now), there],
    )?;
    Ok(())
}

/// Forget a rule. What it did stays as it is.
pub fn delete_rule(conn: &Connection, id: i64) -> Result<()> {
    conn.execute("DELETE FROM mail_rules WHERE id = ?1", [id])?;
    Ok(())
}

// --- what there is to do ---------------------------------------------------------------------------------

/// What the rules say of one mail.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Work {
    pub mail: i64,
    /// What it is known by, also after it moved.
    key: String,
    pub rules: Vec<i64>,
    /// The first rule that names a folder decides.
    pub folder: Option<i64>,
    pub read: bool,
    pub tags: Vec<i64>,
}

impl Work {
    #[cfg(test)]
    pub(in crate::mail) fn made_up(mail: i64, folder: Option<i64>, read: bool) -> Self {
        Work {
            mail,
            key: format!("m{mail}"),
            rules: vec![1],
            folder,
            read,
            tags: Vec::new(),
        }
    }

    fn add(&mut self, rule: &Rule) {
        self.rules.push(rule.id);
        self.folder = self.folder.or(rule.does.folder);
        self.read |= rule.does.read;
        self.tags.extend(rule.does.tag);
    }
}

/// The mail in an account's inbox that its rules are for and haven't seen.
pub fn work(conn: &Connection, source_id: &str, now: DateTime<Utc>) -> Result<Vec<Work>> {
    let mut stmt = conn.prepare(&format!(
        "{RULE} WHERE source_id = ?1 AND is_on = 1 AND at_provider = 0 ORDER BY id"
    ))?;
    let rules: Vec<Rule> = stmt
        .query_map([source_id], read_rule)?
        .collect::<std::result::Result<_, _>>()?;
    let rules: Vec<&Rule> = rules.iter().filter(|r| !r.lost).collect();
    let looks: Vec<Looks> = rules.iter().map(|r| Looks::new(&r.when)).collect();
    if rules.is_empty() {
        return Ok(Vec::new());
    }
    let mut new_to = conn.prepare(
        "SELECT ?3 >= since AND NOT EXISTS (SELECT 1 FROM mail_ruled WHERE rule_id = ?1 AND mail = ?2) \
           FROM mail_rules WHERE id = ?1",
    )?;
    let mut came = conn.prepare("SELECT received_at FROM mail_messages WHERE id = ?1")?;
    let since = stamp(now - Duration::days(LOOKS_BACK_DAYS));
    let mut out = Vec::new();
    look_through(
        conn,
        &format!(
            "AND m.received_at >= ?2 AND m.received_at >= \
                 (SELECT MIN(since) FROM mail_rules WHERE source_id = ?1 AND is_on = 1 AND at_provider = 0) AND {}",
            in_inbox()
        ),
        params![source_id, since],
        |id, key, _, mail| {
            let mut one = Work {
                mail: id,
                key,
                rules: Vec::new(),
                folder: None,
                read: false,
                tags: Vec::new(),
            };
            for (rule, looks) in rules.iter().zip(&looks) {
                if !looks.fits(mail) {
                    continue;
                }
                let at: String = came.query_row([id], |r| r.get(0))?;
                if new_to.query_row(params![rule.id, one.key, at], |r| r.get(0))? {
                    one.add(rule);
                }
            }
            if !one.rules.is_empty() {
                out.push(one);
            }
            Ok(out.len() < AT_ONCE)
        },
    )?;
    Ok(out)
}

/// The mail that is in the inbox already and that a rule is for: what the person has it do at once.
pub fn work_now(conn: &Connection, rule: &Rule) -> Result<Vec<Work>> {
    let looks = Looks::new(&rule.when);
    let mut out = Vec::new();
    look_through(
        conn,
        &format!("AND {}", in_inbox()),
        params![rule.source_id],
        |mail, key, _, known| {
            if looks.fits(known) {
                let mut one = Work {
                    mail,
                    key,
                    rules: Vec::new(),
                    folder: None,
                    read: false,
                    tags: Vec::new(),
                };
                one.add(rule);
                out.push(one);
            }
            Ok(out.len() < AT_ONCE)
        },
    )?;
    Ok(out)
}

/// Its rules did what they had to with these mails.
pub fn worked(conn: &Connection, done: &[&Work], now: DateTime<Utc>) -> Result<()> {
    let tx = conn.unchecked_transaction()?;
    let at = stamp(now);
    for work in done {
        for rule in &work.rules {
            let new = tx.execute(
                "INSERT OR IGNORE INTO mail_ruled(rule_id, mail, at) \
                 SELECT id, ?2, ?3 FROM mail_rules WHERE id = ?1",
                params![rule, work.key, at],
            )?;
            tx.execute(
                "UPDATE mail_rules SET caught = caught + ?2, last_at = ?3, trouble = NULL WHERE id = ?1",
                params![rule, new as i64, at],
            )?;
        }
    }
    // Older than any mail a pass still looks at.
    tx.execute(
        "DELETE FROM mail_ruled WHERE at < ?1",
        [stamp(now - Duration::days(2 * LOOKS_BACK_DAYS))],
    )?;
    tx.commit()?;
    Ok(())
}

/// Why these rules couldn't do their work, in PM's own words.
pub fn note_trouble(conn: &Connection, rules: &[i64], why: &str) -> Result<()> {
    for rule in rules {
        conn.execute(
            "UPDATE mail_rules SET trouble = ?2 WHERE id = ?1",
            params![rule, why],
        )?;
    }
    Ok(())
}

#[cfg(test)]
#[path = "rules_tests.rs"]
mod tests;
