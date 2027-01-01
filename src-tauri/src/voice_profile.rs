// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

//! What PM keeps of the user's voice, once they have read the sentences for it ([`crate::speech::whose`]):
//! numbers that can't be played back, but that a voice could be imitated from. So (INVARIANTS.md I-48):
//!
//! - It is one file on this computer, encrypted with a key that is only in the keychain. Each learning makes a
//!   new key, and forgetting the voice deletes the key first: whatever a disk or a copy of it still holds
//!   can't be opened then. On a phone that key is locked itself, with one that never leaves the phone's secure
//!   hardware and is only of use while the phone is unlocked (`phone/hardware.rs`).
//! - It is in no backup and no export, no log and no error says anything of it, and no page, no mod, no app
//!   and no company gets it.
//! - It is read from the disk each time PM listens, and wiped from the memory after that.

use std::path::{Path, PathBuf};

use pm_voiceprint::Profile;
use zeroize::Zeroizing;

use crate::error::{Error, Result};
#[cfg(mobile)]
use crate::phone::hardware;
use crate::secret::Secret;
use crate::speech::catalogue;
use crate::vault::{crypto, write_atomic};
use crate::{secrets, wipe};

/// In the data folder.
pub const FILENAME: &str = "voice-profile";

fn path(data_dir: &Path) -> PathBuf {
    data_dir.join(FILENAME)
}

/// Whether PM has learned a voice here.
pub fn is_here(data_dir: &Path) -> bool {
    path(data_dir).exists()
}

/// The voice that was learned. An error is for the user.
pub fn load(data_dir: &Path) -> Result<Profile> {
    let unreadable = || {
        Error::Other(
            "PM can't open what it has learned of your voice. Read the sentences again in Settings, under Voice."
                .into(),
        )
    };
    let key = secrets::get_voice_profile_key()?.ok_or_else(unreadable)?;
    #[cfg(mobile)]
    let key = hardware::open(&key).ok_or_else(unreadable)?;
    let sealed = std::fs::read(path(data_dir)).map_err(|_| unreadable())?;
    open(&sealed, &key).ok_or_else(unreadable)
}

/// Keep `profile` in place of the one before.
pub fn keep(data_dir: &Path, profile: &Profile) -> Result<()> {
    let mut key = Zeroizing::new([0_u8; 32]);
    getrandom::fill(&mut *key).map_err(|e| Error::Other(format!("rng failure: {e}")))?;
    let sealed = seal(profile, &key)?;
    let kept = Zeroizing::new(hex::encode(*key));
    #[cfg(mobile)]
    let kept = hardware::lock(&kept)?;
    secrets::set_voice_profile_key(&kept)?;
    write_atomic(&path(data_dir), &sealed).map_err(|e| {
        // The one before can't be opened any more.
        let _ = forget(data_dir);
        e.into()
    })
}

/// Delete what PM knows of the voice. An error when PM can't tell that it is gone.
pub fn forget(data_dir: &Path) -> Result<()> {
    let key = secrets::clear_voice_profile_key();
    #[cfg(mobile)]
    hardware::forget();
    if !wipe::remove_retrying(&path(data_dir)) {
        return Err(Error::Other(
            "PM couldn't delete what it has learned of your voice. Try again in a moment.".into(),
        ));
    }
    key
}

/// Numbers of one model mean nothing to another one, so the model is part of what has to fit.
fn seal(profile: &Profile, key: &[u8; 32]) -> Result<Vec<u8>> {
    crypto::encrypt(
        &profile.to_bytes(),
        key,
        FILENAME,
        &catalogue::own_voice().id,
    )
}

fn open(sealed: &[u8], key: &Secret) -> Option<Profile> {
    let mut bytes = Zeroizing::new([0_u8; 32]);
    hex::decode_to_slice(key.expose(), &mut *bytes).ok()?;
    let plain = crypto::decrypt(sealed, &bytes, FILENAME, &catalogue::own_voice().id).ok()?;
    Profile::from_bytes(&Zeroizing::new(plain))
}

#[cfg(test)]
mod tests {
    use super::*;
    use pm_voiceprint::{Print, NUMBERS, SENTENCES};

    fn profile() -> Profile {
        let print = |way| {
            let mut numbers = [0.0; NUMBERS];
            numbers[0] = 1.0;
            numbers[1 + way] = 0.25;
            Print::new(numbers).unwrap()
        };
        Profile::of((0..SENTENCES).map(print).collect()).unwrap()
    }

    #[test]
    fn what_is_kept_opens_with_its_own_key_only() {
        let key = [7_u8; 32];
        let sealed = seal(&profile(), &key).unwrap();
        let plain = profile().to_bytes();
        assert!(
            !sealed
                .windows(16)
                .any(|some| plain.windows(16).any(|own| own == some)),
            "nothing of it can be read"
        );
        let with = |key: [u8; 32]| open(&sealed, &Secret::from(hex::encode(key)));
        assert_eq!(*with(key).unwrap().to_bytes(), *plain);
        assert!(with([8_u8; 32]).is_none());
        assert!(open(&sealed, &Secret::from("no key".to_owned())).is_none());
        assert!(open(&sealed[..sealed.len() - 1], &Secret::from(hex::encode(key))).is_none());
    }

    #[cfg(not(windows))]
    #[test]
    fn a_voice_is_kept_learned_anew_and_forgotten() {
        secrets::pretend_keychain();
        let home = tempfile::tempdir().unwrap();
        let home = home.path();
        assert!(!is_here(home) && load(home).is_err());
        keep(home, &profile()).unwrap();
        let first = std::fs::read(path(home)).unwrap();
        assert!(is_here(home) && load(home).is_ok());
        // With a new key each time, so an old copy of the file opens no more.
        keep(home, &profile()).unwrap();
        assert!(load(home).is_ok());
        std::fs::write(path(home), first).unwrap();
        assert!(load(home).is_err());
        forget(home).unwrap();
        assert!(!is_here(home) && secrets::get_voice_profile_key().unwrap().is_none());
        // There is nothing left to forget, which is fine.
        forget(home).unwrap();
    }
}
