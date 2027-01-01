// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

//! Settings → Voice, "Only my voice": the model that knows a voice, learning the user's from sentences they
//! read aloud, the switch, and forgetting it (`speech/whose.rs`, INVARIANTS.md I-48). Whatever lets another
//! voice through asks first whether it's the person (`identity`): another voice that is learned, and the check
//! going off in any way.

use std::result::Result as Std;

use tauri::ipc::Channel;
use tauri::{AppHandle, Manager, Window};

use super::voice::{for_a_text_box, teller, then_status, while_on, Ears, Listen};
use crate::error::{Error, Result};
use crate::identity::{self, What};
use crate::speech::dictation::{Dictation, Event};
use crate::speech::microphone::Microphone;
use crate::speech::whose::{self, Checked, Learning, Read, Sentence};
use crate::speech::{aloud::Aloud, Speech, Status, Trouble};
use crate::{linked, settings, voice_profile, AppState};

fn said(trouble: Trouble) -> Error {
    Error::Other(trouble.to_string())
}

/// `listen`, with what another voice says told apart where the user wants that, and whether they do. When that
/// can't be done, nobody is listened to.
pub(super) fn only_mine(app: &AppHandle, listen: Listen) -> Result<(Listen, bool)> {
    let speech = app.state::<Speech>().inner().clone();
    if !speech.only_me() {
        return Ok((listen, false));
    }
    let model = whose::model(&speech.own_voice_dir()).map_err(said)?;
    let profile = voice_profile::load(speech.data_dir())?;
    let keep = speech.learns().then(|| whose::keep_in(speech.data_dir()));
    let listen = Box::new(move || {
        let judge = whose::judge(whose::ear(&model)?, profile, keep);
        Ok(Box::new(Checked::new(listen()?, judge)) as Ears)
    });
    Ok((listen, true))
}

/// Download the model that knows a voice.
#[tauri::command]
pub async fn install_own_voice(app: AppHandle) -> Result<Status> {
    while_on(app, Speech::install_own_voice).await
}

/// Delete it. What PM has learned stays, and tells nobody apart any more.
#[tauri::command]
pub async fn remove_own_voice(app: AppHandle) -> Result<Status> {
    if app.state::<Speech>().only_me() {
        identity::confirm(&app, What::Voice).await?;
    }
    then_status(app, |speech| {
        speech.choose_only_me(false)?;
        speech.remove_own_voice()
    })
    .await
}

/// Begin with the first sentence. What PM knows already stays until the last one is read.
#[tauri::command]
pub async fn begin_learning_voice(window: Window) -> Result<()> {
    let app = window.app_handle().clone();
    identity::confirm(&app, What::Voice).await?;
    crate::blocking::spawn_blocking_result("voice", move || {
        for_a_text_box(&app)?;
        whose::model(&app.state::<Speech>().own_voice_dir()).map_err(said)?;
        app.state::<Learning>().begin(window.label());
        Ok(())
    })
    .await
}

/// Forget what was read.
#[tauri::command]
pub fn end_learning_voice(app: AppHandle) {
    app.state::<Learning>().end();
}

/// Open the microphone for one sentence, until `stop_dictation` with the number this returns. How it went is
/// in [`sentence_read`] once that is over.
#[tauri::command]
pub async fn read_sentence(window: Window, on_event: Channel<Event>) -> Result<u64> {
    let app = window.app_handle().clone();
    let tell = teller(&window, on_event);
    crate::blocking::spawn_blocking_result("voice", move || {
        for_a_text_box(&app)?;
        settings::refuse_while_locked(&app.state::<AppState>())?;
        let learning = app.state::<Learning>().inner().clone();
        if !learning.is_on() {
            return Err(Error::Other(
                "That took a while. Begin again with the first sentence, please.".into(),
            ));
        }
        let speech = app.state::<Speech>().inner().clone();
        let model = whose::model(&speech.own_voice_dir()).map_err(said)?;
        app.state::<Aloud>().hush_any();
        let lesson = learning.clone();
        let listen = move || {
            let keep = move |profile| {
                voice_profile::keep(speech.data_dir(), &profile)
                    .map_err(|e| Trouble::Other(e.to_string()))?;
                speech.choose_only_me(true)
            };
            Std::<_, Trouble>::Ok(Sentence::new(whose::ear(&model)?, learning, keep))
        };
        let dictation = app.state::<Dictation>();
        let id = dictation.begin(Microphone::open, listen, None, tell);
        lesson.listens(id);
        Ok(id)
    })
    .await
}

/// How the last sentence went. `None` when PM didn't get to hear it, and it has to begin again.
#[tauri::command]
pub fn sentence_read(app: AppHandle) -> Result<Option<Read>> {
    app.state::<Learning>().take().transpose().map_err(said)
}

/// Leave out what another voice says from now on, or stop that.
#[tauri::command]
pub async fn set_only_my_voice(app: AppHandle, on: bool) -> Result<Status> {
    if !on {
        identity::confirm(&app, What::Voice).await?;
    }
    then_status(app, move |speech| {
        if on {
            // Otherwise PM would listen to nobody from here on.
            whose::model(&speech.own_voice_dir())?;
            voice_profile::load(speech.data_dir()).map_err(|e| Trouble::Other(e.to_string()))?;
        }
        speech.choose_only_me(on)
    })
    .await
}

/// Go on learning the voice from what the person says, or stop that. What was learned stays.
#[tauri::command]
pub async fn set_voice_learning(app: AppHandle, on: bool) -> Result<Status> {
    then_status(app, move |speech| speech.choose_learns(on)).await
}

#[tauri::command]
pub async fn forget_my_voice(app: AppHandle) -> Result<Status> {
    identity::confirm(&app, What::Voice).await?;
    app.state::<Learning>().end();
    let here = app.clone();
    then_status(app, move |_| {
        linked::voice::forget(&here).map_err(|e| Trouble::Other(e.to_string()))
    })
    .await
}
