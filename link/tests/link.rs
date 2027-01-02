// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

//! Two links on this computer, with a relay of the test's own.

use std::{
    net::Ipv4Addr,
    sync::Arc,
    time::{Duration, Instant},
};

use bytes::Bytes;
use iroh_relay::server::{
    testing, CertConfig, QuicConfig, RelayConfig, Server, ServerConfig, TlsConfig,
};
use pm_link::{
    Channel, DeviceKey, Event, Link, LinkConfig, LinkError, Net, Peer, Phase, Policy, Route, Why,
};
use tokio::sync::mpsc;

struct Relay {
    server: Server,
    net: Net,
}

async fn relay() -> Relay {
    let _ = tracing_subscriber::fmt()
        .with_env_filter(tracing_subscriber::EnvFilter::from_default_env())
        .with_test_writer()
        .try_init();
    let (certs, server_config) = testing::self_signed_tls_certs_and_config();
    let mut config = ServerConfig::default();
    let mut relay = RelayConfig::new((Ipv4Addr::LOCALHOST, 0));
    relay.tls = Some(TlsConfig::new(
        (Ipv4Addr::LOCALHOST, 0),
        CertConfig::Manual { server_config },
    ));
    config.relay = Some(relay);
    config.quic = Some(QuicConfig::new((Ipv4Addr::LOCALHOST, 0)));
    let server = Server::spawn(config).await.unwrap();
    let url = format!("https://127.0.0.1:{}", server.https_addr().unwrap().port());
    let net = Net {
        relays: vec![url.parse().unwrap()],
        ask_router: false,
        keep_alive: Duration::from_secs(1),
        trust: Some(iroh::tls::CaTlsConfig::custom_roots(certs)),
        own_relay: Some(
            iroh::RelayConfig::new(
                url.parse().unwrap(),
                Some(iroh_relay::RelayQuicConfig::new(
                    server.quic_addr().unwrap().port(),
                )),
            )
            .into(),
        ),
    };
    Relay { server, net }
}

impl Relay {
    fn config(&self, key: u8, policy: Policy) -> LinkConfig {
        LinkConfig {
            device: DeviceKey::from_bytes([key; 32]),
            policy,
            net: self.net.clone(),
        }
    }
    fn url(&self) -> Option<iroh::RelayUrl> {
        self.net.relays.first().cloned()
    }
}

type Events = mpsc::Receiver<Event>;

async fn until<T>(events: &mut Events, mut want: impl FnMut(Event) -> Option<T>) -> T {
    tokio::time::timeout(Duration::from_secs(40), async {
        loop {
            let event = events.recv().await.expect("the link goes on");
            if let Some(out) = want(event) {
                return out;
            }
        }
    })
    .await
    .expect("in time")
}

async fn phase(events: &mut Events, phase: Phase) -> pm_link::Status {
    until(events, |e| match e {
        Event::Status(s) if s.phase == phase => Some(s),
        _ => None,
    })
    .await
}

async fn message(events: &mut Events) -> Bytes {
    until(events, |e| match e {
        Event::Message(_, m) => Some(m),
        _ => None,
    })
    .await
}

async fn paired(events: &mut Events) -> Peer {
    until(events, |e| match e {
        Event::Paired(p) => Some(p),
        _ => None,
    })
    .await
}

async fn pair(relay: &Relay, a: Policy, b: Policy) -> ((Link, Events, Peer), (Link, Events, Peer)) {
    let (host, invite, mut host_events) =
        Link::invite(relay.config(1, a), relay.url()).await.unwrap();
    let invite = invite.to_string().parse().unwrap();
    let (guest, mut guest_events) = Link::join(relay.config(2, b), invite).await.unwrap();
    let (p, q) = tokio::join!(paired(&mut host_events), paired(&mut guest_events));
    ((host, host_events, p), (guest, guest_events, q))
}

