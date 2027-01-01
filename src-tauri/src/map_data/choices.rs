// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

//! What the person chose about the map, in a small file of this computer's own: whether PM may stream it,
//! how near while people are shown on it, which areas they downloaded, and the folder for the next ones.
//!
//! `data_dir/map.json`, not the store: a restored backup, a shared vault or a copied database must never
//! switch streaming on where nobody chose it, and an area is a file on this computer. A file that is
//! missing, can't be read or isn't what PM writes is the switch being off and no areas. What a later PM wrote
//! beside what this one knows is passed over, and an area that isn't sound is left out alone.
//!
//! **A list that couldn't be read isn't lost.** The areas on it are files somewhere, some of them on the
//! person's own drives. So the file is put aside before another is written in its place ([`put_aside`]), and
//! for as long as one is ([`is_one_aside`]), in this run or a later one, nothing is taken for an area nobody
//! knows, and the person is told (`shelf`).

use std::fs::File;
use std::io::{self, Read};
use std::path::{Path, PathBuf};

use serde::{Deserialize, Serialize};
use serde_json::Value;

use super::areas::Area;
use crate::mods::mcp::device::write_private;

pub const FILE: &str = "map.json";
/// The same file, set aside: the switch in it is off, whatever it says. Only where the disk was too full
/// to write that.
const SET_ASIDE: &str = "map-off.json";
/// One PM couldn't read, put aside: this, a number and `.json`. Never read again by PM.
const UNREAD: &str = "map-unread-";
const VERSION: u32 = 1;
/// Far more than PM writes; a bigger file isn't PM's.
const MAX_BYTES: u64 = 4 << 20;

/// What they chose for the map as a whole. Both switches are off, and the folder is PM's own, until the person
/// says otherwise. No `Debug`: a folder's name can say something of whoever chose it.
#[derive(Clone, Default)]
pub struct Switches {
    /// PM may fetch the map as it is looked at.
    pub streaming: bool,
    /// ... and as near as streets while people are shown on it. Off is "town level only".
    pub streets: bool,
    /// Where areas are kept from now on, or `None` for PM's own folder.
    pub folder: Option<String>,
}

/// No `Debug`: the areas are places somebody looked at.
#[derive(Clone, Default)]
pub struct Choices {
    pub switches: Switches,
    pub areas: Vec<Area>,
    /// There is a file, and it, or an area in it, couldn't be read: [`put_aside`] goes before a write.
    pub unread: bool,
}

#[derive(Serialize, Deserialize)]
struct Record<A> {
    v: u32,
    streaming: bool,
    #[serde(default)]
    streets: bool,
    #[serde(default)]
    folder: Value,
    #[serde(default = "Vec::new")]
    areas: Vec<A>,
}

fn read_file(path: &Path) -> Option<Choices> {
    let mut bytes = Vec::new();
    let read = File::open(path)
        .and_then(|file| file.take(MAX_BYTES + 1).read_to_end(&mut bytes))
        .is_ok_and(|n| n as u64 <= MAX_BYTES);
    let record = Some(())
        .filter(|()| read)
        .and_then(|()| serde_json::from_slice::<Record<Value>>(&bytes).ok())
        .filter(|record| record.v == VERSION)?;
    let listed = record.areas.len();
    let areas: Vec<_> = record
        .areas
        .into_iter()
        .filter_map(|area| serde_json::from_value::<Area>(area).ok())
        .filter(Area::is_sound)
        .collect();
    let folder = record.folder.as_str().map(ToOwned::to_owned);
    Some(Choices {
        switches: Switches {
            streaming: record.streaming,
            streets: record.streets,
            // One that isn't a place on this computer is as good as none chosen.
            folder: folder.filter(|folder| Path::new(folder).is_absolute()),
        },
        unread: areas.len() < listed,
        areas,
    })
}

