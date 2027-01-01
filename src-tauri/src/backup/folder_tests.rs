// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

use std::cell::RefCell;
use std::rc::Rc;
use std::sync::mpsc;

use super::*;

const MINE: &str = "pm-backup-abc123-";
const NEW: &str = "pm-backup-abc123-20260702T161659Z-v3.420.0.pmbackup";

fn never() -> Watch {
    Watch::new(|| false)
}

fn no_word(_: &Path) -> Option<u64> {
    None
}

/// A folder of the person's own with things of theirs in it, and a finished archive somewhere else.
struct Ground {
    _dir: tempfile::TempDir,
    folder: PathBuf,
    place: Place,
    archive: PathBuf,
}

/// `folder` as PM knows it once it was chosen.
fn chosen(folder: &Path) -> Place {
    Place {
        folder: folder.to_owned(),
        id: mark(folder, &|| true).unwrap(),
    }
}

/// Three pieces and a bit, so there is a middle.
const SIZE: usize = (3 << 20) + 77;

fn ground() -> Ground {
    let dir = tempfile::tempdir().unwrap();
    let folder = dir.path().join("backups");
    fs::create_dir(&folder).unwrap();
    fs::write(folder.join("holiday.jpg"), "a picture").unwrap();
    archive(&folder, "pm-backup-abc123-20260601T000000Z.pmbackup");
    let finished = dir.path().join("finished.pmbackup");
    let mut bytes = format::MAGIC.to_vec();
    bytes.extend((0..SIZE - bytes.len()).map(|n| (n % 251) as u8));
    fs::write(&finished, bytes).unwrap();
    Ground {
        _dir: dir,
        place: chosen(&folder),
        folder,
        archive: finished,
    }
}

/// A small file that begins as an archive does.
fn archive(folder: &Path, name: &str) {
    let mut bytes = format::MAGIC.to_vec();
    bytes.extend(name.bytes());
    fs::write(folder.join(name), bytes).unwrap();
}

/// Everything in the folder, by name, with what is in it.
fn all_in(folder: &Path) -> Vec<(String, Vec<u8>)> {
    let mut all: Vec<_> = fs::read_dir(folder)
        .unwrap()
        .map(|entry| {
            let entry = entry.unwrap();
            let name = entry.file_name().into_string().unwrap();
            (name, fs::read(entry.path()).unwrap_or_default())
        })
        .collect();
    all.sort();
    all
}

/// Without PM's own file.
fn names_in(folder: &Path) -> Vec<String> {
    let all = all_in(folder).into_iter().map(|(name, _)| name);
    all.filter(|name| name != MARK).collect()
}

/// `work` with `look` called at each of its steps.
fn with_steps<T>(
    look: impl FnMut(Step) -> io::Result<()> + 'static,
    work: impl FnOnce() -> T,
) -> T {
    struct Off;
    impl Drop for Off {
        fn drop(&mut self) {
            AT_STEP.with_borrow_mut(Option::take);
        }
    }
    AT_STEP.with_borrow_mut(|at| *at = Some(Box::new(look)));
    let _off = Off;
    work()
}

const STEPS: [Step; 6] = [
    Step::Piece(0),
    Step::Piece(1 << 20),
    Step::Piece(3 << 20),
    Step::Flush,
    Step::Place,
    Step::Placed,
];

#[test]
fn a_backup_arrives_whole_under_its_name_and_nothing_else_changes() {
    let ground = ground();
    let before = all_in(&ground.folder);
    let steps = Rc::new(RefCell::new(Vec::new()));
    let (seen, folder) = (Rc::clone(&steps), ground.folder.clone());
    with_steps(
        move |step| {
            // What a crash this moment would leave: the new one is there whole, or not under its name.
            let there = fs::metadata(folder.join(NEW)).map(|about| about.len());
            assert_eq!(there.is_ok(), step == Step::Placed, "{step:?}");
            assert!(there.is_err() || there.is_ok_and(|len| len == SIZE as u64));
            seen.borrow_mut().push(step);
            Ok(())
        },
        || put(&ground.place, &ground.archive, NEW, &never(), no_word).unwrap(),
    );
    assert!(STEPS.iter().all(|step| steps.borrow().contains(step)));
    let mut after = before;
    after.push((NEW.into(), fs::read(&ground.archive).unwrap()));
    after.sort();
    assert!(all_in(&ground.folder) == after);
    assert!(ground.archive.exists(), "copied, for the other places");
}

