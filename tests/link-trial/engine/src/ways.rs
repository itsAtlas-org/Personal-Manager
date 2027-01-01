// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

//! The ways of joining two computers that are compared.

use std::{sync::Arc, time::Duration};

use anyhow::{bail, Context, Result};
use bytes::{Bytes, BytesMut};
use pm_link::{Channel, DeviceKey, Event, Link, LinkConfig, Net, Phase, Policy};
use serde::{Deserialize, Serialize};
use tokio::{sync::mpsc, time::timeout};
use webrtc::{
    data_channel::{DataChannel, DataChannelEvent},
    peer_connection::{
        PeerConnection, PeerConnectionBuilder, PeerConnectionEventHandler, RTCConfigurationBuilder,
        RTCIceGatheringState, RTCIceServer, RTCSessionDescription,
    },
    runtime::default_runtime,
};

use crate::measure::Pipe;

#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum Way {
    /// iroh, with a public relay to meet at.
    Iroh,
    /// iroh without any helper: the computer that made the code can be called at its own address.
    IrohAlone,
    /// The same, the other way round.
    IrohAloneTurned,
    /// WebRTC, as in video calls, with a public server that only says what one's address is.
    WebRtc,
}

impl Way {
    pub const ALL: [Way; 4] = [Way::Iroh, Way::IrohAlone, Way::IrohAloneTurned, Way::WebRtc];
}

/// How long each way gets to connect.
pub const CONNECT_WAIT: Duration = Duration::from_secs(40);

/// A second link without a helper. It ends when it is dropped.
pub struct Alone {
    pub invite: Option<String>,
    link: Arc<Link>,
    events: mpsc::Receiver<Event>,
}

fn alone_config(net: &Net) -> LinkConfig {
    LinkConfig {
        device: DeviceKey::generate(),
        policy: Policy::DirectOnly,
        net: Net {
            relays: Vec::new(),
            own_relay: None,
            ..net.clone()
        },
    }
}

impl Alone {
    pub async fn invite(net: &Net) -> Result<Self> {
        let (link, invite, events) = Link::invite(alone_config(net), None).await?;
        Ok(Self {
            invite: Some(invite.to_string()),
            link: Arc::new(link),
            events,
        })
    }

    pub async fn join(net: &Net, invite: &str) -> Result<Self> {
        let (link, events) = Link::join(alone_config(net), invite.parse()?).await?;
        Ok(Self {
            invite: None,
            link: Arc::new(link),
            events,
        })
    }

    /// Waits until it is open.
    pub async fn pipe(mut self) -> Result<Pipe> {
        timeout(CONNECT_WAIT, async {
            while let Some(event) = self.events.recv().await {
                if matches!(event, Event::Status(s) if s.phase == Phase::Open) {
                    return Ok(());
                }
            }
            bail!("the connection ended")
        })
        .await
        .context("no connection in time")??;
        let (tx, mut out) = mpsc::channel::<(Channel, Bytes)>(4);
        let (into, rx) = mpsc::channel(64);
        let link = self.link.clone();
        tokio::spawn(async move {
            while let Some((channel, message)) = out.recv().await {
                if link.send(channel, message).await.is_err() {
                    return;
                }
            }
        });
        let mut events = self.events;
        tokio::spawn(async move {
            while let Some(event) = events.recv().await {
                match event {
                    Event::Message(channel, message) => {
                        if into.send((channel, message)).await.is_err() {
                            return;
                        }
                    }
                    Event::Status(s) if s.phase != Phase::Open => return,
                    _ => {}
                }
            }
        });
        Ok(Pipe {
            tx,
            rx,
            piece: 64 * 1024,
        })
    }
}

/// One side of a WebRTC connection.
pub struct Rtc {
    connection: Arc<dyn PeerConnection>,
    channels: mpsc::Receiver<Arc<dyn DataChannel>>,
    own: Option<Arc<dyn DataChannel>>,
    gathered: mpsc::Receiver<()>,
}

struct Handler {
    channels: mpsc::Sender<Arc<dyn DataChannel>>,
    gathered: mpsc::Sender<()>,
}

#[async_trait::async_trait]
impl PeerConnectionEventHandler for Handler {
    async fn on_ice_gathering_state_change(&self, state: RTCIceGatheringState) {
        if state == RTCIceGatheringState::Complete {
            let _ = self.gathered.try_send(());
        }
    }