pub fn read(dir: &Path) -> Choices {
    let there = |name: &str| {
        let file = dir.join(name);
        // A file that can't even be looked for isn't known to be missing.
        let missing = file.try_exists().is_ok_and(|there| !there);
        (!missing).then(|| {
            read_file(&file).unwrap_or(Choices {
                unread: true,
                ..Choices::default()
            })
        })
    };
    there(FILE).unwrap_or_else(|| {
        let mut aside = there(SET_ASIDE).unwrap_or_default();
        aside.switches.streaming = false;
        aside
    })
}

/// Give what couldn't be read ([`Choices::unread`]) another name as well, where no write goes. It keeps its
/// own until a write takes that, so the areas that could be read are on a list whatever becomes of the write.
pub fn put_aside(dir: &Path) -> io::Result<()> {
    for name in [FILE, SET_ASIDE] {
        let file = dir.join(name);
        if file.try_exists()? {
            let aside = free_name(dir)?;
            // A second name needs no room on the disk. Not every disk has them.
            std::fs::hard_link(&file, &aside)
                .or_else(|_| std::fs::copy(&file, &aside).map(drop))
                .inspect_err(|_| drop(remove(&aside)))?;
        }
    }
    Ok(())
}

/// Whether there is a list that was put aside.
pub fn is_one_aside(dir: &Path) -> bool {
    all_aside(dir).next().is_some()
}

fn all_aside(dir: &Path) -> impl Iterator<Item = PathBuf> {
    let there = std::fs::read_dir(dir).into_iter().flatten().flatten();
    there
        .filter(|entry| entry.file_name().to_str().is_some_and(is_put_aside))
        .map(|entry| entry.path())
}

fn free_name(dir: &Path) -> io::Result<PathBuf> {
    for n in 1..1_000 {
        let path = dir.join([UNREAD, &n.to_string(), ".json"].concat());
        if !path.try_exists()? {
            return Ok(path);
        }
    }
    Err(io::ErrorKind::AlreadyExists.into())
}

#[cfg(test)]
thread_local! {
    /// What a test does while this thread writes the file.
    pub static MEANWHILE: std::cell::RefCell<Option<Box<dyn Fn()>>> = const { std::cell::RefCell::new(None) };
}

pub fn write(dir: &Path, switches: Switches, areas: &[Area]) -> io::Result<()> {
    #[cfg(test)]
    MEANWHILE.with_borrow(|meanwhile| meanwhile.iter().for_each(|work| work()));
    let Switches {
        streaming,
        streets,
        folder,
    } = switches;
    let record = Record {
        v: VERSION,
        streaming,
        streets,
        folder: folder.into(),
        areas: areas.to_vec(),
    };
    let text = serde_json::to_vec(&record).map_err(io::Error::other)?;
    write_private(&dir.join(FILE), &text)?;
    // The new one goes before it either way.
    let _ = remove(&dir.join(SET_ASIDE));
    Ok(())
}

/// Write down that the switch is off. On a disk too full to write that, the file that says it is on goes
/// instead, which comes to the same; or is set aside, when it says which areas there are as well.
pub fn turn_off(dir: &Path, switches: Switches, areas: &[Area]) -> io::Result<()> {
    let off = Switches {
        streaming: false,
        ..switches
    };
    off_by(dir, areas, |dir| write(dir, off, areas))
}

fn off_by(
    dir: &Path,
    areas: &[Area],
    write: impl FnOnce(&Path) -> io::Result<()>,
) -> io::Result<()> {
    write(dir).or_else(|e| match dir.join(FILE) {
        // Off without one, unless the areas are on no list then.
        file if !file.exists() => {
            let listed = areas.is_empty() || dir.join(SET_ASIDE).exists();
            listed.then_some(()).ok_or(e)
        }
        file if !areas.is_empty() => std::fs::rename(file, dir.join(SET_ASIDE)).map_err(|_| e),
        file => remove(&file),
    })
}

/// Delete the file, which is the switch being off and no areas, and the ones put aside: they say where
/// somebody looked too. Whoever does this tells the person when there was one of those (`shelf::Left`).
pub fn forget(dir: &Path) -> io::Result<()> {
    let gone = remove(&dir.join(FILE)).and(remove(&dir.join(SET_ASIDE)));
    all_aside(dir).fold(gone, |gone, aside| gone.and(remove(&aside)))
}

