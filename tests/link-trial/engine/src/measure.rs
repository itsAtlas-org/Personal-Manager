// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

//! The same measurements for every way: how long a small message takes there and back, and how much gets
//! through in each direction.

use std::time::{Duration, Instant};

use anyhow::{bail, Context, Result};
use bytes::Bytes;
use pm_link::Channel;
use serde::Serialize;
use tokio::{sync::mpsc, time::timeout};

const PINGS: u32 = 60;
const PING_GAP: Duration = Duration::from_millis(25);
const FLOOD: Duration = Duration::from_secs(5);
/// So that a fast network doesn't send gigabytes.
const FLOOD_MAX: u64 = 150_000_000;
const WAIT: Duration = Duration::from_secs(25);

/// Messages in and out, whatever carries them.
pub struct Pipe {
    pub tx: mpsc::Sender<(Channel, Bytes)>,
    pub rx: mpsc::Receiver<(Channel, Bytes)>,
    /// The largest piece this way likes to carry.
    pub piece: usize,
}

#[derive(Clone, Debug, Default, Serialize, serde::Deserialize)]
pub struct Measured {
    /// Milliseconds there and back.
    pub ping_best: f64,
    pub ping_usual: f64,
    /// Nineteen of twenty are at most this.
    pub ping_slow: f64,
    /// Megabits a second from the leading side to the other.
    pub mbps_out: f64,
    pub mbps_in: f64,
}

mod tag {
    pub const PING: u8 = 1;
    pub const PONG: u8 = 2;
    pub const DATA: u8 = 3;
    pub const END: u8 = 4;
    pub const GOT: u8 = 5;
    pub const TURN: u8 = 6;
    pub const DONE: u8 = 7;
}

impl Pipe {
    async fn say(&self, channel: Channel, tag: u8, body: &[u8]) -> Result<()> {
        let mut out = Vec::with_capacity(body.len() + 1);
        out.push(tag);
        out.extend_from_slice(body);
        self.tx
            .send((channel, out.into()))
            .await
            .context("the connection ended")
    }

    async fn hear(&mut self) -> Result<Bytes> {
        loop {
            let (_, message) = timeout(WAIT, self.rx.recv())
                .await
                .context("nothing came for too long")?
                .context("the connection ended")?;
            if !message.is_empty() {
                return Ok(message);
            }
        }
    }

    /// The side that leads. It ends with both sides knowing the other is through.
    pub async fn lead(&mut self) -> Result<Measured> {
        let mut times = Vec::new();
        for n in 0..PINGS {
            let began = Instant::now();
            self.say(Channel::Live, tag::PING, &n.to_be_bytes()).await?;
            loop {
                let m = self.hear().await?;
                if m[0] == tag::PONG && m[1..] == n.to_be_bytes() {
                    break;
                }
            }
            times.push(began.elapsed().as_secs_f64() * 1000.0);
            tokio::time::sleep(PING_GAP).await;
        }
        times.sort_by(f64::total_cmp);
        let mbps_out = self.flood().await?;
        self.say(Channel::Live, tag::TURN, &[]).await?;
        let mbps_in = self.soak().await?;
        self.say(Channel::Live, tag::DONE, &[]).await?;
        // Let it leave before the pipe is dropped.
        tokio::time::sleep(Duration::from_millis(500)).await;
        let at = |part: f64| times[((times.len() - 1) as f64 * part).round() as usize];
        Ok(Measured {
            ping_best: times[0],
            ping_usual: at(0.5),
            ping_slow: at(0.95),
            mbps_out,
            mbps_in,
        })
    }

    /// The side that follows.
    pub async fn follow(&mut self) -> Result<()> {
        let mut got = Got::default();
        loop {
            let m = self.hear().await?;
            match m[0] {
                tag::PING => self.say(Channel::Live, tag::PONG, &m[1..]).await?,
                tag::DATA => got.take(m.len()),
                tag::END => {
                    self.say(Channel::Live, tag::GOT, &got.mbps().to_be_bytes())
                        .await?;
                }
                tag::TURN => {
                    self.flood().await?;
                }
                tag::DONE => return Ok(()),
                _ => {}
            }
        }
    }

    /// Sends as much as goes, and returns what the other side says arrived, in megabits a second.
    async fn flood(&mut self) -> Result<f64> {
        let mut body = vec![0u8; self.piece - 1];
        // Random enough that nothing on the way can shrink it.
        let mut x = 0x9E37_79B9_7F4A_7C15u64;
        for b in &mut body {
            x ^= x << 13;
            x ^= x >> 7;
            x ^= x << 17;
            *b = x as u8;
        }
        let (began, mut sent) = (Instant::now(), 0u64);
        while began.elapsed() < FLOOD && sent < FLOOD_MAX {
            timeout(WAIT, self.say(Channel::Bulk, tag::DATA, &body))
                .await
                .context("sending stood still")??;
            sent += body.len() as u64;
        }
        self.say(Channel::Bulk, tag::END, &[]).await?;
        loop {
            let m = self.hear().await?;
            if m[0] == tag::GOT {
                let Ok(n) = m[1..].try_into() else {
                    bail!("an answer that makes no sense")
                };
                return Ok(f64::from_be_bytes(n));
            }
        }
    }

    async fn soak(&mut self) -> Result<f64> {
        let mut got = Got::default();
        loop {
            let m = self.hear().await?;
            match m[0] {
                tag::DATA => got.take(m.len()),
                tag::END => {
                    let mbps = got.mbps();
                    self.say(Channel::Live, tag::GOT, &mbps.to_be_bytes())
                        .await?;
                    return Ok(mbps);
                }
                _ => {}
            }
        }
    }
}

#[derive(Default)]
struct Got {
    bytes: u64,
    first: Option<Instant>,
    last: Option<Instant>,
}

impl Got {
    fn take(&mut self, len: usize) {
        let now = Instant::now();
        // The clock starts with the first piece, which therefore doesn't count.
        if self.first.is_some() {
            self.bytes += len as u64;
        }
        self.first.get_or_insert(now);
        self.last = Some(now);
    }

    fn mbps(&self) -> f64 {
        match (self.first, self.last) {
            (Some(a), Some(b)) if b > a => self.bytes as f64 * 8.0 / (b - a).as_secs_f64() / 1e6,
            _ => 0.0,
        }
    }
}
