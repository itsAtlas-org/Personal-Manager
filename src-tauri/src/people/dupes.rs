// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

//! Possible duplicates: the finder behind "Possible duplicates (N)" (spec 4.1 and 4.2).
//!
//! **Pure after one read.** [`load`] reads everyone outside Trash and the "not the same person"
//! pairs while the caller holds the DB guard; the caller drops the guard and [`scan`] does the
//! comparing, so a big address book never holds the one connection while it thinks.
//!
//! **Four reasons, kept apart (I-07).** A pair is reported with every reason that applies and
//! never scored into one number:
//!
//! | reason | rule |
//! |---|---|
//! | [`Reason::Email`] | an equal `email_key` on any two details |
//! | [`Reason::Phone`] | an equal `digits_key`, or one a suffix of the other with 9 or more digits (a national number against its international form, trunk zero ignored); a "(0)" straight after the country code is also tried without it |
//! | [`Reason::Name`] | an equal folded display name, or an equal folded given + family |
//! | [`Reason::Similar`] | the same folded family name and given names where one is a prefix of the other, or the same words in another order |
//!
//! People are grouped by key (email, the last 9 digits of a phone, family name, display name) and
//! compared only within a group, so the work stays small. **A group over [`GROUP_MAX`] people is
//! reported as skipped, never as clean**, and so is a scan that stopped at [`PAIRS_MAX`] pairs: the
//! report says what it did not check.
//!
//! Each pair also carries what differs between the two ([`Differs`]) and whether merging them
//! would lose nothing at all (the "Nothing differs" group), judged by the merge's own rule, so the
//! group's promise is the merge's behaviour. "Similar name" pairs never join that group.

use std::collections::{HashMap, HashSet};

use rusqlite::{params, Connection, OptionalExtension};
use serde::Serialize;

use super::fold::{ascii_digit, digits_key, fold_key};
use super::merge::{differences, load_live, nothing_differs, Differs, Facts};
use super::{in_tx, no_such_person, refuse};
use crate::contacts_accounts::AcctKey;
use crate::error::Result;

/// The most people one group may hold before the scan skips it and says so.
pub const GROUP_MAX: usize = 200;
/// The most pairs one report holds; past that the report says it was cut short.
pub const PAIRS_MAX: usize = 1_000;
/// Details a card shows (the card is for recognising a person, not for editing).
const CARD_DETAILS_MAX: usize = 20;
/// Characters of a note a card shows.
const CARD_NOTE_CHARS: usize = 160;

/// Why two people look like one. Declared strongest first: the order is the order a pair's reasons
/// are listed and pairs are sorted in.
#[derive(Clone, Copy, Debug, PartialEq, Eq, Hash, PartialOrd, Ord, Serialize)]
pub enum Reason {
    Email,
    Phone,
    Name,
    Similar,
}

/// What [`load`] reads: everyone outside Trash, and the pairs marked "not the same person".
pub struct DupeInput {
    people: Vec<Facts>,
    /// `(low, high)` uids.
    distinct: HashSet<(String, String)>,
    /// Per person, the Google links on an account whose sending is On (empty when none is).
    google_links: HashMap<i64, usize>,
    /// The same of the iCloud links.
    icloud_links: HashMap<i64, usize>,
}

/// Read what the scan needs, with no Google account sending. Hold the DB guard for this only.
pub fn load(conn: &Connection) -> Result<DupeInput> {
    load_sending(conn, &[])
}

/// [`load`], also counting each person's links on the accounts in `sending` (the accounts PM is
/// sending for now, by provider and lowercase address, read from the keychain before the guard).
pub fn load_sending(conn: &Connection, sending: &[AcctKey]) -> Result<DupeInput> {
    let people = load_live(conn)?;
    let mut stmt = conn.prepare("SELECT low_uid, high_uid FROM person_distinct_pairs")?;
    let distinct = stmt
        .query_map([], |r| Ok((r.get(0)?, r.get(1)?)))?
        .collect::<std::result::Result<HashSet<(String, String)>, _>>()?;
    let links = |provider: &str| {
        let theirs = super::outbox::of_provider(sending, provider);
        super::outbox::sendable_links_by_person(conn, &theirs)
    };
    Ok(DupeInput {
        people,
        distinct,
        google_links: links(super::PROVIDER_GOOGLE)?,
        icloud_links: links(super::PROVIDER_ICLOUD)?,
    })
}

/// One detail on a card.
#[derive(Clone, Serialize)]
pub struct CardDetail {
    pub kind: String,
    pub label: String,
    pub value: String,
}

