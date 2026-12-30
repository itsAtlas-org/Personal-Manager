// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

//! Settings → Voice (#1268): what of the speech engine is on this computer, its download, and "Try it on
//! this computer". A command that begins something returns at once with how things stand, and the page
//! asks [`voice_status`] again until it has ended. Then speaking into a text box: [`start_dictation`],
//! and [`start_mod_dictation`] for one in a mod's page, open the microphone, and only while the Voice mod runs.

use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Arc, OnceLock};

use serde::Serialize;
use tauri::ipc::Channel;
use tauri::{AppHandle, Manager, Webview, Window};

use crate::daily_limit::{self, LimitView};
use crate::error::{Error, Result};
use crate::llm_gateway::{self, CloudProvider, KeyPresence};
use crate::mods;
use crate::mods::voice::{self, Switch};
use crate::openrouter::{self, SpeechModel};
use crate::secret::Secret;
use crate::speech::cloud::{said, Bill, Book, By, Live, Pieces, Way};
use crate::speech::dictation::{Dictation, Event, Listener};
use crate::speech::microphone::Microphone;
use crate::speech::recorder::{self, Recorder};
use crate::speech::{Speech, Status, Trouble};
use crate::AppState;
use crate::{elevenlabs_speech, openai_speech, secrets};

/// Do `what` off the async runtime, and say how things stand after it.
async fn then_status(
    app: AppHandle,
    what: impl FnOnce(&Speech) -> std::result::Result<(), Trouble> + Send + 'static,
) -> Result<Status> {
    tauri::async_runtime::spawn_blocking(move || {
        let speech = app.state::<Speech>();
        what(&speech).map_err(|trouble| Error::Other(trouble.to_string()))?;
        Ok(speech.status())
    })
    .await
    .map_err(|e| Error::Other(format!("speech task panicked: {e}")))?
}

/// The same, for what there is only a use for while the Voice or the Meetings mod runs.
async fn while_on(
    app: AppHandle,
    what: impl FnOnce(&Speech) -> std::result::Result<(), Trouble> + Send + 'static,
) -> Result<Status> {
    let asked = app.clone();
    crate::blocking::spawn_blocking_result("voice", move || {
        voice::require_either(&asked.state::<AppState>())
    })
    .await?;
    then_status(app, what).await
}

#[tauri::command]
pub async fn voice_status(app: AppHandle) -> Result<Status> {
    then_status(app, |_| Ok(())).await
}

/// Download the speech engine and `model`, or what of them is missing.
#[tauri::command]
pub async fn install_voice(app: AppHandle, model: String) -> Result<Status> {
    while_on(app, move |speech| speech.install(&model)).await
}

/// Delete `model` from this computer, and the engine with the last one.
#[tauri::command]
pub async fn remove_voice(app: AppHandle, model: String) -> Result<Status> {
    then_status(app, move |speech| speech.remove(&model)).await
}

#[tauri::command]
pub async fn try_voice(app: AppHandle) -> Result<Status> {
    while_on(app, Speech::try_it).await
}

/// Stop the download or the try.
#[tauri::command]
pub async fn stop_voice(app: AppHandle) -> Result<Status> {
    then_status(app, |speech| {
        speech.stop();
        Ok(())
    })
    .await
}

#[tauri::command]
pub async fn set_voice_model(app: AppHandle, model: String) -> Result<Status> {
    then_status(app, move |speech| speech.choose_model(&model)).await
}

#[tauri::command]
pub async fn set_voice_language(app: AppHandle, language: String) -> Result<Status> {
    then_status(app, move |speech| speech.choose_language(&language)).await
}

/// Whether PM's text boxes have a microphone: the Voice mod runs.
#[tauri::command]
pub async fn voice_input_on(app: AppHandle) -> Result<bool> {
    crate::blocking::spawn_blocking_result("voice", move || {
        voice::is_on(&*app.state::<AppState>().conn()?, Switch::TextBoxes)
    })
    .await
}

/// Who turns speech into words from now on. A company needs its key first, so that nobody finds out in the
/// middle of a sentence.
#[tauri::command]
pub async fn set_voice_by(app: AppHandle, by: By) -> Result<Status> {
    let asked = app.clone();
    let before = app.state::<Speech>().by();
    crate::blocking::spawn_blocking_result("voice", move || {
        by.company().map_or(Ok(()), |company| {
            llm_gateway::speech_key(&asked, company).map(drop)
        })
    })
    .await?;
    if by == By::OpenRouter && app.state::<Speech>().cloud_model().is_none() {
        // So that it works from now on; the page lists the others.
        let models = openrouter::list_speech_models().await?;
        let first = first_choice(&models).ok_or_else(|| {
            Error::Other(
                "OpenRouter offers no speech model with zero data retention right now.".into(),
            )
        })?;
        let first = first.id.clone();
        then_status(app.clone(), move |speech| speech.choose_cloud_model(&first)).await?;
    }
    then_status(app, move |speech| {
        // The list may take a while, and whoever chose again in the meantime meant that.
        if speech.by() == before {
            speech.choose_by(by)
        } else {
            Ok(())
        }
    })
    .await
}