#[tokio::test(flavor = "multi_thread")]
async fn two_devices_pair_and_talk_directly_with_nothing_on_the_relay() {
    let relay = relay().await;
    let ((host, mut he, p), (guest, mut ge, q)) =
        pair(&relay, Policy::DirectOnly, Policy::DirectOnly).await;
    assert_eq!(p.check_number, q.check_number);
    assert_eq!(p.link, q.link);
    assert!(p.host && !q.host);

    let (a, b) = tokio::join!(phase(&mut he, Phase::Open), phase(&mut ge, Phase::Open));
    assert_eq!(
        (a.route, b.route),
        (Some(Route::Direct), Some(Route::Direct))
    );

    let relayed = relay.server.metrics().server.bytes_sent.get();
    let big = Bytes::from(vec![7u8; 3_000_000]);
    for _ in 0..5 {
        host.send(Channel::Bulk, big.clone()).await.unwrap();
    }
    guest
        .send(Channel::Live, Bytes::from_static(b"hello"))
        .await
        .unwrap();
    assert_eq!(&message(&mut he).await[..], b"hello");
    for _ in 0..5 {
        assert_eq!(message(&mut ge).await.len(), big.len());
    }
    for link in [&host, &guest] {
        let stats = link.stats();
        assert!(stats.relay_cut);
        assert_eq!(stats.relay_while_open, Default::default());
        assert!(stats.rtt_ms.unwrap() < 1000.0);
    }
    assert_eq!(
        relay.server.metrics().server.bytes_sent.get(),
        relayed,
        "the relay's own count"
    );
    assert!(matches!(
        host.send(Channel::Live, vec![0; pm_link::MAX_MESSAGE + 1].into())
            .await,
        Err(LinkError::TooLarge(_))
    ));
}

#[tokio::test(flavor = "multi_thread")]
async fn a_link_is_found_again_after_a_restart_and_after_a_pause() {
    let relay = relay().await;
    let ((host, mut he, p), (guest, mut ge, q)) =
        pair(&relay, Policy::DirectOnly, Policy::DirectOnly).await;
    tokio::join!(phase(&mut he, Phase::Open), phase(&mut ge, Phase::Open));

    guest.pause().await.unwrap();
    let away = phase(&mut he, Phase::Looking).await;
    assert_eq!(away.why, Some(Why::OtherPaused));
    phase(&mut ge, Phase::Paused).await;
    assert!(matches!(
        guest.send(Channel::Live, Bytes::from_static(b"x")).await,
        Err(LinkError::NotOpen)
    ));
    guest.resume().await.unwrap();
    tokio::join!(phase(&mut he, Phase::Open), phase(&mut ge, Phase::Open));

    // One that waits for a resting device can rest at once itself.
    host.pause().await.unwrap();
    phase(&mut he, Phase::Paused).await;
    phase(&mut ge, Phase::Looking).await;
    tokio::time::sleep(Duration::from_secs(1)).await;
    guest.pause().await.unwrap();
    tokio::time::timeout(Duration::from_secs(1), phase(&mut ge, Phase::Paused))
        .await
        .expect("it rests");
    host.resume().await.unwrap();
    guest.resume().await.unwrap();
    tokio::join!(phase(&mut he, Phase::Open), phase(&mut ge, Phase::Open));

    // Both apps are closed and opened again, from what they stored.
    host.close().await;
    guest.close().await;
    let (host, mut he) = Link::open(relay.config(1, Policy::DirectOnly), p)
        .await
        .unwrap();
    let (_guest, mut ge) = Link::open(relay.config(2, Policy::DirectOnly), q)
        .await
        .unwrap();
    tokio::join!(phase(&mut he, Phase::Open), phase(&mut ge, Phase::Open));
    host.send(Channel::Live, Bytes::from_static(b"again"))
        .await
        .unwrap();
    assert_eq!(&message(&mut ge).await[..], b"again");
}

#[tokio::test(flavor = "multi_thread")]
async fn a_device_that_vanished_is_replaced_at_once_when_it_calls_again() {
    let relay = relay().await;
    let ((_host, mut he, _), (guest, mut ge, q)) =
        pair(&relay, Policy::DirectOnly, Policy::DirectOnly).await;
    tokio::join!(phase(&mut he, Phase::Open), phase(&mut ge, Phase::Open));
    // No goodbye: the task is gone and its socket with it.
    drop(guest);
    let (_guest, mut ge) = Link::open(relay.config(2, Policy::DirectOnly), q)
        .await
        .unwrap();
    tokio::join!(phase(&mut he, Phase::Open), phase(&mut ge, Phase::Open));
}

/// The other half, a path that did die, needs two networks: see net/try.sh of the trial.
#[tokio::test(flavor = "multi_thread")]
async fn a_change_of_network_that_the_path_survives_costs_nothing() {
    let relay = relay().await;
    let ((host, mut he, _), (_guest, mut ge, _)) =
        pair(&relay, Policy::DirectOnly, Policy::DirectOnly).await;
    tokio::join!(phase(&mut he, Phase::Open), phase(&mut ge, Phase::Open));
    let mut seen = host.watch();
    seen.mark_unchanged();
    host.network_changed().await.unwrap();
    let news = tokio::time::timeout(Duration::from_secs(3), seen.changed()).await;
    assert!(news.is_err(), "{:?}", host.status());
    host.send(Channel::Live, Bytes::from_static(b"still here"))
        .await
        .unwrap();
    assert_eq!(&message(&mut ge).await[..], b"still here");
}

