// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

use std::path::Path;

use super::store::Kept;
use super::*;
use crate::drive;

const DB_KEY: &str = "00112233445566778899aabbccddeeff00112233445566778899aabbccddeeff";
const MIA: &str = "gdrive:mia@example.org";

fn at(hour: i64) -> DateTime<Utc> {
    "2027-01-01T00:00:00Z".parse::<DateTime<Utc>>().unwrap() + TimeDelta::hours(hour)
}

struct Store {
    dir: tempfile::TempDir,
    conn: Connection,
}

impl Store {
    fn new() -> Self {
        let dir = tempfile::tempdir().unwrap();
        let conn = db::open(&dir.path().join("pm.sqlite"), DB_KEY).unwrap();
        conn.execute(
            "INSERT INTO connector_sources(id, provider, service, label, account_email) \
             VALUES (?1, 'google', 'drive', 'Mia', 'mia@example.org')",
            [MIA],
        )
        .unwrap();
        Self { dir, conn }
    }

    fn data(&self) -> &Path {
        self.dir.path()
    }

    /// A file of Mia's Drive the sync has seen, changed in the hour `changed`.
    fn file(&self, source_id: &str, title: &str, size: i64, changed: i64) -> i64 {
        self.conn
            .execute(
                "INSERT INTO documents(vault_path, title, content_hash, source_type, source_id, project, \
                     source_size_bytes, source_modified_at) \
                 VALUES (?1, ?2, ?1, 'index_only', ?3, 'Unsorted', ?4, ?5)",
                params![format!("idx://{source_id}"), title, source_id, size, stamp(at(changed))],
            )
            .unwrap();
        let id = self.conn.last_insert_rowid();
        self.conn
            .execute(
                "INSERT INTO document_locations(document_id, source_id, source_state, source_content_hash) \
                 VALUES (?1, ?2, 'ok', 'v1')",
                params![id, source_id],
            )
            .unwrap();
        id
    }

    fn mine(&self, name: &str, size: i64, changed: i64) -> i64 {
        self.file(&format!("{MIA}:{name}"), name, size, changed)
    }

    fn place(&self, id: i64, column: &str, value: &str) {
        self.conn
            .execute(
                &format!("UPDATE document_locations SET {column} = ?2 WHERE document_id = ?1"),
                params![id, value],
            )
            .unwrap();
    }

    fn choose(&self, settings: Settings) {
        save_settings(&self.conn, MIA, &settings).unwrap();
    }

    fn keep(&self, id: i64, name: &str, version: &str, bytes: &[u8]) -> Kept {
        let source_id = self
            .conn
            .query_row("SELECT source_id FROM documents WHERE id = ?1", [id], |r| {
                r.get(0)
            })
            .unwrap();
        let file = Incoming {
            document_id: id,
            source_id,
            name: name.into(),
            mime: String::new(),
            version: version.into(),
            ext: "txt".into(),
            exported: false,
            bytes: Box::new(std::io::Cursor::new(bytes.to_vec())),
            size: None,
            beside: (name == "both").then(|| b"beside".to_vec()),
        };
        super::keep(|| Ok(&self.conn), self.data(), file, at(0)).unwrap()
    }

    fn read(&self, id: i64) -> Option<Copy> {
        super::read(|| Ok(&self.conn), self.data(), id)
    }

    fn next(&self, hour: i64) -> Option<i64> {
        super::next(&self.conn, at(hour), false, &[])
            .unwrap()
            .map(|next| next.document_id)
    }

    fn sweep(&self, hour: i64) {
        super::sweep(&self.conn, self.data(), at(hour)).unwrap();
    }

    fn on_disk(&self) -> Vec<std::path::PathBuf> {
        let folder = self.data().join(FOLDER);
        std::fs::read_dir(folder)
            .into_iter()
            .flatten()
            .flatten()
            .flat_map(|store| std::fs::read_dir(store.path()).unwrap().flatten())
            .map(|entry| entry.path())
            .collect()
    }
}

