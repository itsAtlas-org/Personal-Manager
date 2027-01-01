// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

//! The computer a simulated phone is linked with (`phone/try/go.mjs`, part `computer`): a real store and the real
//! connection, without a window. It isn't a test by itself, so nothing runs it but that.
//!
//! The two talk through files in the folder `PM_STAND_IN`: this side writes `code`, `digits` and, again and
//! again, `state`; the other one writes `do`, one word of what the person at the computer does next.

use std::path::PathBuf;
use std::time::Duration;

use pm_link::{Channel, DeviceKey, Event, Link, LinkConfig, Net, Phase, Policy};
use serde_json::{json, Value};

use super::super::talk::{LastWord, Talk};
use super::{no_names, note, voice, Side};
use crate::voice_profile;

const WAY: Channel = Channel::Bulk;

async fn send(link: &Link, all: Vec<Vec<u8>>) {
    for message in all {
        if let Err(e) = link.send(WAY, message.into()).await {
            eprintln!("not sent: {e}");
        }
    }
}

/// The texts of the notes on the board.
fn notes(side: &Side) -> Vec<String> {
    let has = side.count("SELECT count(*) FROM mod_kv WHERE key = 'board'") > 0;
    let board = if has { side.board() } else { json!({}) };
    let all = board["widgets"].as_array().cloned().unwrap_or_default();
    all.iter()
        .filter_map(|w: &Value| w["text"].as_str().map(str::to_owned))
        .collect()
}

#[tokio::test]
#[ignore = "the other half is a simulated phone"]
async fn a_computer_for_the_simulated_phone() {
    let dir = PathBuf::from(std::env::var("PM_STAND_IN").unwrap());
    let mut side = Side::new("Study");
    side.task("From the computer", None);
    crate::projects::set_metadata(&side.conn, "Boat shed", None, None, None, None).unwrap();
    crate::milestones::add(
        &side.conn,
        "Boat shed",
        "Paint it",
        Some("2030-05-01".into()),
        None,
    )
    .unwrap();
    side.save(json!([note("c1", "A note from the computer")]));
    let (_, relay, _) = pm_link::checkup(&Net::default()).await.unwrap();
    let config = LinkConfig {
        device: DeviceKey::generate(),
        policy: Policy::DirectOnly,
        net: Net::default(),
    };
    let (link, invite, mut events) = Link::invite(config, relay).await.unwrap();
    std::fs::write(dir.join("code"), invite.to_string()).unwrap();

    crate::secrets::pretend_keychain();
    let mut voice_came = false;
    let (mut paired, mut open, mut early) = (false, false, None::<Vec<u8>>);
    let (mut opened, mut left) = (0, false);
    let mut next = tokio::time::interval(Duration::from_millis(500));
    loop {
        tokio::select! {
            event = events.recv() => match event.expect("the link ended by itself") {
                Event::Status(status) => {
                    println!("{status:?}");
                    let now = status.phase == Phase::Open;
                    opened += i32::from(now && !open);
                    open = now;
                    if !open {
                        (side.talk, early) = (None, None);
                    }
                }
                Event::Paired(peer) => {
                    std::fs::write(dir.join("digits"), &peer.check_number).unwrap();
                    paired = true;
                }
                Event::Message(_, bytes) => match Talk::last_word(&bytes) {
                    Some(LastWord::GaveBack) => break,
                    Some(LastWord::Bye { .. }) => panic!("the phone ended it"),
                    None => match side.talk.as_mut() {
                        Some(talk) => {
                            let heard = talk.hear(&side.conn, &bytes, &mut no_names).unwrap();
                            voice_came |= heard.voice.is_some();
                            send(&link, heard.answers).await;
                        }
                        None => early = Some(bytes.to_vec()),
                    },
                },
                #[allow(unreachable_patterns)]
                _ => {}
            },
            _ = next.tick() => {
                if let Ok(what) = std::fs::read_to_string(dir.join("do")) {
                    std::fs::remove_file(dir.join("do")).unwrap();
                    match what.trim() {
                        "remove" => {
                            left = true;
                            side.talk = None;
                            send(&link, vec![Talk::goodbye(true)]).await;
                        }
                        // It learns a voice, and the person wants one for both.
                        "voice" => {
                            voice_profile::keep(&dir, &voice::tests::read(0, 5)).unwrap();
                            crate::db::set_bool(&side.conn, voice::SHARES, true).unwrap();
                        }
                        title => {
                            side.task(title, None);
                        }
                    }
                }
                if let Some(talk) = side.talk.as_mut() {
                    let mut more = talk.more(&side.conn).unwrap();
                    more.extend(talk.voice(&dir).unwrap());
                    send(&link, more).await;
                }
                let state = json!({
                    "open": open,
                    "opened": opened,
                    "settled": side.talk.as_ref().is_some_and(Talk::is_settled),
                    "tasks": side.titles(),
                    "notes": notes(&side),
                    "voice_came": voice_came,
                    "stones": side.list(
                        "SELECT project_name || ': ' || label || ', ' || coalesce(state, 'open') FROM project_milestones",
                    ),
                });
                std::fs::write(dir.join("state.new"), state.to_string()).unwrap();
                std::fs::rename(dir.join("state.new"), dir.join("state")).unwrap();
            }
        }
        if open && paired && !left && side.talk.is_none() {
            let (mut talk, hello) =
                Talk::start_as(&side.conn, &side.link(), side.name, side.reads_health).unwrap();
            send(&link, vec![hello]).await;
            if let Some(bytes) = early.take() {
                let heard = talk.hear(&side.conn, &bytes, &mut no_names).unwrap();
                send(&link, heard.answers).await;
            }
            side.talk = Some(talk);
        }
    }
    std::fs::write(dir.join("gone"), "").unwrap();
    link.close().await;
}
