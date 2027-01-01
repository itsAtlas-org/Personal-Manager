// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

//! How bytes are cut into messages. Every message begins with the version of this layout and its kind,
//! so that two devices on different versions can say so instead of misreading each other.

use bytes::Bytes;
use tokio::io::{AsyncRead, AsyncReadExt, AsyncWrite, AsyncWriteExt};

/// The protocol's version, in every message and in the name both devices agree on.
pub(crate) const VERSION: u8 = 1;

/// The largest single message. Something larger is sent in pieces by the caller, who can then go on
/// where a dropped connection left off.
pub const MAX_MESSAGE: usize = 4 * 1024 * 1024;

/// Control messages are small, and a stranger may send them before proving anything.
pub(crate) const MAX_CONTROL: usize = 16 * 1024;

/// Each has a stream of its own, so that a large file never holds up a keystroke.
#[derive(Clone, Copy, Debug, PartialEq, Eq, Hash, serde::Serialize, serde::Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum Channel {
    /// Small things that should arrive at once.
    Live,
    /// Large things that may take their time.
    Bulk,
}

impl Channel {
    pub(crate) const ALL: [Channel; 2] = [Channel::Live, Channel::Bulk];

    pub(crate) fn tag(self) -> u8 {
        match self {
            Channel::Live => 1,
            Channel::Bulk => 2,
        }
    }

    pub(crate) fn from_tag(tag: u8) -> Option<Self> {
        Self::ALL.into_iter().find(|c| c.tag() == tag)
    }

    pub(crate) fn priority(self) -> i32 {
        match self {
            Channel::Live => 10,
            Channel::Bulk => 0,
        }
    }
}

pub(crate) mod kind {
    /// The invite's proof, or the word that the two know each other, with the sender's policy.
    pub const HELLO: u8 = 1;
    /// "I have a direct path."
    pub const READY: u8 = 2;
    /// The end, and why.
    pub const GOODBYE: u8 = 3;
    /// A message of the connection test, before there is a direct path. The number stays taken.
    #[cfg(feature = "trial")]
    pub const TRIAL: u8 = 4;
    /// Says nothing. The other device's computer confirms that it came, and that is a sign of life.
    pub const KNOCK: u8 = 5;
    /// A message of the caller, on a channel's own stream.
    pub const CONTENT: u8 = 16;
}

#[derive(Debug, thiserror::Error)]
pub(crate) enum FrameError {
    #[error("the stream ended")]
    Io(#[from] std::io::Error),
    #[error("the other device speaks version {0}")]
    Version(u8),
    #[error("a message of {0} bytes is too large")]
    TooLarge(usize),
}

pub(crate) fn head(kind: u8, len: usize) -> [u8; 6] {
    let len = u32::try_from(len)
        .expect("checked against a limit")
        .to_be_bytes();
    [VERSION, kind, len[0], len[1], len[2], len[3]]
}

pub(crate) async fn write<W: AsyncWrite + Unpin>(
    w: &mut W,
    kind: u8,
    body: &[u8],
) -> Result<(), FrameError> {
    if body.len() > MAX_MESSAGE {
        return Err(FrameError::TooLarge(body.len()));
    }
    w.write_all(&head(kind, body.len())).await?;
    w.write_all(body).await?;
    Ok(())
}

pub(crate) async fn read<R: AsyncRead + Unpin>(
    r: &mut R,
    limit: usize,
) -> Result<(u8, Bytes), FrameError> {
    let mut head = [0u8; 6];
    r.read_exact(&mut head).await?;
    if head[0] != VERSION {
        return Err(FrameError::Version(head[0]));
    }
    let len = u32::from_be_bytes([head[2], head[3], head[4], head[5]]) as usize;
    if len > limit {
        return Err(FrameError::TooLarge(len));
    }
    // Grown as bytes arrive: a length alone reserves no memory.
    let mut body = Vec::with_capacity(len.min(64 * 1024));
    let got = r.take(len as u64).read_to_end(&mut body).await?;
    if got != len {
        return Err(std::io::Error::from(std::io::ErrorKind::UnexpectedEof).into());
    }
    Ok((head[1], body.into()))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[tokio::test]
    async fn a_message_comes_back_whole() {
        let mut buf = Vec::new();
        write(&mut buf, kind::CONTENT, b"hello").await.unwrap();
        write(&mut buf, kind::CONTENT, b"").await.unwrap();
        let mut r = &buf[..];
        assert_eq!(&read(&mut r, 100).await.unwrap().1[..], b"hello");
        assert_eq!(&read(&mut r, 100).await.unwrap().1[..], b"");
        assert!(matches!(read(&mut r, 100).await, Err(FrameError::Io(_))));
    }

    #[tokio::test]
    async fn a_message_too_large_another_version_or_cut_short_is_refused() {
        let mut too_large = &head(kind::HELLO, 101)[..];
        assert!(matches!(
            read(&mut too_large, 100).await,
            Err(FrameError::TooLarge(101))
        ));
        let mut newer = head(kind::HELLO, 0);
        newer[0] = VERSION + 1;
        assert!(matches!(
            read(&mut &newer[..], 100).await,
            Err(FrameError::Version(_))
        ));
        let mut short = head(kind::HELLO, 10).to_vec();
        short.extend_from_slice(b"abc");
        assert!(matches!(
            read(&mut &short[..], 100).await,
            Err(FrameError::Io(_))
        ));
    }
}