const EVERYTHING: Settings = Settings {
    keep: Keep::Everything,
    largest_mb: 25,
    media: false,
    shared: false,
    space_mb: 100,
    gone: Gone::AMonth,
    both_changed: BothChanged::Join,
    earlier: Earlier::AMonth,
    turn: false,
};

#[test]
fn a_copy_comes_back_as_it_was_and_is_no_plain_file() {
    let store = Store::new();
    let id = store.mine("plan.txt", 10, 0);
    let text = "the plan for the summer fair ".repeat(200);
    assert_eq!(store.keep(id, "plan.txt", "v1", text.as_bytes()), Kept::Yes);
    let files = store.on_disk();
    assert_eq!(files.len(), 1);
    let raw = std::fs::read(&files[0]).unwrap();
    assert!(raw.len() < text.len() / 4, "text is packed");
    assert!(!raw.windows(6).any(|w| w == b"summer"));
    let copy = store.read(id).unwrap();
    assert_eq!(
        (copy.bytes, copy.version.as_str()),
        (text.into_bytes(), "v1")
    );
    // What doesn't get smaller is kept as it is.
    let noise: Vec<u8> = (0..5000u32).flat_map(|n| crc(n).to_le_bytes()).collect();
    store.keep(id, "plan.txt", "v2", &noise);
    assert_eq!(store.read(id).unwrap().bytes, noise);
    let packed: bool = store
        .conn
        .query_row("SELECT packed FROM file_copies", [], |r| r.get(0))
        .unwrap();
    assert!(!packed);
    assert_eq!(store.on_disk().len(), 1, "the one before is gone");
}

fn crc(n: u32) -> u32 {
    let mut crc = flate2::Crc::new();
    crc.update(&n.to_le_bytes());
    crc.sum()
}

/// One byte around the end of a piece, and more than is looked at to see whether packing pays.
#[test]
fn a_file_of_any_size_is_written_and_saved_in_pieces() {
    const PIECE: usize = crate::backup::format::DEFAULT_CHUNK_SIZE;
    let store = Store::new();
    store.choose(EVERYTHING);
    let id = store.mine("film.zip", 10, 0);
    let noise = |n: usize| -> Vec<u8> {
        let numbers = (0..).flat_map(|n| crc(n).to_le_bytes());
        numbers.take(n).collect()
    };
    let out = store.data().join("out.zip");
    let save = || super::save_as(|| Ok(&store.conn), store.data(), id, &out);
    for size in [0, 1, PIECE - 1, PIECE, PIECE + 1, 10 * PIECE + 7] {
        let whole = noise(size);
        assert_eq!(store.keep(id, "film.zip", "v1", &whole), Kept::Yes);
        assert!(store.read(id).unwrap().bytes == whole, "{size}");
        save().unwrap();
        assert!(std::fs::read(&out).unwrap() == whole, "{size}");
    }
    let text = vec![b'x'; 10 * PIECE + 7];
    store.keep(id, "film.zip", "v2", &text);
    save().unwrap();
    assert!(std::fs::read(&out).unwrap() == text);
    let here = here(&store.conn, id).unwrap().unwrap();
    assert_eq!((here.size, here.ext.as_str()), (text.len() as u64, "txt"));

    // A file with its last piece gone, or that is another's, isn't one, and what was saved stays.
    let whole = noise(3 * PIECE);
    store.keep(id, "film.zip", "v3", &whole);
    let file = store.on_disk().remove(0);
    let raw = std::fs::read(&file).unwrap();
    let last = raw.len() - 21;
    for damaged in [&raw[..last], &raw[..40], &[]] {
        std::fs::write(&file, damaged).unwrap();
        save().unwrap_err();
    }
    assert!(std::fs::read(&out).unwrap() == text);
    let left = std::fs::read_dir(store.data()).unwrap().flatten();
    assert!(!left
        .into_iter()
        .any(|e| e.file_name().to_string_lossy().ends_with(".new")));
    assert!(store.read(id).is_none());
    save().unwrap_err();
}

