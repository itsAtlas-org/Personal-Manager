// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

//! Tests for the photos of contacts (`photos.rs`).

use std::io::Cursor;

use image::{DynamicImage, ImageFormat, Rgba, RgbaImage};
use rusqlite::{params, Connection};

use super::merge::{apart, merge_people, undo_steps, MergeChoices, Side};
use super::photos::{self, Found, Owed, Photo, LARGE, SMALL};
use super::tests::{add_source, count, person, store};
use super::*;
use crate::contacts_accounts::Acct;

const ME: Acct<'static> = Acct {
    provider: PROVIDER_GOOGLE,
    email: "me@example.com",
};

/// A picture of one colour, as a file of `format`.
fn file(width: u32, height: u32, colour: [u8; 4], format: ImageFormat) -> Vec<u8> {
    let picture = DynamicImage::ImageRgba8(RgbaImage::from_pixel(width, height, Rgba(colour)));
    let picture = match format {
        ImageFormat::Jpeg => DynamicImage::ImageRgb8(picture.to_rgb8()),
        _ => picture,
    };
    let mut out = Cursor::new(Vec::new());
    picture.write_to(&mut out, format).unwrap();
    out.into_inner()
}

fn red() -> Photo {
    let file = file(40, 40, [200, 0, 0, 255], ImageFormat::Png);
    photos::shrink(&file).unwrap()
}

fn seen(photo: &[u8]) -> DynamicImage {
    assert_eq!(image::guess_format(photo).unwrap(), ImageFormat::Jpeg);
    image::load_from_memory(photo).unwrap()
}

/// Somebody with a contact, which is at version "v1".
fn linked(conn: &Connection, name: &str, contact: &str) -> i64 {
    let id = person(conn, name, "Example");
    add_source(conn, id, ME.provider, Some(contact), STATE_LINKED, None);
    conn.execute(
        "UPDATE person_sources SET etag = 'v1' WHERE external_id = ?1",
        params![contact],
    )
    .unwrap();
    id
}

fn owed(conn: &Connection) -> Vec<Owed> {
    photos::owed(conn, ME, 10).unwrap()
}

fn keep(conn: &Connection, of: &Owed, found: Found) -> bool {
    in_tx(conn, |tx| photos::keep(tx, ME, of, found)).unwrap()
}

fn give(conn: &Connection, mark: &str) -> bool {
    let of = owed(conn).remove(0);
    let mark = mark.to_string();
    keep(conn, &of, Found::New { mark, photo: red() })
}

// --- drawing it again ------------------------------------------------------------------------------------

#[test]
fn a_photo_is_made_small_and_keeps_its_shape() {
    for format in [
        ImageFormat::Jpeg,
        ImageFormat::Png,
        ImageFormat::Gif,
        ImageFormat::WebP,
    ] {
        let (_d, conn) = store();
        let id = linked(&conn, "Ada", "people/c1");
        let photo = photos::shrink(&file(1600, 800, [0, 120, 0, 255], format)).unwrap();
        let of = owed(&conn).remove(0);
        let mark = "a".to_string();
        assert!(keep(&conn, &of, Found::New { mark, photo }));
        let large = seen(&photos::large(&conn, id).unwrap().unwrap());
        assert_eq!((large.width(), large.height()), (LARGE, LARGE / 2));
        let small = seen(&photos::small(&conn, id).unwrap().unwrap());
        assert_eq!((small.width(), small.height()), (SMALL, SMALL / 2));
    }
}

#[test]
fn a_small_photo_is_not_made_larger_and_what_was_see_through_is_white() {
    let (_d, conn) = store();
    let id = linked(&conn, "Ada", "people/c1");
    let photo = photos::shrink(&file(60, 30, [0, 0, 0, 0], ImageFormat::Png)).unwrap();
    let of = owed(&conn).remove(0);
    let mark = "a".to_string();
    keep(&conn, &of, Found::New { mark, photo });
    let large = seen(&photos::large(&conn, id).unwrap().unwrap()).to_rgb8();
    assert_eq!(large.dimensions(), (60, 30));
    assert!(large.get_pixel(5, 5).0.iter().all(|c| *c > 250));
}

/// A JPEG with a note beside it: turned by a quarter, and taken somewhere.
#[test]
fn a_photo_stands_upright_and_loses_what_was_written_beside_it() {
    let plain = file(64, 32, [90, 90, 90, 255], ImageFormat::Jpeg);
    // One entry of the first directory, "Orientation" = 6, and a word that must not survive.
    let mut note =
        b"Exif\0\0MM\0\x2a\0\0\0\x08\0\x01\x01\x12\0\x03\0\0\0\x01\0\x06\0\0\0\0\0\0".to_vec();
    note.extend_from_slice(b"SECRETPLACE");
    let mut with_note = plain[..2].to_vec();
    with_note.extend_from_slice(&[0xFF, 0xE1]);
    with_note.extend_from_slice(&((note.len() + 2) as u16).to_be_bytes());
    with_note.extend_from_slice(&note);
    with_note.extend_from_slice(&plain[2..]);

    let (_d, conn) = store();
    let id = linked(&conn, "Ada", "people/c1");
    let photo = photos::shrink(&with_note).unwrap();
    let of = owed(&conn).remove(0);
    let mark = "a".to_string();
    keep(&conn, &of, Found::New { mark, photo });
    let kept = photos::large(&conn, id).unwrap().unwrap();
    assert_eq!((seen(&kept).width(), seen(&kept).height()), (32, 64));
    for word in [&b"Exif"[..], b"SECRETPLACE"] {
        assert!(!kept.windows(word.len()).any(|w| w == word));
    }
}

