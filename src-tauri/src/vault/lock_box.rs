// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

//! The locked box that holds a private vault's key while "Close PM's data" is on ([`crate::closing`]). The key
//! is in no keychain then: only PM's password or the recovery code gives it back.
//!
//! ```text
//! password ──Argon2id──┐
//!                      ├─ opens ─ the box's own key ─ opens ─ the vault's key
//! recovery code ─Argon2id─┘
//! ```
//!
//! The key in the middle stays for as long as the box does. So a new password leaves the recovery code alone,
//! and "Clean up now" can put the vault's next key into the box while PM is open, without asking for either.
//! It is random, never leaves PM's memory unlocked, and is only there while the vault is open.
//!
//! The box is part of the vault's settings ([`super::VaultMeta::lock_box`]). So it goes wherever the vault
//! goes, is written in the same moment as the settings of a new key, and counts for their seal. What is in it
//! is of no use without the password or the code. Each part is bound to the vault's id and to what it is for,
//! so that none can be put in another's place.

use base64::{engine::general_purpose::STANDARD as B64, Engine};
use chacha20poly1305::aead::{Aead, KeyInit, Payload};
use chacha20poly1305::{Key, XChaCha20Poly1305, XNonce};
use serde::{Deserialize, Serialize};
use zeroize::Zeroizing;

use super::kdf::{self, KdfParams, KEY_LEN, SALT_LEN};
use super::{random_array, KdfBlock};
use crate::error::{Error, Result};

const NONCE_LEN: usize = 24;
const BOX_VERSION: u32 = 1;

/// A key of 32 bytes that is wiped when it goes.
pub type BoxKey = Zeroizing<[u8; KEY_LEN]>;

/// What opens the box.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Opener {
    Password,
    RecoveryCode,
}

impl Opener {
    fn purpose(self) -> &'static str {
        match self {
            Self::Password => "password",
            Self::RecoveryCode => "recovery-code",
        }
    }
}

/// The box's own key, under what the password or the code becomes.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
struct Slot {
    kdf: KdfBlock,
    sealed_b64: String,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct LockBox {
    version: u32,
    password: Slot,
    recovery: Slot,
    /// The vault's key, under the box's own.
    vault_key_b64: String,
}

/// Bytes sealed under `key`: the nonce, then the rest. Good for this vault and this purpose only.
fn seal(key: &[u8; KEY_LEN], what: &[u8], vault_id: &str, purpose: &str) -> Result<String> {
    let nonce: [u8; NONCE_LEN] = random_array()?;
    let aad = aad(vault_id, purpose);
    let sealed = XChaCha20Poly1305::new(Key::from_slice(key))
        .encrypt(
            XNonce::from_slice(&nonce),
            Payload {
                msg: what,
                aad: &aad,
            },
        )
        .map_err(|_| Error::Other("PM couldn't lock the vault's key away".into()))?;
    Ok(B64.encode([nonce.as_slice(), &sealed].concat()))
}

/// What [`seal`] sealed, or `None` if this isn't the key for it, or not the vault, or not the purpose.
fn unseal(
    key: &[u8; KEY_LEN],
    sealed_b64: &str,
    vault_id: &str,
    purpose: &str,
) -> Result<Option<BoxKey>> {
    let damaged = || Error::Other("The box with this vault's key is damaged.".into());
    let bytes = B64.decode(sealed_b64).map_err(|_| damaged())?;
    let (nonce, sealed) = bytes.split_at_checked(NONCE_LEN).ok_or_else(damaged)?;
    let aad = aad(vault_id, purpose);
    let opened = XChaCha20Poly1305::new(Key::from_slice(key)).decrypt(
        XNonce::from_slice(nonce),
        Payload {
            msg: sealed,
            aad: &aad,
        },
    );
    let Ok(opened) = opened.map(Zeroizing::new) else {
        return Ok(None);
    };
    let mut out = Zeroizing::new([0u8; KEY_LEN]);
    if opened.len() != KEY_LEN {
        return Err(damaged());
    }
    out.copy_from_slice(&opened);
    Ok(Some(out))
}

fn aad(vault_id: &str, purpose: &str) -> Vec<u8> {
    format!("org.itsatlas.pm lock box v{BOX_VERSION}:{purpose}:{vault_id}").into_bytes()
}

fn slot(
    own: &[u8; KEY_LEN],
    secret: &str,
    by: Opener,
    vault_id: &str,
    params: KdfParams,
) -> Result<Slot> {
    let salt: [u8; SALT_LEN] = random_array()?;
    let key = kdf::derive_master(secret, &salt, &params)?;
    Ok(Slot {
        sealed_b64: seal(&key, own, vault_id, by.purpose())?,
        kdf: KdfBlock {
            params,
            salt_b64: B64.encode(salt),
        },
    })
}

impl LockBox {
    /// A new box around `vault_key`, and the box's own key.
    pub fn new(
        vault_id: &str,
        vault_key: &[u8; KEY_LEN],
        password: &str,
        code: &RecoveryCode,
        params: &KdfParams,
    ) -> Result<(Self, BoxKey)> {
        let own: BoxKey = Zeroizing::new(random_array()?);
        let of = |secret: &str, by| slot(&own, secret, by, vault_id, params.clone());
        let made = Self {
            version: BOX_VERSION,
            password: of(password, Opener::Password)?,
            recovery: of(&code.0, Opener::RecoveryCode)?,
            vault_key_b64: seal(&own, vault_key, vault_id, "vault-key")?,
        };
        Ok((made, own))
    }