fn is_put_aside(name: &str) -> bool {
    name.strip_prefix(UNREAD)
        .and_then(|rest| rest.strip_suffix(".json"))
        .is_some_and(|n| !n.is_empty() && n.bytes().all(|b| b.is_ascii_digit()))
}

fn remove(path: &Path) -> io::Result<()> {
    match std::fs::remove_file(path) {
        Err(e) if e.kind() != io::ErrorKind::NotFound => Err(e),
        _ => Ok(()),
    }
}

#[cfg(test)]
mod tests {
    use super::super::testing::an_area;
    use super::*;

    /// Streaming alone, for the tests that are about nothing else.
    impl From<bool> for Switches {
        fn from(streaming: bool) -> Self {
            Self {
                streaming,
                ..Self::default()
            }
        }
    }

    /// Anything but a file that says so is town level only, one that turns streaming off included.
    #[test]
    fn streets_beside_people_are_on_only_where_the_file_says_so() {
        let dir = tempfile::tempdir().unwrap();
        assert!(!read(dir.path()).switches.streets, "no file");
        let both = Switches {
            streets: true,
            ..true.into()
        };
        write(dir.path(), both.clone(), &[]).unwrap();
        assert!(read(dir.path()).switches.streets && read(dir.path()).switches.streaming);
        turn_off(dir.path(), both, &[]).unwrap();
        assert!(read(dir.path()).switches.streets && !read(dir.path()).switches.streaming);
        for text in [
            r#"{"v":1,"streaming":true}"#,
            r#"{"v":1,"streaming":true,"streets":"yes"}"#,
            r#"{"v":2,"streaming":true,"streets":true}"#,
        ] {
            std::fs::write(dir.path().join(FILE), text).unwrap();
            assert!(!read(dir.path()).switches.streets, "{text}");
        }
    }