#[test]
fn what_is_no_picture_is_none() {
    assert!(photos::shrink(b"").is_none());
    assert!(photos::shrink(b"<html>Not found</html>").is_none());
    assert!(photos::shrink(b"<svg xmlns='http://www.w3.org/2000/svg'/>").is_none());
    let half = file(200, 200, [1, 2, 3, 255], ImageFormat::Png);
    assert!(photos::shrink(&half[..60]).is_none());
    assert!(photos::shrink(&vec![0xFF; photos::MAX_BYTES + 1]).is_none());
}

// --- what is looked for ------------------------------------------------------------------------------------

#[test]
fn a_photo_is_looked_for_once_for_each_version_of_a_contact() {
    let (_d, conn) = store();
    let id = linked(&conn, "Ada", "people/c1");
    assert!(give(&conn, "first"));
    assert!(owed(&conn).is_empty());
    let first = photos::number(&conn, id).unwrap();
    assert!(first.is_some());

    conn.execute("UPDATE person_sources SET etag = 'v2'", [])
        .unwrap();
    let of = owed(&conn).remove(0);
    assert_eq!(of.mark.as_deref(), Some("first"));
    assert!(!keep(&conn, &of, Found::Same));
    assert!(owed(&conn).is_empty());
    assert_eq!(photos::number(&conn, id).unwrap(), first);

    conn.execute("UPDATE person_sources SET etag = 'v3'", [])
        .unwrap();
    let of = owed(&conn).remove(0);
    assert!(keep(&conn, &of, Found::Nothing));
    assert!(owed(&conn).is_empty());
    assert!(photos::large(&conn, id).unwrap().is_none());
    assert!(photos::numbers(&conn).unwrap().is_empty());
}

#[test]
fn nobody_in_trash_and_no_contact_that_is_gone_is_looked_for() {
    let (_d, conn) = store();
    let id = linked(&conn, "Ada", "people/c1");
    let of = owed(&conn).remove(0);
    trash_people(&conn, &[id], &[]).unwrap();
    assert!(owed(&conn).is_empty());
    restore_people(&conn, &[id]).unwrap();
    conn.execute("UPDATE person_sources SET state = ?1", params![STATE_GONE])
        .unwrap();
    assert!(owed(&conn).is_empty());
    // The link went altogether while PM was looking.
    conn.execute("DELETE FROM person_sources", []).unwrap();
    let mark = "a".to_string();
    assert!(!keep(&conn, &of, Found::New { mark, photo: red() }));
    assert_eq!(count(&conn, "SELECT COUNT(*) FROM person_photos"), 0);
}

// --- what is seen ------------------------------------------------------------------------------------------

#[test]
fn a_photo_stays_without_its_link_and_goes_with_its_person() {
    let (_d, conn) = store();
    let id = linked(&conn, "Ada", "people/c1");
    give(&conn, "a");
    conn.execute("DELETE FROM person_sources", []).unwrap();
    assert!(photos::small(&conn, id).unwrap().is_some());
    conn.execute("DELETE FROM people", []).unwrap();
    assert_eq!(count(&conn, "SELECT COUNT(*) FROM person_photos"), 0);
}

#[test]
fn the_list_and_the_page_name_the_photo_that_changed_last() {
    let (_d, conn) = store();
    let id = linked(&conn, "Ada", "people/c1");
    linked(&conn, "Ben", "people/c2");
    give(&conn, "a");
    conn.execute(
        "UPDATE person_photos SET changed_at = '2027-01-01T00:00:00.000Z'",
        [],
    )
    .unwrap();
    add_source(
        &conn,
        id,
        PROVIDER_ICLOUD,
        Some("/card.vcf"),
        STATE_LINKED,
        None,
    );
    let apple = Acct::new(PROVIDER_ICLOUD, "me@example.com");
    let of = photos::owed(&conn, apple, 10).unwrap().remove(0);
    let blue = photos::shrink(&file(40, 40, [0, 0, 200, 255], ImageFormat::Png)).unwrap();
    let found = Found::New {
        mark: "b".to_string(),
        photo: blue,
    };
    in_tx(&conn, |tx| photos::keep(tx, apple, &of, found)).unwrap();
    let pixel = seen(&photos::large(&conn, id).unwrap().unwrap())
        .to_rgb8()
        .get_pixel(9, 9)
        .0;
    assert!(pixel[2] > 150 && pixel[0] < 60);

    let rows = list_people(&conn, ListFilter::All, None, ListSort::First).unwrap();
    let shown: Vec<_> = rows.iter().map(|r| r.photo.is_some()).collect();
    assert_eq!(shown, [true, false]);
    assert_eq!(rows[0].photo, photos::number(&conn, id).unwrap());
    assert_eq!(get_person(&conn, id).unwrap().photo, rows[0].photo);
}

// --- a merge ------------------------------------------------------------------------------------------------

#[test]
fn a_photo_goes_along_in_a_merge_and_back_with_the_undo_or_separate() {
    for later in [false, true] {
        let (_d, conn) = store();
        let stays = person(&conn, "Ada", "Example");
        let other = linked(&conn, "Adah", "people/c2");
        give(&conn, "a");
        let keep_name = MergeChoices {
            name: Some(Side::Survivor),
            ..MergeChoices::default()
        };
        let (_, undo) = merge_people(&conn, stays, other, &keep_name).unwrap();
        assert!(photos::small(&conn, stays).unwrap().is_some());
        assert!(owed(&conn).is_empty(), "the same photo isn't fetched again");
        if later {
            let kept = get_person(&conn, stays).unwrap().merged[0].id;
            apart::separate(&conn, stays, kept).unwrap();
        } else {
            undo_steps(&conn, &[undo]).unwrap();
        }
        assert!(photos::small(&conn, stays).unwrap().is_none());
        assert!(photos::small(&conn, other).unwrap().is_some());
    }
}