    /// The box's own key, if `secret` is right.
    pub fn open(&self, vault_id: &str, by: Opener, secret: &str) -> Result<Option<BoxKey>> {
        if self.version != BOX_VERSION {
            return Err(Error::Other(
                "This vault was locked by a newer PM. Update PM to open it.".into(),
            ));
        }
        let (slot, secret) = match by {
            Opener::Password => (&self.password, Zeroizing::new(secret.to_owned())),
            Opener::RecoveryCode => match RecoveryCode::typed(secret) {
                Some(code) => (&self.recovery, code.0),
                None => return Ok(None),
            },
        };
        let salt = B64
            .decode(&slot.kdf.salt_b64)
            .map_err(|_| Error::Other("The box with this vault's key is damaged.".into()))?;
        let key = kdf::derive_master(&secret, &salt, &slot.kdf.params)?;
        unseal(&key, &slot.sealed_b64, vault_id, by.purpose())
    }

    /// The vault's key, with the box's own.
    pub fn vault_key(&self, vault_id: &str, own: &[u8; KEY_LEN]) -> Result<BoxKey> {
        unseal(own, &self.vault_key_b64, vault_id, "vault-key")?
            .ok_or_else(|| Error::Other("The box with this vault's key is damaged.".into()))
    }

    /// The same box with the vault's next key in it.
    pub fn with_vault_key(
        &self,
        vault_id: &str,
        own: &[u8; KEY_LEN],
        vault_key: &[u8; KEY_LEN],
    ) -> Result<Self> {
        // Only for who has the box's own key, or nobody could open it afterwards.
        self.vault_key(vault_id, own)?;
        let mut next = self.clone();
        next.vault_key_b64 = seal(own, vault_key, vault_id, "vault-key")?;
        Ok(next)
    }

    /// The same box that another password opens, and the old one doesn't.
    pub fn with_password(
        &self,
        vault_id: &str,
        own: &[u8; KEY_LEN],
        password: &str,
        params: &KdfParams,
    ) -> Result<Self> {
        self.vault_key(vault_id, own)?;
        let mut next = self.clone();
        next.password = slot(own, password, Opener::Password, vault_id, params.clone())?;
        Ok(next)
    }

