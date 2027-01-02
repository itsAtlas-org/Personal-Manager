// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

//! The photos of contacts (#1725): PM's own small copy of each, in its encrypted database.
//!
//! **What is kept.** Never the file as it came. [`shrink`] draws it again, at most [`LARGE`] pixels each way
//! for a person's page and [`SMALL`] for a list, so what else was in the file (where it was taken, with which
//! camera) is gone, and a few thousand contacts stay small.
//!
//! **Whose it is.** A row belongs to a person and to the contact it came from, by the same three words as
//! the link in `person_sources`. Somebody in two address books can have two; [`SHOWN`] says which is seen.
//! It goes along when two people are merged and back when they are separated ([`follow_merge`]), and stays
//! when the account is no longer synced, like everything else that came with the contact.
//!
//! **Nothing here fetches anything**, and nothing sends a photo anywhere. Who may fetch one, and from where, is
//! `contacts_sync::photos`. A photo is no part of a [`super::card::Card`], so it is never merged, asked about
//! or sent, and no mod, model or connected app is given one (INVARIANTS.md I-40).

use std::collections::HashMap;
use std::io::Cursor;
use std::sync::atomic::{AtomicUsize, Ordering};
use std::time::{Duration, Instant};

use image::codecs::jpeg::JpegEncoder;
use image::{DynamicImage, ImageDecoder, ImageReader, Limits, Rgb, RgbImage};
use rusqlite::{params, Connection};
use sha2::{Digest, Sha256};

use super::vcard::{photo_of, CardPhoto};
use super::{require_transaction, PROVIDER_VCARD, STATE_LINKED};
use crate::contacts_accounts::Acct;
use crate::error::Result;

/// Pixels each way, at most, of the picture on a person's page, and of the one in a list.
pub const LARGE: u32 = 512;
pub const SMALL: u32 = 96;
/// The largest file PM reads a photo from.
pub const MAX_BYTES: usize = 12 * 1024 * 1024;
/// The largest picture it draws again, each way, and the most memory that may take.
const MAX_SIDE: u32 = 12_000;
const MAX_MEMORY: u64 = 256 * 1024 * 1024;
const QUALITY: u8 = 85;
/// The most photos one read for a list answers.
pub const LIST_MAX: usize = 200;

/// Which of somebody's photos is seen: the one that changed last, and one from a contact file only where no
/// linked contact has any.
const SHOWN: &str = "small IS NOT NULL ORDER BY provider = 'vcard', changed_at DESC, id DESC";

/// A photo as PM keeps it. Somebody's face: no `Debug`.
#[derive(Clone)]
pub struct Photo {
    large: Vec<u8>,
    small: Vec<u8>,
}

// --- drawing it again ---------------------------------------------------------------------------------

/// PM's copy of the picture in `file`, or `None` when it is no picture PM can draw. Slow (tens of
/// milliseconds for a large one): never on a thread that has to answer.
pub fn shrink(file: &[u8]) -> Option<Photo> {
    if file.len() > MAX_BYTES {
        return None;
    }
    let mut reader = ImageReader::new(Cursor::new(file))
        .with_guessed_format()
        .ok()?;
    let mut limits = Limits::default();
    limits.max_image_width = Some(MAX_SIDE);
    limits.max_image_height = Some(MAX_SIDE);
    limits.max_alloc = Some(MAX_MEMORY);
    reader.limits(limits);
    let mut decoder = reader.into_decoder().ok()?;
    // A phone stores a picture lying down and says so beside it. That note goes, so it is followed here.
    let turned = decoder.orientation().ok();
    let mut picture = DynamicImage::from_decoder(decoder).ok()?;
    if let Some(turned) = turned {
        picture.apply_orientation(turned);
    }
    let large = within(&picture, LARGE);
    let small = jpeg(&within(&large, SMALL))?;
    Some(Photo {
        large: jpeg(&large)?,
        small,
    })
}

/// `picture` at most `side` pixels each way; a smaller one isn't made larger.
fn within(picture: &DynamicImage, side: u32) -> DynamicImage {
    if picture.width() <= side && picture.height() <= side {
        return picture.clone();
    }
    picture.resize(side, side, image::imageops::FilterType::Triangle)
}

fn jpeg(picture: &DynamicImage) -> Option<Vec<u8>> {
    let mut out = Vec::new();
    JpegEncoder::new_with_quality(&mut out, QUALITY)
        .encode_image(&on_white(picture))
        .ok()?;
    Some(out)
}