#[test]
fn a_full_disk_at_any_step_leaves_the_folder_as_it_was() {
    let ground = ground();
    let before = all_in(&ground.folder);
    for full_at in STEPS {
        let ended = with_steps(
            move |step| match step == full_at {
                true => Err(io::ErrorKind::StorageFull.into()),
                false => Ok(()),
            },
            || put(&ground.place, &ground.archive, NEW, &never(), no_word),
        );
        if full_at == Step::Placed {
            // It has its place by then, and is whole.
            ended.unwrap();
            continue;
        }
        let ended = ended.unwrap_err();
        assert_eq!(ended.why(), Why::NoRoom, "{full_at:?}");
        let said = ended.into_error(&ground.folder).to_string();
        assert!(said.contains("needs 0.1 GB"), "{said}");
        assert!(all_in(&ground.folder) == before, "{full_at:?}");
    }
}

#[test]
fn a_stop_at_any_step_leaves_the_folder_as_it_was() {
    let ground = ground();
    let before = all_in(&ground.folder);
    for stop_at in STEPS {
        let stop = Arc::new(AtomicBool::new(false));
        let asked = Arc::clone(&stop);
        let watch = Watch::new(move || asked.load(Ordering::SeqCst));
        let ended = with_steps(
            move |step| {
                if step == stop_at {
                    stop.store(true, Ordering::SeqCst);
                }
                Ok(())
            },
            || put(&ground.place, &ground.archive, NEW, &watch, no_word),
        );
        if matches!(stop_at, Step::Place | Step::Placed) {
            // Too late: one whole new archive, and nothing beside it.
            ended.unwrap();
            assert_eq!(all_in(&ground.folder).len(), before.len() + 1);
            fs::remove_file(ground.folder.join(NEW)).unwrap();
            continue;
        }
        let ended = ended.unwrap_err();
        assert!(matches!(ended, Failed::Stopped), "{stop_at:?} {ended:?}");
        assert!(all_in(&ground.folder) == before, "{stop_at:?}");
    }
}

/// A panic is the nearest thing to a bug in the middle.
#[test]
fn a_panic_in_the_middle_leaves_the_folder_as_it_was() {
    let ground = ground();
    let before = all_in(&ground.folder);
    let work = std::panic::AssertUnwindSafe(|| {
        with_steps(
            |step| match step {
                Step::Piece(1_048_576) => std::panic::resume_unwind(Box::new(())),
                _ => Ok(()),
            },
            || put(&ground.place, &ground.archive, NEW, &never(), no_word),
        )
    });
    assert!(std::panic::catch_unwind(work).is_err());
    assert!(all_in(&ground.folder) == before);
}

#[test]
fn too_little_room_is_said_with_figures_before_anything_is_written() {
    let ground = ground();
    let before = all_in(&ground.folder);
    let short = |_: &Path| Some(SIZE as u64 - 1);
    let ended = with_steps(
        |step| panic!("something was written: {step:?}"),
        || put(&ground.place, &ground.archive, NEW, &never(), short),
    )
    .unwrap_err();
    assert_eq!(ended.why(), Why::NoRoom);
    let said = ended.into_error(&ground.folder).to_string();
    assert!(
        said.contains("needs 0.1 GB, and there is less than 0.1 GB"),
        "{said}"
    );
    assert!(all_in(&ground.folder) == before);
    let enough = |_: &Path| Some(SIZE as u64);
    put(&ground.place, &ground.archive, NEW, &never(), enough).unwrap();
}

/// What a crash left goes before the next is written, before the free room is asked. Only this vault's own
/// goes, and only a file that nobody is writing.
#[test]
fn a_leftover_of_this_vaults_own_goes_and_no_other_part_does() {
    let ground = ground();
    let folder = &ground.folder;
    let mine = "pm-backup-abc123-20260630T000000Z.pmbackup.part";
    let stay = [
        "pm-backup-xyz-20260630T000000Z.pmbackup.part", // another vault's
        "pm-backup-abc123-20260630T000000Z.part",
        "pm-backup-abc123-notes.pmbackup.part",
        "film.part",
    ];
    for name in stay.iter().chain([&mine]) {
        fs::write(folder.join(name), "half").unwrap();
    }
    // A folder by such a name, and one that another PM is writing now.
    fs::create_dir(folder.join("pm-backup-abc123-20260629T000000Z.pmbackup.part")).unwrap();
    let writing = folder.join("pm-backup-abc123-20260628T000000Z.pmbackup.part");
    let other = File::create(&writing).unwrap();
    other.try_lock().unwrap();
    let before = names_in(folder);
    let gone = folder.join(mine);
    let room = |_: &Path| {
        assert!(!gone.exists(), "it takes up room");
        None
    };
    put(&ground.place, &ground.archive, NEW, &never(), room).unwrap();
    let mut after: Vec<_> = before.into_iter().filter(|name| name != mine).collect();
    after.push(NEW.into());
    after.sort();
    assert_eq!(names_in(folder), after);
    // That PM is gone, and what it left with it.
    drop(other);
    clear_leftovers(folder, MINE);
    assert!(!writing.exists());
}