/// The model PM takes when the user hasn't chosen: the first of these that OpenRouter offers with zero
/// retention, best known first, or whichever comes first in its list.
fn first_choice(models: &[SpeechModel]) -> Option<&SpeechModel> {
    const KNOWN: [&str; 6] = [
        "/gpt-transcribe",
        "/nova-3",
        "/scribe",
        "/voxtral",
        "/whisper-large-v3",
        "/chirp",
    ];
    KNOWN
        .iter()
        .find_map(|known| models.iter().find(|m| m.id.contains(known)))
        .or(models.first())
}

/// OpenRouter's speech models that keep nothing of what they are sent.
#[tauri::command]
pub async fn voice_cloud_models() -> Result<Vec<SpeechModel>> {
    openrouter::list_speech_models().await
}

#[tauri::command]
pub async fn set_voice_cloud_model(app: AppHandle, model: String) -> Result<Status> {
    then_status(app, move |speech| speech.choose_cloud_model(&model)).await
}

/// What Settings shows of a key that only speech uses: whether there is one, never the key itself (AGENTS
/// rule 5), and the daily limit for its company.
#[derive(Serialize)]
pub struct VoiceKey {
    key: KeyPresence,
    limit: LimitView,
}

/// ElevenLabs' key. The other companies answer chats too, so theirs are under AI & Models.
#[tauri::command]
pub async fn voice_key(app: AppHandle) -> Result<VoiceKey> {
    crate::blocking::spawn_blocking_result("voice", move || {
        // The keychain before the database guard. One that can't be read never fails the command.
        let key = match secrets::get_elevenlabs_key() {
            Ok(Some(_)) => KeyPresence::Present,
            Ok(None) => KeyPresence::Absent,
            Err(_) => KeyPresence::Unreadable,
        };
        let state = app.state::<AppState>();
        let conn = state.conn()?;
        let limit = daily_limit::view_now(&conn, CloudProvider::ElevenLabs, false);
        Ok(VoiceKey { key, limit })
    })
    .await
}

/// Keep ElevenLabs' key, once ElevenLabs has said that it may turn speech into words. No sound is sent for
/// that and nothing is charged.
#[tauri::command]
pub async fn save_voice_key(key: String) -> Result<()> {
    let key = Secret::from(key.trim().to_owned());
    let tried = key.clone();
    crate::blocking::spawn_blocking_result("voice", move || {
        let held = |k: &str| {
            llm_gateway::is_a_stored_key_of_another_provider(CloudProvider::ElevenLabs, k)
                || secrets::is_the_web_search_key(k)
        };
        // Before anything is sent: another company's key must not go to this one.
        if !elevenlabs_speech::well_formed(tried.expose()) || held(tried.expose()) {
            return Err(Error::Other(
                "Not saved. That doesn't look like an ElevenLabs key. Copy it again from \
                 elevenlabs.io, under API keys."
                    .into(),
            ));
        }
        Ok(())
    })
    .await?;
    elevenlabs_speech::check(key.expose()).await.map_err(|e| {
        Error::Other(format!(
            "Not saved. {}",
            said(CloudProvider::ElevenLabs, &e)
        ))
    })?;
    crate::blocking::spawn_blocking_result("voice", move || {
        secrets::set_elevenlabs_key(key.expose())
    })
    .await
}

/// Forget ElevenLabs' key. Whoever had chosen it is back on this computer's own model: without a key nothing
/// would be written down at all.
#[tauri::command]
pub async fn clear_voice_key(app: AppHandle) -> Result<Status> {
    crate::blocking::spawn_blocking_result("voice", secrets::clear_elevenlabs_key).await?;
    then_status(app, |speech| match speech.by() {
        By::ElevenLabs => speech.choose_by(By::Here),
        _ => Ok(()),
    })
    .await
}

/// Puts what speech cost in the log of the vault that is open now, and in no other.
fn book(app: &AppHandle) -> Book {
    let app = app.clone();
    let epoch = app.state::<AppState>().store_epoch();
    Arc::new(move |bill: Bill| {
        let state = app.state::<AppState>();
        let Ok(conn) = state.conn() else { return };
        if state.check_same_vault(epoch).is_ok() {
            super::log_usage(&conn, "speech", Some(&bill.model), &bill.usage, &bill.meta);
        }
    })
}