    /// The same box that another recovery code opens, and the old one doesn't.
    pub fn with_recovery_code(
        &self,
        vault_id: &str,
        own: &[u8; KEY_LEN],
        code: &RecoveryCode,
        params: &KdfParams,
    ) -> Result<Self> {
        self.vault_key(vault_id, own)?;
        let mut next = self.clone();
        next.recovery = slot(own, &code.0, Opener::RecoveryCode, vault_id, params.clone())?;
        Ok(next)
    }
}

/// 25 letters and digits that nobody can guess: 125 random bits. Shown once, in groups of five.
///
/// Without I, L, O and U, which are mistaken for others when they are written down by hand. Typed in as 1, 1
/// and 0 they count, and so do small letters, spaces and lines in between.
#[derive(Clone)]
pub struct RecoveryCode(Zeroizing<String>);

const LETTERS: &[u8; 32] = b"0123456789ABCDEFGHJKMNPQRSTVWXYZ";
const CODE_LEN: usize = 25;
const GROUP: usize = 5;

impl RecoveryCode {
    pub fn random() -> Result<Self> {
        let bytes: Zeroizing<[u8; CODE_LEN]> = Zeroizing::new(random_array()?);
        // 256 is a multiple of 32, so each letter is as likely as the next.
        let code = bytes
            .iter()
            .map(|b| char::from(LETTERS[usize::from(b % 32)]));
        Ok(Self(Zeroizing::new(code.collect())))
    }

    /// What somebody typed, if it can be a code at all.
    pub fn typed(text: &str) -> Option<Self> {
        let mut code = Zeroizing::new(String::with_capacity(CODE_LEN));
        for c in text.chars().filter(|c| !c.is_whitespace() && *c != '-') {
            let c = match c.to_ascii_uppercase() {
                'I' | 'L' => '1',
                'O' => '0',
                c => c,
            };
            let known = u8::try_from(c).is_ok_and(|c| LETTERS.contains(&c));
            if !known || code.len() == CODE_LEN {
                return None;
            }
            code.push(c);
        }
        (code.len() == CODE_LEN).then_some(Self(code))
    }