/// JPEG has no see-through: what was so is white, as on paper.
fn on_white(picture: &DynamicImage) -> RgbImage {
    if !picture.color().has_alpha() {
        return picture.to_rgb8();
    }
    let from = picture.to_rgba8();
    RgbImage::from_fn(from.width(), from.height(), |x, y| {
        let [r, g, b, a] = from.get_pixel(x, y).0;
        let over = |c: u8| {
            let (c, a) = (u32::from(c), u32::from(a));
            ((c * a + 255 * (255 - a) + 127) / 255) as u8
        };
        Rgb([over(r), over(g), over(b)])
    })
}

// --- what is looked for ---------------------------------------------------------------------------------

/// A contact whose photo has to be looked for: it is linked, and it is another version than the one PM
/// looked at, or PM never looked.
pub struct Owed {
    pub person_id: i64,
    pub external_id: String,
    pub version: Option<String>,
    /// What named the picture PM has, for [`Found::Same`].
    pub mark: Option<String>,
}

/// What looking for a photo came to.
pub enum Found {
    /// The picture PM has is still the one.
    Same,
    /// The contact has none (any more), or none PM can draw.
    Nothing,
    New {
        mark: String,
        photo: Photo,
    },
}

/// Up to `most` contacts of `acct` whose photo has to be looked for, the longest-held links first. Nobody in
/// Trash.
pub fn owed(conn: &Connection, acct: Acct<'_>, most: usize) -> Result<Vec<Owed>> {
    let mut stmt = conn.prepare(
        "SELECT s.person_id, s.external_id, s.etag, h.mark \
           FROM person_sources s JOIN people p ON p.id = s.person_id AND p.trashed_at IS NULL \
           LEFT JOIN person_photos h ON h.person_id = s.person_id AND h.provider = s.provider \
                AND h.account = s.account AND h.external_id = s.external_id \
          WHERE s.provider = ?1 AND s.account = ?2 AND s.state = ?3 AND s.external_id IS NOT NULL \
            AND (h.id IS NULL OR h.version IS NOT s.etag) \
          ORDER BY s.id LIMIT ?4",
    )?;
    let rows = stmt
        .query_map(
            params![acct.provider, acct.email, STATE_LINKED, most as i64],
            |r| {
                Ok(Owed {
                    person_id: r.get(0)?,
                    external_id: r.get(1)?,
                    version: r.get(2)?,
                    mark: r.get(3)?,
                })
            },
        )?
        .collect::<std::result::Result<_, _>>()?;
    Ok(rows)
}

/// Write down what looking came to. Nothing is written for a contact that is no longer this person's (they
/// were merged, or the account was let go of, while PM looked). Says whether anything to be seen changed.
pub fn keep(tx: &Connection, acct: Acct<'_>, of: &Owed, found: Found) -> Result<bool> {
    require_transaction(tx)?;
    let still: bool = tx.query_row(
        "SELECT EXISTS(SELECT 1 FROM person_sources WHERE person_id = ?1 AND provider = ?2 \
                        AND account = ?3 AND external_id = ?4)",
        params![of.person_id, acct.provider, acct.email, of.external_id],
        |r| r.get(0),
    )?;
    if !still {
        return Ok(false);
    }
    put(tx, of, acct.provider, acct.email, found)
}

fn put(tx: &Connection, of: &Owed, provider: &str, account: &str, found: Found) -> Result<bool> {
    let whose = params![of.person_id, provider, account, of.external_id];
    let had: bool = tx.query_row(
        "SELECT EXISTS(SELECT 1 FROM person_photos WHERE person_id = ?1 AND provider = ?2 \
                        AND account = ?3 AND external_id = ?4 AND small IS NOT NULL)",
        whose,
        |r| r.get(0),
    )?;
    if matches!(found, Found::Same) {
        tx.execute(
            "UPDATE person_photos SET version = ?5 \
              WHERE person_id = ?1 AND provider = ?2 AND account = ?3 AND external_id = ?4",
            params![of.person_id, provider, account, of.external_id, of.version],
        )?;
        return Ok(false);
    }
    let (mark, photo) = match found {
        Found::New { mark, photo } => (Some(mark), Some(photo)),
        _ => (None, None),
    };
    let changed = had || photo.is_some();
    tx.execute(
        "INSERT INTO person_photos(person_id, provider, account, external_id, version, mark, \
                                   picture, small, changed_at) \
         VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, strftime('%Y-%m-%dT%H:%M:%fZ','now')) \
         ON CONFLICT(person_id, provider, account, external_id) DO UPDATE SET \
            version = excluded.version, mark = excluded.mark, picture = excluded.picture, \
            small = excluded.small, changed_at = excluded.changed_at",
        params![
            of.person_id,
            provider,
            account,
            of.external_id,
            of.version,
            mark,
            photo.as_ref().map(|p| &p.large),
            photo.as_ref().map(|p| &p.small),
        ],
    )?;
    Ok(changed)
}