    #[test]
    fn the_folder_for_the_next_areas_reads_back_and_is_pms_own_for_anything_else() {
        let dir = tempfile::tempdir().unwrap();
        let folder = dir.path().to_str().map(ToOwned::to_owned);
        let chosen = Switches {
            folder: folder.clone(),
            ..true.into()
        };
        write(dir.path(), chosen.clone(), &[]).unwrap();
        assert!(read(dir.path()).switches.folder == folder);
        turn_off(dir.path(), chosen, &[]).unwrap();
        assert!(
            read(dir.path()).switches.folder == folder,
            "streaming has no say in it"
        );
        for other in ["7", "null", r#""maps""#, r#""""#] {
            let text = [r#"{"v":1,"streaming":true,"folder":"#, other, "}"].concat();
            std::fs::write(dir.path().join(FILE), text).unwrap();
            let read = read(dir.path());
            assert!(read.switches.folder.is_none(), "{other}");
            assert!(read.switches.streaming && !read.unread, "{other}");
        }
    }

    #[test]
    fn a_choice_reads_back_and_anything_else_is_off() {
        let dir = tempfile::tempdir().unwrap();
        assert!(!read(dir.path()).switches.streaming, "no file");
        write(dir.path(), true.into(), &[]).unwrap();
        assert!(read(dir.path()).switches.streaming);
        for text in [
            "",
            "{}",
            "true",
            r#"{"v":2,"streaming":true}"#,
            r#"{"v":1,"streaming":"yes"}"#,
        ] {
            std::fs::write(dir.path().join(FILE), text).unwrap();
            let read = read(dir.path());
            assert!(!read.switches.streaming && read.unread, "{text}");
        }
        let mut long = br#"{"v":1,"streaming":true}"#.to_vec();
        long.resize(MAX_BYTES as usize + 1, b' ');
        std::fs::write(dir.path().join(FILE), &long).unwrap();
        assert!(!read(dir.path()).switches.streaming, "too big");
        long.truncate(MAX_BYTES as usize);
        std::fs::write(dir.path().join(FILE), &long).unwrap();
        assert!(
            read(dir.path()).switches.streaming,
            "the spaces alone don't refuse it"
        );
    }

    #[test]
    fn the_areas_read_back_and_one_that_isnt_sound_is_left_out_alone() {
        let dir = tempfile::tempdir().unwrap();
        let elsewhere = dir.path().to_str().unwrap();
        let areas = [an_area('b', Some(elsewhere)), an_area('a', None)];
        write(dir.path(), true.into(), &areas).unwrap();
        let all = read(dir.path());
        assert!(all.areas == areas && !all.unread);
        write(dir.path(), false.into(), &[an_area('b', Some("a drive"))]).unwrap();
        let nowhere = read(dir.path());
        assert!(
            nowhere.areas.is_empty() && nowhere.unread,
            "a folder of nowhere"
        );
        write(dir.path(), true.into(), &areas).unwrap();
        let good = std::fs::read_to_string(dir.path().join(FILE)).unwrap();
        let id = "a".repeat(32);
        for (is, was) in [
            // An id is a file's name, so it can't lead anywhere else.
            ("../../../../../../../../../../../ab", id.as_str()),
            (r#""maxZoom":15"#, r#""maxZoom":14"#),
            (r#""end":"soon""#, r#""end":"ready""#),
            (
                r#""bounds":[0,0]"#,
                r#""bounds":[-12.03,47.98,-11.97,48.02]"#,
            ),
        ] {
            // The second one only.
            let at = good.rfind(was).unwrap();
            let bad = [&good[..at], is, &good[at + was.len()..]].concat();
            std::fs::write(dir.path().join(FILE), bad).unwrap();
            let read = read(dir.path());
            assert!(read.areas == areas[..1] && read.unread, "{is}");
            assert!(read.switches.streaming, "{is}");
        }
    }

    /// Back to this PM from a later one: what that one added isn't known here, and the areas are.
    #[test]
    fn a_later_pms_file_is_read_for_what_is_known_of_it() {
        let dir = tempfile::tempdir().unwrap();
        let areas = [an_area('a', None)];
        write(dir.path(), true.into(), &areas).unwrap();
        let later = std::fs::read_to_string(dir.path().join(FILE))
            .unwrap()
            .replace(r#""v":1"#, r#""v":1,"later":[1]"#)
            .replace(r#""end":"ready""#, r#""end":"ready","later":{}"#);
        assert_eq!(later.matches("later").count(), 2);
        std::fs::write(dir.path().join(FILE), later).unwrap();
        let read = read(dir.path());
        assert!(read.areas == areas && read.switches.streaming && !read.unread);
    }

    #[test]
    fn what_couldnt_be_read_is_put_aside_each_under_its_own_name_and_goes_with_the_rest() {
        let dir = tempfile::tempdir().unwrap();
        let there = |name: &str| std::fs::read_to_string(dir.path().join(name)).unwrap();
        for text in ["first", "second"] {
            std::fs::write(dir.path().join(FILE), text).unwrap();
            assert!(read(dir.path()).unread);
            put_aside(dir.path()).unwrap();
            assert_eq!(there(FILE), text, "until a write takes its place");
            write(dir.path(), true.into(), &[]).unwrap();
            assert!(!read(dir.path()).unread);
            assert!(is_one_aside(dir.path()));
        }
        std::fs::remove_file(dir.path().join(FILE)).unwrap();
        assert_eq!(there("map-unread-1.json"), "first");
        assert_eq!(there("map-unread-2.json"), "second");
        // The other name the file can go by.
        std::fs::write(dir.path().join(SET_ASIDE), "third").unwrap();
        assert!(read(dir.path()).unread);
        put_aside(dir.path()).unwrap();
        assert_eq!(there("map-unread-3.json"), "third");
        std::fs::write(dir.path().join("map-unread-mine.json"), "").unwrap();
        forget(dir.path()).unwrap();
        let left: Vec<_> = std::fs::read_dir(dir.path())
            .unwrap()
            .map(|entry| entry.unwrap().file_name())
            .collect();
        assert_eq!(left, ["map-unread-mine.json"]);
        assert!(!is_one_aside(dir.path()), "that one isn't PM's");
    }

    /// The list says of one area what PM can't read, and the disk has no room for the new one.
    #[test]
    fn a_write_that_fails_after_a_put_aside_costs_no_area() {
        let dir = tempfile::tempdir().unwrap();
        let areas = [an_area('a', None)];
        write(
            dir.path(),
            true.into(),
            &[an_area('b', Some("a drive")), areas[0].clone()],
        )
        .unwrap();
        assert!(read(dir.path()).unread && read(dir.path()).areas == areas);
        put_aside(dir.path()).unwrap();
        let full = |_: &Path| Err(io::Error::from(io::ErrorKind::StorageFull));
        assert!(read(dir.path()).areas == areas, "still on the list");
        off_by(dir.path(), &areas, full).unwrap();
        assert!(!read(dir.path()).switches.streaming && read(dir.path()).areas == areas);
        // With no list at all there is nothing to call a success.
        for name in [FILE, SET_ASIDE] {
            remove(&dir.path().join(name)).unwrap();
        }
        assert!(off_by(dir.path(), &areas, full).is_err());
        assert!(off_by(dir.path(), &[], full).is_ok());
    }

    #[test]
    fn an_off_that_cant_be_written_is_the_file_gone_and_only_fails_when_it_stays() {
        let dir = tempfile::tempdir().unwrap();
        let full = |_: &Path| Err(io::Error::from(io::ErrorKind::StorageFull));
        write(dir.path(), true.into(), &[]).unwrap();
        off_by(dir.path(), &[], full).unwrap();
        assert!(!dir.path().join(FILE).exists());
        assert!(!read(dir.path()).switches.streaming);
        off_by(dir.path(), &[], full).unwrap();
        write(dir.path(), true.into(), &[]).unwrap();
        turn_off(dir.path(), true.into(), &[]).unwrap();
        assert!(dir.path().join(FILE).exists(), "written where it can be");
        assert!(!read(dir.path()).switches.streaming);
        // Something no file can be written over, and that isn't deleted as one.
        std::fs::remove_file(dir.path().join(FILE)).unwrap();
        std::fs::create_dir(dir.path().join(FILE)).unwrap();
        assert!(turn_off(dir.path(), true.into(), &[]).is_err());
    }

    /// The disk is likeliest to be full while areas are being downloaded, and turning streaming off then
    /// mustn't lose track of them.
    #[test]
    fn an_off_on_a_full_disk_keeps_the_areas() {
        let dir = tempfile::tempdir().unwrap();
        let full = |_: &Path| Err(io::Error::from(io::ErrorKind::StorageFull));
        let areas = [an_area('a', None)];
        write(dir.path(), true.into(), &areas).unwrap();
        for _ in 0..2 {
            off_by(dir.path(), &areas, full).unwrap();
            assert!(!read(dir.path()).switches.streaming);
            assert!(read(dir.path()).areas == areas);
        }
        // Room again: the one file, and nothing aside to come back later.
        write(dir.path(), true.into(), &[]).unwrap();
        assert!(read(dir.path()).switches.streaming && read(dir.path()).areas.is_empty());
        off_by(dir.path(), &areas, full).unwrap();
        forget(dir.path()).unwrap();
        assert!(std::fs::read_dir(dir.path()).unwrap().next().is_none());
    }

    #[cfg(unix)]
    #[test]
    fn only_this_user_can_read_the_file() {
        use std::os::unix::fs::PermissionsExt;
        let dir = tempfile::tempdir().unwrap();
        write(dir.path(), true.into(), &[]).unwrap();
        let mode = std::fs::metadata(dir.path().join(FILE)).unwrap();
        assert_eq!(mode.permissions().mode() & 0o777, 0o600);
    }
}
