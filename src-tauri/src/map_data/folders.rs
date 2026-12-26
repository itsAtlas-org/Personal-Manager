// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

//! Where an area may be kept: any folder the person chooses, except where PM keeps other things. The
//! folder itself always comes from the system's own folder window, opened by Rust
//! (`commands::choose_map_folder`), never from the page.

use std::path::{Path, PathBuf};

/// What a chosen folder may not be in, each by its real place ([`Fences::real`]).
pub struct Fences {
    /// PM's data folder.
    pub own: PathBuf,
    /// The open vault's folder.
    pub vault: PathBuf,
    /// The folders PM reads documents from.
    pub connected: Vec<PathBuf>,
}

impl Fences {
    /// Every one of them where it really is, as far as `real` can tell: any of them can be on a network that
    /// doesn't answer, and that says nothing against the folder the person chose.
    pub fn real(self, real: impl Fn(&Path) -> Option<PathBuf>) -> Self {
        let real = |fence: PathBuf| real(&fence).unwrap_or(fence);
        Self {
            own: real(self.own),
            vault: real(self.vault),
            connected: self.connected.into_iter().map(real).collect(),
        }
    }
}

#[derive(Clone, Copy, PartialEq, Eq)]
pub enum Refused {
    Own,
    Vault,
    Connected,
    NotThere,
    NotWritable,
    /// Too little room: how many bytes there should be.
    Full(u64),
    /// The same, on the disk that PM's own folder is on, where an area comes in first.
    OwnFull(u64),
    /// Too little room for an area that is whole and only has to be put there: its size.
    NoRoomToMove(u64),
}

/// Room to have beside an area, so that PM isn't what fills a disk.
const SPARE: u64 = 500 << 20;

impl Refused {
    pub fn words(self) -> String {
        let room = |need: u64| (need >> 20).to_string();
        match self {
            Self::Own => "That's inside PM's own data folder. Choose another folder, or leave it to PM to keep the area."
                .into(),
            Self::Vault => {
                "That's inside your vault, which is for your notes. Choose another folder.".into()
            }
            Self::Connected => {
                "PM reads documents from that folder, so it can't keep a map there. Choose another folder."
                    .into()
            }
            Self::NotThere => {
                "PM can't find that folder. If it's on a drive, connect the drive and try again.".into()
            }
            Self::NotWritable => "PM can't save anything in that folder. Choose another folder.".into(),
            Self::Full(need) => [
                "There isn't enough room in that folder. PM wants ",
                &room(need),
                " MB free before it downloads this area.",
            ]
            .concat(),
            Self::OwnFull(need) => [
                "There isn't enough room on the disk PM keeps its data on, where an area comes in first. PM wants ",
                &room(need),
                " MB free before it downloads this area.",
            ]
            .concat(),
            Self::NoRoomToMove(size) => [
                "There isn't enough room in that folder. This area takes up ",
                &size.div_ceil(1 << 20).to_string(),
                " MB.",
            ]
            .concat(),
        }
    }
}

/// Whether an area may be kept in `folder`. By the real places of both, so a link to the vault is the vault.
/// Looks at `folder` alone, tries to write there, and leaves nothing.
pub fn check(folder: &Path, fences: &Fences) -> Result<(), Refused> {
    let real = folder.canonicalize().map_err(|_| Refused::NotThere)?;
    if !real.is_dir() || folder.to_str().is_none() {
        return Err(Refused::NotThere);
    }
    let inside = |fence: &Path| real.starts_with(fence);
    // PM's own first: a vault nobody moved is in there too.
    if inside(&fences.own) {
        return Err(Refused::Own);
    }
    if inside(&fences.vault) {
        return Err(Refused::Vault);
    }
    if fences.connected.iter().any(|fence| inside(fence)) {
        return Err(Refused::Connected);
    }
    tempfile::Builder::new()
        .prefix(".pm-map-")
        .tempfile_in(folder)
        .map(drop)
        .map_err(|_| Refused::NotWritable)
}

/// Whether there is room for an area of about `size` bytes: twice that, since it can stand on one disk
/// twice for a moment and its size is a guess, and some to spare. A disk that doesn't say how much is free
/// isn't refused for it: one that turns out full ends the download, and what came stays.
pub fn room(
    chosen: Option<&Path>,
    own: &Path,
    size: u64,
    free: impl Fn(&Path) -> Option<u64>,
) -> Result<(), Refused> {
    let need = 2 * size + SPARE;
    let short = |folder: &Path| free(folder).is_some_and(|free| free < need);
    if short(own) {
        return Err(Refused::OwnFull(need));
    }
    match chosen {
        Some(chosen) if short(chosen) => Err(Refused::Full(need)),
        _ => Ok(()),
    }
}