    async fn on_data_channel(&self, channel: Arc<dyn DataChannel>) {
        let _ = self.channels.try_send(channel);
    }
}

impl Rtc {
    /// `stun`: servers that tell a computer its public address. No relay is given, so this way is direct
    /// or nothing.
    async fn new(stun: &[String]) -> Result<Self> {
        let (channels_tx, channels) = mpsc::channel(4);
        let (gathered_tx, gathered) = mpsc::channel(1);
        let connection = PeerConnectionBuilder::new()
            .with_configuration(
                RTCConfigurationBuilder::new()
                    .with_ice_servers(vec![RTCIceServer {
                        urls: stun.to_vec(),
                        ..Default::default()
                    }])
                    .build(),
            )
            .with_handler(Arc::new(Handler {
                channels: channels_tx,
                gathered: gathered_tx,
            }))
            .with_runtime(default_runtime().context("a runtime is built in")?)
            .with_udp_addrs(vec!["0.0.0.0:0".to_owned(), "[::]:0".to_owned()])
            .build()
            .await?;
        Ok(Self {
            connection: Arc::new(connection),
            channels,
            own: None,
            gathered,
        })
    }

    async fn described(&mut self) -> Result<String> {
        // A server that doesn't answer must not stop the addresses there are.
        let _ = timeout(Duration::from_secs(6), self.gathered.recv()).await;
        let description = self
            .connection
            .local_description()
            .await
            .context("no description")?;
        Ok(serde_json::to_string(&description)?)
    }

    pub async fn offer(stun: &[String]) -> Result<(Self, String)> {
        let mut rtc = Self::new(stun).await?;
        rtc.own = Some(rtc.connection.create_data_channel("trial", None).await?);
        let offer = rtc.connection.create_offer(None).await?;
        rtc.connection.set_local_description(offer).await?;
        let text = rtc.described().await?;
        Ok((rtc, text))
    }

    pub async fn answer(stun: &[String], offer: &str) -> Result<(Self, String)> {
        let mut rtc = Self::new(stun).await?;
        let offer: RTCSessionDescription = serde_json::from_str(offer)?;
        rtc.connection.set_remote_description(offer).await?;
        let answer = rtc.connection.create_answer(None).await?;
        rtc.connection.set_local_description(answer).await?;
        let text = rtc.described().await?;
        Ok((rtc, text))
    }

    pub async fn answered(&self, answer: &str) -> Result<()> {
        let answer: RTCSessionDescription = serde_json::from_str(answer)?;
        self.connection.set_remote_description(answer).await?;
        Ok(())
    }

    /// Waits until data can go.
    pub async fn pipe(mut self) -> Result<Pipe> {
        let channel = timeout(CONNECT_WAIT, async {
            let channel = match self.own.take() {
                Some(own) => own,
                None => self.channels.recv().await.context("the connection ended")?,
            };
            // The side that was called may have missed the opening.
            use webrtc::data_channel::RTCDataChannelState::Open;
            loop {
                if channel.ready_state().await? == Open {
                    return Ok(channel);
                }
                match timeout(Duration::from_millis(200), channel.poll()).await {
                    Ok(Some(DataChannelEvent::OnOpen)) => return Ok(channel),
                    Ok(None | Some(DataChannelEvent::OnClose)) => bail!("the connection ended"),
                    _ => {}
                }
            }
        })
        .await
        .context("no connection in time")??;
        let (tx, mut out) = mpsc::channel::<(Channel, Bytes)>(4);
        let (into, rx) = mpsc::channel(64);
        let sender = channel.clone();
        let connection = self.connection.clone();
        tokio::spawn(async move {
            while let Some((_, message)) = out.recv().await {
                // WebRTC keeps order on one channel, so the kind of message needs no tag.
                if sender.send(BytesMut::from(&message[..])).await.is_err() {
                    break;
                }
            }
            tokio::time::sleep(Duration::from_secs(1)).await;
            let _ = connection.close().await;
        });
        tokio::spawn(async move {
            while let Some(event) = channel.poll().await {
                match event {
                    DataChannelEvent::OnMessage(message) => {
                        if into
                            .send((Channel::Live, message.data.freeze()))
                            .await
                            .is_err()
                        {
                            return;
                        }
                    }
                    DataChannelEvent::OnClose => return,
                    _ => {}
                }
            }
        });
        Ok(Pipe {
            tx,
            rx,
            piece: 16 * 1024,
        })
    }
}