#[cfg(unix)]
#[test]
fn a_link_by_the_name_of_a_leftover_is_neither_followed_nor_deleted() {
    let ground = ground();
    let theirs = ground.folder.join("holiday.jpg");
    let link = ground.folder.join([NEW, PART].concat());
    std::os::unix::fs::symlink(&theirs, &link).unwrap();
    let ended = put(&ground.place, &ground.archive, NEW, &never(), no_word).unwrap_err();
    assert!(matches!(ended, Failed::Taken), "{ended:?}");
    assert_eq!(fs::read_to_string(&theirs).unwrap(), "a picture");
    assert!(link.is_symlink());
}

/// Whatever goes by the new backup's name stays, also when it came while the copy was on its way.
#[test]
fn nothing_is_ever_written_over() {
    let ground = ground();
    let place = ground.folder.join(NEW);
    let write = || put(&ground.place, &ground.archive, NEW, &never(), no_word);
    fs::write(&place, "theirs").unwrap();
    assert!(matches!(write(), Err(Failed::Taken)));
    assert_eq!(fs::read_to_string(&place).unwrap(), "theirs");
    fs::remove_file(&place).unwrap();
    fs::create_dir(&place).unwrap();
    assert!(matches!(write(), Err(Failed::Taken)));
    assert!(place.is_dir());
    fs::remove_dir(&place).unwrap();

    let before = names_in(&ground.folder);
    let late = place.clone();
    let ended = with_steps(
        move |step| match step {
            Step::Place => fs::write(&late, "theirs"),
            _ => Ok(()),
        },
        write,
    );
    assert!(matches!(ended, Err(Failed::Taken)), "{ended:?}");
    assert_eq!(fs::read_to_string(&place).unwrap(), "theirs");
    assert_eq!(names_in(&ground.folder).len(), before.len() + 1);
}

#[test]
fn a_folder_that_isnt_there_is_away_and_is_never_made() {
    let ground = ground();
    let at = ground.folder.join("a drive");
    let gone = Place {
        folder: at.clone(),
        ..ground.place.clone()
    };
    let ended = put(&gone, &ground.archive, NEW, &never(), no_word).unwrap_err();
    assert_eq!(ended.why(), Why::Away);
    let said = ready(&gone).unwrap_err().into_error(&at).to_string();
    assert_eq!(said, not_found(&at));
    assert!(said.ends_with("now. If it's on a drive, connect the drive."));
    assert!(matches!(list(&gone), Err(Failed::Away)));
    assert!(matches!(
        trim(&gone, 1, MINE, Utc::now(), &never()),
        Err(Failed::Away)
    ));
    assert!(matches!(is_here(&gone), Err(Failed::Away)) && !at.exists());
    // The drive is pulled out in the middle: the folder goes with it.
    let pulled = ground.folder.clone();
    let ended = with_steps(
        move |step| match step {
            Step::Piece(1_048_576) => {
                fs::remove_dir_all(&pulled).unwrap();
                Err(io::Error::other("Input/output error"))
            }
            _ => Ok(()),
        },
        || put(&ground.place, &ground.archive, NEW, &never(), no_word),
    );
    assert_eq!(ended.unwrap_err().why(), Why::Away);
}

#[test]
fn a_folder_that_can_be_written_to_is_ready_and_nothing_is_left_of_the_try() {
    let ground = ground();
    let before = all_in(&ground.folder);
    ready(&ground.place).unwrap();
    is_here(&ground.place).unwrap();
    assert!(all_in(&ground.folder) == before);
    let file = Place {
        folder: ground.archive,
        ..ground.place
    };
    assert!(is_here(&file).is_err(), "a file is no folder");
}