// --- the photos of a contact file -------------------------------------------------------------------------

/// The longest PM draws the photos of one file, and the most of them it holds until the import is confirmed.
/// A file can name pictures that are far larger than it is. What is left then goes without.
const FILE_TIME: Duration = Duration::from_secs(60);
const FILE_HELD: usize = 128 * 1024 * 1024;

/// The photo of one card of a file, ready to keep.
pub struct FilePhoto {
    /// The hash of the picture as the file has it.
    mark: String,
    photo: Photo,
}

fn mark_of(file: &[u8]) -> String {
    hex::encode(Sha256::digest(file))
}

/// The photos a file's cards have, drawn again: `text` is the file's and `places` where each card's photo
/// begins in it ([`VcfParse::photos`]). None for a card without one, with an address in its place (never
/// asked for), or with something PM can't draw. Takes several threads for a while: never under the database.
///
/// [`VcfParse::photos`]: super::vcard::VcfParse::photos
pub fn of_file(text: &[u8], places: &[Option<usize>]) -> Vec<Option<FilePhoto>> {
    of_file_in(text, places, FILE_TIME, FILE_HELD)
}

fn of_file_in(
    text: &[u8],
    places: &[Option<usize>],
    time: Duration,
    most: usize,
) -> Vec<Option<FilePhoto>> {
    let (next, held) = (AtomicUsize::new(0), AtomicUsize::new(0));
    let began = Instant::now();
    let work = || {
        let mut done = Vec::new();
        loop {
            let n = next.fetch_add(1, Ordering::Relaxed);
            let Some(place) = places.get(n) else {
                return done;
            };
            if began.elapsed() >= time || held.load(Ordering::Relaxed) >= most {
                return done;
            }
            let Some(CardPhoto::File(file)) = place.and_then(|at| photo_of(text.get(at..)?)) else {
                continue;
            };
            // A picture that breaks the reader is one PM can't draw.
            let drawn = std::panic::catch_unwind(|| shrink(&file)).ok().flatten();
            if let Some(photo) = drawn {
                held.fetch_add(photo.large.len() + photo.small.len(), Ordering::Relaxed);
                let mark = mark_of(&file);
                done.push((n, FilePhoto { mark, photo }));
            }
        }
    };
    let mut all: Vec<Option<FilePhoto>> = places.iter().map(|_| None).collect();
    let hands = std::thread::available_parallelism().map_or(2, |n| n.get().min(4));
    std::thread::scope(|scope| {
        let working: Vec<_> = (0..hands).map(|_| scope.spawn(work)).collect();
        for (n, photo) in working.into_iter().filter_map(|w| w.join().ok()).flatten() {
            all[n] = Some(photo);
        }
    });
    all
}

/// Keep the photo a contact file has of `person`, by the card's id (or, for a card without one, theirs). Says
/// whether it is new. One PM itself wrote into the file is not kept twice.
pub fn keep_from_file(
    tx: &Connection,
    person: i64,
    card: Option<&str>,
    photo: &FilePhoto,
) -> Result<bool> {
    require_transaction(tx)?;
    let mut stmt = tx.prepare_cached(
        "SELECT mark, picture FROM person_photos WHERE person_id = ?1 AND small IS NOT NULL",
    )?;
    let had = stmt
        .query_map(params![person], |r| {
            Ok((r.get::<_, Option<String>>(0)?, r.get::<_, Vec<u8>>(1)?))
        })?
        .collect::<std::result::Result<Vec<_>, _>>()?;
    let same = |(mark, picture): &(Option<String>, Vec<u8>)| {
        mark.as_deref() == Some(&photo.mark) || mark_of(picture) == photo.mark
    };
    if had.iter().any(same) {
        return Ok(false);
    }
    let external_id = match card {
        Some(card) => card.to_string(),
        None => tx.query_row("SELECT uid FROM people WHERE id = ?1", [person], |r| {
            r.get(0)
        })?,
    };
    let of = Owed {
        person_id: person,
        external_id,
        version: None,
        mark: None,
    };
    let found = Found::New {
        mark: photo.mark.clone(),
        photo: photo.photo.clone(),
    };
    put(tx, &of, PROVIDER_VCARD, "", found)
}

