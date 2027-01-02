// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

//! One link between two devices, from the invite to the moment it is removed.
//!
//! A link runs by itself: it looks for the other device, meets it through the relay, waits for a direct
//! path, lets content through, and starts again when the connection ends. Each link has a network
//! endpoint, a key and a [`Valve`] of its own, so that one link that is still looking never holds the
//! relay open for another that has content on its way.
//!
//! What a caller must know about content: a message is delivered once or not at all, in order within its
//! channel. When the link drops, what was on its way may be lost or may have arrived. Whoever sends
//! documents compares both sides again after each [`Event::Status`] that says [`Phase::Open`].

use std::{
    collections::HashMap,
    sync::{
        atomic::{AtomicBool, Ordering},
        Arc, Mutex,
    },
    time::{Duration, Instant},
};

use bytes::Bytes;
use iroh::{
    endpoint::{
        Connection, ConnectionError, Endpoint, PathEvent, QuicTransportConfig, RecvStream,
        SendStream, VarInt,
    },
    EndpointAddr, RelayUrl, TransportAddr, Watcher,
};
use ring::hmac;
use tokio::{
    sync::{mpsc, watch},
    task::JoinSet,
    time::timeout,
};
use zeroize::Zeroizing;

use crate::{
    frame::{self, kind, Channel, FrameError, MAX_CONTROL, MAX_MESSAGE},
    invite::Invite,
    key::{DeviceKey, LinkId, PeerKey},
    net::Net,
    status::{Family, Phase, Policy, Route, Status, Why},
    valve::{Flow, Valve},
};

/// The name both devices agree on. The number goes up when an older device can no longer follow.
const ALPN: &[u8] = b"pm-link/1";

/// How long an invite works.
pub const INVITE_LIFE: Duration = Duration::from_secs(24 * 60 * 60);

const HELLO_WAIT: Duration = Duration::from_secs(15);
const DIAL_WAIT: Duration = Duration::from_secs(20);
/// Two devices that have met and found no direct path start over after this long, each with a new socket,
/// and after twice as long the next time.
const DIRECT_WAIT: Duration = Duration::from_secs(15);
const DIRECT_WAIT_MAX: Duration = Duration::from_secs(120);
/// How long a goodbye may take.
/// After a change of network: when to knock, because answers to earlier messages may still be arriving, and
/// how long the other device then has to be heard. An answer takes a third of a second around the world.
const KNOCK_AFTER: Duration = Duration::from_millis(300);
/// Nobody waits for the last word of a system that is still changing its networks.
#[cfg(not(target_os = "android"))]
const SETTLES: Duration = Duration::from_millis(500);
const KNOCK_WAIT: Duration = Duration::from_millis(1500);
const GOODBYE_WAIT: Duration = Duration::from_millis(500);
const PAUSE_MIN: Duration = Duration::from_millis(500);
const PAUSE_MAX: Duration = Duration::from_secs(15);

mod code {
    pub const OVER: u32 = 0;
    pub const REFUSED: u32 = 1;
    pub const NOT_DIRECT: u32 = 2;
    pub const REPLACED: u32 = 3;
    pub const VERSION: u32 = 4;
}

/// What a goodbye says.
mod goodbye {
    pub const OVER: u8 = 0;
    pub const PAUSED: u8 = 1;
}

#[derive(Debug, thiserror::Error)]
pub enum LinkError {
    /// Nothing was sent, and nothing will be: there is no way that the policy allows.
    #[error("the link isn't open")]
    NotOpen,
    #[error("a message of {0} bytes is too large")]
    TooLarge(usize),
    #[error("the network can't be used: {0}")]
    Network(String),
    #[error("the invite has ended")]
    InviteEnded,
    #[error("the saved link is damaged")]
    Damaged,
    #[error("the link was closed")]
    Closed,
}

/// The other device, once paired. The caller keeps it and starts the link from it the next time.
#[derive(Clone, Debug, PartialEq, Eq, serde::Serialize, serde::Deserialize)]
pub struct Peer {
    pub link: LinkId,
    pub key: PeerKey,
    /// Whether this device sent the invite. The other one calls.
    pub host: bool,
    pub relay: Option<String>,
    /// Six digits that both devices show. If they differ, somebody sits in between, or joined first.
    pub check_number: String,
}

#[derive(Clone, Debug)]
pub enum Event {
    Status(Status),
    /// The two are paired. Store the peer.
    Paired(Peer),
    Message(Channel, Bytes),
    /// A message of the connection test, which may have passed the relay.
    #[cfg(feature = "trial")]
    Trial(Bytes),
}

#[derive(Clone, Debug)]
pub struct LinkConfig {
    pub device: DeviceKey,
    pub policy: Policy,
    pub net: Net,
}

/// Numbers about a link, to show and to measure. No address in it.
#[derive(Clone, Copy, Debug, Default, serde::Serialize)]
pub struct Stats {
    pub rtt_ms: Option<f64>,
    pub sent: u64,
    pub received: u64,
    pub lost_packets: u64,
    /// Everything that passed between this device and the relay since the link started.
    pub relay: Flow,
    /// The same, counted only while a direct-only link was open. It can't be anything but zero.
    pub relay_while_open: Flow,
    /// Whether the line to the relay is cut.
    pub relay_cut: bool,
}

enum Command {
    Send(Channel, Bytes),
    #[cfg(feature = "trial")]
    Trial(Bytes),
    Policy(Policy),
    Close,
    Pause,
    Resume,
    NetworkChanged,
}