#[tokio::test(flavor = "multi_thread")]
async fn the_stricter_wish_decides() {
    let relay = relay().await;
    let ((host, mut he, _), (guest, mut ge, _)) =
        pair(&relay, Policy::RelayAllowed, Policy::DirectOnly).await;
    let (a, b) = tokio::join!(phase(&mut he, Phase::Open), phase(&mut ge, Phase::Open));
    assert_eq!(
        (a.policy, b.policy),
        (Some(Policy::DirectOnly), Some(Policy::DirectOnly))
    );
    assert!(host.stats().relay_cut && guest.stats().relay_cut);

    guest.set_policy(Policy::RelayAllowed).await.unwrap();
    for events in [&mut he, &mut ge] {
        until(events, |e| match e {
            Event::Status(s)
                if s.phase == Phase::Open && s.policy == Some(Policy::RelayAllowed) =>
            {
                Some(())
            }
            _ => None,
        })
        .await;
    }
}

#[tokio::test(flavor = "multi_thread")]
async fn an_invite_works_once_and_only_with_its_secret() {
    let relay = relay().await;
    let (_host, invite, mut he) = Link::invite(relay.config(1, Policy::DirectOnly), relay.url())
        .await
        .unwrap();

    // Somebody who knows where the link is, and not its secret.
    let mut forged = invite.clone();
    forged.forge_secret_for_tests();
    let (_thief, mut te) = Link::join(relay.config(3, Policy::DirectOnly), forged)
        .await
        .unwrap();
    until(&mut te, |e| match e {
        Event::Status(s) if s.why == Some(Why::Refused) => Some(()),
        Event::Paired(_) => panic!("paired without the secret"),
        _ => None,
    })
    .await;

    let (guest, mut ge) = Link::join(relay.config(2, Policy::DirectOnly), invite.clone())
        .await
        .unwrap();
    tokio::join!(paired(&mut he), paired(&mut ge));

    // The right invite, a second time, while the right device is away: an open link can't even be
    // called, because its line to the relay is cut.
    guest.pause().await.unwrap();
    phase(&mut ge, Phase::Paused).await;
    let (_late, mut le) = Link::join(relay.config(4, Policy::DirectOnly), invite)
        .await
        .unwrap();
    until(&mut le, |e| match e {
        Event::Status(s) if s.why == Some(Why::Refused) => Some(()),
        Event::Paired(_) => panic!("an invite worked twice"),
        _ => None,
    })
    .await;
}

#[tokio::test(flavor = "multi_thread")]
async fn without_a_helper_the_invite_says_where_to_call() {
    let config = |key| LinkConfig {
        device: DeviceKey::from_bytes([key; 32]),
        policy: Policy::DirectOnly,
        net: Net {
            relays: vec![],
            ask_router: false,
            keep_alive: Duration::from_secs(1),
            trust: None,
            own_relay: None,
        },
    };
    let (host, invite, mut he) = Link::invite(config(1), None).await.unwrap();
    let (_guest, mut ge) = Link::join(config(2), invite).await.unwrap();
    tokio::join!(phase(&mut he, Phase::Open), phase(&mut ge, Phase::Open));
    host.send(Channel::Live, Bytes::from_static(b"no helper"))
        .await
        .unwrap();
    assert_eq!(&message(&mut ge).await[..], b"no helper");
}

/// Small messages don't wait behind a large file.
#[tokio::test(flavor = "multi_thread")]
async fn a_keystroke_overtakes_a_file() {
    let relay = relay().await;
    let ((host, mut he, _), (guest, mut ge, _)) =
        pair(&relay, Policy::DirectOnly, Policy::DirectOnly).await;
    tokio::join!(phase(&mut he, Phase::Open), phase(&mut ge, Phase::Open));
    let host = Arc::new(host);
    let sender = host.clone();
    let file = tokio::spawn(async move {
        for _ in 0..40 {
            sender
                .send(Channel::Bulk, vec![1u8; 2_000_000].into())
                .await
                .unwrap();
        }
    });
    tokio::time::sleep(Duration::from_millis(50)).await;
    let began = Instant::now();
    host.send(Channel::Live, Bytes::from_static(b"key"))
        .await
        .unwrap();
    let mut files = 0;
    until(&mut ge, |e| match e {
        Event::Message(Channel::Live, _) => Some(()),
        Event::Message(Channel::Bulk, _) => {
            files += 1;
            None
        }
        _ => None,
    })
    .await;
    assert!(
        files < 40,
        "the key came after {files} pieces, {:?}",
        began.elapsed()
    );
    file.abort();
    drop(guest);
}