/// The most the photos of one exported file may come to. PM reads no file over 128 MB, its own included.
const EXPORT_MOST: i64 = 90 * 1024 * 1024;

/// Reads one person's photo.
type Read = fn(&Connection, i64) -> Result<Option<Vec<u8>>>;

/// Reads the photos an export of `people` takes along: the large ones, or the small ones where the large ones
/// would make a file PM itself can't read.
pub fn for_export(conn: &Connection, people: &[i64]) -> Result<Read> {
    let mut all: i64 = 0;
    for id in people {
        all += one(conn, *id, "LENGTH(picture)")?.unwrap_or(0);
    }
    Ok(if all <= EXPORT_MOST { large } else { small })
}

#[cfg(test)]
pub(super) fn of_file_within(text: &[u8], places: &[Option<usize>], most: usize) -> usize {
    let taken = |time| of_file_in(text, places, time, most);
    assert!(taken(Duration::ZERO).iter().all(Option::is_none));
    taken(FILE_TIME).iter().flatten().count()
}

// --- what is seen ----------------------------------------------------------------------------------------

/// The photo of each person who has one, by its number: another number is another picture, so a screen
/// knows when to ask again.
pub fn numbers(conn: &Connection) -> Result<HashMap<i64, String>> {
    let mut stmt = conn.prepare(
        "SELECT person_id, id, changed_at FROM person_photos WHERE small IS NOT NULL \
          ORDER BY provider <> 'vcard', changed_at, id",
    )?;
    let rows = stmt.query_map([], |r| {
        let (id, at): (i64, String) = (r.get(1)?, r.get(2)?);
        Ok((r.get::<_, i64>(0)?, format!("{id}@{at}")))
    })?;
    // The last of somebody's is the one that is seen.
    Ok(rows.collect::<std::result::Result<_, _>>()?)
}

/// The number of one person's photo, as [`numbers`] has it.
pub fn number(conn: &Connection, person: i64) -> Result<Option<String>> {
    one(conn, person, "id || '@' || changed_at")
}

/// The picture for somebody's page, a JPEG.
pub fn large(conn: &Connection, person: i64) -> Result<Option<Vec<u8>>> {
    one(conn, person, "picture")
}

/// The picture for a list, a JPEG.
pub fn small(conn: &Connection, person: i64) -> Result<Option<Vec<u8>>> {
    one(conn, person, "small")
}

fn one<T: rusqlite::types::FromSql>(
    conn: &Connection,
    person: i64,
    what: &str,
) -> Result<Option<T>> {
    use rusqlite::OptionalExtension;
    let sql = format!("SELECT {what} FROM person_photos WHERE person_id = ?1 AND {SHOWN} LIMIT 1");
    Ok(conn
        .query_row(&sql, params![person], |r| r.get(0))
        .optional()?)
}

// --- a merge ----------------------------------------------------------------------------------------------

/// The photos of `from` are `into`'s from now on, like the links they came with. Answers their rows, for
/// [`unfollow_merge`].
pub(super) fn follow_merge(tx: &Connection, from: i64, into: i64) -> Result<Vec<i64>> {
    let mut stmt = tx.prepare(
        "UPDATE OR IGNORE person_photos SET person_id = ?2 WHERE person_id = ?1 RETURNING id",
    )?;
    let rows = stmt
        .query_map(params![from, into], |r| r.get(0))?
        .collect::<std::result::Result<_, _>>()?;
    Ok(rows)
}

/// The merge is taken back: the photos `moved` are `folded`'s again, where whoever stayed still has them.
pub(super) fn unfollow_merge(
    tx: &Connection,
    folded: i64,
    survivor: i64,
    moved: &[i64],
) -> Result<()> {
    for id in moved {
        tx.execute(
            "UPDATE OR IGNORE person_photos SET person_id = ?1 WHERE id = ?2 AND person_id = ?3",
            params![folded, id, survivor],
        )?;
    }
    Ok(())
}
