// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

//! The keychain on a phone, with the few names of the `keyring` crate that [`crate::secrets`] uses.
//!
//! Android has no keychain with items in it, but it has a key store: a key that is made in the phone's
//! secure hardware and never leaves it. The app's side (`phone/`) keeps 32 random bytes locked with such a
//! key and hands them over once, at the start ([`start`]). Here they lock one small file for each secret,
//! in the app's own folder, which no other app can open and which Android's backup leaves out.
//!
//! One file each, written whole and then renamed, because PM on a phone is two processes: the app, and the
//! mail connection that stays when the app is gone. The second one only reads.

use std::path::{Path, PathBuf};
use std::sync::OnceLock;

use chacha20poly1305::aead::{Aead, KeyInit, Payload};
use chacha20poly1305::{XChaCha20Poly1305, XNonce};
use zeroize::Zeroizing;

const NONCE: usize = 24;

struct Store {
    dir: PathBuf,
    key: Zeroizing<[u8; 32]>,
}

static STORE: OnceLock<Store> = OnceLock::new();

#[derive(Debug, thiserror::Error)]
pub enum Error {
    #[error("there is no such entry")]
    NoEntry,
    #[error("the phone's key store hasn't been opened")]
    Closed,
    #[error("a kept secret can't be opened with this phone's key")]
    Locked,
    #[error("{0}")]
    Io(#[from] std::io::Error),
}

pub type Result<T> = std::result::Result<T, Error>;

/// Where the secrets lie, and what locks them. The first call counts.
pub fn start(dir: &Path, key: [u8; 32]) -> Result<()> {
    std::fs::create_dir_all(dir)?;
    let _ = STORE.set(Store {
        dir: dir.to_owned(),
        key: Zeroizing::new(key),
    });
    Ok(())
}

pub struct Entry {
    name: String,
}

impl Entry {
    pub fn new(service: &str, name: &str) -> Result<Self> {
        Ok(Self {
            name: format!("{service}/{name}"),
        })
    }

    pub fn get_password(&self) -> Result<String> {
        STORE.get().ok_or(Error::Closed)?.get(&self.name)
    }

    pub fn set_password(&self, value: &str) -> Result<()> {
        STORE.get().ok_or(Error::Closed)?.set(&self.name, value)
    }

    pub fn delete_credential(&self) -> Result<()> {
        STORE.get().ok_or(Error::Closed)?.delete(&self.name)
    }
}

impl Store {
    /// The file's name says nothing: an entry's own name can hold an address.
    fn path(&self, name: &str) -> PathBuf {
        let named = blake3::keyed_hash(&self.key, name.as_bytes());
        self.dir.join(named.to_hex().as_str())
    }

    fn lock(&self) -> XChaCha20Poly1305 {
        XChaCha20Poly1305::new(self.key.as_ref().into())
    }

    fn get(&self, name: &str) -> Result<String> {
        let kept = match std::fs::read(self.path(name)) {
            Ok(kept) => kept,
            Err(e) if e.kind() == std::io::ErrorKind::NotFound => return Err(Error::NoEntry),
            Err(e) => return Err(e.into()),
        };
        if kept.len() < NONCE {
            return Err(Error::Locked);
        }
        let (nonce, locked) = kept.split_at(NONCE);
        let open = self
            .lock()
            .decrypt(
                XNonce::from_slice(nonce),
                Payload {
                    msg: locked,
                    aad: name.as_bytes(),
                },
            )
            .map_err(|_| Error::Locked)?;
        String::from_utf8(open).map_err(|_| Error::Locked)
    }

    fn set(&self, name: &str, value: &str) -> Result<()> {
        use std::io::Write;
        let mut nonce = [0u8; NONCE];
        getrandom::fill(&mut nonce).map_err(|e| std::io::Error::other(e.to_string()))?;
        let locked = self
            .lock()
            .encrypt(
                XNonce::from_slice(&nonce),
                Payload {
                    msg: value.as_bytes(),
                    aad: name.as_bytes(),
                },
            )
            .map_err(|_| Error::Locked)?;
        let mut file = tempfile::NamedTempFile::new_in(&self.dir)?;
        file.write_all(&nonce)?;
        file.write_all(&locked)?;
        file.as_file().sync_all()?;
        file.persist(self.path(name)).map_err(|e| e.error)?;
        Ok(())
    }

    fn delete(&self, name: &str) -> Result<()> {
        match std::fs::remove_file(self.path(name)) {
            Err(e) if e.kind() == std::io::ErrorKind::NotFound => Err(Error::NoEntry),
            other => Ok(other?),
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn store(dir: &Path, key: u8) -> Store {
        Store {
            dir: dir.to_owned(),
            key: Zeroizing::new([key; 32]),
        }
    }

    #[test]
    fn a_secret_comes_back_and_goes_away() {
        let dir = tempfile::tempdir().unwrap();
        let s = store(dir.path(), 7);
        assert!(matches!(s.get("pm/a"), Err(Error::NoEntry)));
        s.set("pm/a", "one").unwrap();
        s.set("pm/a", "two").unwrap();
        s.set("pm/b", "").unwrap();
        assert_eq!(s.get("pm/a").unwrap(), "two");
        assert_eq!(s.get("pm/b").unwrap(), "");
        s.delete("pm/a").unwrap();
        assert!(matches!(s.get("pm/a"), Err(Error::NoEntry)));
        assert!(matches!(s.delete("pm/a"), Err(Error::NoEntry)));
        assert_eq!(s.get("pm/b").unwrap(), "");
    }

    #[test]
    fn nothing_on_disk_says_what_it_is() {
        let dir = tempfile::tempdir().unwrap();
        let s = store(dir.path(), 7);
        s.set("pm/calendar::sam@example.com", "a long password")
            .unwrap();
        for file in std::fs::read_dir(dir.path()).unwrap() {
            let file = file.unwrap();
            assert!(!file.file_name().to_string_lossy().contains("sam"));
            let raw = std::fs::read(file.path()).unwrap();
            assert!(!raw.windows(6).any(|w| w == b"a long"));
        }
    }

    #[test]
    fn another_key_or_another_name_opens_nothing() {
        let dir = tempfile::tempdir().unwrap();
        let s = store(dir.path(), 7);
        s.set("pm/a", "one").unwrap();
        assert!(store(dir.path(), 8).get("pm/a").is_err());
        // One secret's file put in the place of another's.
        std::fs::copy(s.path("pm/a"), s.path("pm/b")).unwrap();
        assert!(matches!(s.get("pm/b"), Err(Error::Locked)));
        std::fs::write(s.path("pm/a"), b"short").unwrap();
        assert!(matches!(s.get("pm/a"), Err(Error::Locked)));
    }
}
