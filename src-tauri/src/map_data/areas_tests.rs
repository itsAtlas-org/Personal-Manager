// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

//! Where an area's file goes, and that nothing PM didn't make goes with it.

use super::super::testing::{an_area, write_area};
use super::*;

/// PM's data folder and a folder of the person's own.
struct Ground {
    _dir: tempfile::TempDir,
    pm: PathBuf,
    maps: PathBuf,
}

fn ground() -> Ground {
    let dir = tempfile::tempdir().unwrap();
    let (pm, maps) = (dir.path().join("pm"), dir.path().join("maps"));
    fs::create_dir(&pm).unwrap();
    fs::create_dir(&maps).unwrap();
    Ground {
        _dir: dir,
        pm,
        maps,
    }
}

fn names(folder: &Path) -> Vec<String> {
    let mut names: Vec<_> = fs::read_dir(folder)
        .into_iter()
        .flatten()
        .map(|entry| entry.unwrap().file_name().into_string().unwrap())
        .collect();
    names.sort();
    names
}

#[test]
fn a_name_is_one_short_line_of_plain_text() {
    for (raw, plain) in [
        ("Amsterdam", "Amsterdam"),
        ("  two\nlines\tand more ", "two lines and more"),
        ("flip\u{202e}ped", "flipped"),
        ("<b>bold</b>", "<b>bold</b>"),
        ("", NO_NAME),
        (" \n\u{200b} ", NO_NAME),
    ] {
        assert_eq!(plain_name(raw), plain, "{raw:?}");
    }
    assert_eq!(plain_name(&"é".repeat(500)), "é".repeat(NAME_MAX_CHARS));
}

#[test]
fn a_whole_area_moves_into_place_and_leaves_nothing_where_it_came_in() {
    let ground = ground();
    for area in [an_area('a', None), an_area('b', ground.maps.to_str())] {
        write_area(&area.incoming_at(&ground.pm), &area);
        area.move_home(&ground.pm).unwrap();
        assert!(area.place(&ground.pm) == Place::Here);
        assert!(names(&ground.pm.join("map/incoming")).is_empty());
        // And once more, as after a PM that ended before it wrote that down.
        area.move_home(&ground.pm).unwrap();
        assert!(area.place(&ground.pm) == Place::Here);
    }
    assert_eq!(names(&ground.maps), [format!("{}.mbtiles", "b".repeat(32))]);
}

/// From one disk to another there is a copy beside the place first, and never half a map in it.
#[test]
fn to_another_disk_it_is_copied_beside_its_place_and_then_put_there() {
    let ground = ground();
    let area = an_area('a', ground.maps.to_str());
    let incoming = area.incoming_at(&ground.pm);
    write_area(&incoming, &area);
    let whole = fs::read(&incoming).unwrap();
    assert!(area.copy_near(&ground.pm, || false).is_ok());
    assert_eq!(names(&ground.maps), [format!("{}.part", area.id)]);
    assert!(area.finish_copy(&ground.pm).is_ok());
    assert_eq!(names(&ground.maps), [format!("{}.mbtiles", area.id)]);
    assert!(fs::read(area.kept_at(&ground.pm)).unwrap() == whole);
    assert!(incoming.exists(), "until the list says where it is");
    // Stopped half way: nothing of it stays there, and the area is where it was.
    fs::rename(area.kept_at(&ground.pm), &incoming).unwrap();
    let cut = area.copy_near(&ground.pm, || true).err().unwrap();
    assert!(cut.why.is_none() && !cut.left);
    assert!(names(&ground.maps).is_empty() && incoming.exists());
}

/// The drive goes in the middle of the copy, and what stays on it is known to.
#[test]
fn a_copy_that_was_cut_off_with_its_drive_is_said_to_be_left() {
    let ground = ground();
    let mut area = an_area('a', ground.maps.to_str());
    write_area(&area.incoming_at(&ground.pm), &area);
    let unplugged = ground.pm.join("unplugged");
    let pull = || {
        // The folder it was at stays, empty.
        fs::rename(&ground.maps, &unplugged).unwrap();
        fs::create_dir(&ground.maps).unwrap();
        true
    };
    let cut = area.copy_near(&ground.pm, pull).err().unwrap();
    assert!(cut.left);
    assert_eq!(names(&unplugged), [format!("{}.part", area.id)]);
    area.end = End::Stopped;
    area.placing = cut.left;
    assert!(area.place(&ground.pm) == Place::Away);
    assert!(area.erase(&ground.pm) == Erased::Unreachable);
    let copy = [area.on_its_way(&ground.pm)];
    assert!(area.stay_at(&ground.pm, Some(Place::Away)) == copy, "named");
    assert!(area.stay_at(&ground.pm, None) == copy, "and without a look");
    // It is back, and the next copy finds that one and deletes it first.
    fs::remove_dir(&ground.maps).unwrap();
    fs::rename(&unplugged, &ground.maps).unwrap();
    assert!(area.place(&ground.pm) == Place::Here);
    let cut = area.copy_near(&ground.pm, || true).err().unwrap();
    assert!(!cut.left && names(&ground.maps).is_empty());
}