/// What a duplicate pair shows of one person: enough to tell the two apart without opening either.
/// Holds contact values: no `Debug`.
#[derive(Clone, Serialize)]
pub struct DupeCard {
    pub id: i64,
    #[serde(rename = "uid")]
    pub ident: String,
    pub display_name: String,
    #[serde(rename = "birthday")]
    pub born_on: Option<String>,
    /// The 29 February answer, shown with the birthday (E22).
    pub leap_day: Option<super::LeapDay>,
    pub met_where: String,
    pub met_on: Option<String>,
    /// The start of the note, or a word for a long one.
    pub note: String,
    pub details: Vec<CardDetail>,
}

/// Two people who may be one. `a` is the older record (the lower id): the one that stays in a
/// merge nobody chose the direction of.
#[derive(Clone, Debug, Serialize)]
pub struct DupePair {
    pub a: i64,
    pub b: i64,
    /// Every reason that applies, strongest first.
    pub reasons: Vec<Reason>,
    pub differs: Differs,
    /// A merge of these two loses nothing (the "Nothing differs" group).
    pub nothing_differs: bool,
}

/// A group the scan did not compare because it was too big to be a duplicate list.
#[derive(Clone, Copy, Debug, Serialize)]
pub struct SkippedGroup {
    pub reason: Reason,
    pub people: usize,
}

/// The finder's snapshot (spec 4.1).
#[derive(Clone, Serialize)]
pub struct DupesReport {
    /// The pairs to review, strongest reason first.
    pub pairs: Vec<DupePair>,
    /// Everyone in `pairs`, once.
    pub cards: Vec<DupeCard>,
    /// Pairs the scan found that you said aren't the same person.
    pub hidden: usize,
    /// Groups too big to compare. A report with any is never "clean".
    pub skipped: Vec<SkippedGroup>,
    /// The scan stopped at [`PAIRS_MAX`] pairs: there may be more.
    pub cut_short: bool,
    /// How many people it looked at.
    pub scanned: usize,
    /// The Google contacts that merging every "Nothing differs" pair would update: the links of the
    /// people in those pairs (each person once, even in two pairs) on an account whose sending is On
    /// now. Zero when none is sending (I-16).
    pub google_links: usize,
    /// The same of iCloud contacts.
    pub icloud_links: usize,
}

impl std::fmt::Debug for DupesReport {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        f.debug_struct("DupesReport")
            .field("pairs", &self.pairs.len())
            .field("skipped", &self.skipped.len())
            .finish_non_exhaustive()
    }
}

impl DupesReport {
    /// The scan looked at everything: no group skipped, nothing cut short. Only then is "no pairs"
    /// the same as "no duplicates". The page reads `skipped` and `cut_short` itself; this pins the rule.
    #[cfg(test)]
    pub fn complete(&self) -> bool {
        self.skipped.is_empty() && !self.cut_short
    }
}

// --- the keys --------------------------------------------------------------------------------------------

/// A phone key's comparable core: no `+`, no leading zeros (the trunk prefix of a national number).
fn phone_core(key: &str) -> &str {
    key.trim_start_matches('+').trim_start_matches('0')
}

/// The group a phone key belongs to: the last nine digits of a number long enough to be matched by
/// suffix, else the key itself (a short number matches only an equal one).
pub(super) fn phone_group(key: &str) -> String {
    let core = phone_core(key);
    if core.len() >= 9 {
        format!("t{}", &core[core.len() - 9..])
    } else {
        format!("k{key}")
    }
}

pub(super) fn phones_match(a: &str, b: &str) -> bool {
    if a == b {
        return true;
    }
    let (x, y) = (phone_core(a), phone_core(b));
    x.len() >= 9 && y.len() >= 9 && (x.ends_with(y) || y.ends_with(x))
}

/// The key of a number written with its trunk zero in brackets after the country code, the brackets
/// and the zero left out: "+44 (0)20 7946 0000" is "+442079460000". Written that way, the "(0)" is
/// the zero dialled only at home (in the UK, Germany, Switzerland and others), so without this the
/// number keys to "+4402079460000" and never meets "+44 20 7946 0000". None for any other text.
fn bracketed_trunk_key(value: &str) -> Option<String> {
    let rest = value.trim_start().strip_prefix('+')?;
    // The country code: one to three digits straight after the "+".
    let code_end = rest
        .char_indices()
        .find(|&(_, c)| ascii_digit(c).is_none())
        .map_or(rest.len(), |(i, _)| i);
    let code = &rest[..code_end];
    if !(1..=3).contains(&code.chars().count()) {
        return None;
    }
    let after = rest[code_end..].trim_start_matches([' ', '-', '.']);
    let national = after.strip_prefix("(0)")?;
    let key = digits_key(&format!("+{code}{national}"));
    (key.len() > 1).then_some(key)
}

