// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

//! Keys. The caller owns the one secret of this device; every link gets a key of its own, worked out
//! from it, so that neither a relay nor two different people can tell that two links end at the same
//! device.

use std::fmt;

use ring::hkdf;
use zeroize::Zeroizing;

use crate::invite::InviteError;

/// Which link this is: random, made by the device that sends the invite.
#[derive(Clone, Copy, PartialEq, Eq, Hash, serde::Serialize, serde::Deserialize)]
pub struct LinkId(pub [u8; 16]);

impl LinkId {
    pub(crate) fn random() -> Self {
        Self(random())
    }
}

impl fmt::Debug for LinkId {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        write!(
            f,
            "LinkId({})",
            data_encoding::HEXLOWER.encode(&self.0[..4])
        )
    }
}

/// The public key the other device uses on one link.
#[derive(Clone, Copy, PartialEq, Eq, Hash, serde::Serialize, serde::Deserialize)]
pub struct PeerKey(pub [u8; 32]);

impl fmt::Debug for PeerKey {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        write!(
            f,
            "PeerKey({})",
            data_encoding::HEXLOWER.encode(&self.0[..4])
        )
    }
}

impl PeerKey {
    pub(crate) fn endpoint_id(&self) -> Result<iroh::EndpointId, InviteError> {
        iroh::EndpointId::from_bytes(&self.0).map_err(|_| InviteError::Damaged)
    }
}

/// This device's secret. It comes from the caller, who keeps it in the system's own key store.
#[derive(Clone)]
pub struct DeviceKey(Zeroizing<[u8; 32]>);

impl fmt::Debug for DeviceKey {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        f.write_str("DeviceKey(…)")
    }
}

impl DeviceKey {
    pub fn from_bytes(bytes: [u8; 32]) -> Self {
        Self(Zeroizing::new(bytes))
    }

    /// A new one. The caller stores it.
    pub fn generate() -> Self {
        Self::from_bytes(random())
    }

    pub fn to_bytes(&self) -> Zeroizing<[u8; 32]> {
        self.0.clone()
    }

    /// The secret of one link.
    pub(crate) fn for_link(&self, link: LinkId) -> iroh::SecretKey {
        let out = expand(&self.0, &[b"pm-link v1 device key", &link.0]);
        iroh::SecretKey::from_bytes(&out)
    }
}

pub(crate) fn random<const N: usize>() -> [u8; N] {
    use ring::rand::SecureRandom;
    let mut out = [0u8; N];
    ring::rand::SystemRandom::new()
        .fill(&mut out)
        .expect("the system gives random bytes");
    out
}

struct Len32;
impl hkdf::KeyType for Len32 {
    fn len(&self) -> usize {
        32
    }
}

/// HKDF's second half alone: the secret is 32 random bytes already, so there is nothing for the first half
/// and its salt to even out (RFC 5869, 3.3).
fn expand(secret: &[u8; 32], info: &[&[u8]]) -> Zeroizing<[u8; 32]> {
    let mut out = Zeroizing::new([0u8; 32]);
    hkdf::Prk::new_less_safe(hkdf::HKDF_SHA256, secret)
        .expand(info, Len32)
        .and_then(|okm| okm.fill(&mut out[..]))
        .expect("32 bytes are a valid length");
    out
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_link_keeps_its_key_and_two_links_share_nothing() {
        let device = DeviceKey::from_bytes([7; 32]);
        let (a, b) = (LinkId([1; 16]), LinkId([2; 16]));
        assert_eq!(device.for_link(a).public(), device.for_link(a).public());
        assert_ne!(device.for_link(a).public(), device.for_link(b).public());
        let other = DeviceKey::from_bytes([8; 32]);
        assert_ne!(device.for_link(a).public(), other.for_link(a).public());
    }

    #[test]
    fn a_device_key_never_prints_itself() {
        assert_eq!(
            format!("{:?}", DeviceKey::from_bytes([7; 32])),
            "DeviceKey(…)"
        );
    }
}