/// By the name of PM's copy there is a link to something of the person's.
#[cfg(unix)]
#[test]
fn a_copy_never_writes_into_what_is_there_by_its_name() {
    let ground = ground();
    let area = an_area('a', ground.maps.to_str());
    write_area(&area.incoming_at(&ground.pm), &area);
    let theirs = ground.maps.join("diary.txt");
    fs::write(&theirs, "the person's own").unwrap();
    let part = area.on_its_way(&ground.pm);
    for put in [
        (|from, to| std::os::unix::fs::symlink(from, to)) as fn(&Path, &Path) -> io::Result<()>,
        |from, to| fs::hard_link(from, to),
    ] {
        put(&theirs, &part).unwrap();
        assert!(area.copy_near(&ground.pm, || false).is_ok());
        assert!(fs::symlink_metadata(&part).unwrap().is_file());
        assert_eq!(fs::read(&theirs).unwrap(), b"the person's own");
        assert!(matches!(area.drop_copy(&ground.pm), Ok(true)));
    }
}

#[test]
fn a_chosen_folder_that_isnt_there_is_not_made() {
    let ground = ground();
    let away = ground.maps.join("a drive");
    let area = an_area('a', away.to_str());
    write_area(&area.incoming_at(&ground.pm), &area);
    assert!(area.move_home(&ground.pm).is_err());
    assert!(area.copy_near(&ground.pm, || false).is_err());
    assert!(!away.exists());
    assert!(area.incoming_at(&ground.pm).exists(), "it stays");
}

#[test]
fn a_file_by_the_areas_name_that_pm_didnt_make_is_neither_replaced_nor_deleted() {
    let ground = ground();
    let area = an_area('a', ground.maps.to_str());
    let place = area.kept_at(&ground.pm);
    write_area(&area.incoming_at(&ground.pm), &area);
    // Somebody else's map, and something that is no map at all.
    let other = an_area('b', None);
    let foreign: [&dyn Fn(); 2] = [&|| write_area(&place, &other), &|| {
        fs::write(&place, "a shopping list").unwrap()
    }];
    for put in foreign {
        put();
        let before = fs::read(&place).unwrap();
        assert!(area.move_home(&ground.pm).is_err());
        assert!(area.erase(&ground.pm) == Erased::NotOurs);
        assert!(fs::read(&place).unwrap() == before);
        assert!(area.incoming_at(&ground.pm).exists(), "nothing goes then");
        fs::remove_file(&place).unwrap();
    }
}

/// Another program has the file locked: it can be PM's, so it isn't said to be somebody else's.
#[test]
fn a_file_pm_cant_read_now_is_neither_deleted_nor_said_not_to_be_pms() {
    let ground = ground();
    let area = an_area('a', ground.maps.to_str());
    let place = area.kept_at(&ground.pm);
    write_area(&place, &area);
    write_area(&area.incoming_at(&ground.pm), &area);
    let other = rusqlite::Connection::open(&place).unwrap();
    other.execute_batch("BEGIN EXCLUSIVE").unwrap();
    assert!(area.erase(&ground.pm) == Erased::Failed);
    assert!(area.place(&ground.pm) == Place::Unreadable);
    assert!(area.move_home(&ground.pm).is_err(), "nor replaced");
    assert!(place.exists() && area.incoming_at(&ground.pm).exists());
    other.execute_batch("ROLLBACK").unwrap();
    drop(other);
    assert!(area.erase(&ground.pm) == Erased::Gone);
    assert!(!place.exists());
}

#[test]
fn an_area_goes_with_everything_of_it_and_nothing_else_does() {
    let ground = ground();
    fs::write(ground.maps.join("holiday.mbtiles"), "the person's own").unwrap();
    for area in [an_area('a', None), an_area('b', ground.maps.to_str())] {
        write_area(&area.kept_at(&ground.pm), &area);
        write_area(&area.incoming_at(&ground.pm), &area);
        fs::write(journal_beside(&area.incoming_at(&ground.pm)), "").unwrap();
        fs::write(area.on_its_way(&ground.pm), "").unwrap();
        assert!(area.erase(&ground.pm) == Erased::Gone);
        assert!(
            area.incoming_at(&ground.pm).exists(),
            "PM's own is the other's"
        );
        area.drop_own(&ground.pm).unwrap();
    }
    // In PM's own folder nothing there is gone already.
    an_area('a', None).drop_own(&ground.pm).unwrap();
    assert_eq!(names(&ground.maps), ["holiday.mbtiles"]);
    assert!(names(&ground.pm.join("map/areas")).is_empty());
    assert!(names(&ground.pm.join("map/incoming")).is_empty());
}