/// The keys the duplicate finder (and the import's "looks like someone") compares one phone by: its
/// stored key, and the key without a bracketed trunk zero when it has one. Both, because a country
/// that keeps its zero (Italy's "+39 06…") still matches when someone wrote it "+39 (0)6…". Sync
/// pairing keeps the stored key alone.
pub(super) fn phone_keys(value: &str, value_key: &str) -> Vec<String> {
    let mut keys = vec![value_key.to_string()];
    if let Some(k) = bracketed_trunk_key(value) {
        if k != value_key {
            keys.push(k);
        }
    }
    keys
}

/// A person's phones, one entry per finder group: the group and every key of theirs in it, spaces
/// between (a key never holds one). A person's keys can share a group: one number's two keys always
/// do, and two numbers can end in the same nine digits. All of them are compared, by
/// [`any_phone_matches`].
fn phone_members(p: &Facts) -> Vec<(String, String)> {
    let mut groups: Vec<(String, Vec<String>)> = Vec::new();
    for d in p
        .details
        .iter()
        .filter(|d| d.kind == "phone" && !d.value_key.is_empty())
    {
        for key in phone_keys(&d.value, &d.value_key) {
            let group = phone_group(&key);
            match groups.iter_mut().find(|(g, _)| *g == group) {
                Some((_, keys)) if keys.contains(&key) => {}
                Some((_, keys)) => keys.push(key),
                None => groups.push((group, vec![key])),
            }
        }
    }
    groups
        .into_iter()
        .map(|(g, keys)| (g, keys.join(" ")))
        .collect()
}

/// Whether any key of one member matches any key of the other ([`phone_members`]).
fn any_phone_matches(a: &str, b: &str) -> bool {
    a.split(' ')
        .any(|x| b.split(' ').any(|y| phones_match(x, y)))
}

fn words(folded: &str) -> Vec<&str> {
    let mut w: Vec<&str> = folded.split(' ').filter(|s| !s.is_empty()).collect();
    w.sort_unstable();
    w
}

/// Two different folded given names that are "Sam" and "Samuel" (one a prefix of the other, at
/// least two characters, so an initial never flags everyone), or the same words in another order.
fn similar_given(a: &str, b: &str) -> bool {
    if a.is_empty() || b.is_empty() || a == b {
        return false;
    }
    let (short, long) = if a.chars().count() <= b.chars().count() {
        (a, b)
    } else {
        (b, a)
    };
    (short.chars().count() >= 2 && long.starts_with(short)) || words(a) == words(b)
}

/// One member of a group: the person (an index into the input) and the key that put them there.
type Member = (usize, String);

fn grouped(
    people: &[Facts],
    keys: impl Fn(&Facts) -> Vec<(String, String)>,
) -> HashMap<String, Vec<Member>> {
    let mut out: HashMap<String, Vec<Member>> = HashMap::new();
    for (i, p) in people.iter().enumerate() {
        let mut seen: HashSet<String> = HashSet::new();
        for (group, payload) in keys(p) {
            if !group.is_empty() && seen.insert(group.clone()) {
                out.entry(group).or_default().push((i, payload));
            }
        }
    }
    out
}

/// Compare within each group and note a pair that matches; a group past [`GROUP_MAX`] is recorded
/// as skipped instead.
fn compare(
    groups: HashMap<String, Vec<Member>>,
    reason: Reason,
    matches: impl Fn(&str, &str) -> bool,
    found: &mut HashMap<(usize, usize), Vec<Reason>>,
    skipped: &mut Vec<SkippedGroup>,
) {
    for members in groups.into_values() {
        if members.len() < 2 {
            continue;
        }
        if members.len() > GROUP_MAX {
            skipped.push(SkippedGroup {
                reason,
                people: members.len(),
            });
            continue;
        }
        for (x, (i, ki)) in members.iter().enumerate() {
            for (j, kj) in &members[x + 1..] {
                if i != j && matches(ki, kj) {
                    let key = if i < j { (*i, *j) } else { (*j, *i) };
                    let why = found.entry(key).or_default();
                    if !why.contains(&reason) {
                        why.push(reason);
                    }
                }
            }
        }
    }
}