struct Shared {
    status: watch::Sender<Status>,
    conn: watch::Sender<Option<Connection>>,
    valve: Valve,
    /// What had passed the valve when content was let through.
    relay_at_open: watch::Sender<Option<Flow>>,
    /// Another one after a try without a direct path: see [`Worker::another_door`].
    endpoint: Mutex<Endpoint>,
}

impl Shared {
    fn endpoint(&self) -> Endpoint {
        self.endpoint.lock().expect("no panic while held").clone()
    }
}

/// Everything it takes to make this link's endpoint, again and again.
struct Door {
    net: Net,
    key: iroh::SecretKey,
    relays: Vec<RelayUrl>,
    proxy: String,
}

impl Door {
    async fn bind(&self) -> Result<Endpoint, LinkError> {
        self.net
            .builder()
            .secret_key(self.key.clone())
            .alpns(vec![ALPN.to_vec()])
            .relay_mode(self.net.relay_mode(&self.relays))
            .proxy_url(self.proxy.parse().map_err(|_| LinkError::Damaged)?)
            .transport_config(transport(self.net.keep_alive))
            .bind()
            .await
            .map_err(|e| LinkError::Network(e.to_string()))
    }
}

/// A running link. Dropping it ends the connection.
pub struct Link {
    commands: mpsc::Sender<Command>,
    shared: Arc<Shared>,
    task: tokio::task::JoinHandle<()>,
    pub id: LinkId,
}

impl Drop for Link {
    fn drop(&mut self) {
        self.task.abort();
        let endpoint = self.shared.endpoint();
        if let Ok(runtime) = tokio::runtime::Handle::try_current() {
            runtime.spawn(async move { endpoint.close().await });
        }
    }
}

/// What a link knows of the other device.
#[derive(Clone)]
enum Known {
    /// Nobody yet: whoever proves that they hold the invite.
    Invited(Invite),
    /// This one and no other.
    Paired(Peer),
    /// The invite says who it is; they don't know us yet.
    Joining(Invite),
}

impl Link {
    /// Makes an invite and waits for the device that gets it. `relay` is where the two will meet, now and
    /// later: the one nearest to this device ([`crate::checkup`]).
    pub async fn invite(
        config: LinkConfig,
        relay: Option<RelayUrl>,
    ) -> Result<(Self, Invite, mpsc::Receiver<Event>), LinkError> {
        let id = LinkId::random();
        let public = PeerKey(*config.device.for_link(id).public().as_bytes());
        let ends = crate::invite::now() + INVITE_LIFE.as_secs();
        let (link, events, endpoint) = Self::bind(&config, id, relay.clone()).await?;
        // Without a helper, the invite must say where this device is.
        let addrs = if relay.is_none() {
            settled_addrs(&endpoint).await
        } else {
            Vec::new()
        };
        let invite = Invite::new(id, public, ends, relay, addrs);
        let link = link(config, Known::Invited(invite.clone()));
        Ok((link, invite, events))
    }

    /// Joins with an invite.
    pub async fn join(
        config: LinkConfig,
        invite: Invite,
    ) -> Result<(Self, mpsc::Receiver<Event>), LinkError> {
        if invite.ended() {
            return Err(LinkError::InviteEnded);
        }
        let (link, events, _) = Self::bind(&config, invite.link, invite.relay.clone()).await?;
        Ok((link(config, Known::Joining(invite)), events))
    }

    /// Starts a link that was paired before.
    pub async fn open(
        config: LinkConfig,
        peer: Peer,
    ) -> Result<(Self, mpsc::Receiver<Event>), LinkError> {
        let relay = peer
            .relay
            .as_ref()
            .map(|r| r.parse().map_err(|_| LinkError::Damaged))
            .transpose()?;
        peer.key.endpoint_id().map_err(|_| LinkError::Damaged)?;
        let (link, events, _) = Self::bind(&config, peer.link, relay).await?;
        Ok((link(config, Known::Paired(peer)), events))
    }

    async fn bind(
        config: &LinkConfig,
        id: LinkId,
        relay: Option<RelayUrl>,
    ) -> Result<
        (
            impl FnOnce(LinkConfig, Known) -> Self,
            mpsc::Receiver<Event>,
            Endpoint,
        ),
        LinkError,
    > {
        let network = |e: String| LinkError::Network(e);
        let allowed = relay.iter().filter_map(|url| {
            Some(format!(
                "{}:{}",
                url.host_str()?,
                url.port_or_known_default()?
            ))
        });
        let valve = Valve::new(allowed)
            .await
            .map_err(|e| network(e.to_string()))?;
        let proxy = valve.proxy_url();
        let door = Door {
            net: config.net.clone(),
            key: config.device.for_link(id),
            relays: relay.iter().cloned().collect(),
            proxy,
        };
        let endpoint = door.bind().await?;
        let (events_tx, events) = mpsc::channel(256);
        let (commands, commands_rx) = mpsc::channel(256);
        let shared = Arc::new(Shared {
            status: watch::channel(Status::new(Phase::Looking, None)).0,
            conn: watch::channel(None).0,
            relay_at_open: watch::channel(None).0,
            valve,
            endpoint: Mutex::new(endpoint.clone()),
        });
        let start = move |config: LinkConfig, known: Known| {
            let (callers_tx, callers) = mpsc::channel(4);
            let mut accepting = JoinSet::new();
            accepting.spawn(accept(shared.endpoint(), callers_tx));
            #[cfg(not(target_os = "android"))]
            tokio::spawn(notice(shared.endpoint(), commands.downgrade()));
            let worker = Worker {
                shared: shared.clone(),
                callers,
                accepting,
                door,
                misses: 0,
                was_open: false,
                policy: config.policy,
                known,
                relay,
                events: events_tx,
                commands: commands_rx,
                paused: false,
                last_addrs: Vec::new(),
                lost: None,
            };
            Self {
                commands,
                shared,
                task: tokio::spawn(worker.run()),
                id,
            }
        };
        Ok((start, events, endpoint))
    }

