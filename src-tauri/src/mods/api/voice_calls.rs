// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

//! Words the person speaks into a mod's own text box (#1268, API 1.9): `voice.status`, `voice.start`,
//! `voice.stop` and the events `voice.heard` and `voice.changed`.
//!
//! **A mod never gets the microphone, or any sound.** It says that a box of its wants words, and PM listens
//! by what the person chose in Settings, under Voice. What comes back is text, and how loud it is for the
//! sign beside the box.
//!
//! **Only the person begins it.** PM's page starts it for a frame only while the press or key that asked for
//! it is fresh ([`PageAction::VoiceStart`] in `ModFrame.tsx`), and only while the Voice mod runs, PM isn't
//! locked and no meeting is recorded (`commands::voice`). It ends when they press something in PM around the
//! frame, by itself after a minute without a word, and with the frame it is for: every event asks
//! [`emit_with`]'s questions again, and one that nobody may hear closes the microphone. Words that were still
//! being worked out when the person left the tab go to PM's own page then, and never to another frame.
//!
//! First party only for now, like the map: `voice.words` is `Never` for every other tier.

use serde::Deserialize;
use serde_json::{json, Value};

use super::calls;
use super::events::{emit_with, Emitted, VOICE_HEARD, VOICE_STATUS_CHANGED};
use super::handlers::{no_args, parse_object};
use super::{Authorised, Host, ModError, PageAction, Reply};
use crate::mods::runtime::Audience;
use crate::mods::voice::{is_on, Switch};
use crate::speech::dictation::Event;

/// `voice.status()` → `{on, others}`: whether the Voice mod runs, so that a box offers a microphone at all, and
/// that [`start`] takes `others`, which older ones refuse.
pub(super) async fn status<H: Host>(
    host: &H,
    auth: &Authorised,
    args: &Value,
) -> Result<Reply, ModError> {
    no_args(args)?;
    let on = calls::read(host, auth, |cx| {
        is_on(cx.conn, Switch::TextBoxes).map_err(calls::internal)
    })
    .await?;
    Ok(Reply::value(json!({ "on": on, "others": true })))
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct StartArgs {
    /// The number of one whose words couldn't be fetched, to ask for them once more.
    #[serde(default)]
    again: Option<u64>,
    /// The page shows the person what another voice said, for them to put in or away. Otherwise PM's own does.
    #[serde(default)]
    others: bool,
}

/// `voice.start({again?, others?})` → `{id, company, live, checked}`: PM listens, and tells this frame alone.
pub(super) fn start(args: &Value) -> Result<Reply, ModError> {
    let StartArgs { again, others } = parse_object(args)?;
    Ok(Reply::Page {
        action: PageAction::VoiceStart,
        args: json!({ "again": again, "others": others }),
    })
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct StopArgs {
    id: u64,
    /// Forget what hasn't come yet.
    #[serde(default)]
    drop: bool,
    /// The words are all there, and the page shows who tidies them up: go on.
    #[serde(default)]
    tidy: bool,
}

/// `voice.stop({id, drop?, tidy?})` → `null`. The last words still come, unless they are to be dropped. PM has
/// them tidied up only for a page that says `tidy` once it was told who does that.
pub(super) fn stop(args: &Value) -> Result<Reply, ModError> {
    let StopArgs { id, drop, tidy } = parse_object(args)?;
    Ok(Reply::Page {
        action: PageAction::VoiceStop,
        args: json!({ "id": id, "drop": drop, "tidy": tidy }),
    })
}

/// Tell the frame of `session` what came of the listening with number `id`. False when there is nobody left
/// who may hear it, and then nobody is listened to either.
pub fn tell_heard<H: Host>(host: &H, session: &str, id: u64, event: &Event) -> bool {
    let told = emit_with(
        host,
        VOICE_HEARD,
        &Audience::Session(session.to_owned()),
        |_| {
            let event = serde_json::to_value(event).map_err(ModError::internal)?;
            Ok(vec![json!({ "id": id, "event": event })])
        },
    );
    // One that a slow frame has no room for is dropped, and the frame is told it missed one.
    told.sent + told.dropped > 0
}

/// Tell every frame that may have words that `voice.status` may answer something else now.
pub fn voice_changed<H: Host>(host: &H) -> Emitted {
    emit_with(host, VOICE_STATUS_CHANGED, &Audience::Everyone, |_| {
        Ok(vec![json!({})])
    })
}