fn card_of(p: &Facts) -> DupeCard {
    // Email and phone first: they are what flags a pair, so the cap must never cut them (the stable
    // sort keeps each kind's own order).
    let mut details: Vec<_> = p.details.iter().collect();
    details.sort_by_key(|d| d.kind != "email" && d.kind != "phone");
    DupeCard {
        id: p.id,
        ident: p.ident.clone(),
        display_name: p.display_name.clone(),
        born_on: p.born_on.clone(),
        leap_day: p.leap_day,
        met_where: p.met_where.clone(),
        met_on: p.met_on.clone(),
        note: if p.notes_are_fingerprint() {
            "A long note".to_string()
        } else {
            p.notes.chars().take(CARD_NOTE_CHARS).collect()
        },
        details: details
            .into_iter()
            .take(CARD_DETAILS_MAX)
            .map(|d| CardDetail {
                kind: d.kind.clone(),
                label: d.label.clone(),
                value: d.value.clone(),
            })
            .collect(),
    }
}

/// Find the possible duplicates among `input`. Pure: no database, no clock.
pub fn scan(input: &DupeInput) -> DupesReport {
    let people = &input.people;
    let mut found: HashMap<(usize, usize), Vec<Reason>> = HashMap::new();
    let mut skipped: Vec<SkippedGroup> = Vec::new();

    let of_kind = |p: &Facts, kind: &'static str| -> Vec<String> {
        p.details
            .iter()
            .filter(|d| d.kind == kind && !d.value_key.is_empty())
            .map(|d| d.value_key.clone())
            .collect()
    };

    compare(
        grouped(people, |p| {
            of_kind(p, "email")
                .into_iter()
                .map(|k| (k, String::new()))
                .collect()
        }),
        Reason::Email,
        |_, _| true,
        &mut found,
        &mut skipped,
    );
    compare(
        grouped(people, phone_members),
        Reason::Phone,
        any_phone_matches,
        &mut found,
        &mut skipped,
    );
    compare(
        grouped(people, |p| {
            let both = fold_key(&format!("{} {}", p.given, p.family));
            vec![
                (fold_key(&p.display_name), String::new()),
                (both, String::new()),
            ]
        }),
        Reason::Name,
        |_, _| true,
        &mut found,
        &mut skipped,
    );
    compare(
        grouped(people, |p| vec![(fold_key(&p.family), fold_key(&p.given))]),
        Reason::Similar,
        similar_given,
        &mut found,
        &mut skipped,
    );

    let mut hidden = 0;
    let mut pairs: Vec<DupePair> = Vec::new();
    for ((i, j), mut why) in found {
        let (x, y) = if people[i].id < people[j].id {
            (&people[i], &people[j])
        } else {
            (&people[j], &people[i])
        };
        let ordered = if x.ident < y.ident {
            (x.ident.clone(), y.ident.clone())
        } else {
            (y.ident.clone(), x.ident.clone())
        };
        if input.distinct.contains(&ordered) {
            hidden += 1;
            continue;
        }
        // The same name and a similar one is one finding: the stronger.
        if why.contains(&Reason::Name) {
            why.retain(|r| *r != Reason::Similar);
        }
        why.sort_unstable();
        let differs = differences(x, y);
        pairs.push(DupePair {
            a: x.id,
            b: y.id,
            nothing_differs: !why.contains(&Reason::Similar) && nothing_differs(x, y),
            differs,
            reasons: why,
        });
    }
    let by_id: HashMap<i64, &Facts> = people.iter().map(|p| (p.id, p)).collect();
    pairs.sort_by(|p, q| {
        let sort_name = |id: i64| by_id.get(&id).map(|f| fold_key(&f.display_name));
        (p.reasons.first(), sort_name(p.a), p.a, p.b).cmp(&(
            q.reasons.first(),
            sort_name(q.a),
            q.a,
            q.b,
        ))
    });
    let cut_short = pairs.len() > PAIRS_MAX;
    pairs.truncate(PAIRS_MAX);

    let mut shown: Vec<i64> = pairs.iter().flat_map(|p| [p.a, p.b]).collect();
    shown.sort_unstable();
    shown.dedup();
    let cards = shown
        .iter()
        .filter_map(|id| by_id.get(id).map(|p| card_of(p)))
        .collect();
    skipped.sort_by_key(|s| (s.reason, std::cmp::Reverse(s.people)));

    // The "Nothing differs" group's links: each person once, so a person in two pairs (three copies
    // of one) is not counted twice.
    let mut group: Vec<i64> = pairs
        .iter()
        .filter(|p| p.nothing_differs)
        .flat_map(|p| [p.a, p.b])
        .collect();
    group.sort_unstable();
    group.dedup();
    let links = |by: &HashMap<i64, usize>| group.iter().filter_map(|id| by.get(id)).sum();

    DupesReport {
        pairs,
        cards,
        hidden,
        skipped,
        cut_short,
        scanned: people.len(),
        google_links: links(&input.google_links),
        icloud_links: links(&input.icloud_links),
    }
}