/// The path can be there without the drive, or with another drive in it. Then nothing is written, deleted or
/// even listed there, and it is said with a reason of its own: nothing says that a drive is all that is missing.
#[test]
fn another_folder_at_the_same_path_is_left_alone() {
    let ground = ground();
    let folder = &ground.folder;
    archive(folder, "pm-backup-abc123-20260602T000000Z.pmbackup");
    let half = "pm-backup-abc123-20260603T000000Z.pmbackup.part";
    fs::write(folder.join(half), "half").unwrap();
    let marked = folder.join(MARK);
    let ours = fs::read_to_string(&marked).unwrap();
    let another = ours.replace(&ground.place.id, &"0".repeat(32));
    for there in [None, Some(another.as_str()), Some(""), Some("mine")] {
        match there {
            Some(text) => fs::write(&marked, text).unwrap(),
            None => fs::remove_file(&marked).unwrap(),
        }
        let before = all_in(folder);
        let work = with_steps(
            |step| panic!("something was done there: {step:?}"),
            || put(&ground.place, &ground.archive, NEW, &never(), no_word),
        );
        for ended in [
            work,
            ready(&ground.place),
            is_here(&ground.place),
            list(&ground.place).map(drop),
            list_and_count(&ground.place, MINE).map(drop),
            trim(&ground.place, 1, MINE, Utc::now(), &never()).map(drop),
        ] {
            let ended = ended.unwrap_err();
            assert!(matches!(ended, Failed::NotIt), "{ended:?}");
            assert_eq!(ended.why(), Why::NotIt);
            assert_eq!(
                ended.into_error(folder).to_string(),
                "This isn't the folder you chose, or its drive isn't connected. If it is the right one, \
                 choose it again."
            );
        }
        let_go(&ground.place, MINE);
        assert!(all_in(folder) == before, "{there:?}");
    }
    // The page has words for it by this name (`MISSED_WHY` in `src/lib/backup.ts`).
    assert_eq!(serde_json::to_string(&Why::NotIt).unwrap(), "\"not_it\"");
    fs::write(&marked, ours).unwrap();
    is_here(&ground.place).unwrap();
}

#[test]
fn a_folder_gets_one_mark_that_says_what_it_is_and_nothing_of_anybody() {
    let dir = tempfile::tempdir().unwrap();
    let id = mark(dir.path(), &|| true).unwrap();
    assert!(is_mark_id(&id));
    let text = fs::read_to_string(dir.path().join(MARK)).unwrap();
    assert_eq!(text, format!("{MARK_SAYS}\nid: {id}\n"));
    assert_eq!(all_in(dir.path()).len(), 1, "nothing beside it");
    // Whoever chooses it next goes by the same one.
    assert_eq!(mark(dir.path(), &|| true), Ok(id.clone()));
    assert_eq!(fs::read_to_string(dir.path().join(MARK)).unwrap(), text);
    let other = tempfile::tempdir().unwrap();
    assert_ne!(mark(other.path(), &|| true).unwrap(), id);
    // Nobody waits for it any more.
    let late = tempfile::tempdir().unwrap();
    assert!(mark(late.path(), &|| false).is_err() && all_in(late.path()).is_empty());
}

/// A file a power cut emptied is made again. Anything else by that name isn't PM's to replace, and is read no
/// further than PM would write.
#[test]
fn something_else_by_the_marks_name_is_neither_read_on_nor_replaced() {
    let dir = tempfile::tempdir().unwrap();
    let marked = dir.path().join(MARK);
    for emptied in [vec![], vec![0; 160]] {
        fs::write(&marked, emptied).unwrap();
        let id = mark(dir.path(), &|| true).unwrap();
        assert_eq!(read_mark(dir.path()).unwrap(), Mark::Id(id));
    }
    let id = "a".repeat(32);
    let far = format!("{}\nid: {id}\n", "x".repeat(MARK_READ as usize));
    for theirs in [far.as_str(), "a shopping list", "id: ../../x"] {
        fs::write(&marked, theirs).unwrap();
        assert_eq!(mark(dir.path(), &|| true), Err(Refused::StrangeMark));
        assert_eq!(fs::read_to_string(&marked).unwrap(), theirs);
    }
    fs::remove_file(&marked).unwrap();
    fs::create_dir(&marked).unwrap();
    assert_eq!(mark(dir.path(), &|| true), Err(Refused::StrangeMark));
}

#[cfg(unix)]
#[test]
fn a_link_by_the_marks_name_isnt_followed() {
    let ground = ground();
    let marked = ground.folder.join(MARK);
    let elsewhere = ground.archive.with_file_name("elsewhere");
    fs::rename(&marked, &elsewhere).unwrap();
    std::os::unix::fs::symlink(&elsewhere, &marked).unwrap();
    assert!(matches!(is_here(&ground.place), Err(Failed::NotIt)));
    assert_eq!(mark(&ground.folder, &|| true), Err(Refused::StrangeMark));
    let_go(&ground.place, MINE);
    assert!(marked.is_symlink() && elsewhere.exists());
}