    /// As it is shown.
    pub fn groups(&self) -> Vec<String> {
        (0..CODE_LEN)
            .step_by(GROUP)
            .map(|at| self.0[at..at + GROUP].to_owned())
            .collect()
    }
}

#[cfg(test)]
pub(crate) fn cheap_params() -> KdfParams {
    KdfParams {
        algorithm: "argon2id".into(),
        version: 0x13,
        m_cost_kib: 64,
        t_cost: 1,
        p_cost: 1,
        key_len: KEY_LEN as u32,
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    const ID: &str = "vault-1";
    const KEY: [u8; KEY_LEN] = [7; KEY_LEN];

    fn made() -> (LockBox, BoxKey, RecoveryCode) {
        let code = RecoveryCode::random().unwrap();
        let (made, own) =
            LockBox::new(ID, &KEY, "four blue pelicans", &code, &cheap_params()).unwrap();
        (made, own, code)
    }

    fn key_by(the: &LockBox, by: Opener, secret: &str) -> Option<[u8; KEY_LEN]> {
        let own = the.open(ID, by, secret).unwrap()?;
        Some(*the.vault_key(ID, &own).unwrap())
    }

    #[test]
    fn the_password_and_the_code_open_it_and_nothing_else_does() {
        let (made, _, code) = made();
        let shown = code.groups().join("-");
        assert_eq!(
            key_by(&made, Opener::Password, "four blue pelicans"),
            Some(KEY)
        );
        assert_eq!(key_by(&made, Opener::RecoveryCode, &shown), Some(KEY));
        for wrong in ["four blue pelican", "four blue pelicans ", "", &shown] {
            assert_eq!(key_by(&made, Opener::Password, wrong), None, "{wrong}");
        }
        let other = RecoveryCode::random().unwrap().groups().join("-");
        for wrong in ["four blue pelicans", "", &other, &shown[1..]] {
            assert_eq!(key_by(&made, Opener::RecoveryCode, wrong), None, "{wrong}");
        }
    }

    #[test]
    fn nothing_of_it_can_be_used_elsewhere() {
        let (made, own, _) = made();
        // In another vault.
        assert!(made
            .open("vault-2", Opener::Password, "four blue pelicans")
            .unwrap()
            .is_none());
        assert!(made.vault_key("vault-2", &own).is_err());
        // One part in another's place.
        let mut swapped = made.clone();
        swapped.password = made.recovery.clone();
        swapped.recovery = made.password.clone();
        assert_eq!(
            key_by(&swapped, Opener::Password, "four blue pelicans"),
            None
        );
        // Changed by a single letter.
        let mut changed = made.clone();
        let mut bytes = B64.decode(&made.vault_key_b64).unwrap();
        bytes[NONCE_LEN] ^= 1;
        changed.vault_key_b64 = B64.encode(bytes);
        assert!(changed.vault_key(ID, &own).is_err());
        changed.vault_key_b64 = "fish".into();
        assert!(changed.vault_key(ID, &own).is_err());
    }

    #[test]
    fn what_is_stored_tells_nothing() {
        let (made, own, code) = made();
        let json = serde_json::to_string(&made).unwrap();
        for secret in [
            "pelican",
            &code.0,
            &code.groups()[0],
            &B64.encode(KEY),
            &B64.encode(*own),
        ] {
            assert!(!json.contains(secret), "{secret}");
        }
        assert_eq!(serde_json::from_str::<LockBox>(&json).unwrap(), made);
        // And no two are alike, for the same password and key.
        let (again, _) =
            LockBox::new(ID, &KEY, "four blue pelicans", &code, &cheap_params()).unwrap();
        assert_ne!(again.password, made.password);
        assert_ne!(again.vault_key_b64, made.vault_key_b64);
    }

    #[test]
    fn a_new_key_password_or_code_changes_only_that() {
        let (made, own, code) = made();
        let shown = code.groups().join(" ");
        let next = made.with_vault_key(ID, &own, &[9; KEY_LEN]).unwrap();
        assert_eq!(
            key_by(&next, Opener::Password, "four blue pelicans"),
            Some([9; KEY_LEN])
        );
        assert_eq!(
            key_by(&next, Opener::RecoveryCode, &shown),
            Some([9; KEY_LEN])
        );

        let next = made
            .with_password(ID, &own, "six red herons", &cheap_params())
            .unwrap();
        assert_eq!(key_by(&next, Opener::Password, "four blue pelicans"), None);
        assert_eq!(key_by(&next, Opener::Password, "six red herons"), Some(KEY));
        assert_eq!(key_by(&next, Opener::RecoveryCode, &shown), Some(KEY));

        let new = RecoveryCode::random().unwrap();
        let next = made
            .with_recovery_code(ID, &own, &new, &cheap_params())
            .unwrap();
        assert_eq!(
            key_by(&next, Opener::Password, "four blue pelicans"),
            Some(KEY)
        );
        assert_eq!(key_by(&next, Opener::RecoveryCode, &shown), None);
        assert_eq!(
            key_by(&next, Opener::RecoveryCode, &new.groups().concat()),
            Some(KEY)
        );

        // Who doesn't have the box's own key can't make one that nobody can open.
        let not_it = [1; KEY_LEN];
        assert!(made.with_vault_key(ID, &not_it, &KEY).is_err());
        assert!(made
            .with_password(ID, &not_it, "six red herons", &cheap_params())
            .is_err());
        assert!(made
            .with_recovery_code(ID, &not_it, &new, &cheap_params())
            .is_err());
    }

    #[test]
    fn a_code_is_read_the_way_people_write() {
        let code = RecoveryCode(Zeroizing::new("0123456789ABCDEFGHJKMNPQR".into()));
        assert_eq!(code.groups(), ["01234", "56789", "ABCDE", "FGHJK", "MNPQR"]);
        for written in [
            "01234-56789-ABCDE-FGHJK-MNPQR",
            " oi234 56789 abcde fghjk mnpqr\n",
            "Ol23456789abcdefghjkmnpqr",
        ] {
            let typed = RecoveryCode::typed(written).unwrap();
            assert_eq!(typed.0, code.0, "{written}");
        }
        for not_one in [
            "",
            "01234-56789-ABCDE-FGHJK-MNPQ",
            "01234-56789-ABCDE-FGHJK-MNPQRS",
            "01234-56789-ABCDE-FGHJK-MNPQU",
            "01234-56789-ABCDE-FGHJK-MNPQé",
        ] {
            assert!(RecoveryCode::typed(not_one).is_none(), "{not_one}");
        }
        let one = RecoveryCode::random().unwrap();
        assert!(one.0.bytes().all(|c| LETTERS.contains(&c)) && one.0.len() == CODE_LEN);
        assert_ne!(one.0, RecoveryCode::random().unwrap().0);
    }
}