/// What lies beside a file isn't part of it.
#[test]
fn what_is_saved_is_the_file_alone() {
    let store = Store::new();
    let id = store.mine("both", 5, 0);
    want(&store.conn, id, &format!("{MIA}:both")).unwrap();
    store.keep(id, "both", "v1", b"words");
    let out = store.data().join("out.txt");
    super::save_as(|| Ok(&store.conn), store.data(), id, &out).unwrap();
    assert_eq!(std::fs::read(&out).unwrap(), b"words");
    assert_eq!(here(&store.conn, id).unwrap().unwrap().size, 5);
}

#[test]
fn without_a_limit_every_file_is_kept() {
    let store = Store::new();
    let space_mb = 10 * 1024 * 1024;
    store.mine("film.zip", 40 << 30, 0);
    store.choose(Settings {
        space_mb,
        ..EVERYTHING
    });
    assert_eq!(store.next(0), None);
    store.choose(Settings {
        space_mb,
        largest_mb: 0,
        ..EVERYTHING
    });
    assert!(store.next(0).is_some());
}

#[test]
fn what_the_editor_needs_comes_and_goes_with_its_file() {
    let store = Store::new();
    let id = store.mine("both", 5, 0);
    want(&store.conn, id, &format!("{MIA}:both")).unwrap();
    assert_eq!(store.keep(id, "both", "v1", b"words"), Kept::Yes);
    let copy = store.read(id).unwrap();
    assert_eq!(
        (copy.bytes.as_slice(), copy.beside.as_deref()),
        (&b"words"[..], Some(&b"beside"[..]))
    );
    assert_eq!(store.on_disk().len(), 1);
    assert_eq!(store.keep(id, "plan.txt", "v2", b"more"), Kept::Yes);
    let copy = store.read(id).unwrap();
    assert_eq!((copy.bytes.as_slice(), copy.beside), (&b"more"[..], None));
}

#[test]
fn a_copy_that_is_lost_or_damaged_is_none_and_is_fetched_again() {
    let store = Store::new();
    let id = store.mine("plan.txt", 10, 0);
    store.keep(id, "plan.txt", "v1", b"words");
    assert_eq!(store.next(1), None);
    std::fs::write(&store.on_disk()[0], b"something else").unwrap();
    assert!(store.read(id).is_none());
    assert_eq!(
        store.next(1),
        Some(id),
        "it was opened once, so it comes back"
    );
    store.sweep(1);
    assert!(store.on_disk().is_empty());
}

#[test]
fn only_what_was_opened_is_kept_at_first() {
    let store = Store::new();
    let (old, new) = (store.mine("old.pdf", 10, 1), store.mine("new.pdf", 10, 2));
    assert_eq!(store.next(3), None);
    assert!(want(&store.conn, old, &format!("{MIA}:old.pdf")).unwrap());
    assert_eq!(store.next(3), Some(old));
    store.choose(EVERYTHING);
    assert_eq!(store.next(3), Some(new), "the one changed last comes first");
    store.keep(new, "new.pdf", "v1", b"n");
    assert_eq!(store.next(3), Some(old));
    store.choose(Settings {
        keep: Keep::Nothing,
        ..EVERYTHING
    });
    assert_eq!(store.next(3), None);
    assert!(store.read(new).is_none());
    assert!(!want(&store.conn, old, &format!("{MIA}:old.pdf")).unwrap());
}

#[test]
fn a_change_at_the_source_is_fetched_once() {
    let store = Store::new();
    let id = store.mine("plan.txt", 10, 0);
    store.keep(id, "plan.txt", "v1", b"one");
    store.place(id, "source_content_hash", "v2");
    assert_eq!(store.next(1), Some(id));
    // It was changed again before the sync saw that.
    store.keep(id, "plan.txt", "v3", b"three");
    assert_eq!(store.next(1), None);
    store.place(id, "source_content_hash", "v3");
    assert_eq!(store.next(1), None);
    store.place(id, "source_content_hash", "v4");
    assert_eq!(store.next(1), Some(id));
}