/// What the page counts is what trimming goes by, so it never offers to delete what it wouldn't.
#[test]
fn the_page_counts_what_trimming_counts() {
    let ground = ground();
    let own = |day: u32| format!("{MINE}202606{day:02}T000000Z.pmbackup");
    for name in [
        own(2),
        format!("{MINE}20260601T000000Z (1).pmbackup"),
        format!("{MINE}before the move.pmbackup"),
        format!("{MINE}29990101T000000Z.pmbackup"),
        "pm-backup-xyz-20260101T000000Z.pmbackup".into(),
    ] {
        archive(&ground.folder, &name);
    }
    fs::write(ground.folder.join(own(3)), "a poem").unwrap();
    let (listed, counted) = list_and_count(&ground.place, MINE).unwrap();
    assert_eq!((listed.len(), counted), (7, 2));
    let trim = |keep| trim(&ground.place, keep, MINE, Utc::now(), &never()).unwrap();
    assert_eq!(trim(counted), RetentionOutcome::default());
    assert_eq!(trim(counted - 1).trashed, 1);
    assert_eq!(list_and_count(&ground.place, MINE).unwrap().1, counted - 1);
}

/// The backups from before names had a version are listed, counted and trimmed with those that have one, by
/// when they were made.
#[test]
fn backups_without_a_version_stand_in_one_row_with_those_that_have_one() {
    let dir = tempfile::tempdir().unwrap();
    let names = [
        "20260604T000000Z-v3.9.0",
        "20260603T000000Z-v3.10.0",
        "20260602T000000Z",
        "20260601T000000Z",
    ]
    .map(|rest| format!("{MINE}{rest}.pmbackup"));
    for name in &names {
        archive(dir.path(), name);
    }
    let place = chosen(dir.path());
    let there = || {
        let (listed, counted) = list_and_count(&place, MINE).unwrap();
        assert_eq!(listed.len(), counted);
        listed.into_iter().map(|one| one.name).collect::<Vec<_>>()
    };
    assert_eq!(there(), names);
    for keep in [3, 1] {
        trim(&place, keep, MINE, Utc::now(), &never()).unwrap();
        assert_eq!(there(), names[..keep]);
    }
}

/// Only what is surely this vault's own is deleted, however much of it there is.
#[test]
fn keeping_the_last_few_deletes_only_this_vaults_older_archives() {
    let dir = tempfile::tempdir().unwrap();
    let folder = dir.path();
    let own = |day: u32| format!("{MINE}202606{day:02}T000000Z.pmbackup");
    for day in 1..=6 {
        archive(folder, &own(day));
    }
    let stay = [
        "pm-backup-xyz-20260101T000000Z.pmbackup".to_string(), // another vault's
        format!("{MINE}20260101T000000Z (1).pmbackup"),
        format!("{MINE}20260101T000000Z.pmbackup.part"),
        format!("{MINE}before the move.pmbackup"),
        format!("{MINE}20261399T000000Z.pmbackup"), // no such day
        format!("{MINE}20300101T000000Z.pmbackup"), // still to come
        "personal-manager-backup-20260101T000000Z.pmbackup".to_string(), // saved by hand
        "notes.txt".to_string(),
    ];
    stay.iter().for_each(|name| archive(folder, name));
    // By this vault's name and not an archive: a stranger's file, an empty one, a folder.
    let stranger = format!("{MINE}20260102T000000Z.pmbackup");
    let empty = format!("{MINE}20260609T000000Z.pmbackup");
    let inside = format!("{MINE}20260103T000000Z.pmbackup");
    fs::write(folder.join(&stranger), "a poem").unwrap();
    fs::write(folder.join(&empty), "").unwrap();
    fs::create_dir(folder.join(&inside)).unwrap();
    archive(&folder.join(&inside), &own(1));
    let others: Vec<_> = stay.into_iter().chain([stranger, empty, inside]).collect();

    let now = "2026-07-01T00:00:00Z".parse().unwrap();
    let place = chosen(folder);
    let trim = |keep| trim(&place, keep, MINE, now, &never()).unwrap();
    let left = |days: std::ops::RangeInclusive<u32>| {
        let mut left: Vec<_> = days.map(own).chain(others.iter().cloned()).collect();
        left.sort();
        left
    };
    let outcome = |trashed, skipped| RetentionOutcome { trashed, skipped };
    assert_eq!(trim(6), outcome(0, 0));
    assert_eq!(names_in(folder), left(1..=6));
    assert_eq!(trim(4), outcome(2, 0));
    assert_eq!(names_in(folder), left(3..=6));
    // Never all of them, whatever is asked.
    assert_eq!(trim(0), outcome(3, 0));
    assert_eq!(names_in(folder), left(6..=6));
}

