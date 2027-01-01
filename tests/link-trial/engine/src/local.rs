// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

//! A trial's settings from the environment, to run it against servers on this computer (bin/headless.rs)
//! in place of the public ones. Not in the app that people get.

use std::path::Path;

use anyhow::Result;
use pm_link::{Net, Policy};

use crate::LabConfig;

pub fn config() -> Result<LabConfig> {
    let mut config = LabConfig::default();
    if let Ok(folder) = std::env::var("TRIAL_SERVERS") {
        let folder = Path::new(&folder);
        let ip = std::fs::read_to_string(folder.join("ip"))?;
        let url: iroh::RelayUrl = format!("https://{ip}").parse()?;
        let cert = std::fs::read(folder.join("cert"))?;
        config.net = Net {
            relays: vec![url.clone()],
            trust: Some(iroh::tls::CaTlsConfig::custom_roots([cert.into()])),
            own_relay: Some(
                iroh::RelayConfig::new(url, Some(iroh_relay::RelayQuicConfig::new(7842))).into(),
            ),
            ..config.net
        };
        config.stun = vec![format!("stun:{ip}:3478")];
    }
    if std::env::var("TRIAL_POLICY").as_deref() == Ok("relay") {
        config.policy = Policy::RelayAllowed;
    }
    if std::env::var("TRIAL_WAYS").as_deref() == Ok("iroh") {
        config.ways.truncate(1);
    }
    Ok(config)
}

/// Leaves the code in the servers' folder, for a script that plays both people.
pub fn hand_over(code: &str) -> Result<()> {
    if let Ok(folder) = std::env::var("TRIAL_SERVERS") {
        std::fs::write(Path::new(&folder).join("code"), code)?;
    }
    Ok(())
}