    pub fn status(&self) -> Status {
        *self.shared.status.borrow()
    }

    pub fn watch(&self) -> watch::Receiver<Status> {
        self.shared.status.subscribe()
    }

    /// Hands a message over. An error means that it was not sent; what was accepted and then lost with the
    /// connection is the caller's to find out (see the module's text).
    pub async fn send(&self, channel: Channel, message: Bytes) -> Result<(), LinkError> {
        if message.len() > MAX_MESSAGE {
            return Err(LinkError::TooLarge(message.len()));
        }
        if self.status().phase != Phase::Open {
            return Err(LinkError::NotOpen);
        }
        self.command(Command::Send(channel, message)).await
    }

    /// A message of the connection test. It may pass the relay, and never holds anything of a person's.
    #[cfg(feature = "trial")]
    pub async fn send_trial(&self, message: Bytes) -> Result<(), LinkError> {
        if message.len() > MAX_CONTROL {
            return Err(LinkError::TooLarge(message.len()));
        }
        self.command(Command::Trial(message)).await
    }

    /// Changes which way content may go. The link starts over, so that both sides agree again.
    pub async fn set_policy(&self, policy: Policy) -> Result<(), LinkError> {
        self.command(Command::Policy(policy)).await
    }

    /// Rests, for example while a phone's app is in the background.
    pub async fn pause(&self) -> Result<(), LinkError> {
        self.command(Command::Pause).await
    }

    pub async fn resume(&self) -> Result<(), LinkError> {
        self.command(Command::Resume).await
    }

    /// Tells the link that the device changed networks. Android has to say so; elsewhere it is noticed. An
    /// open link that gets no answer within two seconds of this is given up and looked for again.
    pub async fn network_changed(&self) -> Result<(), LinkError> {
        self.command(Command::NetworkChanged).await
    }

    async fn command(&self, command: Command) -> Result<(), LinkError> {
        self.commands
            .send(command)
            .await
            .map_err(|_| LinkError::Closed)
    }

    pub fn stats(&self) -> Stats {
        let relay = self.shared.valve.flow();
        let mut out = Stats {
            relay,
            relay_cut: !self.shared.valve.is_open(),
            relay_while_open: self
                .shared
                .relay_at_open
                .borrow()
                .map_or(Flow::default(), |then| Flow {
                    sent: relay.sent - then.sent,
                    received: relay.received - then.received,
                }),
            ..Stats::default()
        };
        if let Some(conn) = self.shared.conn.borrow().as_ref() {
            let stats = conn.stats();
            out.sent = stats.udp_tx.bytes;
            out.received = stats.udp_rx.bytes;
            out.lost_packets = stats.lost_packets;
            out.rtt_ms = conn
                .paths()
                .iter()
                .find(|p| p.is_selected())
                .map(|p| p.rtt().as_secs_f64() * 1000.0);
        }
        out
    }

    /// Ends the link properly, so that the other side knows at once.
    pub async fn close(mut self) {
        if self.command(Command::Close).await.is_ok() {
            let _ = timeout(GOODBYE_WAIT * 2, &mut self.task).await;
        }
        self.shared.endpoint().close().await;
    }
}

/// Tells the link when this device's own networks change: another Wi-Fi, a VPN that is switched on or off.
/// iroh notices that too, and keeps waiting on a path that has died with the old one.
#[cfg(not(target_os = "android"))]
async fn notice(endpoint: Endpoint, link: mpsc::WeakSender<Command>) {
    let mut news = endpoint.watch_addr();
    let mut had = crate::around::own_addresses();
    while news.updated().await.is_ok() {
        tokio::time::sleep(SETTLES).await;
        let now = crate::around::own_addresses();
        if now == had {
            continue;
        }
        had = now;
        let Some(link) = link.upgrade() else { return };
        if link.send(Command::NetworkChanged).await.is_err() {
            return;
        }
    }
}

fn transport(keep_alive: Duration) -> QuicTransportConfig {
    // Three missed signs of life end a path. iroh allows at most 15 seconds for one.
    let idle = (keep_alive * 3).clamp(Duration::from_secs(6), Duration::from_secs(15));
    QuicTransportConfig::builder()
        .keep_alive_interval(keep_alive)
        .default_path_keep_alive_interval(keep_alive.min(Duration::from_secs(5)))
        .default_path_max_idle_timeout(idle)
        // The same for the whole connection: once the relay is cut there is one path left, and a last
        // path only ends with its connection.
        .max_idle_timeout(Some(idle.try_into().expect("15 seconds fit")))
        // One control stream each way, and one stream for each channel.
        .max_concurrent_bidi_streams(1u32.into())
        .max_concurrent_uni_streams(4u32.into())
        .build()
}

/// How often the other device said that something had arrived.
fn answers(conn: &Connection) -> u64 {
    let frames = conn.stats().frame_rx;
    frames.acks + frames.path_acks
}

async fn until(when: Option<Instant>) {
    match when {
        Some(when) => tokio::time::sleep_until(when.into()).await,
        None => std::future::pending().await,
    }
}