#[cfg(unix)]
#[test]
fn a_link_by_an_archives_name_is_not_an_archive() {
    let dir = tempfile::tempdir().unwrap();
    let folder = dir.path().join("backups");
    fs::create_dir(&folder).unwrap();
    archive(dir.path(), "elsewhere");
    let link = folder.join(format!("{MINE}20260101T000000Z.pmbackup"));
    std::os::unix::fs::symlink(dir.path().join("elsewhere"), &link).unwrap();
    archive(&folder, &format!("{MINE}20260102T000000Z.pmbackup"));
    let place = chosen(&folder);
    assert_eq!(list(&place).unwrap().len(), 1);
    let done = trim(&place, 1, MINE, Utc::now(), &never()).unwrap();
    assert_eq!(done, RetentionOutcome::default());
    assert!(link.is_symlink());
}

/// One that can't be deleted is told, and doesn't keep the others.
#[test]
fn an_archive_that_cant_be_deleted_is_counted_and_the_rest_go() {
    let dir = tempfile::tempdir().unwrap();
    for day in 1..=4 {
        archive(dir.path(), &format!("{MINE}2026060{day}T000000Z.pmbackup"));
    }
    let mut first = true;
    let place = chosen(dir.path());
    let done = with_steps(
        move |step| match step == Step::Delete && std::mem::take(&mut first) {
            true => Err(io::ErrorKind::PermissionDenied.into()),
            false => Ok(()),
        },
        || trim(&place, 1, MINE, Utc::now(), &never()).unwrap(),
    );
    assert_eq!((done.trashed, done.skipped), (2, 1));
    assert_eq!(names_in(dir.path()).len(), 2);
}

#[test]
fn the_list_has_every_backup_there_is_the_newest_first() {
    let ground = ground();
    archive(&ground.folder, "pm-backup-abc123-20260602T000000Z.pmbackup");
    archive(
        &ground.folder,
        "pm-backup-abc123-20260603T000000Z.pmbackup.part",
    );
    fs::create_dir(ground.folder.join("old.pmbackup")).unwrap();
    let listed = list(&ground.place).unwrap();
    let names: Vec<_> = listed.iter().map(|entry| entry.name.as_str()).collect();
    assert_eq!(
        names,
        [
            "pm-backup-abc123-20260602T000000Z.pmbackup",
            "pm-backup-abc123-20260601T000000Z.pmbackup"
        ]
    );
    let size = fs::metadata(ground.folder.join(names[0])).unwrap().len();
    assert_eq!(listed[0].size, Some(size));
}

#[test]
fn a_folder_in_or_around_pms_data_or_the_vault_is_refused_each_in_its_own_words() {
    let dir = tempfile::tempdir().unwrap();
    let root = dir.path().canonicalize().unwrap();
    for folder in ["home/pm/vault", "docs/vault/notes", "drive", "docs/papers"] {
        fs::create_dir_all(root.join(folder)).unwrap();
    }
    fs::write(root.join("a file"), "").unwrap();
    let (own, vault) = (root.join("home/pm"), root.join("docs/vault"));
    let ask = |folder: &str| check(&root.join(folder), &own, &vault);
    assert_eq!(ask("drive"), Ok(()));
    assert_eq!(ask("docs/papers"), Ok(()), "beside the vault");
    assert!(fs::read_dir(root.join("drive")).unwrap().next().is_none());
    for (folder, why) in [
        ("home/pm", Refused::InOwn),
        ("home/pm/vault", Refused::InOwn),
        ("home", Refused::AroundOwn),
        ("", Refused::AroundOwn),
        ("docs/vault", Refused::InVault),
        ("docs/vault/notes", Refused::InVault),
        ("docs", Refused::AroundVault),
        ("nowhere", Refused::NotThere),
        ("a file", Refused::NotThere),
    ] {
        assert_eq!(ask(folder), Err(why), "{folder}");
    }
    assert_eq!(
        check(Path::new("drive"), &own, &vault),
        Err(Refused::NoPath)
    );
    let all = [
        Refused::NoPath,
        Refused::NotThere,
        Refused::NotWritable,
        Refused::InOwn,
        Refused::AroundOwn,
        Refused::InVault,
        Refused::AroundVault,
        Refused::StrangeMark,
    ];
    let words: std::collections::HashSet<_> = all.iter().map(|why| why.words()).collect();
    assert_eq!(words.len(), all.len());
}

