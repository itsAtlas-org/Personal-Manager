// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

//! One side of the trial. The two sides are joined by one link; over it they agree on each step, and the
//! side that made the code leads. What the steps need to say to each other may pass the relay (it is the
//! trial's own), and everything that stands for content goes the way the policy allows, as in PM.

use std::{
    sync::{Arc, Mutex},
    time::{Duration, Instant},
};

use anyhow::{bail, Context, Result};
use bytes::Bytes;
use iroh::RelayUrl;
use pm_link::{
    checkup, Channel, Checkup, DeviceKey, Event, Invite, Link, LinkConfig, Net, Phase, Policy,
    Status,
};
use serde::{Deserialize, Serialize};
use tokio::{
    sync::{mpsc, Notify},
    time::timeout,
};

use crate::{
    journal::{Journal, Summary},
    measure::{Measured, Pipe},
    ways::{Alone, Rtc, Way},
};

#[derive(Clone, Debug)]
pub struct LabConfig {
    pub net: Net,
    pub stun: Vec<String>,
    pub policy: Policy,
    /// What the leading side compares.
    pub ways: Vec<Way>,
}

impl Default for LabConfig {
    fn default() -> Self {
        Self {
            net: Net::default(),
            stun: vec!["stun:stun.cloudflare.com:3478".into()],
            policy: Policy::DirectOnly,
            ways: Way::ALL.to_vec(),
        }
    }
}

/// What the page hears.
#[derive(Clone, Debug, Serialize)]
#[serde(tag = "type", rename_all = "snake_case")]
pub enum Note {
    Status {
        status: Status,
    },
    Paired {
        check_number: String,
    },
    /// A message of the document part, for the page alone.
    #[serde(skip)]
    Doc(Bytes),
    /// A step began.
    Step {
        way: Option<Way>,
    },
    Report {
        report: Box<Report>,
    },
    Failed {
        text: String,
    },
}

#[derive(Clone, Debug, Default, Serialize, Deserialize)]
pub struct Side {
    pub system: String,
    pub network: Option<Checkup>,
    /// Bytes to and from the relay while content was let through. Anything but zero is a fault.
    pub relayed: u64,
    /// Milliseconds from the start of the link until content could go.
    pub first_ms: Option<u64>,
}

#[derive(Clone, Debug, Serialize, Deserialize)]
pub struct WayResult {
    pub way: Way,
    /// Milliseconds until content could go.
    pub connect_ms: Option<u64>,
    pub measured: Option<Measured>,
    /// What went wrong, in the library's words.
    pub fault: Option<String>,
}

#[derive(Clone, Debug, Default, Serialize, Deserialize)]
pub struct Report {
    pub host: Side,
    pub guest: Side,
    pub policy: Option<Policy>,
    pub status: Option<Status>,
    pub ways: Vec<WayResult>,
    pub held: Summary,
}

/// What the two sides say to each other about the steps.
#[derive(Debug, Serialize, Deserialize)]
#[serde(tag = "say", rename_all = "snake_case")]
enum Say {
    Side {
        side: Side,
    },
    Begin {
        way: Way,
    },
    Invite {
        text: String,
    },
    Offer {
        text: String,
    },
    Answer {
        text: String,
    },
    /// This side can't do its part.
    Cannot {
        text: String,
    },
    AskSide,
    Report {
        report: Box<Report>,
    },
    /// The side that follows asks the leading one to start.
    Start,
}

/// The first byte of content on the trial's link says whose it is.
mod part {
    pub const DOC: u8 = 0;
    pub const MEASURE: u8 = 1;
}

#[derive(Default)]
struct State {
    journal: Journal,
    /// The trial ended the link itself.
    planned: bool,
    network: Option<Checkup>,
    began: Option<Instant>,
    first_ms: Option<u64>,
    report: Option<Report>,
    /// Where measuring messages go while a measurement runs.
    measuring: Option<mpsc::Sender<(Channel, Bytes)>>,
}

struct Inner {
    link: Link,
    host: bool,
    config: LabConfig,
    notes: mpsc::Sender<Note>,
    state: Mutex<State>,
    start: Notify,
}

/// Dropping it ends the trial on this side.
pub struct Lab {
    inner: Arc<Inner>,
    tasks: tokio::task::JoinSet<()>,
}

impl Lab {
    /// Looks at the network and makes the code for the other person.
    pub async fn host(config: LabConfig) -> Result<(Self, Invite, mpsc::Receiver<Note>)> {
        let (network, nearest, _) = checkup(&config.net).await?;
        let relay: Option<RelayUrl> = nearest.or_else(|| config.net.relays.first().cloned());
        let (link, invite, events) = Link::invite(link_config(&config), relay).await?;
        let (lab, notes) = Self::start(config, link, events, true, network);
        Ok((lab, invite, notes))
    }

