// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

//! What this device's own list of networks says, without asking anybody: whether a VPN is on, and whether a
//! private network such as NordVPN's Meshnet or Tailscale is. Both change what a link can do, and a person who
//! reads why it doesn't connect should read that too.

use std::{collections::BTreeSet, net::IpAddr};

use serde::{Deserialize, Serialize};

/// No address and no name of a network in it: it can be shown and passed on.
#[derive(Clone, Copy, Debug, Default, PartialEq, Eq, Serialize, Deserialize)]
pub struct Around {
    /// Traffic goes through a tunnel, which nearly always is a VPN.
    pub vpn: bool,
    /// Two devices that are both in such a network reach each other through it, wherever they are.
    pub mesh: bool,
}

/// How the systems call what a VPN makes. Windows gives the name that the VPN chose itself.
const TUNNELS: [&str; 13] = [
    "tun",
    "utun",
    "tap",
    "wg",
    "ppp",
    "ipsec",
    "nordlynx",
    "nordtun",
    "proton",
    "tailscale",
    "zt",
    "wt",
    "mullvad",
];

fn is_tunnel(name: &str) -> bool {
    let name = name.to_ascii_lowercase();
    name.contains("vpn") || TUNNELS.iter().any(|t| name.starts_with(t))
}

/// 100.64.0.0/10. Meshnet and Tailscale take their addresses from it. So do mobile networks, whose own
/// connection is no tunnel.
fn is_shared(ip: &IpAddr) -> bool {
    matches!(ip, IpAddr::V4(ip) if ip.octets()[0] == 100 && ip.octets()[1] & 0xc0 == 64)
}

fn leads_out(ip: &IpAddr) -> bool {
    match ip {
        IpAddr::V4(ip) => !ip.is_loopback() && !ip.is_link_local(),
        IpAddr::V6(ip) => !ip.is_loopback() && ip.segments()[0] & 0xffc0 != 0xfe80,
    }
}

fn networks() -> Vec<(String, Vec<IpAddr>)> {
    let all = netdev::get_interfaces().into_iter();
    all.filter(|i| i.is_up())
        .map(|i| {
            let v4 = i.ipv4.iter().map(|a| IpAddr::V4(a.addr()));
            let v6 = i.ipv6.iter().map(|a| IpAddr::V6(a.addr()));
            let ips = v4.chain(v6).filter(leads_out).collect();
            (i.friendly_name.unwrap_or(i.name), ips)
        })
        .collect()
}

fn read(networks: &[(String, Vec<IpAddr>)]) -> Around {
    let tunnels = networks.iter().filter(|(name, _)| is_tunnel(name));
    let ips: Vec<&IpAddr> = tunnels.flat_map(|(_, ips)| ips).collect();
    Around {
        vpn: ips.iter().any(|ip| ip.is_ipv4() && !is_shared(ip)),
        mesh: ips.iter().any(|ip| is_shared(ip)),
    }
}

/// Looks at the list once.
pub fn around() -> Around {
    read(&networks())
}

/// The addresses of this device's own networks. It has another set after another Wi-Fi, a VPN that came or
/// went, or a cable.
pub(crate) fn own_addresses() -> BTreeSet<IpAddr> {
    networks().into_iter().flat_map(|(_, ips)| ips).collect()
}

#[cfg(test)]
mod tests {
    use super::*;

    fn with(networks: &[(&str, &str)]) -> Around {
        let all = networks.iter().map(|(name, ip)| {
            let ip: IpAddr = ip.parse().unwrap();
            (name.to_string(), vec![ip])
        });
        read(&all.collect::<Vec<_>>())
    }

    #[test]
    fn a_vpn_and_a_private_network_are_told_apart() {
        let none = Around::default();
        let (vpn, mesh) = (Around { vpn: true, ..none }, Around { mesh: true, ..none });
        assert_eq!(with(&[("wlan0", "192.168.1.5")]), none);
        // A mobile network that shares its addresses among its customers.
        assert_eq!(with(&[("rmnet_data1", "100.71.3.9")]), none);
        assert_eq!(with(&[("wlan0", "192.168.1.5"), ("tun0", "10.5.0.2")]), vpn);
        assert_eq!(with(&[("NordLynx", "10.5.0.2")]), vpn);
        assert_eq!(
            with(&[("Ethernet", "10.1.0.2"), ("nordlynx", "100.90.1.2")]),
            mesh
        );
        assert_eq!(with(&[("tailscale0", "100.101.1.2")]), mesh);
        let both = Around {
            vpn: true,
            mesh: true,
        };
        assert_eq!(with(&[("tun0", "10.5.0.2"), ("tun1", "100.90.1.2")]), both);
        // Every Mac has some of these, without an address of the older kind.
        assert_eq!(with(&[("utun3", "fd00::7")]), none);
    }
}