/// This device's addresses, once the first look at the network is over.
async fn settled_addrs(endpoint: &Endpoint) -> Vec<std::net::SocketAddr> {
    let mut watch = endpoint.watch_addr();
    let _ = timeout(Duration::from_secs(5), async {
        while watch.get().ip_addrs().next().is_none() {
            if watch.updated().await.is_err() {
                return;
            }
        }
        // A router that opens a door needs a moment.
        tokio::time::sleep(Duration::from_secs(3)).await;
    })
    .await;
    endpoint.addr().ip_addrs().copied().collect()
}

/// Why a session ended.
enum End {
    Why(Why),
    /// The same device called again.
    Replaced(Connection),
    Pause,
    Restart,
    Gone,
}

struct Worker {
    shared: Arc<Shared>,
    /// Callers that got through the handshake. They come from a task of their own, because a handshake
    /// that `select!` drops half way is lost.
    callers: mpsc::Receiver<Connection>,
    accepting: JoinSet<()>,
    door: Door,
    /// Tries in a row that ended without a direct path, and whether this one found it.
    misses: u32,
    was_open: bool,
    policy: Policy,
    known: Known,
    relay: Option<RelayUrl>,
    events: mpsc::Sender<Event>,
    commands: mpsc::Receiver<Command>,
    paused: bool,
    /// Where the other device was last, to find it again even when the helper is away.
    last_addrs: Vec<TransportAddr>,
    lost: Option<Why>,
}

impl Worker {
    async fn run(mut self) {
        let mut pause = PAUSE_MIN;
        let mut next: Option<Connection> = None;
        loop {
            if self.paused {
                self.shared.valve.shut().await;
                self.say(Status::new(Phase::Paused, None)).await;
                if !self.wait_resume().await {
                    return;
                }
                pause = PAUSE_MIN;
            }
            if let Known::Invited(invite) | Known::Joining(invite) = &self.known {
                if invite.ended() {
                    self.shared.valve.shut().await;
                    self.say(Status::new(Phase::Stopped, Some(Why::InviteExpired)))
                        .await;
                    return;
                }
            }
            self.shared.valve.open();
            let conn = match next.take() {
                Some(conn) => conn,
                None => {
                    self.say(Status::new(Phase::Looking, self.lost)).await;
                    match self.find(pause).await {
                        Ok(conn) => conn,
                        Err(End::Why(why)) => {
                            self.lost = Some(why);
                            pause = (pause * 2).min(PAUSE_MAX);
                            continue;
                        }
                        Err(End::Gone) => return,
                        Err(_) => continue,
                    }
                }
            };
            self.shared.conn.send_replace(Some(conn.clone()));
            let began = Instant::now();
            self.was_open = false;
            let end = self.session(&conn).await;
            // In this order: the connection ends and takes its content with it, then the relay may be
            // reached again.
            let (number, text): (u32, &[u8]) = match &end {
                End::Why(Why::Refused) => (code::REFUSED, b"refused"),
                End::Why(Why::Version) => (code::VERSION, b"version"),
                End::Why(Why::DirectPathLost | Why::NoDirectPath) => (code::NOT_DIRECT, b"path"),
                End::Replaced(_) => (code::REPLACED, b"replaced"),
                _ => (code::OVER, b"over"),
            };
            conn.close(number.into(), text);
            self.shared.conn.send_replace(None);
            self.shared.relay_at_open.send_replace(None);
            if began.elapsed() > Duration::from_secs(30) {
                pause = PAUSE_MIN;
            }
            self.lost = None;
            match end {
                End::Why(why) => {
                    self.lost = Some(why);
                    self.say(Status::new(Phase::Looking, self.lost)).await;
                    if matches!(why, Why::Refused | Why::Version) {
                        pause = PAUSE_MAX;
                    }
                    // The other side says it with the second word.
                    if matches!(why, Why::NoDirectPath | Why::DirectPathLost) && !self.was_open {
                        self.misses += 1;
                        self.another_door().await;
                    } else if self.was_open && matches!(why, Why::DirectPathLost | Why::Dropped) {
                        // iroh goes on answering the other device over the path that died, and the two don't
                        // meet again for as long as that path is gone.
                        self.another_door().await;
                    }
                }
                End::Replaced(conn) => next = Some(conn),
                End::Pause => self.paused = true,
                End::Restart => pause = PAUSE_MIN,
                End::Gone => return,
            }
        }
    }

    /// A new socket, which means a new door in the router. What a router does with a door can differ from
    /// one to the next, and trying the same one again finds the same: between GitHub's computers, calling
    /// again never helped a pair that had failed, and other sockets on the same two computers got through.
    /// Without a relay the other side only knows the old door.
    async fn another_door(&mut self) {
        if self.relay.is_none() {
            return;
        }
        match self.door.bind().await {
            Ok(endpoint) => {
                let (callers_tx, callers) = mpsc::channel(4);
                self.accepting = JoinSet::new();
                self.accepting.spawn(accept(endpoint.clone(), callers_tx));
                self.callers = callers;
                let old = std::mem::replace(
                    &mut *self.shared.endpoint.lock().expect("no panic while held"),
                    endpoint,
                );
                let _ = timeout(GOODBYE_WAIT * 2, old.close()).await;
            }
            Err(err) => tracing::warn!("no new socket: {err}"),
        }
    }