    pub async fn join(config: LabConfig, code: &str) -> Result<(Self, mpsc::Receiver<Note>)> {
        let invite = code.parse()?;
        let (network, _, _) = checkup(&config.net).await?;
        let (link, events) = Link::join(link_config(&config), invite).await?;
        Ok(Self::start(config, link, events, false, network))
    }

    fn start(
        config: LabConfig,
        link: Link,
        events: mpsc::Receiver<Event>,
        host: bool,
        network: Checkup,
    ) -> (Self, mpsc::Receiver<Note>) {
        let (notes, notes_rx) = mpsc::channel(1024);
        let (says, says_rx) = mpsc::channel(64);
        let inner = Arc::new(Inner {
            link,
            host,
            config,
            notes,
            state: Mutex::new(State {
                network: Some(network),
                began: Some(Instant::now()),
                ..State::default()
            }),
            start: Notify::new(),
        });
        let mut tasks = tokio::task::JoinSet::new();
        tasks.spawn(hear(inner.clone(), events, says));
        tasks.spawn(ping(inner.clone()));
        if host {
            tasks.spawn(lead(inner.clone(), says_rx));
        } else {
            tasks.spawn(follow(inner.clone(), says_rx));
        }
        (Self { inner, tasks }, notes_rx)
    }

    /// Runs the comparison of the ways again. Either side may ask.
    pub async fn measure(&self) {
        if self.inner.host {
            self.inner.start.notify_one();
        } else {
            let _ = self.inner.say(&Say::Start).await;
        }
    }

    /// A message of the document part. It only goes when the link is open.
    pub async fn send_doc(&self, channel: Channel, body: &[u8]) -> Result<()> {
        let mut out = Vec::with_capacity(body.len() + 1);
        out.push(part::DOC);
        out.extend_from_slice(body);
        Ok(self.inner.link.send(channel, out.into()).await?)
    }

    pub async fn set_policy(&self, policy: Policy) -> Result<()> {
        Ok(self.inner.link.set_policy(policy).await?)
    }

    /// What an app on Android has to say by itself.
    #[cfg(feature = "headless")]
    pub async fn network_changed(&self) -> Result<()> {
        Ok(self.inner.link.network_changed().await?)
    }

    /// Takes this side offline and back, as if the network had gone.
    pub async fn set_offline(&self, offline: bool) -> Result<()> {
        self.inner.lock().planned = offline;
        if offline {
            self.inner.link.pause().await?;
        } else {
            self.inner.link.resume().await?;
        }
        Ok(())
    }

    pub fn status(&self) -> Status {
        self.inner.link.status()
    }

    pub fn is_host(&self) -> bool {
        self.inner.host
    }

    pub fn stats(&self) -> pm_link::Stats {
        self.inner.link.stats()
    }

    /// The last report, with how the link has held until now.
    pub fn report(&self) -> Report {
        let state = self.inner.lock();
        let mut report = state.report.clone().unwrap_or_default();
        report.held = state.journal.summary();
        report
    }

    pub async fn close(mut self) {
        self.tasks.shutdown().await;
        if let Some(inner) = Arc::into_inner(self.inner) {
            inner.link.close().await;
        }
    }
}

fn link_config(config: &LabConfig) -> LinkConfig {
    LinkConfig {
        // A key for this one trial. It is never stored, so closing the app ends the link.
        device: DeviceKey::generate(),
        policy: config.policy,
        net: config.net.clone(),
    }
}

