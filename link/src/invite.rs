// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

//! The invite: what one person sends the other, once, over something they already trust. It names the
//! inviting device's key for this link, a secret only the invited device may know, where the two meet,
//! and when the invite ends. Whoever holds it first can join, so it is short-lived, works once, and both
//! devices show a number to compare afterwards ([`crate::Peer::check_number`]).

use std::{fmt, str::FromStr};

use iroh::RelayUrl;
use zeroize::Zeroizing;

use crate::key::{random, LinkId, PeerKey};

const PREFIX: &str = "PMLINK1-";
const MAX_TEXT: usize = 1024;

#[derive(Debug, Clone, Copy, PartialEq, Eq, thiserror::Error)]
pub enum InviteError {
    #[error("this isn't an invite")]
    NotAnInvite,
    #[error("the invite is damaged or was copied only in part")]
    Damaged,
}

#[derive(Clone, PartialEq, Eq)]
pub struct Invite {
    pub link: LinkId,
    pub(crate) host: PeerKey,
    pub(crate) secret: Zeroizing<[u8; 16]>,
    /// Seconds since 1970.
    pub ends: u64,
    /// Where the two meet. `None`: without a helper, by the addresses in the invite alone.
    pub relay: Option<RelayUrl>,
    /// The inviting device's own addresses. Only in an invite without a helper, since they say where
    /// it is.
    pub(crate) addrs: Vec<std::net::SocketAddr>,
}

impl fmt::Debug for Invite {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        write!(f, "Invite({:?})", self.link)
    }
}

impl Invite {
    pub(crate) fn new(
        link: LinkId,
        host: PeerKey,
        ends: u64,
        relay: Option<RelayUrl>,
        addrs: Vec<std::net::SocketAddr>,
    ) -> Self {
        Self {
            link,
            host,
            secret: Zeroizing::new(random()),
            ends,
            relay,
            addrs,
        }
    }

    /// Knows the link, not its secret: what somebody would have who saw only the relay.
    #[cfg(feature = "trial")]
    #[doc(hidden)]
    pub fn forge_secret_for_tests(&mut self) {
        self.secret = Zeroizing::new(random());
    }

    pub(crate) fn ended(&self) -> bool {
        now() > self.ends
    }
}

pub(crate) fn now() -> u64 {
    std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .map_or(0, |d| d.as_secs())
}

/// Letters and digits only, no case, so that it survives a chat app, a QR code or reading aloud.
impl fmt::Display for Invite {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        let mut out = Zeroizing::new(Vec::new());
        out.extend_from_slice(&self.link.0);
        out.extend_from_slice(&self.host.0);
        out.extend_from_slice(&self.secret[..]);
        out.extend_from_slice(&self.ends.to_be_bytes());
        let relay = self
            .relay
            .as_ref()
            .map(ToString::to_string)
            .unwrap_or_default();
        out.push(u8::try_from(relay.len()).map_err(|_| fmt::Error)?);
        out.extend_from_slice(relay.as_bytes());
        for addr in &self.addrs {
            let text = addr.to_string();
            out.push(u8::try_from(text.len()).map_err(|_| fmt::Error)?);
            out.extend_from_slice(text.as_bytes());
        }
        let sum = ring::digest::digest(&ring::digest::SHA256, &out);
        out.extend_from_slice(&sum.as_ref()[..4]);
        write!(f, "{PREFIX}{}", data_encoding::BASE32_NOPAD.encode(&out))
    }
}

impl FromStr for Invite {
    type Err = InviteError;

    fn from_str(text: &str) -> Result<Self, InviteError> {
        use InviteError::{Damaged, NotAnInvite};
        // Chat apps break long lines.
        let text: String = text.split_whitespace().collect::<String>().to_uppercase();
        if text.len() > MAX_TEXT {
            return Err(NotAnInvite);
        }
        let body = text.strip_prefix(PREFIX).ok_or(NotAnInvite)?;
        let bytes = Zeroizing::new(
            data_encoding::BASE32_NOPAD
                .decode(body.as_bytes())
                .map_err(|_| Damaged)?,
        );
        let (data, sum) = bytes.split_last_chunk::<4>().ok_or(Damaged)?;
        if ring::digest::digest(&ring::digest::SHA256, data).as_ref()[..4] != sum[..] {
            return Err(Damaged);
        }
        let (link, rest) = data.split_first_chunk::<16>().ok_or(Damaged)?;
        let (host, rest) = rest.split_first_chunk::<32>().ok_or(Damaged)?;
        let (secret, rest) = rest.split_first_chunk::<16>().ok_or(Damaged)?;
        let (ends, rest) = rest.split_first_chunk::<8>().ok_or(Damaged)?;
        let (relay, mut rest) = text_part(rest)?;
        let relay = (!relay.is_empty())
            .then(|| relay.parse().map_err(|_| Damaged))
            .transpose()?;
        let mut addrs = Vec::new();
        while !rest.is_empty() {
            let (addr, more) = text_part(rest)?;
            addrs.push(addr.parse().map_err(|_| Damaged)?);
            rest = more;
        }
        let host = PeerKey(*host);
        host.endpoint_id()?;
        Ok(Self {
            link: LinkId(*link),
            host,
            secret: Zeroizing::new(*secret),
            ends: u64::from_be_bytes(*ends),
            relay,
            addrs,
        })
    }
}

fn text_part(bytes: &[u8]) -> Result<(&str, &[u8]), InviteError> {
    let (&len, rest) = bytes.split_first().ok_or(InviteError::Damaged)?;
    let (text, rest) = rest
        .split_at_checked(len.into())
        .ok_or(InviteError::Damaged)?;
    Ok((
        std::str::from_utf8(text).map_err(|_| InviteError::Damaged)?,
        rest,
    ))
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::DeviceKey;

    fn invite(relay: bool) -> Invite {
        let link = LinkId([3; 16]);
        let host = PeerKey(
            *DeviceKey::from_bytes([1; 32])
                .for_link(link)
                .public()
                .as_bytes(),
        );
        Invite::new(
            link,
            host,
            1_800_000_000,
            relay.then(|| "https://relay.example.org".parse().unwrap()),
            vec![
                "192.0.2.7:4433".parse().unwrap(),
                "[2001:db8::1]:9".parse().unwrap(),
            ],
        )
    }

    #[test]
    fn an_invite_survives_a_chat_app() {
        for relay in [true, false] {
            let invite = invite(relay);
            let text = invite.to_string();
            let broken: String = text
                .to_lowercase()
                .as_bytes()
                .chunks(40)
                .map(|c| format!("{}\n  ", std::str::from_utf8(c).unwrap()))
                .collect();
            assert!(broken.parse::<Invite>().unwrap() == invite);
        }
    }

    #[test]
    fn half_an_invite_or_something_else_is_refused() {
        let text = invite(true).to_string();
        assert_eq!(
            text[..text.len() - 8].parse::<Invite>(),
            Err(InviteError::Damaged)
        );
        let mut swapped = text.clone().into_bytes();
        swapped[30] = if swapped[30] == b'A' { b'B' } else { b'A' };
        let swapped = String::from_utf8(swapped).unwrap();
        assert_eq!(swapped.parse::<Invite>(), Err(InviteError::Damaged));
        assert_eq!("hello".parse::<Invite>(), Err(InviteError::NotAnInvite));
        assert_eq!("".parse::<Invite>(), Err(InviteError::NotAnInvite));
    }

    #[test]
    fn an_invite_never_prints_its_secret() {
        let text = format!("{:?}", invite(true));
        assert!(text.len() < 40, "{text}");
    }
}