type Ears = Box<dyn Listener>;
type Listen = Box<dyn FnOnce() -> std::result::Result<Ears, Trouble> + Send>;

/// What will turn speech into words, by the user's choice. Everything that can be missing is asked for
/// here, before the microphone opens; what takes a while is left to the function it returns.
fn ears(app: &AppHandle) -> Result<Listen> {
    let speech = app.state::<Speech>().inner().clone();
    let by = speech.by();
    let Some(company) = by.company() else {
        speech
            .require_here()
            .map_err(|trouble| Error::Other(trouble.to_string()))?;
        return Ok(Box::new(move || Ok(Box::new(speech.listen()?) as Ears)));
    };
    let key = llm_gateway::speech_key(app, company)?;
    let book = book(app);
    let language = speech.cloud_language();
    if let Some(protocol) = by.live() {
        return Ok(Box::new(move || {
            Ok(Box::new(Live::open(protocol, &key, language.as_deref(), book)?) as Ears)
        }));
    }
    let way = way(app, company, key)?;
    Ok(Box::new(move || {
        Ok(Box::new(Pieces::new(way, book)) as Ears)
    }))
}

/// How `company` is sent a piece of sound at a time.
fn way(app: &AppHandle, company: CloudProvider, key: Secret) -> Result<Way> {
    let speech = app.state::<Speech>().inner().clone();
    let model = match company {
        CloudProvider::OpenAi => openai_speech::FILES_MODEL.to_owned(),
        CloudProvider::ElevenLabs => elevenlabs_speech::FILES_MODEL.to_owned(),
        _ => speech.cloud_model().ok_or_else(|| {
            Error::Other(
                "Choose one of OpenRouter's speech models in Settings, under Voice.".into(),
            )
        })?,
    };
    Ok(Way {
        by: company,
        key,
        model,
        language: speech.cloud_language(),
        still: {
            let app = app.clone();
            Arc::new(move || {
                app.state::<Speech>().by().company() == Some(company)
                    && llm_gateway::speech_key(&app, company).is_ok()
            })
        },
    })
}

/// The same choice, for sound that is already here: a company gets it as a recording.
fn late_ears(app: &AppHandle) -> Result<Listen> {
    let Some(company) = app.state::<Speech>().by().company() else {
        return ears(app);
    };
    let way = way(app, company, llm_gateway::speech_key(app, company)?)?;
    let book = book(app);
    Ok(Box::new(move || {
        Ok(Box::new(Pieces::new(way, book)) as Ears)
    }))
}

/// Whether there is anything to write a meeting down with.
pub(super) fn can_hear(app: &AppHandle) -> Result<()> {
    ears(app).map(drop)
}

/// What turns a meeting into words, by the same choice. A company is sent it in pieces: nobody waits for
/// the words, and that way they cost the least.
pub(super) fn long_ears(app: &AppHandle) -> std::result::Result<recorder::Ears, Trouble> {
    let speech = app.state::<Speech>().inner().clone();
    let Some(company) = speech.by().company() else {
        return Ok(recorder::Ears {
            listener: Box::new(speech.listen()?),
            paid: false,
        });
    };
    let way = llm_gateway::speech_key(app, company)
        .and_then(|key| way(app, company, key))
        .map_err(|e| Trouble::Other(e.to_string()))?;
    Ok(recorder::Ears {
        listener: Box::new(Pieces::one_by_one(way, book(app))),
        paid: true,
    })
}

/// What the page needs to know of the listening it began.
#[derive(Serialize)]
pub struct Begun {
    id: u64,
    /// The company that hears it, or `None` when it stays on this computer.
    company: Option<&'static str>,
    /// Whether words come while somebody speaks.
    live: bool,
}

fn for_a_text_box(app: &AppHandle) -> Result<()> {
    voice::require_on(&app.state::<AppState>(), Switch::TextBoxes)?;
    if app.state::<Recorder>().is_on() {
        return Err(Error::Other(
            "PM is recording a meeting. Stop that first to speak into a text box.".into(),
        ));
    }
    Ok(())
}

/// Open the microphone, or with the number of one whose words couldn't be fetched ask for those again, by
/// whatever the user has chosen now and with the microphone closed.
fn listen(
    app: &AppHandle,
    again: Option<u64>,
    tell: impl Fn(Event) -> bool + Send + 'static,
) -> Result<Begun> {
    for_a_text_box(app)?;
    let by = app.state::<Speech>().by();
    let dictation = app.state::<Dictation>();
    let id = match again {
        None => dictation.begin(Microphone::open, ears(app)?, tell),
        Some(id) => dictation
            .again(id, late_ears(app)?, tell)
            .ok_or_else(|| Error::Other("PM no longer has what you said.".into()))?,
    };
    Ok(Begun {
        id,
        company: by.company().map(CloudProvider::display_name),
        live: again.is_none() && (by == By::Here || by.live().is_some()),
    })
}