    async fn say(&self, status: Status) {
        let changed = self.shared.status.send_if_modified(|now| {
            let changed = *now != status;
            *now = status;
            changed
        });
        if changed {
            let _ = self.events.send(Event::Status(status)).await;
        }
    }

    /// Waits while paused. False once nobody holds the link any more.
    async fn wait_resume(&mut self) -> bool {
        while self.paused {
            match self.commands.recv().await {
                Some(Command::Resume) => self.paused = false,
                Some(Command::Policy(policy)) => self.policy = policy,
                Some(Command::Close) | None => return false,
                Some(_) => {}
            }
        }
        true
    }

    /// A command while there is no session. `Err` when looking has to stop or start over.
    fn idle_command(&mut self, command: Option<Command>) -> Result<bool, End> {
        match command {
            None | Some(Command::Close) => Err(End::Gone),
            Some(Command::Pause) => {
                self.paused = true;
                Err(End::Pause)
            }
            Some(Command::Policy(policy)) => {
                self.policy = policy;
                Ok(false)
            }
            Some(Command::NetworkChanged) => {
                self.misses = 0;
                Ok(true)
            }
            Some(_) => Ok(false),
        }
    }

    /// Finds the other device: one of the two calls, the other listens.
    async fn find(&mut self, pause: Duration) -> Result<Connection, End> {
        let endpoint = self.shared.endpoint();
        let call = match &self.known {
            Known::Joining(invite) => Some((invite.host, invite.addrs.clone())),
            Known::Paired(peer) if !peer.host => Some((peer.key, Vec::new())),
            _ => None,
        };
        let Some((key, addrs)) = call else {
            return loop {
                tokio::select! {
                    conn = self.callers.recv() => match conn {
                        None => break Err(End::Gone),
                        Some(conn) if self.may_be(&conn) => break Ok(conn),
                        Some(conn) => conn.close(code::REFUSED.into(), b"refused"),
                    },
                    command = self.commands.recv() => if self.idle_command(command)? {
                        endpoint.network_change().await;
                    },
                    () = tokio::time::sleep(Duration::from_secs(5)) => {
                        let why = self.helper_or(Why::OtherAway);
                        self.say(Status::new(Phase::Looking, Some(why))).await;
                    }
                }
            };
        };
        let id = key.endpoint_id().map_err(|_| End::Why(Why::Refused))?;
        let mut addr = EndpointAddr::new(id);
        if let Some(relay) = &self.relay {
            addr = addr.with_relay_url(relay.clone());
        }
        for a in addrs {
            addr = addr.with_ip_addr(a);
        }
        addr.addrs.extend(self.last_addrs.iter().cloned());
        let dial = timeout(DIAL_WAIT, endpoint.connect(addr, ALPN));
        tokio::pin!(dial);
        let failed = loop {
            tokio::select! {
                conn = &mut dial => match conn {
                    Ok(Ok(conn)) => return Ok(conn),
                    Ok(Err(err)) => {
                        tracing::debug!("calling: {err:#}");
                        break self.helper_or(Why::OtherAway);
                    }
                    Err(_) => break self.helper_or(Why::OtherAway),
                },
                command = self.commands.recv() => if self.idle_command(command)? {
                    endpoint.network_change().await;
                },
            }
        };
        self.say(Status::new(Phase::Looking, Some(failed))).await;
        let rest = tokio::time::sleep(pause);
        tokio::pin!(rest);
        loop {
            tokio::select! {
                () = &mut rest => return Err(End::Why(failed)),
                command = self.commands.recv() => if self.idle_command(command)? {
                    endpoint.network_change().await;
                    return Err(End::Why(failed));
                },
            }
        }
    }

    fn helper_or(&self, other: Why) -> Why {
        let met = self
            .shared
            .endpoint()
            .home_relay_status()
            .get()
            .iter()
            .any(iroh::endpoint::RelayStatus::is_connected);
        if self.relay.is_some() && !met {
            Why::HelperUnreachable
        } else {
            other
        }
    }

    /// Whether this caller can be the other device at all. An unpaired one still has to prove it.
    fn may_be(&self, conn: &Connection) -> bool {
        match &self.known {
            Known::Invited(_) => true,
            Known::Paired(peer) => peer.key.0 == *conn.remote_id().as_bytes(),
            Known::Joining(_) => false,
        }
    }