impl Inner {
    fn lock(&self) -> std::sync::MutexGuard<'_, State> {
        self.state
            .lock()
            .unwrap_or_else(std::sync::PoisonError::into_inner)
    }

    async fn note(&self, note: Note) {
        let _ = self.notes.send(note).await;
    }

    async fn say(&self, say: &Say) -> Result<()> {
        let text = serde_json::to_vec(say)?;
        Ok(self.link.send_trial(text.into()).await?)
    }

    fn side(&self) -> Side {
        let relay = self.link.stats().relay_while_open;
        let state = self.lock();
        Side {
            system: format!("{} {}", std::env::consts::OS, std::env::consts::ARCH),
            network: state.network.clone(),
            relayed: relay.sent + relay.received,
            first_ms: state.first_ms,
        }
    }

    /// Until content can go, or not within `wait`.
    async fn open(&self, wait: Duration) -> bool {
        let mut watch = self.link.watch();
        let open = timeout(wait, watch.wait_for(|s| s.phase == Phase::Open)).await;
        matches!(open, Ok(Ok(_)))
    }

    async fn met(&self) {
        let mut watch = self.link.watch();
        let _ = watch
            .wait_for(|s| matches!(s.phase, Phase::Met | Phase::Open))
            .await;
    }

    /// The trial's own link as a pipe for measuring.
    fn pipe(self: &Arc<Self>) -> Pipe {
        let (into, rx) = mpsc::channel(64);
        self.lock().measuring = Some(into);
        let (tx, mut out) = mpsc::channel::<(Channel, Bytes)>(4);
        let inner = self.clone();
        tokio::spawn(async move {
            while let Some((channel, message)) = out.recv().await {
                let mut whole = Vec::with_capacity(message.len() + 1);
                whole.push(part::MEASURE);
                whole.extend_from_slice(&message);
                if inner.link.send(channel, whole.into()).await.is_err() {
                    return;
                }
            }
        });
        Pipe {
            tx,
            rx,
            piece: 64 * 1024,
        }
    }
}

/// Sorts what comes in.
async fn hear(inner: Arc<Inner>, mut events: mpsc::Receiver<Event>, says: mpsc::Sender<Say>) {
    while let Some(event) = events.recv().await {
        match event {
            Event::Status(status) => {
                {
                    let mut state = inner.lock();
                    let planned = state.planned || status.why == Some(pm_link::Why::OtherPaused);
                    state.journal.note(status, planned);
                    if status.phase == Phase::Open && state.first_ms.is_none() {
                        state.first_ms = state.began.map(|t| t.elapsed().as_millis() as u64);
                    }
                    if status.phase != Phase::Open {
                        // Ends a measurement that runs.
                        state.measuring = None;
                    }
                }
                inner.note(Note::Status { status }).await;
            }
            Event::Paired(peer) => {
                inner
                    .note(Note::Paired {
                        check_number: peer.check_number,
                    })
                    .await;
            }
            Event::Message(channel, message) => match message.first() {
                Some(&part::DOC) => inner.note(Note::Doc(message.slice(1..))).await,
                Some(&part::MEASURE) => {
                    let to = inner.lock().measuring.clone();
                    if let Some(to) = to {
                        let _ = to.send((channel, message.slice(1..))).await;
                    }
                }
                _ => {}
            },
            Event::Trial(body) => match serde_json::from_slice(&body) {
                Ok(say) => {
                    let _ = says.send(say).await;
                }
                Err(err) => tracing::debug!("not understood: {err}"),
            },
        }
    }
}

async fn ping(inner: Arc<Inner>) {
    loop {
        tokio::time::sleep(Duration::from_secs(20)).await;
        if let Some(ms) = inner.link.stats().rtt_ms {
            inner.lock().journal.ping(ms);
        }
    }
}

/// The side that made the code: runs once when the two have met, and again when asked.
async fn lead(inner: Arc<Inner>, mut says: mpsc::Receiver<Say>) {
    inner.met().await;
    // A direct path may take two or three tries. Without one the other ways are still tried.
    inner.open(Duration::from_secs(60)).await;
    loop {
        while says.try_recv().is_ok() {}
        match run(&inner, &mut says).await {
            Ok(report) => {
                let _ = inner
                    .say(&Say::Report {
                        report: Box::new(report.clone()),
                    })
                    .await;
                inner.lock().report = Some(report.clone());
                inner
                    .note(Note::Report {
                        report: Box::new(report),
                    })
                    .await;
            }
            Err(err) => {
                inner
                    .note(Note::Failed {
                        text: format!("{err:#}"),
                    })
                    .await;
            }
        }
        // Until somebody asks for another round.
        loop {
            tokio::select! {
                () = inner.start.notified() => break,
                say = says.recv() => match say {
                    Some(Say::Start) => break,
                    Some(_) => {}
                    None => return,
                }
            }
        }
        inner.met().await;
    }
}