#[cfg(unix)]
#[test]
fn a_link_to_the_vault_is_the_vault_and_a_folder_pm_cant_write_in_is_refused() {
    use std::os::unix::fs::{symlink, PermissionsExt};
    let dir = tempfile::tempdir().unwrap();
    let root = dir.path().canonicalize().unwrap();
    let (own, vault, drive) = (root.join("pm"), root.join("vault"), root.join("drive"));
    for folder in [&own, &vault, &drive] {
        fs::create_dir(folder).unwrap();
    }
    let place = chosen(&drive);
    symlink(&vault, root.join("link")).unwrap();
    assert_eq!(
        check(&root.join("link"), &own, &vault),
        Err(Refused::InVault)
    );
    fs::set_permissions(&drive, fs::Permissions::from_mode(0o500)).unwrap();
    // Root writes anywhere, and then there is nothing to see here.
    if fs::write(drive.join("try"), "").is_err() {
        assert_eq!(check(&drive, &own, &vault), Err(Refused::NotWritable));
        assert_eq!(ready(&place).unwrap_err().why(), Why::NoAccess);
    }
    fs::set_permissions(&drive, fs::Permissions::from_mode(0o700)).unwrap();
}

/// A folder on a share that doesn't answer any more: whoever waits goes on, with Stop and without it, and
/// what was stuck finishes nothing when it comes back.
#[tokio::test(flavor = "multi_thread")]
async fn work_that_gets_stuck_keeps_nobody_and_finishes_nothing_later() {
    for stop in [false, true] {
        let (answer, answered) = mpsc::channel::<()>();
        let (tell, told) = mpsc::channel();
        let began = Instant::now();
        let ended = attended(
            move || stop,
            move |watch| {
                let _ = answered.recv();
                let _ = tell.send(watch.given_up.load(Ordering::SeqCst));
                Ok(())
            },
        )
        .await;
        assert!(began.elapsed() < Duration::from_secs(20));
        match ended {
            Err(Failed::Stopped) => assert!(stop),
            Err(Failed::NoAnswer) => assert!(!stop),
            other => panic!("{other:?}"),
        }
        answer.send(()).unwrap();
        assert!(told.recv_timeout(Duration::from_secs(20)).unwrap());
    }
}

/// Slow is not stuck: work that takes longer than anybody waits for one step goes on while there are steps.
#[tokio::test(flavor = "multi_thread")]
async fn slow_work_that_gets_on_is_waited_for() {
    let ended = attended(
        || false,
        |watch| {
            let began = Instant::now();
            while began.elapsed() < SILENCE * 2 {
                std::thread::sleep(Duration::from_millis(50));
                watch.step();
            }
            Ok(7)
        },
    );
    assert_eq!(ended.await.unwrap(), 7);
}

#[test]
fn a_folder_is_left_alone_for_an_hour_after_a_try_that_failed() {
    let tries = Tries::default();
    let (at, other) = (Path::new("a drive"), Path::new("another"));
    let now = Instant::now();
    assert_eq!(tries.held_off(at, now), None);
    tries.failed(at, Some(Why::NoRoom));
    assert_eq!(tries.held_off(at, now), Some(Some(Why::NoRoom)));
    assert_eq!(tries.held_off(other, now), None);
    let after = |minutes: u64| Instant::now() + Duration::from_secs(minutes * 60);
    assert!(tries.held_off(at, after(59)).is_some());
    assert_eq!(tries.held_off(at, after(61)), None);
    tries.clear(at);
    assert_eq!(tries.held_off(at, now), None);
}

/// A failure of the system's in the words of what it means here.
#[test]
fn a_drive_that_cant_hold_so_big_a_file_is_said_as_that() {
    let ground = ground();
    let of = |kind: io::ErrorKind| Failed::of(&kind.into(), &ground.folder, 5_000_000_000, false);
    let big = of(io::ErrorKind::FileTooLarge);
    assert_eq!(big.why(), Why::Failed);
    let said = big.into_error(&ground.folder).to_string();
    assert!(said.contains("5.0 GB") && said.contains("exFAT"), "{said}");
    assert_eq!(of(io::ErrorKind::ReadOnlyFilesystem).why(), Why::NoAccess);
    assert_eq!(of(io::ErrorKind::QuotaExceeded).why(), Why::NoRoom);
    assert_eq!(of(io::ErrorKind::Other).why(), Why::Failed);
}

