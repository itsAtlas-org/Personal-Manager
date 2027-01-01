// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

//! ```text
//! link-on-phone look                  what this device's network allows
//! link-on-phone host <folder> <s>     writes the invite to <folder>/code and talks for <s> seconds
//! link-on-phone join <folder> <s>     reads it from there
//! ```
//!
//! Each side sends a number ten times a second and says when the link opened, went away, and for how
//! long nothing arrived. When a file `<folder>/changed` appears, the link is told of another network.

use std::{
    path::PathBuf,
    time::{Duration, Instant},
};

use anyhow::{bail, Context, Result};
use bytes::Bytes;
use pm_link::{Channel, DeviceKey, Event, Link, LinkConfig, Net, Policy};

#[tokio::main]
async fn main() -> Result<()> {
    tracing_subscriber::fmt()
        .with_env_filter(tracing_subscriber::EnvFilter::from_default_env())
        .with_writer(std::io::stderr)
        .init();
    let args: Vec<String> = std::env::args().skip(1).collect();
    let args: Vec<&str> = args.iter().map(String::as_str).collect();
    match args[..] {
        ["look"] => {
            let (seen, ..) = pm_link::checkup(&Net::default()).await?;
            println!("{}", serde_json::to_string(&seen)?);
            Ok(())
        }
        [side @ ("host" | "join"), folder, seconds] => {
            talk(side == "host", folder.into(), seconds.parse()?).await
        }
        _ => bail!("look | host <folder> <seconds> | join <folder> <seconds>"),
    }
}

async fn talk(host: bool, folder: PathBuf, seconds: u64) -> Result<()> {
    let began = Instant::now();
    let at = || format!("{:6.1}", began.elapsed().as_secs_f64());
    let config = LinkConfig {
        device: DeviceKey::generate(),
        policy: Policy::DirectOnly,
        net: Net::default(),
    };
    let (link, mut events) = if host {
        let relay = pm_link::checkup(&config.net).await?.1;
        let (link, invite, events) = Link::invite(config, relay).await?;
        std::fs::write(folder.join("code.part"), invite.to_string())?;
        std::fs::rename(folder.join("code.part"), folder.join("code"))?;
        (link, events)
    } else {
        let code = std::fs::read_to_string(folder.join("code")).context("no invite")?;
        Link::join(config, code.trim().parse()?).await?
    };
    let (mut sent, mut refused, mut got) = (0u64, 0u64, 0u64);
    let mut last = None::<Instant>;
    let mut told = false;
    let mut tick = tokio::time::interval(Duration::from_millis(100));
    let end = began + Duration::from_secs(seconds);
    while Instant::now() < end {
        tokio::select! {
            event = events.recv() => match event {
                Some(Event::Status(s)) => println!("{} {}", at(), serde_json::to_string(&s)?),
                Some(Event::Paired(_)) => println!("{} paired", at()),
                Some(Event::Message(..)) => {
                    got += 1;
                    if let Some(gap) = last.map(|l| l.elapsed()).filter(|g| g.as_millis() > 1500) {
                        println!("{} nothing had arrived for {:.1} s", at(), gap.as_secs_f64());
                    }
                    last = Some(Instant::now());
                }
                Some(Event::Trial(_)) => {}
                None => bail!("the link ended"),
            },
            _ = tick.tick() => {
                if !told && folder.join("changed").exists() {
                    told = true;
                    println!("{} told of another network", at());
                    link.network_changed().await?;
                }
                // While there is no direct path this is refused, which is the point of it.
                match link.send(Channel::Live, Bytes::from(sent.to_string())).await {
                    Ok(()) => sent += 1,
                    Err(_) => refused += 1,
                }
            }
        }
    }
    let quiet = last.map_or(-1.0, |l| l.elapsed().as_secs_f64());
    let stats = link.stats();
    println!(
        "{} end: sent {sent}, refused {refused}, got {got}, the last {quiet:.1} s ago, {}",
        at(),
        serde_json::to_string(&stats)?
    );
    link.close().await;
    Ok(())
}