#[test]
fn what_the_settings_leave_out_is_left_out_and_counted() {
    let store = Store::new();
    store.choose(EVERYTHING);
    store.mine("film.mov", 10, 1);
    store.mine("huge.pdf", 26 << 20, 2);
    let plain = store.mine("plan.pdf", 1000, 3);
    store.mine("doc", 500, 4);
    let sizes = sizes(&store.conn, MIA, &EVERYTHING, at(5)).unwrap();
    assert_eq!((sizes.media, sizes.too_large, sizes.waiting), (1, 1, 2));
    assert_eq!(
        sizes.everything,
        Count {
            files: 2,
            bytes: 1500
        }
    );
    let all = Settings {
        largest_mb: 100,
        media: true,
        ..EVERYTHING
    };
    let sizes = super::sizes(&store.conn, MIA, &all, at(5)).unwrap();
    assert_eq!((sizes.everything.files, sizes.waiting), (4, 4));
    // By what the source says it is, whatever it is called.
    let about = About {
        source_id: "gdrive:mia@example.org:x",
        name: "scan",
        mime: "image/jpeg",
        size: None,
    };
    assert_eq!(allowed(&EVERYTHING, &about), Err(Why::Media));
    let about = About {
        source_id: "gdrive:swm:root:x",
        name: "scan.pdf",
        mime: "",
        size: None,
    };
    assert_eq!(allowed(&EVERYTHING, &about), Err(Why::Shared));
    assert!(store.next(5).is_some_and(|id| id != plain));
}

#[test]
fn a_full_space_stops_it_and_more_space_goes_on() {
    let store = Store::new();
    store.choose(EVERYTHING);
    let big = store.mine("big.pdf", 20 << 20, 1);
    store
        .conn
        .execute(
            "INSERT INTO file_copies(document_id, account_id, file, version, stored) \
             VALUES (?1, ?2, 'x', 'v1', ?3)",
            params![store.mine("here.pdf", 1, 0), MIA, 90 << 20],
        )
        .unwrap();
    assert_eq!(store.next(2), None);
    let sizes = sizes(&store.conn, MIA, &EVERYTHING, at(2)).unwrap();
    assert_eq!((sizes.no_room, sizes.waiting), (1, 0));
    store.choose(Settings {
        space_mb: 200,
        ..EVERYTHING
    });
    assert_eq!(store.next(2), Some(big));
}

#[test]
fn less_space_lets_go_of_what_was_changed_longest_ago() {
    let store = Store::new();
    store.choose(EVERYTHING);
    for (name, changed) in [("a.pdf", 1), ("b.pdf", 3), ("c.pdf", 2)] {
        let id = store.mine(name, 1, changed);
        store
            .conn
            .execute(
                "INSERT INTO file_copies(document_id, account_id, file, version, stored) \
                 VALUES (?1, ?2, ?3, 'v1', ?4)",
                params![id, MIA, name, 60 << 20],
            )
            .unwrap();
    }
    store.choose(Settings {
        space_mb: 130,
        ..EVERYTHING
    });
    let left: Vec<String> = store
        .conn
        .prepare("SELECT file FROM file_copies ORDER BY file")
        .unwrap()
        .query_map([], |r| r.get(0))
        .unwrap()
        .map(|r| r.unwrap())
        .collect();
    assert_eq!(left, ["b.pdf", "c.pdf"]);
}

#[test]
fn a_file_that_failed_waits_and_one_that_was_refused_waits_for_a_change() {
    let store = Store::new();
    store.choose(EVERYTHING);
    let id = store.mine("plan.pdf", 10, 0);
    let miss = |why| missed(&store.conn, id, MIA, Some("v1"), why, at(1)).unwrap();
    miss(Why::Failed);
    assert_eq!(store.next(2), None);
    assert_eq!(store.next(8), Some(id));
    miss(Why::Refused);
    assert_eq!(store.next(800), None);
    store.place(id, "source_content_hash", "v2");
    assert_eq!(store.next(800), Some(id));
    let away = [MIA.to_string()];
    assert!(next(&store.conn, at(800), false, &away).unwrap().is_none());
}