// --- "not the same person" -----------------------------------------------------------------------------

/// Say two people are not the same: the finder never offers the pair again. Stored by their `uid`s,
/// ordered low to high, so it survives a restore and a merge rewrites it by rule. Marking a pair
/// twice is fine. Returns whether a new row was written.
pub fn mark_distinct(conn: &Connection, a: i64, b: i64) -> Result<bool> {
    in_tx(conn, |tx| mark_distinct_in(tx, a, b))
}

/// [`mark_distinct`] in the caller's transaction.
pub(super) fn mark_distinct_in(tx: &Connection, a: i64, b: i64) -> Result<bool> {
    if a == b {
        return Err(refuse("Pick two different people."));
    }
    let ident_of = |id: i64| -> Result<String> {
        tx.query_row("SELECT uid FROM people WHERE id = ?1", params![id], |r| {
            r.get(0)
        })
        .optional()?
        .ok_or_else(no_such_person)
    };
    let (x, y) = (ident_of(a)?, ident_of(b)?);
    let (low, high) = if x < y { (x, y) } else { (y, x) };
    let n = tx.execute(
        "INSERT OR IGNORE INTO person_distinct_pairs(low_uid, high_uid) VALUES (?1, ?2)",
        params![low, high],
    )?;
    Ok(n > 0)
}

/// Forget every "not the same person" answer ("Show them again"). Returns how many were forgotten.
pub fn restore_distinct(conn: &Connection) -> Result<usize> {
    Ok(conn.execute("DELETE FROM person_distinct_pairs", [])?)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_national_number_matches_its_international_form() {
        assert!(phones_match("+442079460000", "02079460000"));
        assert!(phones_match("02079460000", "+442079460000"));
        assert_eq!(phone_group("+442079460000"), phone_group("02079460000"));
    }

    #[test]
    fn a_bracketed_trunk_zero_after_the_country_code_is_left_out() {
        let key = |v: &str| bracketed_trunk_key(v);
        assert_eq!(key("+44 (0)20 7946 0000").as_deref(), Some("+442079460000"));
        assert_eq!(key("+44(0)20 7946 0000").as_deref(), Some("+442079460000"));
        assert_eq!(
            key("  +41 (0)21 234 56 78").as_deref(),
            Some("+41212345678")
        );
        assert_eq!(key("+49-(0)30 123456").as_deref(), Some("+4930123456"));
        // Only straight after a code of one to three digits, and only "(0)".
        assert_eq!(key("+44 20 (0)7946 0000"), None);
        assert_eq!(key("+4420 (0)7946 0000"), None);
        assert_eq!(key("+44 (020) 7946 0000"), None);
        assert_eq!(key("020 (0)7946 0000"), None);
        assert_eq!(key("+ (0)20"), None);
    }

    #[test]
    fn a_phone_is_compared_by_its_stored_key_and_the_one_without_the_bracket() {
        assert_eq!(
            phone_keys("+44 (0)20 7946 0000", "+4402079460000"),
            ["+4402079460000", "+442079460000"]
        );
        assert_eq!(
            phone_keys("+44 20 7946 0000", "+442079460000"),
            ["+442079460000"]
        );
        assert_eq!(phone_keys("999", "999"), ["999"]);
        assert!(any_phone_matches(
            "+4402079460000 +442079460000",
            "+442079460000"
        ));
        assert!(!any_phone_matches("+4402079460000", "+442079460000"));
    }

    #[test]
    fn short_numbers_match_only_when_equal() {
        assert!(phones_match("1234", "1234"));
        assert!(!phones_match("1234", "01234"));
        assert!(!phones_match("5550100", "905550100"));
    }

    #[test]
    fn similar_given_names_are_prefixes_or_reorderings() {
        assert!(similar_given("sam", "samuel"));
        assert!(similar_given("mary ann", "ann mary"));
        assert!(!similar_given("sam", "sam"));
        assert!(!similar_given("s", "samuel"));
        assert!(!similar_given("", "sam"));
        assert!(!similar_given("sam", "tom"));
    }
}
