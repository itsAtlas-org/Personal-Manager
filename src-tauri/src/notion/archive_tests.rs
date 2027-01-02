// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

use std::io::{Cursor, Write};

use zip::write::SimpleFileOptions;

use super::*;

pub fn zipped(files: &[(&str, &[u8])]) -> Vec<u8> {
    let mut zip = zip::ZipWriter::new(Cursor::new(Vec::new()));
    for (name, bytes) in files {
        zip.start_file(*name, SimpleFileOptions::default()).unwrap();
        zip.write_all(bytes).unwrap();
    }
    zip.finish().unwrap().into_inner()
}

fn opened(files: &[(&str, &[u8])]) -> Result<Archive> {
    let dir = tempfile::tempdir().unwrap();
    let at = dir.path().join("Export.zip");
    std::fs::write(&at, zipped(files)).unwrap();
    Archive::open(&[at])
}

fn text(archive: &Archive, place: &str) -> String {
    String::from_utf8(archive.bytes(place, 100).unwrap().unwrap()).unwrap()
}

const MAP: &str = "Trip 0123456789abcdef0123456789abcdef";

#[test]
fn the_parts_of_a_large_export_are_one() {
    let page = format!("{MAP}.html");
    let map = format!("Export-1/{MAP}/map.pdf");
    let packed = format!("{MAP}/packed.zip");
    let one = zipped(&[(&page, b"page"), (&packed, b"a zip of theirs")]);
    let two = zipped(&[(&map, b"map"), ("__MACOSX/._x", b""), (".DS_Store", b"")]);
    let all = opened(&[
        ("index.html", b"list"),
        ("Export-1-Part-1.zip", &one),
        ("Export-1-Part-2.zip", &two),
    ])
    .unwrap();
    let map = format!("{MAP}/map.pdf");
    assert_eq!(all.places(), [&page, &map, &packed, "index.html"]);
    let found = all.find(&page, &format!("{}/map.pdf", MAP.replace(' ', "%20")));
    assert_eq!(text(&all, found.unwrap()), "map");
}

#[test]
fn a_folder_is_read_like_a_zip_and_its_links_arent_followed() {
    let dir = tempfile::tempdir().unwrap();
    let folder = dir.path().join("Export");
    std::fs::create_dir_all(folder.join("Trip")).unwrap();
    std::fs::write(folder.join("Trip.html"), "page").unwrap();
    std::fs::write(folder.join("Trip/map.pdf"), "map").unwrap();
    std::fs::write(dir.path().join("secret.txt"), "no").unwrap();
    #[cfg(unix)]
    std::os::unix::fs::symlink(dir.path().join("secret.txt"), folder.join("Trip/s.txt")).unwrap();
    let all = Archive::open(std::slice::from_ref(&folder)).unwrap();
    assert_eq!(all.places(), ["Trip.html", "Trip/map.pdf"]);
    assert_eq!(text(&all, "Trip/map.pdf"), "map");

    // Unpacked only once, by the browser.
    let parts = dir.path().join("Parts");
    std::fs::create_dir_all(&parts).unwrap();
    let part = zipped(&[("Trip.html", b"page")]);
    std::fs::write(parts.join("Export-Part-1.zip"), part).unwrap();
    assert_eq!(Archive::open(&[parts]).unwrap().places(), ["Trip.html"]);
}

#[test]
fn a_name_only_finds_files_of_the_export() {
    let all = opened(&[
        ("Trip.html", b"page"),
        ("Trip/Für später #2.pdf", b"a"),
        ("Trip/Caf\u{65}\u{301}.pdf", b"b"),
        ("Trip/b/c.html", b"c"),
    ])
    .unwrap();
    for (from, at, want) in [
        ("Trip.html", "Trip/F%C3%BCr%20sp%C3%A4ter%20%232.pdf", "a"),
        ("Trip.html", "Trip/Caf%C3%A9.pdf", "b"),
        ("Trip/b/c.html", "../../Trip.html#0123", "page"),
    ] {
        let found = all.find(from, at).map(|place| text(&all, place));
        assert_eq!(found.unwrap_or_default(), want, "{at}");
    }
    for at in [
        "../../etc/passwd",
        "/etc/passwd",
        "",
        "..",
        "C:\\x",
        "Trip/lost.pdf",
    ] {
        assert_eq!(all.find("Trip.html", at), None, "{at}");
    }
}

#[test]
fn what_is_no_zip_is_refused() {
    let dir = tempfile::tempdir().unwrap();
    let at = dir.path().join("a.zip");
    std::fs::write(&at, "hello").unwrap();
    assert!(Archive::open(&[at]).is_err());
    assert!(Archive::open(&[dir.path().join("none.zip")]).is_err());
    let all = opened(&[("Trip.html", b"a page")]).unwrap();
    assert_eq!(all.bytes("Trip.html", 3).unwrap(), None, "too large");
}