    /// From the first word to the end of one connection.
    async fn session(&mut self, conn: &Connection) -> End {
        let (mut send, recv, policy) = match self.hello_or_command(conn).await {
            Ok(ok) => ok,
            Err(end) => return end,
        };
        let mut status = Status::new(Phase::Met, None);
        status.policy = Some(policy);
        self.say(status).await;

        // Reading has a task of its own: a read that `select!` drops half way would lose its place.
        let mut tasks = JoinSet::new();
        let (said_tx, mut said) = mpsc::channel(64);
        tasks.spawn(read_control(recv, said_tx));

        let endpoint = self.shared.endpoint();
        let mut paths = conn.path_events();
        let mut writers: HashMap<Channel, mpsc::Sender<Bytes>> = HashMap::new();
        let mut open = false;
        let (mut mine, mut theirs) = (false, false);
        let patience =
            tokio::time::sleep((DIRECT_WAIT * 2u32.pow(self.misses.min(3))).min(DIRECT_WAIT_MAX));
        tokio::pin!(patience);
        let hint = tokio::time::sleep(Duration::from_secs(8));
        tokio::pin!(hint);
        let (ended_tx, mut ended) = mpsc::channel::<()>(1);
        // After a change of network, when to look next, and how many answers there had been at the knock. What
        // else the other device sends doesn't count: it can still arrive when nothing gets there any more.
        let mut knock: Option<(Instant, Option<u64>)> = None;
        loop {
            // A connection that is over has no paths either, and the other side may have said why.
            if conn.close_reason().is_some() {
                return End::Why(closed(conn));
            }
            let route = route(conn);
            let direct = matches!(route, Some((Route::Direct, _)));
            if open && policy == Policy::DirectOnly && !direct {
                // The last path also goes a moment before a goodbye is read. Waiting for that is safe:
                // the line to the relay is cut.
                if timeout(Duration::from_secs(1), conn.closed()).await.is_ok() {
                    return End::Why(closed(conn));
                }
                return End::Why(Why::DirectPathLost);
            }
            if direct && !mine {
                mine = true;
                if frame::write(&mut send, kind::READY, &[]).await.is_err() {
                    return End::Why(closed(conn));
                }
            }
            if !open && (policy == Policy::RelayAllowed || (direct && theirs)) {
                if policy == Policy::DirectOnly {
                    // From here to the end of this connection nothing can reach the relay.
                    self.shared.valve.shut().await;
                    self.shared
                        .relay_at_open
                        .send_replace(Some(self.shared.valve.flow()));
                }
                for channel in Channel::ALL {
                    let (tx, rx) = mpsc::channel(64);
                    tasks.spawn(write_channel(conn.clone(), channel, rx, ended_tx.clone()));
                    writers.insert(channel, tx);
                }
                tasks.spawn(read_channels(
                    conn.clone(),
                    self.events.clone(),
                    ended_tx.clone(),
                ));
                open = true;
                self.was_open = true;
                self.misses = 0;
            }
            if open {
                if let Some((route, family)) = route {
                    status.phase = Phase::Open;
                    status.route = Some(route);
                    status.family = family;
                    status.why = None;
                }
                self.say(status).await;
                self.last_addrs = conn
                    .paths()
                    .iter()
                    .filter(|p| p.is_ip())
                    .map(|p| p.remote_addr().clone())
                    .collect();
            }
            tokio::select! {
                event = next_path(&mut paths) => if event.is_none() {
                    return End::Why(closed(conn));
                },
                err = conn.closed() => {
                    tracing::debug!("connection over: {err}");
                    return End::Why(closed(conn));
                }
                _ = ended.recv() => return End::Why(closed(conn)),
                message = said.recv() => match message {
                    Some((kind::READY, _)) => theirs = true,
                    Some((kind::GOODBYE, body)) => return End::Why(match body.first() {
                        Some(&goodbye::PAUSED) => Why::OtherPaused,
                        _ => Why::Dropped,
                    }),
                    #[cfg(feature = "trial")]
                    Some((kind::TRIAL, body)) => {
                        let _ = self.events.send(Event::Trial(body)).await;
                    }
                    // A kind this version doesn't know.
                    Some(_) => {}
                    None => return End::Why(closed(conn)),
                },
                Some(again) = self.callers.recv() => {
                    // The other device lost its side before this one did.
                    if again.remote_id() == conn.remote_id() {
                        return End::Replaced(again);
                    }
                    again.close(code::REFUSED.into(), b"refused");
                }
                command = self.commands.recv() => match command {
                    None | Some(Command::Close) => {
                        say_goodbye(&mut send, goodbye::OVER).await;
                        return End::Gone;
                    }
                    Some(Command::Send(channel, message)) => {
                        // Not open: `Link::send` has already said no, or the link closed since.
                        if let Some(writer) = writers.get(&channel) {
                            if writer.send(message).await.is_err() {
                                return End::Why(closed(conn));
                            }
                        }
                    }
                    #[cfg(feature = "trial")]
                    Some(Command::Trial(body)) => {
                        if frame::write(&mut send, kind::TRIAL, &body).await.is_err() {
                            return End::Why(closed(conn));
                        }
                    }
                    Some(Command::Policy(policy)) => {
                        self.policy = policy;
                        say_goodbye(&mut send, goodbye::OVER).await;
                        return End::Restart;
                    }
                    Some(Command::Pause) => {
                        say_goodbye(&mut send, goodbye::PAUSED).await;
                        return End::Pause;
                    }
                    Some(Command::Resume) => {}
                    Some(Command::NetworkChanged) => {
                        endpoint.network_change().await;
                        self.misses = 0;
                        // The old path often dies with the old network, without a word. A new connection
                        // takes half a second, waiting for the old one to time out up to fifteen.
                        if open {
                            knock = Some((Instant::now() + KNOCK_AFTER, None));
                        }
                    }
                },
                () = until(knock.map(|(when, _)| when)) => {
                    let heard = answers(conn);
                    match knock.take() {
                        Some((_, Some(before))) if heard == before => {
                            return End::Why(Why::DirectPathLost);
                        }
                        Some((_, None)) => {
                            if frame::write(&mut send, kind::KNOCK, &[]).await.is_err() {
                                return End::Why(closed(conn));
                            }
                            knock = Some((Instant::now() + KNOCK_WAIT, Some(heard)));
                        }
                        _ => {}
                    }
                }
                () = &mut hint, if !open && !hint.is_elapsed() => {
                    status.why = Some(Why::NoDirectPath);
                    self.say(status).await;
                }
                () = &mut patience, if !open => return End::Why(Why::NoDirectPath),
            }
        }
    }

