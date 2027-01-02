// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

use super::*;

const KEY: &str = "00112233445566778899aabbccddeeff00112233445566778899aabbccddeeff";
const PNG: &[u8] = b"\x89PNG\r\n\x1a\nthe rest of it";

struct World {
    state: AppState,
    folder: PathBuf,
    dir: tempfile::TempDir,
}

impl World {
    fn new() -> Self {
        let dir = tempfile::tempdir().unwrap();
        let state = AppState::for_tests(dir.path(), KEY);
        let (folder, _) = state.markdown_io_to_read().unwrap();
        std::fs::create_dir_all(&folder).unwrap();
        Self { state, folder, dir }
    }

    fn add(&self, bytes: &[u8]) -> String {
        match add(&self.state, bytes).unwrap() {
            Added::Kept { name } => name,
            other => panic!("{other:?}"),
        }
    }

    fn write(&self, file: &str, text: &str) {
        std::fs::write(self.folder.join(file), text).unwrap();
    }

    fn has(&self, name: &str) -> bool {
        read(&self.state, name).unwrap().is_some()
    }

    fn rows(&self) -> i64 {
        let conn = self.state.conn().unwrap();
        conn.query_row("SELECT count(*) FROM pictures", [], |r| r.get(0))
            .unwrap()
    }
}

fn day(n: i64) -> DateTime<Utc> {
    DateTime::from_timestamp(1_800_000_000, 0).unwrap() + TimeDelta::days(n)
}

#[test]
fn a_picture_is_kept_once_under_a_name_from_its_bytes() {
    let world = World::new();
    let name = world.add(PNG);
    assert!(is_name(&name) && name.ends_with(".png"), "{name}");
    assert_eq!(world.add(PNG), name);
    assert_eq!(read(&world.state, &name).unwrap().unwrap(), PNG);
    let folder = world.folder.join(ingest::PICTURES_SUBDIR);
    assert_eq!(std::fs::read_dir(folder).unwrap().count(), 1);
    assert_eq!(world.rows(), 1);
    assert_ne!(world.add(b"GIF89a another"), name);
}

#[test]
fn only_what_the_bytes_say_is_a_picture_is_one() {
    let world = World::new();
    for (bytes, kind) in [
        (&b"\xff\xd8\xff\xe0 a photo"[..], ".jpg"),
        (b"GIF87a", ".gif"),
        (b"RIFF\x01\x02\x03\x04WEBPVP8 ", ".webp"),
    ] {
        assert!(world.add(bytes).ends_with(kind));
    }
    for no in [
        &b""[..],
        b"<svg xmlns='http://www.w3.org/2000/svg'><script/></svg>",
        b"RIFF\x01\x02\x03\x04WAVE",
        b"%PDF-1.7",
    ] {
        assert_eq!(add(&world.state, no).unwrap(), Added::UnknownKind);
    }
    // By the name of a file nothing is believed.
    let fake = world.dir.path().join("secret.png");
    std::fs::write(&fake, "not for anybody").unwrap();
    let added = |path: &Path| add_file(&world.state, path.to_str().unwrap());
    assert_eq!(added(&fake).unwrap(), Added::UnknownKind);
    assert_eq!(added(world.dir.path()).unwrap(), Added::UnknownKind);
    assert!(added(Path::new("here.png")).is_err());
    std::fs::write(&fake, PNG).unwrap();
    assert!(matches!(added(&fake).unwrap(), Added::Kept { .. }));
    let large = std::fs::File::create(&fake).unwrap();
    large.set_len(MAX_BYTES + 1).unwrap();
    assert_eq!(added(&fake).unwrap(), Added::TooLarge);
}

#[test]
fn a_name_is_never_a_path() {
    let world = World::new();
    world.write("note.md", "a note");
    for no in [
        "../note.md",
        "note.md",
        "",
        "0123456789abcdef0123456789abcdef.svg",
        "0123456789ABCDEF0123456789abcdef.png",
        "../456789abcdef0123456789abcdef.png",
    ] {
        assert!(!is_name(no), "{no}");
        assert!(read(&world.state, no).unwrap().is_none());
    }
}

#[test]
fn a_picture_no_text_names_goes_after_a_month() {
    let world = World::new();
    let (used, chat, gone) = (
        world.add(PNG),
        world.add(b"GIF89a 1"),
        world.add(b"GIF89a 2"),
    );
    world.write("a.md", &format!("![a|300](pictures/{used})"));
    std::fs::create_dir_all(world.folder.join("chats")).unwrap();
    world.write("chats/b.md", &format!("pictures/{chat}"));

    assert_eq!(tidy(&world.state, day(0)).unwrap(), 0);
    assert_eq!(tidy(&world.state, day(29)).unwrap(), 0);
    assert!(world.has(&gone));
    assert_eq!(tidy(&world.state, day(31)).unwrap(), 1);
    assert!(world.has(&used) && world.has(&chat) && !world.has(&gone));
    assert_eq!(world.rows(), 2);
}

