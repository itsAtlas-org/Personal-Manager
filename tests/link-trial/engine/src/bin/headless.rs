// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

//! The trial without a window, for the simulated network (../../../net/) and for GitHub's computers.
//!
//! ```text
//! headless servers <ip> <folder>   a relay and a STUN server on <ip>
//! headless host <folder>           writes the code to <folder>/code, runs the trial, prints the report
//! headless join <folder>           waits for <folder>/code
//! ```
//!
//! With `TRIAL_SERVERS=<folder>` both use those servers instead of the public ones.
//! `TRIAL_POLICY=relay` allows the relay, and `TRIAL_WAYS=iroh` leaves the other ways out. `TRIAL_HOLD=<seconds>`
//! stays after the report, sends a numbered message ten times a second, and says what arrived.

use std::{
    net::{IpAddr, SocketAddr},
    path::{Path, PathBuf},
    sync::atomic::{AtomicBool, Ordering::Relaxed},
    time::{Duration, Instant},
};

use anyhow::{bail, Context, Result};
use iroh_relay::server::{CertConfig, QuicConfig, RelayConfig, Server, ServerConfig, TlsConfig};
use pm_link::{Channel, Phase};
use pm_link_trial::{Lab, Note};

#[tokio::main]
async fn main() -> Result<()> {
    tracing_subscriber::fmt()
        .with_env_filter(tracing_subscriber::EnvFilter::from_default_env())
        .with_writer(std::io::stderr)
        .init();
    let args: Vec<String> = std::env::args().skip(1).collect();
    let args: Vec<&str> = args.iter().map(String::as_str).collect();
    match args[..] {
        ["servers", ip, folder] => servers(ip.parse()?, folder.into()).await,
        ["host", folder] => side(true, folder.into()).await,
        ["join", folder] => side(false, folder.into()).await,
        _ => bail!("headless servers <ip> <folder> | host <folder> | join <folder>"),
    }
}

async fn servers(ip: IpAddr, folder: PathBuf) -> Result<()> {
    let cert = rcgen::generate_simple_self_signed(vec![ip.to_string()])?;
    let key = rustls::pki_types::PrivatePkcs8KeyDer::from(cert.signing_key.serialize_der());
    let server_config =
        rustls::ServerConfig::builder_with_provider(iroh_relay::tls::default_provider())
            .with_safe_default_protocol_versions()?
            .with_no_client_auth()
            .with_single_cert(vec![cert.cert.der().clone()], key.into())?;
    let mut relay = RelayConfig::new((ip, 80));
    relay.tls = Some(TlsConfig::new(
        (ip, 443),
        CertConfig::Manual { server_config },
    ));
    let mut config = ServerConfig::default();
    config.relay = Some(relay);
    config.quic = Some(QuicConfig::new((ip, 7842)));
    let server = Server::spawn(config).await?;

    let stun = tokio::net::UdpSocket::bind((ip, 3478)).await?;
    tokio::spawn(async move {
        let mut buf = [0u8; 1500];
        while let Ok((n, from)) = stun.recv_from(&mut buf).await {
            if let Some(answer) = stun_answer(&buf[..n], from) {
                let _ = stun.send_to(&answer, from).await;
            }
        }
    });

    std::fs::write(folder.join("cert"), cert.cert.der())?;
    std::fs::write(folder.join("ip"), ip.to_string())?;
    loop {
        let count = server.metrics().server.bytes_sent.get();
        std::fs::write(folder.join("relayed"), count.to_string())?;
        tokio::time::sleep(Duration::from_millis(200)).await;
    }
}

/// A binding request answered with the sender's own address (RFC 8489).
fn stun_answer(ask: &[u8], from: SocketAddr) -> Option<Vec<u8>> {
    const COOKIE: [u8; 4] = 0x2112_A442u32.to_be_bytes();
    if ask.len() < 20 || ask[..2] != [0, 1] || ask[4..8] != COOKIE {
        return None;
    }
    let SocketAddr::V4(from) = from else {
        return None;
    };
    let mut out = vec![1, 1, 0, 12];
    out.extend_from_slice(&ask[4..20]);
    out.extend_from_slice(&[0, 0x20, 0, 8, 0, 1]);
    let [a, b] = from.port().to_be_bytes();
    out.extend_from_slice(&[a ^ COOKIE[0], b ^ COOKIE[1]]);
    out.extend(from.ip().octets().iter().zip(COOKIE).map(|(x, y)| x ^ y));
    Some(out)
}