    /// The hello, unless somebody pauses or closes the link first: a device that rests answers only once it
    /// is back, and nobody should have to wait for that.
    async fn hello_or_command(
        &mut self,
        conn: &Connection,
    ) -> Result<(SendStream, RecvStream, Policy), End> {
        let endpoint = self.shared.endpoint();
        let (_, none) = mpsc::channel(1);
        let mut commands = std::mem::replace(&mut self.commands, none);
        let heard = AtomicBool::new(false);
        let mut wish = None;
        let mut stop = None;
        let done = {
            let hello = timeout(HELLO_WAIT, self.hello(conn, &heard));
            tokio::pin!(hello);
            loop {
                tokio::select! {
                    done = &mut hello => break Some(done),
                    command = commands.recv(), if stop.is_none() => {
                        stop = match command {
                            None | Some(Command::Close) => Some(End::Gone),
                            Some(Command::Pause) => Some(End::Pause),
                            Some(Command::Policy(policy)) => {
                                wish = Some(policy);
                                Some(End::Restart)
                            }
                            Some(Command::NetworkChanged) => {
                                endpoint.network_change().await;
                                None
                            }
                            Some(_) => None,
                        };
                        // Once the other side has spoken the rest is done in a moment, and has to be: both
                        // must agree on whether the invite is used up.
                        if stop.is_some() && !heard.load(Ordering::Relaxed) {
                            break None;
                        }
                    }
                }
            }
        };
        self.commands = commands;
        if let Some(policy) = wish {
            self.policy = policy;
        }
        match (stop, done) {
            (Some(stop), _) => Err(stop),
            (None, Some(Ok(Ok(ok)))) => Ok(ok),
            (None, Some(Ok(Err(why)))) => Err(End::Why(why)),
            (None, _) => Err(End::Why(Why::Dropped)),
        }
    }

    /// Both sides say who they are. A new device proves that it holds the invite, and so does the one that
    /// made it. The proof covers this very connection, so it is worth nothing on another.
    async fn hello(
        &mut self,
        conn: &Connection,
        heard: &AtomicBool,
    ) -> Result<(SendStream, RecvStream, Policy), Why> {
        let dropped = |_| Why::Dropped;
        let mut binding = Zeroizing::new([0u8; 32]);
        conn.export_keying_material(&mut binding[..], b"pm-link/1 hello", b"")
            .map_err(|_| Why::Dropped)?;
        let caller = !matches!(&self.known, Known::Invited(_))
            && !matches!(&self.known, Known::Paired(peer) if peer.host);
        let secret = match &self.known {
            Known::Invited(invite) | Known::Joining(invite) => Some(invite.secret.clone()),
            Known::Paired(_) => None,
        };
        let proof = |from_caller: bool| -> Vec<u8> {
            secret.as_ref().map_or(Vec::new(), |secret| {
                let key = hmac::Key::new(hmac::HMAC_SHA256, &secret[..]);
                let mut text = vec![u8::from(from_caller)];
                text.extend_from_slice(&binding[..]);
                hmac::sign(&key, &text).as_ref().to_vec()
            })
        };
        let mut mine = vec![match self.policy {
            Policy::DirectOnly => 0,
            Policy::RelayAllowed => 1,
        }];
        let (mut send, mut recv);
        let theirs = if caller {
            (send, recv) = conn.open_bi().await.map_err(|_| closed(conn))?;
            mine.extend(proof(true));
            frame::write(&mut send, kind::HELLO, &mine)
                .await
                .map_err(|_| closed(conn))?;
            read_hello(&mut recv, conn).await?
        } else {
            (send, recv) = conn.accept_bi().await.map_err(|_| closed(conn))?;
            read_hello(&mut recv, conn).await?
        };
        heard.store(true, Ordering::Relaxed);
        let (&their_policy, their_proof) = theirs.split_first().ok_or(Why::Refused)?;
        if let Some(secret) = &secret {
            let key = hmac::Key::new(hmac::HMAC_SHA256, &secret[..]);
            let mut text = vec![u8::from(!caller)];
            text.extend_from_slice(&binding[..]);
            // A caller that is already paired on the other side sends no proof, and gets none.
            hmac::verify(&key, &text, their_proof).map_err(|_| Why::Refused)?;
        }
        if !caller {
            mine.extend(proof(false));
            frame::write(&mut send, kind::HELLO, &mine)
                .await
                .map_err(dropped)?;
        }
        if let Known::Invited(invite) | Known::Joining(invite) = &self.known {
            let peer = Peer {
                link: invite.link,
                key: PeerKey(*conn.remote_id().as_bytes()),
                host: !caller,
                relay: invite.relay.as_ref().map(ToString::to_string),
                check_number: check_number(invite, conn, caller, self.shared.endpoint().id()),
            };
            let _ = self.events.send(Event::Paired(peer.clone())).await;
            self.known = Known::Paired(peer);
        }
        let their_policy = match their_policy {
            1 => Policy::RelayAllowed,
            // Anything a later version may add is taken as the strict one.
            _ => Policy::DirectOnly,
        };
        Ok((send, recv, self.policy.and(their_policy)))
    }
}

/// Says why before closing, and waits until it has arrived. QUIC's own goodbye isn't enough here: iroh may
/// send it by way of the relay, and that line is cut.
async fn say_goodbye(send: &mut SendStream, why: u8) {
    let _ = timeout(GOODBYE_WAIT, async {
        if frame::write(send, kind::GOODBYE, &[why]).await.is_ok() && send.finish().is_ok() {
            let _ = send.stopped().await;
        }
    })
    .await;
}