#[test]
fn an_area_on_a_drive_that_isnt_there_is_never_said_to_be_gone() {
    let ground = ground();
    let away = ground.maps.join("a drive");
    let mut area = an_area('a', away.to_str());
    assert!(area.erase(&ground.pm) == Erased::Unreachable);
    // The folder the drive was at stays: a whole area's file that isn't there is no less away.
    fs::create_dir(&away).unwrap();
    assert!(area.erase(&ground.pm) == Erased::Unreachable);
    fs::remove_dir(&away).unwrap();
    // Not whole: PM can have been putting it there, unless how it ended says that it hadn't come to that.
    write_area(&area.incoming_at(&ground.pm), &area);
    for end in [End::Folder, End::Disk, End::Closed] {
        area.end = end;
        assert!(area.erase(&ground.pm) == Erased::Unreachable);
        assert!(area.incoming_at(&ground.pm).exists(), "and nothing goes");
    }
    // With its folder there and nothing in it, there is nothing of it, unless PM knows that it had begun.
    fs::create_dir(&away).unwrap();
    assert!(area.place(&ground.pm) == Place::Here);
    area.placing = true;
    assert!(area.place(&ground.pm) == Place::Away);
    fs::remove_dir(&away).unwrap();
    area.placing = false;
    area.end = End::Limit;
    assert!(area.erase(&ground.pm) == Erased::Gone);
    // The drive goes between the look that found something and the deleting.
    area.placing = true;
    assert!(area.leave_chosen(&ground.pm, Place::Here).is_err());
    area.placing = false;
    assert!(area.leave_chosen(&ground.pm, Place::Here).is_ok());
    area.end = End::Ready;
    assert!(area.leave_chosen(&ground.pm, Place::Here).is_err());
}

/// After "remove PM completely" its folder is gone on purpose.
#[test]
fn no_folder_is_made_where_pms_own_isnt() {
    let ground = ground();
    let gone = ground.pm.join("gone");
    assert!(Area::make_incoming(&gone).is_err());
    let area = an_area('a', None);
    assert!(area.move_home(&gone).is_err());
    assert!(!gone.exists());
}

#[test]
fn what_a_crash_left_of_an_area_nobody_has_goes_and_the_rest_stays() {
    let ground = ground();
    let (known, stray) = (an_area('a', None), an_area('b', None));
    for area in [&known, &stray] {
        write_area(&area.incoming_at(&ground.pm), area);
        fs::write(journal_beside(&area.incoming_at(&ground.pm)), "").unwrap();
        write_area(&area.kept_at(&ground.pm), area);
    }
    drop_strays(&ground.pm, std::slice::from_ref(&known));
    let left = names(&ground.pm.join("map/incoming"));
    assert_eq!(left.len(), 2);
    assert!(left.iter().all(|name| name.starts_with(&known.id)));
    assert_eq!(names(&ground.pm.join("map/areas")).len(), 2);
}

#[test]
fn only_what_goes_by_a_name_pm_makes_is_a_stray() {
    let ground = ground();
    let incoming = ground.pm.join("map/incoming");
    fs::create_dir_all(&incoming).unwrap();
    let id = "b".repeat(32);
    let pms = [
        ".mbtiles",
        ".mbtiles-journal",
        ".mbtiles-wal",
        ".mbtiles-shm",
        ".part",
    ]
    .map(|end| format!("{id}{end}"));
    let theirs = [
        "holiday.mbtiles".to_owned(),
        id.clone(),
        format!("{id}.txt"),
        format!("{id} copy.mbtiles"),
        format!("{}.mbtiles", "B".repeat(32)),
        format!("{}.mbtiles", "é".repeat(16)),
    ];
    for name in pms.iter().chain(&theirs) {
        fs::write(incoming.join(name), "").unwrap();
    }
    drop_strays(&ground.pm, &[]);
    let mut left = theirs.to_vec();
    left.sort();
    assert_eq!(names(&incoming), left);
}

#[cfg(unix)]
#[test]
fn a_folder_that_is_a_link_has_no_strays_in_it() {
    let ground = ground();
    let name = format!("{}.mbtiles", "b".repeat(32));
    fs::write(ground.maps.join(&name), "the person's own").unwrap();
    fs::create_dir(ground.pm.join("map")).unwrap();
    std::os::unix::fs::symlink(&ground.maps, ground.pm.join("map/incoming")).unwrap();
    drop_strays(&ground.pm, &[]);
    assert_eq!(names(&ground.maps), [name]);
    assert_eq!(stray_bytes(&ground.pm, &[]), 0);
}

#[test]
fn what_no_area_has_is_counted() {
    let ground = ground();
    let (known, stray) = (an_area('a', None), an_area('b', None));
    write_area(&known.kept_at(&ground.pm), &known);
    let known = std::slice::from_ref(&known);
    assert_eq!(stray_bytes(&ground.pm, known), 0);
    let mut size = 0;
    for file in stray.files(&ground.pm) {
        write_area(&file, &stray);
        size += fs::metadata(&file).unwrap().len();
    }
    assert_eq!(stray_bytes(&ground.pm, known), size);
}