async fn run(inner: &Arc<Inner>, says: &mut mpsc::Receiver<Say>) -> Result<Report> {
    let mut report = Report::default();
    for &way in &inner.config.ways {
        inner.note(Note::Step { way: Some(way) }).await;
        // A way that was tried may have taken the link down with it, or the network did.
        timeout(Duration::from_secs(60), inner.met())
            .await
            .context("the other side is gone")?;
        let began = Instant::now();
        let mut result = WayResult {
            way,
            connect_ms: None,
            measured: None,
            fault: None,
        };
        let pipe = connect(inner, says, way, true).await;
        match pipe {
            Ok(mut pipe) => {
                result.connect_ms = Some(began.elapsed().as_millis() as u64);
                match pipe.lead().await {
                    Ok(measured) => result.measured = Some(measured),
                    Err(err) => result.fault = Some(format!("{err:#}")),
                }
            }
            Err(err) => result.fault = Some(format!("{err:#}")),
        }
        inner.lock().measuring = None;
        report.ways.push(result);
        // The other side closes its end too.
        tokio::time::sleep(Duration::from_secs(1)).await;
    }

    inner.note(Note::Step { way: None }).await;
    inner.open(Duration::from_secs(5)).await;
    report.host = inner.side();
    report.status = Some(inner.link.status());
    report.policy = report.status.and_then(|s| s.policy);
    inner.say(&Say::AskSide).await?;
    report.guest = answer(says, |say| match say {
        Say::Side { side } => Some(side),
        _ => None,
    })
    .await
    .unwrap_or_default();
    // The side that joined knows how long it took from its first look to an open link. The relay's part
    // is in it, as it will be each time in PM.
    for result in &mut report.ways {
        if result.way == Way::Iroh && result.connect_ms.is_some() {
            result.connect_ms = report.guest.first_ms.or(result.connect_ms);
        }
    }
    report.held = inner.lock().journal.summary();
    Ok(report)
}

async fn answer<T>(
    says: &mut mpsc::Receiver<Say>,
    mut want: impl FnMut(Say) -> Option<T>,
) -> Result<T> {
    timeout(Duration::from_secs(30), async {
        loop {
            match says.recv().await.context("the link ended")? {
                Say::Cannot { text } => bail!("the other side: {text}"),
                say => {
                    if let Some(out) = want(say) {
                        return Ok(out);
                    }
                }
            }
        }
    })
    .await
    .context("the other side didn't answer")?
}

/// Connects one way. Both sides call it, one of them as the leader.
async fn connect(
    inner: &Arc<Inner>,
    says: &mut mpsc::Receiver<Say>,
    way: Way,
    lead: bool,
) -> Result<Pipe> {
    let (net, stun) = (&inner.config.net, &inner.config.stun);
    let invite = |say| match say {
        Say::Invite { text } => Some(text),
        _ => None,
    };
    match way {
        Way::Iroh => {
            if inner.link.status().phase != Phase::Open {
                bail!("no direct path");
            }
            let pipe = inner.pipe();
            if lead {
                inner.say(&Say::Begin { way }).await?;
                // The other side gets its own end ready.
                tokio::time::sleep(Duration::from_millis(700)).await;
            }
            Ok(pipe)
        }
        Way::IrohAlone | Way::IrohAloneTurned => {
            if lead {
                inner.say(&Say::Begin { way }).await?;
            }
            if lead == (way == Way::IrohAlone) {
                let alone = Alone::invite(net).await?;
                let text = alone.invite.clone().unwrap_or_default();
                inner.say(&Say::Invite { text }).await?;
                alone.pipe().await
            } else {
                let text = answer(says, invite).await?;
                Alone::join(net, &text).await?.pipe().await
            }
        }
        Way::WebRtc => {
            if lead {
                inner.say(&Say::Begin { way }).await?;
                let (rtc, text) = Rtc::offer(stun).await?;
                inner.say(&Say::Offer { text }).await?;
                let text = answer(says, |say| match say {
                    Say::Answer { text } => Some(text),
                    _ => None,
                })
                .await?;
                rtc.answered(&text).await?;
                rtc.pipe().await
            } else {
                let text = answer(says, |say| match say {
                    Say::Offer { text } => Some(text),
                    _ => None,
                })
                .await?;
                let (rtc, text) = Rtc::answer(stun, &text).await?;
                inner.say(&Say::Answer { text }).await?;
                rtc.pipe().await
            }
        }
    }
}

async fn follow(inner: Arc<Inner>, mut says: mpsc::Receiver<Say>) {
    while let Some(say) = says.recv().await {
        match say {
            Say::Begin { way } => {
                inner.note(Note::Step { way: Some(way) }).await;
                let done =
                    async { connect(&inner, &mut says, way, false).await?.follow().await }.await;
                inner.lock().measuring = None;
                if let Err(err) = done {
                    tracing::debug!("{way:?}: {err:#}");
                }
                inner.note(Note::Step { way: None }).await;
            }
            Say::AskSide => {
                let _ = inner.say(&Say::Side { side: inner.side() }).await;
            }
            Say::Report { report } => {
                inner.lock().report = Some((*report).clone());
                inner.note(Note::Report { report }).await;
            }
            _ => {}
        }
    }
}