/// From the link, the invite's secret and both keys, in one order on both sides.
fn check_number(invite: &Invite, conn: &Connection, caller: bool, me: iroh::EndpointId) -> String {
    let them = conn.remote_id();
    let (host, guest) = if caller { (them, me) } else { (me, them) };
    let key = hmac::Key::new(hmac::HMAC_SHA256, &invite.secret[..]);
    let mut text = b"pm-link/1 check".to_vec();
    text.extend_from_slice(host.as_bytes());
    text.extend_from_slice(guest.as_bytes());
    let sum = hmac::sign(&key, &text);
    let number = u64::from_be_bytes(sum.as_ref()[..8].try_into().expect("32 bytes")) % 1_000_000;
    format!("{:03} {:03}", number / 1000, number % 1000)
}

async fn read_hello(recv: &mut RecvStream, conn: &Connection) -> Result<Bytes, Why> {
    match frame::read(recv, MAX_CONTROL).await {
        Ok((kind::HELLO, body)) => Ok(body),
        Ok(_) | Err(FrameError::TooLarge(_)) => Err(Why::Refused),
        Err(FrameError::Version(_)) => Err(Why::Version),
        Err(FrameError::Io(_)) => Err(closed(conn)),
    }
}

/// Takes callers through the handshake, one after the other, until the endpoint is closed.
async fn accept(endpoint: Endpoint, callers: mpsc::Sender<Connection>) {
    while let Some(incoming) = endpoint.accept().await {
        match timeout(HELLO_WAIT, incoming).await {
            Ok(Ok(conn)) => {
                if callers.send(conn).await.is_err() {
                    return;
                }
            }
            Ok(Err(err)) => tracing::debug!("a caller failed: {err:#}"),
            Err(_) => tracing::debug!("a caller took too long"),
        }
    }
}

async fn next_path(paths: &mut iroh::endpoint::PathEventStream) -> Option<PathEvent> {
    use futures_core::Stream;
    use std::{future::poll_fn, pin::Pin};
    poll_fn(|cx| Pin::new(&mut *paths).poll_next(cx)).await
}

/// How content would go now.
fn route(conn: &Connection) -> Option<(Route, Option<Family>)> {
    let paths = conn.paths();
    let path = paths.iter().find(|p| p.is_selected())?;
    Some(match path.remote_addr() {
        TransportAddr::Ip(addr) => {
            let v6 = addr.is_ipv6() && addr.ip().to_canonical().is_ipv6();
            (
                Route::Direct,
                Some(if v6 { Family::V6 } else { Family::V4 }),
            )
        }
        _ => (Route::Relay, None),
    })
}

/// What the end of a connection means.
fn closed(conn: &Connection) -> Why {
    match conn.close_reason() {
        Some(ConnectionError::ApplicationClosed(close)) => {
            let is = |n: u32| close.error_code == VarInt::from(n);
            if is(code::REFUSED) {
                Why::Refused
            } else if is(code::NOT_DIRECT) {
                Why::DirectPathLost
            } else if is(code::VERSION) {
                Why::Version
            } else {
                Why::Dropped
            }
        }
        Some(ConnectionError::VersionMismatch) => Why::Version,
        _ => Why::Dropped,
    }
}

async fn read_control(mut recv: RecvStream, said: mpsc::Sender<(u8, Bytes)>) {
    while let Ok(message) = frame::read(&mut recv, MAX_CONTROL).await {
        if said.send(message).await.is_err() {
            return;
        }
    }
}

async fn write_channel(
    conn: Connection,
    channel: Channel,
    mut messages: mpsc::Receiver<Bytes>,
    _ended: mpsc::Sender<()>,
) {
    let run = async {
        let mut send = conn.open_uni().await.map_err(std::io::Error::other)?;
        let _ = send.set_priority(channel.priority());
        send.write_all(&[channel.tag()])
            .await
            .map_err(std::io::Error::other)?;
        while let Some(message) = messages.recv().await {
            send.write_all(&frame::head(kind::CONTENT, message.len()))
                .await
                .map_err(std::io::Error::other)?;
            send.write_chunk(message)
                .await
                .map_err(std::io::Error::other)?;
        }
        Ok::<_, std::io::Error>(())
    };
    if let Err(err) = run.await {
        tracing::debug!("writing {channel:?}: {err}");
        let _ = _ended.try_send(());
    }
}

/// Takes each of the other side's streams and hands its messages on. A caller that doesn't keep up
/// slows the sender down; nothing piles up here.
async fn read_channels(conn: Connection, events: mpsc::Sender<Event>, ended: mpsc::Sender<()>) {
    let mut readers = JoinSet::new();
    while let Ok(mut recv) = conn.accept_uni().await {
        let events = events.clone();
        let ended = ended.clone();
        readers.spawn(async move {
            let mut tag = [0u8; 1];
            if recv.read_exact(&mut tag).await.is_err() {
                return;
            }
            // A channel of a later version.
            let Some(channel) = Channel::from_tag(tag[0]) else {
                return;
            };
            loop {
                match frame::read(&mut recv, MAX_MESSAGE).await {
                    Ok((kind::CONTENT, body)) => {
                        if events.send(Event::Message(channel, body)).await.is_err() {
                            return;
                        }
                    }
                    Ok(_) => {}
                    Err(FrameError::Io(_)) => return,
                    Err(err) => {
                        tracing::debug!("reading {channel:?}: {err}");
                        let _ = ended.try_send(());
                        return;
                    }
                }
            }
        });
    }
}