#[test]
fn one_in_a_text_that_was_typed_and_not_saved_stays() {
    use crate::document_drafts::{forget, keep, Draft, Form};
    let world = World::new();
    let name = world.add(PNG);
    let draft = Draft {
        id: "d1".into(),
        document_id: None,
        title: "Garden plan".into(),
        renamed: false,
        project: None,
        form: Form::Text,
        mark: None,
        body: format!("Beds\n\n![a|300](pictures/{name})"),
    };
    keep(&world.state.conn().unwrap(), &draft).unwrap();
    for at in [0, 31, 62] {
        assert_eq!(tidy(&world.state, day(at)).unwrap(), 0);
    }
    assert!(world.has(&name));
    forget(&world.state.conn().unwrap(), "d1").unwrap();
    tidy(&world.state, day(63)).unwrap();
    assert_eq!(tidy(&world.state, day(95)).unwrap(), 1);
}

#[test]
fn one_that_is_named_again_starts_afresh() {
    let world = World::new();
    let name = world.add(PNG);
    tidy(&world.state, day(0)).unwrap();
    // Saved in a document that the look at the texts came too early for.
    super::used(&world.state.conn().unwrap(), &format!("pictures/{name}")).unwrap();
    assert_eq!(tidy(&world.state, day(31)).unwrap(), 0);
    // Pasted again, and not saved yet.
    world.add(PNG);
    assert_eq!(tidy(&world.state, day(62)).unwrap(), 0);
    assert!(world.has(&name));
    assert_eq!(tidy(&world.state, day(93)).unwrap(), 1);
}

#[test]
fn nothing_goes_while_a_text_cant_be_read() {
    let world = World::new();
    let name = world.add(PNG);
    tidy(&world.state, day(0)).unwrap();
    // Of another key.
    std::fs::write(world.folder.join("b.md.pmenc"), sealed()).unwrap();
    assert_eq!(tidy(&world.state, day(40)).unwrap(), 0);
    assert!(world.has(&name));
}

/// The bytes of a vault file that this vault has no key for.
fn sealed() -> Vec<u8> {
    let key = crate::vault::random_array().unwrap();
    crate::vault::crypto::encrypt(b"words", &key, "another", "b.md").unwrap()
}

#[test]
fn a_text_says_what_its_pictures_show() {
    let name = "0123456789abcdef0123456789abcdef.png";
    let text = format!("See ![the map|320](pictures/{name}) and ![](pictures/{name}).");
    assert_eq!(as_words(&text), "See the map and .");
    for other in [
        "![cat](cat.png)",
        "![cat](https://example.org/pictures/a.png)",
    ] {
        assert_eq!(as_words(other), other);
    }
}

#[test]
fn pictures_go_where_the_notes_go() {
    use crate::vault::{crypto, master_from_db_key_hex, MarkdownEncryption, VaultMeta};
    const OTHER: &str = "ffeeddccbbaa99887766554433221100ffeeddccbbaa99887766554433221100";
    let world = World::new();
    let name = world.add(PNG);
    world.write("a.md", &format!("![a](pictures/{name})"));
    let mut meta = VaultMeta::new_device();
    meta.markdown.encryption = MarkdownEncryption::XChaCha20Poly1305;
    let under = |key| MarkdownCipher::from_meta(&meta, &master_from_db_key_hex(key).unwrap());
    let (plain, one, two) = (
        world.state.markdown_io_to_read().unwrap().1,
        under(KEY),
        under(OTHER),
    );
    let on_disk = || {
        let found = files(&world.folder, &name);
        std::fs::read(found.iter().find(|file| file.exists()).unwrap()).unwrap()
    };
    let conn = world.state.conn().unwrap();
    for (from, to) in [(&plain, &one), (&one, &two)] {
        assert_eq!(
            ingest::convert_vault_files(&conn, &world.folder, from, to).unwrap(),
            2
        );
        assert!(crypto::is_encrypted(&on_disk()));
        assert!(from.read_bytes(&files(&world.folder, &name)[1]).is_err());
    }
    let out = world.dir.path().join("out");
    ingest::export_plaintext(&world.folder, &two, &out, &|| Ok(())).unwrap();
    let text = std::fs::read_to_string(out.join("a.md")).unwrap();
    let address = text.trim_end_matches(')').split_once('(').unwrap().1;
    assert_eq!(std::fs::read(out.join(address)).unwrap(), PNG);
}