async fn side(host: bool, folder: PathBuf) -> Result<()> {
    let name = if host { "host" } else { "guest" };
    let began = Instant::now();
    let code = folder.join("code");
    let (lab, mut notes) = if host {
        let (lab, invite, notes) = Lab::host(pm_link_trial::local::config()?).await?;
        std::fs::write(folder.join("code.part"), invite.to_string())?;
        std::fs::rename(folder.join("code.part"), &code)?;
        (lab, notes)
    } else {
        let text = loop {
            match std::fs::read_to_string(&code) {
                Ok(text) => break text,
                Err(_) if began.elapsed() < Duration::from_secs(600) => {
                    tokio::time::sleep(Duration::from_millis(200)).await;
                }
                Err(err) => return Err(err).context("no code"),
            }
        };
        Lab::join(pm_link_trial::local::config()?, &text).await?
    };
    let wait = Duration::from_secs(600);
    loop {
        let note = tokio::time::timeout(wait, notes.recv())
            .await
            .context("the trial takes too long")?
            .context("the trial ended")?;
        eprintln!(
            "{:6.2} {name} {}",
            began.elapsed().as_secs_f64(),
            serde_json::to_string(&note)?
        );
        match note {
            Note::Report { report } => {
                println!("{}", serde_json::to_string_pretty(&report)?);
                break;
            }
            Note::Failed { text } => bail!(text),
            _ => {}
        }
    }
    if let Ok(seconds) = std::env::var("TRIAL_HOLD") {
        hold(&lab, &mut notes, name, seconds.parse()?, &folder).await?;
    }
    lab.close().await;
    Ok(())
}

/// Sends all the time, so that a path that is cut always has something on its way.
async fn hold(
    lab: &Lab,
    notes: &mut tokio::sync::mpsc::Receiver<Note>,
    name: &str,
    seconds: u64,
    folder: &Path,
) -> Result<()> {
    std::fs::write(folder.join(format!("{name}-holds")), "")?;
    let began = Instant::now();
    let end = began + Duration::from_secs(seconds);
    let (mut sent, mut refused, mut got) = (0u64, 0u64, 0u64);
    let open = AtomicBool::new(lab.status().phase == Phase::Open);
    let size = std::env::var("TRIAL_BODY").map_or(Ok(20_000), |n| n.parse())?;
    let body = vec![b'x'; size];
    let changed = folder.join(format!("{name}-changed"));
    while Instant::now() < end {
        if std::fs::remove_file(&changed).is_ok() {
            eprintln!(
                "{:6.2} {name} is told of a new network",
                began.elapsed().as_secs_f64()
            );
            lab.network_changed().await?;
        }
        tokio::select! {
            note = notes.recv() => match note {
                Some(Note::Doc(_)) => got += 1,
                Some(Note::Status { status }) => {
                    open.store(status.phase == Phase::Open, Relaxed);
                    eprintln!(
                        "{:6.2} {name} holds {}",
                        began.elapsed().as_secs_f64(),
                        serde_json::to_string(&status)?
                    );
                }
                Some(_) => {}
                None => bail!("the link ended"),
            },
            () = tokio::time::sleep(Duration::from_millis(20)) => {
                match lab.send_doc(Channel::Live, &body).await {
                    Ok(()) => sent += 1,
                    Err(_) => refused += 1,
                }
            }
        }
    }
    let stats = lab.stats();
    println!(
        "{}",
        serde_json::json!({
            "held": lab.report().held,
            "sent": sent,
            "refused": refused,
            "got": got,
            "relay_while_open": stats.relay_while_open,
            "open": open.load(Relaxed),
        })
    );
    Ok(())
}