#[test]
fn on_battery_only_what_was_opened_is_fetched() {
    let store = Store::new();
    store.choose(EVERYTHING);
    let (opened, _) = (store.mine("a.pdf", 10, 0), store.mine("b.pdf", 10, 1));
    let next = || next(&store.conn, at(2), true, &[]).unwrap();
    assert!(next().is_none());
    want(&store.conn, opened, &format!("{MIA}:a.pdf")).unwrap();
    assert_eq!(next().map(|n| n.document_id), Some(opened));
}

#[test]
fn a_copy_of_what_is_gone_stays_for_as_long_as_was_chosen() {
    let store = Store::new();
    let id = store.mine("plan.txt", 10, 0);
    store.keep(id, "plan.txt", "v1", b"words");
    store.place(id, "source_state", "unreachable");
    store.sweep(24 * 365);
    assert!(store.read(id).is_some(), "a source that is away isn't gone");
    store.place(id, "source_state", "source_missing");
    store.sweep(0);
    store.sweep(24 * 29);
    assert!(store.read(id).is_some());
    store.place(id, "source_state", "ok");
    store.sweep(24 * 30);
    store.place(id, "source_state", "source_missing");
    store.sweep(24 * 31);
    store.sweep(24 * 60);
    assert!(store.read(id).is_some(), "it was back in between");
    store.choose(Settings {
        gone: Gone::ForGood,
        ..Settings::default()
    });
    store.sweep(24 * 900);
    assert!(store.read(id).is_some());
    store.choose(Settings {
        gone: Gone::AtOnce,
        ..Settings::default()
    });
    store.sweep(24 * 900);
    assert!(store.read(id).is_none() && store.on_disk().is_empty());
}

#[test]
fn a_disconnected_account_leaves_no_copy_and_no_choice() {
    let store = Store::new();
    store.choose(EVERYTHING);
    let id = store.mine("plan.txt", 10, 0);
    store.keep(id, "plan.txt", "v1", b"words");
    drive::forget_account(&store.conn, "mia@example.org", drive::Credentials::Keep).unwrap();
    store.sweep(1);
    assert!(store.read(id).is_none() && store.on_disk().is_empty());
    assert_eq!(settings_of(&store.conn, MIA).unwrap(), Settings::default());
}

#[test]
fn a_deleted_document_takes_its_copy_along() {
    let store = Store::new();
    let id = store.mine("plan.txt", 10, 0);
    store.keep(id, "plan.txt", "v1", b"words");
    store
        .conn
        .execute("DELETE FROM documents WHERE id = ?1", [id])
        .unwrap();
    assert!(store.read(id).is_none());
    store.sweep(1);
    assert!(store.on_disk().is_empty());
    // And one that went while its file was fetched isn't kept.
    let file = Incoming {
        document_id: id,
        source_id: format!("{MIA}:plan.txt"),
        name: "plan.txt".into(),
        mime: String::new(),
        version: "v1".into(),
        ext: "txt".into(),
        exported: false,
        bytes: Box::new(&b"words"[..]),
        size: None,
        beside: None,
    };
    let kept = super::keep(|| Ok(&store.conn), store.data(), file, at(0)).unwrap();
    assert_eq!(kept, Kept::No);
    assert!(store.on_disk().is_empty());
}

#[test]
fn a_file_being_written_is_left_alone() {
    let store = Store::new();
    let id = store.mine("plan.txt", 10, 0);
    store.keep(id, "plan.txt", "v1", b"words");
    let folder = store.on_disk()[0].parent().unwrap().to_path_buf();
    std::fs::write(folder.join("0a.new"), b"half").unwrap();
    std::fs::write(folder.join("0b"), b"nobody's").unwrap();
    store.sweep(1);
    assert!(folder.join("0a.new").exists() && !folder.join("0b").exists());
    assert!(store.read(id).is_some());
    assert!(bytes(store.data()) > 0);
    clear(store.data()).unwrap();
    assert_eq!(bytes(store.data()), 0);
}