/// The empty file PM tries a folder with can be the one that doesn't fit. How much the backup takes isn't
/// known then, so no figures are given.
#[test]
fn a_drive_without_room_for_the_smallest_file_is_said_without_figures() {
    let ground = ground();
    for kind in [io::ErrorKind::StorageFull, io::ErrorKind::QuotaExceeded] {
        let full = Failed::of(&kind.into(), &ground.folder, 0, false);
        assert_eq!(full.why(), Why::NoRoom);
        let said = full.into_error(&ground.folder).to_string();
        let said = said.replace(&ground.folder.display().to_string(), "the folder");
        assert!(said.contains("the drive is full"), "{said}");
        assert!(!said.contains(|c: char| c.is_ascii_digit()), "{said}");
    }
}

/// Windows says of a FAT32 drive that it is full when a file grows past 4 GB. It is only believed when there
/// wasn't room enough before, or the archive isn't that big.
#[test]
fn a_full_disk_that_had_room_for_so_big_a_file_is_one_that_cant_hold_it() {
    let ground = ground();
    let before = all_in(&ground.folder);
    let ended = |size: u64, room: Option<u64>| {
        // All of it a hole, and the first piece is where it ends.
        File::create(&ground.archive)
            .unwrap()
            .set_len(size)
            .unwrap();
        let full = |step| match step {
            Step::Piece(_) => Err(io::ErrorKind::StorageFull.into()),
            _ => Ok(()),
        };
        let free = move |_: &Path| room;
        let put = || put(&ground.place, &ground.archive, NEW, &never(), free);
        with_steps(full, put).unwrap_err()
    };
    let most = u64::from(u32::MAX);
    let big = ended(most + 1, Some(most + 1));
    assert!(
        matches!(big, Failed::TooBig { size } if size == most + 1),
        "{big:?}"
    );
    for (size, room) in [(most + 1, None), (most, Some(most + 1))] {
        let full = ended(size, room);
        assert!(
            matches!(full, Failed::NoRoom { free: None, .. }),
            "{full:?}"
        );
    }
    assert!(all_in(&ground.folder) == before);
}

/// `ENOTSUP` is 45 on a Mac, and nothing std knows; 95 on Linux.
#[cfg(unix)]
#[test]
fn a_file_system_without_a_safe_rename_gets_a_plain_one() {
    use io::ErrorKind as Kind;
    let on_a_mac = |kind, code| a_plain_rename_will_do(kind, code, 45);
    assert!(on_a_mac(Kind::Other, Some(45)));
    assert!(on_a_mac(Kind::Unsupported, None));
    assert!(on_a_mac(Kind::PermissionDenied, Some(1)));
    assert!(!on_a_mac(Kind::AlreadyExists, Some(17)));
    assert!(!on_a_mac(Kind::StorageFull, Some(28)));
    let here = io::Error::from_raw_os_error(libc::ENOTSUP);
    assert!(a_plain_rename_will_do(
        here.kind(),
        here.raw_os_error(),
        libc::ENOTSUP
    ));
}

/// By a Mac's numbers: `ENOTSUP` 45, `EINVAL` 22, `ENOTTY` 25. A disk that fails or fills is no such answer.
#[cfg(unix)]
#[test]
fn a_file_system_without_a_full_flush_gets_a_plain_one() {
    let on_a_mac = |code| a_plain_flush_will_do(code, [45, 22, 25]);
    for unknown in [45, 22, 25] {
        assert!(on_a_mac(Some(unknown)), "{unknown}");
    }
    // Input/output error, no space, read-only, over quota; and an error that isn't the system's.
    for failed in [Some(5), Some(28), Some(30), Some(69), None] {
        assert!(!on_a_mac(failed), "{failed:?}");
    }

    let file = tempfile::tempfile().unwrap();
    let no_full_one = |_: &File| Err(io::Error::from_raw_os_error(libc::ENOTSUP));
    flush(&file, no_full_one).unwrap();
    let broken = |_: &File| Err(io::Error::from_raw_os_error(libc::EIO));
    let ended = flush(&file, broken).unwrap_err();
    assert_eq!(ended.raw_os_error(), Some(libc::EIO));
    // Nothing in the folder is flushed another way.
    let source = include_str!("folder.rs");
    for other in [".sync_all()", ".sync_data()", "sync_file("] {
        assert!(!source.contains(other), "{other}");
    }
}
