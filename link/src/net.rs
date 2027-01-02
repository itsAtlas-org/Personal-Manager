// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

//! The network around a device: which relays there are, and what this connection to the internet allows.

use std::{net::SocketAddr, time::Duration};

use iroh::{
    dns::DnsResolver,
    endpoint::{presets, Endpoint, NetReportConfig, PortmapperConfig},
    RelayMode, RelayUrl,
};
use serde::{Deserialize, Serialize};

use crate::link::LinkError;

/// How a device reaches the internet and its relays.
#[derive(Clone, Debug)]
pub struct Net {
    /// Where two devices can meet, the preferred first.
    pub relays: Vec<RelayUrl>,
    /// Ask the router to keep a door open (UPnP, PCP, NAT-PMP). It helps behind some routers. macOS may
    /// ask for permission to look at the local network.
    pub ask_router: bool,
    /// How often a quiet connection says that it is still there. Longer saves a phone's battery and
    /// notices a drop later.
    pub keep_alive: Duration,
    /// A relay of the test's own.
    #[cfg(feature = "trial")]
    pub trust: Option<iroh::tls::CaTlsConfig>,
    /// That relay in full, with the port of its address discovery.
    #[cfg(feature = "trial")]
    pub own_relay: Option<iroh::RelayMap>,
}

impl Default for Net {
    fn default() -> Self {
        Self {
            relays: known_relays(),
            ask_router: true,
            keep_alive: Duration::from_secs(5),
            #[cfg(feature = "trial")]
            trust: None,
            #[cfg(feature = "trial")]
            own_relay: None,
        }
    }
}

/// The public relays that iroh's makers run.
pub fn known_relays() -> Vec<RelayUrl> {
    RelayMode::Default.relay_map().urls()
}

impl Net {
    pub(crate) fn relay_mode(&self, relays: &[RelayUrl]) -> RelayMode {
        if relays.is_empty() {
            return RelayMode::Disabled;
        }
        #[cfg(feature = "trial")]
        if let Some(map) = &self.own_relay {
            return RelayMode::Custom(map.clone());
        }
        RelayMode::custom(relays.iter().cloned())
    }

    pub(crate) fn builder(&self) -> iroh::endpoint::Builder {
        // `Minimal`, not `N0`: no directory. Both devices know from the invite where they meet, so
        // nobody is told where a key can be found.
        let builder = Endpoint::builder(presets::Minimal)
            .portmapper_config(if self.ask_router {
                PortmapperConfig::default()
            } else {
                PortmapperConfig::Disabled
            })
            .net_report_config(NetReportConfig::default())
            // iroh would ask public name servers when this device's own don't answer. Only the device's own
            // learn which relay is looked up.
            .dns_resolver(
                DnsResolver::builder()
                    .with_system_defaults()
                    .disable_fallback()
                    .build(),
            );
        #[cfg(feature = "trial")]
        if let Some(trust) = &self.trust {
            return builder.ca_tls_config(trust.clone());
        }
        builder
    }
}

/// What this connection to the internet allows. No address in it: it can be shown and passed on.
#[derive(Clone, Debug, Default, Serialize, Deserialize)]
pub struct Checkup {
    /// A relay answered.
    pub online: bool,
    /// Direct connections need UDP. Some offices and hotels block it.
    pub udp: bool,
    pub ipv4: bool,
    pub ipv6: bool,
    /// The router gives out another door for every place it talks to. Two such routers can't be joined.
    pub changing_doors: Option<bool>,
    /// The nearest relay and how far away it is.
    pub relay: Option<String>,
    pub relay_ms: Option<u64>,
    /// How many addresses this device can offer another one.
    pub addresses: usize,
}

/// Looks at the network once. It reaches the relays and nothing else.
pub async fn checkup(net: &Net) -> Result<(Checkup, Option<RelayUrl>, Vec<SocketAddr>), LinkError> {
    let endpoint = net
        .builder()
        .relay_mode(net.relay_mode(&net.relays))
        .bind()
        .await
        .map_err(|e| LinkError::Network(e.to_string()))?;
    let online = tokio::time::timeout(Duration::from_secs(12), endpoint.online())
        .await
        .is_ok();
    // The first report may come before every relay has answered.
    tokio::time::sleep(Duration::from_millis(if online { 1500 } else { 0 })).await;
    let addr = endpoint.addr();
    let addrs: Vec<_> = addr.ip_addrs().copied().collect();
    let relay = addr.relay_urls().next().cloned();
    let own = crate::around::own_addresses();
    #[cfg_attr(not(feature = "trial"), allow(unused_mut))]
    let mut out = Checkup {
        online,
        // The relay said over UDP from where it sees this device.
        udp: addrs.iter().any(|a| !own.contains(&a.ip())),
        addresses: addrs.len(),
        relay: relay.as_ref().and_then(|r| r.host_str().map(str::to_owned)),
        ..Checkup::default()
    };
    // iroh still calls these details unstable, so PM itself does without them.
    #[cfg(feature = "trial")]
    use iroh::Watcher;
    #[cfg(feature = "trial")]
    if let Some(report) = endpoint.net_report().get() {
        out.ipv4 = report.udp_v4;
        out.ipv6 = report.udp_v6;
        out.udp = report.udp_v4 || report.udp_v6;
        out.changing_doors = report.mapping_varies_by_dest_ipv4;
        out.relay_ms = relay
            .as_ref()
            .and_then(|url| {
                report
                    .relay_latency
                    .iter()
                    .filter(|(_, u, _)| *u == url)
                    .map(|(_, _, d)| d)
                    .min()
            })
            .map(|d| u64::try_from(d.as_millis()).unwrap_or(u64::MAX));
    }
    endpoint.close().await;
    Ok((out, relay, addrs))
}