/// Open the microphone and send the words to the window that asked, until [`stop_dictation`] or
/// [`drop_dictation`] with the number this returns.
#[tauri::command]
pub async fn start_dictation(window: Window, on_event: Channel<Event>) -> Result<Begun> {
    let app = window.app_handle().clone();
    let tell = teller(&window, on_event);
    crate::blocking::spawn_blocking_result("voice", move || listen(&app, None, tell)).await
}

/// Ask again for the words of what the one with number `id` couldn't send. The microphone stays closed.
#[tauri::command]
pub async fn retry_dictation(window: Window, id: u64, on_event: Channel<Event>) -> Result<Begun> {
    let app = window.app_handle().clone();
    let tell = teller(&window, on_event);
    crate::blocking::spawn_blocking_result("voice", move || listen(&app, Some(id), tell)).await
}

/// Listen for a text box in a mod's page (`voice.start`): the same, but the words go to the frame of
/// `session` as `voice.heard`. PM's page calls it once the dispatcher has allowed the call and the user has
/// just pressed something; `again` is a number that frame was given. `on_left` hears what is still to come
/// when the user has left that frame ([`leave_dictation`]).
#[tauri::command]
pub async fn start_mod_dictation(
    webview: Webview,
    session: String,
    again: Option<u64>,
    on_left: Channel<Event>,
) -> Result<Begun> {
    mods::main_only(&webview)?;
    let app = webview.app_handle().clone();
    crate::blocking::spawn_blocking_result("voice", move || {
        // What is told says whose it is, and nothing is told before that is known.
        let number = Arc::new(OnceLock::new());
        let left = AtomicBool::new(false);
        let tell = {
            let (app, number) = (app.clone(), number.clone());
            move |event| {
                at_work(&app, &event);
                let id = *number.wait();
                if app.state::<Dictation>().was_left(id) {
                    // The frame may come back into view before it goes. For it this one is over.
                    if !left.swap(true, Ordering::SeqCst) {
                        let (why, again) = (None, None);
                        mods::api::tell_heard(&app, &session, id, &Event::Over { why, again });
                    }
                    return on_left.send(event).is_ok();
                }
                mods::api::tell_heard(&app, &session, id, &event)
            }
        };
        let begun = listen(&app, again, tell)?;
        let _ = number.set(begun.id);
        Ok(begun)
    })
    .await
}

/// Somebody who speaks is at work, as somebody who types is.
fn at_work(app: &AppHandle, event: &Event) {
    if matches!(event, Event::Words { .. }) {
        app.state::<AppState>().mark_user_activity();
    }
}

/// Tells the window that asked, for as long as it is there.
fn teller(window: &Window, on_event: Channel<Event>) -> impl Fn(Event) -> bool + Send + 'static {
    let app = window.app_handle().clone();
    let label = window.label().to_owned();
    move |event| {
        at_work(&app, &event);
        app.get_webview_window(&label).is_some() && on_event.send(event).is_ok()
    }
}

/// Close the microphone. The last words still come.
#[tauri::command]
pub fn stop_dictation(app: AppHandle, id: u64) {
    app.state::<Dictation>().stop(id);
}

/// Close the microphone and forget what hasn't come yet: the user went on by hand.
#[tauri::command]
pub fn drop_dictation(app: AppHandle, id: u64) {
    app.state::<Dictation>().drop_it(id);
}

/// The user left the tab of the mod it was for. The microphone closes, and the last words go to PM's own page,
/// which shows them to copy. Whether anything is still to come.
#[tauri::command]
pub fn leave_dictation(app: AppHandle, id: u64) -> bool {
    app.state::<Dictation>().leave(id)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn the_first_choice_is_one_that_is_offered() {
        let of = |ids: &[&str]| {
            let models: Vec<_> = ids
                .iter()
                .map(|id| SpeechModel {
                    id: (*id).into(),
                    name: String::new(),
                })
                .collect();
            first_choice(&models).map(|m| m.id.clone())
        };
        assert_eq!(of(&[]), None);
        assert_eq!(of(&["a/unknown", "b/other"]).as_deref(), Some("a/unknown"));
        assert_eq!(
            of(&["openai/whisper-large-v3-turbo", "deepgram/nova-3"]).as_deref(),
            Some("deepgram/nova-3")
        );
    }
}