/// Whether there is room in `chosen` for an area that is all here, of just that `size`. Nothing more comes, so
/// PM's own disk has no say.
pub fn room_to_move(
    chosen: &Path,
    size: u64,
    free: impl Fn(&Path) -> Option<u64>,
) -> Result<(), Refused> {
    match free(chosen) {
        Some(free) if free < size => Err(Refused::NoRoomToMove(size)),
        _ => Ok(()),
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    struct Ground {
        _dir: tempfile::TempDir,
        at: PathBuf,
        fences: Fences,
    }

    fn ground() -> Ground {
        let dir = tempfile::tempdir().unwrap();
        let at = dir.path().to_path_buf();
        for name in ["pm/vault/notes", "moved vault/notes", "papers/2026", "maps"] {
            std::fs::create_dir_all(at.join(name)).unwrap();
        }
        let fences = Fences {
            own: at.join("pm"),
            vault: at.join("moved vault"),
            connected: vec![at.join("not there"), at.join("papers")],
        }
        .real(|fence| fence.canonicalize().ok());
        Ground {
            _dir: dir,
            at,
            fences,
        }
    }

    #[test]
    fn a_folder_of_the_persons_own_is_fine_and_pms_the_vault_and_a_connected_one_arent() {
        let ground = ground();
        let said = |folder: &str| check(&ground.at.join(folder), &ground.fences).err();
        assert!(said("maps").is_none());
        assert!(said("").is_none(), "the folder that holds them all");
        assert!(
            std::fs::read_dir(ground.at.join("maps"))
                .unwrap()
                .next()
                .is_none(),
            "nothing is left of the try"
        );
        for (folder, why) in [
            ("pm", Refused::Own),
            ("pm/vault/notes", Refused::Own),
            ("moved vault", Refused::Vault),
            ("moved vault/notes", Refused::Vault),
            ("papers", Refused::Connected),
            ("papers/2026", Refused::Connected),
            ("maps/../papers", Refused::Connected),
            ("nowhere", Refused::NotThere),
        ] {
            assert!(said(folder) == Some(why), "{folder}");
        }
        std::fs::write(ground.at.join("maps/a file"), "").unwrap();
        assert!(said("maps/a file") == Some(Refused::NotThere));
    }

    #[cfg(unix)]
    #[test]
    fn a_link_into_the_vault_is_the_vault_and_a_folder_pm_cant_write_in_is_refused() {
        use std::os::unix::fs::{symlink, PermissionsExt};
        let ground = ground();
        let link = ground.at.join("maps/link");
        symlink(ground.at.join("moved vault"), &link).unwrap();
        assert!(check(&link, &ground.fences) == Err(Refused::Vault));
        let shut = ground.at.join("maps");
        std::fs::set_permissions(&shut, std::fs::Permissions::from_mode(0o500)).unwrap();
        // Root writes anywhere, and then there is nothing to see here.
        if std::fs::write(shut.join("try"), "").is_err() {
            assert!(check(&shut, &ground.fences) == Err(Refused::NotWritable));
        }
        std::fs::set_permissions(&shut, std::fs::Permissions::from_mode(0o700)).unwrap();
    }

    /// One of them is on a share that doesn't answer: it is compared as it is written down, and the folder the
    /// person chose isn't refused for it.
    #[test]
    fn a_fence_that_doesnt_answer_says_nothing_against_another_folder() {
        let ground = ground();
        let fences = Fences {
            own: ground.at.join("pm"),
            vault: ground.at.join("moved vault"),
            connected: vec![ground.at.join("papers")],
        }
        .real(|_| None);
        assert!(check(&ground.at.join("maps"), &fences).is_ok());
        let real = ground.at.canonicalize().unwrap();
        if real == ground.at {
            let papers = ground.at.join("papers/2026");
            assert!(check(&papers, &fences) == Err(Refused::Connected));
        }
    }

    #[test]
    fn there_must_be_room_for_it_twice_and_some_to_spare_on_both_disks() {
        let (own, drive) = (Path::new("own"), Path::new("drive"));
        let size = 48_000_000;
        let need = 2 * size + SPARE;
        let with = |on_own: u64, on_drive: u64| {
            move |folder: &Path| Some(if folder == own { on_own } else { on_drive })
        };
        assert!(room(None, own, size, with(need, 0)).is_ok());
        assert!(room(None, own, size, with(need - 1, 0)) == Err(Refused::OwnFull(need)));
        assert!(room(Some(drive), own, size, with(need, need)).is_ok());
        assert!(room(Some(drive), own, size, with(need, need - 1)) == Err(Refused::Full(need)));
        assert!(room(Some(drive), own, size, with(0, need)) == Err(Refused::OwnFull(need)));
        assert!(room(Some(drive), own, size, |_| None).is_ok(), "unknown");
        assert!(Refused::Full(need).words().contains("PM wants 591 MB free"));
    }

    #[test]
    fn a_whole_area_needs_room_for_its_own_size_where_it_goes_and_nowhere_else() {
        let drive = Path::new("drive");
        let size = 48_000_000;
        let with = |on_drive: u64| {
            move |folder: &Path| {
                assert!(folder == Path::new("drive"), "no other disk is asked");
                Some(on_drive)
            }
        };
        assert!(room_to_move(drive, size, with(size)).is_ok());
        assert!(room_to_move(drive, size, |_| None).is_ok(), "unknown");
        let full = room_to_move(drive, size, with(size - 1)).err();
        assert!(full == Some(Refused::NoRoomToMove(size)));
        assert!(full.unwrap().words().contains("takes up 46 MB"));
    }
}
