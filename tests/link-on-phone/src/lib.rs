// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

//! One end of a link that sends a number ten times a second and says when the link opened, went away, and
//! for how long nothing arrived.

use std::{
    io::Write,
    path::PathBuf,
    time::{Duration, Instant},
};

use anyhow::{bail, Context, Result};
use bytes::Bytes;
use pm_link::{Channel, DeviceKey, Event, Link, LinkConfig, Net, Policy};
use tokio::sync::Notify;

/// Android said that the phone is on another network.
pub static CHANGED: Notify = Notify::const_new();

pub async fn look(out: &mut (impl Write + Send)) -> Result<()> {
    let (seen, ..) = pm_link::checkup(&Net::default()).await?;
    writeln!(out, "{}", serde_json::to_string(&seen)?)?;
    Ok(())
}

pub async fn talk(
    host: bool,
    folder: PathBuf,
    seconds: u64,
    out: &mut (impl Write + Send),
) -> Result<()> {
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
    let mut tick = tokio::time::interval(Duration::from_millis(100));
    let end = began + Duration::from_secs(seconds);
    while Instant::now() < end {
        tokio::select! {
            event = events.recv() => match event {
                Some(Event::Status(s)) => writeln!(out, "{} {}", at(), serde_json::to_string(&s)?)?,
                Some(Event::Paired(_)) => writeln!(out, "{} paired", at())?,
                Some(Event::Message(..)) => {
                    got += 1;
                    if let Some(gap) = last.map(|l| l.elapsed()).filter(|g| g.as_millis() > 1500) {
                        writeln!(out, "{} nothing had arrived for {:.1} s", at(), gap.as_secs_f64())?;
                    }
                    last = Some(Instant::now());
                }
                Some(Event::Trial(_)) => {}
                None => bail!("the link ended"),
            },
            () = CHANGED.notified() => {
                writeln!(out, "{} told of another network", at())?;
                link.network_changed().await?;
            }
            _ = tick.tick() => {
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
    writeln!(
        out,
        "{} end: sent {sent}, refused {refused}, got {got}, the last {quiet:.1} s ago, {}",
        at(),
        serde_json::to_string(&stats)?
    )?;
    link.close().await;
    Ok(())
}

/// The way in from `Main.java`.
#[cfg(target_os = "android")]
mod android {
    use super::*;
    use jni::{
        objects::{JClass, JObject, JString},
        JNIEnv,
    };

    #[no_mangle]
    extern "system" fn Java_org_example_linktrial_Main_start(
        mut env: JNIEnv,
        _: JClass,
        context: JObject,
        folder: JString,
    ) {
        let folder: String = env.get_string(&folder).expect("a folder").into();
        let vm = env.get_java_vm().expect("a machine");
        let context = env.new_global_ref(context).expect("a context");
        // SAFETY: both stay valid until the process ends, and this runs once.
        unsafe {
            ndk_context::initialize_android_context(
                vm.get_java_vm_pointer().cast(),
                context.as_raw().cast(),
            );
        }
        std::mem::forget(context);
        let folder = PathBuf::from(folder);
        let mut out = std::fs::File::create(folder.join("log")).expect("a log");
        let done = tokio::runtime::Runtime::new()
            .expect("a runtime")
            .block_on(async {
                look(&mut out).await?;
                talk(false, folder, 110, &mut out).await
            });
        let _ = writeln!(out, "done: {done:?}");
    }

    #[no_mangle]
    extern "system" fn Java_org_example_linktrial_Main_changed(_: JNIEnv, _: JClass) {
        CHANGED.notify_one();
    }
}