#[test]
fn odd_settings_are_refused_and_unreadable_ones_are_the_standard() {
    let store = Store::new();
    for (largest_mb, space_mb) in [(0, 1), (25, 1)] {
        let odd = Settings {
            largest_mb,
            space_mb,
            ..Settings::default()
        };
        assert!(save_settings(&store.conn, MIA, &odd).is_err());
    }
    db::set_setting(&store.conn, &settings_key(MIA), "{\"keep\":\"later\"}").unwrap();
    assert_eq!(settings_of(&store.conn, MIA).unwrap(), Settings::default());
}

const MIAS_ONEDRIVE: &str = "onedrive:mia@example.org";

impl Store {
    fn onedrive(&self) {
        self.conn
            .execute(
                "INSERT INTO connector_sources(id, provider, service, label, account_email) \
                 VALUES (?1, 'microsoft', 'onedrive', 'Mia', 'mia@example.org')",
                [MIAS_ONEDRIVE],
            )
            .unwrap();
    }
}

#[test]
fn onedrive_s_files_are_kept_by_their_own_account_s_choice() {
    let store = Store::new();
    store.onedrive();
    let id = store.file(&format!("{MIAS_ONEDRIVE}:F!1"), "plan.docx", 10, 1);
    let other = store.mine("plan.txt", 10, 0);
    store.choose(EVERYTHING);
    assert_eq!(
        store.next(0),
        Some(other),
        "Google's choice isn't OneDrive's"
    );
    save_settings(&store.conn, MIAS_ONEDRIVE, &EVERYTHING).unwrap();
    assert_eq!(store.next(0), Some(id));
    assert_eq!(store.keep(id, "plan.docx", "v1", b"words"), Kept::Yes);
    store.keep(other, "plan.txt", "v1", b"words");
    assert_eq!(store.next(0), None);
    let sizes = sizes(&store.conn, MIAS_ONEDRIVE, &EVERYTHING, at(0)).unwrap();
    assert_eq!((sizes.kept.files, sizes.everything.files), (1, 1));
    // The same address at Google keeps its copies.
    forget_account(&store.conn, MIAS_ONEDRIVE).unwrap();
    store.sweep(1);
    assert!(store.read(id).is_none() && store.read(other).is_some());
    let left = settings_of(&store.conn, MIAS_ONEDRIVE).unwrap();
    assert_eq!(left, Settings::default());
}

#[test]
fn the_copies_of_an_account_that_isn_t_connected_any_more_go() {
    let store = Store::new();
    store.onedrive();
    let id = store.file(&format!("{MIAS_ONEDRIVE}:F!1"), "plan.docx", 10, 1);
    store.keep(id, "plan.docx", "v1", b"words");
    store.sweep(1);
    assert!(store.read(id).is_some());
    store
        .conn
        .execute(
            "DELETE FROM connector_sources WHERE id = ?1",
            [MIAS_ONEDRIVE],
        )
        .unwrap();
    store.sweep(1);
    assert!(store.read(id).is_none());
}

#[test]
fn a_file_the_provider_shows_as_a_pdf_is_shown_as_that_and_saved_as_itself() {
    let store = Store::new();
    let id = store.mine("both", 10, 0);
    store.keep(id, "both", "v1", b"the slides");
    let copy = store.read(id).unwrap();
    assert_eq!(copy.bytes, b"the slides");
    assert_eq!(copy.shown(), (b"beside".to_vec(), "pdf".to_string()));
    store.keep(id, "plan.txt", "v2", b"words");
    let copy = store.read(id).unwrap();
    assert_eq!(copy.shown(), (b"words".to_vec(), "txt".to_string()));
}
